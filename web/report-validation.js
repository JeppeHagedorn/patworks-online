// The evidence of a validation run (pw.writeValidationReport): which row was in
// which fold, every prediction of a row that its model had not seen, the score of
// every fold and the settings that a search chose, as one page and as the CSV
// files of PATworks. Nothing is refitted; the numbers are those of the run, put
// beside the rows of the dataset. Rows, folds and repeats count from 1 here, from 0
// in the results of this API. report-models.js loads this file and gives it what it
// needs. No DOM. At its end the report of a finished PLS model (pw.writeModelReport):
// its errors, and a description of it with a fingerprint.

import { filesOf } from "./reports.js";

/** Of a run with more rows of membership than this (leave-one-out of 500 samples has 250 000), only the test rows are listed. */
const MAX_MEMBERS = 250000;

export function functions({ guarding, pictures, checkRun, chosenIn, componentsCheck, scoreFits, testUse, unscoredOf, HELD_BACK, API_VERSION, Dataset, PatworksError, begin, capital, checkSets, cleaned, countOf, describedModel, draft, isAre, labelText, labelsOf, magnitude, nativeScore, noHidden, onlyOptions, placeOf, regressionStatistics, rowChecks, scoreResponse, settingText, settingsFile, shown, stable, titleOf }) {
  const CODES = { ValidationEvidence: "INVALID_INPUT", ValidationAlignment: "INVALID_INPUT", ValidationSpecimens: "INVALID_OPTION", RegressionDiagnostics: "UNSUPPORTED_MODEL", InvalidModel: "UNSUPPORTED_MODEL", FeatureMismatch: "AXIS_MISMATCH", MissingResponses: "MISSING_RESPONSE", InvalidResponses: "NON_FINITE" };
  const refused = (name, message) => new PatworksError(CODES[name], `${message} (patworks:validation:${name})`, { id: `patworks:validation:${name}` });
  const noEvidence = (message) => refused("ValidationEvidence", message);
  const apart = (message) => refused("ValidationAlignment", message);
  const isRecord = (value) => value !== null && typeof value === "object";
  const isList = (value) => Array.isArray(value) || ArrayBuffer.isView(value);
  const holds = (p) => isRecord(p) && Array.isArray(p.ids) && (isList(p.values) || isList(p.labels));
  const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;

  // ---- the design of a run

  /** Row places from 0 of one part of a split, each once (validateSplits.m). */
  function places(list, n, what, mayBeEmpty = false) {
    const rows = isList(list) ? Array.from(list) : null;
    if (!rows || (!rows.length && !mayBeEmpty) || new Set(rows).size !== rows.length || !rows.every((i) => Number.isInteger(i) && i >= 0 && i < n)) throw apart(`${what} must be distinct rows from 0 to ${n - 1}${mayBeEmpty ? "" : ", at least one"}.`);
    return rows;
  }

  /** A list of splits, as makeSplits() and crossValidate() have them: [{ train, test, gap, repeat, fold }]. */
  function readSplits(given, n, what) {
    const list = given?.splits ?? given;
    if (!Array.isArray(list) || !list.length || !list.every(isRecord)) throw apart(`${what} must be a list of splits, as makeSplits() gives them.`);
    return list.map((split, k) => {
      const [train, test, gap] = [["trainIndices", split.trainIndices], ["testIndices", split.testIndices], ["gapIndices", split.gapIndices ?? []]].map(([part, rows]) => places(rows, n, `${part} of split ${k + 1}`, part === "gapIndices"));
      const own = new Set([...train, ...gap]);
      if (own.size !== train.length + gap.length || test.some((i) => own.has(i))) throw apart(`Split ${k + 1} has a row in two of its parts.`);
      return { train, test, gap, saysGap: Array.isArray(split.gapIndices) || ArrayBuffer.isView(split.gapIndices), repeat: Number.isInteger(split.repeat) ? split.repeat + 1 : null, fold: Number.isInteger(split.fold) ? split.fold + 1 : null };
    });
  }

  /** Fold ids as splits, in the order of the ids: every other row is trained on (legacyValidationSplits.m). */
  function foldSplits(foldIds, rows = null) {
    const ids = Array.from(foldIds);
    const own = rows ?? ids.map((_, i) => i);
    return [...new Set(ids)].sort((a, b) => a - b).map((id) => ({ train: own.filter((_, i) => ids[i] !== id), test: own.filter((_, i) => ids[i] === id), gap: [], repeat: null, fold: null, value: id }));
  }

  const sameMembers = (a, b) => a.length === b.length && a.every((split, k) => ["train", "test"].every((part) => split[part].length === b[k][part].length && split[part].every((row, i) => row === b[k][part][i])));

  /** A split of the run with what the option splits adds to it: its repeat and fold, and its gap. What both say must be the same. */
  function together(own, given, k) {
    const other = own.saysGap && given.saysGap && !(own.gap.length === given.gap.length && own.gap.every((row, i) => row === given.gap[i])) ? "gap" : ["repeat", "fold"].find((part) => own[part] !== null && given[part] !== null && own[part] !== given[part]);
    if (other) throw apart(`The option splits is another design than that of the run: split ${k + 1} has another ${other}.`);
    return { ...own, repeat: own.repeat ?? given.repeat, fold: own.fold ?? given.fold, ...(own.saysGap ? {} : { gap: given.gap, saysGap: given.saysGap }) };
  }

  /**
   * What a run is: { kind, cv (what holds its folds and predictions), searches (the
   * search of each outer fold, or the one search), splits }.
   */
  function readRun(NAME, run, dataset, option) {
    if (run instanceof Promise) throw noEvidence(`${NAME} takes a finished run, and this one is still running: write await in front of it.`);
    if (!isRecord(run)) throw noEvidence(`${NAME} takes the result of crossValidate(), nestedValidate() or a search; got ${shown(run)}.`);
    const n = dataset.rows;
    const supplied = option === undefined || option === null ? null : readSplits(option, n, "splits");
    let [kind, cv, searches] = ["cross-validation", run, []];
    if (Array.isArray(run.outerFolds)) {
      kind = "nested outer validation";
      searches = run.outerFolds.map((fold) => fold?.search);
      if (!searches.length || !searches.every(isRecord)) throw noEvidence("Each outer fold must hold the result of its search.");
    } else if (run.bestCV || run.bestPredictions) {
      kind = "selected search candidate";
      const best = run.results?.[chosenIn(run)] ?? {};
      cv = { ...run, foldScores: best.foldScores, meanScore: best.meanScore, pooledScore: best.pooledScore, score: run.bestScore, predictions: run.bestPredictions ?? null, ...run.bestCV };
      searches = [run];
    } else if (Array.isArray(run.models)) throw noEvidence(`A screen keeps no predictions of its winner. Give ${NAME} the cross-validation of that pipeline: await pw.crossValidate(pipeline, dataset, folds).`);
    if (!holds(cv.predictions) && !(holds(cv.pooledPredictions) && isList(cv.pooledSampleIndices)) && !(Array.isArray(cv.splitPredictions) && cv.splitPredictions.every(holds))) throw noEvidence(`${NAME} takes the result of crossValidate(), nestedValidate() or a search that keeps its best cross-validation (bestCV); this one has no predictions of left-out rows.`);

    let splits = null;
    if (Array.isArray(run.outerFolds) && !run.splits) {
      const at = new Map(dataset.ids.map((id, i) => [id, i]));
      splits = readSplits(run.outerFolds.map(({ trainIds, testIds }) => ({ trainIndices: trainIds?.map((id) => at.get(id)), testIndices: testIds?.map((id) => at.get(id)) })), n, "The outer folds");
    } else if (Array.isArray(cv.splits) && cv.splits.length) splits = readSplits(cv.splits, n, "The splits of the run");
    else if (isList(cv.foldIds) && cv.foldIds.length) {
      if (cv.foldIds.length !== n) throw apart(`The run has ${cv.foldIds.length} fold ids, and the dataset ${countOf(n, "row")}: give the dataset that was cross-validated.`);
      splits = foldSplits(cv.foldIds);
    }
    if (splits && supplied && !sameMembers(splits, supplied)) throw apart("The option splits is another design than that of the run.");
    if (supplied) splits = splits ? splits.map((own, k) => together(own, supplied[k], k)) : supplied;
    if (!splits) throw noEvidence("This run does not say which rows it was trained on. Give the whole result of the search, not its bestCV alone, or the design as splits.");
    return { kind, cv, searches, splits };
  }

  /** Inner splits of outer fold k, by the rows of the dataset (nestedSplits() in writeValidationReport.m). */
  function innerSplits(fold, outer, k) {
    const own = fold.innerSplits?.splits ?? fold.innerSplits;
    if (Array.isArray(own) && own.length) return readSplits(own, outer.train.length, `The inner splits of outer fold ${k + 1}`).map((split) => ({ ...split, ...Object.fromEntries(["train", "test", "gap"].map((part) => [part, split[part].map((i) => outer.train[i])])) }));
    const ids = fold.innerFoldIds;
    if (!isList(ids) || !ids.length) throw noEvidence(`Outer fold ${k + 1} does not say which rows its inner folds hold.`);
    if (ids.length !== outer.train.length) throw apart(`Outer fold ${k + 1} has ${ids.length} inner fold ids for ${countOf(outer.train.length, "training row")}.`);
    return foldSplits(ids, outer.train);
  }

  // ---- the predictions

  /**
   * Every prediction of a left-out row, split by split: { rows (places in the
   * dataset), ids, folds, truth and predicted: a list per response, names (of the
   * responses), classes: whether these are labels } (appearanceData() in
   * writeValidationReport.m).
   */
  function appearances({ cv, splits }, dataset) {
    const rows = splits.flatMap(({ test }) => test);
    const folds = splits.flatMap(({ test }, k) => test.map(() => k + 1));
    const own = { rows, ids: rows.map((i) => dataset.ids[i]), folds };
    const { predictions, pooledPredictions, pooledSampleIndices, splitPredictions } = cv;
    const parts = Array.isArray(splitPredictions) && splitPredictions.every(holds) ? splitPredictions : holds(pooledPredictions) ? [pooledPredictions] : null;
    if (isList(pooledSampleIndices) && !(pooledSampleIndices.length === rows.length && rows.every((row, k) => row === pooledSampleIndices[k]))) throw apart("The order of the pooled predictions is not that of the test rows of the splits.");
    const whole = parts ?? [predictions];
    // The places of the predictions in `whole`, one after another, for each test row.
    let order;
    if (parts) {
      if (splitPredictions && parts === splitPredictions && (parts.length !== splits.length || parts.some(({ ids }, k) => ids.length !== splits[k].test.length))) throw apart("The run has not one prediction for each test row of each split.");
      order = rows.map((_, k) => k);
    } else {
      if (predictions.ids.length !== dataset.rows) throw apart(`The run has ${predictions.ids.length} predictions, and the dataset ${countOf(dataset.rows, "row")}: give the dataset that was cross-validated.`);
      if (rows.length !== dataset.rows || new Set(rows).size !== rows.length) throw noEvidence("The run has one prediction per row, and its splits do not test every row once: they cannot be put together.");
      order = rows;
    }
    const content = (p) => Array.from(p.values ?? p.labels, (v) => v ?? null);
    if (parts && parts === splitPredictions && holds(pooledPredictions)) {
      const [one, all] = [parts.flatMap(content), content(pooledPredictions)];
      if (one.length !== all.length || !one.every((v, k) => Object.is(v, all[k]) || v === all[k])) throw apart("The predictions of the splits and the pooled predictions of the run differ.");
    }
    const ids = whole.flatMap((p) => p.ids);
    if (ids.length !== rows.length) throw apart("The run has not one prediction for each test row of its splits.");
    const strange = rows.findIndex((row, k) => ids[order[k]] !== dataset.ids[row]);
    if (strange >= 0) throw apart(`The predictions are of other samples than the dataset, or of the same in another order: one is of ${ids[order[strange]]}, where the dataset has ${dataset.ids[rows[strange]]}.`);

    const classes = isList(whole[0].labels);
    if (classes) {
      if (!dataset.classes) throw noEvidence("The run is of classes, and the dataset has none: give them with pw.datasets.withClasses(dataset, labels).");
      const labels = whole.flatMap((p) => Array.from(p.labels, labelText));
      return { ...own, classes, names: [dataset.className ?? "class"], truth: [rows.map((i) => labelText(dataset.classes[i]))], predicted: [order.map((k) => labels[k])] };
    }
    const theirs = whole[0].responseNames ?? [whole[0].responseName ?? ""];
    const q = theirs.length;
    const mine = theirs.map((_, at) => placeOf(dataset.responseNames, { at, names: theirs }));
    if (mine.includes(-1)) throw new PatworksError("RESPONSE_MISMATCH", `The run predicts ${theirs.map((name) => shown(name)).join(", ")}, and the dataset has ${dataset.responseNames.map((name) => shown(name)).join(", ")}. (patworks:plot:ResponseMismatch)`, { id: "patworks:plot:ResponseMismatch" });
    const values = whole.flatMap((p) => Array.from(p.values));
    const width = dataset.responseNames.length;
    return { ...own, classes, names: mine.map((at) => dataset.responseNames[at]), truth: mine.map((at) => rows.map((i) => dataset.Y[i * width + at])), predicted: theirs.map((_, j) => order.map((k) => values[k * q + j])) };
  }

  /**
   * Whether every fold score can come from the errors of its fold, whatever weights
   * the run had: a weighted mean of errors lies between the smallest and the largest.
   * true where the scoring is of another kind.
   */
  function withinErrors({ scoring, foldScores }, { classes, folds, truth, predicted }) {
    const power = { rmse: 2, mse: 2, mae: 1 }[scoring];
    if (classes || truth.length > 1 || !power) return true;
    return Array.from(foldScores).every((score, k) => {
      const errors = truth[0].flatMap((y, i) => (folds[i] === k + 1 ? [Math.abs(y - predicted[0][i])] : [])).filter(Number.isFinite);
      if (!errors.length || !Number.isFinite(score)) return true;
      const [low, high] = [errors.reduce((a, b) => Math.min(a, b)), errors.reduce((a, b) => Math.max(a, b))].map((e) => (scoring === "mse" ? e ** 2 : e));
      const room = 1e-9 * high + 1e-12 * magnitude(truth[0]) ** (scoring === "mse" ? 2 : 1);
      return score >= low - room && score <= high + room;
    });
  }

  /** The metric of a run in words: a ratio names what it divides by (scoreLabel() in writeValidationReport.m). */
  const METRIC = { rpd: "RPDCV (SD/RMSE)", rpdsep: "RPDCV (SD/SEP)" };

  /** The score of every fold, that of the run and how it was scored; a run that has none (crossValidate() without scoring) is scored here. */
  function scoresOf({ cv, splits }, { ids, classes, folds, truth, predicted }, left) {
    const scoring = cv.scoring ?? (classes ? "balancedAccuracy" : "rmse");
    const number = (v) => (typeof v === "number" ? v : null);
    if (isList(cv.foldScores)) {
      // (A classifier that names no aggregation is scored on all left-out rows together.)
      const own = Array.from(cv.foldScores);
      if (own.length !== splits.length) throw apart(`The run has ${countOf(own.length, "fold score")} for ${countOf(splits.length, "split")}.`);
      return { scoring, foldScores: own, meanScore: number(cv.meanScore) ?? mean(own), pooledScore: number(cv.pooledScore) ?? (classes && cv.aggregation === undefined ? number(cv.score) : null), score: number(cv.score) ?? number(cv.meanScore) ?? mean(own), aggregation: cv.aggregation ?? (classes ? "pooled" : "mean-fold"), workedOut: false };
    }
    if (typeof scoring !== "string") throw noEvidence("The run has no score of each fold, and its scoring is a function of your own.");
    const score = (keep) => {
      const pick = (list) => list.filter((_, k) => keep(k) && !left.has(ids[k]));
      if (classes) return nativeScore(pick(truth[0]), pick(predicted[0]), scoring);
      // (Of several responses the mean of their errors, as crossValidate() has it.)
      return mean(truth.map((_, j) => {
        const [y, p] = [truth[j], predicted[j]].map(pick);
        const pairs = Array.from(y.keys()).filter((i) => Number.isFinite(y[i]) && Number.isFinite(p[i]));
        return pairs.length ? scoreResponse(Float64Array.from(pairs, (i) => y[i]), Float64Array.from(pairs, (i) => p[i])).rmse : NaN;
      }));
    };
    if (!classes && scoring !== "rmse") throw noEvidence(`The run has no score of each fold for ${shown(scoring)}: run it again with that scoring.`);
    const foldScores = splits.map((_, k) => score((i) => folds[i] === k + 1));
    const pooledScore = score(() => true);
    // (A fold in which no row was scored is not in the mean, as crossValidate() has it.)
    return { scoring, foldScores, meanScore: mean(left.size ? foldScores.filter(Number.isFinite) : foldScores), pooledScore, score: number(cv.score) ?? number(cv.rmse) ?? pooledScore, aggregation: "pooled", workedOut: true };
  }

  // ---- the settings that a search chose

  const NOT_SETTINGS = new Set(["bestEstimator", "bestCV", "bestPredictions"]);
  const ALSO_SETTINGS = new Set(["supportMask", "direction", "aggregation", "scoring", "strategy", "optimalIndex", "optimalNumComponents", "optimalComponents", "optimalScore", "scoreTolerance", "atUpperComponentLimit", "optimalAtUpperComponentLimit"]);
  /** A value as JSON can hold it: a function by its name, an object with a life of its own by its class (settingValue() in writeValidationReport.m). */
  function settingValue(value, depth = 0) {
    if (typeof value === "function") return { Function: value.name || "without a name" };
    if (typeof value === "bigint") return String(value);
    if (!isRecord(value)) return value ?? null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (isList(value) && !(value instanceof DataView)) return Array.from(value, (v) => settingValue(v, depth + 1));
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value)) || depth > 8) return { Class: value.constructor?.name ?? "object", Serialization: "class name only" };
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, settingValue(v, depth + 1)]));
  }
  function selectedSettings(search, outerFold) {
    const wanted = Object.keys(search).filter((key) => (/^(?:best|selected)/.test(key) && !NOT_SETTINGS.has(key)) || ALSO_SETTINGS.has(key));
    return { OuterFold: outerFold, Parameters: Object.fromEntries(wanted.map((key) => [capital(key), settingValue(search[key])])), ...(search.bestEstimator ? { EstimatorClass: String(search.bestEstimator.modelType ?? search.bestEstimator.constructor?.name ?? "") } : {}) };
  }

  // ---- identifiers of the rows

  /** One label per row, none empty (identityColumn() in writeValidationReport.m); null for none. */
  function identityOf(NAME, option, given, dataset) {
    if (given === undefined || given === null) return null;
    const labels = labelsOf(dataset, given, `${option} of ${NAME}`);
    if (!isList(labels) || labels.length !== dataset.rows) throw apart(`${option} needs one label per row (${dataset.rows}), or the name of a column; got ${isList(labels) ? labels.length : shown(labels)}.`);
    const bad = Array.from(labels).findIndex((v) => !(typeof v === "string" ? v.trim() !== "" : typeof v === "boolean" || Number.isFinite(v)));
    if (bad >= 0) throw apart(`${option} has no label for row ${bad + 1} (${dataset.ids[bad]}).`);
    return Array.from(labels);
  }

  // ---- statistics per scan, specimen, batch and condition (validationDiagnostics.m)

  const COLUMN = { rmse: "RMSE", mae: "MAE", sep: "SEP", r2: "R2", n: "N", rpd: "RPD (SD/RMSE)", referenceSD: "ReferenceSD", pooledSd: "PooledSD", specimenId: "SpecimenID", withinSumSquares: "WithinSumSquares" };
  const named = (rows) => rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [COLUMN[key] ?? capital(key), value ?? NaN])));

  /** `plotted`: also without a label, as their figure is wanted. */
  async function diagnosticsOf({ specimens, conditions, batches }, { rows, folds, truth, predicted, names: given, classes }, splits, plotted) {
    if (!specimens && !conditions && !batches && (classes || !plotted)) return null;
    if (conditions && !specimens) throw refused("ValidationSpecimens", "conditions need specimenIds: the scatter within a specimen is what they are compared by.");
    if (classes) throw refused("RegressionDiagnostics", "Statistics per specimen, condition and batch are of numbers, and this run predicts classes.");
    const names = given.map((name, j) => (name?.trim() ? name : `Response ${j + 1}`)); // (ResponseNames of regressionStatistics.m)
    const own = (labels) => labels && rows.map((i) => labels[i]);
    const specimen = own(specimens);
    // A specimen whose scans were tested in several folds, or a row that was tested twice, has predictions of several models.
    const firstFold = new Map();
    const split = specimen?.some((id, k) => firstFold.has(id) ? firstFold.get(id) !== folds[k] : !firstFold.set(id, folds[k])) ?? false;
    const perFold = split || new Set(rows).size !== rows.length;
    const q = names.length;
    const flat = (lists) => ({ values: Float64Array.from({ length: rows.length * q }, (_, k) => lists[k % q][Math.floor(k / q)]), rows: rows.length, cols: q });
    const options = { ...(specimen ? { specimenIds: specimen } : {}), ...(conditions ? { conditions: own(conditions) } : {}), ...(batches ? { batches: own(batches) } : {}), responseNames: names };
    // (A reference value belongs to the specimen, across the folds: one that differs is refused here.)
    if (specimen && perFold) await regressionStatistics(flat(truth), flat(predicted), { specimenIds: specimen, scanIds: rows.map((_, k) => k), responseNames: names });
    const stats = await regressionStatistics(flat(truth), flat(predicted), { ...options, scanIds: rows, cohorts: rows.map((_, k) => (perFold ? `Fold ${folds[k]}` : "Held-out scans")) });
    const shared = specimens ? splits.filter(({ train, test }) => { const known = new Set(train.map((i) => specimens[i])); return test.some((i) => known.has(specimens[i])); }).length : 0;
    return { stats, perFold, shared, scans: named(stats.summary), batches: named(stats.byBatch ?? []), means: named(stats.specimenMeans ?? []), specimens: named(stats.specimenSummary ?? []), repeatability: named(stats.repeatability ?? []) };
  }

  // ---- the page

  /** Which rows were trained on, tested and left in the gap, split by split; `lead`: columns in front. */
  function memberRows(splits, labels, lead, testAlone) {
    const rows = [];
    splits.forEach(({ train, test, gap }, k) => {
      for (const [Role, list] of [["train", testAlone ? [] : train], ["test", test], ["gap", gap]]) list.forEach((i, at) => rows.push({ ...lead, Fold: k + 1, Role, Position: at + 1, ...labels[i] }));
    });
    return rows;
  }
  const sizeOf = (splits) => splits.reduce((sum, { train, test, gap }) => sum + train.length + test.length + gap.length, 0);

  /**
   * The report of a finished validation (patworks.validation.writeValidationReport):
   * `run`, the result of crossValidate(), nestedValidate() or a search, and the
   * dataset it was made with. Options:
   *   title        ("Cross-validation evidence")
   *   groups, specimenIds, conditions, batches: a label per row, the name of a
   *                column, or true for the groups of the dataset (without groups those
   *                of the dataset). The last three add statistics per specimen,
   *                condition and batch; conditions need specimenIds.
   *   splits       the design as makeSplits() gave it: it knows the repeats, which a
   *                result does not keep; must be that of the run
   *   includePlots (false) the map of the splits and, of numbers, the residuals, with
   *                the statistics per scan that they are of
   *   confirmation as for report.calibration(): rows whose results the page hides
   *                are refused, unless this says that they are others
   * Returns a content (see the top of reports.js): validation.html,
   * validation.json, samples.csv, predictions.csv, fold-scores.csv, membership.csv,
   * for a nested run inner-membership.csv, and the tables of the statistics; `checks`:
   * what makes the run doubtful, [{ rule, flagged, sentence }].
   */
  async function writeValidationReport(run, dataset, options = {}) {
    const NAME = "writeValidationReport()";
    onlyOptions(NAME, options, ["title", "groups", "specimenIds", "conditions", "batches", "splits", "includePlots", "confirmation"], ["includePlots"]);
    if (!(dataset instanceof Dataset)) throw noEvidence(`${NAME} takes the dataset that was cross-validated as its second argument; got ${shown(dataset)}.`);
    const title = titleOf(NAME, options, "Cross-validation evidence");
    const [ownRun, own, given] = run instanceof Promise ? [run, dataset, options] : stable([run, dataset, options]);
    return validationContent(NAME, ownRun, own, given, title);
  }

  /** `begun`: what noHidden() gives, or for the calibration rows of a model with a test set what begin() gives. */
  async function validationContent(NAME, run, dataset, options, title, begun = null) {
    const hidden = noHidden(NAME, dataset, options.confirmation);
    const known = begun ?? hidden;
    const flags = [...hidden.checks];
    const design = readRun(NAME, run, dataset, options.splits);
    const { kind, cv, searches, splits } = design;
    const n = dataset.rows;
    const held = appearances(design, dataset);
    const certain = checkRun(run, dataset, known, held);
    const fits = scoreFits(run, held);
    if (!certain && known.shared.size && fits !== false) flags.push({ rule: "rows of the run", flagged: known.hides, sentence: `The run does not record the spectra it was made of, and samples of a test set have the same IDs, so this report cannot tell whether it is of these samples.` });
    const counts = (part) => splits.reduce((all, split) => { for (const i of split[part]) all[i]++; return all; }, new Array(n).fill(0));
    const [trained, tested] = [counts("train"), counts("test")];
    if (isList(cv.testCounts) && !(cv.testCounts.length === n && tested.every((v, i) => v === cv.testCounts[i]))) throw apart("The run counts other test rows than its splits have.");
    const left = unscoredOf(cv);
    const scores = scoresOf(design, held, left);
    const wanted = held.classes ? "classes" : "reference values";
    // (Scores that are worked out here are of a run without weights: it must state the same error.)
    if (fits === false && (scores.workedOut || !withinErrors(scores, held))) throw apart(`The scores of the run are not those of its predictions against the ${wanted} of this dataset. Give the dataset as it was when it was cross-validated, or run the cross-validation again.`);
    if (fits === false) flags.push({ rule: "score of the run", flagged: true, sentence: `The score that the run states is not that of its predictions against the ${wanted} of this dataset. Either it was made with weights, which a result does not keep, or the ${wanted} were changed since.` });

    const identity = (option, value) => identityOf(NAME, option, value, dataset);
    const groups = identity("groups", options.groups ?? (dataset.groups ? true : null));
    const [specimens, conditions, batches] = ["specimenIds", "conditions", "batches"].map((option) => identity(option, options[option]));
    // (Of a run that held out whole groups, foldNames has the group of each fold.)
    if (groups && options.groups !== undefined && options.groups !== null && cv.method === "groups" && Array.isArray(cv.foldNames) && cv.foldNames.length === splits.length) {
      const k = splits.findIndex(({ test }, at) => test.some((i) => String(groups[i]) !== String(cv.foldNames[at])));
      if (k >= 0) throw apart(`groups are not those that the run held out: its fold ${k + 1} is ${shown(cv.foldNames[k])}. Leave groups out, or give other labels as batches.`);
    }
    const labels = dataset.ids.map((SampleID, i) => ({ OriginalRow: i + 1, SampleID, ...(groups ? { Group: groups[i] } : {}), ...(specimens ? { SpecimenID: specimens[i] } : {}), ...(conditions ? { Condition: conditions[i] } : {}), ...(batches ? { Batch: batches[i] } : {}) }));
    const diagnostics = await diagnosticsOf({ specimens, conditions, batches }, held, splits, options.includePlots);
    const { notShown, guarded } = guarding(false);
    const drawn = options.includePlots ? await pictures.ofValidation({ dataset, splits, groups, stats: diagnostics?.stats, unit: specimens ? "specimen" : "scan", perFold: diagnostics?.perFold, ids: held.ids }, { notShown, guarded }) : new Map();
    const sharing = diagnostics?.shared ? [{ rule: "specimens in both parts", flagged: true, sentence: `${countOf(diagnostics.shared, "fold")} ${diagnostics.shared === 1 ? "has" : "have"} scans of one specimen in training and test: ${diagnostics.shared === 1 ? "its error is" : "their errors are"} too small for a new specimen.` }] : [];
    const inner = Array.isArray(run.outerFolds) ? run.outerFolds.map((fold, k) => innerSplits(fold, splits[k], k)) : null;
    const selections = searches.map((search, k) => selectedSettings(search, inner ? k + 1 : 0));

    const perResponse = (prefix, lists, k) => Object.fromEntries(lists.map((list, j) => [`${prefix}${j + 1}`, list[k]]));
    const width = dataset.responseNames?.length ?? 1;
    const observed = held.classes ? [Array.from(dataset.classes, labelText)] : held.names.map((name) => { const at = dataset.responseNames.indexOf(name); return Array.from({ length: n }, (_, i) => dataset.Y[i * width + at]); });
    const samples = labels.map((row, i) => ({ ...row, TrainAppearances: trained[i], TestAppearances: tested[i], WasTested: tested[i] > 0, ...perResponse("Observed", observed, i) }));
    const predictions = held.rows.map((i, k) => ({ Fold: held.folds[k], ...labels[i], ...perResponse("Observed", held.truth, k), ...perResponse("Predicted", held.predicted, k) }));
    const some = (key) => splits.some((split) => split[key] !== null && split[key] !== undefined);
    const names = Array.isArray(cv.foldNames) && cv.foldNames.length === splits.length ? cv.foldNames : some("value") && splits.some(({ value }, k) => value !== k) ? splits.map(({ value }) => value) : null;
    const foldScores = splits.map(({ train, test, repeat, fold }, k) => ({ Fold: k + 1, TrainingRows: train.length, TestRows: test.length, Score: scores.foldScores[k] ?? NaN, ...(names ? { FoldValue: names[k] } : {}), ...(some("repeat") ? { Repeat: repeat } : {}), ...(some("fold") ? { FoldInRepeat: fold } : {}) }));

    const [never, twice] = [tested.filter((v) => v === 0).length, tested.filter((v) => v > 1).length];
    const scoring = typeof scores.scoring === "function" ? scores.scoring.name || "a function of the caller" : Object.hasOwn(METRIC, scores.scoring) ? METRIC[scores.scoring] : String(scores.scoring);
    const { builder, put, nameFile, content } = draft({ title, author: "", subtitle: [capital(kind), dataset.name].filter(Boolean).join("  ·  ") });
    const files = [];
    const note = (text) => builder.addText(text, { style: "note" });
    const plain = (lead) => put({ kind: "sentences", style: "normal", lead, items: [] });
    const table = (file, rows, caption, maxRows) => {
      builder.addTable(rows, { caption, maxRows });
      if (rows.length) files.push(file);
      nameFile(file);
    };

    builder.addSection("Result");
    note("How to read: every number here is from rows that the model had not seen. The mean of the folds and the score over all left-out rows can differ; the run was judged by the one that is named.");
    builder.addMetrics({ MeanFoldScore: scores.meanScore, PooledScore: scores.pooledScore ?? NaN, Folds: splits.length, Samples: n, TestAppearances: held.rows.length }, { caption: `Score: ${scoring}`, labels: ["Mean of the folds", "Over all left-out rows", inner ? "Outer folds" : "Folds", "Samples", "Predictions of left-out rows"] });
    plain(`The run is judged by ${scores.aggregation === "pooled" ? "the score over all left-out rows" : "the mean of the folds"}: ${settingText(scores.score)}.${scores.workedOut ? " The run did not keep a score per fold: it is worked out here from the predictions." : ""}`);
    plain(`${countOf(never, "row was", "rows were")} never tested. ${countOf(twice, "row was", "rows were")} tested more than once.`);
    if (left.size) plain(`${countOf(left.size, "row lacks", "rows lack")} a reference value${held.names.length > 1 ? " of one response or more: the scores of the run leave such a row out, and the tables count it for the responses that it has" : ": no score counts such a row"}.`);
    if (flags.length) put({ kind: "sentences", style: "normal", lead: "", items: flags });
    const warnings = Array.isArray(run.warnings) ? run.warnings.map(String) : [];
    if (warnings.length) put({ kind: "sentences", style: "normal", lead: "What the run warned of", items: warnings.map((sentence) => ({ flagged: false, sentence })) });
    table("fold-scores.csv", foldScores, "Score of each fold", 60);

    if (selections.length) {
      builder.addSection("Settings that the search chose");
      const texts = selections.map(({ OuterFold, Parameters }) => ({ ...(inner ? { OuterFold } : {}), ...Object.fromEntries(Object.entries(Parameters).filter(([key]) => /^(?:BestParameters|BestNumComponents|BestComponents|BestCandidate|BestScore|BestInterval|SelectedIntervals|BestSteps)$/.test(key)).map(([key, value]) => [key, /^(?:BestCandidate|BestInterval|SelectedIntervals)$/.test(key) ? (Array.isArray(value) ? value.map((v) => v + 1).join(" ") : value + 1) : typeof value === "number" ? value : isRecord(value) && !Array.isArray(value) ? Object.entries(value).map(([name, v]) => `${name}: ${settingText(v)}`).join("; ") : Array.isArray(value) && value.every(isRecord) ? value.map(({ op }) => String(op)).join(" + ") || "none" : settingText(value)])) }));
      if (inner) note("How to read: each outer fold searched anew without its test rows. Settings that differ from fold to fold say that the choice is not steady.");
      table("selected-settings.csv", texts, inner ? "What the search of each outer fold chose; all of it is in validation.json, where candidates count from 0" : "What the search chose; all of it is in validation.json, where candidates count from 0. The score of the best candidate is a little too good: it was chosen for it", 60);
    }

    if (options.includePlots) {
      builder.addSection("Validation splits");
      note("How to read: a row for each split, a column for each sample. A group with samples in training and test of one split makes the errors too small for a new group.");
      if (drawn.has("splits")) put({ kind: "figure", ...drawn.get("splits") });
      for (const { item, reason, expected } of notShown) builder.addNotShown(item, reason, { expected });
    }
    if (diagnostics) {
      builder.addSection("Statistics per scan and specimen");
      note(`How to read: ${diagnostics.perFold ? "the statistics are of each fold by itself, as its model is another one, and rows that were tested more than once are kept apart." : "each tested scan counts once."} Scans and specimens count alike; the score of the run keeps its own weights. Bias = mean of prediction − reference.`);
      if (sharing.length) put({ kind: "sentences", style: "normal", lead: "", items: sharing });
      table("scan-statistics.csv", diagnostics.scans, "Error per scan", 12);
      if (diagnostics.batches.length) table("batch-statistics.csv", diagnostics.batches, "Error per scan, by batch", 12);
      if (specimens) {
        table("specimen-statistics.csv", diagnostics.specimens, "Error of the means of the specimens, each counted once", 12);
        table("specimen-means.csv", diagnostics.means, "Mean of each specimen", 12);
        table("repeatability.csv", diagnostics.repeatability, "Scatter of the predictions within a specimen", 12);
      }
      for (const [key, figure] of drawn) if (key !== "splits") put({ kind: "figure", ...figure });
    }

    builder.addSection("Rows and predictions");
    const responses = held.classes ? `true and predicted class (${held.names[0]})` : `reference values and predictions of ${held.names.map((name) => name || "the response").join(", ")}`;
    table("predictions.csv", predictions, `Every prediction of a left-out row: ${responses}`, 20);
    table("samples.csv", samples, "Every row, and how often it was trained on and tested", 20);
    const [size, innerSize] = [sizeOf(splits), inner ? inner.reduce((sum, own) => sum + sizeOf(own), 0) : 0];
    const cut = (count) => (count > MAX_MEMBERS ? `: the test rows alone, as all ${count} entries are too many; whatever is neither test nor gap of a fold was trained on` : "");
    table("membership.csv", memberRows(splits, labels, {}, size > MAX_MEMBERS), `Which rows each fold was trained on and tested with, in their order${cut(size)}`, 10);
    if (inner) table("inner-membership.csv", inner.flatMap((parts, k) => memberRows(parts, labels, { OuterFold: k + 1 }, innerSize > MAX_MEMBERS)), `The inner folds of each outer fold, by the rows of the dataset${cut(innerSize)}`, 10);

    const has = (file) => (files.includes(file) ? file : "");
    const summary = {
      Title: title, Type: kind, ModelRefitted: false, Samples: n, Folds: splits.length, TestAppearances: held.rows.length, NeverTested: never, RepeatedTestRows: twice, ...(left.size ? { RowsNotScored: left.size } : {}),
      Scoring: typeof scores.scoring === "function" ? settingValue(scores.scoring) : scores.scoring, Aggregation: scores.aggregation, MeanFoldScore: scores.meanScore, PooledScore: scores.pooledScore, SelectedScore: scores.score, FoldScoresWorkedOutHere: scores.workedOut,
      ResponseNames: held.names, SelectedSettings: selections, InnerMembershipFile: has("inner-membership.csv"), Warnings: warnings,
      ...(diagnostics || drawn.size ? { Diagnostics: { ...(drawn.size ? { SplitFigureData: drawn.has("splits") ? "figure-01-data.csv" : "", ResidualFigureData: [...drawn.keys()].flatMap((key, k) => (key === "splits" ? [] : [`figure-${String(k + 1).padStart(2, "0")}-data.csv`])) } : {}), ...(diagnostics && { Scope: diagnostics.perFold ? "per fold" : "pooled distinct held-out scans", ...(specimens ? { FoldsWithSharedSpecimens: diagnostics.shared } : {}), ScanStatistics: has("scan-statistics.csv"), BatchStatistics: has("batch-statistics.csv"), SpecimenMeans: has("specimen-means.csv"), SpecimenStatistics: has("specimen-statistics.csv"), Repeatability: has("repeatability.csv") }) } } : {}),
    };
    return content({ name: "validation.html", page: "validation.html", json: ["validation.json", summary], checks: [...flags, ...sharing] });
  }

  // ---- the report of a finished PLS model (writeModelReport.m)

  /** Refuses whatever is not a fitted pls(), alone or at the end of a pipeline (requireContinuousPLS()). */
  function checkPLS(NAME, fitted) {
    if (fitted instanceof Promise) throw refused("InvalidModel", `${NAME} takes a fitted model, and this one is still being fitted: write await in front of fit().`);
    const own = Object(fitted);
    const last = Array.isArray(own.steps) ? own.steps.at(-1)?.op : null;
    // (Rotated components have no order in which a report could follow them: rejectRotatedInnerRelations() in plsInnerRelations.m.)
    if (own.baseKind === "pls") throw new PatworksError("UNSUPPORTED_MODEL", `${NAME} takes the model before its components were rotated: give it that (.base), whose predictions are the same. (patworks:diagnostics:RotatedInnerRelations)`, { id: "patworks:diagnostics:RotatedInnerRelations" });
    const isPLS = own.modelType === "pls1" || (typeof own.fit === "function" && last === "pls1");
    if (!isPLS) throw refused("InvalidModel", `${NAME} needs a fitted pls() pipeline; got ${typeof fitted === "object" && fitted !== null ? (own.modelType ?? last ?? (/^(?:Object)?$/.test(own.constructor?.name ?? "") ? "another object" : own.constructor.name)) : shown(fitted)}. For another model there is pw.report.calibration(), and writeValidationReport() with its cross-validation.`);
    if (typeof own.predict !== "function" || !own.coef) throw new PatworksError("INVALID_INPUT", `${NAME} needs a fitted model, and this is a template: fit it first (await template.fit(cal)). (patworks:estimator:NotFitted)`, { id: "patworks:estimator:NotFitted" });
  }

  /** Reference values of a set for the responses of the model, by name: a list per response; none may be missing. */
  function referencesOf(set, dataset, names) {
    const missing = (name, message) => refused(name, `Reference values are needed for the ${set} set: ${message}`);
    if (!dataset.Y?.some(Number.isFinite)) throw missing("MissingResponses", "it has none.");
    const q = dataset.responseNames.length;
    return names.map((name, at) => {
      const place = placeOf(dataset.responseNames, { at, names });
      if (place < 0) throw missing("MissingResponses", `it has no response ${shown(name)} (it has ${dataset.responseNames.map((one) => shown(one)).join(", ")}).`);
      const y = Float64Array.from({ length: dataset.rows }, (_, i) => dataset.Y[i * q + place]);
      const gap = y.findIndex((v) => !Number.isFinite(v));
      if (gap >= 0) throw missing("InvalidResponses", `row ${gap + 1} (${dataset.ids[gap]}) has none. Leave such rows out with whereReferences().`);
      return y;
    });
  }

  /** The SHA-256 of a text, or null where the browser has none to give (a page that is not served over https). */
  async function sha256(text) {
    if (!globalThis.crypto?.subtle) return null;
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Refuses in `provenance` what JSON cannot hold (jsonencode() before anything is
   * written, in writeModelReport.m): it would be missing from the file without a word.
   */
  function checkProvenance(NAME, value, place = "provenance", above = []) {
    const bad = (what) => new PatworksError("INVALID_OPTION", `${place} of ${NAME} ${what}: give texts, numbers, lists and plain objects.`);
    if (typeof value === "function" || typeof value === "symbol") throw bad(`is a ${typeof value}, which a file cannot hold`);
    if (!isRecord(value) || value instanceof Date || (ArrayBuffer.isView(value) && !(value instanceof DataView))) return;
    if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw bad(`is a ${value.constructor?.name || "special object"}, which a file cannot hold`);
    if (above.includes(value)) throw bad("holds itself");
    if (above.length > 8) throw bad("lies more than 8 levels deep");
    for (const [key, one] of Object.entries(value)) checkProvenance(NAME, one, `${place}${Array.isArray(value) ? `[${key}]` : `.${key.length > 40 ? `${key.slice(0, 40)}…` : key}`}`, [...above, value]);
  }

  /**
   * What a fitted pls() of one response centres and scales with, and its Y side:
   * read from its state (PlsModel.state() in state.rs: kind, version, components,
   * scale, then the means and the scales of X, each behind its length, and the
   * mean and the scale of Y).
   */
  function scalesOf(fitted) {
    const state = fitted.model.state();
    const p = state[4];
    return { xScale: Array.from(state.subarray(6 + p, 6 + 2 * p)), yMean: state[6 + 2 * p], yScale: state[7 + 2 * p] };
  }

  const OF_VALIDATION = ["groups", "specimenIds", "conditions", "batches", "splits"];

  /**
   * The report of a fitted pls() pipeline (patworks.validation.writeModelReport):
   * its errors on the calibration samples and on a test set (or null), and a
   * description of the model with its SHA-256. Nothing is refitted. Options:
   *   title           ("PLS model validation")
   *   provenance      an object of your own: where the data are from, how they were
   *                   split; what JSON can hold, all else is refused
   *   crossValidation a finished run of cal: adds the files of
   *                   writeValidationReport(); with it also its options groups,
   *                   specimenIds, conditions, batches and splits, and its includePlots as
   *                   includeValidationPlots
   *   maxPlotComponents (6) how many components the figure of the inner relations has, 12
   *                   at the most
   *   confirmation    as for report.calibration(): held-back test results stay out
   * Returns a content (see the top of reports.js) that also has `metrics` and
   * `checks`, and with crossValidation `validation`, the content of that report, to
   * save with its figures; files: report.html, report.json, model-description.json,
   * metrics.csv, coefficients.csv, with a log of looks at the test results
   * test-set-log.csv and, with crossValidation, validation.html,
   * validation.json and the CSV files of that report, each with validation- in front.
   */
  async function writeModelReport(fitted, cal, test, options = {}) {
    const NAME = "writeModelReport()";
    onlyOptions(NAME, options, ["title", "provenance", "crossValidation", "maxPlotComponents", "includeValidationPlots", "confirmation", ...OF_VALIDATION], ["includeValidationPlots"]);
    checkPLS(NAME, fitted);
    if (test instanceof Dataset && cal instanceof Dataset && test.cols !== cal.cols) throw refused("FeatureMismatch", `test has ${test.cols} variables; cal has ${cal.cols}.`);
    checkSets(NAME, cal, test);
    const title = titleOf(NAME, options, "PLS model validation");
    const { provenance = {}, crossValidation, maxPlotComponents: most = 6 } = options;
    if (!Number.isInteger(most) || most < 1 || most > 12) throw new PatworksError("INVALID_OPTION", `maxPlotComponents of ${NAME} must be a whole number from 1 to 12; got ${shown(most)}.`);
    if (!isRecord(provenance) || Array.isArray(provenance)) throw new PatworksError("INVALID_OPTION", `provenance of ${NAME} must be an object, { Source: "..." }; got ${shown(provenance)}.`);
    checkProvenance(NAME, provenance);
    const alone = [...OF_VALIDATION, "includeValidationPlots"].filter((key) => options[key] !== undefined && options[key] !== null && options[key] !== false);
    if (alone.length && (crossValidation === undefined || crossValidation === null)) throw noEvidence(`${alone.join(", ")} of ${NAME} ${isAre(alone.length)} about the rows of a cross-validation, which is not given (crossValidation).`);
    if (crossValidation instanceof Promise) throw noEvidence(`crossValidation of ${NAME} is still running: write await in front of it.`);
    // (Its own values are made plain at once: what a script changes later does not count.)
    const origin = settingValue(provenance);
    const [ownCal, ownTest, own] = stable([cal, test ?? null, { ...options, provenance: null }]);
    return modelContent(NAME, fitted, ownCal, ownTest, own, title, origin);
  }

  async function modelContent(NAME, fitted, cal, test, options, title, origin) {
    const begun = begin(NAME, fitted, cal, test, options.confirmation);
    const { heldBack, confirmation, ids } = begun;
    const names = fitted.responseNames ?? [fitted.responseName ?? ""];
    const q = names.length;
    const responses = names.map((name, j) => name || `Response ${j + 1}`);
    const checks = [...confirmation.checks];
    if (heldBack) checks.push({ rule: "test results", flagged: false, sentence: HELD_BACK });
    const metrics = [];
    const pairs = names.map(() => ({ reference: [], predicted: [] }));
    for (const [Split, label, data] of [["train", "calibration", cal], ...(test && !heldBack ? [["test", "test", begun.test]] : [])]) {
      const reference = referencesOf(label, data, names);
      const { values } = await fitted.predict(data);
      reference.forEach((y, j) => {
        const p = Float64Array.from(y, (_, i) => values[i * q + j]);
        for (const [of, list] of [["reference", y], ["predicted", p]]) pairs[j][of].push(list);
        const s = scoreResponse(y, p);
        metrics.push({ Split, Response: responses[j], N: y.length, RMSE: cleaned(s.rmse, magnitude(y)), MAE: mean(Array.from(y, (v, i) => Math.abs(p[i] - v))), Bias: cleaned(s.bias, magnitude(y)), SEP: s.sep, Syx: s.syx, R2: s.r2, Slope: s.slope, Intercept: s.bias + mean(Array.from(y)) * (1 - s.slope) });
      });
    }
    const known = ids && new Set(ids);
    const add = (rule, flagged, sentence) => checks.push({ rule, flagged, sentence: capital(sentence) });
    rowChecks(fitted, begun, Boolean(known) && known.size === cal.rows && cal.ids.every((id) => known.has(id)), "RMSE", add);
    for (const sentence of fitted.warnings ?? []) add("warnings of the fit", false, String(sentence));

    const p = fitted.coef.length / q;
    const coefficients = responses.map((_, j) => Array.from(fitted.coef.subarray(j * p, (j + 1) * p)));
    const intercept = Array.from(typeof fitted.intercept === "number" ? [fitted.intercept] : fitted.intercept);
    const xMean = Array.from(fitted.xMean);
    // (Of a model of several responses latentVariables() gives nothing yet.)
    const latent = q === 1 ? await fitted.latentVariables() : null;
    const scaled = Boolean(fitted.steps.at(-1).scale);
    // (Without scaling they are ones, for each response.)
    const { xScale, yMean, yScale } = q === 1 ? scalesOf(fitted) : { xScale: scaled ? null : xMean.map(() => 1), yMean: null, yScale: null };
    const matrix = (flat, columns) => Array.from({ length: flat.length / columns }, (_, i) => Array.from(flat.subarray(i * columns, (i + 1) * columns)));
    const a = fitted.components;
    const said = describedModel(fitted);
    const description = {
      ModelClass: "pipeline of PATworks Online", EstimatorClass: "pls", NumComponents: a, NumFeatures: cal.cols, NumFeaturesOfModel: p, NumTargets: q, NumResponses: q, ResponseNames: responses, Scale: scaled,
      XMean: xMean, YMean: q === 1 ? [yMean] : coefficients.map((b, j) => intercept[j] + b.reduce((sum, v, k) => sum + v * xMean[k], 0)), Coef: coefficients, Intercept: intercept, XRotations: latent && matrix(latent.xRotations, a), YLoadings: latent && [Array.from(latent.yLoadings)],
      XScale: xScale, YScale: q === 1 ? [yScale] : scaled ? null : names.map(() => 1),
      Axis: fitted.outputAxis ? Array.from(fitted.outputAxis) : null, PreprocessingTypes: said.steps.slice(0, -1).map(({ name }) => name), Settings: said.settings.map(({ step, name, setting, value }) => ({ Step: step, Name: name, Setting: setting, Value: value })),
      Scope: "Public fitted factors and preprocessing types; not full model serialization",
    };
    const described = settingsFile(description);
    const fingerprint = await sha256(described);

    const evidence = options.crossValidation !== undefined && options.crossValidation !== null ? await validationContent(NAME, options.crossValidation, cal, { ...Object.fromEntries([...OF_VALIDATION, "confirmation"].filter((key) => options[key] !== undefined).map((key) => [key, options[key]])), includePlots: options.includeValidationPlots }, "Cross-validation evidence", begun) : null;
    // What makes that evidence doubtful is said here too, where its score stands.
    for (const { rule, flagged, sentence } of evidence?.checks ?? []) if (!checks.some((own) => own.sentence === sentence)) checks.push({ rule, flagged, sentence: `Cross-validation: ${sentence}` });
    if (evidence) componentsCheck(fitted, options.crossValidation, "its error", add);
    const theirs = evidence ? filesOf([evidence.files], (name) => (name.startsWith("validation.") ? name : `validation-${name}`)) : {};

    const { notShown, guarded } = guarding(false);
    const joined = (of) => pairs.map((one) => Float64Array.from(one[of].flatMap((list) => Array.from(list))));
    const drawn = await pictures.ofModel({ fitted, text: said.text, cal, test: heldBack ? null : begun.test, names: responses, units: names.map((_, at) => cal.responseUnits[placeOf(cal.responseNames, { at, names })] ?? ""), reference: joined("reference"), predicted: joined("predicted"), most: options.maxPlotComponents ?? 6 }, { notShown, guarded });

    const { builder, put, nameFile, content, created } = draft({ title, author: "", subtitle: [said.text, cal.name, heldBack ? HELD_BACK : ""].filter(Boolean).join("  ·  ") });
    const note = (text) => builder.addText(text, { style: "note" });
    const plain = (lead) => put({ kind: "sentences", style: "normal", lead, items: [] });
    builder.addSection("Errors");
    note("How to read: train is the calibration set, whose errors are too small, as the model was fitted to it; test estimates the errors on future samples. The fitted model is reused without recalibration.");
    builder.addMetrics(metrics, { caption: "Error per set and response, in the units of the response; bias = mean of prediction − reference" });
    nameFile("metrics.csv");
    if (checks.length) put({ kind: "sentences", style: "normal", lead: "", items: checks });
    if (heldBack) builder.addNotShown("Errors on the test set", "held back: the test references were not used for this report");
    const draw = (some) => {
      for (const [key, figure] of drawn.all) if (some(key)) put({ kind: "figure", ...figure });
      for (const { item, reason, expected } of notShown) if (some(item)) builder.addNotShown(item, reason, { expected });
    };
    const ofErrors = (name) => name.startsWith("predicted ") || /^(?:Figure: Observed and|Figures$)/.test(name);
    draw(ofErrors);
    builder.addSection("Model");
    builder.addTable(said.steps.map(({ step, name, settings }) => ({ Step: step, Name: name, Settings: settings })), { caption: "Steps of the fitted model" });
    builder.addTable(Array.from({ length: p }, (_, j) => ({ Variable: j + 1, ...(fitted.outputAxis ? { Axis: fitted.outputAxis[j] } : {}), Mean: xMean[j], ...Object.fromEntries(coefficients.map((b, k) => [q === 1 ? "Coefficient" : `Coefficient${k + 1}`, b[j]])) })), { caption: `Mean and regression coefficient of each variable that reaches the model, after preprocessing; intercept ${intercept.map((v) => settingText(v)).join(", ")}${q > 1 ? ` (${responses.join(", ")})` : ""}`, maxRows: 20 });
    nameFile("coefficients.csv");
    draw((name) => !ofErrors(name));
    plain(`SHA-256 of model-description.json: ${fingerprint ?? "not available, as this page is not served over https"}. That file describes the fitted factors; it is no copy of the model that can be opened.`);
    if (evidence) {
      builder.addSection("Cross-validation");
      const { Type, Folds, TestAppearances, NeverTested, Scoring, SelectedScore } = JSON.parse(evidence.files["validation.json"]);
      builder.addKeyValue(["Type", "Folds", "Predictions of left-out rows", "Rows never tested", "Scoring", "Score"], [Type, Folds, TestAppearances, NeverTested, settingText(isRecord(Scoring) ? Scoring.Function : Scoring), SelectedScore ?? NaN], { caption: "Finished cross-validation, as given by the caller" });
      plain("Its evidence is a page of its own, validation.html, one of the files of this report: every fold and every prediction.");
    }
    builder.addSection("Provenance");
    const given = Object.entries(origin);
    builder.addKeyValue(["Software", "Report created (UTC)", "Calibration rows", "Test rows", "Model refitted", ...given.map(([key]) => key)], [`PATworks Online, API version ${API_VERSION}`, created, cal.rows, test ? test.rows : "none", "no", ...given.map(([, value]) => (isRecord(value) ? JSON.stringify(value) : value))]);
    if (test) testUse(builder, plain, { ...confirmation, checks }, heldBack ? HELD_BACK : "", () => nameFile("test-set-log.csv"));

    const splits = Object.fromEntries([...new Set(metrics.map(({ Split }) => Split))].map((split) => {
      const own = metrics.filter((row) => row.Split === split);
      return [split, { Samples: own[0].N, ...Object.fromEntries(["RMSE", "MAE", "Bias", "SEP", "Syx", "R2", "Slope", "Intercept"].map((key) => [key, own.map((row) => row[key])])) }];
    }));
    const summary = {
      Title: title, CreatedUTC: created, ModelRefitted: false, Provenance: origin, ResponseNames: responses, Splits: splits, TestResultsHeldBack: heldBack,
      MetricsNote: "Descriptive calibration and supplied held-out errors; no automatic cross-validation", ...(evidence ? { ValidationReport: "validation.html" } : {}), ModelDescriptionSHA256: fingerprint,
      ...(drawn.all.has("relations") ? { InnerRelationComponents: drawn.components, InnerRelationDefinition: drawn.all.get("relations").figure.info.scoreDefinition } : {}), FigureData: Array.from(drawn.all, (_, k) => `figure-${String(k + 1).padStart(2, "0")}-data.csv`),
    };
    const made = content({ name: `model-report${heldBack ? "-blind" : ""}.html`, heldBack, json: ["report.json", summary], metrics: metrics.map((row) => ({ ...row })), checks });
    return { ...made, ...(evidence ? { validation: evidence } : {}), files: filesOf([made.files, { "model-description.json": described }, theirs]), tables: [...made.tables, ...(evidence?.tables ?? []).map((name) => `validation-${name}`)] };
  }

  return { writeModelReport, writeValidationReport };
}

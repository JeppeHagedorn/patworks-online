// The evidence of a validation run (pw.writeValidationReport): which row was in
// which fold, every prediction of a row that its model had not seen, the score of
// every fold and the settings that a search chose, as one page and as the CSV
// files of PATworks. Nothing is refitted; the numbers are those of the run, put
// beside the rows of the dataset. Rows, folds and repeats count from 1 here, from 0
// in the results of this API. report-models.js loads this file and gives it what it
// needs. No DOM.

/** Of a run with more rows of membership than this (leave-one-out of 500 samples has 250 000), only the test rows are listed. */
const MAX_MEMBERS = 250000;

export function functions({ Dataset, PatworksError, capital, classMetric, countOf, draft, labelText, labelsOf, noHidden, onlyOptions, placeOf, regressionStatistics, scoreResponse, settingText, shown, stable, titleOf }) {
  const CODES = { ValidationEvidence: "INVALID_INPUT", ValidationAlignment: "INVALID_INPUT", ValidationSpecimens: "INVALID_OPTION", RegressionDiagnostics: "UNSUPPORTED_MODEL" };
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
      return { train, test, gap, repeat: Number.isInteger(split.repeat) ? split.repeat + 1 : null, fold: Number.isInteger(split.fold) ? split.fold + 1 : null };
    });
  }

  /** Fold ids as splits, in the order of the ids: every other row is trained on (legacyValidationSplits.m). */
  function foldSplits(foldIds, rows = null) {
    const ids = Array.from(foldIds);
    const own = rows ?? ids.map((_, i) => i);
    return [...new Set(ids)].sort((a, b) => a - b).map((id) => ({ train: own.filter((_, i) => ids[i] !== id), test: own.filter((_, i) => ids[i] === id), gap: [], repeat: null, fold: null, value: id }));
  }

  const sameMembers = (a, b) => a.length === b.length && a.every((split, k) => ["train", "test"].every((part) => split[part].length === b[k][part].length && split[part].every((row, i) => row === b[k][part][i])));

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
      const best = run.results?.[run.bestIndex] ?? {};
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
    // (Those that were given know more: which repeat a split is of, and which rows lie in its gap.)
    if (supplied) splits = supplied.map((split, k) => ({ ...splits?.[k], ...split }));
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
   * dataset), folds, truth and predicted: a list per response, names (of the
   * responses), classes: whether these are labels } (appearanceData() in
   * writeValidationReport.m).
   */
  function appearances({ cv, splits }, dataset) {
    const rows = splits.flatMap(({ test }) => test);
    const folds = splits.flatMap(({ test }, k) => test.map(() => k + 1));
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
    const ids = whole.flatMap((p) => p.ids);
    if (ids.length !== rows.length) throw apart("The run has not one prediction for each test row of its splits.");
    const strange = rows.findIndex((row, k) => ids[order[k]] !== dataset.ids[row]);
    if (strange >= 0) throw apart(`The predictions are of other samples than the dataset, or of the same in another order: one is of ${ids[order[strange]]}, where the dataset has ${dataset.ids[rows[strange]]}.`);

    const classes = isList(whole[0].labels);
    if (classes) {
      if (!dataset.classes) throw noEvidence("The run is of classes, and the dataset has none: give them with pw.datasets.withClasses(dataset, labels).");
      const labels = whole.flatMap((p) => Array.from(p.labels, labelText));
      return { rows, folds, classes, names: [dataset.className ?? "class"], truth: [rows.map((i) => labelText(dataset.classes[i]))], predicted: [order.map((k) => labels[k])] };
    }
    const theirs = whole[0].responseNames ?? [whole[0].responseName ?? ""];
    const q = theirs.length;
    const own = theirs.map((_, at) => placeOf(dataset.responseNames, { at, names: theirs }));
    if (own.includes(-1)) throw new PatworksError("RESPONSE_MISMATCH", `The run predicts ${theirs.map((name) => shown(name)).join(", ")}, and the dataset has ${dataset.responseNames.map((name) => shown(name)).join(", ")}. (patworks:plot:ResponseMismatch)`, { id: "patworks:plot:ResponseMismatch" });
    const values = whole.flatMap((p) => Array.from(p.values));
    const width = dataset.responseNames.length;
    return { rows, folds, classes, names: own.map((at) => dataset.responseNames[at]), truth: own.map((at) => rows.map((i) => dataset.Y[i * width + at])), predicted: theirs.map((_, j) => order.map((k) => values[k * q + j])) };
  }

  /** The score of every fold, that of the run and how it was scored; a run that has none (crossValidate() without scoring) is scored here. */
  function scoresOf({ cv, splits }, { classes, folds, truth, predicted }) {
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
      const pick = (list) => list.filter((_, k) => keep(k));
      if (classes) return classMetric(pick(truth[0]), pick(predicted[0]), scoring).value ?? NaN;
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
    return { scoring, foldScores, meanScore: mean(foldScores), pooledScore, score: number(cv.score) ?? number(cv.rmse) ?? pooledScore, aggregation: "pooled", workedOut: true };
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

  async function diagnosticsOf({ specimens, conditions, batches }, { rows, folds, truth, predicted, names, classes }, splits) {
    if (!specimens && !conditions && !batches) return null;
    if (conditions && !specimens) throw refused("ValidationSpecimens", "conditions need specimenIds: the scatter within a specimen is what they are compared by.");
    if (classes) throw refused("RegressionDiagnostics", "Statistics per specimen, condition and batch are of numbers, and this run predicts classes.");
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
    return { perFold, shared, scans: named(stats.summary), batches: named(stats.byBatch ?? []), means: named(stats.specimenMeans ?? []), specimens: named(stats.specimenSummary ?? []), repeatability: named(stats.repeatability ?? []) };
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
   *   splits       the design as makeSplits() gave it: it knows the repeats and the
   *                gap rows, which a result does not keep; must be that of the run
   *   confirmation as for report.calibration(): rows whose results the page hides
   *                are refused, unless this says that they are others
   * Returns a content (see the top of reports.js): validation.html,
   * validation.json, samples.csv, predictions.csv, fold-scores.csv, membership.csv,
   * for a nested run inner-membership.csv, and the tables of the statistics.
   */
  async function writeValidationReport(run, dataset, options = {}) {
    const NAME = "writeValidationReport()";
    onlyOptions(NAME, options, ["title", "groups", "specimenIds", "conditions", "batches", "splits", "confirmation"]);
    if (!(dataset instanceof Dataset)) throw noEvidence(`${NAME} takes the dataset that was cross-validated as its second argument; got ${shown(dataset)}.`);
    const title = titleOf(NAME, options, "Cross-validation evidence");
    const [ownRun, own, given] = run instanceof Promise ? [run, dataset, options] : stable([run, dataset, options]);
    return validationContent(NAME, ownRun, own, given, title);
  }

  async function validationContent(NAME, run, dataset, options, title) {
    const flags = noHidden(NAME, dataset, options.confirmation);
    const design = readRun(NAME, run, dataset, options.splits);
    const { kind, cv, searches, splits } = design;
    const n = dataset.rows;
    const held = appearances(design, dataset);
    const counts = (part) => splits.reduce((all, split) => { for (const i of split[part]) all[i]++; return all; }, new Array(n).fill(0));
    const [trained, tested] = [counts("train"), counts("test")];
    if (isList(cv.testCounts) && !(cv.testCounts.length === n && tested.every((v, i) => v === cv.testCounts[i]))) throw apart("The run counts other test rows than its splits have.");
    const scores = scoresOf(design, held);

    const identity = (option, value) => identityOf(NAME, option, value, dataset);
    const groups = identity("groups", options.groups ?? (dataset.groups ? true : null));
    const [specimens, conditions, batches] = ["specimenIds", "conditions", "batches"].map((option) => identity(option, options[option]));
    const labels = dataset.ids.map((SampleID, i) => ({ OriginalRow: i + 1, SampleID, ...(groups ? { Group: groups[i] } : {}), ...(specimens ? { SpecimenID: specimens[i] } : {}), ...(conditions ? { Condition: conditions[i] } : {}), ...(batches ? { Batch: batches[i] } : {}) }));
    const diagnostics = await diagnosticsOf({ specimens, conditions, batches }, held, splits);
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
    const scoring = typeof scores.scoring === "function" ? scores.scoring.name || "a function of the caller" : String(scores.scoring);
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

    if (diagnostics) {
      builder.addSection("Statistics per scan and specimen");
      note(`How to read: ${diagnostics.perFold ? "the statistics are of each fold by itself, as its model is another one, and rows that were tested more than once are kept apart." : "each tested scan counts once."} Scans and specimens count alike; the score of the run keeps its own weights. Bias = mean of prediction − reference.`);
      if (diagnostics.shared) put({ kind: "sentences", style: "normal", lead: "", items: [{ flagged: true, sentence: `${countOf(diagnostics.shared, "fold")} ${diagnostics.shared === 1 ? "has" : "have"} scans of one specimen in training and test: ${diagnostics.shared === 1 ? "its error is" : "their errors are"} too small for a new specimen.` }] });
      table("scan-statistics.csv", diagnostics.scans, "Error per scan", 12);
      if (diagnostics.batches.length) table("batch-statistics.csv", diagnostics.batches, "Error per scan, by batch", 12);
      if (specimens) {
        table("specimen-statistics.csv", diagnostics.specimens, "Error of the means of the specimens, each counted once", 12);
        table("specimen-means.csv", diagnostics.means, "Mean of each specimen", 12);
        table("repeatability.csv", diagnostics.repeatability, "Scatter of the predictions within a specimen", 12);
      }
    }

    builder.addSection("Rows and predictions");
    const responses = held.classes ? `true and predicted class (${held.names[0]})` : `reference values and predictions of ${held.names.map((name) => name || "the response").join(", ")}`;
    table("predictions.csv", predictions, `Every prediction of a left-out row: ${responses}`, 20);
    table("samples.csv", samples, "Every row, and how often it was trained on and tested", 20);
    const [size, innerSize] = [sizeOf(splits), inner ? inner.reduce((sum, own) => sum + sizeOf(own), 0) : 0];
    const cut = (count) => (count > MAX_MEMBERS ? `: the test rows alone, as all ${count} entries are too many; whatever is neither test nor gap of a fold was trained on` : "");
    table("membership.csv", memberRows(splits, labels, {}, size > MAX_MEMBERS), `Which rows each fold was trained on and tested with, in their order${cut(size)}`, 10);
    if (inner) table("inner-membership.csv", inner.flatMap((parts, k) => memberRows(parts, labels, { OuterFold: k + 1 }, innerSize > MAX_MEMBERS)), `The inner folds of each outer fold, by the rows of the dataset${cut(innerSize)}`, 10);
    builder.addNotShown("Pictures", "the map of the splits and the residuals are not drawn yet; the numbers behind them are in the tables");

    const has = (file) => (files.includes(file) ? file : "");
    const summary = {
      Title: title, Type: kind, ModelRefitted: false, Samples: n, Folds: splits.length, TestAppearances: held.rows.length, NeverTested: never, RepeatedTestRows: twice,
      Scoring: typeof scores.scoring === "function" ? settingValue(scores.scoring) : scores.scoring, Aggregation: scores.aggregation, MeanFoldScore: scores.meanScore, PooledScore: scores.pooledScore, SelectedScore: scores.score, FoldScoresWorkedOutHere: scores.workedOut,
      ResponseNames: held.names, SelectedSettings: selections, InnerMembershipFile: has("inner-membership.csv"), Warnings: warnings,
      ...(diagnostics ? { Diagnostics: { Scope: diagnostics.perFold ? "per fold" : "pooled distinct held-out scans", ...(specimens ? { FoldsWithSharedSpecimens: diagnostics.shared } : {}), ScanStatistics: has("scan-statistics.csv"), BatchStatistics: has("batch-statistics.csv"), SpecimenMeans: has("specimen-means.csv"), SpecimenStatistics: has("specimen-statistics.csv"), Repeatability: has("repeatability.csv") } } : {}),
    };
    return content({ name: "validation.html", page: "validation.html", json: ["validation.json", summary] });
  }

  return { validationContent, writeValidationReport };
}

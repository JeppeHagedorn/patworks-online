// Studies that only scripts run: screening many pipelines (pw.screenPLS,
// pw.screenPLSDA), how stable a choice of variables is (pw.selectionStability),
// drawing candidates (pw.sampleParameters), which sample to measure next
// (pw.nextReferenceSample, pw.selectAssayBatch), the summary of a workflow
// (pw.summarizeWorkflow), the error of a whole model search
// (pw.nestedValidate), whether a score could be chance (pw.permutationTest),
// whether two models predict the same samples equally well
// (pw.randomizationTest), the limit of detection (pw.limitOfDetection), whether
// two sets of spectra differ (pw.kernelTwoSampleTest) and how a signal varies
// with the distance in time (pw.variogram). patworks.js loads this file with the
// first call of one of them. No DOM.

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ adaptationCall, adaptationFail, adaptationLabelCodes, adaptationOptions, adaptationWhole, alignedResponses, applySteps, buildPlan, callback, chainPayload, chainPredictions, checkFlat, checkInput, checkReferences, checkSplitGroups, checkStageNames, classMetric, classScoring, computedFeatures, core, countedResponses, countList, cvScores, Dataset, declared, declaredModel, describeScreeningStep, describeWorkflow, emLog, engineCall, engineFailure, engineSteps, fitWarnings, FittedBiasCorrected, FittedClassifier, FittedConformal, FittedEnsemble, isMultiBlock, FittedNativeClassifier, FittedPipeline, flag, foldDesign, foldIdCodes, foldSplits, formatG, frozenCopy, groupCodes, groupsAcrossFolds, inPlace, isPipelineTemplate, isPlainObject, isRefitFitted, labelCodes, labelJSON, labelsOf, labelsTogether, leakWarnings, makeSplits, MAX_PERMUTATIONS, METRIC_NAMES, metricDefinition, missingPredictors, MODELS, namedLabels, namingSplitSeed, nanOf, nativeScore, oneOf, onePredicted, oneResponseModel, oneWeightsOption, onlyOptions, partOfY, PatworksError, pipeline, plainCopy, planOf, pls, plsda, positive, positiveFinite, predictedValues, Predictions, probability, refitPart, report, requireBoolean, requireClasses, requireEngine, requireFinite, requireWhole, resolvePlan, resolveSplit, resolveSteps, responseMatrix, responsePositions, rowsTogether, rowWeights, sameAxis, sameScore, scoreResponse, SCREEN_RESERVED, searching, searchInput, searchScoring, selectionEngineError, selectionError, selectorGroupCodes, severalPart, shown, spectraOf, SPLIT_KEYS, splitCodes, splitRecord, stable, StepChain, uncertaintyError, uncertaintyFailure, unpackResult, viaCopies, viaExtras, wholeNumber, withExtrasModel, workflowError, workflowFolds, workflowOptions, xengine }) {
  /** The ids to give back for `labels` that labelsTogether() may have written otherwise: a list keeps its own. */
  const idsGiven = (given, labels) => (typeof given === "string" ? labels : [...new Set(given)]);

  /** How many variables the model of `fitted` sees. */
  const modelWidth = (fitted) => (computedFeatures.get(fitted) ?? fitted.keptColumns).length;

  const VARIOGRAM_DEFAULTS = { maxLag: null, relative: true, mass: null, nuggetLags: 5, spacing: 1, numIncrements: 1 };

  /**
   * The process variogram of a series measured at equal intervals and Gy's
   * sampling-error variances (patworks.monitoring.variogram): `series` is a
   * list of numbers (one series) or a list of rows (one series per column,
   * rows in process order). Options { maxLag: null (floor(N/2)), relative:
   * true, mass: null (equal), nuggetLags: 5, spacing: 1, numIncrements: 1 }.
   * Returns { lag, distance, V, numPairs, nugget, nuggetTruncated, sill,
   * range, systematic, stratified, random, lotMean, heterogeneity, ... }: one
   * series gives lists and numbers, several give lists of rows and one value
   * per series.
   */
  function variogram(...args) {
    const run = async (series, options = {}) => {
      const o = adaptationOptions("variogram()", options, VARIOGRAM_DEFAULTS);
      const what = "variogram()";
      let rows;
      let cols;
      let data;
      let vector = false;
      if (Array.isArray(series) || ArrayBuffer.isView(series)) {
        const list = Array.from(series);
        if (list.every((v) => typeof v === "number")) {
          vector = true;
          rows = list.length;
          cols = 1;
          data = Float64Array.from(list);
        } else if (list.every((r) => Array.isArray(r) || ArrayBuffer.isView(r)) && list.every((r) => Array.from(r).every((v) => typeof v === "number"))) {
          rows = list.length;
          cols = list[0]?.length ?? 0;
          if (list.some((r) => r.length !== cols) || list.some((r) => Array.from(r).some((v) => Array.isArray(v)))) throw adaptationFail("patworks:monitoring:VariogramInput", "The series must be a vector or a matrix with one series per column.");
          data = Float64Array.from(list.flatMap((r) => Array.from(r)));
          // A single row is a series, as in MATLAB.
          if (rows === 1) {
            vector = true;
            rows = cols;
            cols = 1;
          }
        } else {
          throw adaptationFail("patworks:monitoring:VariogramInput", "The series must be a list of numbers or a list of rows of numbers (one series per column).");
        }
      } else {
        throw adaptationFail("patworks:monitoring:VariogramInput", "The series must be a list of numbers or a list of rows of numbers (one series per column).");
      }
      if (!data.length) throw adaptationFail("MATLAB:validators:mustBeNonempty", "The series must not be empty.");
      if (!data.every(Number.isFinite)) throw adaptationFail("MATLAB:validators:mustBeFinite", "The series must be finite.");
      if (o.maxLag !== null) requireWhole(what, "maxLag", o.maxLag, 1);
      requireBoolean(what, "relative", o.relative);
      requireWhole(what, "nuggetLags", o.nuggetLags, 2);
      if (!positiveFinite(o.spacing)) throw adaptationFail("MATLAB:validators:mustBePositive", `spacing of ${what} must be a positive finite number.`);
      requireWhole(what, "numIncrements", o.numIncrements, 1);
      let mass = new Float64Array(0);
      if (o.mass !== null) {
        const list = Array.isArray(o.mass) || ArrayBuffer.isView(o.mass) ? Array.from(o.mass) : [o.mass];
        if (!list.every((v) => positiveFinite(v))) throw adaptationFail("MATLAB:validators:mustBePositive", "mass must hold positive finite numbers.");
        if (list.length !== rows) throw adaptationFail("patworks:monitoring:VariogramMass", `Mass must hold one positive value per increment (${rows}).`);
        mass = Float64Array.from(list);
      }
      const json = adaptationCall(() => xengine().variogram(data, rows, cols, o.maxLag ?? NaN, o.relative, mass, o.nuggetLags, o.spacing, o.numIncrements), "MONITORING_FAILED");
      const r = JSON.parse(json);
      const column = (m) => (vector ? m.map((row) => row[0]) : m);
      const scalar = (list) => (vector ? nanOf(list[0]) : list.map(nanOf));
      return {
        lag: r.lag,
        distance: r.lag.map((j) => j * o.spacing),
        V: column(r.V),
        numPairs: r.numPairs,
        nugget: scalar(r.nugget),
        nuggetTruncated: vector ? r.nuggetTruncated[0] : r.nuggetTruncated,
        sill: scalar(r.sill),
        range: scalar(r.range),
        systematic: column(r.systematic),
        stratified: column(r.stratified),
        random: scalar(r.random),
        lotMean: scalar(r.lotMean),
        heterogeneity: column(r.heterogeneity),
        relative: o.relative,
        nuggetLags: r.nuggetLags,
        spacing: o.spacing,
        numIncrements: o.numIncrements,
      };
    };
    return viaExtras(run, this, args);
  }

  const KERNEL_TEST_DEFAULTS = { referenceSpecimenIds: null, newSpecimenIds: null, kernelScale: null, numPermutations: 0, seed: 2300, maxKernelBytes: 256 * 1024 * 1024 };

  /**
   * Do two sets of spectra come from the same distribution
   * (patworks.monitoring.kernelTwoSampleTest)? The unbiased squared maximum
   * mean discrepancy with a Gaussian kernel, and with numPermutations a
   * permutation p-value. `reference` and `incoming`: datasets, { X, rows,
   * cols }, lists of rows, or lists of numbers (one variable). Options {
   * referenceSpecimenIds, newSpecimenIds (both or neither: replicate scans are
   * averaged per specimen), kernelScale: null (pooled median distance),
   * numPermutations: 0, seed: 2300, maxKernelBytes: 256 MiB }. The subsets of
   * the permutations are drawn from MATLAB's mt19937ar stream, but not by
   * MATLAB's randperm: p-values match PATworks' in distribution, not draw for
   * draw.
   * warnings: there when a specimen of each side is one number, written in two
   * ways, and both sides are labels.
   */
  function kernelTwoSampleTest(...args) {
    const run = async (reference, incoming, options = {}) => {
      const o = adaptationOptions("kernelTwoSampleTest()", options, KERNEL_TEST_DEFAULTS);
      const what = "kernelTwoSampleTest()";
      const a = spectraOf(reference, "reference");
      const b = spectraOf(incoming, "incoming");
      if (a.cols !== b.cols) throw adaptationFail("patworks:monitoring:KernelWidth", "Both matrices must contain the same features.");
      let scale = o.kernelScale;
      if (Array.isArray(scale) || ArrayBuffer.isView(scale)) {
        if (scale.length !== 1) throw adaptationFail("patworks:monitoring:KernelBandwidth", "Supply one positive kernel bandwidth.");
        scale = scale[0];
      }
      if (scale !== null && !positiveFinite(scale)) throw adaptationFail("MATLAB:validators:mustBePositive", `kernelScale of ${what} must be null or a positive finite number; got ${shown(scale)}.`);
      requireWhole(what, "numPermutations", o.numPermutations, 0);
      if (!adaptationWhole(o.seed, 0) || o.seed > 4294967295) throw adaptationFail("MATLAB:validators:mustBeLessThanOrEqual", `seed of ${what} must be a whole number from 0 to 4294967295; got ${shown(o.seed)}.`);
      requireWhole(what, "maxKernelBytes", o.maxKernelBytes, 1);
      const useIds = o.referenceSpecimenIds !== null;
      if (useIds !== (o.newSpecimenIds !== null)) throw adaptationFail("patworks:monitoring:KernelSpecimens", "Supply specimen identifiers for both populations.");
      let groups = [new Uint32Array(0), new Uint32Array(0)];
      let ids = [[], []];
      let counts = [Array(a.rows).fill(1), Array(b.rows).fill(1)];
      let warnings = [];
      if (useIds) {
        const sides = [
          [reference, o.referenceSpecimenIds, "referenceSpecimenIds", "reference"],
          [incoming, o.newSpecimenIds, "newSpecimenIds", "new"],
        ];
        const together = labelsTogether(sides, (why) => adaptationFail("patworks:monitoring:KernelSpecimens", `A specimen occurs in both populations: ${why}`));
        warnings = together.warnings;
        const coded = together.labels.map((labels, k) => {
          const { rows } = [a, b][k];
          const c = adaptationLabelCodes(labels, rows, "specimen IDs", "patworks:monitoring:KernelSpecimens");
          if (!c.codes) throw adaptationFail("patworks:monitoring:KernelSpecimens", `Supply one specimen ID per row (${rows} rows, ${c.size} IDs).`);
          return c;
        });
        const shared = coded[0].distinct.map(String).filter((id) => coded[1].distinct.map(String).includes(id));
        if (shared.length) throw adaptationFail("patworks:monitoring:KernelSpecimens", `A specimen occurs in both populations (${shared.slice(0, 5).join(", ")}).`);
        groups = coded.map((c) => c.codes);
        ids = coded.map((c, k) => idsGiven(sides[k][1], c.distinct).map(String));
        counts = coded.map((c) => c.counts);
      }
      if (!a.X.every(Number.isFinite) || !b.X.every(Number.isFinite)) throw adaptationFail("MATLAB:validators:mustBeFinite", "The spectra must be finite.");
      const json = adaptationCall(
        () => xengine().kernelTwoSampleTest(a.X, a.rows, b.X, b.rows, a.cols, useIds, groups[0], groups[1], o.numPermutations, scale ?? NaN, o.seed, o.maxKernelBytes),
        "MONITORING_FAILED",
      );
      const r = JSON.parse(json);
      const permuted = o.numPermutations > 0;
      return {
        mmd2: r.mmd2,
        pValue: permuted ? r.pValue : null,
        extremeCount: permuted ? r.extremeCount : null,
        kernel: "Gaussian",
        bandwidth: r.bandwidth,
        kernelScale: r.bandwidth,
        bandwidthMethod: r.bandwidthMethod,
        bandwidthUnits: "Euclidean distance in input feature units",
        unit: useIds ? "specimen" : "row",
        referenceUnits: r.referenceUnits,
        newUnits: r.newUnits,
        referenceScans: a.rows,
        newScans: b.rows,
        referenceSpecimenIds: ids[0],
        newSpecimenIds: ids[1],
        referenceScanCounts: counts[0],
        newScanCounts: counts[1],
        nullStatistics: r.nullStatistics,
        numPermutations: o.numPermutations,
        seed: o.seed,
        estimatedPairwiseBytes: r.estimatedPairwiseBytes,
        ...(warnings.length ? { warnings } : {}),
      };
    };
    return viaExtras(run, this, args);
  }

  const atLeastZero = (value, name) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new PatworksError("INVALID_OPTION", `${name} must be a finite number of at least 0; got ${shown(value)}.`);
    return value;
  };

  /**
   * screenPLS's folds with Groups (`groups`: one label per row, the name of a
   * column, or true for the dataset's): without split options, venetian folds over whole groups,
   * min(5, groups) of them (runScreen's default); with them, an error if a
   * fold puts one group in training and test (checkSplitGroups).
   */
  async function screenFolds(dataset, splitOptions, groups) {
    if (groups === undefined || groups === null || groups === false) return workflowFolds(dataset, splitOptions);
    const given = Object.values(splitOptions).some((v) => v !== undefined);
    let plan;
    if (given) plan = workflowFolds(dataset, splitOptions);
    else {
      const labels = labelsOf(dataset, groups, "groups", "INVALID_OPTION");
      const count = new Set(Array.from(splitCodes(labels, dataset.rows, "Groups") ?? [])).size;
      const design = await makeSplits(dataset.rows, { method: "venetian", numFolds: Math.min(5, count), groups: labels });
      plan = workflowFolds(dataset, { foldIds: design.foldIds });
    }
    checkSplitGroups(dataset, groups, foldSplits(plan.foldIds), "foldIds");
    return plan;
  }

  /**
   * Metadata and SampleMetadata of a workflow (sliceMetadata): `metadata` a
   * plain object given to every call as it is; `sampleMetadata` a plain object
   * of per-row fields (arrays or typed arrays with one entry per row; an
   * entry may itself be a list), sliced to the rows of each call.
   * Field names must differ (patworks:modelSelection:MetadataOverlap); every
   * field needs one row per sample (SampleMetadataSize).
   */
  function rowMetadata(metadata, sampleMetadata, n) {
    const m = metadata ?? {};
    const sm = sampleMetadata ?? {};
    if (!isPlainObject(m)) throw new PatworksError("INVALID_OPTION", "metadata must be an object.");
    if (!isPlainObject(sm)) throw new PatworksError("INVALID_OPTION", "sampleMetadata must be an object of per-row fields.");
    const names = Object.keys(sm);
    if (names.some((k) => Object.hasOwn(m, k))) throw workflowError("patworks:modelSelection:MetadataOverlap", "Metadata and SampleMetadata must use different field names.");
    for (const k of names) {
      const v = sm[k];
      if (!v || typeof v !== "object" || typeof v.length !== "number" || v.length !== n) {
        throw workflowError("patworks:modelSelection:SampleMetadataSize", `SampleMetadata.${k} must have one row per sample.`);
      }
    }
    const metadataCopy = frozenCopy(m);
    return {
      metadata: metadataCopy,
      names,
      slice: (rows) => Object.freeze(Object.fromEntries(names.map((k) => [k, ArrayBuffer.isView(sm[k]) ? sm[k].constructor.from(rows, (i) => sm[k][i]) : rows.map((i) => plainCopy(sm[k][i]))]))),
    };
  }

  /**
   * selectionStability's XAxis: metadata.xAxis (or XAxis), one finite number
   * per variable; else the dataset's axis (PATworks' unwrapData puts the data's
   * axis in Metadata.XAxis), and 1..p only without one.
   */
  function stabilityAxis(metadata, p, axis) {
    const given = metadata.xAxis ?? metadata.XAxis;
    if (given === undefined) return axis && axis.length === p ? Array.from(axis) : Array.from({ length: p }, (_, j) => j + 1);
    const list = given && typeof given.length === "number" ? Array.from(given) : null;
    if (!list || list.length !== p || !list.every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw workflowError("patworks:modelSelection:StabilityAxis", "XAxis must match original feature columns.");
    }
    return list;
  }

  const SUMMARY_OPTIONS = ["test", "crossValidation", "groups", "confidence", "responseUnits", "axisUnits", "prettyJSON"];

  /**
   * regressionMetricsSummary: predictionMetrics of one response, and its RPD
   * (reference SD / RMSE of the same rows) with the label that says which rows.
   * Of `q` responses, row by row, the means over them, with referenceSD and
   * rpdPerOutput of each.
   */
  function workflowMetrics(truth, predicted, label, q = 1) {
    if (q > 1) {
      const each = Array.from({ length: q }, (_, j) => {
        const own = (list) => list.filter((_, k) => k % q === j);
        return workflowMetrics(own(truth), own(predicted), label);
      });
      const mean = (name) => each.reduce((sum, one) => sum + one[name], 0) / q;
      const means = ["rmse", "mae", "r2", "bias", "sep", "syx", "slope", "intercept", "rpd"];
      return { ...each[0], ...Object.fromEntries(means.map((name) => [name, mean(name)])), referenceSD: each.map((one) => one.referenceSD), rpdPerOutput: each.map((one) => one.rpd) };
    }
    const v = engineCall("EVALUATE_FAILED", () => xengine().predictionMetrics(Float64Array.from(truth), Float64Array.from(predicted)));
    const m = Object.fromEntries(METRIC_NAMES.map((name, k) => [name, v[k]]));
    return {
      label,
      rmse: m.rmse,
      mae: m.mae,
      r2: m.r2,
      bias: m.bias,
      sep: m.sep,
      syx: m.syx,
      slope: m.slope,
      intercept: m.intercept,
      rpd: m.rpd,
      rpdLabel: label.replace("RMSE", "RPD"),
      rpdDenominator: "rmse",
      referenceSD: m.referenceSD,
      rpdPerOutput: [m.rpd],
      numSamples: m.numSamples,
    };
  }

  /** The name in PATworks of a fitted model that is no pipeline and predicts numbers of a dataset; else undefined. */
  const aroundOthers = (fitted) => [[FittedEnsemble, "PredictionEnsemble"], [FittedBiasCorrected, "BiasCorrectedRegressor"], [FittedConformal, "SplitConformalRegressor"]].find(([kind]) => fitted instanceof kind)?.[1];

  /**
   * Port of patworks.diagnostics.summarizeWorkflow: one object (and its JSON
   * text) describing a fitted pipeline and its checks. `fitted` is a fitted
   * pipeline that ends with a regression model or with a classifier, or a model
   * around others: a predictionEnsemble(), a biasCorrected() or a
   * splitConformal(), which is one step by its own name and of whose models
   * within nothing is told, as in PATworks. `calibration` is the dataset it was fitted on. options:
   *   test             an external test dataset (references needed)
   *   crossValidation  a crossValidate result (also with splits)
   *   groups           calibration group per row (true: the dataset's; or the name of a column), counted only
   *   confidence       of the T² and Q triage limits (0.95)
   *   responseUnits, axisUnits   recorded in data (default: the dataset's)
   *   prettyJSON       indent the JSON text (true)
   * Returns { summary, json }: summary has schemaVersion
   * "patworks.workflowSummary.v1", model (task, algorithm, steps with roles,
   * numComponents, maxStableComponents (null where the model has none), feature
   * counts, and per component the explained variance in % of X, of pls(),
   * plsda() and pcr(), and of y, of the first two), data (sample counts, groups, axis span), performance
   * (calibration, crossValidation, externalTest; for regression each with
   * rpd = referenceSD / rmse of the same rows, rpdDenominator "rmse",
   * rpdLabel RPDC, RPDCV or RPDP, rpdPerOutput and numSamples; for classes
   * accuracy, balancedAccuracy and notAssigned: the rows that simca() gives no
   * class, which count as wrong), outlierTriage (pls()
   * only, from fitted.sampleDiagnostics: limits and the calibration rows that
   * are good-leverage anchors, spectral-residual anomalies and influential
   * assay suspects, as 0-based rows and ids; available false with the error
   * when it fails) and warnings ({ code, severity, message, remediation }).
   * Of a model of several responses every metric is the mean over them, but
   * for referenceSD and rpdPerOutput, which have a value of each; data has
   * their names and units, a warning says where these differ; the studentized residuals and Cook's distances of
   * outlierTriage are those of the first, which its `response` names
   * (PATworks' ResponseIndex).
   */
  function summarizeWorkflow(...args) {
    const run = async (fitted, calibration, options = {}) => {
      const o = workflowOptions("summarizeWorkflow", options, SUMMARY_OPTIONS);
      const around = aroundOthers(fitted);
      if (isMultiBlock(fitted)) throw new PatworksError("INVALID_OPTION", `summarizeWorkflow describes a model of one matrix of spectra, and a multiBlockRegressor() model predicts named blocks (${fitted.blockNames.join(", ")}), in PATworks too. Its diagnostics(blocks) has the errors of each response. (patworks:diagnostics:NotFitted)`, { id: "patworks:diagnostics:NotFitted" });
      const { kind } = around ? { kind: "regression" } : declaredModel({ op: fitted?.modelType });
      const classifier = kind === "classifier";
      if (!classifier && kind !== "regression") {
        throw new PatworksError("INVALID_OPTION", `summarizeWorkflow needs a fitted pipeline that ends with a regression model or a classifier, or a fitted predictionEnsemble(), biasCorrected() or splitConformal() (await pipeline.fit(dataset)); got ${describeWorkflow(fitted)}. (patworks:diagnostics:NotFitted)`, { id: "patworks:diagnostics:NotFitted" });
      }
      if (around ? fitted.disposed || ("handle" in fitted && !fitted.handle) : !fitted.model) throw new PatworksError("STALE_HANDLE", around ? "This fitted model was disposed." : "This fitted pipeline was disposed.");
      if (!(calibration instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "summarizeWorkflow needs the calibration dataset.");
      const cv = o.crossValidation;
      if (cv !== undefined && (cv === null || typeof cv !== "object" || Array.isArray(cv))) {
        throw workflowError("patworks:diagnostics:InvalidCrossValidation", "CrossValidation must be a crossValidate result.");
      }
      const several = fitted.responseNames?.length > 1 ? fitted.responseNames : null;
      const q = several?.length ?? 1;
      const held = cv?.pooledPredictions ?? cv?.predictions;
      const crossed = held?.responseNames;
      if (several && held && !(crossed?.length === q && several.every((name, j) => name === crossed[j]))) throw new PatworksError("SEVERAL_RESPONSES", `crossValidation is of ${crossed ? countedResponses(crossed, " responses") : held.responseName ? JSON.stringify(held.responseName) : "one response"}, and the model predicts ${countedResponses(several)}: give the crossValidate() of the data it was fitted on.`, { responses: crossed ?? [held.responseName] });
      if (!classifier && !several && crossed?.length > 1) throw new PatworksError("SEVERAL_RESPONSES", `crossValidation is of ${countedResponses(crossed, " responses")}, its scores the means over them, and the model predicts only ${fitted.responseName ? JSON.stringify(fitted.responseName) : "one"}: give the crossValidate() of the data it was fitted on.`, { responses: crossed });
      const confidence = o.confidence ?? 0.95;
      if (typeof confidence !== "number" || !(confidence > 0 && confidence < 1)) throw new PatworksError("INVALID_OPTION", `confidence must lie between 0 and 1; got ${shown(confidence)}.`);
      const test = o.test;
      if (test !== undefined && !(test instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "test must be a dataset.");
      const referencesOf = (data, called) => {
        if (several) return severalPart.now.referencesOf({ model: true, axis: fitted.axis, steps: fitted.steps, responseNames: several }, data, "summarizeWorkflow()", { called });
        checkReferences(fitted, data, called);
        return data.y;
      };
      const [truth, testTruth] = classifier ? [] : [referencesOf(calibration, "calibration"), test && referencesOf(test, "test")];
      const nCal = calibration.rows;
      const pRaw = calibration.cols;
      const steps = around ? [{ op: around }] : fitted.steps;
      const selectsVariables = (step) => ((d) => ["subset", "chosen"].includes(d.output) && d.item !== "smoother")(declared(step));
      const roles = steps.map((step, k) => (k === steps.length - 1 ? "estimator" : selectsVariables(step) ? "selector" : "preprocessor"));
      const hasSelector = roles.includes("selector");
      const last = steps[steps.length - 1];
      // One number, as PATworks takes it: a count per class (simca()) or per view (sport()) is none.
      const given = last.components ?? last.numComponents ?? fitted.numComponents; // (of cls() and pacls() the pure spectra)
      const count = given?.length === 1 ? given[0] : given; // (a list of one is one number in MATLAB: sport() with one view)
      const numComponents = typeof count === "number" ? count : null;
      const maxStable = fitted.maxStableComponents ?? null;
      const percent = (shares) => Array.from(shares ?? [], (v) => Math.round(100 * v * 1e4) / 1e4);
      const total = (list) => list.reduce((t, v) => t + v, 0);
      const expX = percent(fitted.explainedX ?? fitted.explainedVarianceRatio);
      const expY = percent(fitted.explainedY);
      const model = {
        topLevelClass: around ?? "Pipeline",
        estimator: last.op,
        task: classifier ? "classification" : "regression",
        // As summarizeWorkflow.m, string(finalEst.Algorithm): PLS's 1, 2, "simpls" or "dspls", PLS-DA's 1 or 2, that of CLS; "" for the others, which have no such property.
        algorithm: last.op === "pls1" ? { ikpls1: "1", ikpls2: "2" }[last.algorithm ?? "ikpls1"] ?? String(last.algorithm) : last.op === "plsda" ? String(last.algorithm ?? 1) : last.op === "cls" ? last.algorithm : "",
        numSteps: steps.length,
        steps: steps.map((step, k) => ({ index: k, op: step.op, role: roles[k] })),
        numComponents,
        maxStableComponents: maxStable,
        rawFeatureCount: pRaw,
        modeledFeatureCount: !around && (hasSelector || !fitted.keptColumns) ? modelWidth(fitted) : pRaw,
        explainedXVariancePct: expX,
        cumulativeXVariancePct: total(expX),
        explainedYVariancePct: expY,
        cumulativeYVariancePct: total(expY),
      };
      let numGroups = 0;
      if (o.groups !== undefined && o.groups !== null && o.groups !== false) {
        numGroups = new Set(Array.from(labelsOf(calibration, o.groups, "groups", "INVALID_OPTION"))).size;
      }
      const axis = Array.from(calibration.axis);
      const data = {
        calibrationSamples: nCal,
        externalTestSamples: test ? test.rows : 0,
        distinctCalibrationGroups: numGroups,
        xAxisSpan: axis.length ? [core.least(axis), core.greatest(axis)] : [],
        xAxisUnits: o.axisUnits ?? calibration.axisUnit ?? "",
        responseUnits: o.responseUnits ?? (several ? fitted.responseUnits.slice() : calibration.responseNames.length > 1 ? "" : calibration.responseUnit) ?? "", // (where the model predicts classes, none of several)
        ...(several ? { responseNames: several.slice() } : {}),
      };
      const performance = { calibration: {}, crossValidation: {}, externalTest: {} };
      const warnings = [];
      const warn = (code, severity, message, remediation) => warnings.push({ code: `patworks:diagnostics:${code}`, severity, message, remediation });
      const classScores = (truth, labels) => ({ accuracy: nativeScore(truth, labels, "accuracy"), balancedAccuracy: nativeScore(truth, labels, "balancedAccuracy"), notAssigned: labels.filter((label) => label === null).length });
      if (classifier) {
        const p = await fitted.predict(calibration);
        performance.calibration = classScores(requireClasses(calibration, "summarizeWorkflow"), p.labels);
      } else {
        requireFinite(calibration, { response: !several });
        const p = await fitted.predict(calibration);
        performance.calibration = workflowMetrics(Array.from(truth), Array.from(p.values), "RMSEC", q);
      }
      if (cv) {
        const entry = {};
        const mean = cv.meanScore;
        const pooled = cv.pooledScore ?? (cv.rmse !== undefined ? cv.rmse : cv.score);
        if (mean !== undefined) entry.meanScore = mean;
        if (pooled !== undefined) entry.pooledScore = pooled;
        entry.metric = cv.scoring ?? (cv.rmse !== undefined ? "rmse" : undefined);
        entry.numFolds = cv.foldScores?.length ?? cv.numFolds ?? cv.numSplits;
        const pooledPredictions = cv.pooledPredictions ?? (cv.predictions && !cv.predictions.labels ? cv.predictions : null);
        if (!classifier && pooledPredictions?.ids) {
          const pos = new Map(calibration.ids.map((id, i) => [id, i]));
          const known = pooledPredictions.ids.flatMap((id) => Array.from({ length: q }, (_, j) => truth[pos.get(id) * q + j]));
          const values = Array.from(pooledPredictions.values);
          if (known.length && known.every(Number.isFinite) && values.every(Number.isFinite)) {
            const { label: _label, mae: _mae, r2: _r2, ...m } = workflowMetrics(known, values, "RMSECV", q);
            Object.assign(entry, m);
          }
        }
        performance.crossValidation = entry;
      }
      const hasTest = Boolean(test && test.rows);
      if (hasTest) {
        if (classifier) {
          const p = await fitted.predict(test);
          performance.externalTest = classScores(requireClasses(test, "summarizeWorkflow"), p.labels);
        } else {
          requireFinite(test, { response: !several });
          const p = await fitted.predict(test);
          performance.externalTest = workflowMetrics(Array.from(testTruth), Array.from(p.values), "RMSEP", q);
          if (performance.calibration.rmse > 0) performance.externalTest.overfitRatio = performance.externalTest.rmse / performance.calibration.rmse;
        }
      }
      let outlierTriage = { available: false };
      if (!classifier && fitted.modelType === "pls1") {
        try {
          const d = await fitted.sampleDiagnostics(calibration, { confidence, trainingRows: calibration.ids });
          const pick = (archetype) => d.rows.filter((r) => r.training && r.archetype === archetype);
          const asRows = (list) => ({ rows: list.map((r) => r.position), ids: list.map((r) => r.id) });
          const good = pick("good-leverage");
          const spectral = pick("spectral-residual");
          const suspects = pick("influential-assay-suspect");
          outlierTriage = {
            available: true,
            confidence,
            ...(several ? { response: d.response } : {}),
            limits: { t2CalibrationLimit: d.limits.t2Calibration, t2PredictionLimit: d.limits.t2Prediction, qCritical: d.limits.q, cooksDCutoff: d.limits.cooksDistance, confidence, stableComponents: d.limits.stableComponents },
            goodLeverageAnchors: asRows(good),
            spectralResidualAnomalies: asRows(spectral),
            influentialAssaySuspects: asRows(suspects),
          };
          if (suspects.length) {
            warn("InfluentialAssaySuspects", "warning", `${suspects.length} calibration sample(s) show high Cook's D and studentized Y discrepancy${several ? ` of ${d.response}` : ""} (${suspects.map((r) => r.id).join(", ")}).`, "Audit reference laboratory assays and sample-ID alignment before adding components or discarding spectra.");
          }
          if (good.length) {
            warn("GoodLeverageAnchorsPresent", "info", `${good.length} high-T^2 sample(s) sit cleanly on the inner relation (${good.map((r) => r.id).join(", ")}).`, "Retain good-leverage extreme concentration anchors; do not remove based on T^2 alone.");
          }
        } catch (error) {
          outlierTriage.error = error?.message ?? String(error);
          warn("TriageFailed", "warning", `Outlier triage failed: ${outlierTriage.error}`, "Check the model, responses and metadata passed to summarizeWorkflow.");
        }
      }
      // (PATworks has no such warning.)
      if (several && Array.isArray(data.responseUnits) && new Set(data.responseUnits.filter(Boolean)).size > 1) {
        warn("MixedResponseUnits", "info", `The errors are means over responses in different units (${data.responseUnits.map((unit, j) => `${several[j]}: ${unit || "no unit"}`).join(", ")}), so the one with the largest numbers decides them.`, "Read rpdPerOutput, which has no unit; referenceSD / rpdPerOutput is the RMSE of each response, and pw.evaluate(data, predictions) gives all its errors.");
      }
      if (Number.isFinite(numComponents) && nCal < 4 * numComponents) {
        warn("HighComplexityRatio", "warning", `Calibration sample-to-component ratio (${nCal} / ${numComponents} = ${(nCal / numComponents).toFixed(1)}) is below 4:1.`, "Verify retained components with grouped/chronological cross-validation and ScoreTolerance parsimony.");
      }
      if (Number.isFinite(maxStable) && Number.isFinite(numComponents) && maxStable < numComponents) {
        warn("UnstableLatentComponents", "warning", `Only ${maxStable} of ${numComponents} requested latent components are numerically stable.`, "Refit with NumComponents <= MaxStableComponents.");
      }
      if (!cv && !hasTest) {
        warn("MissingValidationCohort", "warning", "Only in-sample calibration metrics are present (no CrossValidation or XTest/YTest supplied).", "Evaluate out-of-sample error with grouped/forward crossValidate, nestedValidate, or an independent lot holdout.");
      }
      if (performance.externalTest.overfitRatio > 2) {
        warn("LargeGeneralizationGap", "warning", `External RMSEP is ${performance.externalTest.overfitRatio.toFixed(2)}x larger than calibration RMSEC.`, "Check for excess latent components, lot/instrument drift, or ungrouped replicate leakage.");
      }
      const summary = frozenCopy({ schemaVersion: "patworks.workflowSummary.v1", toolbox: "PATworks Online (port of PATworks 004e1f4)", model, data, performance, outlierTriage, warnings });
      const finite = (_, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v);
      return { summary, json: JSON.stringify(summary, finite, (o.prettyJSON ?? true) ? 2 : undefined) };
    };
    return viaCopies(run, this, args);
  }

  const LOD_OPTIONS = ["multiplier", "alpha", "beta", "loqFactor", "spectralVariance", "blankSpectra", "responseVariance", "cvPredictions", "test", "legacy", "response"];

  /** What the limits of every response of a model have in common; the other fields are of one. */
  const COMMON = ["spectralVariance", "numCalibrationSamples", "numModelVariables", "geometryRank", "multiplier", "leverage", "spectralVarianceSource", "responseVarianceSource"];
  const inCommon = (limits) => Object.fromEntries(COMMON.map((key) => [key, limits[key]]));
  const ofResponse = (limits) => Object.fromEntries(Object.entries(limits).filter(([key]) => !COMMON.includes(key)));

  /** The cross-validated predictions `given` of the responses `names` for the rows of `dataset`, row by row: found by id and by name where they say these, else in the order of both. */
  function predictedApart(given, dataset, names) {
    const wrong = (message) => uncertaintyError("patworks:metrics:LODCVPredictions", `CVPredictions must match calibration responses: ${message}.`);
    const { values, rows, cols, names: own, ids } = responseMatrix(given, "cvPredictions");
    if (cols !== names.length) throw wrong(`the model predicts ${countedResponses(names)}, and these are of ${cols}. Give the predictions of crossValidate(), or rows of ${names.length} numbers`);
    if (!ids && rows !== dataset.rows) throw wrong(`they have ${rows} rows, and the dataset ${dataset.rows}`);
    const at = new Map((ids ?? dataset.ids).map((id, i) => [id, i]));
    if (at.size !== rows) throw wrong(`${rows} rows are for ${at.size} different ids, as those of repeated folds are; give the predictions of one repeat, or their means`);
    const absent = dataset.ids.filter((id) => !at.has(id));
    if (absent.length) throw wrong(`no prediction for ${absent.map((id) => JSON.stringify(id)).join(", ")}`);
    return partOfY(values, cols, dataset.ids.map((id) => at.get(id)), own ? responsePositions({ responseNames: own }, names) : [...names.keys()]);
  }

  /** Spectra of `dataset` as `model`'s final estimator sees them (after its preprocessing). */
  function estimatorInput(model, dataset, what) {
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", `${what} must be a dataset.`);
    if (!sameAxis(dataset.axis, model.axis)) throw new PatworksError("AXIS_MISMATCH", `${what} is not on the model's axis.`);
    requireFinite(dataset);
    return applySteps(model.preprocessor, model.steps, dataset);
  }

  /**
   * Port of patworks.metrics.limitOfDetection (Allegrini and Olivieri 2014):
   * the detection and quantitation limits of a fitted pls(), pcr() or mlr()
   * pipeline, of one response or of several, from its calibration rows
   * `dataset`. For the regression vector b
   * (sensitivity 1/||b||), spectral noise variance var_x, reference-error
   * variance var_y and the leverage h0 of a blank,
   *   LOD = multiplier * sqrt(var_x (1 + h0) ||b||^2 + h0 var_y),
   *   LOQ = loqFactor * LOD,
   * with h0 between h0Min and h0Max (a multivariate blank's leverage is not
   * unique), so the result is an interval [lodMin, lodMax]. Limits refer to
   * the spectra after the pipeline's preprocessing. Options (PATworks'):
   *   multiplier        k (default 3.3); null derives it from alpha and beta
   *                     (z_(1-alpha) + z_(1-beta), 3.29 for 0.05 each)
   *   alpha, beta       false-positive and false-negative rates (0.05)
   *   loqFactor         10/3.3
   *   spectralVariance  var_x; default: calibration X residuals' sum of
   *                     squares over (n-1-A)(p-A) (required for mlr())
   *   blankSpectra      a dataset of blanks to estimate var_x from instead
   *   responseVariance  var_y; default: calibration residuals' SSE / (n-A-1)
   *   cvPredictions     cross-validated predictions of the dataset's rows
   *                     (e.g. crossValidate(...).predictions): their MSE is
   *                     var_y; { ids, values } has one value for every id
   *   test              an independent test dataset: adds testPseudounivariateLod
   *   legacy            the older conventions (needs blankSpectra and test)
   *   response          of several responses, those whose limits are asked for:
   *                     a name, a place from 0, or a list (default all)
   * Returns lodMin, lodMax, loqMin, loqMax, pseudounivariateLod/Loq (the
   * univariate limit of the predicted-vs-reference line), sensitivity,
   * analyticalSensitivity, h0Min, h0Max, leverage (per calibration row),
   * spectralVariance, responseVariance and their sources, defined and reason.
   * The default var_y comes from the calibration fit and is optimistic; pass
   * cvPredictions for a realistic one.
   *
   * Of several responses all have the spectra, the leverages and var_x in
   * common, and `perResponse` has for each asked for { response (its name),
   * responseUnit, lodMin, ... reason }: all that depends on the reference
   * values. The dataset and `test` have the references of all of them, found by
   * name; `responseVariance` is one number, or a list in the order of
   * model.responseNames; `cvPredictions` are those of crossValidate(), or rows
   * of numbers in that order.
   */
  function limitOfDetection(...args) {
    const run = async (model, dataset, options = {}) => {
      const o = workflowOptions("limitOfDetection", options, LOD_OPTIONS);
      const names = severalPart.now?.isFitted(model) && ["pls1", "pcr", "mlr"].includes(model.modelType) ? model.responseNames : null; // (of several responses)
      if (!(names || model instanceof FittedPipeline) || !model.model) {
        throw uncertaintyError("patworks:metrics:LODModel", names || model instanceof FittedPipeline ? "This fitted pipeline was disposed." : "Use a fitted pls(), pcr() or mlr() pipeline (after fit()).");
      }
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "limitOfDetection needs the calibration rows as a dataset.");
      /** The references of the rows of `data`, called `what`, of all that the model predicts, row by row. */
      const references = (data, what) => {
        if (names) return severalPart.now.referencesOf(model, data, "limitOfDetection()", { called: what, some: () => `Give ${what} with all of them; { response } then picks those whose limits you want.` });
        checkReferences(model, data, what);
        requireFinite(data, { response: true });
        return Float64Array.from(data.y);
      };
      const y = references(dataset, "data");
      const z = estimatorInput(model, dataset, "The calibration dataset");
      const asked = !names ? null : o.response === undefined || (Array.isArray(o.response) && !o.response.length) ? [...names.keys()] : responsePositions(model, o.response);
      if (names && new Set(asked).size < asked.length) throw uncertaintyError("patworks:metrics:LODResponseColumns", `response must name each response once; got ${shown(o.response)}.`);
      if (!names && o.response !== undefined && !(o.response === 1 || (Array.isArray(o.response) && o.response.length === 1 && o.response[0] === 1))) {
        throw new PatworksError("INVALID_OPTION", "These models have one response: response can only be 1.");
      }
      const settings = {
        multiplier: o.multiplier === null ? null : positive(o.multiplier ?? 3.3, "multiplier"),
        alpha: probability(o.alpha ?? 0.05, "alpha"),
        beta: probability(o.beta ?? 0.05, "beta"),
        loqFactor: positive(o.loqFactor ?? 10 / 3.3, "loqFactor"),
        legacy: flag(o.legacy ?? false, "legacy"),
      };
      if (o.spectralVariance !== undefined) settings.spectralVariance = atLeastZero(o.spectralVariance, "spectralVariance");
      if (o.responseVariance !== undefined) {
        const own = names && typeof o.responseVariance?.length === "number" ? Array.from(o.responseVariance) : null;
        if (own && own.length !== names.length) throw new PatworksError("INVALID_OPTION", `responseVariance must be one number, or one for each of ${countedResponses(names)}, also where { response } picks some; got ${own.length}. (patworks:metrics:LODResponseVariance)`, { id: "patworks:metrics:LODResponseVariance" });
        settings.responseVariance = own ? own.map((v) => atLeastZero(v, "responseVariance")) : atLeastZero(o.responseVariance, "responseVariance");
      }
      let blank = new Float64Array(0);
      let blankRows = 0;
      if (o.blankSpectra !== undefined) {
        blank = estimatorInput(model, o.blankSpectra, "blankSpectra");
        blankRows = o.blankSpectra.rows;
      }
      let cv = new Float64Array(0);
      if (o.cvPredictions !== undefined && names) cv = predictedApart(o.cvPredictions, dataset, names);
      else if (o.cvPredictions !== undefined) {
        const given = o.cvPredictions;
        onePredicted(given, "cvPredictions", "the model predicts", model.responseName);
        if (given && Array.isArray(given.ids) && given.values && !(given.cols > 1)) {
          const position = new Map(given.ids.map((id, k) => [id, k]));
          const n = given.values.length;
          if (n !== given.ids.length || position.size !== n) {
            throw uncertaintyError("patworks:metrics:LODCVPredictions", `CVPredictions must match calibration responses, one value for every id: ${n === given.ids.length ? `${n} predictions are for ${position.size} different ids, as those of repeated folds are; give the predictions of one repeat, or their means` : `${given.ids.length} ids have ${n} values`}.`);
          }
          cv = Float64Array.from(dataset.ids, (id) => {
            if (!position.has(id)) throw uncertaintyError("patworks:metrics:LODCVPredictions", `CVPredictions must match calibration responses: no prediction for "${id}".`);
            return given.values[position.get(id)];
          });
        } else if (given && typeof given.length === "number" && given.length === dataset.rows) {
          cv = Float64Array.from(given);
        } else {
          throw uncertaintyError("patworks:metrics:LODCVPredictions", "CVPredictions must match calibration responses (one per row of the dataset).");
        }
      }
      if (!cv.every(Number.isFinite)) throw new PatworksError("NON_FINITE", "cvPredictions must be finite.");
      let testY = new Float64Array(0);
      let testPred = new Float64Array(0);
      const hasTest = o.test !== undefined;
      if (hasTest) {
        if (!(o.test instanceof Dataset)) throw uncertaintyError("patworks:metrics:LODTestResponses", "test must be a dataset with reference values.");
        testY = references(o.test, "test");
        // (Without an await: the caller may dispose of the model after the call.)
        testPred = predictedValues(model, { X: estimatorInput(model, o.test, "test"), ids: o.test.ids, gaps: null, warnings: [] }).values;
      }
      let result;
      try {
        const { each } = model.model; // (of pcr() and mlr() of several, a model for each response)
        if (each) result = asked.map((j) => {
          const own = (values) => partOfY(values, names.length, [...Array(values.length / names.length).keys()], [j]);
          const { responseVariance } = settings;
          const ownSettings = { ...settings, ...(Array.isArray(responseVariance) ? { responseVariance: responseVariance[j] } : {}) };
          return unpackResult(each[j].limitOfDetection(z, dataset.rows, modelWidth(model), own(y), JSON.stringify(ownSettings), blank, blankRows, own(cv), own(testY), own(testPred), hasTest));
        });
        else if (names) result = unpackResult(model.model.limitsOfDetection(z, dataset.rows, y, Uint32Array.from(asked), JSON.stringify(settings), blank, blankRows, cv, testY, testPred, hasTest));
        else result = await withExtrasModel(model, (m) =>
          unpackResult(m.limitOfDetection(z, dataset.rows, modelWidth(model), y, JSON.stringify(settings), blank, blankRows, cv, testY, testPred, hasTest)),
        );
      } catch (error) {
        throw uncertaintyFailure(error, "LOD_FAILED");
      }
      // PATworks takes X and Y and cannot tell; here the ids can: limits from
      // rows other than the model's own calibration rows describe another set.
      // The same rows in any order give the same limits: compare the ids as sets.
      const fittedIds = new Set(model.calibration.ids);
      const foreign = dataset.ids.filter((id) => !fittedIds.has(id)).length;
      const calibrationMatchesFit = dataset.rows === fittedIds.size && foreign === 0;
      const warnings = calibrationMatchesFit
        ? []
        : [
            `The dataset is not the model's calibration rows (${dataset.rows} rows given, ${fittedIds.size} fitted, ${foreign} of the given ids not among the fitted ones${foreign === 0 ? `, ${fittedIds.size - dataset.rows} fitted rows missing` : ""}): the limits use the leverages and residuals of these rows, not of the calibration.`,
          ];
      return {
        ...(names ? inCommon(result[0]) : result),
        calibrationMatchesFit,
        warnings,
        ...(names
          ? { responseNames: names, responseUnits: model.responseUnits, perResponse: result.map((limits, k) => ({ response: names[asked[k]], responseUnit: model.responseUnits[asked[k]], ...ofResponse(limits) })) }
          : { response: 1, responseName: model.responseName, responseUnit: model.responseUnit }),
        ids: dataset.ids.slice(),
        alpha: settings.alpha,
        beta: settings.beta,
        loqFactor: settings.loqFactor,
        legacy: settings.legacy,
        sensitivityDomain: "estimator-input-after-prefix",
        leverageConvention: settings.legacy ? "legacy-observed-response-approximation" : "exact-fitted-zero-response-plane",
        pseudounivariateConvention: settings.legacy ? "legacy-reference-on-predicted" : "predicted-on-reference",
        assumptions: "Local linear calibration geometry and scalar isotropic spectral noise in the stated estimator-input domain",
        reference: "Allegrini and Olivieri (2014), DOI 10.1021/ac501786u",
      };
    };
    return viaCopies(run, this, args);
  }

  /** A matrix argument: a Dataset (its spectra), rows of numbers, { values, rows, cols } or one column of numbers. */
  function numericMatrix(input, what) {
    if (input instanceof Dataset) return { values: Float64Array.from(input.X), rows: input.rows, cols: input.cols };
    if (input && typeof input === "object" && !Array.isArray(input) && !ArrayBuffer.isView(input) && "values" in input) {
      const values = Float64Array.from(input.values);
      const cols = input.cols ?? 1;
      const rows = input.rows ?? values.length / cols;
      if (!Number.isInteger(cols) || cols < 1 || !Number.isInteger(rows) || rows * cols !== values.length) {
        throw new PatworksError("SHAPE_MISMATCH", `${what}: ${values.length} values do not fill ${rows} rows of ${cols} columns.`);
      }
      return { values, rows, cols };
    }
    if (!input || typeof input.length !== "number") throw new PatworksError("INVALID_OPTION", `${what} must be a dataset, rows of numbers, { values, rows, cols } or a list of numbers.`);
    const list = Array.from(input);
    if (list.length && list.every((row) => Array.isArray(row) || ArrayBuffer.isView(row))) {
      const cols = list[0].length;
      if (!cols || list.some((row) => row.length !== cols)) throw new PatworksError("SHAPE_MISMATCH", `${what}: every row must have the same, non-zero number of values.`);
      return { values: Float64Array.from(list.flatMap((row) => Array.from(row))), rows: list.length, cols };
    }
    if (!list.every((v) => typeof v === "number")) throw new PatworksError("INVALID_OPTION", `${what} must hold numbers.`);
    return { values: Float64Array.from(list), rows: list.length, cols: 1 };
  }

  /** One number per row: a list, a Dataset (its y) or a Predictions object (its values). */
  function numericVector(input, what) {
    onePredicted(input, what, "this function takes");
    if (input instanceof Dataset) return Float64Array.from(input.y);
    if (input instanceof Predictions) return Float64Array.from(input.values);
    if (!input || typeof input.length !== "number" || !Array.from(input).every((v) => typeof v === "number")) {
      throw new PatworksError("INVALID_OPTION", `${what} must be a list of numbers, a dataset or predictions.`);
    }
    return Float64Array.from(input);
  }

  /**
   * Labels coded by first appearance (PATworks' splitLabelCodes): one
   * string, number or boolean per row, all of one kind, none missing.
   */
  function selectionLabelCodes(values, rows, name, id) {
    const list = Array.from(values ?? []);
    const kinds = new Set(list.map((v) => typeof v));
    if (list.length !== rows || kinds.size !== 1 || !["string", "number", "boolean"].includes([...kinds][0]) || list.some((v) => (typeof v === "number" && !Number.isFinite(v)) || (typeof v === "string" && !v.trim()))) {
      throw selectionError(id, `${name} must contain one numeric or text label per sample, none missing.`);
    }
    const first = new Map();
    const codes = Uint32Array.from(list, (v) => {
      if (!first.has(v)) first.set(v, first.size);
      return first.get(v);
    });
    return { codes, labels: [...first.keys()], kind: [...kinds][0] };
  }

  const STABILITY_OPTIONS = ["numResamples", "sampleFraction", "resamples", "groups", "threshold", "bandGroups", "seed", "errorAction", "weights", "metadata", "sampleMetadata", "onProgress"];

  /** A selection as a mask of `p` (selectionStability's supportMask). */
  function selectionMask(value, p) {
    if (value && typeof value === "object" && !Array.isArray(value) && !ArrayBuffer.isView(value)) {
      value = value.supportMask ?? value.SupportMask ?? value.selectedIndices ?? value.SelectedIndices ?? NaN;
    }
    const typed = ArrayBuffer.isView(value) && !(value instanceof DataView);
    const list = value && typeof value.length === "number" ? Array.from(value) : typeof value === "number" ? [value] : null;
    // A mask: booleans of length p, or a typed array (Uint8Array, ...) of
    // length p holding only 0s and 1s (this section's own masks are
    // Uint8Array). Anything else numeric is a list of 0-based indices; repeats
    // count once (supportMask: mask(unique(value)) = true). The one ambiguous
    // form, a plain number array of length p holding only 0s and 1s, is
    // refused: it is a 0/1 mask far more often than the selection {0, 1}
    // (PATworks refuses a numeric 0/1 vector too, as indices below 1).
    if (list && list.length === p && list.every((v) => typeof v === "boolean")) return Uint8Array.from(list, Number);
    if (typed && list.length === p && list.every((v) => v === 0 || v === 1)) return Uint8Array.from(list);
    if (!typed && list && list.length === p && list.every((v) => v === 0 || v === 1)) {
      throw selectionError("patworks:modelSelection:StabilitySupport", `A plain number array of length ${p} holding only 0s and 1s is ambiguous: return a boolean mask or a Uint8Array mask for a mask, or 0-based column indices.`);
    }
    if (list && list.every((v) => Number.isInteger(v) && v >= 0 && v < p)) {
      const mask = new Uint8Array(p);
      for (const j of list) mask[j] = 1;
      return mask;
    }
    throw selectionError("patworks:modelSelection:StabilitySupport", "Selection must reference original feature columns (0-based) or a matching boolean mask.");
  }

  /**
   * Port of patworks.modelSelection.selectionStability: runs `selector` on
   * `numResamples` (50) random subsets of the rows (`sampleFraction` 0.75 of
   * them, or of the groups with `groups`, without replacement) and reports
   * how often each variable is selected and how alike the selections are.
   * `selector(train, context)` gets the subset (a dataset) and { trainIndices,
   * resampleIndex, seed, weights, groups } and returns a mask of length p
   * (booleans, or a typed array such as Uint8Array of 0s and 1s), 0-based
   * column indices (a plain array or a typed array that is not such a mask;
   * repeats count once; a plain number array of length p holding only 0s and
   * 1s is refused as ambiguous), or an object with supportMask or selectedIndices (a
   * plsSelectionWorkflow selector, for example). options: numResamples,
   * sampleFraction, resamples (lists of 0-based rows instead of random
   * subsets), groups (true: the dataset's; or one label per row; subsets keep
   * whole groups), threshold (0.8: stableIndices), bandGroups (a label per
   * variable: stability per band), seed (2300; subset k's context.seed is
   * seed + k), errorAction ("error" or "record"), weights, onProgress.
   * Random subsets are drawn on MATLAB's mt19937ar stream but not by MATLAB's
   * randperm(n, k), which this port cannot reproduce: they are not the
   * subsets PATworks draws (supplied resamples are used as given).
   */
  function selectionStability(...args) {
    const run = async (selector, dataset, options = {}) => {
      const o = workflowOptions("selectionStability", options, STABILITY_OPTIONS);
      if (typeof selector !== "function") throw new PatworksError("INVALID_OPTION", "selectionStability needs a selector: (train, context) => mask, indices or { supportMask }.");
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "selectionStability needs a dataset.");
      requireFinite(dataset, { response: true });
      const n = dataset.rows;
      const p = dataset.cols;
      const numResamples = wholeNumber(o.numResamples ?? 50, "numResamples", 1, 1e6);
      const fraction = o.sampleFraction ?? 0.75;
      if (typeof fraction !== "number" || !(fraction > 0 && fraction <= 1)) throw new PatworksError("INVALID_OPTION", `sampleFraction must be in (0, 1]; got ${shown(fraction)}.`);
      const threshold = o.threshold ?? 0.8;
      if (typeof threshold !== "number" || !(threshold >= 0 && threshold <= 1)) throw new PatworksError("INVALID_OPTION", `threshold must be in [0, 1]; got ${shown(threshold)}.`);
      const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
      const errorAction = oneOf(o.errorAction ?? "error", "errorAction", ["error", "record"]);
      const onProgress = callback(o.onProgress, "onProgress");
      const weights = rowWeights(o.weights, n);
      // Metadata and SampleMetadata (model-selection completions section).
      const meta = rowMetadata(o.metadata, o.sampleMetadata, n);
      const xAxis = stabilityAxis(meta.metadata, p, dataset.axis);
      // unwrapData: a dataset's axis is the metadata's XAxis unless one is given.
      const contextMetadata = meta.metadata.xAxis === undefined && meta.metadata.XAxis === undefined ? Object.freeze({ ...meta.metadata, xAxis: Object.freeze(xAxis.slice()) }) : meta.metadata;
      const groupLabels = o.groups === false ? null : labelsOf(dataset, o.groups, "groups", "INVALID_OPTION");
      const groups = groupLabels ? selectionLabelCodes(groupLabels, n, "Groups", "patworks:modelSelection:StabilityGroups").codes : null;
      const bands = o.bandGroups !== undefined ? selectionLabelCodes(o.bandGroups, p, "BandGroups", "patworks:modelSelection:StabilityBandGroups") : null;
      let resamples;
      if (o.resamples !== undefined) {
        if (!Array.isArray(o.resamples) || !o.resamples.length) throw selectionError("patworks:modelSelection:StabilityRows", "resamples must be a nonempty list of lists of 0-based rows.");
        resamples = o.resamples.map((rows) => {
          const list = rows && typeof rows.length === "number" ? Array.from(rows) : null;
          if (!list?.length || !list.every((r) => Number.isInteger(r) && r >= 0 && r < n) || new Set(list).size !== list.length) {
            throw selectionError("patworks:modelSelection:StabilityRows", "Each subsample needs unique 0-based row indices.");
          }
          if (groups) {
            const kept = new Set(list.map((r) => groups[r]));
            const full = [];
            groups.forEach((g, i) => kept.has(g) && full.push(i));
            const sorted = list.slice().sort((a, b) => a - b);
            if (sorted.length !== full.length || sorted.some((r, i) => r !== full[i])) throw selectionError("patworks:modelSelection:StabilityGroups", "Subsamples must retain complete groups.");
          }
          return list;
        });
      } else {
        const units = groups ?? Uint32Array.from({ length: n }, (_, i) => i);
        try {
          resamples = JSON.parse(xengine().stabilityResamples(units, numResamples, fraction, seed));
        } catch (error) {
          throw selectionEngineError(error, "INVALID_OPTION");
        }
      }
      const b = resamples.length;
      const supports = [];
      const valid = [];
      const failures = [];
      for (let k = 0; k < b; k++) {
        const rows = resamples[k];
        const context = {
          trainIndices: rows.slice(),
          resampleIndex: k,
          seed: (seed + k) % 4294967296,
          weights: weights ? Float64Array.from(rows, (i) => weights[i]) : null,
          groups: groups ? Uint32Array.from(rows, (i) => groups[i]) : null,
          metadata: contextMetadata,
          sampleMetadata: meta.slice(rows),
        };
        try {
          const selected = await selector(dataset.take(rows), context);
          supports.push(selectionMask(selected, p));
          valid.push(true);
          failures.push({ identifier: "", message: "" });
        } catch (error) {
          if (errorAction === "error") throw error;
          supports.push(new Uint8Array(p));
          valid.push(false);
          failures.push({ identifier: error?.details?.id ?? error?.code ?? "", message: error?.message ?? String(error) });
        }
        await report(onProgress, { stage: "resample", done: k + 1, total: b });
      }
      const okRows = [];
      valid.forEach((v, k) => v && okRows.push(k));
      const flat = new Uint8Array(okRows.length * p);
      okRows.forEach((k, r) => flat.set(supports[k], r * p));
      let s;
      try {
        s = JSON.parse(xengine().stabilitySummary(flat, okRows.length, p, bands ? bands.codes : new Uint32Array(0)), (key, value) => (value === null ? NaN : value));
      } catch (error) {
        throw selectionEngineError(error, "INVALID_SELECTION");
      }
      const frequency = Float64Array.from(s.frequency);
      const stableIndices = [];
      frequency.forEach((f, j) => f >= threshold && stableIndices.push(j));
      const bandCounts = bands ? bands.labels.map((_, g) => Array.from(bands.codes).filter((c) => c === g).length) : [];
      return {
        supports,
        validResamples: valid,
        selectionFrequency: frequency,
        selectedCounts: supports.map((m) => m.reduce((t, v) => t + v, 0)),
        stableIndices,
        threshold,
        trainIndices: resamples.map((r) => r.slice()),
        successfulResamples: okRows.length,
        failedResamples: b - okRows.length,
        pairwiseJaccard: s.jaccard.map((row) => Float64Array.from(row)),
        pairwiseResampleIndices: okRows,
        meanPairwiseJaccard: s.meanJaccard,
        chanceAdjustedStability: s.chanceAdjusted,
        failures,
        axis: dataset.axis.slice(),
        xAxis,
        seed,
        sampling: "subsampling-without-replacement",
        interpretation: "Empirical training-resample stability; not p-values or independent prediction accuracy.",
        bands: bands ? bands.labels.map((band, g) => ({ band, numVariables: bandCounts[g], selectionFrequency: s.bandFrequency[g] })) : [],
        bandChanceAdjustedStability: bands ? s.bandChanceAdjusted : NaN,
      };
    };
    return viaCopies(run, this, args);
  }

  /**
   * Port of patworks.modelSelection.sampleParameters: `numCandidates` (10)
   * settings drawn from `distributions`, one key per setting, each
   * { type: "uniform" | "loguniform" | "integer", lower, upper } or
   * { type: "categorical", values: [...] } (PATworks' Type/Lower/Upper/Values
   * too), on MATLAB's mt19937ar stream from `seed` (2300): one draw per
   * candidate and setting, the settings in the order given, exactly as
   * PATworks draws them. Draws are independent, so a setting can repeat.
   */
  function sampleParameters(...args) {
    const run = async (distributions, options = {}) => {
      onlyOptions("sampleParameters()", options, ["numCandidates", "seed"]);
      const count = wholeNumber(options.numCandidates ?? 10, "numCandidates", 1, 1e6);
      const seed = wholeNumber(options.seed ?? 2300, "seed", 0, 4294967295);
      if (!isPlainObject(distributions)) throw selectionError("patworks:modelSelection:InvalidDistribution", "sampleParameters needs an object of distributions, e.g. { lambda: { type: \"loguniform\", lower: 1e2, upper: 1e6 } }.");
      const names = Object.keys(distributions);
      const descriptors = names.map((name) => {
        const d = distributions[name];
        const bad = (message) => selectionError("patworks:modelSelection:InvalidDistribution", message);
        if (!isPlainObject(d)) throw bad(`Parameter ${name} requires a descriptor with type.`);
        const fields = {};
        for (const [key, value] of Object.entries(d)) fields[key.toLowerCase()] = value;
        const type = fields.type;
        if (typeof type !== "string") throw bad(`Parameter ${name} requires a descriptor with type.`);
        if (!["uniform", "loguniform", "integer", "categorical"].includes(type)) throw bad(`Parameter ${name} has an unsupported distribution type.`);
        const keys = Object.keys(fields).sort().join(",");
        if (type === "categorical") {
          if (keys !== "type,values" || !fields.values || typeof fields.values.length !== "number" || !fields.values.length) throw bad(`Categorical parameter ${name} needs a nonempty values list.`);
          return { name, type, count: fields.values.length, values: Array.from(fields.values) };
        }
        if (keys !== "lower,type,upper" || typeof fields.lower !== "number" || typeof fields.upper !== "number" || !Number.isFinite(fields.lower) || !Number.isFinite(fields.upper)) {
          throw bad(`Parameter ${name} needs finite scalar lower < upper.`);
        }
        return { name, type, lower: fields.lower, upper: fields.upper };
      });
      let flat;
      try {
        flat = xengine().sampleParameters(JSON.stringify(descriptors.map(({ values, ...d }) => d)), count, seed);
      } catch (error) {
        throw selectionEngineError(error, "INVALID_OPTION");
      }
      return Array.from({ length: count }, (_, row) => {
        const settings = {};
        descriptors.forEach((d, k) => {
          const v = flat[k * count + row];
          settings[d.name] = d.type === "categorical" ? plainCopy(d.values[v]) : v;
        });
        return settings;
      });
    };
    return viaExtras(run, this, args);
  }

  /**
   * Port of patworks.modelSelection.nextReferenceSample (improved greedy
   * sampling, Wu, Lin and Huang 2019): ranks the unassayed candidates
   * `xPool` (predicted `predictedPool` by the current model) by how far they
   * are from every calibration sample (`xCal`, references `yCal`) in X and in
   * response, and returns the pool rows to assay next. X arguments: a
   * dataset, rows of numbers or { values, rows, cols } (PLS scores, for
   * example); responses: numbers, a dataset (its y) or predictions. options:
   * method ("igs", default: product of the X and response distances to the
   * same calibration sample; "gsx"; "gsy"), calibrationGroups and poolGroups
   * (a specimen ID per row, or the name of a column of xCal and of xPool:
   * replicate scans are averaged, the chosen specimen's rows all returned). Returns rows (0-based pool rows), ranking
   * (every specimen, best first: poolUnit, specimenId, scanCount, predicted,
   * score, limitingCalibrationId, predictorDistance, responseDistance),
   * selectedId, topTieCount, method, grouped, and warnings when a specimen of
   * each side is one number, written in two ways. Without groups the specimen
   * ids are 0-based rows.
   */
  function nextReferenceSample(...args) {
    const run = async (xCal, yCal, xPool, predictedPool, options = {}) => {
      onlyOptions("nextReferenceSample()", options, ["method", "calibrationGroups", "poolGroups"]);
      const method = oneOf(options.method ?? "igs", "method", ["igs", "gsy", "gsx"]);
      const cal = numericMatrix(xCal, "xCal");
      const pool = numericMatrix(xPool, "xPool");
      if (cal.cols !== pool.cols) throw selectionError("patworks:modelSelection:ReferenceWidth", "Calibration and pool predictors must have the same width.");
      const y = numericVector(yCal, "yCal");
      const predicted = numericVector(predictedPool, "predictedPool");
      const { labels: [calibrationGroups, poolGroups], warnings } = labelsTogether([[xCal, options.calibrationGroups, "calibrationGroups", "calibration"], [xPool, options.poolGroups, "poolGroups", "pool"]], (why) => selectionError("patworks:modelSelection:ReferenceOverlap", `A specimen cannot appear in both calibration and candidate pools: ${why}`));
      const groupsGiven = [calibrationGroups, poolGroups].map((g) => g !== undefined && g !== null && Array.from(g).length > 0);
      if (groupsGiven[0] !== groupsGiven[1]) throw selectionError("patworks:modelSelection:ReferenceGroups", "Supply specimen IDs for both the calibration and candidate rows.");
      const grouped = groupsGiven[0];
      let calIds = Array.from({ length: cal.rows }, (_, i) => i);
      let poolIds = Array.from({ length: pool.rows }, (_, i) => i);
      let calCodes = new Uint32Array(0);
      let poolCodes = new Uint32Array(0);
      if (grouped) {
        const c = selectionLabelCodes(calibrationGroups, cal.rows, "Specimen IDs", "patworks:modelSelection:ReferenceGroups");
        const q = selectionLabelCodes(poolGroups, pool.rows, "Specimen IDs", "patworks:modelSelection:ReferenceGroups");
        const textual = (kind) => kind === "string";
        if (textual(c.kind) !== textual(q.kind)) throw selectionError("patworks:modelSelection:ReferenceGroups", "Use numeric IDs or text IDs for both populations.");
        if (q.labels.some((id) => c.labels.includes(id))) throw selectionError("patworks:modelSelection:ReferenceOverlap", "A specimen cannot appear in both calibration and candidate pools.");
        calIds = idsGiven(options.calibrationGroups, c.labels);
        poolIds = idsGiven(options.poolGroups, q.labels);
        calCodes = c.codes;
        poolCodes = q.codes;
      }
      let out;
      try {
        out = JSON.parse(xengine().nextReferenceSample(cal.values, cal.rows, cal.cols, y, pool.values, pool.rows, predicted, method, calCodes, poolCodes));
      } catch (error) {
        throw selectionEngineError(error, "SELECTION_FAILED");
      }
      const ranking = out.ranking.map((r) => ({
        poolUnit: r.poolUnit,
        specimenId: poolIds[r.poolUnit],
        scanCount: r.scanCount,
        predicted: r.predicted,
        score: r.score,
        limitingCalibrationId: calIds[r.limitingCalibration],
        predictorDistance: r.predictorDistance,
        responseDistance: r.responseDistance,
      }));
      return { rows: out.rows, ranking, selectedId: ranking[0]?.specimenId ?? null, topTieCount: out.topTieCount, method, grouped, ...(warnings.length ? { warnings } : {}) };
    };
    return viaExtras(run, this, args);
  }

  /**
   * Port of patworks.modelSelection.selectAssayBatch: chooses `batchSize`
   * (4) distinct specimens of the candidate scans `pool` (a dataset, rows of
   * numbers or { values, rows, cols }; `poolIds` one specimen ID per scan, or
   * the name of a column of the pool, default the pool dataset's groups, else its ids) that are uncertain for
   * the calibration (`calibration`, a dataset with its references) and
   * unlike each other: scans of a specimen are averaged, a Gaussian-process
   * predictive variance (kernel on the spectra centred on the calibration,
   * length scale the median squared distance, `noise` 0.01) measures the
   * uncertainty, the pool is split into batchSize clusters around far-apart
   * seeds, and the most uncertain, most typical specimen of each is chosen.
   * Returns ids (the chosen specimens, as strings, cluster by cluster) and
   * ranking (one row per specimen: id, cluster (0-based), predictiveVariance,
   * silhouette, selected).
   */
  function selectAssayBatch(...args) {
    const run = async (calibration, pool, poolIds, options = {}) => {
      if (isPlainObject(poolIds) && !("length" in poolIds)) {
        options = poolIds;
        poolIds = undefined;
      }
      onlyOptions("selectAssayBatch()", options ?? {}, ["batchSize", "noise"]);
      if (!(calibration instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "selectAssayBatch needs the calibration as a dataset (spectra and references).");
      requireFinite(calibration, { response: true });
      const batchSize = wholeNumber(options.batchSize ?? 4, "batchSize", 1, 1e9);
      const noise = options.noise ?? 0.01;
      if (typeof noise !== "number" || !Number.isFinite(noise) || !(noise > 0)) throw new PatworksError("INVALID_OPTION", `noise must be a positive finite number; got ${shown(noise)}.`);
      const P = numericMatrix(pool, "pool");
      const ids = namedLabels(pool, poolIds, "poolIds") ?? (pool instanceof Dataset ? (pool.groups ?? pool.ids) : undefined);
      const list = ids === undefined ? [] : Array.from(ids, (v) => (v === null || v === undefined ? "" : String(v)));
      if (P.cols !== calibration.cols || list.length !== P.rows || list.some((v) => !v)) {
        throw selectionError("patworks:modelSelection:Pool", "Provide compatible spectral widths and a specimen ID for every candidate.");
      }
      const { codes, labels } = selectionLabelCodes(list, P.rows, "poolIds", "patworks:modelSelection:Pool");
      let out;
      try {
        out = JSON.parse(xengine().selectAssayBatch(calibration.X, calibration.rows, calibration.cols, calibration.y, P.values, P.rows, codes, batchSize, noise));
      } catch (error) {
        throw selectionEngineError(error, "SELECTION_FAILED");
      }
      return {
        ids: out.selected.map((c) => labels[c]),
        ranking: out.ranking.map((r, c) => ({ id: labels[c], cluster: r.cluster, predictiveVariance: r.predictiveVariance, silhouette: r.silhouette, selected: r.selected })),
      };
    };
    return viaExtras(run, this, args);
  }

  const SCREEN_OPTIONS = [...SPLIT_KEYS.filter((k) => k !== "seed"), "splitSeed", "splits", "groups", "exclude", "labels", "choose", "maxRatio", "topK", "mode", "maxPipelines", "numPipelines", "seed", "modelOptions", "refit", "errorAction", "weights", "onProgress"];

  /** Whether `stages` is a plan (rows from screeningPlan). */
  const isPlan = (stages) => Array.isArray(stages) && stages.length > 0 && stages.every((row) => isPlainObject(row) && isPlainObject(row.steps) && typeof row.recipe === "string");

  /**
   * Port of patworks.modelSelection.screenPLS: builds every pipeline that
   * takes one option from each stage (or the rows of a screeningPlan), adds
   * PLS with each count in `components`, cross-validates them all on the
   * same folds and ranks them by RMSECV and overfit ratio (RMSECV / RMSEC).
   *   const stages = { scatter: [null, pw.snv()], derivative: [null, pw.stepGrid(pw.savgol, { window: [7, 11, 15], polyOrder: 2, derivative: [1, 2] })] };
   *   const screen = await pw.screenPLS(stages, [1, 2, 3, 4, 5, 6], cal);
   * options (PATworks' names in camelCase):
   *   method, folds, blockSize, splitSeed  the folds (default 5 venetian)
   *   splits                in place of these or foldIds: any makeSplits result
   *                         or list of { trainIndices, testIndices } (repeats,
   *                         hold-outs, time windows); every held-out appearance
   *                         of a row counts. Steps that learn are fitted twice
   *                         where the rows of all splits exceed 2^24 values
   *   groups                labels, the name of a column, or true: whole groups
   *                         in the default folds, an error where given folds or
   *                         splits cut one
   *   exclude, labels       as screeningPlan (stages only)
   *   choose                "fewest-components" (default: fewest LVs, then
   *                         lowest RMSECV) or "lowest-rmsecv"
   *   rmsecvTolerance       sweet spot: RMSECV at most (1 + T) times the
   *                         lowest (a fraction, default 0.05), or "1se"
   *   maxRatio              sweet spot: RMSECV / RMSEC at most this (1.25)
   *   topK                  ranked models kept in elitePool, plus the Pareto
   *                         models (25)
   *   mode, maxPipelines, numPipelines, seed  as screeningPlan
   *   modelOptions          { scale, algorithm } of the PLS (default unscaled)
   *   refit                 fit the rank-1 pipeline on all rows (true)
   *   errorAction           "record" (default) or "error" (stop at the first
   *                         failing pipeline and throw its error)
   *   weights               one nonnegative weight per row (the statistics)
   *   onProgress            ({ stage: "pipeline", done, total })
   * Returns models (one row per pipeline and count: modelId, pipelineId, the
   * stage labels, plan columns, recipe, family, varSelection, numComponents,
   * numVariables, rmsec, rmsecv, ratio, r2Cal, r2CV, biasCV, sepCV, syxCV,
   * slopeCV, isPareto, inSweetSpot, rank (null for a model that failed or
   * whose ratio is not finite), status, errorId, errorMessage),
   * bestModelId, minRmsecvModelId, bestEstimator, elitePool, thresholds,
   * plan, stageNames, stageLabels, summary, bestScore, bestNumComponents,
   * seed (of the random draw) and the split (method, folds, blockSize,
   * splitSeed, numFolds, foldIds; with splits as gridSearch gives them). Steps that learn from the data (MSC, scaling, selectors) are
   * fitted in each training fold; leading row-wise steps once.
   * elitePool.outOfFoldPredictions has one value per row: with repeats that of
   * the last, NaN for a row that no split holds out.
   * Several responses are predicted by one PLS (of the names elitePool has):
   * every statistic is the mean over them, R², slope and Syx without weights
   * over those whose references differ, ratio that of the mean errors; and
   * outOfFoldPredictions have a value of each response for every row.
   */
  function screenPLS(...args) {
    return viaCopies((...given) => runScreen(REGRESSION_SCREEN, ...given), this, args);
  }

  /** A screen's numbers from the engine's JSON, where null is NaN. */
  const screenNumbers = (text, ...nullable) => JSON.parse(text, (key, value) => (value === null && !nullable.includes(key) ? NaN : value));

  /**
   * screenPLS and screenPLSDA (runScreen.m): the plan, the loop over its
   * pipelines, the ranking and the result. `task` is what differs.
   */
  async function runScreen(task, stages, components, dataset, options = {}) {
    const route = task.name;
    const o = workflowOptions(route, options, [...SCREEN_OPTIONS, task.tolerance]);
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", `${route} needs a dataset.`);
    const counts = countList(route, components);
    if (new Set(counts).size !== counts.length) throw selectionError("patworks:modelSelection:DuplicateComponents", "Component counts must be distinct.");
    const choose = oneOf(o.choose ?? "fewest-components", "choose", ["fewest-components", task.lowest]);
    const tolerance = o[task.tolerance] ?? task.defaultTolerance;
    const oneSE = typeof tolerance === "string" && tolerance.toLowerCase() === "1se";
    if (!oneSE && !(typeof tolerance === "number" && Number.isFinite(tolerance) && tolerance >= 0)) {
      throw selectionError(task.badTolerance, `${task.tolerance} must be a nonnegative ${task.toleranceKind} (e.g. ${task.defaultTolerance}) or "1se".`);
    }
    const maxRatio = o.maxRatio ?? 1.25;
    if (typeof maxRatio !== "number" || !Number.isFinite(maxRatio) || !(maxRatio > 0)) throw new PatworksError("INVALID_OPTION", `maxRatio must be a positive number; got ${shown(maxRatio)}.`);
    const topK = wholeNumber(o.topK ?? 25, "topK", 1, 1e9);
    const errorAction = oneOf(o.errorAction ?? "record", "errorAction", ["record", "error"]);
    const refit = o.refit ?? true;
    if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
    const modelOptions = o.modelOptions ?? {};
    if (!isPlainObject(modelOptions)) throw new PatworksError("INVALID_OPTION", "modelOptions must be an object, e.g. { scale: true }.");
    if (Object.keys(modelOptions).some((k) => /^(numComponents|components)$/i.test(k))) {
      throw selectionError("patworks:modelSelection:PathModelOptions", "Give the LV counts in components, not modelOptions.");
    }
    const model = task.model(modelOptions);
    const onProgress = callback(o.onProgress, "onProgress");
    resolvePlan([], route, { responses: dataset.responseNames });
    const { gapped, classes } = task.input(dataset);
    // (A classifier reads no responses, however many there are.)
    const several = !classes && dataset.responseNames.length > 1 ? dataset.responseNames : null;
    const q = several?.length ?? 1;
    const weights = rowWeights(o.weights, dataset.rows);
    const mode = oneOf(o.mode ?? "grid", "mode", ["grid", "random"]);
    const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
    const axis = Array.from(dataset.axis);

    // The plan: given, or built from the stages.
    let plan;
    let totalCombinations;
    if (isPlan(stages)) {
      if (o.exclude !== undefined || o.labels !== undefined) throw selectionError("patworks:modelSelection:PlanOptions", "Give exclude and labels to screeningPlan, or delete plan rows directly.");
      plan = stages;
      totalCombinations = plan.length;
      if (mode === "random") {
        const k = o.numPipelines ?? o.maxPipelines ?? 500;
        wholeNumber(k, "numPipelines", 1, 1e9);
        if (k < plan.length) {
          const drawn = Array.from(xengine().randomSearchIndices(plan.length, k, seed)).sort((a, b) => a - b);
          plan = Object.assign(drawn.map((i) => stages[i]), {});
          Object.defineProperty(plan, "stageLabels", { value: stages.stageLabels });
        }
      } else {
        const maxPipes = o.maxPipelines ?? 250000;
        if (plan.length > maxPipes) throw selectionError("patworks:modelSelection:MaxPipelinesExceeded", `The plan has ${plan.length} pipelines, more than maxPipelines (${maxPipes}).`);
      }
    } else {
      plan = buildPlan(stages, { exclude: o.exclude, labels: o.labels, mode, maxPipelines: o.maxPipelines, numPipelines: o.numPipelines, seed, axis }, route);
      totalCombinations = plan.totalCombinations;
    }

    // Pool the options of every stage (compileScreeningTree's poolPlanOptions).
    const stageNames = Object.keys(plan[0].steps);
    checkStageNames(stageNames);
    const order = plan.map((row, p) => {
      const fields = Object.keys(row.steps);
      if (fields.length !== stageNames.length || !fields.every((f) => stageNames.includes(f))) {
        throw selectionError("patworks:modelSelection:PlanStages", `Row ${p} of the plan has stages ${fields.join(", ")}; row 0 has ${stageNames.join(", ")}.`);
      }
      return fields;
    });
    const stageLabels = {};
    for (const name of stageNames) {
      const seen = new Map();
      plan.forEach((row, p) => {
        const label = row[name] === undefined ? null : String(row[name]);
        if (label === null) throw selectionError("patworks:modelSelection:InvalidPlan", `Row ${p} of the plan has no label for stage ${name}.`);
        const step = row.steps[name] ?? null;
        if (seen.get(label)?.step === step) return;
        const key = step === null ? "null" : JSON.stringify(resolveSteps(step instanceof StepChain ? step.steps : [step]));
        if (!seen.has(label)) seen.set(label, { key, row: p, step });
        else if (seen.get(label).key !== key) {
          throw selectionError("patworks:modelSelection:AmbiguousPlanLabel", `Stage ${name} uses the label "${label}" for two different steps (rows ${seen.get(label).row} and ${p}). Give them distinct labels in screeningPlan.`);
        }
      });
      const known = plan.stageLabels?.[name];
      stageLabels[name] = known ? known.filter((l) => seen.has(l)).concat([...seen.keys()].filter((l) => !known.includes(l))) : [...seen.keys()];
    }
    const userColumns = Object.keys(plan[0]).filter((k) => !stageNames.includes(k) && k !== "recipe" && k !== "steps");
    for (const name of userColumns) {
      if (SCREEN_RESERVED.includes(name)) throw selectionError("patworks:modelSelection:ReservedStageName", `The plan column "${name}" is also a column of the screening result; rename it.`);
    }

    // Each row's active steps in its stage order, recipe, family, selection.
    const checked = new Set();
    const kinds = new Map(); // of each step once: a filter's description reads its nuisance spectra
    const pipes = plan.map((row, p) => {
      const active = [];
      const tokens = [];
      const prep = [];
      const sel = [];
      for (const name of order[p]) {
        const step = row.steps[name] ?? null;
        if (step === null) continue;
        if (!kinds.has(step)) kinds.set(step, describeScreeningStep(step, axis).kind);
        const kind = kinds.get(step);
        if (step instanceof StepChain) active.push(...step.steps);
        else active.push(step);
        tokens.push(String(row[name]));
        (kind === "selection" ? sel : prep).push(String(row[name]));
      }
      // The steps of a given plan as those of its stages: each once.
      for (const step of active) {
        if (!checked.has(step)) resolvePlan([step], route, { responses: dataset.responseNames }); // (one that learns from one response alone would fail in every candidate)
        checked.add(step);
      }
      const strip = (labels) => labels.map((l) => l.replace(/\(.*\)|\[.*\]/g, "")).join("+");
      return {
        steps: active,
        recipe: tokens.length ? tokens.join(" -> ") : "Raw",
        family: prep.length ? strip(prep) : "Raw",
        varSelection: sel.length ? strip(sel) : "FullSpectrum",
      };
    });

    const splitOptions = { method: o.method, folds: o.folds, blockSize: o.blockSize, seed: o.splitSeed, foldIds: o.foldIds };
    // Groups (model-selection completions section): venetian folds on them by default, else checked.
    const loops = o.splits === undefined ? null : await refitPart.get();
    const folds = await namingSplitSeed(() => (loops ? loops.searchPlan(dataset, { ...splitOptions, splits: o.splits, groups: o.groups }) : task.folds(dataset, splitOptions, o.groups)), o.splitSeed);
    const nComp = counts.length;
    // A groupField that names no column is a mistake of the call; without any groups each such pipeline fails, as in runScreen.
    const drawn = dataset.groups || dataset.samples ? selectorGroupCodes([...checked], dataset) : undefined;
    const { json, data: nuisance, shapes } = chainPayload(pipes.map((pipe) => pipe.steps), dataset, true);
    let screen;
    try {
      screen = task.engine(json, {
        dataset,
        axis: Float64Array.from(dataset.axis),
        foldIds: folds.foldIds ?? new Uint32Array(0),
        splits: folds.flat ?? new Uint32Array(0),
        counts: Float64Array.from(counts),
        model,
        weights: weights ?? new Float64Array(0),
        // GroupCenter, GLSW and the selectors with a groupField read the rows' groups (sliced per fold in the engine, as runScreen slices Metadata).
        groups: pipes.some((pipe) => pipe.steps.some((s) => declared(s).rows.length)) ? (drawn ?? groupCodes(dataset)) : new Uint32Array(0),
        nuisance: [nuisance, shapes],
      });
    } catch (error) {
      throw selectionEngineError(error, "SCREEN_FAILED", dataset);
    }
    const outcomes = [];
    const oof = [];
    try {
      while (screen.step()) {
        const k = screen.numEvaluated - 1;
        const outcome = screenNumbers(screen.outcome(k), "numVariables", "support");
        // A pipeline that does not fill gaps fails alone, whatever the engine made of them.
        const plan = gapped && planOf(pipes[k].steps, route);
        if (gapped && !plan.missing) {
          const { message, details } = missingPredictors(dataset, plan);
          for (const r of outcome.counts) Object.assign(r, { status: "failed", errorId: details.id, errorMessage: message.replace(` (${details.id})`, "") });
        }
        if (folds.splits) for (const r of outcome.counts) if (r.errorMessage) r.errorMessage = r.errorMessage.replace(/^Training rows of fold (\d+) \(0-based\)/, (_, f) => `Split ${Number(f) + 1} of ${folds.numFolds}`);
        outcomes.push(outcome);
        oof.push(counts.map((_, c) => (outcome.counts[c].status === "passed" ? screen.predictions(k, c) : null))); // (one split after the other, or in row order)
        await report(onProgress, { stage: "pipeline", done: k + 1, total: pipes.length });
        // errorAction "error": PATworks rethrows the first failure as it
        // happens, so the screen stops at the first pipeline with one, and
        // the error keeps its own type (a preprocessing id its typed code).
        const failure = errorAction === "error" ? outcome.counts.find((r) => r.status === "failed") : undefined;
        if (failure) {
          const e = selectionEngineError(new Error(`${failure.errorMessage} (${failure.errorId})`), "SCREEN_FAILED", dataset);
          throw new PatworksError(e.code, e.message, { ...(e.details ?? {}), id: failure.errorId });
        }
      }
    } finally {
      screen.free();
    }

    const models = [];
    plan.forEach((row, p) => {
      const outcome = outcomes[p];
      counts.forEach((count, c) => {
        const r = outcome.counts[c];
        const passed = r.status === "passed";
        const m = {
          modelId: p * nComp + c,
          pipelineId: p,
          ...Object.fromEntries(stageNames.map((n) => [n, String(row[n])])),
          ...Object.fromEntries(userColumns.map((n) => [n, row[n]])),
          recipe: pipes[p].recipe,
          family: pipes[p].family,
          varSelection: pipes[p].varSelection,
          numComponents: count,
          numVariables: outcome.numVariables ?? NaN,
          ...Object.fromEntries(task.columns.map((name) => [name, !passed ? NaN : name === "ratio" && r.ratioInfinite ? Infinity : r[name]])),
          isPareto: false,
          inSweetSpot: false,
          rank: null,
          status: r.status,
          errorId: passed ? "" : r.errorId,
          errorMessage: passed ? "" : r.errorMessage,
        };
        models.push(m);
      });
    });
    let ranking;
    try {
      ranking = task.rank(
        models.map((m, i) => ({ m, passed: m.status === "passed", counts: outcomes[m.pipelineId].counts[i % nComp] })),
        oneSE ? NaN : tolerance,
        maxRatio,
        choose,
      );
    } catch (error) {
      const e = selectionEngineError(error, "SCREEN_FAILED");
      if (e.details?.id === "patworks:modelSelection:NoSuccessfulCandidates") throw selectionError(e.details.id, whyUnranked(task, models));
      throw e;
    }
    models.forEach((m, i) => {
      m.isPareto = ranking.isPareto[i];
      m.inSweetSpot = ranking.inSweetSpot[i];
      // None for a failed model, and for one without a finite score and ratio (RMSEC 0): no place in the elite pool.
      m.rank = Number.isFinite(ranking.rank[i]) ? ranking.rank[i] : null;
    });
    const best = ranking.best;
    // Elite pool: the topK ranked models, then the Pareto models.
    const ranked = models.filter((m) => m.rank !== null).sort((a, b) => a.rank - b.rank);
    const elite = [...new Set([...ranked.slice(0, topK).map((m) => m.modelId), ...models.filter((m) => m.isPareto).map((m) => m.modelId)])];
    const p = dataset.cols;
    const supportMasks = elite.map((id) => {
      const outcome = outcomes[Math.floor(id / nComp)];
      const mask = new Uint8Array(p);
      // None after a step that computes features: they are no columns of the spectra.
      outcome.support?.forEach((j) => (mask[j] = 1));
      return mask;
    });
    const elitePool = {
      modelIds: elite,
      supportMasks,
      outOfFoldPredictions: elite.map((id) => {
        const held = oof[Math.floor(id / nComp)][id % nComp];
        const byRow = folds.rows ? new Float64Array(dataset.rows * q).fill(NaN) : held;
        folds.rows?.forEach((row, place) => byRow.set(held.subarray(place * q, (place + 1) * q), row * q)); // (of several the last, as runScreen)
        return task.predictions(byRow, classes);
      }),
      consensusFrequency: Float64Array.from({ length: p }, (_, j) => supportMasks.reduce((t, mask) => t + mask[j], 0) / supportMasks.length),
      axis: dataset.axis.slice(),
      ...(several ? { responseNames: several, responseUnits: dataset.responseUnits } : {}),
    };
    const bestRow = models[best];
    let bestEstimator = null;
    if (refit) {
      await report(onProgress, { stage: "refit", done: pipes.length, total: pipes.length });
      bestEstimator = await pipeline(...pipes[bestRow.pipelineId].steps, { ...model, components: bestRow.numComponents }).fit(dataset);
    }
    // `seed` is the draw's, as the option is; the folds' goes by its option too.
    const { seed: splitSeed, ...split } = loops ? loops.planRecord(folds) : splitRecord(folds);
    const passedCount = models.filter((m) => m.status === "passed").length;
    const sweetCount = models.filter((m) => m.inSweetSpot).length;
    const summary = task.summary({ pipes, nComp, models, passedCount, sweetCount, best, bestRow, choose, classes, several });
    return {
      models,
      results: models,
      bestModelId: best,
      bestIndex: best,
      ...task.lowestModel(ranking),
      bestScore: bestRow[task.score],
      bestNumComponents: bestRow.numComponents,
      bestEstimator,
      elitePool,
      thresholds: {
        maxRatio,
        ...task.thresholds(ranking, oneSE),
      },
      scoring: task.scoring,
      direction: "minimize",
      choose,
      seed,
      mode,
      components: counts,
      numModels: models.length,
      numPipelines: pipes.length,
      totalGridPipelines: totalCombinations,
      plan,
      stageNames,
      stageLabels,
      summary,
      ...split,
      splitSeed,
      warnings: [...leakWarnings(dataset, folds, [...checked]), ...(several ? (await severalPart.get()).mixedUnits(dataset, {}, "RMSEC and RMSECV are means", "the ranks", `data.response(${JSON.stringify(several[0])}) screens for one alone`, 'gridSearch() and { scoring: "r2" }') : [])],
      ...task.more?.(classes),
    };
  }

  /** Why no model of a screen has a rank: they failed, or ran without a finite score or ratio. */
  function whyUnranked(task, models) {
    const failed = models.filter((m) => m.status !== "passed");
    const first = failed.length ? ` First failure [${failed[0].errorId}]: ${failed[0].errorMessage}` : "";
    if (failed.length === models.length) return `All ${models.length} screened models failed.${first}`;
    const exact = models.filter((m) => m.status === "passed" && Number.isFinite(m[task.score])).length;
    const unscored = models.length - failed.length - exact;
    return (
      `None of the ${models.length} screened models can be ranked.` +
      (exact ? ` ${exact} ran but fit the calibration rows exactly (RMSEC 0), so RMSECV / RMSEC is not finite: use fewer components or more rows, or compare them with crossValidate.` : "") +
      (unscored ? ` ${unscored} ran without a finite ${task.score}.` : "") +
      (failed.length ? ` ${failed.length} failed.${first}` : "")
    );
  }

  /** What runScreen does for screenPLS. */
  const REGRESSION_SCREEN = {
    name: "screenPLS",
    lowest: "lowest-rmsecv",
    tolerance: "rmsecvTolerance",
    defaultTolerance: 0.05,
    toleranceKind: "fraction",
    badTolerance: "patworks:modelSelection:InvalidRMSECVTolerance",
    columns: ["rmsec", "rmsecv", "ratio", "r2Cal", "r2CV", "biasCV", "sepCV", "syxCV", "slopeCV"],
    score: "rmsecv",
    scoring: "rmse",
    model(options) {
      onlyOptions("modelOptions of screenPLS", options, ["scale", "algorithm"], ["scale"]);
      return pls({ components: 1, scale: options.scale ?? false, algorithm: options.algorithm });
    },
    input: (dataset) => ({ gapped: searchInput(dataset, dataset.hasReference()) }),
    folds: (dataset, options, groups) => screenFolds(dataset, options, groups),
    engine: (pipelines, { dataset, axis, foldIds, splits, counts, model, weights, groups, nuisance }) => new (xengine().ScreenRun)(pipelines, dataset.X, dataset.Y, dataset.rows, dataset.cols, axis, foldIds, counts, model.scale, weights, groups, ...nuisance, splits, model.algorithm ?? "ikpls1"),
    predictions: (values) => values,
    rank: (models, ...rule) =>
      screenNumbers(
        xengine().rankScreen(
          JSON.stringify(models.map(({ m, passed, counts }) => ({ rmsecv: m.rmsecv, ratio: m.ratio, ratioInfinite: m.ratio === Infinity, components: m.numComponents, passed, foldRmse: passed ? counts.foldRmse : [] }))),
          ...rule,
        ),
      ),
    lowestModel: (ranking) => ({ minRmsecvModelId: ranking.minRmsecvModel }),
    thresholds: (ranking, oneSE) => ({
      rmsecvTolerance: ranking.tolerance,
      rule: oneSE ? "1se" : "fraction",
      rmsecvStandardError: ranking.standardError,
      minRmsecv: ranking.minRmsecv,
      rmsecvLimit: ranking.limit,
    }),
    summary: ({ pipes, nComp, models, passedCount, sweetCount, best, bestRow, choose, several }) =>
      `Screened ${pipes.length} pipelines x ${nComp} LV counts = ${models.length} models (${passedCount} passed). ` +
      (several ? `RMSEC and RMSECV are means over ${several.length} responses. ` : "") +
      `Chosen: model ${best} (${bestRow.recipe}, ${bestRow.numComponents} LVs, RMSECV ${formatG(bestRow.rmsecv, 4)}, ratio ${formatG(bestRow.ratio, 3)}), the sweet-spot ` +
      `model with the ${choose === "lowest-rmsecv" ? "lowest RMSECV" : "fewest LVs"}; ${sweetCount} models are in the sweet spot. The lowest RMSECV ` +
      "of a screen is a selection score and optimistic: estimate the error of the whole screen with nestedValidate or a test set.",
  };

  /** What runScreen does for screenPLSDA. */
  const CLASS_SCREEN = {
    name: "screenPLSDA",
    lowest: "lowest-error",
    tolerance: "errorTolerance",
    defaultTolerance: 0.02,
    toleranceKind: "error rate",
    badTolerance: "patworks:modelSelection:InvalidErrorTolerance",
    columns: ["errorRateCal", "errorRateCV", "balancedErrorCV", "accuracyCV", "balancedAccuracyCV", "rmsec", "rmsecv", "ratio"],
    score: "balancedErrorCV",
    scoring: "balancedError",
    model(options) {
      onlyOptions("modelOptions of screenPLSDA", options, ["scale", "algorithm"], ["scale"]);
      return plsda({ components: 1, ...options });
    },
    input(dataset) {
      const labels = requireClasses(dataset, "screenPLSDA");
      const classes = classMetric(labels, labels, "accuracy").classOrder;
      if (classes.length < 2) throw selectionError("patworks:modelSelection:TooFewClasses", `screenPLSDA needs at least two classes; every row is ${shown(classes[0])}.`);
      const gapped = dataset.X.some(Number.isNaN);
      requireFinite(dataset, { missing: gapped });
      return { gapped, classes };
    },
    /**
     * The folds of runScreen: stratified on the classes, min(5, the smallest
     * class) of them; with groups venetian over whole groups. `folds` and
     * `splitSeed` keep them stratified; another design is asked for by its
     * method, blockSize or foldIds. The result records the draw (method, folds
     * and seed), not only its fold ids.
     */
    async folds(dataset, options, groups) {
      const { method, folds, blockSize, seed, foldIds } = options;
      const grouped = (groups ?? false) !== false;
      const stratified = method === "stratified" ? foldIds === undefined : !grouped && [method, blockSize, foldIds].every((v) => v === undefined);
      if (!stratified) return screenFolds(dataset, options, groups);
      // What a fold holds out whole: a group, else a row.
      const units = grouped ? splitCodes(labelsOf(dataset, groups, "groups", "INVALID_OPTION"), dataset.rows, "Groups") : null;
      const members = new Map();
      dataset.classes.forEach((label, i) => members.set(label, (members.get(label) ?? new Set()).add(units ? units[i] : i)));
      const smallest = core.least(Array.from(members.values(), (rows) => rows.size));
      const numFolds = folds === undefined ? Math.max(2, Math.min(5, smallest)) : resolveSplit(dataset.rows, { folds }).folds;
      // blockSize belongs to venetian blinds: makeSplits says so.
      const design = await makeSplits(dataset, { method: "stratified", labels: true, numFolds, blockSize, seed, ...(grouped ? { groups } : {}) });
      return { ...workflowFolds(dataset, { foldIds: design.foldIds }), split: { method: "stratified", folds: numFolds, blockSize: 1, seed: design.seed } };
    },
    engine: (pipelines, { dataset, axis, foldIds, splits, counts, model, weights, groups, nuisance }) => new (xengine().ClassScreenRun)(pipelines, labelJSON(dataset.classes), dataset.X, dataset.rows, dataset.cols, axis, foldIds, counts, model.scale, model.algorithm, weights, groups, ...nuisance, splits),
    predictions: (positions, classes) => Array.from(positions, (k) => classes[k] ?? null),
    rank: (models, ...rule) =>
      screenNumbers(
        xengine().rankClassScreen(
          JSON.stringify(models.map(({ m, passed, counts }) => ({ balancedErrorCV: m.balancedErrorCV, ratio: m.ratio, ratioInfinite: m.ratio === Infinity, components: m.numComponents, passed, foldErrors: passed ? counts.foldErrors : [] }))),
          ...rule,
        ),
      ),
    lowestModel: (ranking) => ({ minErrorModelId: ranking.minErrorModel }),
    thresholds: (ranking, oneSE) => ({
      errorTolerance: ranking.tolerance,
      rule: oneSE ? "1se" : "fraction",
      errorStandardError: ranking.standardError,
      minError: ranking.minError,
      errorLimit: ranking.limit,
      minScore: ranking.minError,
      scoreLimit: ranking.limit,
    }),
    summary: ({ pipes, nComp, models, passedCount, sweetCount, best, bestRow, choose, classes }) =>
      `Screened ${pipes.length} pipelines x ${nComp} LV counts = ${models.length} PLS-DA models (${passedCount} passed), ${classes.length} classes. ` +
      `Chosen: model ${best} (${bestRow.recipe}, ${bestRow.numComponents} LVs, CV balanced error ${formatG(bestRow.balancedErrorCV, 3)}, accuracy ${formatG(bestRow.accuracyCV, 3)}, ratio ${formatG(bestRow.ratio, 3)}), the sweet-spot ` +
      `model with the ${choose === "lowest-error" ? "lowest balanced error" : "fewest LVs"}; ${sweetCount} models are in the sweet spot. The lowest error ` +
      "of a screen is a selection score and optimistic: estimate the error of the chosen model on a separate test set.",
    more: (classes) => ({ classes, task: "classification", scoreColumn: "balancedErrorCV" }),
  };

  /**
   * Port of patworks.modelSelection.screenPLSDA: screenPLS for classes. Every
   * pipeline that takes one option from each stage is followed by plsda() with
   * each count in `components`, cross-validated on the same folds and ranked by
   * the balanced error (1 - the mean recall of the classes, over all rows held
   * out) and the overfit ratio (RMSECV / RMSEC of the 0/1 class indicators).
   *   const screen = await pw.screenPLSDA({ scatter: [null, pw.snv(), pw.msc()] }, [1, 2, 3, 4], cal);
   * It reads dataset.classes. Options as screenPLS, but:
   *   method, folds    default "stratified" on the classes (this screen only),
   *                    min(5, the smallest class) folds, drawn with splitSeed
   *                    (2300); with groups venetian over whole groups
   *   choose           "fewest-components" (default) or "lowest-error"
   *   errorTolerance   sweet spot: balanced error at most the lowest plus T, an
   *                    error rate (default 0.02), or "1se"
   *   modelOptions     { scale, algorithm } of plsda()
   * A class must be in every training set, else that pipeline fails (the first
   * windows in time may lack one). elitePool has null for a row never held out. A step
   * that learns from reference values (OSC, EISC, a selector, in a branch too) is
   * refused before the first fit: there are none. spaSelector() learns from the
   * spectra alone, and foldPLSSelector() with a plsda() as its supportModel
   * learns the classes, on every training set anew.
   * Returns what screenPLS returns, with the columns errorRateCal, errorRateCV,
   * balancedErrorCV, accuracyCV, balancedAccuracyCV, rmsec, rmsecv, ratio;
   * minErrorModelId; classes; thresholds { maxRatio, errorTolerance, rule,
   * errorStandardError, minError, errorLimit, minScore, scoreLimit }; and
   * elitePool.outOfFoldPredictions as class labels.
   */
  function screenPLSDA(...args) {
    return viaCopies((...given) => runScreen(CLASS_SCREEN, ...given), this, args);
  }

  const NESTED_OPTIONS = [...SPLIT_KEYS, "splits", "inner", "innerSplits", "numInnerFolds", "innerSeed", "scoring", "aggregation", "weights", "sampleWeights", "onProgress"];

  /**
   * Port of patworks.modelSelection.nestedValidate: run a whole model search
   * again inside every outer training set, with its own inner folds, and
   * predict the outer test rows with the model that search chose. Rows of an
   * outer test set never reach the search that predicts them (not its
   * preprocessing, its choice nor its refit), so the score is an honest
   * estimate of the complete procedure.
   *   const nested = await pw.nestedValidate(
   *     (train, inner) => pw.gridSearch(factory, grid, train, inner),
   *     cal, { method: "venetian", folds: 5 });
   * search(train, inner, context): `train` is the outer training rows (a
   * dataset), `inner` the inner design to pass on, `context` { fold,
   * trainIds, seed, weights }; it returns an object whose bestEstimator is a
   * fitted pipeline (gridSearch with refit). options:
   *   method, folds, blockSize, seed   the outer folds, as crossValidate's
   *   splits         instead of these or foldIds: any makeSplits result or
   *                  list of { trainIndices, testIndices } (repeats, hold-outs,
   *                  time windows), PATworks' Splits
   *   inner          inner design { method, folds, blockSize } (default
   *                  "kfold" with min(numInnerFolds, rows) folds; with groups,
   *                  "groups", and every method but "time" keeps them whole:
   *                  min(numInnerFolds, groups) folds), or any of makeSplits: its methods, labels or
   *                  foldIds of every row, numRepeats, testFraction,
   *                  initialTrainSize, testSize, gap, orderBy, orderAs. A time
   *                  design goes by the column that the outer one went by, else
   *                  by the order of the dataset
   *   innerSplits    a function (train, context) => makeSplits result, splits
   *                  over the training rows, or fold ids, instead of inner
   *   numInnerFolds  default 3
   *   innerSeed      inner fold seed of outer fold k is innerSeed + k (2300)
   *   scoring        outer metric: "auto" (the search's named scoring, else
   *                  "rmse", or "accuracy" when it chooses classifiers), a
   *                  metric name or (truth, predictions[, weights])
   *   aggregation    "pooled" (default) or "mean-fold": which score is score
   *   weights        one nonnegative weight per row (scoring and context)
   *   onProgress     ({ stage: "outer", done, total }) after each outer fold
   * A dataset with groups keeps them together at both levels
   * (NESTED_GROUP_LEAKAGE otherwise). Returns score, pooledScore, meanScore,
   * foldScores, predictions (every row once), outerFolds (per outer fold:
   * ids, inner fold ids, the choice and the search result) and the split.
   * A design that is no more than folds reaches the search as such ({ foldIds },
   * or the split options), any other as { splits }: innerFoldIds is then null
   * and innerSplits has them, by the places in trainIds.
   * With `splits` also splitPredictions, pooledPredictions with their rows
   * (pooledSampleIndices), splits, testCounts and isPartition; every held-out
   * appearance of a row counts, and predictions is null unless each was held
   * out once.
   * A search may choose classification pipelines: their labels are held
   * against the dataset's classes, reference values are not needed, and
   * metrics has the pooled accuracy, balanced accuracy and MCC. It must then
   * choose one in every outer fold (NESTED_SEARCH_RESULT otherwise).
   * Spectra may contain NaN (missing values): `train` then holds the gaps, in
   * search and in innerSplits. gridSearch and randomSearch accept them for
   * candidates with pcaImputerStep() or fittedImputerStep() first, or pls() with missingX: "em" and
   * no step before it; a design made from the spectra (Kennard-Stone, duplex)
   * must handle or refuse them. The model an inner search chose is kept, with a
   * warning, when its imputation stopped at the limit in the outer fit.
   * Several responses are predicted together: a metric is the mean over them,
   * and a scoring function gets lists of rows. Every row needs its references.
   */
  async function nestedValidate(search, dataset, options = {}) {
    [dataset, options] = stable([dataset, options]); // read again after an await
    return searching(dataset, () => nestedFolds(search, dataset, options));
  }
  async function nestedFolds(search, dataset, options) {
    const o = oneWeightsOption(workflowOptions("nestedValidate", options, NESTED_OPTIONS));
    if (typeof search !== "function") {
      throw new PatworksError("INVALID_OPTION", "nestedValidate needs a search: (train, inner, context) => pw.gridSearch(factory, grid, train, inner).");
    }
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "nestedValidate needs a dataset.");
    const numInnerFolds = wholeNumber(o.numInnerFolds ?? 3, "numInnerFolds", 2, 1e9);
    const innerSeed = wholeNumber(o.innerSeed ?? 2300, "innerSeed", 0, 4294967295);
    const aggregation = oneOf(o.aggregation ?? "pooled", "aggregation of nestedValidate", ["pooled", "mean-fold"]);
    const onProgress = callback(o.onProgress, "onProgress");
    const requested = o.scoring ?? "auto";
    if (typeof requested !== "string" && typeof requested !== "function") throw new PatworksError("INVALID_OPTION", "scoring of nestedValidate must be a metric name or a function.");
    if (typeof requested === "string" && /^model$/i.test(requested)) throw new PatworksError("INVALID_OPTION", 'Scoring "model" is not ported; use "r2", or "accuracy" for classifiers.');
    const named = typeof requested === "string" && !/^auto$/i.test(requested) ? metricDefinition(requested) : null;
    const inner = workflowOptions("the inner folds", o.inner, [...SPLIT_KEYS, ...NESTED_INNER_KEYS]);
    if (inner.seed !== undefined) {
      throw workflowError("patworks:modelSelection:NestedInnerDesign", "Set innerSeed on nestedValidate (outer fold k uses innerSeed + k), not inner.seed.");
    }
    const loops = await refitPart.get();
    const innerDesign = nestedInnerDesign(o, inner, dataset.rows, loops.searchPlan);
    // Gaps (NaN) reach the search and innerSplits, which accept or refuse them.
    const { Y, responseNames } = dataset;
    if (named?.task === "classification") requireClasses(dataset, `scoring "${named.name}" of nestedValidate`);
    const needsAll = () => searchInput(dataset, dataset.hasReference());
    // (Classifiers read no reference values: whether one that is missing matters is then known with the first model.)
    const unsure = named?.task !== "regression" && dataset.classes !== null && !Y.every(Number.isFinite);
    if (unsure) searchInput(dataset, false);
    else needsAll();
    const q = responseNames.length;
    const apart = q > 1 ? await severalPart.get() : null;
    const { pick, value: valuesOf } = apart?.byRows(q) ?? { pick: (values, rows) => Float64Array.from(rows, (i) => values[i]), value: scoreResponse };
    /** The values of what a search's model predicts, the responses in the order of the dataset. */
    const predictedBy = (predictions) => {
      if (q === 1 && !predictions.responseNames) return predictions.values;
      const [data, predicted] = [dataset, predictions].map((given, k) => responseMatrix(given, ["data", "predictions"][k]));
      const cols = predicted.names?.length ?? predicted.cols;
      if (cols !== q) {
        const names = [predictions.responseNames ?? predictions.responseName].flat().filter(Boolean);
        const alone = JSON.stringify(names.length > 1 ? names : names[0]);
        const go = names.length && names.length < q ? ` The search must fit all it is given: for ${alone} alone, validate on data.response(${alone}).` : "";
        throw workflowError("patworks:modelSelection:PredictionSize", `Outer predictions must match the held-out response shape: the data have ${countedResponses(responseNames, q > 1 ? " responses" : " response")}, and the model of the search predicts ${names.length ? countedResponses(names) : cols}.${go}`);
      }
      return alignedResponses({ data, predictions: predicted })[1].values;
    };
    // nestedValidate checks its weights as the metrics do (metrics.internal.weights).
    const weights = rowWeights(o.weights, dataset.rows, "patworks:metrics:InvalidWeights");
    const plan = loops.searchPlan(dataset, o);
    /** Whether folds or splits have rows with one of the `labels` in training and test. */
    const divides = (labels, { splits, foldIds }) =>
      splits
        ? splits.some(({ trainIndices, testIndices }) => {
            const held = new Set(testIndices.map((i) => labels[i]));
            return trainIndices.some((i) => held.has(labels[i]));
          })
        : groupsAcrossFolds(labels, foldIds) > 0;
    const whole = `Hold out whole groups with { method: "groups" }${plan.splits ? ', or with splits from makeSplits(data, { method: "group", groups: true })' : ""}.`;
    const leak = (how = whole) => workflowError("patworks:modelSelection:NestedGroupLeakage", `Training and validation rows must not share a group at either level. ${how}`);
    if (dataset.groups && divides(dataset.groups, plan)) throw leak();
    // A column that the chosen model draws whole groups by is known once a search is done.
    const checkDrawn = (rows, estimator, design) => {
      const cut = rowsTogether(rows, estimator.template ?? estimator).find(({ drawn, labels }) => drawn && divides(labels, design));
      if (cut) throw workflowError("patworks:modelSelection:NestedGroupLeakage", `Training and validation rows must not share a group at either level, and the model draws whole groups by "${cut.name}". Make it the groups of the dataset with withGroups("${cut.name}"), and hold out whole groups with { method: "groups" }.`);
    };
    /** What the first search chose decides: classes are predicted (true) or values. */
    let classes = null;
    const takeKind = (labels, k) => {
      const kind = (yes) => (yes ? "a classifier" : "a regression model");
      if (classes === null) {
        classes = labels;
        if (labels) requireClasses(dataset, "nestedValidate of a classifier");
        else if (unsure) needsAll();
        if (named && (named.task === "classification") !== labels) throw new PatworksError("INVALID_OPTION", `scoring "${named.name}" is a ${named.task} metric, and the search chose ${kind(labels)}.`);
      } else if (classes !== labels) throw workflowError("patworks:modelSelection:NestedSearchResult", `The search chose ${kind(labels)} in outer fold ${k + 1} and ${kind(classes)} before it, whose predictions have no score together: let it compare models of one kind.`);
    };
    /** The metric that "auto" is: the one the search optimised, when it names one. */
    const searchMetric = ({ scoring }) => {
      let definition = null;
      if (typeof scoring === "string" && !/^(auto|model|)$/i.test(scoring)) {
        try {
          definition = metricDefinition(scoring);
        } catch {
          // not a registered metric: keep the usual one
        }
      }
      if (definition && (definition.task === "classification") !== classes) throw new PatworksError("INVALID_OPTION", `The search says that it compared by "${definition.name}", a ${definition.task} metric, and its model predicts ${classes ? "classes" : "values"}: set scoring of nestedValidate.`);
      return definition?.name ?? (classes ? "accuracy" : "rmse");
    };

    // A metric's value for one set of rows (allowNaN: an undefined fold
    // score is accepted when pooled, as PATworks' scoreOuter does).
    const scoreRows = async (scoring, truth, predicted, w, allowNaN) => {
      const value = typeof scoring === "function" ? await (w ? scoring(truth, predicted, w) : scoring(truth, predicted)) : classes ? nativeScore(truth, predicted, scoring, w ?? undefined) : valuesOf(truth, predicted, w)[scoring];
      if (typeof value !== "number" || !(Number.isFinite(value) || (allowNaN && Number.isNaN(value)))) {
        throw workflowError("patworks:modelSelection:InvalidScore", "Outer scoring must return one finite real numeric scalar.");
      }
      return value;
    };
    const truthOf = (rows) => (classes ? rows.map((i) => dataset.classes[i]) : pick(Y, rows));
    const folds = [];
    const warnings = (plan.warnings ?? leakWarnings(dataset, plan)).slice();
    const chosen = []; // the model of each outer fold
    const parts = []; // what it predicted: values, or lists of a classifier (responses.js' classified)
    const order = [];
    let scoring = null;
    let k = -1;
    for (const { trainIndices: trainRows, testIndices: testRows } of plan.design?.splits ?? foldDesign(plan.foldIds)) {
      k++;
      const train = dataset.take(trainRows);
      const test = dataset.take(testRows);
      const units = train.groups ? train.groupNames().length : train.rows;
      if (units < 2) throw workflowError("patworks:modelSelection:NestedInnerSamples", "Every outer training set needs at least two samples/groups.");
      const context = { fold: k, trainIds: train.ids.slice(), seed: (innerSeed + k) % 4294967296, weights: weights ? Float64Array.from(trainRows, (i) => weights[i]) : null };
      const innerPlan = await innerDesign(train, trainRows, context, units, numInnerFolds);
      if (train.groups && divides(train.groups, innerPlan)) throw leak(innerPlan.splits && 'The inner splits do: whole groups in time are inner: { method: "group-time" }, and a function of your own can take makeSplits(train, { groups: true }).');
      const innerOptions = innerPlan.splits
        ? { splits: frozenCopy(innerPlan.splits) }
        : innerPlan.split.method === "foldIds"
          ? { foldIds: Array.from(innerPlan.foldIds) }
          : { method: innerPlan.split.method, folds: innerPlan.split.folds, blockSize: innerPlan.split.blockSize, seed: innerPlan.split.seed };
      let result;
      try {
        result = await search(train, { ...innerOptions }, context);
      } catch (error) {
        // A search that needs the references it lacks: said of all rows, not of the training rows alone.
        if (unsure && classes === null && error?.code === "NON_FINITE") needsAll();
        throw error;
      }
      const model = result && typeof result === "object" ? result.bestEstimator : null;
      const labels = (model instanceof FittedClassifier || model instanceof FittedNativeClassifier) && model.model !== null;
      if (!labels && !(model instanceof FittedPipeline || isRefitFitted(model))) {
        throw workflowError("patworks:modelSelection:NestedSearchResult", "The search must return an object whose bestEstimator is a fitted regression or classification pipeline (gridSearch with refit: true).");
      }
      takeKind(labels, k);
      checkDrawn(dataset, model, plan);
      checkDrawn(train, model, innerPlan);
      // (And one it only names, a designed set's samples: known now too.)
      for (const text of leakWarnings(dataset, plan, model.template ?? model)) if (!warnings.includes(text)) warnings.push(text);
      if (k === 0) for (const text of innerPlan.warnings) warnings.push(`Inner folds: ${text}`);
      for (const text of innerPlan.ties ?? []) warnings.push(`Inner folds of outer fold ${k + 1}: ${text}`);
      const predictions = await model.predict(test);
      const part = classes ? (await severalPart.get()).classified(model, dataset).held(predictions) : predictedBy(predictions);
      warnings.push(...(predictions.warnings ?? []).map((text) => `Outer fold ${k + 1} of ${plan.numFolds}: ${text}`));
      warnings.push(...fitWarnings(model, `outer fold ${k + 1} of ${plan.numFolds}`));
      const foldScoring = typeof requested === "function" ? requested : (named?.name ?? searchMetric(result));
      scoring ??= foldScoring;
      const w = weights && Float64Array.from(testRows, (i) => weights[i]);
      const predicted = classes ? part.labels.slice() : q > 1 ? pick(part, [...testRows.keys()]) : part.slice();
      const score = aggregation === "pooled" && w && !w.some((v) => v > 0) ? NaN : await scoreRows(foldScoring, truthOf(testRows), predicted, w, aggregation === "pooled");
      chosen.push(model);
      parts.push(part);
      for (const i of testRows) order.push(i);
      folds.push({
        fold: k,
        trainIds: train.ids.slice(),
        testIds: test.ids.slice(),
        inner: innerOptions,
        innerFoldIds: innerPlan.splits ? null : Array.from(innerPlan.foldIds),
        ...(innerPlan.splits && { innerSplits: innerOptions.splits }),
        bestIndex: result.bestIndex ?? null,
        bestParameters: result.bestParameters ?? null,
        bestScore: result.bestScore ?? null,
        score,
        search: result,
      });
      await report(onProgress, { stage: "outer", done: k + 1, total: plan.numFolds });
    }
    const classed = classes ? severalPart.now.classified(chosen, dataset) : null;
    const all = classes ? severalPart.now.together(parts) : new Float64Array(order.length * q);
    if (!classes) parts.reduce((at, part) => (all.set(part, at), at + part.length), 0);
    const allWeights = weights && Float64Array.from(order, (i) => weights[i]);
    const pooledScore = await scoreRows(scoring, truthOf(order), classes ? all.labels.slice() : q > 1 ? pick(all, [...order.keys()]) : all.slice(), allWeights, false);
    if (scoring === "rmse") warnings.push(...(apart?.mixedUnits(dataset, o, "The score is the mean RMSE", "it", "pw.evaluate(data, nested.predictions) has each by itself") ?? []));
    const said = classed?.said(all, order, weights);
    if (said) warnings.push(...(plan.splits ? severalPart.now.unlearned(dataset, plan.splits) : []), ...said.warnings);
    const placeOf = new Map(order.map((row, place) => [row, place]));
    const byRow = () => [...dataset.ids.keys()].map((row) => placeOf.get(row));
    const held = plan.splits ? all : classes ? classed.pick(all, byRow()) : partOfY(all, q, byRow(), [...Array(q).keys()]);
    const foldScores = folds.map((f) => f.score);
    const meanScore = foldScores.reduce((t, v) => t + v, 0) / foldScores.length;
    return {
      score: aggregation === "pooled" ? pooledScore : meanScore,
      pooledScore,
      meanScore,
      foldScores,
      scoring: typeof scoring === "function" ? "custom" : scoring,
      aggregation,
      ...said?.fields,
      ...loops.heldFields(plan, held, dataset, classed),
      outerFolds: folds,
      ...loops.planRecord(plan),
      warnings,
    };
  }

  // nestedValidate's InnerSplitsFcn and InnerDesign.
  const NESTED_INNER_KEYS = ["labels", "groups", "numRepeats", "testFraction", "initialTrainSize", "testSize", "gap", "orderBy", "orderAs"];
  const MAKE_SPLITS_ONLY = ["random", "group", "stratified", "predefined", "holdout", "time", "group-time"];
  // The designs that go by the order of the rows.
  const IN_ORDER = ["time", "group-time", "contiguous", "venetian"];

  /**
   * The inner design of nestedValidate, as (train, trainRows, context, units,
   * numInnerFolds) => a plan (refits.js' searchPlan) over the places in
   * `train`, whose rows stand as the outer design lists them. It comes from
   * `innerSplits(train, context)` (InnerSplitsFcn: a makeSplits result, a
   * list of splits over the training rows, or fold ids), or from `inner`:
   * crossValidate's split options, or makeSplits' (its methods, labels or
   * foldIds given for every original row and sliced to each training set,
   * repeats, sizes in time), then made by makeSplits with the training rows'
   * groups and the outer fold's seed; so is any other method where there are
   * groups, but "groups" itself (the default there). Designs that go by the order of the
   * rows are made on them in that of the dataset (buildInnerSplits); a time
   * design in that of a column, `orderBy`, which is the outer design's when
   * it has one.
   */
  function nestedInnerDesign(o, inner, n, searchPlan) {
    const design = (id, message) => workflowError(id, message);
    if (o.innerSplits !== undefined && typeof o.innerSplits !== "function") {
      throw design("patworks:modelSelection:NestedInnerFactory", "InnerSplitsFcn (innerSplits) must be empty or one function (train, context) => splits.");
    }
    if (o.innerSplits !== undefined && Object.keys(inner).length) throw design("patworks:modelSelection:NestedInnerDesign", "Choose InnerDesign (inner) or InnerSplitsFcn (innerSplits).");
    if (inner.groups !== undefined) throw design("patworks:modelSelection:NestedInnerDesign", "Set Groups and Seed on nestedValidate so both levels use the same independent units.");
    for (const key of ["labels", "foldIds"]) {
      const values = inner[key];
      if (values !== undefined && values !== null && (typeof values !== "object" || typeof values.length !== "number" || (values.length && values.length !== n))) {
        throw design("patworks:modelSelection:NestedInnerDesign", `InnerDesign.${key === "labels" ? "Labels" : "FoldIDs"} needs one value per original row.`);
      }
    }
    const planned = (train, splits) => {
      const plan = searchPlan(train, { splits });
      return { ...plan, warnings: plan.warnings ?? leakWarnings(train, plan) };
    };
    if (o.innerSplits) {
      return async (train, _rows, context) => {
        const given = (await o.innerSplits(train, { ...context })) ?? null;
        const labels = (Array.isArray(given) || ArrayBuffer.isView(given)) && Array.prototype.every.call(given, (v) => typeof v === "number" || typeof v === "string");
        return labels ? workflowFolds(train, { foldIds: Array.from(foldIdCodes(given, train.rows)) }) : planned(train, given);
      };
    }
    if ((inner.testFraction ?? null) !== null && inner.method !== "holdout" && (inner.method === undefined || ["kfold", "venetian", "contiguous", "loo", "groups", ...MAKE_SPLITS_ONLY].includes(inner.method))) {
      throw design("patworks:modelSelection:NestedInnerDesign", `inner.testFraction is the share that a hold-out keeps for testing: give method: "holdout" with it (numRepeats draws several), or leave it out for ${inner.method === undefined ? "folds" : `method "${inner.method}"`}.`);
    }
    const own = MAKE_SPLITS_ONLY.includes(inner.method) || ["foldIds", ...NESTED_INNER_KEYS].some((key) => inner[key] !== undefined);
    return async (train, rows, context, units, numInnerFolds) => {
      // (Folds of whole groups are makeSplits' too, whatever the method; "groups" holds out one group in turn.)
      const made = own || (train.groups && ![undefined, "groups"].includes(inner.method));
      const method = inner.method ?? (made ? "kfold" : train.groups ? "groups" : "kfold");
      const folds = inner.folds ?? (["loo", "groups", "predefined"].includes(method) && !(made && method === "groups") ? undefined : Math.min(numInnerFolds, units));
      // The places of the training rows, for a design in order in that of the dataset.
      const places = [...rows.keys()];
      if (IN_ORDER.includes(method)) places.sort((a, b) => rows[a] - rows[b]);
      const moved = places.some((place, k) => place !== k);
      const data = moved ? train.take(places) : train;
      if (!made) {
        const plan = workflowFolds(data, { method, folds, blockSize: inner.blockSize, seed: context.seed });
        if (!moved) return plan;
        const foldIds = new Array(rows.length);
        places.forEach((place, k) => (foldIds[place] = plan.foldIds[k]));
        return workflowFolds(train, { foldIds });
      }
      // FoldIDs without a Method: PATworks' default kfold, the ids as locks
      // (0 = free, k = fold k); inner.method "predefined" takes them as folds.
      const options = { method: method === "groups" ? "group" : method, numFolds: folds, seed: context.seed };
      for (const key of ["blockSize", "numRepeats", "testFraction", "initialTrainSize", "testSize", "gap"]) options[key] = inner[key];
      for (const key of ["labels", "foldIds"]) if (inner[key]?.length) options[key] = places.map((place) => inner[key][rows[place]]);
      if (train.groups && method !== "time") options.groups = data.groups;
      const order = inner.orderBy === undefined && ["time", "group-time"].includes(method) ? (o.splits ?? {}) : inner;
      Object.assign(options, { orderBy: order.orderBy, orderAs: inner.orderAs ?? order.orderAs });
      let design;
      try {
        design = await makeSplits(data, options);
      } catch (error) {
        const wayOut = inner.folds > units && /^NumFolds cannot exceed/.test(error?.message) ? ` This training part has ${units} ${train.groups ? "groups" : "rows"}: give the number as numInnerFolds in place of folds in inner, and at most that many are made.` : "";
        if (error instanceof PatworksError && error.details?.id) throw new PatworksError(error.code, `Inner design: ${error.message.replace(/ \([\w:]+\)$/, (id) => wayOut + id)}`, error.details);
        throw error;
      }
      const placed = (list) => list.map((k) => places[k]);
      const splits = design.splits.map(({ trainIndices, testIndices, gapIndices }) => ({ trainIndices: placed(trainIndices), testIndices: placed(testIndices), ...(gapIndices && { gapIndices: placed(gapIndices) }) }));
      return { ...planned(train, splits), ties: design.warnings };
    };
  }

  const PERMUTATION_OPTIONS = ["numPermutations", "direction", "seed", "exchangeabilityBlocks", "groups", "permutations", "returnPermutations", "cv", "shuffle", "onProgress"];

  /**
   * Port of patworks.modelSelection.permutationTest: compute a statistic of
   * the whole workflow on the real responses and on numPermutations shuffles
   * of them, and count how often a shuffle scores at least as well:
   * pValue = (1 + extremeCount) / (1 + numPermutations). Of labels, scores that
   * differ by rounding alone are equal, and count.
   * `workflow` is either a pipeline template, cross-validated with the
   * options in `cv` ({ method, folds, blockSize, seed, foldIds or splits,
   * groups, scoring, aggregation, weights } as crossValidate's, default: 5
   * venetian folds, pooled RMSE), or a function
   * (dataset) => number | { score, scoring } that does everything that learns
   * from the data itself (it gets the dataset with its responses shuffled; a
   * crossValidate or nestedValidate result can be returned as it is, its fitted
   * pipelines are disposed once its score is read; of a gridSearch result, with
   * refit: false, return { score: search.bestScore, scoring: search.scoring }).
   * A scoring function (scoring "custom") names no metric, so direction must
   * then be given. Several responses stay together in their rows.
   * Shuffled is what the workflow predicts. Of a classification pipeline that
   * are the classes, and its statistic is crossValidate's score of it. Of a
   * function it is y, or the classes where no row has a reference value; where
   * the result for the real data names a classification metric and the data
   * have classes, these move with y, in the same row orders. options:
   *   numPermutations        default 199 (at most MAX_PERMUTATIONS)
   *   direction              "auto" (from the returned scoring), "minimize"
   *                          or "maximize" (required for a bare number)
   *   seed                   of the shuffles (MATLAB's mt19937ar; default 2300)
   *   exchangeabilityBlocks  one label per row, or the name of a column:
   *                          shuffle within blocks only
   *   groups                 one label per row, the name of a column, or true
   *                          for the dataset's groups: whole groups move
   *                          together
   *   permutations           row orders to use instead (0-based, one list of
   *                          all rows each)
   *   returnPermutations     keep the row orders used (default false)
   *   shuffle                of a function: "y" or "classes", that alone,
   *                          instead of what is said above
   *   onProgress             ({ stage: "permutations", done, total })
   * When no shuffle changed the statistic, p is 1 whatever the data say, and
   * `warnings` says so.
   * With a pls(), pcr() or mlr() template the preprocessing of every fold is
   * computed once where it reads no response, so a shuffle costs the model fits; a template with selector steps (foldPLSSelector,
   * intervalPLSSelector, carsSelector, mcuveSelector, spaSelector,
   * covSelSelector, recursivePLSSelector) refits them
   * on every training fold of every shuffle, as crossValidate does. Its
   * cross-validation's warnings (grouped data split row-wise) are returned.
   * A template ending with a wave-7 regressor or a classifier, or a predictionEnsemble(), is
   * refitted on every fold of every shuffle (preprocessing included). Leading
   * row-wise steps are applied once in all of these.
   */
  function permutationTest(...args) {
    const run = async (workflow, dataset, options = {}) => {
      const o = workflowOptions("permutationTest", options, PERMUTATION_OPTIONS);
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "permutationTest needs a dataset.");
      const n = dataset.rows;
      const drawCount0 = wholeNumber(o.numPermutations ?? 199, "numPermutations", 1, MAX_PERMUTATIONS);
      const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
      const requested = oneOf(o.direction ?? "auto", "direction", ["auto", "minimize", "maximize"]);
      const keep = o.returnPermutations ?? false;
      if (typeof keep !== "boolean") throw new PatworksError("INVALID_OPTION", "returnPermutations must be true or false.");
      const onProgress = callback(o.onProgress, "onProgress");
      const { Y, responseNames } = dataset;
      const columns = [...responseNames.keys()];
      const shuffle = o.shuffle === undefined ? null : oneOf(o.shuffle, "shuffle", ["y", "classes"]);
      const how = typeof workflow === "function" ? null : resolvePlan(isPipelineTemplate(workflow) ? workflow : null, "permutationTest", { got: describeWorkflow(workflow), responses: responseNames });
      if (how && shuffle) throw new PatworksError("INVALID_OPTION", "shuffle is for a workflow that is a function: a pipeline says itself what it predicts, and that is shuffled.");
      // The classes alone: PATworks' Y, which is the class labels where a SpectralData has no responses.
      const byClass = how ? how.model.kind === "classifier" : shuffle === "classes" || (!shuffle && dataset.classes !== null && Y.every(Number.isNaN));
      if (byClass) requireClasses(dataset, how ? "permutationTest of a classifier" : 'shuffle: "classes"');
      else if (!Y.every(Number.isFinite)) {
        const has = dataset.hasReference();
        const go = `${responseNames.length > 1 ? ` These rows lack one: ${dataset.ids.filter((_, i) => !has[i]).join(", ")}. Leave them out with data.whereReferences().` : ""}${!how && !shuffle && dataset.classes ? ' Or shuffle the classes: { shuffle: "classes" }.' : ""}`;
        throw workflowError("patworks:modelSelection:ResponseSize", `Y must contain finite responses or labels in sample rows.${go}`);
      }
      const exchangeId = "patworks:modelSelection:PermutationExchangeability";
      const labelMessage = "Group/block labels must contain one finite nonmissing label per row.";
      const blocks = labelCodes(namedLabels(dataset, o.exchangeabilityBlocks, "exchangeabilityBlocks"), n, "exchangeabilityBlocks", exchangeId, labelMessage);
      const groups = labelCodes(o.groups === false ? undefined : labelsOf(dataset, o.groups, "groups"), n, "groups", exchangeId, labelMessage);
      requireEngine();

      let supplied = null;
      if (o.permutations !== undefined) {
        // One order may be given alone (a list of row positions).
        const given = o.permutations;
        const single = ArrayBuffer.isView(given) || (Array.isArray(given) && given.length && !Array.isArray(given[0]) && !ArrayBuffer.isView(given[0]));
        const list = single ? [given] : given;
        if (!Array.isArray(list) || !list.length) throw workflowError("patworks:modelSelection:PermutationIndices", "permutations must be a list of row orders, each a list of all row positions (0-based).");
        if (list.length > MAX_PERMUTATIONS) {
          throw new PatworksError("INVALID_OPTION", `permutations holds ${list.length} row orders; at most ${MAX_PERMUTATIONS} (pw.MAX_PERMUTATIONS) are run.`);
        }
        supplied = list.map((rows) => {
          const sorted = rows && typeof rows.length === "number" ? Array.from(rows).sort((a, b) => a - b) : [];
          if (sorted.length !== n || sorted.some((v, i) => v !== i)) {
            throw workflowError("patworks:modelSelection:PermutationIndices", "Each supplied column must permute all original row indices once.");
          }
          return Array.from(rows);
        });
      }
      const drawCount = supplied ? supplied.length : drawCount0;

      let draws;
      let runner = null;
      try {
        try {
          draws = new (xengine().PermutationDraws)(n, blocks, groups, seed);
        } catch (error) {
          throw engineFailure(error, "PERMUTATION_EXCHANGEABILITY");
        }
        if (supplied) {
          for (const rows of supplied) {
            try {
              draws.check(Float64Array.from(rows));
            } catch (error) {
              throw engineFailure(error, "PERMUTATION_EXCHANGEABILITY");
            }
          }
        }
        // The statistic of the workflow for the references `y` (of several responses row by row) and the classes, each null where
        // it is as given: [value, scoring], scoring "" when the workflow names no metric (a number, or a scoring
        // function: "custom").
        let evaluate;
        let warnings = [];
        const dataOf = (y, classes) => new Dataset({ ...dataset, ...(y && inPlace(dataset, y)), ...(classes && { classes }) });
        if (how) {
          const loops = await refitPart.get();
          const cv = workflowOptions("permutationTest's cv", o.cv, [...SPLIT_KEYS, "splits", "groups", "scoring", "aggregation", "weights"]);
          const last = workflow.steps?.at(-1); // (an ensemble has none)
          // A scoring function names no metric: permutationTest's direction
          // must then be given (PATworks: an unnamed Scoring). "auto" is what
          // crossValidate scores such a pipeline by.
          const custom = typeof cv.scoring === "function";
          const usual = !byClass ? "rmse" : last.op === "plsda" ? "balancedAccuracy" : "accuracy";
          const scoring = searchScoring("permutationTest", { ...cv, direction: custom ? requested : "auto", scoring: cv.scoring ?? "auto" }, usual);
          if (byClass && !custom) classScoring(scoring.metric);
          try {
            checkInput(how, dataset, byClass ? {} : { response: !how.several });
          } catch (error) {
            // (Each fold's spectra are prepared once for all shuffles: such a model would fill them anew with each.)
            if (last?.missingX !== "em" || error.code !== "NON_FINITE") throw error;
            throw new PatworksError(error.code, `${error.message} A model that fills them itself (missingX: "em") is tested inside a function: permutationTest((d) => pw.crossValidate(template, d, { folds: 5 }), data).`, error.details);
          }
          const plan = loops.searchPlan(dataset, cv);
          warnings = leakWarnings(dataset, plan, workflow);
          const weights = rowWeights(cv.weights, n);
          if (how.loop === "refit" || (plan.splits && how.loop === "engine-chain")) {
            // Every fold refitted per shuffle: the engine's loops do not take this model, or its filters, which learn from the shuffled responses, or a list of splits.
            evaluate = await refitPermutationEvaluator(workflow, dataset, { cv, plan, scoring, weights, warnings, how, byClass, dataOf, loops });
          } else {
            const pre = workflow.steps.slice(0, -1);
            const { data, part, splits } = loops.engineRows(dataset, plan);
            checkFlat(pre, data);
            const score = async (y, predicted) => {
              const { score } = await (plan.splits ? loops.scoreHeld(workflow, dataOf(y), scoring, predicted, plan, weights) : cvScores(scoring, y, predicted, plan.foldIds, weights));
              return [score, scoring.metric ?? ""];
            };
            if (how.loop === "engine-chain") {
              // Steps may learn from the responses: each shuffle refits them on
              // every training fold (the chain cross-validation).
              evaluate = async (y) => {
                let predicted;
                try {
                  predicted = chainPredictions(workflow, dataset, plan, y);
                } catch (error) {
                  throw engineFailure(error, "CV_FAILED", dataset, plan);
                }
                return score(y, predicted);
              };
            } else {
              try {
                runner = new (xengine().PreparedCvRun)(engineSteps(pre), MODELS[last.op].engine, data.X, data.rows, data.cols, Float64Array.from(data.axis), plan.foldIds ?? new Uint32Array(0), last.components ?? 1, last.fitIntercept ?? true, last.scale, splits);
              } catch (error) {
                throw loops.planFailure(error, data, plan);
              }
              evaluate = async (y) => {
                let predicted;
                try {
                  predicted = runner.run(part ? Float64Array.from(part, (row) => y[row]) : y);
                } catch (error) {
                  throw loops.planFailure(error, data, plan);
                }
                return score(y, predicted);
              };
            }
          }
        } else {
          evaluate = async (y, classes) => {
            const result = await workflow(dataOf(y, classes));
            let value = result;
            let scoring = "";
            // crossValidate() without `scoring` gives the pooled RMSE as rmse alone: PATworks' Score, by its default "rmse".
            if (value && typeof value === "object" && !("score" in value) && "rmse" in value && ("numFolds" in value || "numSplits" in value)) value = { score: value.rmse, scoring: "rmse" };
            if (value && typeof value === "object" && "score" in value) {
              // gridSearch and nestedValidate report a scoring function as "custom".
              if (typeof value.scoring === "string" && value.scoring !== "custom") scoring = value.scoring;
              value = value.score;
            }
            // Only the score is kept: free the models a search result holds
            // (each shuffle refits them; WebAssembly memory is not collected).
            releaseFitted(result);
            if (typeof value !== "number" || !Number.isFinite(value)) {
              throw workflowError("patworks:modelSelection:InvalidScore", `The complete workflow must return one finite real statistic, or the result of crossValidate() or nestedValidate(), or an object such as { score: search.bestScore, scoring: search.scoring } of a gridSearch(); got ${typeof value === "number" ? `a score of ${value}` : value && typeof value === "object" ? `an object with ${Object.keys(value).slice(0, 5).join(", ") || "nothing"}` : shown(value)}.`);
            }
            return [value, scoring];
          };
        }

        const y = byClass ? null : Float64Array.from(Y);
        const [observed, scoring] = await evaluate(y, null);
        // Direction: an explicit one must agree with a named metric; "auto"
        // follows the metric the workflow reports.
        let direction = requested;
        const named = scoring.length > 0 && scoring.toLowerCase() !== "model";
        if (named) {
          const natural = metricDefinition(scoring).direction;
          if (requested !== "auto" && requested !== natural) {
            throw workflowError(
              "patworks:modelSelection:DirectionConflict",
              `The workflow scores by "${scoring}", which should be ${natural === "none" ? "brought to its target" : `${natural}d`}, but direction "${requested}" was given.`,
            );
          }
          if (requested === "auto") direction = natural;
        }
        if (direction !== "minimize" && direction !== "maximize") {
          throw workflowError(
            "patworks:modelSelection:MissingDirection",
            'direction "auto" needs a workflow that returns { score, scoring } with a named metric (a pipeline template does); otherwise set direction "minimize" (errors such as RMSE) or "maximize" (R²).',
          );
        }
        const withClasses = byClass || (!how && !shuffle && named && dataset.classes !== null && metricDefinition(scoring).task === "classification");
        const nullStatistics = new Float64Array(drawCount);
        const permutations = keep ? [] : null;
        let changed = false;
        for (let d = 0; d < drawCount; d++) {
          const rows = supplied ? supplied[d] : draws.next();
          const values = y && partOfY(y, columns.length, rows, columns);
          const classes = withClasses ? Array.from(rows, (row) => dataset.classes[row]) : null;
          changed ||= Boolean(values?.some((v, i) => v !== y[i]) || classes?.some((c, i) => c !== dataset.classes[i]));
          try {
            nullStatistics[d] = (await evaluate(values, classes))[0];
          } catch (error) {
            // Shuffled classes can leave the rows of a fold without one of them.
            if (!(how && byClass && error instanceof PatworksError)) throw error;
            throw new PatworksError(error.code, `Shuffle ${d + 1} of ${drawCount}: ${error.message}`, error.details);
          }
          if (keep) permutations.push(Array.from(rows));
          await report(onProgress, { stage: "permutations", done: d + 1, total: drawCount });
        }
        // Scores of labels that differ by rounding alone are ties, and a tie counts.
        const labelled = withClasses || (named && metricDefinition(scoring).task === "classification");
        const equal = (v) => (labelled ? sameScore(v, observed, named ? scoring : null) : v === observed);
        if (changed && nullStatistics.every(equal)) {
          const what = byClass ? "the classes" : withClasses ? "the reference values and the classes" : "the reference values";
          const why = how ? "The model gives the same result whatever it learns, as one that names the largest class for every sample" : `The workflow does not use what was shuffled (say shuffle: "${byClass ? "y" : "classes"}" for the ${byClass ? "reference values" : "classes"} instead), or gives the same result whatever it learns`;
          warnings.push(`No shuffle of ${what} changed the statistic, so p is 1 whatever the data say. ${why}.`);
        }
        const maximize = direction === "maximize";
        const extremeCount = nullStatistics.filter((v) => equal(v) || (maximize ? v > observed : v < observed)).length;
        return {
          pValue: (1 + extremeCount) / (1 + drawCount),
          observedStatistic: observed,
          nullStatistics,
          extremeCount,
          direction,
          scoring,
          numPermutations: drawCount,
          numEvaluations: drawCount + 1,
          numPermutationUnits: draws.numUnits,
          numExchangeabilityBlocks: draws.numBlocks,
          seed,
          permutations,
          warnings,
        };
      } finally {
        draws?.free();
        runner?.free();
      }
    };
    return viaCopies((...given) => searching(given[1], () => run(...given)), this, args);
  }

  /**
   * Dispose the fitted pipelines of a gridSearch or nestedValidate result
   * (bestEstimator, and each outer fold's search), whose score is all a
   * permutation test keeps.
   */
  function releaseFitted(result, depth = 0) {
    if (!result || typeof result !== "object" || depth > 4) return;
    const { bestEstimator: fitted } = result;
    if ([FittedPipeline, FittedClassifier, FittedNativeClassifier].some((kind) => fitted instanceof kind) || isRefitFitted(fitted)) fitted.dispose();
    if (Array.isArray(result.outerFolds)) for (const fold of result.outerFolds) releaseFitted(fold?.search, depth + 1);
  }

  /**
   * permutationTest's statistic for a template that is refitted on every fold: the
   * cross-validated score with the options in `cv`, every fold or split of
   * `plan` refitted on the shuffled responses or classes (leading row-wise
   * steps are shared, see searching); several responses are fitted and scored
   * together, and labels scored, in responses.js. What the folds say of the
   * data as they are is added to `warnings`.
   */
  async function refitPermutationEvaluator(workflow, dataset, { cv, plan, scoring, weights, warnings, how, byClass, dataOf, loops }) {
    const apart = how.several || byClass ? await severalPart.get() : null;
    const classed = byClass ? apart.classified(workflow, dataset, "permutationTest of a classifier") : null;
    if (how.several) for (const text of apart.mixedUnits(dataset, cv, "The statistic is the mean RMSE", "the p-value", `data.response(${JSON.stringify(dataset.responseNames[0])}) tests one alone`, 'cv: { scoring: "r2" }')) warnings.push(text);
    const doubted = new Map(); // each doubt of the shuffles: its place in `warnings`, and in how many of them
    let first = true; // (the references as they are: no shuffle changes how the gaps are filled)
    return async (y, classes) => {
      const shuffled = dataOf(y, classes);
      const own = emLog(plan.numFolds);
      const { predictions, em } = how.several ? await apart.sharedFits([workflow], shuffled, plan, plan.splits && loops.splitFailure(plan))(workflow) : { predictions: await loops.refittedHeld(workflow, shuffled, plan, own, classed), em: own };
      if (first) {
        const said = classed ? [...(plan.splits ? apart.unlearned(dataset, plan.splits) : []), ...classed.said(predictions, plan.rows ?? [...dataset.ids.keys()], weights).warnings] : [];
        for (const text of [...em.warnings, ...said]) warnings.push(text);
      } else for (const text of em.doubts.keys()) {
        const { at = warnings.length, count = 0 } = doubted.get(text) ?? {};
        doubted.set(text, { at, count: count + 1 });
        warnings[at] = `With the ${byClass ? "classes" : "reference values"} shuffled, ${count + 1} ${count ? "times" : "time"}: ${text}`;
      }
      first = false;
      const { score } = await loops.scoreHeld(workflow, shuffled, scoring, classed ? predictions.labels : predictions, plan, weights, apart);
      return [score, scoring.metric ?? ""];
    };
  }

  // ---- randomizationTest

  const RANDOMIZATION_OPTIONS = ["groups", "loss", "tail", "numPermutations", "seed"];

  /**
   * Port of patworks.metrics.randomizationTest (van der Voet 1994): do two
   * models predict the same held-out samples equally well? The signs of the
   * per-sample loss differences (B minus A) are flipped at random, all 2^m
   * patterns when there are few units (exact), and pValue is the share at
   * least as extreme as the observed mean difference. `reference`,
   * `predictionsA` and `predictionsB` are numbers, rows of numbers, a dataset (its
   * references) or predictions. options:
   *   groups           one label per sample naming its independent unit, the
   *                    name of a column of the reference dataset, or true for
   *                    its groups: replicate scans flip together
   *   loss             "squared" (default; compares RMSE) or "absolute" (MAE)
   *   tail             "both" (default), "left" (B smaller error) or "right"
   *   numPermutations  random patterns (default 1999, at least 99)
   *   seed             MATLAB's mt19937ar stream (default 2300)
   * Returns pValue, difference (mean loss B - A), scoreA, scoreB (RMSE or
   * MAE), numSamples, numUnits, numPermutations, exact and null (the mean
   * differences of the patterns). Several responses share the patterns: pValue,
   * difference, scoreA, scoreB and null are then in perResponse, a list with one
   * { response, ... } for each.
   */
  function randomizationTest(...args) {
    const run = async (reference, predictionsA, predictionsB, options = {}) => {
      const o = workflowOptions("randomizationTest", options, RANDOMIZATION_OPTIONS);
      // A single row of values is a vector, as MATLAB's columnwise reads it.
      const vector = (m) => (m.rows === 1 && m.cols > 1 && !m.names ? { ...m, rows: m.cols, cols: 1 } : m);
      const inputs = alignedResponses(Object.fromEntries(Object.entries({ reference, predictionsA, predictionsB }).map(([what, input]) => [what, vector(responseMatrix(input, what))])));
      const [y, a, b] = inputs;
      const { cols: q } = y;
      const { names } = inputs.find((m) => m.names) ?? {};
      if (inputs.some((m) => m.rows !== y.rows || m.cols !== y.cols)) {
        throw workflowError("patworks:metrics:RandomizationSize", `Y, PA and PB must be vectors or matrices of the same size; got ${y.rows}, ${a.rows} and ${b.rows} rows${inputs.some((m) => m.cols > 1) ? ` of ${y.cols}, ${a.cols} and ${b.cols} responses` : ""}.`);
      }
      const withIds = inputs.filter((m) => m.ids);
      if (withIds.some((m) => m.ids.some((id, i) => id !== withIds[0].ids[i]))) {
        throw new PatworksError("SHAPE_MISMATCH", "The reference and the predictions carry different ids, or the same ids in a different order; compare the same rows in the same order.");
      }
      if (o.groups === true && !(reference instanceof Dataset && reference.groups)) throw new PatworksError("NO_GROUPS", "groups: true needs a reference dataset with groups.");
      const groups = labelCodes(labelsOf(reference, o.groups, "groups"), y.rows, "groups", "patworks:metrics:RandomizationGroups", `Groups must hold one label per sample (${y.rows}).`);
      const loss = o.loss ?? "squared";
      const tail = o.tail ?? "both";
      const numPermutations = wholeNumber(o.numPermutations ?? 1999, "numPermutations", 0, Number.MAX_SAFE_INTEGER);
      const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
      let out;
      try {
        // (One sample of several responses is no several samples of one: the engine, which takes a row for these, is given its first value, and says that one unit is too few.)
        const few = names && y.rows === 1;
        const of = (m) => (few ? m.values.slice(0, 1) : m.values);
        out = xengine().randomizationTest(of(y), of(a), of(b), y.rows, few ? 1 : q, groups, String(loss), String(tail), numPermutations, seed);
      } catch (error) {
        throw engineFailure(error, "RANDOMIZATION_FAILED");
      }
      // [pValue (q), difference (q), scoreA (q), scoreB (q), numUnits, numPermutations, exact, null (patterns x q)]
      const common = { numSamples: y.rows, numUnits: out[4 * q], numPermutations: out[4 * q + 1], exact: out[4 * q + 2] === 1 };
      const scored = (j) => ({ pValue: out[j], difference: out[q + j], scoreA: out[2 * q + j], scoreB: out[3 * q + j], ...common, null: out.slice(4 * q + 3).filter((_, k) => k % q === j), loss, tail, seed });
      if (q === 1) return scored(0);
      const responseNames = names ?? Array.from({ length: q }, (_, j) => `Response ${j + 1}`);
      return { ...common, responseNames, loss, tail, seed, perResponse: responseNames.map((response, j) => ({ response, ...scored(j) })) };
    };
    return viaExtras(run, this, args);
  }

  return { kernelTwoSampleTest, limitOfDetection, nestedValidate, nextReferenceSample, permutationTest, randomizationTest, sampleParameters, screenPLS, screenPLSDA, selectAssayBatch, selectionStability, summarizeWorkflow, variogram };
}

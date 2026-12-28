// A fitted model as Python source: one file (pw.exportModel), or that with a
// manifest, check rows and verify.py (pw.exportBundle). patworks.js loads this
// file with the first call of one of them. No DOM.
//
// Port (first cut) of patworks.io.exportModel and patworks.io.exportBundle for
// a fitted pls(), pcr(), mlr() or lssvm() (of one response or several), svr() or
// svmda() pipeline, a fitted pca() and fitted steps, with or without one at their end. The source is generated in the
// extras module (patworks_core::export_model) from the fitted numbers alone:
// no name or label of the data reaches it, and the unit of the axis only when
// the program is to check it, as hexadecimal digits, never as code; so are the
// names of the classes, which classify() gives. Nothing is
// written or sent: both functions return texts.

/** The two functions, made with what they take from patworks.js, which is the caller. */
export function functions({ Dataset, FittedFeatureSchema, FittedPipeline, PatworksError, Pipeline, checkConfidence, emStages, emWarnings, engine, engineSteps, exportRows, extras, matrixInput, modelInput, onlyOptions, readFeatureSchema, rowsMark, sameAxis, severalPart, shown, stable, startsWithImputer, withExtrasModel, xengine }) {
  /** PATworks' names of the steps that can be exported, by op in lower case. */
  const EXPORT_CLASSES = Object.fromEntries(
    [
      ...["SNV", "MSC", "EMSC", "PolynomialBaseline", "LinearBaseline", "ConstantBaseline", "ReferenceBaseline", "AsLS", "AirPLS", "ArPLS", "WhittakerFilter", "IModPolyBaseline", "BackgroundFit", "WaveletDenoiser", "EISC", "OPLEC", "VSN", "PoissonScaler", "SpectralBandFeatures", "SplineBaseline", "TopHatBaseline", "SNIPBaseline", "RubberbandBaseline", "MedianFilter", "HampelFilter", "GaussianSmoother", "LOWESSSmoother", "PSplineSmoother", "ModifiedSincFilter", "SIMCADerivative", "SavGol", "NorrisWilliamsDerivative", "MeanFilter", "EPO", "GLSW", "DirectOrthogonalization", "OPLSFilter", "OSC", "VectorNormalizer", "RangeNormalizer", "PeakNormalizer", "BandNormalizer", "MinMaxScaler", "SubsetSNV", "CenteredVectorNormalizer", "PQN", "RNV", "IntensityConverter", "NonNegativeClip", "MeanCenter", "StandardScaler", "ParetoScaler", "VastScaler", "BlockScaler", "GroupCenter", "FittedImputer", "IndexSelector", "RangeSelector"].map((name) => [name.toLowerCase(), `patworks.preprocessing.${name}`]),
      ["pls1", "patworks.regression.PLS"],
      ["pcr", "patworks.regression.PCR"],
      ["mlr", "patworks.regression.MLR"],
      ["pca", "patworks.decomposition.PCA"],
      ["lssvm", "patworks.regression.LSSVM"],
      ["svr", "patworks.regression.SVR"],
      ["svmda", "patworks.classification.SVMDA"],
    ],
  );

  const EXPORT_CODES = {
    UnsupportedExport: "UNSUPPORTED_EXPORT",
    UnfittedExport: "NOT_FITTED",
    InvalidExportState: "EXPORT_FAILED",
    TrainingDataExport: "TRAINING_DATA_EXPORT",
    ExportExtension: "INVALID_OPTION",
    ExportName: "INVALID_OPTION",
    ExportTolerance: "INVALID_OPTION",
    ExportProbes: "INVALID_PROBES",
    ExportCalibration: "NOT_CALIBRATION",
    ExportCalibrationMissing: "NOT_CALIBRATION",
    NonconvergedEM: "NONCONVERGED_EM",
    UnconvergedSVM: "NOT_CONVERGED",
    ExportDomain: "UNSUPPORTED_MODEL",
    ExportLimit: "UNSUPPORTED_MODEL",
    NoExportSchema: "INVALID_OPTION",
    FeatureAxis: "AXIS_MISMATCH",
    FeatureUnits: "INVALID_OPTION",
    InfluenceCalibrationOnly: "NOT_CALIBRATION",
  };

  function exportFail(name, message, details = {}) {
    const id = name.includes(":") ? name : `patworks:io:${name}`;
    return new PatworksError(EXPORT_CODES[id.split(":").pop()] ?? "EXPORT_FAILED", `${message} (${id})`, { id, ...details });
  }

  /** An engine error of the export, typed by the id at its end. */
  function exportError(error) {
    if (error instanceof PatworksError) return error;
    const found = /^([\s\S]*) \((patworks:\w+:\w+)\)$/.exec(error?.message ?? "");
    return found ? exportFail(found[2], found[1]) : new PatworksError("EXPORT_FAILED", error?.message ?? String(error));
  }

  const PYTHON_RESERVED = "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(" ");

  /** writeModel's rules for the file name: a .py module name. */
  function exportFilename(filename) {
    if (typeof filename !== "string") throw new PatworksError("INVALID_OPTION", `filename must be text such as "beer_model.py"; got ${shown(filename)}.`);
    if (/\.java$/.test(filename)) throw exportFail("UnsupportedExport", "Programs are written in Python alone, which runs where these are used: choose a .py file.");
    if (!filename.endsWith(".py")) throw exportFail("ExportExtension", "Choose a .py file.");
    const name = filename.slice(0, -3);
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) || PYTHON_RESERVED.includes(name) || ["math", "numbers"].includes(name.toLowerCase())) {
      throw exportFail("ExportName", "Choose a Python module name such as beer_model.py.");
    }
    return filename;
  }

  const EXPORT_OPTIONS = ["language", "calibration", "confidence", "limitMethod", "allowTrainingData", "allowNonconvergedEM", "alignment", "axisTolerance"];

  function exportOptions(what, options, more) {
    onlyOptions(what, options, [...EXPORT_OPTIONS, ...more], ["allowTrainingData", "allowNonconvergedEM"]);
    const { language = "python", confidence = 0.95, limitMethod = "parametric", allowTrainingData = false, allowNonconvergedEM = false, calibration, alignment = "positional", axisTolerance = 0 } = options;
    if (typeof language === "string" && language.toLowerCase() === "java") throw exportFail("UnsupportedExport", "Programs are written in Python alone, which runs where these are used: language is \"python\".");
    if (typeof language !== "string" || language.toLowerCase() !== "python") throw new PatworksError("INVALID_OPTION", `language must be "python"; got ${shown(language)}.`);
    checkConfidence(confidence);
    if (limitMethod !== "parametric" && limitMethod !== "percentile") throw new PatworksError("INVALID_OPTION", `limitMethod must be "parametric" or "percentile"; got ${shown(limitMethod)}.`);
    // (a default that is written out asks for nothing, as in PATworks)
    if (calibration === undefined && (confidence !== 0.95 || limitMethod !== "parametric")) throw exportFail("ExportCalibration", "Supply calibration with confidence or limitMethod.");
    if (calibration !== undefined && !(calibration instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "calibration must be a dataset: the rows the model was fitted on, unprocessed and in fit order.");
    if (!["positional", "strict", "reorder"].includes(alignment)) throw new PatworksError("INVALID_OPTION", `alignment must be "positional", "strict" or "reorder"; got ${shown(alignment)}.`);
    if (typeof axisTolerance !== "number" || !Number.isFinite(axisTolerance) || axisTolerance < 0) throw new PatworksError("INVALID_OPTION", `axisTolerance must be a finite number of at least 0; got ${shown(axisTolerance)}.`);
    if (alignment === "positional" && axisTolerance !== 0) throw new PatworksError("INVALID_OPTION", 'axisTolerance needs alignment: "strict" or "reorder": a positional program does not look at the axis.');
    return { limits: { confidence, percentile: limitMethod === "percentile" }, allowTrainingData, allowNonconvergedEM, calibration, alignment, axisTolerance };
  }

  /** PATworks' class names of a fitted pipeline's steps, for the manifest. */
  function exportStepNames(steps) {
    return steps.map(({ op }) => {
      const name = String(op).split(".").pop();
      return EXPORT_CLASSES[name.toLowerCase()] ?? (/Selector$/i.test(name) ? `patworks.featureSelection.${name}` : `patworks.preprocessing.${name}`);
    });
  }

  /**
   * A fitted pca(), or fitSteps() that end in one, as the functions below read
   * a pipeline: its scores are what it predicts. `model` and `preprocessor` are
   * the copies that patworks.js made for this export and frees after it.
   */
  class FittedScores {
    constructor(held) {
      const { fitted, preprocessor = null, model } = held;
      const own = exportRows.get(held);
      const { dataset } = own;
      exportRows.set(this, own);
      const d = JSON.parse(model.details());
      const steps = fitted.steps ?? [fitted.describe()];
      const { missingX, maxIterations, tolerance } = steps[steps.length - 1];
      // (a new row with a gap is refused, as by the program: missingX is about the calibration)
      this.steps = [...steps.slice(0, -1), { ...steps[steps.length - 1], missingX: "error" }];
      Object.assign(this, { preprocessor, model, modelType: "pca", axis: fitted.axis, axisUnit: fitted.axisUnit, trainIds: fitted.trainIds, outputs: d.numComponentsFitted });
      if (missingX !== "em") return;
      const { converged, terminationReason, numIterations, lastRelativeChange, numMissing } = d;
      this.em = [{ location: "", model: "patworks.decomposition.PCA", missingX: "em", converged, terminationReason, numIterations, maxIterations, lastRelativeChange, tolerance, numMissing }];
      this.stopped = d.warnings;
      this.imputation = { numMissing, missingEntries: d.missingEntries.map(([row, column]) => ({ id: dataset.ids[row], row, column })) };
      const X = Float64Array.from(dataset.X);
      d.missingEntries.forEach(([row, column], k) => (X[row * dataset.cols + column] = d.imputedValues[k]));
      this.calibration = { X, rows: dataset.rows, ids: dataset.ids };
    }

    async predict(dataset) {
      const X = modelInput(this, dataset, "The export", { missing: true });
      const out = this.model.transform(X, dataset.rows, "error", false);
      try {
        return { values: Float64Array.from(out.numbers) };
      } finally {
        out.free();
      }
    }
  }

  /**
   * A pipeline that ends in a support vector machine, as the functions below
   * read one. Its program is made of the numbers that its engine's object
   * gives, which may be in another module than the export: `machine` stands
   * for the model there.
   */
  class FittedMachine {
    constructor(held) {
      const { fitted, preprocessor, model } = held;
      const { steps, axis, axisUnit, trainIds, modelType, details } = fitted;
      const isLeastSquares = modelType === "LSSVM";
      const classes = fitted.classes?.map(String) ?? null;
      exportRows.set(this, exportRows.get(held));
      /** Why its solver stopped early and what helps, in the words of the fit. */
      this.unfinished = fitted.doubts?.[0];
      const { kernel } = steps[steps.length - 1];
      const linear = kernel === "linear";
      const { responseNames } = fitted; // (of an lssvm() or an svr() of several)
      Object.assign(this, { steps, axis, axisUnit, trainIds, modelType, preprocessor, model, classes, responseNames, outputs: (classes ?? responseNames)?.length ?? 1, em: [], stopped: [] });
      /** PATworks' SVM of the report and the manifest. */
      this.svm = {
        kernel,
        containsFittedSpectra: !linear,
        dataIncluded: linear ? "linear weights" : isLeastSquares ? "all standardized training spectra" : "standardized support vectors",
        ...(isLeastSquares ? {} : { converged: details.converged }),
        ...(classes ? { classes } : {}),
      };
      this.machine = {
        exportProgram: (stages, width) => xengine().ExportProgram.ofMachine(stages, width, model.portable(), JSON.stringify(classes)),
        exportCheck: (program, X, raw, rows, abs, rel) => program.check(X, raw, rows, this.values(X, rows), abs, rel),
      };
    }

    /** The outputs of the program for rows as the model sees them: a classifier's decision values stand behind the labels. */
    values(X, rows) {
      try {
        return this.classes ? this.model.classify(X, rows).slice(rows, rows * (1 + this.outputs)) : Float64Array.from(this.model.predict(X, rows));
      } catch (error) {
        throw exportError(error); // (a kernel value beyond the range of a double)
      }
    }

    async predict(dataset) {
      return { values: this.values(modelInput(this, dataset, "The export", { missing: true }), dataset.rows) };
    }

    /** exportSVM and requireDisclosure: whether it may leave. */
    checked(allowTrainingData) {
      const { kernel, containsFittedSpectra, dataIncluded, converged } = this.svm;
      if (converged === false) throw exportFail("UnconvergedSVM", `This support vector machine is not exported: ${this.unfinished} Then fit it again.`);
      if (containsFittedSpectra && !allowTrainingData) {
        throw exportFail("TrainingDataExport", `This ${kernel} export would contain ${dataIncluded} (individual training rows). Check that the recipients may see the calibration data, then pass allowTrainingData: true.`);
      }
    }
  }

  /**
   * fitSteps() without a PCA at their end, as the functions below read a
   * pipeline: the spectra that leave the last step are what it predicts
   * (exportPlan.m: a Pipeline or a transformer without a model, `transform`).
   */
  class FittedSpectra {
    constructor(held) {
      const { fitted, preprocessor } = held;
      const { steps, axis, axisUnit, trainIds, outputAxis, features } = fitted;
      exportRows.set(this, exportRows.get(held));
      Object.assign(this, { steps, axis, axisUnit, trainIds, preprocessor, model: true, modelType: "steps", outputs: outputAxis.length, em: [], stopped: [] });
      /** What the outputs are the values at; null for computed features. */
      this.outputAxis = features ? null : Array.from(outputAxis);
      this.machine = {
        exportProgram: (stages, width) => xengine().ExportProgram.ofSteps(stages, width),
        exportCheck: (program, X, raw, rows, abs, rel) => program.check(X, raw, rows, X, abs, rel),
      };
    }

    async predict(dataset) {
      return { values: modelInput(this, dataset, "The export", { missing: true }) };
    }
  }

  /** The steps before the model of `fitted`, or all of them where there is none. */
  const stepsOf = (fitted) => (fitted instanceof FittedSpectra ? fitted.steps : fitted.steps.slice(0, -1));

  /** What an export was given: patworks.js hands over what is no FittedPipeline in parts. */
  function asPipeline(given) {
    if (!given || typeof given !== "object" || !exportRows.get(given)?.parts) return given;
    const { fitted, model } = given;
    if (!model) return new FittedSpectra(given);
    return fitted.modelType ? new FittedMachine(given) : new FittedScores(given);
  }

  /** Whether `fitted` is a pipeline of several responses (responses.js; an lssvm() or an svr() of them is a FittedMachine by now), and how many outputs its program has: one for each, in their order, or one for each component. */
  const isSeveral = (fitted) => Boolean(severalPart.now?.isFitted(fitted));
  const outputsOf = (fitted) => (isSeveral(fitted) ? fitted.responseNames.length : fitted.outputs ?? 1);
  const operationOf = (fitted) => (fitted instanceof FittedScores || fitted instanceof FittedSpectra ? "transform" : fitted instanceof FittedMachine && fitted.classes ? "decision" : "predict");
  /** What the output `k` of an operation is, for a message. */
  const outputName = (fitted, k) => (outputsOf(fitted) === 1 ? "the prediction of" : `${fitted instanceof FittedSpectra ? "variable" : { transform: "component", decision: "class" }[operationOf(fitted)] ?? "response"} ${k} (0-based) of`);

  /** Whether the steps of `fitted` are the start module's, which does not know the stages of a program: they are fitted again (refitStages). */
  const isRefitted = ({ preprocessor }) => Boolean(preprocessor) && typeof preprocessor.portable !== "function";

  /** One step that was fitted by a function of its own, which keeps no spectra to check a program on. */
  const alone = " Fit the step with pw.fitSteps([step], dataset), and export that. One that learns from the reference values is exported with the model behind it.";
  const ALONE = { FittedStep: alone, FittedGroupCenter: " Only its mode \"centroid\" can be: fit pw.fitSteps([pw.groupCenterStep({ mode: \"centroid\" })], dataset), and export that.", FittedImputerModel: alone };

  const notExported = (what, name, advice = ALONE[name] ?? "") => exportFail("UnsupportedExport", `${what} takes a fitted pls(), pcr(), mlr(), lssvm(), svr() or svmda() pipeline, a fitted pca() or fitSteps(); ${name} cannot be exported.${advice}`);

  /**
   * exportPlan, requireDisclosure and exportEMCheck: the numbers of the fitted
   * preprocessing (null where refitStages gives them later), or the refusal.
   * Read when the export is called.
   */
  function exportStages(fitted, what, { allowTrainingData, allowNonconvergedEM }) {
    if (fitted instanceof Pipeline || (fitted && typeof fitted === "object" && (Array.isArray(fitted.steps) || fitted.op === "PCA") && typeof fitted.fit === "function" && typeof fitted.predict !== "function")) {
      throw exportFail("UnfittedExport", "Fit the model before exporting it.");
    }
    if ([fitted].flat().some((step) => typeof step?.op === "string" && !("trainIds" in step))) throw exportFail("UnfittedExport", "Fit the steps before exporting them: pw.fitSteps([...], dataset).");
    if (!(fitted instanceof FittedPipeline || fitted instanceof FittedScores || fitted instanceof FittedSpectra || fitted instanceof FittedMachine || isSeveral(fitted))) {
      if (fitted?.base && fitted.rotation) {
        const kind = { pls1: "pls" }[fitted.base.modelType] ?? fitted.base.modelType;
        throw notExported(what, `a rotated ${kind}()`, kind === "plsda" ? "" : " Give the model as it was before the rotation, model.base: it makes the same predictions.");
      }
      const last = Array.isArray(fitted?.steps) ? fitted.steps[fitted.steps.length - 1] : null;
      const name = !fitted || typeof fitted !== "object" ? shown(fitted) : typeof last?.op === "string" ? `a ${last.op} pipeline` : fitted.constructor?.name ?? "this object";
      throw notExported(what, name);
    }
    if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (isSeveral(fitted) && !["pls1", "pcr", "mlr"].includes(fitted.modelType)) throw notExported(what, `a ${fitted.modelType} pipeline`); // (of one response neither)
    if (fitted instanceof FittedMachine) fitted.checked(allowTrainingData);
    let stages = isRefitted(fitted) ? null : new Float64Array(0);
    try {
      if (stages && fitted.preprocessor) stages = fitted.preprocessor.portable();
    } catch (error) {
      throw exportError(error);
    }
    const [stopped] = allowNonconvergedEM ? [] : fitted.stopped ?? emWarnings(fitted, "export");
    if (stopped) {
      throw exportFail(
        "NonconvergedEM",
        `${stopped.replace(/ \(patworks:missing:NotConverged\)$/, "")} Export refused: the generated code would deploy this model unchanged. Refit with another way to fill the gaps, or pass allowNonconvergedEM: true to export it anyway (report.em records the stopped imputation).`,
      );
    }
    return stages;
  }

  /** Whether the spectra of the fit are still those it read. */
  const isIntact = (own) => own.dataset.X === own.X && rowsMark(own.X) === own.mark;

  /**
   * The rows to fit the steps of the start module again on (null for other
   * steps), a copy: those the steps learned from where the model learned from
   * fewer, else those of the fit; if these were edited since, the
   * `calibration` that was given. `read` is what the export reads of either.
   */
  function refitRows(fitted, calibration, read) {
    if (!isRefitted(fitted)) return null;
    const own = exportRows.get(fitted);
    if (own.learned) return own.learned;
    if (calibration && isIntact(own)) return { X: Float64Array.from(own.X), rows: own.dataset.rows };
    return { X: read.raw, rows: read.rows };
  }

  /**
   * The stages of the steps of `fitted`, fitted again in the extras module: the
   * same code on the same rows gives the same bits, and exportCheck compares
   * the whole with the model. Steps that take each spectrum by itself learn
   * nothing from the others: one is enough, and a refusal of a slow one is quick.
   */
  function refitStages(fitted, { X, rows: all }) {
    const [json, none, cols] = [engineSteps(stepsOf(fitted)), new Uint32Array(0), fitted.axis.length];
    const rows = engine.rowwiseSteps(json).every(Boolean) ? 1 : all;
    const steps = xengine().SupervisedPreprocessor.fitGrouped(json, X.subarray(0, rows * cols), new Float64Array(rows).fill(NaN), rows, cols, Float64Array.from(fitted.axis), none, new Float64Array(0), none);
    try {
      return steps.portable();
    } finally {
      steps.free();
    }
  }

  /** The rows of the fit, unprocessed and as model input, when the caller gives none. */
  function exportFitRows(fitted) {
    const own = exportRows.get(fitted);
    if (!isIntact(own)) {
      throw exportFail("ExportCalibration", "The spectra this pipeline was fitted on were changed after the fit, so the export cannot be checked on them. Fit the pipeline again, on a copy if the spectra are edited in place.");
    }
    // The exported program of a model fitted with missingX: "em" takes no gaps: it is checked on the completed rows.
    if (fitted.imputation?.numMissing) return completedRows(fitted);
    return exportInput(fitted, own.dataset);
  }

  /** The rows of `dataset`, unprocessed and as model input, both copies: the caller may change the spectra before the export is done. */
  function exportInput(fitted, dataset) {
    const raw = Float64Array.from(dataset.X);
    const X = modelInput(fitted, dataset, "The export", { missing: true });
    return { raw, X: X === dataset.X ? raw : X, rows: dataset.rows }; // (without a step the input is the spectra themselves)
  }

  /** The calibration rows of a bare model fitted with missingX: "em", their gaps imputed; it has no step, so they are its input too. */
  const completedRows = ({ calibration }) => ({ raw: calibration.X, X: calibration.X, rows: calibration.rows });

  /** Whether NaN stands in `dataset`, the rows of the model in its order, exactly where the fit of a bare model with missingX: "em" imputed. */
  function sameGaps(fitted, dataset) {
    const entries = fitted.imputation?.missingEntries ?? [];
    if (!entries.length || dataset.rows !== fitted.calibration.rows) return false;
    const rows = new Map(fitted.calibration.ids.map((id, i) => [id, i])); // (`row` counts those that missingY: "omit" left out)
    const gaps = new Set(entries.map(({ id, column }) => rows.get(id) * dataset.cols + column));
    return dataset.X.every((v, i) => Number.isNaN(v) === gaps.has(i));
  }

  /** The calibration rows, unprocessed and as model input (exportDomain's checks of the raw rows). */
  function exportCalibration(fitted, calibration) {
    if (fitted.modelType === "mlr" || fitted instanceof FittedMachine || fitted instanceof FittedSpectra) throw exportFail("ExportDomain", "Domain checks require terminal PLS, PCR or PCA.");
    if (!sameAxis(calibration.axis, fitted.axis)) throw new PatworksError("AXIS_MISMATCH", "The calibration rows are not on the model's axis.");
    const left = fitted.numOmittedRows;
    if (left && calibration.rows !== fitted.calibration.rows) throw exportFail("ExportCalibration", `The model left out ${left} of the ${fitted.trainIds.length} rows it was fitted on, for want of a reference value (fitted.omittedIds), and its limits come from the others: give those alone as calibration, data.whereReferences().`);
    let gaps = false;
    for (const v of calibration.X) {
      if (v === Infinity || v === -Infinity) throw exportFail("ExportCalibration", "The calibration rows must not contain Inf.");
      if (Number.isNaN(v)) gaps = true;
    }
    if (gaps && !startsWithImputer(fitted)) {
      if (!sameGaps(fitted, calibration)) {
        throw exportFail(
          "ExportCalibrationMissing",
          'The calibration rows contain NaN. Keep NaN only for a pipeline that starts with fittedImputerStep(), or for a pls() with missingX: "em" and no step before it at exactly the entries its fit imputed (fitted.imputation.missingEntries).',
        );
      }
      // The rows as the fit completed them; the observed values must be those of the fit.
      const own = completedRows(fitted);
      const raw = calibration.X.map((v, i) => (Number.isNaN(v) ? own.X[i] : v));
      return { raw, X: raw, rows: calibration.rows };
    }
    return exportInput(fitted, calibration);
  }

  /** exportEMCheck's report: how the imputation of missingX: "em" went, one entry per model that has it. */
  const exportEm = (fitted) =>
    fitted.em ?? emStages(fitted).map(({ row }) => ({
      location: row.location,
      model: row.model,
      missingX: "em",
      converged: row.converged,
      terminationReason: row.terminationReason,
      numIterations: row.numIterations,
      maxIterations: row.maxIterations,
      lastRelativeChange: row.lastRelativeChange,
      tolerance: row.tolerance,
      numMissing: row.numMissing,
    }));

  /** Half a surrogate pair, which no file can hold. */
  const HALF_PAIR = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  /**
   * What the program checks of the axis (PATworks' FeatureSchema): null for a
   * positional one, else featureSchema()'s own reader of metadata, fitted on
   * the axis of the calibration and its unit if it has one.
   */
  function exportSchema({ axis, axisUnit }, { alignment, axisTolerance }) {
    if (alignment === "positional") return null;
    if (axisUnit && HALF_PAIR.test(axisUnit)) throw exportFail("FeatureUnits", `The unit of the axis must be text that a file can hold; got ${shown(axisUnit)}.`);
    return new FittedFeatureSchema({ alignment, axisTolerance }, readFeatureSchema({ xAxis: axis, ...(axisUnit ? { xAxisUnits: axisUnit } : {}) }, axis.length, axisTolerance), axis.length);
  }

  /** The names of what a row comes with, as PATworks writes them. */
  const requiredMetadata = (schema) => (schema ? ["XAxis", ...(schema.schema.xAxisUnits === undefined ? [] : ["XAxisUnits"])] : []);

  function exportReport(program, fitted, filename, schema) {
    const domain = JSON.parse(program.domain);
    return {
      file: filename,
      language: "Python",
      operation: operationOf(fitted),
      numFeaturesIn: fitted.axis.length,
      numOutputs: outputsOf(fitted),
      ...(fitted.outputAxis && fitted instanceof FittedSpectra ? { outputAxis: fitted.outputAxis.slice() } : {}),
      ...(fitted.responseNames ? { responseNames: fitted.responseNames.slice() } : {}), // (here alone: the source and the manifest hold no name)
      sourceVersion: engine.version(),
      svm: fitted.svm ? { ...fitted.svm } : null,
      domain: domain && Object.fromEntries(Object.entries(domain).map(([key, value]) => [key[0].toLowerCase() + key.slice(1), value])),
      requiredMetadata: requiredMetadata(schema),
      alignment: schema?.alignment ?? "positional",
      em: exportEm(fitted),
    };
  }

  /** How closely (absolute and relative) the exported arithmetic has to follow the engine on the calibration rows, whatever tolerance verify.py is given. */
  const EXPORT_TOLERANCE = 1e-10;

  /** `use` the model of `fitted` as the extras module has it: one of several responses (those of pcr() and mlr() as one: ModelPerResponse), and a PCA, is there already, and a machine has what stands for it. */
  function withModel(fitted, use) {
    if (fitted instanceof FittedPipeline && !isSeveral(fitted)) return withExtrasModel(fitted, use);
    if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (fitted.machine) return extras().then(() => use(fitted.machine)); // (its own steps and model may have needed another module)
    return use(fitted.model);
  }

  /**
   * Build the program in the extras module, check that it computes what the
   * engine computes on the calibration rows (the whole program, from the
   * unprocessed rows: those given, or those of the fit), give it to `use`, and
   * free it. Without `stages` the steps are fitted on the rows `refit` first.
   */
  function withExportProgram(fitted, stages, refit, schema, calibration, own, limits, probes, use) {
    return withModel(fitted, (model) => {
      let program;
      try {
        program = model.exportProgram(stages ?? refitStages(fitted, refit), fitted.axis.length);
        if (calibration) model.exportDomain(program, calibration.X, calibration.rows, limits.confidence, limits.percentile, probes.X, probes.rows);
        if (schema) program.align(Float64Array.from(schema.schema.xAxis), schema.schema.xAxisUnits, schema.axisTolerance, schema.alignment === "reorder");
        model.exportCheck(program, own.X, own.raw, own.rows, EXPORT_TOLERANCE, EXPORT_TOLERANCE);
        return use(program);
      } catch (error) {
        throw exportError(error);
      } finally {
        program?.free();
      }
    });
  }

  /**
   * patworks.io.exportModel (first cut): a fitted pls(), pcr(), mlr(), lssvm(),
   * svr() or svmda() pipeline, a fitted pca() or fitSteps(), as one standalone Python 3 module, returned as text. Options:
   * filename (default "Calibration.py": a Python module name, checked),
   * language "python", calibration (the rows of the fit, unprocessed and in
   * fit order: adds assess() with T², Q and leverage limits; pls(), pcr() and pca()
   * only), confidence of those limits (default 0.95), limitMethod,
   * allowTrainingData, allowNonconvergedEM. Returns { source, report }.
   *
   * limitMethod "parametric" (the default) gives assess() the T² and Q limits
   * of fitted.diagnostics() for a new spectrum (F prediction limit and
   * Jackson-Mudholkar), so both flag the same spectra; "percentile" takes them
   * from the calibration rows' own distances. The leverage limit is a
   * percentile with either. A parametric limit that is undefined (no residual
   * variation left, or a pcr() without intercept) is refused
   * (UNSUPPORTED_MODEL, patworks:io:ExportLimit). report.domain names each
   * limit and its rule.
   *
   * Steps that can be exported: snv, msc, emsc, detrend,
   * linearBaseline, constantBaseline, referenceBaseline, asls, airpls, arpls, whittaker
   * and psplineSmoother (not with a lambda for each spectrum), gaussianSmoother,
   * lowessSmoother (without robust rounds), modifiedSincFilter, simcaDerivative,
   * medianFilter, hampel, waveletDenoiser, splineBaseline, topHatBaseline,
   * snipBaseline, rubberband, imodpolyBaseline, backgroundFit (one background, a
   * polynomial or no baseline), eisc, oplec, vsn, poissonScale,
   * spectralBandFeatures, savgol, norrisWilliams, meanFilter,
   * epo, glsw, directOrthogonalization, oplsFilter, osc, vectorNormalize,
   * rangeNormalize, peakNormalize, bandNormalize, minMaxScale, subsetSNV,
   * centeredVectorNormalize, pqn, rnv, convertIntensity, nonNegative,
   * pca() before the model, meanCenter, standardScale, paretoScale, vastScaler, blockScaler, a
   * groupCenterStep of mode "centroid", every variable selector, and a mean,
   * median or constant fittedImputerStep first. Any other step is refused by
   * name (UNSUPPORTED_EXPORT); none is skipped. So is a model whose exported
   * arithmetic does not give the engine's predictions of the calibration rows
   * within 1e-10 + 1e-10 relative, or in which rounding alone could move a
   * prediction further: MLR on variables that are collinear after SNV or MSC,
   * a scaler on a variable that is constant to rounding (the derivative where
   * every spectrum is flat), a small signal on a very large baseline. The whole
   * program is run for this on the unprocessed rows of the fit, which must not
   * have been edited since; with calibration, assess() too.
   *
   * A pls() fitted with missingX: "em" is exported as the model it is: its code
   * refuses NaN. When the imputation stopped at its limit the export is refused
   * (NONCONVERGED_EM) unless allowNonconvergedEM is true; report.em says how it
   * went. Its `calibration` rows keep their NaN exactly where the fit imputed.
   *
   * A fitted pca(), and fitSteps() that end in pca(), give transform(row) and
   * transform_many(rows), the scores (whitened with whiten: true), in place of
   * predict(); assess() has the T² and Q of the scores that are not whitened.
   * Other fitSteps() give the spectrum as the steps leave it, a value for each
   * of report.outputAxis (which computed features do not have); no limits.
   *
   * An lssvm(), svr() or svmda() with the linear kernel is exported as weights.
   * With any other the source holds every calibration spectrum as the model
   * sees it (lssvm()), or those that support the machine, and is refused
   * (TRAINING_DATA_EXPORT) without allowTrainingData: true; report.svm says what
   * is in it. None has limits. One whose solver stopped early is refused
   * (NOT_CONVERGED). An svmda() gives decision(row), a value for each class in
   * the order of report.svm.classes, and classify(row), the name of the largest;
   * the names are in the source as hexadecimal digits. Probabilities are not
   * exported.
   *
   * A pls(), pcr(), mlr() or lssvm() of several responses gives predict() a
   * number for each, in the order of report.responseNames; neither the source
   * nor a bundle names them.
   *
   * alignment "positional" (the default) gives predict(row), which takes the
   * values in the order of the calibration and knows no axis. "strict" gives
   * predict(row, metadata), metadata = {"XAxis": [...], "XAxisUnits": "nm"} (the
   * unit where the data have one), which refuses a row on another axis, in
   * another order or in another unit by PATworks' names (FeatureAxis,
   * FeatureUnits, MissingFeatureMetadata); "reorder" puts the channels in the
   * order of the calibration by their coordinates first. Coordinates may
   * differ by axisTolerance (default 0, in units of the axis), which must be
   * less than half the smallest distance of two channels (AXIS_MISMATCH).
   *
   * The source holds every fitted parameter as plain numbers. These can
   * reveal the mean and spread of the calibration spectra: share it only with
   * recipients allowed to see them.
   */
  async function exportModel(fitted, options = {}) {
    const what = "exportModel()";
    options = stable(options); // read again after an await
    const { limits, calibration, ...allowed } = exportOptions(what, options, ["filename"]);
    const filename = exportFilename(options.filename ?? "Calibration.py");
    fitted = asPipeline(fitted);
    const stages = exportStages(fitted, what, allowed);
    const rows = calibration ? exportCalibration(fitted, calibration) : null;
    const own = rows ?? exportFitRows(fitted);
    const schema = exportSchema(fitted, allowed);
    return withExportProgram(fitted, stages, refitRows(fitted, calibration, own), schema, rows, own, limits, { X: new Float64Array(0), rows: 0 }, (program) => ({
      source: program.python(),
      report: exportReport(program, fitted, filename, schema),
    }));
  }

  /** A number as text that Python reads back to the same double ("Infinity" and "NaN" included). */
  const exactText = (v) => (Object.is(v, -0) ? "-0.0" : String(v));

  /** Text as the hexadecimal digits of its UTF-8 bytes. */
  const hexText = (text) => Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, "0")).join("");

  /** One check file: four header lines (the axis and its unit as `metadata` has them; none for a positional model), then the rows. */
  function exportCase(rows, { xAxis = [], xAxisUnits } = {}) {
    const header = [["FeatureNames"], ["XAxis", ...Array.from(xAxis, exactText)], ["XAxisUnits", ...(xAxisUnits === undefined ? [] : [hexText(xAxisUnits)])], ["FeatureUnits"]];
    return `${[...header, ...rows.map((row) => Array.from(row, exactText))].map((line) => line.join("\t")).join("\n")}\n`;
  }

  /**
   * exportBundle's headerChecks: `row` under a wrong header (another unit, or
   * no axis when it has no unit) and turned round with its axis, each tried
   * with featureSchema() here before the program is to do the same.
   * `outputs` are those of the row, for a program that puts it in order.
   */
  function headerChecks(schema, row, outputs) {
    const right = schema.schema;
    const tried = (metadata) => {
      try {
        return { order: schema.order(metadata), rejection: "" };
      } catch (error) {
        return { rejection: error.details?.id?.split(":").pop() ?? String(error) };
      }
    };
    const expect = (ok) => {
      if (!ok) throw exportFail("ExportProbes", "The check of the axis does not do here what the program is to do. Nothing was exported.");
    };
    const wrong = right.xAxisUnits === undefined ? {} : { ...right, xAxisUnits: `${right.xAxisUnits}-changed` };
    const reason = right.xAxisUnits === undefined ? "MissingFeatureMetadata" : "FeatureUnits";
    expect(tried(wrong).rejection === reason);
    const cases = [{ file: "invalid-header.tsv", rejection: reason, text: exportCase([row], wrong) }];
    if (row.length < 2) return cases;
    const turned = { ...right, xAxis: right.xAxis.slice().reverse() };
    const turnedRow = Array.from(row).reverse();
    const { order, rejection } = tried(turned);
    const reorder = schema.alignment === "reorder";
    expect(reorder ? order?.every((k, j) => Object.is(turnedRow[k], row[j])) : rejection === "FeatureAxis");
    cases.push({ file: "reversed.tsv", rejection, text: exportCase([reorder ? [...turnedRow, ...outputs] : turnedRow], turned) });
    return cases;
  }

  /** An object of the report with the names that PATworks gives its fields. */
  const upperNames = (entry) => entry && Object.fromEntries(Object.entries(entry).map(([key, value]) => [key[0].toUpperCase() + key.slice(1), value]));

  const EXPORT_DOMAIN_COLUMNS = ["T2", "Q", "Leverage", "T2Limit", "QLimit", "LeverageLimit", "T2Flag", "QFlag", "LeverageFlag", "OutsideDomain"];

  /** Where the T² and Q limits of assess come from, for the receiver (exportBundle's limitNote). */
  const EXPORT_LIMIT_NOTES = {
    parametric:
      "The T2 limit is the F prediction limit and the Q limit the Jackson-Mudholkar limit that PATworks Online applies to new samples (limitMethod \"parametric\"). The leverage limit is a calibration percentile. The limits do not guarantee future coverage.",
    percentile: "The limits are calibration percentiles (limitMethod \"percentile\"), not the parametric limits that PATworks Online shows. Calibration percentiles give no guarantee of future coverage.",
  };

  /** exportBundle's instructions(): fixed text and numbers only. */
  function exportReadme(manifest) {
    const inputs = manifest.MissingInputs ? "inputs (finite, or NaN for a missing channel, which the fitted imputer fills)" : "finite inputs";
    const transforms = manifest.Operation === "transform";
    const scores = transforms && manifest.Steps.at(-1) === EXPORT_CLASSES.pca;
    const outputs = manifest.NumOutputs === 1 ? "1 output" : `${manifest.NumOutputs} outputs`;
    const positional = manifest.Alignment === "positional";
    const unit = manifest.RequiredMetadata.includes("XAxisUnits");
    const note = manifest.SVM
      ? `This export contains ${manifest.SVM.DataIncluded}${manifest.SVM.ContainsFittedSpectra ? ": Calibration.py holds individual calibration rows" : ""}. Check sharing permissions.${manifest.SVM.Classes ? " Use classify for the winning text label and decision for the fitted class scores. The manifest lists the class order. Scores are not calibrated probabilities." : ""}`
      : manifest.Domain
      ? `Call Calibration.assess with the same raw input for the output and domain flags. Review high T2 or leverage for extrapolation and high Q for an unusual residual. Q uses the final estimator input after preprocessing and selection. ${EXPORT_LIMIT_NOTES[manifest.Domain.LimitMethod]} Accepted TSV rows append the diagnostic columns named in manifest.json.`
      : transforms && !scores
      ? "This is preprocessing alone: it has no domain limits, which are those of a latent model."
      : "This export has no domain limits. Export with calibration to enable assess on latent models.";
    return `${[
      "# PATworks calibration",
      "",
      "Check the ModelID, steps, fitted axis and tolerances in manifest.json.",
      "Only run source from a trusted sender. The folder contains the supplied probes and their outputs, computed by PATworks Online (WebAssembly).",
      "",
      "## Verify on the receiving computer",
      "",
      "Open a terminal here. With Python 3.8 or later run `python -I -B verify.py`.",
      "A failed check exits with an error. Read the file, row and output number before using the model.",
      "The reference test compares each output with WebAssembly using abs(error) <= AbsTol + RelTol * abs(expected).",
      "The check program contains the tolerances. Editing manifest.json cannot relax them.",
      "",
      "## Use the model",
      "",
      `Call Calibration.${manifest.Operation} with ${manifest.NumFeaturesIn} ${inputs}${positional ? "" : " and their axis"} for ${outputs}.`,
      ...(positional ? [] : [`The axis is a dictionary: ${manifest.Operation}(row, {"XAxis": [the ${manifest.NumFeaturesIn} coordinates of the row]${unit ? ', "XAxisUnits": "their unit"' : ""}}), as FittedSchema in manifest.json has ${unit ? "them" : "it"}.`]),
      ...(scores ? ["The outputs are the scores of a principal component analysis, the first component first."] : transforms ? [`The outputs are the spectrum as the last step leaves it${manifest.OutputAxis ? ", one value for each of OutputAxis in manifest.json" : ", one value for each feature that it computes"}.`] : manifest.NumOutputs === 1 || manifest.SVM?.Classes ? [] : ["The outputs are in the order of the responses of the model, which this folder does not name: ask the sender for it."]),
      "See verify.py for a complete calling example. Preserve the fitted channel units.",
      positional
        ? "This positional model cannot check channel identity. Verify order and units upstream against Axis and AxisUnit in manifest.json."
        : `The model refuses a row whose axis${unit ? " or unit" : ""} is not that of the calibration (${manifest.Alignment === "strict" ? "in the same order" : "in any order: it puts the channels in place by their coordinates"}, each coordinate within ${manifest.AxisTolerance}). It cannot detect values that were exchanged under an unchanged axis.`,
      ...(manifest.Steps.some((name) => /\.(AsLS|AirPLS|ArPLS)$/.test(name)) ? ["The baseline of each spectrum is found in rounds, and the model stops at the same round as PATworks Online. A spectrum that an earlier step has computed on can lie on the limit of that rule to rounding: then either may stop one round before the other, and the outputs differ by what a round changes."] : []),
      ...(manifest.Steps.some((name) => name.endsWith(".IModPolyBaseline")) ? ["The polynomial under each spectrum is found in rounds. A spectrum can lie, to rounding, on the limit of what counts as a peak or of the rule that ends the rounds: then the model may decide otherwise than PATworks Online, and the outputs differ by what that changes."] : []),
      note,
      "A successful check establishes agreement on these rows. Validate performance with independent samples.",
      "",
      positional ? "The first four TSV lines hold the header, empty for a positional model." : "The first four TSV lines hold the header. The unit is in it as the hexadecimal digits of its UTF-8 bytes.",
      "Each remaining line contains the input columns followed by expected outputs for accepted cases.",
      "For deliberate rejections, manifest.json records the expected error and the file contains only inputs.",
    ].join("\n")}\n`;
  }

  /**
   * patworks.io.exportBundle (first cut): the source of exportModel() with a
   * manifest, `probes` (unprocessed rows on the model's axis: a dataset,
   * { X, rows, cols } or an array of rows) and their predictions here, and a
   * verify.py that checks them on the receiving computer. Options of
   * exportModel() except filename, and modelID (text, default "unassigned"),
   * absTol and relTol (default 1e-10 each: how closely Python has to match).
   * Returns { files, manifest, report }: files maps each file name to its
   * text (Calibration.py, verify.py, manifest.json, README.md, reference.tsv,
   * and nonfinite.tsv when the pipeline starts with an imputer; with an
   * alignment, invalid-header.tsv and reversed.tsv, the first probe with
   * another unit, or no axis, and turned round with its axis).
   *
   * The probe rows and their predictions travel with the source: use
   * synthetic or approved rows. NaN is accepted in them only when the pipeline
   * starts with an imputer; infinite values never. Row names, dates, groups
   * and reference values of a probe dataset are not included.
   */
  async function exportBundle(fitted, probes, options = {}) {
    const what = "exportBundle()";
    [probes, options] = stable([probes, options]); // read again after an await
    const { limits, calibration, ...allowed } = exportOptions(what, options, ["metadata", "modelID", "absTol", "relTol"]);
    const { modelID = "unassigned", absTol = 1e-10, relTol = 1e-10, metadata } = options;
    if (typeof modelID !== "string" || modelID === "" || HALF_PAIR.test(modelID)) {
      throw new PatworksError("INVALID_OPTION", `modelID must be nonempty text; got ${shown(modelID)}.`);
    }
    for (const [name, value] of Object.entries({ absTol, relTol })) {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new PatworksError("INVALID_OPTION", `${name} must be a finite number of at least 0; got ${shown(value)}.`);
    }
    fitted = asPipeline(fitted);
    const stages = exportStages(fitted, what, allowed);
    if (metadata !== undefined && (metadata === null || typeof metadata !== "object" || Object.keys(metadata).length)) {
      throw exportFail("NoExportSchema", allowed.alignment === "positional" ? 'This model uses positional inputs, so an export cannot check metadata. alignment: "strict" makes the program check the axis of each row.' : "The header of the probes is the axis of the model: leave metadata out.");
    }
    const schema = exportSchema(fitted, allowed);
    const gaps = startsWithImputer(fitted);
    const p = fitted.axis.length;
    if (probes instanceof Dataset && !sameAxis(probes.axis, fitted.axis)) throw new PatworksError("AXIS_MISMATCH", "The probes are not on the model's axis.");
    const input = probes instanceof Dataset ? { X: Float64Array.from(probes.X), rows: probes.rows, cols: probes.cols } : matrixInput(probes, "probes");
    if (input.rows < 1 || input.cols !== p) throw new PatworksError("SHAPE_MISMATCH", `probes must be at least one row of ${p} values; got ${input.rows} x ${input.cols}.`);
    if (input.X.some((v) => typeof v !== "number" || v === Infinity || v === -Infinity || (!gaps && Number.isNaN(v)))) {
      throw exportFail("ExportProbes", "Probes must be finite. NaN marks a missing channel only after a leading fittedImputerStep().");
    }
    const asDataset = (X, rows) =>
      new Dataset({
        name: "probes",
        axis: fitted.axis.slice(),
        axisUnit: fitted.axisUnit,
        X,
        y: new Float64Array(rows),
        ids: Array.from({ length: rows }, (_, i) => `probe ${i + 1}`),
        // GroupCenter of mode "centroid" uses no group of a new row.
        groups: null,
      });
    // The calibration rows and the probes as the model sees them, before the first wait.
    const rows = calibration ? exportCalibration(fitted, calibration) : null;
    const own = rows ?? exportFitRows(fitted);
    const refit = refitRows(fitted, calibration, own);
    const probeSet = asDataset(input.X, input.rows);
    const probeInput = rows ? { X: modelInput(fitted, probeSet, what, { missing: true }), rows: input.rows } : null;
    const steps = exportStepNames(fitted.steps);
    const axis = Array.from(fitted.axis);
    const axisUnit = fitted.axisUnit ?? null;
    const row = (X, i) => X.subarray(i * p, (i + 1) * p);
    const first = row(input.X, 0);
    let infinite = null;
    if (gaps) {
      // NaN marks a missing channel, Inf never does: the engine has to refuse
      // such a row first, then every generated operation must.
      infinite = [Float64Array.from(first), Float64Array.from(first), new Float64Array(p).fill(NaN)];
      infinite[0][0] = Infinity;
      infinite[1][p - 1] = -Infinity;
      infinite[2][0] = Infinity;
      for (const bad of infinite) {
        const accepted = await fitted.predict(asDataset(bad, 1)).then(() => true, () => false);
        if (accepted) throw exportFail("ExportProbes", "The fitted model accepted an infinite input value.");
      }
    }
    const { values } = await fitted.predict(probeSet);
    if (values.some((v) => !Number.isFinite(v))) throw exportFail("ExportProbes", "Verification requires one finite result per row and output.");
    const q = outputsOf(fitted);
    return withExportProgram(fitted, stages, refit, schema, rows, own, limits, probeInput, (program) => {
      // What verify.py will do, run here with the exported arithmetic before anything is returned.
      const refuse = (i, what, got, expected) => {
        throw exportFail("ExportProbes", `The exported arithmetic gives ${got} for ${what} probe row ${i} (0-based) and the engine ${expected}: not within absTol and relTol. Nothing was exported.`);
      };
      const near = (got, expected) => Math.abs(got - expected) <= absTol + relTol * Math.abs(expected);
      const assessed = rows ? program.assess(input.X) : null;
      const own = assessed ? values.map((_, k) => assessed[(q + 3) * Math.floor(k / q) + (k % q)]) : program.run(input.X);
      for (let i = 0; i < input.rows; i++) {
        for (let k = i * q; k < (i + 1) * q; k++) if (!near(own[k], values[k])) refuse(i, outputName(fitted, k % q), own[k], values[k]);
        if (!assessed) continue;
        const wanted = program.reference.subarray(10 * i, 10 * i + 10);
        for (let k = 0; k < 3; k++) {
          const got = assessed[(q + 3) * i + q + k];
          if (!near(got, wanted[k])) refuse(i, `the ${EXPORT_DOMAIN_COLUMNS[k]} of`, got, wanted[k]);
          if (Number(got > wanted[3 + k]) !== wanted[6 + k]) refuse(i, `the ${EXPORT_DOMAIN_COLUMNS[k]} flag of`, Number(got > wanted[3 + k]), wanted[6 + k]);
        }
      }
      const report = exportReport(program, fitted, "Calibration.py", schema);
      const domain = JSON.parse(program.domain);
      const reference = program.reference;
      const expected = Array.from({ length: input.rows }, (_, i) => [...values.subarray(i * q, (i + 1) * q), ...(domain ? reference.subarray(i * 10, (i + 1) * 10) : [])]);
      const files = {
        "Calibration.py": program.python(),
        "verify.py": program.verifier(input.rows, absTol, relTol),
        "reference.tsv": exportCase(expected.map((out, i) => [...row(input.X, i), ...out]), schema?.schema),
      };
      const checks = [{ File: "reference.tsv", Rows: input.rows, Rejection: "" }];
      for (const { file, rejection, text } of schema ? headerChecks(schema, first, expected[0]) : []) {
        files[file] = text;
        checks.push({ File: file, Rows: 1, Rejection: rejection });
      }
      if (gaps) {
        files["nonfinite.tsv"] = exportCase(infinite, schema?.schema);
        checks.push({ File: "nonfinite.tsv", Rows: 3, Rejection: "Nonfinite input or intermediate result" });
      }
      const manifest = {
        Operation: report.operation,
        NumFeaturesIn: p,
        NumOutputs: q,
        SourceVersion: engine.version(),
        SVM: upperNames(report.svm),
        Domain: domain,
        RequiredMetadata: report.requiredMetadata,
        Alignment: report.alignment,
        ...(schema ? { AxisTolerance: schema.axisTolerance, FittedSchema: { XAxis: axis, ...(schema.schema.xAxisUnits === undefined ? {} : { XAxisUnits: schema.schema.xAxisUnits }) } } : {}),
        FormatVersion: domain ? 2 : 1,
        MissingInputs: gaps,
        EM: report.em.map(upperNames),
        ...(domain ? { VerificationColumns: EXPORT_DOMAIN_COLUMNS.slice() } : {}),
        ModelID: modelID,
        Engine: { Name: "PATworks Online", Version: engine.version(), SourceId: engine.sourceId() },
        AbsTol: absTol,
        RelTol: relTol,
        Steps: steps,
        Axis: axis,
        AxisUnit: axisUnit,
        ...(report.outputAxis ? { OutputAxis: report.outputAxis } : {}),
        Checks: checks,
      };
      files["manifest.json"] = `${JSON.stringify(manifest, null, 2)}\n`;
      files["README.md"] = exportReadme(manifest);
      return { files, manifest, report };
    });
  }

  return { exportModel, exportBundle };
}

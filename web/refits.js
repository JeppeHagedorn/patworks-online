// What fits a model many times over to choose or to judge it, and only scripts
// run: which preprocessing and how many components (pw.plsPathSearch,
// pw.plsdaPathSearch), and bootstrap intervals (pw.bootstrapPLS,
// pw.bootstrapPCA). patworks.js loads this file with the first call of one of
// them. No DOM.

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ callScore, chainPayloadWithGroups, checkFlat, checkInput, checkSplitGroups, classMetric, ClassPredictions, classScoring, core, crossValidate, Dataset, emLog, emWarnings, engineSteps, FittedPipeline, flag, foldSplits, frozenCopy, isAnyModel, isClassifier, isModel, isPipelineTemplate, isPlainObject, isRefitFitted, labelsOf, leakWarnings, MAX_BOOTSTRAP_MEMORY_MB, metricDefinition, missingPredictors, oneOf, onlyOptions, PatworksError, pipeline, pls, plsda, positive, predefinedSplit, probability, refitFolds, requireClasses, requireFinite, resolvePlan, resolveSplit, rowsTogether, runClassSearch, sameAxis, searchGrid, searching, searchScoring, shown, sortedCodes, SPLIT_KEYS, splitDesign, splitError, splitFoldIds, splitOnly, uncertaintyError, uncertaintyFailure, unpackResult, viaCopies, viaExtras, wholeNumber, workflowError, workflowFolds, workflowOptions, xengine }) {
  // plsdaPathSearch: scoring callbacks, any makeSplits design, Groups, smoother candidates.
  const PLSDA_PATH_KEYS = ["foldIds", "splits", "groups"];

  /** The design of plsdaPathSearch: split options, foldIds, or `splits` (any makeSplits design). */
  function plsdaPathSplits(dataset, options, names) {
    if (options.splits === undefined) {
      const split = resolveSplit(dataset.rows, splitOnly(options), names.length);
      return { split, foldIds: splitFoldIds(dataset, split, names), design: null };
    }
    for (const key of ["method", "folds", "blockSize", "seed", "foldIds"]) {
      if (options[key] !== undefined) throw splitError("patworks:modelSelection:AmbiguousSplits", `Supply Splits or the split options (${key}), not both.`);
    }
    const design = splitDesign(options.splits, dataset.rows);
    if (design.foldIds) {
      const split = predefinedSplit(dataset.rows, { foldIds: design.foldIds });
      return { split, foldIds: Uint32Array.from(split.foldIds), design };
    }
    return { split: { method: "splits", numSplits: design.splits.length }, foldIds: null, design };
  }

  /**
   * plsdaPathSearch by refitting every candidate on each split's training
   * rows (componentPathTask without the batched route): the candidate's
   * steps (smoothers included) and one PLS-DA model per component count, the
   * counts above min(training rows, variables) of a split failing on their
   * own (patworks:regression:TooManyComponents). Scores by a metric name or
   * a callback, per split and pooled over all held-out appearances in split
   * order; ranked as the engine's path search ranks (the first best on ties;
   * with a tolerance the fewest components within it).
   */
  async function plsdaPathByRefit(dataset, candidates, plans, components, splits, model, settings) {
    const truthAll = requireClasses(dataset, "PLS-DA cross-validation");
    const classes = classMetric(truthAll, truthAll, "accuracy").classOrder;
    // Gaps are for a candidate that starts with an imputer; another fails alone.
    const gapped = dataset.X.some(Number.isNaN);
    requireFinite(dataset, { missing: gapped });
    for (const steps of candidates) checkFlat(steps, dataset);
    if (new Set(components).size !== components.length) throw workflowError("patworks:modelSelection:DuplicateComponents", "Component counts must be distinct.");
    const n = dataset.rows;
    const pooled = settings.aggregation === "pooled";
    const w = settings.weights ?? null;
    const fn = typeof settings.scoring === "function" ? settings.scoring : null;
    const scoreOf = async (rows, labels, allowNaN) => {
      const truth = rows.map((i) => truthAll[i]);
      const wr = w && Float64Array.from(rows, (i) => w[i]);
      if (fn) return callScore(fn, truth, labels, wr, allowNaN);
      return classMetric(truth, labels, settings.scoring, wr).value ?? NaN;
    };
    const record = settings.errorAction !== "error";
    // As the engine's search records it: a flat spectrum by its PATworks id, which preprocessError leaves out.
    const failure = (error) => ({
      errorId: error?.details?.id ?? (error?.code === "FLAT_SPECTRUM" ? "patworks:preprocessing:FlatSpectrum" : /\((patworks:[\w:]+)\)$/.exec(error?.message ?? "")?.[1] ?? error?.code ?? "patworks:modelSelection:CandidateFailed"),
      errorMessage: error?.message ?? String(error),
    });
    const rows = [];
    const labelsOf = [];
    const warnings = new Set(); // (a candidate that failed on the way is fitted twice, see refitFolds)
    for (let g = 0; g < candidates.length; g++) {
      const steps = candidates[g];
      // Per count: the labels of each split, or its first failure.
      const perCount = new Map(components.map((a) => [a, { labels: [], failed: null }]));
      const onError = (error, _stage, _k, count) => {
        if (!record) throw error;
        for (const p of count === undefined ? perCount.values() : [perCount.get(count)]) p.failed ??= failure(error);
      };
      if (gapped && !plans[g].missing) onError(missingPredictors(dataset, plans[g]));
      const em = emLog(splits.length);
      await refitFolds({ steps: [...steps, model] }, dataset, splits, (labels, _, k, count) => (perCount.get(count).labels[k] = labels), onError, {
        plan: plans[g],
        counts: () => components.filter((a) => !perCount.get(a).failed),
        tooMany({ rows, cols }, k, count) {
          const limit = Math.min(rows, cols);
          if (count > limit) throw workflowError("patworks:regression:TooManyComponents", `NumComponents (${count}) exceeds the ${limit} supported by split ${k + 1} (min(training rows, variables)).`);
        },
      }, em);
      for (const text of em.warnings) warnings.add(`Candidate ${g}: ${text}`);
      try {
        em.requireConvergence("Fewer components of the imputer may settle, or another way to fill the gaps.");
      } catch (error) {
        onError(error);
      }
      for (let c = 0; c < components.length; c++) {
        const row = { candidate: g, numComponents: components[c], passed: false, meanScore: NaN, pooledScore: NaN, selectionScore: NaN, rank: null, errorId: "", errorMessage: "", foldScores: [] };
        const p = perCount.get(components[c]);
        if (p.failed) {
          Object.assign(row, p.failed);
        } else {
          try {
            for (let k = 0; k < splits.length; k++) row.foldScores.push(await scoreOf(splits[k].testIndices, p.labels[k], pooled));
            row.meanScore = row.foldScores.reduce((t, v) => t + v, 0) / splits.length;
            if (!fn || pooled) row.pooledScore = await scoreOf(splits.flatMap((s) => s.testIndices), p.labels.flat(), false);
            row.selectionScore = pooled ? row.pooledScore : row.meanScore;
            if (!Number.isFinite(row.selectionScore)) {
              throw workflowError("patworks:modelSelection:InvalidScore", pooled ? "The pooled scoring rule must produce one finite real scalar." : "Candidate selection score is nonfinite and cannot be ranked.");
            }
            row.passed = true;
          } catch (error) {
            if (!record) throw error;
            Object.assign(row, failure(error), { selectionScore: NaN });
          }
        }
        rows.push(row);
        labelsOf.push(row.passed ? p.labels : null);
      }
    }
    const maximize = settings.direction === "maximize";
    const better = (a, b) => (maximize ? a > b : a < b);
    let optimal = null;
    const bestAt = components.map(() => null);
    rows.forEach((row, r) => {
      if (!row.passed) return;
      if (optimal === null || better(row.selectionScore, rows[optimal].selectionScore)) optimal = r;
      const c = r % components.length;
      if (bestAt[c] === null || better(row.selectionScore, rows[bestAt[c]].selectionScore)) bestAt[c] = r;
    });
    if (optimal === null) {
      throw workflowError("patworks:modelSelection:NoSuccessfulCandidates", `All ${rows.length} path candidates failed. First failure [${rows[0].errorId}]: ${rows[0].errorMessage}`);
    }
    const signed = (r) => (maximize ? -rows[r].selectionScore : rows[r].selectionScore);
    const ranked = rows.map((_, r) => r).filter((r) => rows[r].passed).sort((p, q) => signed(p) - signed(q) || p - q);
    ranked.forEach((r, k) => (rows[r].rank = k + 1));
    let bestIndex = optimal;
    if (settings.scoreTolerance !== undefined) {
      const fewest = core.least(ranked.filter((r) => Math.abs(rows[r].selectionScore - rows[optimal].selectionScore) <= settings.scoreTolerance).map((r) => rows[r].numComponents));
      bestIndex = bestAt[components.indexOf(fewest)];
    }
    const max = Math.max(...components);
    const bestSplitLabels = labelsOf[bestIndex];
    const testCounts = new Array(n).fill(0);
    splits.forEach((s) => s.testIndices.forEach((i) => testCounts[i]++));
    let bestLabels = null;
    if (testCounts.every((c) => c === 1)) {
      bestLabels = new Array(n);
      splits.forEach((s, k) => s.testIndices.forEach((i, j) => (bestLabels[i] = bestSplitLabels[k][j])));
    }
    return {
      warnings: [...warnings],
      summary: {
        rows,
        classes,
        scoring: fn ? "custom" : settings.scoring,
        direction: settings.direction,
        aggregation: settings.aggregation,
        scoreTolerance: settings.scoreTolerance ?? null,
        numFolds: splits.length,
        bestIndex,
        bestNumComponents: rows[bestIndex].numComponents,
        bestScore: rows[bestIndex].selectionScore,
        optimalIndex: optimal,
        optimalNumComponents: rows[optimal].numComponents,
        optimalScore: rows[optimal].selectionScore,
        atUpperComponentLimit: rows[bestIndex].numComponents === max,
      },
      bestLabels,
      splitPredictions: splits.map((s, k) => ({ ids: s.testIndices.map((i) => dataset.ids[i]), labels: bestSplitLabels[k] })),
    };
  }

  const PLS_PATH_OPTIONS = [...SPLIT_KEYS, "scoring", "scoreTolerance", "direction", "aggregation", "modelOptions", "refit", "errorAction", "groups", "weights", "onProgress"];

  /**
   * Port of patworks.modelSelection.plsPathSearch: cross-validate every
   * preprocessing recipe of `candidates` (lists of steps; [] for none) with
   * each PLS component count of `components` on the same folds, and choose
   * the best (gridSearch shares one PLS fit per fold and recipe for all
   * counts, as plsPathSearch's path does). options: the split options or
   * foldIds, scoring ("auto" = RMSE, a regression metric or a function),
   * direction (required for a function), aggregation ("pooled" or
   * "mean-fold"), scoreTolerance (the fewest components whose score is within
   * this ABSOLUTE difference of the best; default none), modelOptions
   * ({ scale }; PLS centres but does not scale by default), refit (true),
   * errorAction ("record"), groups (labels or true: an error if a fold splits
   * a group), weights, onProgress. Returns results (one row per recipe and
   * count, recipe-major: candidate, components, score, meanScore, pooledScore,
   * foldScores, rank, status, error), candidates (the recipes), bestIndex, bestCandidate,
   * bestNumComponents, bestScore, bestCV, bestEstimator, optimalIndex,
   * optimalNumComponents, optimalScore, atUpperComponentLimit, and the split.
   * Several responses are predicted and scored together.
   */
  function plsPathSearch(...args) {
    const run = async (candidates, components, dataset, options = {}) => {
      const o = workflowOptions("plsPathSearch", options, PLS_PATH_OPTIONS);
      if (!Array.isArray(candidates) || !candidates.length || !candidates.every(Array.isArray)) {
        throw new PatworksError("INVALID_OPTION", "candidates must be a non-empty list of step lists ([] for no preprocessing).");
      }
      if (!Array.isArray(components) || !components.length || !components.every((c) => Number.isInteger(c) && c >= 1)) {
        throw new PatworksError("INVALID_OPTION", "components must be a non-empty list of whole numbers of at least 1.");
      }
      if (new Set(components).size !== components.length) throw workflowError("patworks:modelSelection:DuplicateComponents", "Component counts must be distinct.");
      const modelOptions = o.modelOptions ?? {};
      if (!isPlainObject(modelOptions)) throw new PatworksError("INVALID_OPTION", "modelOptions must be an object, e.g. { scale: true }.");
      if (Object.keys(modelOptions).some((k) => /^(numComponents|components)$/i.test(k))) {
        throw workflowError("patworks:modelSelection:PathModelOptions", "Set component counts through components, not modelOptions.");
      }
      onlyOptions("modelOptions of plsPathSearch", modelOptions, ["scale"], ["scale"]);
      const tolerance = o.scoreTolerance;
      if (tolerance !== undefined && !(typeof tolerance === "number" && Number.isFinite(tolerance) && tolerance >= 0)) {
        throw new PatworksError("INVALID_OPTION", `scoreTolerance must be a finite number of at least 0; got ${shown(tolerance)}.`);
      }
      const refit = o.refit ?? true;
      if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
      const scoring = searchScoring("plsPathSearch", o);
      if (scoring.metric && metricDefinition(scoring.metric).task !== "regression") {
        throw workflowError("patworks:modelSelection:PathScoring", "This path search requires a regression metric.");
      }
      const grid = candidates.flatMap((steps, c) => components.map((a) => ({ candidate: c, components: a })));
      const factory = (p) => pipeline(...candidates[p.candidate], pls({ components: p.components, scale: modelOptions.scale ?? false }));
      const splitOptions = splitOnly(o);
      // Gaps as gridSearch takes them, for recipes that start with an imputer (PATworks' plsPathSearch refuses them).
      if (o.groups !== undefined && o.groups !== null && o.groups !== false) {
        const plan = workflowFolds(dataset, splitOptions);
        checkSplitGroups(dataset, o.groups, foldSplits(plan.foldIds), "foldIds");
      }
      const searchOptions = {
        ...splitOptions,
        scoring: o.scoring,
        direction: o.direction,
        aggregation: o.aggregation,
        weights: o.weights,
        errorAction: o.errorAction,
        onProgress: o.onProgress,
        refit: false,
      };
      const search = await searchGrid("plsPathSearch", [factory, grid, dataset, searchOptions]);
      const rows = search.results.map((r, k) => ({ ...r, candidate: grid[k].candidate, components: grid[k].components, parameters: undefined }));
      const better = (a, b) => (scoring.maximize ? a > b : a < b);
      const optimal = search.bestIndex;
      let best = optimal;
      if (tolerance !== undefined) {
        const within = rows.filter((r) => r.status === "passed" && Math.abs(r.score - rows[optimal].score) <= tolerance);
        const fewest = core.least(within.map((r) => r.components));
        best = null;
        rows.forEach((r, k) => {
          if (r.status === "passed" && r.components === fewest && (best === null || better(r.score, rows[best].score))) best = k;
        });
      }
      const chosen = grid[best];
      const bestEstimator = refit ? await factory(chosen).fit(dataset) : null;
      if (bestEstimator) search.warnings.push(...emWarnings(bestEstimator, "the refit on all rows"));
      let bestCV = search.bestCV;
      if (best !== optimal) {
        const cv = await crossValidate(factory(chosen), dataset, splitOptions);
        bestCV = { predictions: cv.predictions, score: rows[best].score, pooledScore: rows[best].pooledScore, meanScore: rows[best].meanScore, foldScores: rows[best].foldScores, emConverged: cv.emConverged, emConvergence: cv.emConvergence };
      }
      const { results: _r, bestIndex: _b, bestParameters: _p, bestScore: _s, bestCV: _c, bestEstimator: _e, ...rest } = search;
      return {
        ...rest,
        results: rows.map(({ parameters, ...r }) => r),
        candidates: candidates.map((steps) => Object.freeze(steps.slice())),
        scoreTolerance: tolerance ?? null,
        bestIndex: best,
        bestCandidate: chosen.candidate,
        bestSteps: candidates[chosen.candidate],
        bestNumComponents: chosen.components,
        bestScore: rows[best].score,
        bestCV,
        bestEstimator,
        optimalIndex: optimal,
        optimalNumComponents: grid[optimal].components,
        optimalScore: rows[optimal].score,
        atUpperComponentLimit: chosen.components === Math.max(...components),
      };
    };
    return viaCopies((...given) => searching(given[2], () => run(...given)), this, args);
  }

  const BOOTSTRAP_OPTIONS = ["numBootstraps", "confidence", "method", "resample", "groups", "blockLength", "queryX", "quantities", "alignment", "procrustesMode", "allowReflection", "jackknife", "keepBootstraps", "seed", "maxMemoryMB"];

  /** maxMemoryMB, clamped to MAX_BOOTSTRAP_MEMORY_MB (PATworks has no upper bound): { value, warning }. */
  function bootstrapMemory(value) {
    positive(value, "maxMemoryMB");
    if (value <= MAX_BOOTSTRAP_MEMORY_MB) return { value, warning: null };
    return {
      value: MAX_BOOTSTRAP_MEMORY_MB,
      warning: `maxMemoryMB ${value} was lowered to ${MAX_BOOTSTRAP_MEMORY_MB} MB (pw.MAX_BOOTSTRAP_MEMORY_MB): the WebAssembly engine addresses 4 GiB in all, with room needed for the engine and the data.`,
    };
  }

  /** Options of bootstrapPLS / bootstrapPCA as the engine reads them. */
  function bootstrapSettings(kind, o, dataset) {
    const resamples = kind === "pls" ? ["samples", "groups", "moving-block", "wild-rademacher", "wild-mammen"] : ["samples", "groups", "moving-block"];
    const settings = {
      // PATworks has no upper bound; maxMemoryMB refuses runs too large, and
      // counts cross to the engine as 32-bit (wasm32) sizes.
      numBootstraps: wholeNumber(o.numBootstraps ?? 500, "numBootstraps", 50, 4294967295),
      confidence: probability(o.confidence ?? 0.95, "confidence"),
      method: oneOf(o.method ?? "bca", "method", ["bca", "bc", "percentile", "basic"]),
      resample: oneOf(o.resample ?? "samples", "resample", resamples),
      alignment: oneOf(o.alignment ?? "correlation", "alignment", ["correlation", "procrustes", "none"]),
      procrustesMode: oneOf(o.procrustesMode ?? "both", "procrustesMode", ["scores", "loadings", "both"]),
      allowReflection: flag(o.allowReflection ?? true, "allowReflection"),
      jackknife: oneOf(o.jackknife ?? "auto", "jackknife", ["on", "off", "auto"]),
      keepBootstraps: flag(o.keepBootstraps ?? false, "keepBootstraps"),
      seed: wholeNumber(o.seed ?? 0, "seed", 0, 4294967295),
      maxMemoryMB: 512,
    };
    if (o.blockLength !== undefined && o.blockLength !== null) settings.blockLength = wholeNumber(o.blockLength, "blockLength", 0, Number.MAX_SAFE_INTEGER);
    if (o.extraComponents !== undefined) settings.extraComponents = wholeNumber(o.extraComponents, "extraComponents", 0, Number.MAX_SAFE_INTEGER);
    if (o.quantities !== undefined) {
      const list = typeof o.quantities === "string" ? [o.quantities] : o.quantities;
      if (!Array.isArray(list) || !list.length || list.some((q) => typeof q !== "string")) throw uncertaintyError("patworks:modelSelection:Quantities", "Select at least one supported bootstrap quantity.");
      settings.quantities = list;
    }
    let labels = null;
    if (o.groups !== undefined && o.groups !== null && o.groups !== false) {
      const list = labelsOf(dataset, o.groups, "groups");
      const values = list && typeof list.length === "number" ? Array.from(list) : null;
      const kinds = new Set(values?.map((v) => typeof v));
      if (!values || values.length !== dataset.rows || kinds.size !== 1 || !["string", "number", "boolean"].includes([...kinds][0]) || values.some((v) => (typeof v === "number" && !Number.isFinite(v)) || v === "")) {
        throw uncertaintyError("patworks:modelSelection:Groups", "Group resampling needs one explicit finite, nonmissing group label per row.");
      }
      const coded = sortedCodes(values.map((v) => (typeof v === "boolean" ? Number(v) : v)));
      settings.groups = Array.from(coded.codes);
      labels = { rows: values.slice(), distinct: coded.labels };
    }
    const memory = bootstrapMemory(o.maxMemoryMB ?? 512);
    settings.maxMemoryMB = memory.value;
    return { settings, labels, notes: memory.warning ? [memory.warning] : [] };
  }

  /** The template of bootstrapPLS: a component count or a pipeline ending in pls() (null: neither). */
  function plsBootstrapTemplate(template) {
    if (typeof template === "number") {
      if (!Number.isInteger(template) || template < 1) throw uncertaintyError("patworks:modelSelection:Template", "A component-count template must be a positive integer.");
      return pipeline(pls({ components: template, scale: false }));
    }
    if (template instanceof FittedPipeline || isRefitFitted(template)) throw uncertaintyError("patworks:modelSelection:FittedTemplate", "Supply an unfitted template so every bootstrap and reference fit recalibrates.");
    return isPipelineTemplate(template) ? template : null;
  }

  /** Run the engine's latent bootstrap and add the axis, ids and timing. */
  function runLatentBootstrap(kind, loop, steps, components, scale, dataset, settings, labels, query, notes = []) {
    const started = performance.now();
    let result;
    try {
      result = unpackResult(
        loop === "engine-chain" ? bootstrapChainCall(kind, steps, components, scale, dataset, settings, query) :
        xengine().latentBootstrap(kind, engineSteps(steps), dataset.X, dataset.rows, dataset.cols, kind === "pls" ? dataset.y : new Float64Array(0), Float64Array.from(dataset.axis), components, scale, JSON.stringify(settings), query ? query.X : new Float64Array(0), query ? query.rows : 0),
      );
    } catch (error) {
      const failure = uncertaintyFailure(error, "BOOTSTRAP_FAILED", dataset, query);
      if (failure.details?.id === "patworks:modelSelection:MemoryLimit") {
        const id = ` (${failure.details.id})`;
        const text = failure.message.endsWith(id) ? failure.message.slice(0, -id.length) : failure.message;
        // The engine's address bound (not PATworks' MaxMemoryMB): maxMemoryMB cannot help.
        const address = /^The bootstrap needs about/.test(text);
        // The jackknife runs for BCa only when on, or "auto" with at most 2000 units (runLatentBootstrap.m).
        const units = (() => {
          if (settings.resample === "moving-block") {
            const n = dataset.rows;
            const length = settings.blockLength ?? Math.max(2, Math.min(n - 1, Math.floor(Math.cbrt(n) + 0.5)));
            return Math.max(2, Math.floor(n / length));
          }
          if (settings.groups && (settings.resample === "groups" || settings.resample.startsWith("wild"))) return new Set(settings.groups).size;
          return dataset.rows;
        })();
        const jackknife = settings.method === "bca" && (settings.jackknife === "on" || (settings.jackknife === "auto" && units <= 2000));
        const advice = address
          ? ` Reduce ${((items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}` : items[0]))(["numBootstraps", "quantities", ...(settings.keepBootstraps ? ["keepBootstraps"] : []), ...(query ? ["the queryX rows"] : [])])}${jackknife ? ', or use jackknife: "off" or method "percentile"' : ""} (raising maxMemoryMB does not raise this bound).`
          : ` Reduce numBootstraps or quantities (e.g. ["reg", "vip"]: loadings and weights hold variables x components values per draw)${jackknife ? ', use jackknife: "off" or method "percentile" (the BCa jackknife adds one set of arrays per row or group)' : ""}${settings.maxMemoryMB < MAX_BOOTSTRAP_MEMORY_MB ? `, or raise maxMemoryMB if the device has the memory (at most ${MAX_BOOTSTRAP_MEMORY_MB} MB in WebAssembly)` : ""}.`;
        throw new PatworksError(failure.code, `${text}${advice}${id}`, failure.details);
      }
      throw failure;
    }
    const index = (list) => list.map((v) => Array.from(v));
    // After band features or a composite the variables of the loadings are named, and stand at no wavelength.
    const { featureNames } = result;
    delete result.featureNames;
    if (featureNames) Object.assign(result, { keptColumns: null, featureAxis: null, featureNames });
    else {
      result.keptColumns = Array.from(result.keptColumns);
      result.featureAxis = Float64Array.from(result.keptColumns, (j) => dataset.axis[j]);
    }
    result.axisName = dataset.axisName;
    result.axisUnit = dataset.axisUnit;
    result.ids = dataset.ids.slice();
    // PATworks' Groups (one label per row) and the units in their code order.
    result.groups = labels?.rows ?? null;
    result.groupLabels = labels?.distinct ?? null;
    result.resampleIndices = index(result.resampleIndices);
    result.jackknife.indices = index(result.jackknife.indices);
    if (result.oobPrediction) result.outOfBagPredictions = result.oobPrediction;
    if (notes.length) result.warnings = [...notes, ...result.warnings];
    // PATworks resamples rows unless told the unit (Resample="groups", or
    // Groups with a wild bootstrap); replicates of one group drawn row by row
    // make the intervals too narrow for new groups: say so.
    const told = dataset.groups ? { name: dataset.groupName ?? "group", labels: dataset.groups, ask: "true" } : rowsTogether(dataset, steps).map((column) => ({ ...column, ask: `"${column.name}"` }))[0];
    if (told && settings.groups === undefined) {
      const sizes = new Map();
      for (const g of told.labels) sizes.set(g, (sizes.get(g) ?? 0) + 1);
      const largest = core.greatest(sizes.values());
      if (largest > 1) {
        result.warnings = [
          ...result.warnings,
          `The dataset has ${sizes.size} groups (${told.name}) of up to ${largest} rows, but resample "${settings.resample}" ${settings.resample.startsWith("wild") ? "draws one multiplier per row" : "draws rows, not groups"}: rows of one group stay correlated, so these intervals are too narrow for new groups. Use { ${settings.resample.startsWith("wild") ? "" : 'resample: "groups", '}groups: ${told.ask} } to resample whole groups.`,
        ];
      }
    }
    if (result.queryPrediction) result.queryPrediction.ids = query.ids.slice();
    result.seconds = (performance.now() - started) / 1000;
    return result;
  }

  /**
   * Port of patworks.modelSelection.bootstrapPLS: refit a PLS pipeline on
   * numBootstraps resampled calibration sets and return confidence intervals
   * for its regression coefficients, VIP, X loadings and X weights (pointwise
   * and simultaneous bands over the variables), plus out-of-bag predictions
   * and, for options.queryX, jackknife+-after-bootstrap prediction intervals.
   * `template` is a pipeline ending with pls() (its preprocessing is refitted
   * in every replicate) or a number of components (pls({ components, scale:
   * false })). options (PATworks' defaults):
   *   numBootstraps   500 (at least 50)
   *   confidence      0.95
   *   method          "bca" (bias-corrected and accelerated: needs the
   *                   jackknife), "bc", "percentile" or "basic"
   *   resample        "samples", "groups" (whole groups), "moving-block"
   *                   (circular blocks of consecutive rows), "wild-rademacher"
   *                   or "wild-mammen" (responses yhat + v e)
   *   groups          one label per row, the name of a column, or true for the dataset's groups
   *   blockLength     rows per block (default round(n^(1/3)), 2..n-1)
   *   queryX          a dataset of new spectra on the same axis
   *   quantities      any of "loadings", "weights", "reg", "vip", "scores"
   *                   (default the first four)
   *   alignment       "correlation" (sign and order), "procrustes" or "none"
   *   procrustesMode  "both", "scores" or "loadings"; allowReflection (true)
   *   jackknife       "auto" (on up to 2000 units), "on" or "off"
   *   keepBootstraps  keep every replicate (false)
   *   seed            0; maxMemoryMB 512
   * Returns regressionCoefficients and vip (variables x 1), loadings and
   * weights (variables x components), each { original, lower, upper,
   * simultaneousLower, simultaneousUpper, mean, standardDeviation, bias, ... }
   * as matrices; oobPrediction (mean, median, lower, upper, residuals,
   * counts per calibration row, rmse); queryPrediction (nominal, lower,
   * upper); method (as used), methodFallback, numValid, numFailed,
   * jackknife, diagnostics, resampleIndices (0-based rows), featureAxis and
   * keptColumns (the variables the model saw; both null after band features or
   * a composite, where featureNames names them).
   *
   * The resamples are drawn from MATLAB's mt19937ar stream seeded with
   * `seed`, replicate after replicate; PATworks draws replicate b from
   * substream b of an mrg32k3a stream, so the same seed gives other
   * resamples (the intervals have the same definition).
   */
  function bootstrapPLS(...args) {
    const run = async (template, dataset, options = {}) => {
      const resolved = plsBootstrapTemplate(template);
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "bootstrapPLS needs a dataset.");
      const o = workflowOptions("bootstrapPLS", options, BOOTSTRAP_OPTIONS);
      const plan = resolvePlan(resolved, "bootstrapPLS");
      const steps = resolved.steps.slice(0, -1);
      checkInput(plan, dataset);
      checkFlat(steps, dataset);
      const { settings, labels, notes } = bootstrapSettings("pls", o, dataset);
      let query = null;
      if (o.queryX !== undefined) {
        if (!(o.queryX instanceof Dataset)) throw uncertaintyError("patworks:modelSelection:QueryX", "queryX must be a dataset of new spectra.");
        if (o.queryX.cols !== dataset.cols) throw uncertaintyError("patworks:modelSelection:QueryX", `QueryX width (${o.queryX.cols}) must match training X width (${dataset.cols}).`);
        if (!sameAxis(o.queryX.axis, dataset.axis)) {
          const j = o.queryX.axis.findIndex((v, k) => v !== dataset.axis[k]);
          throw uncertaintyError("patworks:modelSelection:QueryX", `QueryX has the training width (${dataset.cols}) but another axis: variable ${j + 1} is ${o.queryX.axis[j]} ${o.queryX.axisUnit ?? ""}, the training spectra's ${dataset.axis[j]} ${dataset.axisUnit ?? ""}.`.replace(/ +,/g, ","));
        }
        requireFinite(o.queryX);
        query = o.queryX;
      }
      const last = resolved.steps[resolved.steps.length - 1];
      return runLatentBootstrap("pls", plan.loop, steps, last.components, last.scale, dataset, settings, labels, query, notes);
    };
    return viaExtras(run, this, args);
  }

  /**
   * Port of patworks.modelSelection.bootstrapPCA: confidence intervals for
   * the loadings and scores of a PCA (mean-centred, exact SVD) refitted on
   * resampled rows. `template` is a number of components, or { components,
   * steps } with preprocessing steps (refitted in every replicate). Options
   * as bootstrapPLS (resample "samples", "groups" or "moving-block"; no
   * queryX), plus extraComponents (1: components fitted beyond `components`
   * in each replicate, so that components that swap order can be matched);
   * quantities "loadings" and "scores" (default both). Returns loadings and
   * scores blocks, scoreGlobalLimits and scoreAsymptoticLimits (descriptive
   * score ranges), varianceExplained and the rest as bootstrapPLS.
   */
  function bootstrapPCA(...args) {
    const run = async (template, dataset, options = {}) => {
      let components = template;
      let steps = [];
      if (isPlainObject(template)) {
        const t = workflowOptions("bootstrapPCA's template", template, ["components", "steps"]);
        components = t.components;
        steps = t.steps ?? [];
        if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || isModel(s) || isClassifier(s))) {
          throw uncertaintyError("patworks:modelSelection:Preprocessing", "steps must be a list of preprocessing steps (no model).");
        }
      }
      if (!Number.isInteger(components) || components < 1) throw uncertaintyError("patworks:modelSelection:Template", "bootstrapPCA needs a number of components (a positive integer), or { components, steps }.");
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "bootstrapPCA needs a dataset.");
      const o = workflowOptions("bootstrapPCA", options, [...BOOTSTRAP_OPTIONS.filter((k) => k !== "queryX"), "extraComponents"]);
      const plan = resolvePlan(steps, "bootstrapPCA");
      // A step that learns references is refused by the engine: a PCA has none.
      checkInput(plan, dataset, { response: false });
      checkFlat(steps, dataset);
      const { settings, labels, notes } = bootstrapSettings("pca", o, dataset);
      return runLatentBootstrap("pca", plan.loop, steps, components, false, dataset, settings, labels, null, notes);
    };
    return viaExtras(run, this, args);
  }

  /**
   * Port of patworks.modelSelection.plsdaPathSearch: cross-validate every
   * preprocessing candidate (a list of steps; [] for none) with each count of
   * `components` using PLS-DA, rank them by the score (balanced accuracy by
   * default) and refit the best on all rows of `dataset`.
   *
   * options: the split options of crossValidate (method, folds, blockSize,
   * seed), and
   *   scoring          "balancedAccuracy" (default; "auto" too), "accuracy", "mcc"
   *   scoreTolerance   choose the fewest components whose score is within this
   *                    absolute difference of the best (default none)
   *   direction        "auto" (maximize), "maximize" or "minimize"
   *   aggregation      "pooled" (default; "auto" too): one score over all
   *                    held-out rows, or "mean-fold": the mean of fold scores
   *   weights          one nonnegative weight per row, used in scoring
   *   modelOptions     { scale, algorithm } of plsda() (not components)
   *   errorAction      "record" (default: a failing combination is recorded)
   *                    or "error"
   *   refit            fit the best pipeline on all rows (default true)
   *
   * Returns results (one row per candidate and count: candidate, components,
   * status, selectionScore, pooledScore, meanScore, foldScores, rank,
   * errorId, errorMessage), best and optimal (tolerance aside) index,
   * components and score, atUpperComponentLimit, the best row's out-of-fold
   * predictions, and bestEstimator (the refitted pipeline).
   */
  function plsdaPathSearch(...args) {
    const run = async (candidates, components, dataset, options = {}) => {
      if (options === null || typeof options !== "object" || Array.isArray(options)) throw new PatworksError("INVALID_OPTION", "plsdaPathSearch options must be an object.");
      const known = ["method", "folds", "blockSize", "seed", "scoring", "scoreTolerance", "direction", "aggregation", "weights", "modelOptions", "errorAction", "refit", ...PLSDA_PATH_KEYS];
      for (const key of Object.keys(options)) {
        if (!known.includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of plsdaPathSearch (${known.join(", ")}).`);
      }
      if (!Array.isArray(candidates) || !candidates.length || !candidates.every(Array.isArray)) {
        throw new PatworksError("INVALID_OPTION", "candidates must be a non-empty list of step lists ([] for no preprocessing).");
      }
      const plans = candidates.map((steps) => {
        if (steps.some((s) => !s || typeof s.op !== "string" || isAnyModel(s))) {
          throw new PatworksError("INVALID_OPTION", "A candidate holds preprocessing steps only; the model is plsda() with modelOptions.");
        }
        return resolvePlan(steps, "plsdaPathSearch");
      });
      if (!Array.isArray(components) || !components.length || !components.every((c) => Number.isInteger(c) && c >= 1)) {
        throw new PatworksError("INVALID_OPTION", "components must be a non-empty list of whole numbers of at least 1.");
      }
      const { scoring = "balancedAccuracy", scoreTolerance, direction = "auto", aggregation = "auto", weights, modelOptions = {}, errorAction = "record", refit = true } = options;
      if (modelOptions && typeof modelOptions === "object" && Object.keys(modelOptions).some((k) => k.toLowerCase() === "components" || k.toLowerCase() === "numcomponents")) {
        throw new PatworksError("INVALID_OPTION", "Set component counts through components, not modelOptions. (patworks:modelSelection:PathModelOptions)");
      }
      const model = plsda({ components: 1, ...modelOptions });
      if (!["auto", "maximize", "minimize"].includes(direction)) throw new PatworksError("INVALID_OPTION", `direction must be "auto", "maximize" or "minimize"; got ${shown(direction)}.`);
      if (!["auto", "pooled", "mean-fold"].includes(aggregation)) throw new PatworksError("INVALID_OPTION", `aggregation must be "auto", "pooled" or "mean-fold"; got ${shown(aggregation)}.`);
      if (!["record", "error"].includes(errorAction)) throw new PatworksError("INVALID_OPTION", `errorAction must be "record" or "error"; got ${shown(errorAction)}.`);
      if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
      if (scoreTolerance !== undefined && !(typeof scoreTolerance === "number" && Number.isFinite(scoreTolerance) && scoreTolerance >= 0)) {
        throw new PatworksError("INVALID_OPTION", `scoreTolerance must be a finite number of at least 0; got ${shown(scoreTolerance)}.`);
      }
      let w;
      if (weights !== undefined) {
        if (!weights || weights.length !== dataset.rows || !Array.from(weights).every((v) => typeof v === "number")) {
          throw new PatworksError("INVALID_OPTION", `weights must hold one number per row (${dataset.rows}).`);
        }
        w = Float64Array.from(weights);
      }
      // Scoring callbacks, any makeSplits design, Groups and smoother candidates: model-selection completions section.
      if (typeof scoring === "function" && direction === "auto") {
        throw workflowError("patworks:modelSelection:MissingDirection", "Callback scoring requires an explicit optimization Direction.");
      }
      const resolved = typeof scoring === "function" ? null : classScoring(scoring);
      const names = dataset.groupNames();
      const { split, foldIds, design } = plsdaPathSplits(dataset, options, names);
      requireClasses(dataset, "plsdaPathSearch");
      checkSplitGroups(dataset, options.groups, design ? design.splits : foldSplits(foldIds));
      let summary;
      let bestLabels;
      let splitPredictions = null;
      let told = [];
      if (resolved && foldIds && plans.every((plan) => plan.loop === "engine-plain")) {
        const search = runClassSearch(dataset, candidates, components, foldIds, model, { scoring: resolved, direction, aggregation, scoreTolerance, weights: w, errorAction }, plans[0]);
        try {
          summary = JSON.parse(search.summary);
          bestLabels = Array.from(search.predictions(summary.bestIndex), (k) => summary.classes[k]);
        } finally {
          search.free();
        }
      } else {
        ({ summary, bestLabels, splitPredictions, warnings: told } = await plsdaPathByRefit(dataset, candidates, plans, components, design ? design.splits : foldSplits(foldIds), model, {
          scoring: resolved ?? scoring,
          direction: direction === "auto" ? "maximize" : direction,
          aggregation: aggregation === "auto" ? "pooled" : aggregation,
          scoreTolerance,
          weights: w,
          errorAction,
        }));
      }
      const results = summary.rows.map((r) => ({
        candidate: r.candidate,
        components: r.numComponents,
        status: r.passed ? "passed" : "failed",
        selectionScore: r.selectionScore ?? NaN,
        pooledScore: r.pooledScore ?? NaN,
        meanScore: r.meanScore ?? NaN,
        foldScores: Float64Array.from(r.foldScores, (v) => v ?? NaN),
        rank: r.rank,
        errorId: r.errorId,
        errorMessage: r.errorMessage,
      }));
      const best = results[summary.bestIndex];
      const bestSteps = candidates[best.candidate];
      const bestEstimator = refit ? await pipeline(...bestSteps, plsda({ ...modelOptions, components: best.components })).fit(dataset) : null;
      return {
        ...split,
        ...(split.method === "groups" ? { foldNames: names } : {}),
        warnings: [...(foldIds ? leakWarnings(dataset, { split, foldIds, names }, candidates) : []), ...told],
        numFolds: summary.numFolds,
        foldIds: foldIds ? Array.from(foldIds) : null,
        scoring: summary.scoring,
        direction: summary.direction,
        aggregation: summary.aggregation,
        scoreTolerance: summary.scoreTolerance,
        classes: summary.classes,
        results,
        candidates: candidates.map((steps) => Object.freeze(steps.slice())),
        bestIndex: summary.bestIndex,
        bestCandidate: best.candidate,
        bestSteps,
        bestComponents: summary.bestNumComponents,
        bestScore: summary.bestScore,
        optimalIndex: summary.optimalIndex,
        optimalComponents: summary.optimalNumComponents,
        optimalScore: summary.optimalScore,
        atUpperComponentLimit: summary.atUpperComponentLimit,
        optimalAtUpperComponentLimit: summary.optimalAtUpperComponentLimit,
        bestPredictions: bestLabels ? new ClassPredictions({ ids: dataset.ids.slice(), labels: bestLabels, classes: summary.classes, className: dataset.className, components: best.components }) : null,
        ...(design ? { testCounts: design.testCounts, isPartition: design.isPartition, splits: frozenCopy(design.splits), bestSplitPredictions: splitPredictions } : {}),
        bestEstimator,
      };
    };
    return viaCopies((...given) => searching(given[2], () => run(...given)), this, args);
  }

  /**
   * The engine's latent bootstrap with the steps as a chain: PATworks refits
   * the whole pipeline in every replicate (fitBootstrapModel), so each filter
   * and smoother is fitted on the replicate's rows, with its responses (PLS)
   * and the groups of its rows (GLSW mode "grouped" without xExternal), and
   * the external spectra of EPO and GLSW whole.
   */
  function bootstrapChainCall(kind, steps, components, scale, dataset, settings, query) {
    const { json, data, shapes, codes } = chainPayloadWithGroups(steps, dataset);
    return xengine().latentBootstrapChain(
      kind,
      json,
      dataset.X,
      dataset.rows,
      dataset.cols,
      kind === "pls" ? dataset.y : new Float64Array(0),
      Float64Array.from(dataset.axis),
      components,
      scale,
      JSON.stringify(settings),
      query ? query.X : new Float64Array(0),
      query ? query.rows : 0,
      codes,
      data,
      shapes,
    );
  }

  return { plsPathSearch, plsdaPathSearch, bootstrapPLS, bootstrapPCA };
}

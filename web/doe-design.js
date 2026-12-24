// design and designSpaceMC (pw.doe). patworks.js loads this file with the first
// call of one of them, and hands on copies of what it was given. No DOM.
//
// patworks.doe.design and designSpaceMC. The engine
// (crates/patworks-core/src/design.rs, d_optimal.rs, design_space.rs) codes
// the factors, makes the runs and draws; here are the options, the caller's
// constraint, labels and the shape of the results.
//
//   const plan = await pw.doe.design(factors, { family: "d-optimal", numRuns: 14, model: "quadratic", numStarts: 100 });
//   const model = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, y, { model: "quadratic" });
//   const ds = await pw.doe.designSpaceMC(model, [[95, null]]);
//
// Both work in portions of a fraction of a second. After each they call and
// await `onProgress` ({ stage, done, total }); one that throws ends the run.
// They compute on the calling thread: call them from a worker (the script
// cell is one).

/** The two functions, made with what they take from patworks.js, which is the caller. */
export function functions({ PatworksError, RANDOMIZATION_SCOPE, ResponseSurfaceModel, callback, checkSchema, doeTable, isConstraintMask, modelOptions, planDiagnostics, report, shown, surfaceFits, textVector, w7Error, w7Fail, w7Member, w7Number, w7Options, xengine }) {
  /** Multiply-adds of the D-optimal search, and numbers drawn for the design space, between two calls of onProgress. */
  const DESIGN_SEARCH_WORK = 1e8;
  const DESIGN_SPACE_WORK = 5e6;

  const DESIGN_FAMILIES = ["full-factorial", "fractional-factorial", "central-composite", "box-behnken", "latin-hypercube", "d-optimal", "mixture"];

  // Codes that differ from those of the other design-of-experiments functions.
  const DESIGN_CODES = {
    "patworks:doe:CandidateBudget": "TOO_LARGE",
    "patworks:doe:TooLarge": "TOO_LARGE",
    "patworks:doe:InfeasibleMixture": "EMPTY",
    "patworks:doe:SpecCountMismatch": "SHAPE_MISMATCH",
    "patworks:doe:SchemaMismatch": "SHAPE_MISMATCH",
    "patworks:doe:InsufficientDFE": "FIT_FAILED",
  };

  function designCall(run) {
    try {
      return run();
    } catch (cause) {
      const error = w7Error(cause, "DESIGN_FAILED");
      const code = DESIGN_CODES[error.details?.id];
      throw code ? new PatworksError(code, error.message, error.details) : error;
    }
  }

  /** Frees an engine object; after a failed call (a trap) that fails too, and the first error is the one to see. */
  function releaseRun(run) {
    try {
      run?.free();
    } catch {
      // Its memory goes with the engine, which has to be reloaded.
    }
  }

  const designSeed = (seed, what) => {
    w7Number(seed, `seed of ${what}`, { integer: true, nonnegative: true });
    if (seed > 4294967295) throw w7Fail("MATLAB:validators:mustBeLessThanOrEqual", `seed of ${what} must be at most 4294967295; got ${shown(seed)}.`);
  };

  /** `rows` x factors engine values (a category as its 1-based level) as row objects with labels. */
  const physicalRows = (schema, values, rows) => {
    const p = schema.names.length;
    return Array.from({ length: rows }, (_, i) => Object.fromEntries(schema.names.map((name, k) => [name, schema.types[k] === "categorical" ? schema.levels[k][values[i * p + k] - 1] : values[i * p + k]])));
  };

  /** A table of physical runs, checked, as the engine takes it; empty for none (null or no rows). */
  function physicalValues(schema, runs, what) {
    if (runs === null) return new Float64Array(0);
    const t = doeTable(runs, what);
    if (t.rows === 0) return new Float64Array(0);
    const { X } = schema.codedMatrix(runs); // checks names, labels, bounds and sums; a category is its level number
    const p = schema.names.length;
    schema.names.forEach((name, k) => {
      if (schema.types[k] !== "categorical") t.column(name).forEach((v, i) => (X[i * p + k] = v));
    });
    return X;
  }

  /** The caller's block labels: { labels, codes }, one whole number per distinct label; null for one block. */
  function designBlocks(blocks) {
    if (blocks === null) return null;
    const labels = Array.isArray(blocks) || ArrayBuffer.isView(blocks) ? Array.from(blocks) : [blocks];
    if (!labels.length) return null;
    const kind = typeof labels[0];
    if (!["number", "boolean", "string"].includes(kind) || labels.some((v) => typeof v !== kind || v === "" || (kind === "number" && !Number.isFinite(v)))) {
      throw w7Fail("patworks:doe:Blocks", "blocks needs one finite, nonmissing label per standard-order run, all numbers, all texts or all true/false.");
    }
    const seen = new Map();
    return { labels, codes: labels.map((v) => seen.get(v) ?? (seen.set(v, seen.size), seen.size - 1)) };
  }

  /**
   * design(schema, options): a planned experiment for the factors of `schema`.
   * Options (defaults as PATworks'):
   *   family            "full-factorial" (declared levels, else the two
   *                     bounds; every category), "fractional-factorial"
   *                     (needs generators), "central-composite" (faced, 2 or
   *                     more factors), "box-behnken" (3 or more; give it a
   *                     centre run: without one no Box-Behnken plan can fit
   *                     the full quadratic model), "latin-hypercube" and
   *                     "d-optimal" (both need numRuns), "mixture" (a simplex
   *                     lattice per mixture group)
   *   numRuns           total runs, forced, replicated and centre runs
   *                     included; a family of fixed size must match it
   *   replicates        the generated runs this many times (1)
   *   centerPoints      centre runs added (0)
   *   forcedRuns        a table of runs that must be in the plan
   *   candidates        "d-optimal": a table of settings to choose from
   *                     (default: three levels per factor, every category,
   *                     mixture lattices)
   *   constraint        runs => one boolean per run: row objects in, true to
   *                     keep. Called at once with all runs, not one by one,
   *                     and not async. It can take corners out of a factorial:
   *                     see provenance.rejectedCandidateCount and diagnostics
   *   model, terms      the model to estimate ("linear", "interactions",
   *                     "quadratic", or exponent rows; see modelMatrix)
   *   generators        "fractional-factorial": one word per factor, "a b ab"
   *   mixtureDegree     simplex-lattice resolution (3)
   *   numStarts         "d-optimal": random starts (10, PATworks' default).
   *                     Use 100 for a plan you will run: 10 often miss the
   *                     best plan, by 1 or 2 % in D-efficiency
   *   avoidDuplicates   "d-optimal": every setting at most once, none that a
   *                     fixed run has (true)
   *   maxCandidates     refuse more generated or given settings (50000)
   *   randomize         a random execution order (true)
   *   blocks            one label per run in standard order; the order is
   *                     random inside each block
   *   hardToChange      names of factors kept together as whole plots
   *   seed              0 to 2^32 - 1 (2300); 0 and 5489 are one stream
   *   onProgress        ({ stage: "search", done, total }), starts finished
   *                     of numStarts, several times per start when it is long
   *
   * Returns { schema, physicalRuns, codedRuns (row objects in standard order),
   * runIds, runOrder (1-based standard-order row of each execution position),
   * blocks, runTypes ("forced", "design", "center"), replicateGroup,
   * replicateIndex, model, terms, modelInfo, diagnostics, provenance }, which
   * planRunSheet, exportPlan, joinSpectra and diagnostics take. A D-optimal
   * plan is the best of its starts, not a certified optimum:
   * provenance.startsAtBest counts the starts that reached it. A low count is
   * a reason for more starts; a high one proves nothing.
   */
  async function planDesign(schema, options = {}) {
    const what = "design()";
    checkSchema(schema, what);
    const o = modelOptions(what, options, {
      family: "full-factorial",
      numRuns: null,
      replicates: 1,
      centerPoints: 0,
      forcedRuns: null,
      candidates: null,
      constraint: null,
      generators: "",
      mixtureDegree: 3,
      numStarts: 10,
      avoidDuplicates: true,
      maxCandidates: 50000,
      randomize: true,
      blocks: null,
      hardToChange: [],
      seed: 2300,
      onProgress: undefined,
    });
    w7Member(o.family, `family of ${what}`, DESIGN_FAMILIES);
    for (const name of ["replicates", "mixtureDegree", "numStarts", "maxCandidates"]) w7Number(o[name], `${name} of ${what}`, { integer: true, min: 1 });
    w7Number(o.centerPoints, `centerPoints of ${what}`, { integer: true, nonnegative: true });
    for (const name of ["avoidDuplicates", "randomize"]) if (typeof o[name] !== "boolean") throw new PatworksError("INVALID_OPTION", `${name} of ${what} must be true or false.`);
    if (typeof o.generators !== "string") throw w7Fail("patworks:doe:Generators", "generators must be a text such as \"a b ab\".");
    designSeed(o.seed, what);
    const onProgress = callback(o.onProgress, "onProgress");
    if (o.numRuns !== null && !(Number.isInteger(o.numRuns) && o.numRuns >= 1)) throw w7Fail("patworks:doe:RunBudget", `numRuns must be a positive whole number, the total budget; got ${shown(o.numRuns)}.`);
    if (o.constraint !== null && typeof o.constraint !== "function") throw w7Fail("patworks:doe:Constraint", "constraint must be a function or null.");
    if (o.family !== "d-optimal" && o.candidates !== null && doeTable(o.candidates, "candidates").rows > 0) throw w7Fail("patworks:doe:Candidates", "candidates is supported only for d-optimal designs.");
    const hardToChange = textVector(o.hardToChange, "HardToChange", true);
    const blocks = designBlocks(o.blocks);
    const forced = physicalValues(schema, o.forcedRuns, "forcedRuns");
    const candidates = physicalValues(schema, o.family === "d-optimal" ? o.candidates : null, "candidates");

    // The engine calls this inside its constructor; an exception must not
    // cross it, so the first one waits here.
    let thrown = null;
    const constraint = (values, rows) => {
      try {
        const mask = o.constraint(physicalRows(schema, values, rows));
        if (!isConstraintMask(mask, rows)) {
          throw w7Fail("patworks:doe:Constraint", `constraint gets every run at once and must return an array of one boolean per run${typeof mask?.then === "function" ? "; an async function cannot be used" : ""}.`);
        }
        return Uint8Array.from(mask);
      } catch (error) {
        thrown = { error };
        return new Uint8Array(0);
      }
    };
    let planner = null;
    let out, values;
    try {
      try {
        const { family, numRuns, replicates, centerPoints, model, generators, mixtureDegree, numStarts, avoidDuplicates, maxCandidates, randomize, seed } = o;
        const engineOptions = { family, numRuns, replicates, centerPoints, model, terms: o.terms?.map((r) => Array.from(r)) ?? null, generators, mixtureDegree, numStarts, avoidDuplicates, maxCandidates, randomize, blocks: blocks?.codes ?? null, hardToChange, seed };
        planner = designCall(() => new (xengine().DesignPlanner)(schema.engineJSON(), JSON.stringify(engineOptions), forced, candidates, o.constraint === null ? undefined : constraint));
      } catch (error) {
        throw thrown ? thrown.error : error;
      }
      for (let done = false; !done; ) {
        done = designCall(() => planner.step(DESIGN_SEARCH_WORK));
        if (o.family === "d-optimal") await report(onProgress, { stage: "search", done: Math.round(planner.progress() * o.numStarts), total: o.numStarts });
      }
      out = JSON.parse(designCall(() => planner.finish()));
      values = planner.values();
    } finally {
      releaseRun(planner);
    }
    const n = out.rows;
    const half = values.length / 2;
    const coded = values.subarray(half);
    const p = schema.names.length;
    const oneBased = (list) => list.map((i) => i + 1);
    const modelInfo = { ...out.modelInfo, model: o.model };
    return {
      schema,
      physicalRuns: physicalRows(schema, values, n),
      codedRuns: Array.from({ length: n }, (_, i) => Object.fromEntries(schema.names.map((name, k) => [name, coded[i * p + k]]))),
      runIds: Array.from({ length: n }, (_, i) => `RUN-${String(i + 1).padStart(6, "0")}`),
      runOrder: oneBased(out.runOrder),
      blocks: blocks?.labels ?? Array(n).fill(1),
      runTypes: Array.from({ length: n }, (_, i) => (i < out.forcedRuns ? "forced" : i >= n - out.centerRuns ? "center" : "design")),
      replicateGroup: oneBased(out.replicateGroup),
      replicateIndex: out.replicateIndex,
      model: o.model,
      terms: modelInfo.terms,
      modelInfo,
      diagnostics: planDiagnostics(out.diagnostics, modelInfo, false),
      provenance: {
        family: o.family,
        engine: out.engine,
        seed: o.seed,
        randomized: o.randomize,
        hardToChange,
        replicates: o.replicates,
        centerPoints: o.centerPoints,
        forcedRunCount: out.forcedRuns,
        candidateCount: out.candidateCount,
        rejectedCandidateCount: out.rejectedCandidateCount,
        constraintApplied: o.constraint !== null,
        selectedCandidateIndices: oneBased(out.selectedCandidates),
        globalOptimumCertified: false,
        randomizationScope: RANDOMIZATION_SCOPE,
        algorithmSettings: { generators: o.generators, mixtureDegree: o.mixtureDegree, numTries: o.numStarts, numStarts: o.numStarts, avoidDuplicates: o.avoidDuplicates, maxCandidates: o.maxCandidates },
        constraintFunction: o.constraint === null ? "" : String(o.constraint),
        ...(out.confounding ? { confounding: out.confounding } : {}),
        ...(out.search ?? {}),
      },
    };
  }

  /**
   * designSpaceMC(models, specs, options): over a grid of one or two factors,
   * the Monte Carlo probability that every response of the fitted surface(s)
   * lies within its limits, limits included (ICH Q8 design space; Peterson
   * 2004). `models`: a response surface or a list of them over the same
   * factors, each with a residual degree of freedom. `specs`: [low, high] per
   * response, models one after the other; null or an infinity for no limit
   * (one response: [low, high] alone will do). Options (PATworks' defaults):
   *   plotFactors     one or two numeric factors, by name or 1-based index
   *                   (the first two that are not categories)
   *   fixedValues     { name: value } of the others (the middle of their
   *                   bounds, the first label); a name that is not a factor,
   *                   or is plotted, is refused, and so is a Map
   *   gridSize        points per factor, 5 to 251 (41)
   *   numSimulations  draws, 100 or more (5000)
   *   mode            "predictive" (one future run meets the limits) or
   *                   "mean" (the process mean does)
   *   minProbability  the limit of the design space (0.90)
   *   responseNames   one name per response ("CQA 1", ...)
   *   seed            0 to 2^32 - 1 (2300); 0 and 5489 give the same draws
   *   onProgress      ({ stage: "draws", done, total })
   *
   * Returns { jointProbability, marginalProbability (one grid per response),
   * inDesignSpace, feasible (1 or 0), grid1, grid2 (null with one factor):
   * grids { X, rows, cols }, rows the second factor (axis2), columns the first
   * (axis1), with one factor a single column; designSpaceFraction,
   * minProbability, mode, numSimulations, plotFactors, plotFactorUnits, axis1,
   * axis2, gridTable (row objects, second factor fastest), meanPredictions and
   * predictionSD (gridTable's rows x responses), bestOperatingPoint (settings
   * and jointProbability), responseNames, specs, summaryTable, seed, warnings }.
   *
   * With B draws a probability P has the standard error sqrt(P (1 - P) / B),
   * 0.004 at 0.9 and 5000 draws; two seeds differ by 1.4 times as much.
   * Responses of one model are drawn with their residual covariance, which
   * leaves DFE - q + 1 degrees of freedom for q of them; independently, with
   * a warning, where DFE < q or that covariance is singular; and those of
   * different models always independently, without one. Where a mixture cannot be closed within
   * its bounds the point is not feasible: probability 0, mean and SD NaN, its
   * gridTable row a copy of the first feasible one, and it counts in
   * designSpaceFraction. The grid covers the whole range of the plotted
   * factors: settings that a constraint of design() took out of the plan are
   * in it, and the model extrapolates there. Leave them out of the result
   * with the same function, constraint(ds.gridTable).
   */
  async function simulateDesignSpace(models, specs, options = {}) {
    const what = "designSpaceMC()";
    const o = w7Options(what, options, { plotFactors: null, fixedValues: null, gridSize: 41, numSimulations: 5000, mode: "predictive", minProbability: 0.9, responseNames: null, seed: 2300, onProgress: undefined });
    w7Number(o.gridSize, `gridSize of ${what}`, { integer: true, min: 5 });
    if (o.gridSize > 251) throw w7Fail("MATLAB:validators:mustBeLessThanOrEqual", `gridSize of ${what} must be at most 251; got ${o.gridSize}.`);
    w7Number(o.numSimulations, `numSimulations of ${what}`, { integer: true, min: 100 });
    w7Member(o.mode, `mode of ${what}`, ["predictive", "mean"]);
    w7Number(o.minProbability, `minProbability of ${what}`);
    if (!(o.minProbability > 0 && o.minProbability < 1)) throw w7Fail("MATLAB:validators:mustBeGreaterThan", `minProbability of ${what} must be between 0 and 1 (exclusive); got ${shown(o.minProbability)}.`);
    designSeed(o.seed, what);
    const onProgress = callback(o.onProgress, "onProgress");
    const list = Array.isArray(models) ? Array.from(models) : [models];
    if (!list.length || !list.every((m) => m instanceof ResponseSurfaceModel)) throw w7Fail("patworks:doe:InvalidModels", "Supply a response surface (await pw.doe.fitResponseSurface(...)) or a nonempty list of them.");
    const isRow = (v) => Array.isArray(v) || ArrayBuffer.isView(v);
    const rows = isRow(specs) && specs.length === 2 && !Array.from(specs).some(isRow) ? [specs] : specs;
    if (!Array.isArray(rows) || !Array.from(rows).every((r) => isRow(r) && r.length === 2 && Array.from(r).every((v) => v === null || typeof v === "number"))) {
      throw w7Fail("patworks:doe:InvalidSpecs", "specs must be a list of [low, high] per response, null for no limit.");
    }
    const limits = rows.map((r) => [r[0] ?? -Infinity, r[1] ?? Infinity]);
    const plotFactors = o.plotFactors === null ? [] : isRow(o.plotFactors) ? Array.from(o.plotFactors) : [o.plotFactors];
    if (!plotFactors.every((f) => typeof f === "string" || typeof f === "number")) throw w7Fail("patworks:doe:InvalidPlotFactors", "plotFactors must name distinct schema factors, by name or 1-based index.");
    const fixedValues = o.fixedValues ?? {};
    // The entries of a Map or a class instance would not be seen, and the factors would sit at their middle.
    if (![null, Object.prototype].includes(Object.getPrototypeOf(Object(fixedValues)))) throw w7Fail("patworks:doe:FixedValues", "fixedValues must be a plain object, one value per factor name: { Time: 30 }.");
    for (const [name, value] of Object.entries(fixedValues)) {
      if (typeof value !== "string" && !Number.isFinite(value)) throw w7Fail("patworks:doe:FixedValues", `fixedValues: "${name}" needs one finite number or one label; got ${shown(value)}.`);
    }
    const responseNames = o.responseNames === null ? [] : textVector(o.responseNames, "ResponseNames", true);
    const engineModels = list.map((m) => {
      const { coefficients, dfe, residualVariance, residuals, rFactor } = surfaceFits.get(m);
      return { factors: m.schema.engineJSON(), model: m.model, terms: m.terms, responses: m.coefficients.cols, coefficients, dfe, residualVariance, residuals, rFactor };
    });
    const { gridSize, numSimulations, mode, minProbability, seed } = o;
    let run = null;
    let out, values;
    try {
      run = designCall(() => new (xengine().DesignSpaceRun)(JSON.stringify(engineModels), Float64Array.from(limits.flat()), JSON.stringify({ plotFactors, fixedValues, gridSize, numSimulations, mode, minProbability, responseNames, seed })));
      // Work per draw, in random numbers: a response takes one per grid point,
      // residual degree of freedom and model term, and at each point a product
      // over the terms, 32 of which take about as long as one number.
      const points = gridSize ** (plotFactors.length || 2);
      const perDraw = list.reduce((sum, { coefficients: { rows: terms, cols }, dfe }) => sum + cols * (points * (1 + terms / 32) + dfe + terms), 0);
      const draws = Math.max(1, Math.floor(DESIGN_SPACE_WORK / perDraw));
      for (let done = false; !done; ) {
        done = designCall(() => run.step(draws));
        await report(onProgress, { stage: "draws", done: Math.round(run.progress() * numSimulations), total: numSimulations });
      }
      out = JSON.parse(designCall(() => run.finish()));
      values = run.values();
    } finally {
      releaseRun(run);
    }
    const { schema } = list[0];
    const q = limits.length;
    const height = out.axis2.length || gridSize;
    const width = out.axis2.length ? gridSize : 1;
    const n = height * width;
    // The engine lists the points with the second factor fastest: a grid is
    // the transpose, except with one factor.
    const grid = (at, step = 1, from = values, Type = Float64Array) => {
      const X = new Type(n);
      for (let i = 0; i < height; i++) for (let j = 0; j < width; j++) X[i * width + j] = from[at + (j * height + i) * step];
      return { X, rows: height, cols: width };
    };
    let at = 3 * n;
    const next = (cols) => values.slice(at, (at += n * cols));
    const marginal = next(q);
    const meanPredictions = { X: next(q), rows: n, cols: q };
    const predictionSD = { X: next(q), rows: n, cols: q };
    const settings = next(schema.names.length);
    const gridTable = physicalRows(schema, settings, n);
    const axis1 = Float64Array.from(out.axis1);
    const axis2 = Float64Array.from(out.axis2);
    const axisGrid = (of) => ({ X: Float64Array.from({ length: n }, (_, k) => of(Math.floor(k / width), k % width)), rows: height, cols: width });
    return {
      jointProbability: grid(0),
      marginalProbability: limits.map((_, r) => grid(r, q, marginal)),
      inDesignSpace: grid(n, 1, values, Uint8Array),
      designSpaceFraction: out.designSpaceFraction,
      minProbability,
      mode,
      numSimulations,
      plotFactors: out.plotFactors.map((k) => schema.names[k]),
      plotFactorUnits: out.plotFactors.map((k) => schema.units[k]),
      axis1,
      axis2,
      grid1: axisGrid((i, j) => axis1[axis2.length ? j : i]),
      grid2: axis2.length ? axisGrid((i) => axis2[i]) : null,
      gridTable,
      feasible: grid(2 * n, 1, values, Uint8Array),
      meanPredictions,
      predictionSD,
      bestOperatingPoint: { ...gridTable[out.best], jointProbability: values[out.best] },
      responseNames: out.responseNames,
      specs: limits,
      summaryTable: out.compliance.map(([meanGridCompliance, minGridCompliance, maxGridCompliance], r) => ({ cqa: out.responseNames[r], lsl: limits[r][0], usl: limits[r][1], meanGridCompliance, minGridCompliance, maxGridCompliance })),
      seed,
      warnings: out.warnings.map(([id, message]) => `${message} (${id})`),
    };
  }

  return { planDesign, simulateDesignSpace };
}

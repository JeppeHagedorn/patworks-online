// The functions of pw.doe: the plan of an experiment (design), what it can tell
// (modelMatrix, diagnostics), its results (fitResponseSurface, desirability,
// optimizeCandidates, asca, joinSpectra), the plan as text (exportPlan) and where
// every response meets its limits (designSpaceMC). patworks.js loads this file
// with the first call of one of them, and hands on copies of what it was given;
// doe.factorSchema() and doe.planRunSheet(), which answer at once, are there. No DOM.
//
// patworks.doe. The engine (crates/patworks-core/src/design.rs, d_optimal.rs,
// design_space.rs and the rest of the design of experiments) codes the factors,
// makes the runs, fits and draws; here are the options, the caller's
// constraint, labels and the shape of the results.
//
//   const plan = await pw.doe.design(factors, { family: "d-optimal", numRuns: 14, model: "quadratic", numStarts: 100 });
//   const model = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, y, { model: "quadratic" });
//   const ds = await pw.doe.designSpaceMC(model, [[95, null]]);
//
// design() and designSpaceMC() work in portions of a fraction of a second. After
// each they call and await `onProgress` ({ stage, done, total }); one that throws
// ends the run. They compute on the calling thread: call them from a worker (the
// script cell is one).

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ callback, checkSchema, doeTable, modelOptions, PatworksError, planRecord, report, rowsOfColumns, runSheetOf, shown, stable, textVector, viaCopies, viaExtras, w7Call, w7Error, w7Fail, w7Matrix, w7Member, w7Number, w7Options, xengine }) {
  function engineModelMatrix(schema, runs, model, terms) {
    const coded = schema.codedMatrix(runs);
    const json = JSON.parse(
      w7Call("MODEL_MATRIX_FAILED", () => xengine().doeModelMatrix(coded.X, coded.rows, coded.cols, schema.engineJSON(), model, terms ? JSON.stringify(terms.map((r) => Array.from(r))) : "")),
    );
    return {
      matrix: { X: Float64Array.from(json.matrix), rows: json.rows, cols: json.cols },
      info: { terms: json.terms, termNames: json.termNames, basisNames: json.basisNames, basisFactorIndices: json.basisFactorIndices, droppedMixtureFactors: json.droppedMixtureFactors, model },
    };
  }

  /** diagnostics() of the engine's numbers `d` for the model `info`. */
  function planDiagnostics(d, info, predicted) {
    const nan = (values) => Float64Array.from(values, (v) => (v === null ? NaN : v));
    return {
      rank: d.rank,
      numTerms: d.numTerms,
      numRuns: d.numRuns,
      residualDegreesOfFreedom: d.residualDegreesOfFreedom,
      isFullRank: d.isFullRank,
      conditionNumber: d.isFullRank ? d.conditionNumber : Infinity,
      singularValues: Float64Array.from(d.singularValues),
      aliasDirections: { X: Float64Array.from(d.aliasDirections), rows: d.numTerms, cols: d.aliasCount },
      normalizedTermGram: { X: Float64Array.from(d.normalizedTermGram), rows: d.numTerms, cols: d.numTerms },
      predictionVariance: predicted ? nan(d.predictionVariance) : new Float64Array(0),
      leverage: nan(d.leverage),
      logDetInformation: d.isFullRank ? d.logDetInformation : -Infinity,
      termNames: info.termNames,
      droppedMixtureFactors: info.droppedMixtureFactors,
      scope: "Conditional on the stated model; blocks and correlated errors are not fitted effects",
    };
  }

  /** A response matrix: numbers (one response) or rows / { X, rows, cols }. */
  function responseInput(y, rows) {
    if ((Array.isArray(y) || ArrayBuffer.isView(y)) && Array.from(y).every((v) => typeof v === "number") && y.length === rows) return { X: Float64Array.from(y), rows, cols: 1 };
    const m = w7Matrix(y, "responses");
    if (m.rows !== rows || m.cols === 0) throw w7Fail("patworks:doe:ResponseSize", "Supply one finite response row per design run.");
    return m;
  }

  /** The engine's fit of each response surface (its R factor is not public), for designSpaceMC. */
  const surfaceFits = new WeakMap();

  class ResponseSurfaceModel {
    #fit;

    constructor(schema, info, fit, ycols) {
      this.#fit = fit;
      surfaceFits.set(this, fit);
      this.schema = schema;
      this.model = info.model;
      this.terms = info.terms;
      this.termNames = info.termNames;
      this.modelInfo = info;
      const q = info.terms.length;
      this.coefficients = { X: Float64Array.from(fit.coefficients), rows: q, cols: ycols };
      this.dfe = fit.dfe;
      this.residualVariance = Float64Array.from(fit.residualVariance, (v) => (v === null ? NaN : v));
      const n = fit.residuals.length / ycols;
      this.residuals = { X: Float64Array.from(fit.residuals), rows: n, cols: ycols };
      this.fittedResponse = { X: Float64Array.from(fit.fitted), rows: n, cols: ycols };
      this.rank = fit.rank;
      this.conditionNumber = fit.conditionNumber;
      Object.freeze(this);
    }

    /**
     * predict(runs, { confidence: 0.95, interval: "mean" | "prediction" }):
     * { prediction, lower, upper, details } (matrices runs x responses;
     * NaN limits without residual degrees of freedom).
     */
    predict(...args) {
      const run = async (runs, options = {}) => {
        const o = w7Options("predict()", options, { confidence: 0.95, interval: "mean" });
        w7Number(o.confidence, "confidence of predict()");
        if (!(o.confidence > 0 && o.confidence < 1)) throw w7Fail("MATLAB:validators:mustBeGreaterThan", "confidence must be between 0 and 1 (exclusive).");
        w7Member(o.interval, "interval of predict()", ["mean", "prediction"]);
        const { matrix } = engineModelMatrix(this.schema, runs, this.model, this.terms);
        const r = this.coefficients.cols;
        const out = JSON.parse(
          w7Call("PREDICT_FAILED", () =>
            xengine().doePredictSurface(matrix.X, matrix.rows, matrix.cols, this.coefficients.X, r, Float64Array.from(this.#fit.rFactor), this.dfe, this.residualVariance, o.confidence, o.interval === "prediction"),
          ),
        );
        const m = (values) => ({ X: Float64Array.from(values, (v) => (v === null ? NaN : v)), rows: matrix.rows, cols: r });
        return {
          prediction: m(out.prediction),
          lower: m(out.lower),
          upper: m(out.upper),
          details: {
            leverage: Float64Array.from(out.leverage),
            dfe: this.dfe,
            uncertaintyDefined: out.uncertaintyDefined,
            alpha: out.alpha,
            confidence: 1 - out.alpha,
            interval: o.interval,
            criticalValue: out.criticalValue ?? NaN,
            assumptions: "Independent homoscedastic Gaussian errors; marginal intervals",
          },
        };
      };
      return viaExtras(run, this, args);
    }

    describe() {
      return { op: "ResponseSurfaceModel", version: 1, schema: this.schema.toStruct(), model: this.model, terms: this.terms, termNames: this.termNames, coefficients: Array.from(this.coefficients.X) };
    }

    dispose() {}
  }

  /**
   * patworks.doe.desirability: overall desirability (weighted geometric
   * mean) of predictions (runs x responses); { goals ("maximize" (default),
   * "minimize", "target"; one or one per response), bounds ([[low, high],
   * ...]), targets, weights, importance }.
   */
  function desirabilityOf(prediction, options) {
    const p = w7Matrix(prediction, "desirability()");
    const o = w7Options("desirability()", options, { goals: "maximize", bounds: null, targets: null, weights: null, importance: null });
    const q = p.cols;
    const fail = (message) => w7Fail("patworks:doe:DesirabilitySettings", message);
    if (!(typeof o.goals === "string" || (Array.isArray(o.goals) && o.goals.every((g) => typeof g === "string")))) throw fail("Goals must be text labels.");
    let goals = typeof o.goals === "string" ? [o.goals] : o.goals.slice();
    if (goals.length === 1) goals = Array(q).fill(goals[0]);
    const bounds = o.bounds === null ? null : Array.isArray(o.bounds) && o.bounds.length === 2 && o.bounds.every((v) => typeof v === "number") ? [o.bounds] : o.bounds;
    if (goals.length !== q || goals.some((g) => !["maximize", "minimize", "target"].includes(g)) || !Array.isArray(bounds) || bounds.length !== q || !bounds.every((b) => Array.isArray(b) && b.length === 2 && b.every((v) => typeof v === "number" && Number.isFinite(v)) && b[0] < b[1])) {
      throw fail("Declare supported goals and finite increasing bounds per response.");
    }
    const positive = (values) => {
      if (values === null) return Array(q).fill(1);
      const list = typeof values === "number" ? [values] : Array.from(values);
      if (!list.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0)) throw fail("Weights and importance must be finite positive numeric values.");
      const out = list.length === 1 ? Array(q).fill(list[0]) : list;
      if (out.length !== q) throw fail("Supply a scalar or one positive value per response.");
      return out;
    };
    const weights = positive(o.weights);
    const importance = positive(o.importance);
    const targets = o.targets === null ? Array(q).fill(NaN) : (typeof o.targets === "number" ? [o.targets] : Array.from(o.targets)).map((v) => (v === null ? NaN : v));
    if (targets.length !== q || !targets.every((v) => typeof v === "number")) throw fail("Targets require one numeric value per response.");
    goals.forEach((g, k) => {
      if (g === "target" && !(Number.isFinite(targets[k]) && targets[k] > bounds[k][0] && targets[k] < bounds[k][1])) throw fail("Every target must lie strictly inside its response bounds.");
    });
    const out = JSON.parse(w7Call("DESIRABILITY_FAILED", () => xengine().doeDesirability(p.X, p.rows, p.cols, JSON.stringify({ goals, bounds, targets: targets.map((t) => (Number.isFinite(t) ? t : null)), weights, importance }))));
    return {
      overall: Float64Array.from(out.overall),
      info: {
        individual: { X: Float64Array.from(out.individual), rows: p.rows, cols: q },
        goals,
        bounds: bounds.map((b) => b.slice()),
        targets: Float64Array.from(targets),
        weights,
        importance,
        meaning: "Declared bounded utility of predictions; not a probability or validation metric",
      },
    };
  }

  /** asca: the level codes of one design column (levels in order of first appearance). */
  function ascaLevels(values, name) {
    const valid = values.every((v) => (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean" || (typeof v === "string" && v !== ""));
    const types = new Set(values.map((v) => typeof v));
    if (!valid || types.size > 1) throw w7Fail("patworks:doe:ASCAFactor", "Each factor must contain one valid discrete level per row.");
    const levels = [];
    const index = new Map();
    const codes = values.map((v) => {
      if (!index.has(v)) {
        index.set(v, levels.length);
        levels.push(v);
      }
      return index.get(v);
    });
    if (levels.length < 2) throw w7Fail("patworks:doe:ASCAFactor", `Factor ${name} needs at least two levels.`);
    return { levels, codes };
  }

  /**
   * modelMatrix(schema, runs, { model: "linear" | "interactions" |
   * "quadratic", terms }): { matrix ({ X, rows, cols }, coded scale), info
   * ({ terms, termNames, basisNames, basisFactorIndices (1-based),
   * droppedMixtureFactors, model }) }.
   */
  function modelMatrix(...args) {
    const run = async (schema, runs, options = {}) => {
      checkSchema(schema, "modelMatrix()");
      const o = modelOptions("modelMatrix()", options);
      return engineModelMatrix(schema, runs, o.model, o.terms);
    };
    return viaExtras(run, null, args);
  }

  /**
   * diagnostics(plan, { predictionRuns }) of a plan { schema, physicalRuns,
   * model, terms }: rank, condition number, singular values, alias
   * directions (an orthonormal basis of the null space, terms x count),
   * normalized term Gram matrix, leverage, log det of the information and
   * the prediction variance (in units of the error variance) of
   * predictionRuns (none when null or a table without rows).
   */
  function diagnostics(...args) {
    const run = async (plan, options = {}) => {
      if (!plan || typeof plan !== "object") throw new PatworksError("INVALID_OPTION", "diagnostics() needs a plan { schema, physicalRuns, model, terms }.");
      checkSchema(plan.schema, "diagnostics()");
      const o = w7Options("diagnostics()", options, { predictionRuns: null });
      const { model, terms } = modelOptions("diagnostics()", { model: plan.model ?? "linear", terms: plan.terms ?? null });
      const { matrix, info } = engineModelMatrix(plan.schema, plan.physicalRuns, model, terms);
      // PATworks skips an empty PredictionRuns table (its default), whatever its columns.
      const none = o.predictionRuns === null || doeTable(o.predictionRuns, "predictionRuns").rows === 0;
      const prediction = none ? null : engineModelMatrix(plan.schema, o.predictionRuns, model, info.terms).matrix;
      const d = JSON.parse(
        w7Call("DIAGNOSTICS_FAILED", () => xengine().doeDiagnostics(matrix.X, matrix.rows, matrix.cols, prediction ? prediction.X : new Float64Array(0), prediction ? prediction.rows : -1)),
      );
      return planDiagnostics(d, info, prediction !== null);
    };
    return viaExtras(run, null, args);
  }

  /**
   * fitResponseSurface(schema, runs, y, { model, terms }): an ordinary
   * least-squares response surface (y: one number per run, or runs x
   * responses); aliased terms are refused (RANK_DEFICIENT).
   */
  function fitResponseSurface(...args) {
    const run = async (schema, runs, y, options = {}) => {
      checkSchema(schema, "fitResponseSurface()");
      const o = modelOptions("fitResponseSurface()", options);
      const { matrix, info } = engineModelMatrix(schema, runs, o.model, o.terms);
      const r = responseInput(y, matrix.rows);
      const fit = JSON.parse(w7Call("FIT_FAILED", () => xengine().doeFitSurface(matrix.X, matrix.rows, matrix.cols, r.X, r.cols)));
      return new ResponseSurfaceModel(schema, info, fit, r.cols);
    };
    return viaExtras(run, null, args);
  }

  function desirability(...args) {
    const run = async (prediction, options = {}) => desirabilityOf(prediction, options);
    return viaExtras(run, null, args);
  }

  /**
   * optimizeCandidates(model, candidates, { goals, bounds, targets,
   * weights, importance, constraint (runs => one boolean per run), topK: 1,
   * maxCandidates: 50000 }): the candidates ranked by desirability of the
   * model's predictions (ties by candidate order); indices are 1-based, as
   * PATworks'. Not a certified optimum: only the candidates are evaluated.
   */
  function optimizeCandidates(...args) {
    const run = async (model, candidates, options = {}) => {
      if (!(model instanceof ResponseSurfaceModel)) throw new PatworksError("INVALID_OPTION", "optimizeCandidates() needs a response surface (await pw.doe.fitResponseSurface(...)).");
      const o = w7Options("optimizeCandidates()", options, { goals: "maximize", bounds: null, targets: null, weights: null, importance: null, constraint: null, topK: 1, maxCandidates: 50000 });
      w7Number(o.topK, "topK of optimizeCandidates()", { integer: true, min: 1 });
      w7Number(o.maxCandidates, "maxCandidates of optimizeCandidates()", { integer: true, min: 1 });
      const t = doeTable(candidates, "candidates");
      if (t.rows > o.maxCandidates) throw w7Fail("patworks:doe:CandidateBudget", "Candidate optimization exceeds MaxCandidates before prediction.");
      model.schema.codedMatrix(candidates);
      const rows = rowsOfColumns(t.names, t.names.map((n) => t.column(n)), t.rows);
      let mask = rows.map(() => true);
      if (o.constraint !== null) {
        if (typeof o.constraint !== "function") throw w7Fail("patworks:doe:Constraint", "constraint must be a function.");
        mask = o.constraint(rows.map((r) => ({ ...r })));
        if (!isConstraintMask(mask, rows.length)) throw w7Fail("patworks:doe:Constraint", "constraint must return one boolean per candidate.");
      }
      const original = mask.flatMap((keep, i) => (keep ? [i + 1] : []));
      if (!original.length) throw w7Fail("patworks:doe:NoFeasibleRuns", "No feasible candidates remain for optimization.");
      if (o.topK > original.length) throw w7Fail("patworks:doe:CandidateCount", "TopK exceeds the number of feasible candidate settings.");
      const feasible = original.map((i) => rows[i - 1]);
      const { prediction } = await model.predict(feasible);
      const { overall, info } = desirabilityOf(prediction, { goals: o.goals, bounds: o.bounds, targets: o.targets, weights: o.weights, importance: o.importance });
      const ranking = original.map((_, k) => k).sort((a, b) => overall[b] - overall[a] || original[a] - original[b]);
      const chosen = ranking.slice(0, o.topK);
      const r = prediction.cols;
      const pick = (m, k) => Array.from(m.X.subarray(k * m.cols, (k + 1) * m.cols));
      return {
        selectedIndices: chosen.map((k) => original[k]),
        physicalRuns: chosen.map((k) => ({ ...feasible[k] })),
        prediction: { X: Float64Array.from(chosen.flatMap((k) => pick(prediction, k))), rows: chosen.length, cols: r },
        desirability: Float64Array.from(chosen, (k) => overall[k]),
        individualDesirability: { X: Float64Array.from(chosen.flatMap((k) => pick(info.individual, k))), rows: chosen.length, cols: r },
        rankedCandidateIndices: ranking.map((k) => original[k]),
        allScores: overall,
        feasibleCandidateIndices: original,
        objective: info,
        evaluatedCount: feasible.length,
        candidateCount: rows.length,
        globalOptimumCertified: false,
        scope: "Model predictions over the supplied feasible candidate set",
      };
    };
    return viaCopies(run, null, args);
  }

  /**
   * asca(X, design, { numComponents: 2, scale: false }): ANOVA-simultaneous
   * component analysis of spectra (a dataset, { X, rows, cols } or rows)
   * for one or two crossed factors (design: a table of one or two columns,
   * one row per spectrum), equal replication per cell. Returns { summary
   * (name, term, df, sumSquares, fractionOfTotal, numComponents per
   * effect), effects (with matrix, scores, loadings, singularValues),
   * grandMean, scale, factorNames, levels, cellIndex (1-based),
   * replicatesPerCell, totalSumSquares }.
   */
  function asca(...args) {
    const run = async (data, design, options = {}) => {
      const x = w7Matrix(data, "asca()");
      const o = w7Options("asca()", options, { numComponents: 2, scale: false });
      w7Number(o.numComponents, "numComponents of asca()", { integer: true, min: 1 });
      if (typeof o.scale !== "boolean") throw new PatworksError("INVALID_OPTION", "scale of asca() must be true or false.");
      const t = doeTable(design, "design");
      if (t.rows !== x.rows || ![1, 2].includes(t.names.length)) throw w7Fail("patworks:doe:ASCADesign", "Supply one or two factor columns and one design row per spectrum.");
      const factors = t.names.map((name) => ({ name, ...ascaLevels(t.column(name), name) }));
      const nf = factors.length;
      const codes = new Uint32Array(x.rows * nf);
      factors.forEach((f, k) => f.codes.forEach((c, i) => (codes[i * nf + k] = c)));
      const levels = Uint32Array.from(factors, (f) => f.levels.length);
      const out = JSON.parse(w7Call("ASCA_FAILED", () => xengine().doeAsca(x.X, x.rows, x.cols, codes, levels, o.numComponents, o.scale)));
      const nan = (v) => (v === null ? NaN : v);
      const effects = out.effects.map((e) => ({
        name: e.term === "main" ? factors[e.factor].name : e.term === "interaction" ? factors.map((f) => f.name).join(" × ") : "Residual",
        term: e.term,
        df: e.df,
        matrix: { X: Float64Array.from(e.matrix), rows: x.rows, cols: x.cols },
        sumSquares: e.sumSquares,
        fractionOfTotal: nan(e.fractionOfTotal),
        numComponents: e.numComponents,
        scores: { X: Float64Array.from(e.scores), rows: x.rows, cols: e.numComponents },
        loadings: { X: Float64Array.from(e.loadings), rows: x.cols, cols: e.numComponents },
        singularValues: Float64Array.from(e.singularValues),
      }));
      return {
        summary: effects.map(({ name, term, df, sumSquares, fractionOfTotal, numComponents }) => ({ name, term, df, sumSquares, fractionOfTotal, numComponents })),
        effects,
        grandMean: Float64Array.from(out.grandMean),
        scale: Float64Array.from(out.scale),
        factorNames: factors.map((f) => f.name),
        levels: factors.map((f) => f.levels),
        cellIndex: Uint32Array.from(out.cellIndex, (c) => c + 1),
        replicatesPerCell: out.replicatesPerCell,
        totalSumSquares: out.totalSumSquares,
      };
    };
    return viaExtras(run, null, args);
  }

  /**
   * joinSpectra(plan, runIds, X, { replicates: "error" | "mean" }): spectra
   * measured in any order put in the plan's order (plan.runIds), by run id,
   * never by position; duplicates are averaged only with replicates "mean".
   * X: a dataset, { X, rows, cols } or rows. Returns { X, rows, cols, info
   * ({ runIds, replicateCounts, observedRows (1-based rows of X, as
   * PATworks' find()), replicatePolicy }) }.
   */
  async function joinSpectra(plan, runIds, data, options = {}) {
    const o = w7Options("joinSpectra()", options, { replicates: "error" });
    w7Member(o.replicates, "replicates of joinSpectra()", ["error", "mean"]);
    const planned = plan?.runIds ?? plan?.RunIDs;
    if (!Array.isArray(planned) || !planned.every((id) => typeof id === "string")) throw new PatworksError("INVALID_OPTION", "joinSpectra() needs a plan with runIds (a list of text ids).");
    const ids = typeof runIds === "string" ? [runIds] : runIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw w7Fail("patworks:doe:RunIdentity", "Measured run IDs must be explicit text labels.");
    const x = w7Matrix(data, "joinSpectra()");
    if (x.rows === 0 || x.cols === 0) throw w7Fail("MATLAB:validators:mustBeNonempty", "Spectra must not be empty.");
    if (!x.X.every(Number.isFinite)) throw w7Fail("MATLAB:validators:mustBeFinite", "Spectra must be finite.");
    if (ids.length !== x.rows || ids.some((id) => id === "")) throw w7Fail("patworks:doe:RunIdentity", "Each spectrum needs one nonempty measured run ID.");
    if (new Set(planned).size !== planned.length) throw w7Fail("patworks:doe:RunIdentity", "Planned run IDs must be unique.");
    const position = new Map(planned.map((id, k) => [id, k]));
    if (ids.some((id) => !position.has(id))) throw w7Fail("patworks:doe:ExtraRunID", "Measured run IDs contain unplanned experiments.");
    const observed = planned.map(() => []);
    ids.forEach((id, i) => observed[position.get(id)].push(i));
    if (observed.some((rows) => rows.length === 0)) throw w7Fail("patworks:doe:MissingRunID", "Measured spectra are missing planned experiments.");
    if (observed.some((rows) => rows.length > 1) && o.replicates === "error") throw w7Fail("patworks:doe:DuplicateRunID", "Choose an explicit measurement replicate policy for duplicate IDs.");
    const X = new Float64Array(planned.length * x.cols);
    observed.forEach((rows, run) => {
      for (let j = 0; j < x.cols; j++) X[run * x.cols + j] = rows.reduce((s, i) => s + x.X[i * x.cols + j], 0) / rows.length;
    });
    return { X, rows: planned.length, cols: x.cols, info: { runIds: planned.slice(), replicateCounts: observed.map((r) => r.length), observedRows: observed.map((rows) => rows.map((i) => i + 1)), replicatePolicy: o.replicates, order: "StandardOrder" } };
  }

  /**
   * exportPlan(plan, format: "csv" | "json"): the text PATworks' exportPlan
   * writes to a .csv or .json file: the run sheet as CSV, or the plan record
   * (FormatVersion "1.0", Factors, Model, Terms, ModelInfo, Provenance,
   * Diagnostics, Runs, CodedRuns, CodedRunOrder) as pretty-printed JSON,
   * nonfinite numbers as null. Nothing is written: save the text yourself.
   */
  function exportPlan(...args) {
    const run = async (plan, format) => {
      if (typeof format !== "string") throw w7Fail("patworks:doe:ExportFormat", "Use a .csv or .json destination (format \"csv\" or \"json\").");
      const kind = format.toLowerCase().replace(/^.*\./, "");
      if (kind !== "csv" && kind !== "json") throw w7Fail("patworks:doe:ExportFormat", "Use a .csv or .json destination (format \"csv\" or \"json\").");
      const record = planRecord(plan, "exportPlan()");
      const sheet = runSheetOf(record);
      if (kind === "csv") return planCSV(sheet);
      return planJSON(record, sheet);
    };
    return viaCopies(run, null, args);
  }

  /** C's %.15g (writetable's numbers). */
  function formatG15(x) {
    if (!Number.isFinite(x)) return Number.isNaN(x) ? "NaN" : x > 0 ? "Inf" : "-Inf";
    if (x === 0) return Object.is(x, -0) ? "-0" : "0";
    const exponent = Math.floor(Math.log10(Math.abs(Number(x.toPrecision(15)))));
    if (exponent < -4 || exponent >= 15) {
      const [mantissa, e] = x.toExponential(14).split("e");
      const trimmed = mantissa.includes(".") ? mantissa.replace(/0+$/, "").replace(/\.$/, "") : mantissa;
      const power = Number(e);
      return `${trimmed}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
    }
    const fixed = x.toFixed(Math.max(0, 14 - exponent));
    return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
  }

  function planCSV(sheet) {
    const cell = (v) => {
      if (typeof v === "number") return formatG15(v);
      if (typeof v === "boolean") return v ? "1" : "0";
      const text = String(v);
      return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    const lines = [sheet.variableNames.join(","), ...sheet.runs.map((row) => sheet.variableNames.map((name) => cell(row[name])).join(","))];
    return lines.join("\n") + "\n";
  }

  /** A row-major { X, rows, cols } as nested rows (jsonencode of a matrix; an empty one is []). */
  const nestedRows = (m) => (m.rows === 0 || m.cols === 0 ? [] : Array.from({ length: m.rows }, (_, i) => Array.from(m.X.subarray(i * m.cols, (i + 1) * m.cols))));

  async function planJSON(record, sheet) {
    const { schema } = record;
    const plan = { schema, physicalRuns: record.physicalRuns, model: record.model, terms: record.terms };
    const [{ info }, d] = await Promise.all([modelMatrix(schema, record.physicalRuns, { model: record.model, terms: record.terms }), diagnostics(plan)]);
    const s = schema.toStruct();
    const value = {
      FormatVersion: "1.0",
      Factors: { Names: s.names, Types: s.types, Bounds: s.bounds, Levels: s.levels.map((l) => l ?? []), Units: s.units, MixtureGroups: s.mixtureGroups },
      Model: record.model,
      Terms: info.terms,
      ModelInfo: { Terms: info.terms, TermNames: info.termNames, BasisNames: info.basisNames, BasisFactorIndices: info.basisFactorIndices, DroppedMixtureFactors: info.droppedMixtureFactors, Model: record.model },
      Provenance: matlabProvenance(record.provenance),
      Diagnostics: {
        Rank: d.rank,
        NumTerms: d.numTerms,
        NumRuns: d.numRuns,
        ResidualDegreesOfFreedom: d.residualDegreesOfFreedom,
        IsFullRank: d.isFullRank,
        ConditionNumber: d.conditionNumber,
        SingularValues: Array.from(d.singularValues),
        AliasDirections: nestedRows(d.aliasDirections),
        NormalizedTermGram: nestedRows(d.normalizedTermGram),
        PredictionVariance: [],
        Leverage: Array.from(d.leverage),
        LogDetInformation: d.logDetInformation,
        TermNames: d.termNames,
        DroppedMixtureFactors: d.droppedMixtureFactors,
        Scope: d.scope,
      },
      Runs: sheet.runs,
      CodedRuns: schema.encode(record.physicalRuns),
      CodedRunOrder: "StandardOrder",
    };
    // JSON.stringify writes NaN and ±Infinity as null, as jsonencode does.
    return JSON.stringify(value, null, 2) + "\n";
  }

  /** A surface as it is now, for a call that waits before it reads it (stable() keeps it as it is). */
  function heldSurface(model) {
    if (!(model instanceof ResponseSurfaceModel)) return model;
    const copy = Object.assign(Object.create(ResponseSurfaceModel.prototype), stable({ ...model }));
    surfaceFits.set(copy, surfaceFits.get(model));
    return copy;
  }

  /**
   * Whether a constraint returned `rows` booleans; a hole in the array is not
   * one (`every` alone would skip it). A promise is no answer either: its own
   * rejection is handled here, so that only the refusal is seen.
   */
  function isConstraintMask(mask, rows) {
    if (typeof mask?.then === "function") mask.then(undefined, () => {});
    return Array.isArray(mask) && mask.length === rows && Array.from(mask).every((v) => typeof v === "boolean");
  }

  const RANDOMIZATION_SCOPE = "Within fixed blocks; whole-plot settings contiguous; block effects not automatically fitted";

  /** The provenance design() writes, with PATworks' field names; any other as the plan carries it. */
  function matlabProvenance(provenance) {
    if (provenance?.randomizationScope !== RANDOMIZATION_SCOPE) return provenance;
    const capital = (value) => {
      if (Array.isArray(value)) return value.map(capital);
      if (value === null || typeof value !== "object") return value;
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key[0].toUpperCase() + key.slice(1), capital(v)]));
    };
    return capital(provenance);
  }

  // ---------------------------------------------------- design and designSpaceMC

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

  return { modelMatrix, diagnostics, fitResponseSurface, desirability, optimizeCandidates, asca, joinSpectra, exportPlan, planDesign, simulateDesignSpace, heldSurface };
}

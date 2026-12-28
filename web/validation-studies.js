// Studies of fitted models and of spectra: challenges with an instrument
// disturbance (pw.challengeModel, pw.compareChallenges), the precision of
// repeated spectra (pw.assessSpectralPrecision), what instrument errors do to
// predictions (pw.propagateSpectralUncertainty), two models side by side
// (pw.pairedModelComparison, pw.pairedClassifierComparison), samples that
// predict badly in every split (pw.mccvOutlierMap), detection thresholds
// (pw.detectionPerformance) and distances (pw.spectralDistance). patworks.js
// loads this file with the first call of one of them. No DOM.
//
// The engine (challenge.rs, spectral_precision.rs and the like) disturbs, counts
// and judges; the options, the predictions of the model and the shape of the
// results are here. What these share with the functions that patworks.js
// starts with (codes, refusals, JSON for the engine) is there.

import { sampleColumns, textColumns } from "./csv.js";
import { entryLabel, isMissing } from "./sample-table.js";

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ Dataset, FittedPipeline, MODELS, PatworksError, STEP_ERROR, alignedResponses, chainPayloadWithGroups, checkConfidence, checkReferences, checkedSplits, core, engineJSON, extras, filledAnew, fitChain, FittedMultiBlock, frozenCopy, isPipelineTemplate, isSeveral, labelColumns, labelsOf, matlabNumberLabel, matrixInput, namedLabels, oneOf, onlyOptions, pfail, pooledRMSE, precisionCall, preprocessError, probability, refuseClassifierModel, requireFinite, resolvePlan, responsePlace, responsePositions, rowLabels, rowsOf2, sameAxis, shown, sortedCodes, sprintfG, stableCodes, uncertaintyError, uncertaintyFailure, unpack, validationCall, validationError, validationJSON, vfail, viaCopies, viaExtras, wholeNumber, withY, workflowOptions, xengine }) {
  // ---- challengeModel and compareChallenges

  const CHALLENGE_KINDS = ["shift", "gain", "offset", "tilt", "broadening", "noise", "combined"];
  const CHALLENGE_COMPONENTS = ["broadening", "shift", "gain", "offset", "tilt", "noise"];
  const CHALLENGE_OPTIONS = ["limit", "criterion", "y", "response", "axis", "axisUnits", "requiredChannels", "edgePolicy", "mandatoryRange", "minCoverage", "calibration", "confidence", "noiseSD", "seed", "combination", "numRepeats", "repeatQuantile"];

  function severityUnits(kind, axisUnits) {
    switch (kind) {
      case "shift":
        return axisUnits || "axis units";
      case "gain":
        return "relative gain (X multiplied by 1 + s)";
      case "offset":
        return "X units";
      case "tilt":
        return "X units at the upper axis end (-s at the lower end)";
      case "broadening":
        return axisUnits ? `FWHM in ${axisUnits}` : "FWHM in axis units";
      case "noise":
        return "noise SD in X units";
      default:
        return "common scale: each component's size is its Combination coefficient times s";
    }
  }

  // PATworks' Interpretation sentence of a boundary row.
  function boundaryText(b) {
    const g = (x) => sprintfG(x, 6);
    switch (b.kind) {
      case "nominal-fails":
        return "nominal does not pass: no passing range";
      case "unresolved":
        return `passes up to the tested extreme ${g(b.testedExtreme)}; the limit is unresolved`;
      case "untested":
        return "not tested on this side";
      default: {
        let text = `passes to ${g(b.lastPassingSeverity)}, ${b.kind === "unevaluated" ? "is unevaluated" : "fails"} at ${g(b.firstFailingSeverity)}`;
        if (b.passesBeyondFailure > 0) text += `; ${b.passesBeyondFailure} later pass(es) do not extend the range`;
        return text;
      }
    }
  }

  // Predict a block of rows, `q` responses wide; rows whose preprocessing fails
  // (a flat spectrum before SNV, a non-finite step output) give NaN, as a NaN
  // prediction does in PATworks.
  async function challengePredict(model, dataset, q) {
    try {
      return Float64Array.from((await model.predict(dataset)).values);
    } catch (error) {
      if (!(error instanceof PatworksError) || !["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code) || dataset.rows === 1) {
        if (dataset.rows === 1 && error instanceof PatworksError && ["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code)) return new Float64Array(q).fill(NaN);
        throw error;
      }
      const out = new Float64Array(dataset.rows * q);
      for (let i = 0; i < dataset.rows; i++) out.set(await challengePredict(model, dataset.take([i]), q), i * q);
      return out;
    }
  }

  async function challengeDiagnostics(model, dataset, confidence) {
    try {
      const d = await model.diagnostics(dataset, { confidence });
      return { t2: Float64Array.from(d.rows, (r) => r.t2), q: Float64Array.from(d.rows, (r) => r.q) };
    } catch (error) {
      if (!(error instanceof PatworksError) || !["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code)) throw error;
      const t2 = new Float64Array(dataset.rows).fill(NaN);
      const q = new Float64Array(dataset.rows).fill(NaN);
      for (let i = 0; i < dataset.rows; i++) {
        try {
          const d = await model.diagnostics(dataset.take([i]), { confidence });
          t2[i] = d.rows[0].t2;
          q[i] = d.rows[0].q;
        } catch (inner) {
          if (!(inner instanceof PatworksError) || !["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(inner.code)) throw inner;
        }
      }
      return { t2, q };
    }
  }

  /**
   * Challenge a fitted procedure with one controlled instrument disturbance
   * swept both ways (patworks.validation.challengeModel): every size in
   * `severity` (sorted, duplicates removed, 0 added) is applied to the raw
   * spectra of `dataset`, each copy is predicted by the unchanged `model` and
   * judged against one prespecified `limit` (required). disturbance:
   * "shift" (axis units; linear interpolation, lost channels never
   * extrapolated), "gain" (X (1 + s)), "offset" (X + s), "tilt" (X + s z, z
   * from -1 to +1 along the axis), "broadening" (Gaussian line shape of FWHM
   * s), "noise" (Gaussian noise of SD s) or "combined" (`combination`:
   * { component: size per unit severity }, applied in the order broadening,
   * shift, gain, offset, tilt, noise).
   *
   * Options (PATworks' names in camelCase): criterion "MaxAbsChange"
   * (default) or "MaxRMSEP"; y (references, one per row, NaN = none; default
   * the dataset's reference values, null for none); response (of a model of
   * several: which one is judged, its name or its place counted from 1, as
   * PATworks counts it; 1); axis
   * (default the dataset's axis); axisUnits (default the dataset's);
   * requiredChannels (0-based columns or a boolean mask; checked: changing
   * any other channel must not move a prediction); edgePolicy "abstain"
   * (default) or "error"; mandatoryRange [low, high]; minCoverage (1);
   * calibration (the model's own calibration rows: T² and Q alarms against
   * the model's limits at `confidence`, default 0.95; pls() and pcr() with
   * intercept, of several responses too); noiseSD (detector noise at every size, one seeded draw);
   * seed (2300); numRepeats (1) and repeatQuantile (0.95).
   *
   * The random draws come from MATLAB's mt19937ar stream, not PATworks'
   * mrg32k3a substreams (see the README): the same draws at every severity,
   * repeat 1 equal to the single-repeat study, but other numbers than PATworks.
   * `model` is any fitted regression: a pipeline, a predictionEnsemble(), a
   * splitConformal(), a biasCorrected() of one of these. A channel that is not
   * required must move no prediction of any response.
   *
   * Returns { summary (one row per severity: severity, status "pass" /
   * "fail" / "unevaluated", failureReason, numPredicted, numAbstained,
   * numNonFinite, coverage, lostChannels, bias, rmsep, meanChange,
   * maxAbsChange, worstSample (1-based), criterionValue, numFailedSamples,
   * numAlarms, numSilentFailures, detection, ...), boundaries (lower and
   * upper rows with interpretation), passingRange, qualified,
   * mandatoryFailures, severity, ids, originalPrediction,
   * challengedPrediction, change, failedSample, t2, q, alarm (each
   * [severity][repeat] -> one value per row), abstained (per severity),
   * diagnosticsAvailable, limits, lostChannelIndex, edgeChannelIndex
   * (0-based, per severity), repeatCriterion, nominalIdentityError, design }.
   */
  function challengeModel(...args) {
    const run = async (model, dataset, disturbance, severity, options = {}) => {
      onlyOptions("challengeModel()", options, CHALLENGE_OPTIONS);
      if (options.limit === undefined || typeof options.limit !== "number" || !Number.isFinite(options.limit) || !(options.limit > 0)) {
        throw vfail("patworks:validation:InvalidLimit", "Give the prespecified criterion limit as limit, a positive finite number.");
      }
      if (!model || typeof model.predict !== "function" || ("model" in model && !model.model) || ("handle" in model && !model.handle) || model.disposed) {
        throw vfail("patworks:validation:UnfittedModel", "Supply a fitted pipeline (or bias-corrected model) with a predict method.");
      }
      refuseClassifierModel(model, "challengeModel()");
      if (model instanceof FittedMultiBlock) throw new PatworksError("UNSUPPORTED_MODEL", `challengeModel() disturbs the spectra of one dataset, and a multiBlockRegressor() model predicts named blocks (${model.blockNames.join(", ")}): it cannot be challenged, in PATworks neither.`);
      const names = model.responseNames ?? [model.responseName];
      const width = names.length; // (how many responses it predicts)
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "challengeModel() needs a dataset of raw held-out spectra.");
      requireFinite(dataset);
      if (!CHALLENGE_KINDS.includes(disturbance)) throw vfail("MATLAB:validators:mustBeMember", `disturbance must be one of ${CHALLENGE_KINDS.join(", ")}; got ${shown(disturbance)}.`);
      const grid = typeof severity === "number" ? [severity] : Array.from(severity ?? []);
      if (!grid.length || !grid.every((s) => typeof s === "number" && Number.isFinite(s))) throw vfail("MATLAB:validators:mustBeFinite", "severity must be one or more finite numbers.");
      const {
        criterion = "MaxAbsChange",
        response: asked = 1,
        edgePolicy = "abstain",
        minCoverage = 1,
        confidence = 0.95,
        noiseSD = 0,
        seed = 2300,
        numRepeats = 1,
        repeatQuantile = 0.95,
      } = options;
      if (criterion !== "MaxAbsChange" && criterion !== "MaxRMSEP") throw vfail("MATLAB:validators:mustBeMember", `criterion must be "MaxAbsChange" or "MaxRMSEP"; got ${shown(criterion)}.`);
      if (edgePolicy !== "abstain" && edgePolicy !== "error") throw vfail("MATLAB:validators:mustBeMember", `edgePolicy must be "abstain" or "error"; got ${shown(edgePolicy)}.`);
      const response = typeof asked === "string" ? responsePositions({ responseNames: names }, asked)[0] + 1 : asked;
      if (!Number.isInteger(response) || response < 1) throw vfail("MATLAB:validators:mustBePositive", `response must be a whole number of at least 1${width > 1 ? ` (they count from 1), or the name of a response (${names.join(", ")})` : ""}.`);
      if (width > 1 && response > width) throw vfail("patworks:validation:InvalidResponse", `The model predicts ${width} responses (${names.join(", ")}); response ${response} is not available.`);
      checkConfidence(confidence);
      for (const [name, value, ok] of [
        ["minCoverage", minCoverage, typeof minCoverage === "number" && minCoverage >= 0 && minCoverage <= 1],
        ["noiseSD", noiseSD, typeof noiseSD === "number" && Number.isFinite(noiseSD) && noiseSD >= 0],
        ["seed", seed, Number.isInteger(seed) && seed >= 0 && seed <= 4294967295],
        ["numRepeats", numRepeats, Number.isInteger(numRepeats) && numRepeats >= 1],
        ["repeatQuantile", repeatQuantile, typeof repeatQuantile === "number" && repeatQuantile > 0 && repeatQuantile <= 1],
      ]) {
        if (!ok) throw vfail("MATLAB:validators:mustBeInRange", `${name} is out of range; got ${shown(value)}.`);
      }
      const n = dataset.rows;
      const p = dataset.cols;
      const axis = options.axis === undefined ? Float64Array.from(dataset.axis) : Float64Array.from(options.axis ?? []);
      if (axis.length !== p) throw vfail("patworks:validation:AxisMismatch", `Axis length (${axis.length}) must match spectral width (${p}).`);
      const axisUnits = options.axisUnits ?? dataset.axisUnit ?? "";
      let y = null;
      if (options.y === undefined && width > 1) {
        // Those of the response that is judged; none where the dataset has no references at all.
        const own = names[response - 1];
        const there = dataset.responseNames.filter(Boolean);
        if (there.length && !there.some((name) => name.normalize("NFC") === own.normalize("NFC"))) throw new PatworksError("UNKNOWN_RESPONSE", `data has no reference values of ${JSON.stringify(own)}, the response that is judged (it has ${there.join(", ")}): give y, or y: null for none.`, { id: "patworks:data:UnknownResponse", responses: there });
        y = there.length ? Float64Array.from(dataset.response(own).y) : new Float64Array(n).fill(NaN);
      } else if (options.y === undefined) {
        checkReferences(model, dataset, "data", false);
        y = Float64Array.from(dataset.y);
      }
      else if (options.y !== null) {
        y = Float64Array.from(options.y, (v) => (typeof v === "number" ? v : NaN));
        if (y.length !== n) throw vfail("patworks:validation:ResponseMismatch", `y must have one reference per row of X (${n}), got ${y.length} values.`);
      }
      let required = null;
      if (options.requiredChannels !== undefined && options.requiredChannels !== null) {
        const list = Array.from(options.requiredChannels);
        if (list.length === p && list.every((v) => typeof v === "boolean")) required = list.map(Number);
        else if (list.every((v) => Number.isInteger(v) && v >= 0 && v < p)) {
          required = new Array(p).fill(0);
          list.forEach((j) => (required[j] = 1));
        } else {
          throw vfail("patworks:validation:InvalidRequiredChannels", `requiredChannels must be 0-based channel indices in 0..${p - 1} or a boolean mask of ${p} channels.`);
        }
      }
      let mandatoryRange = null;
      if (options.mandatoryRange !== undefined && options.mandatoryRange !== null) {
        mandatoryRange = Array.from(options.mandatoryRange);
        if (mandatoryRange.length !== 2 || mandatoryRange.some((v) => typeof v !== "number" || Number.isNaN(v)) || mandatoryRange[0] > 0 || mandatoryRange[1] < 0) {
          throw vfail("patworks:validation:InvalidMandatoryRange", "mandatoryRange must be [low, high] with low <= 0 <= high.");
        }
      }
      const combination = options.combination ?? {};
      if (typeof combination !== "object" || Array.isArray(combination)) throw vfail("patworks:validation:InvalidCombination", "combination must be an object { component: coefficient }.");
      for (const [key, value] of Object.entries(combination)) {
        if (typeof value !== "number" || !Number.isFinite(value)) throw vfail("patworks:validation:InvalidCombination", `combination.${key} must be a real, finite number (its size per unit severity).`);
      }
      const request = {
        limit: options.limit,
        criterion,
        y: y ? Array.from(y, (v) => (Number.isFinite(v) ? v : null)) : null,
        axis: Array.from(axis),
        required,
        edgePolicy,
        mandatoryRange,
        minCoverage,
        noiseSD,
        seed,
        combination,
        numRepeats,
        repeatQuantile,
      };
      const json = engineJSON(request);
      const plan = validationCall("CHALLENGE_FAILED", () => new (xengine().ChallengePlan)(dataset.X, n, p, disturbance, Float64Array.from(grid), json));
      try {
        const withX = (X) => new Dataset({ ...dataset, X });
        // Original predictions of the undisturbed spectra.
        const all = await challengePredict(model, dataset, width);
        if (all.length !== n * width || response > width) {
          throw vfail("patworks:validation:InvalidResponse", `MODEL returned ${all.length / width}-by-${width} predictions for ${n} rows; response ${response} is not available.`);
        }
        /** The values of the response that is judged. */
        const judgedOnly = (values) => (width === 1 ? values : values.filter((_, k) => k % width === response - 1));
        const original = judgedOnly(all);
        // A channel declared not required must not move any prediction.
        const probe = plan.probe();
        if (probe.length) {
          const probed = await challengePredict(model, withX(probe), width);
          const tolerance = 1e-9 * Math.max(1, core.greatest(Array.from(all, Math.abs).filter(Number.isFinite)));
          if (probed.length !== all.length || probed.some((v, i) => !(Math.abs(v - all[i]) <= tolerance) && !(Number.isNaN(v) && Number.isNaN(all[i])))) {
            throw vfail("patworks:validation:RequiredChannelsInfluence", "The predictions change when channels outside requiredChannels change: the procedure uses them. Declare every channel it uses as required.");
          }
        }
        // T² and Q against the model's own limits.
        let limits = { t2: NaN, q: NaN, confidence };
        let diagnostics = false;
        if (options.calibration !== undefined && options.calibration !== null) {
          const cal = options.calibration;
          if (!(cal instanceof Dataset) || cal.cols !== p) throw vfail("patworks:validation:CalibrationMismatch", `calibration must be a dataset with ${p} channels, the width of X.`);
          if (!(model instanceof FittedPipeline || isSeveral(model)) || !["pls1", "pcr"].includes(model.modelType) || (model.modelType === "pcr" && !model.steps[model.steps.length - 1].fitIntercept)) {
            throw vfail("patworks:validation:DiagnosticsUnavailable", "T² and Q limits need a fitted pls() or pcr() pipeline (with intercept) and its calibration rows.");
          }
          let own;
          try {
            own = await model.diagnostics(cal, { confidence, cohort: "calibration" });
          } catch (error) {
            if (error instanceof PatworksError && error.code === "NOT_CALIBRATION") {
              const gaps = filledAnew(model, cal) ? " This calibration has gaps (NaN), and this model fills them otherwise in rows it is given than it did in its fit, so its own rows are not recognised either: leave calibration out (the challenge then gives no T² and Q), or fit the model on complete spectra or after fittedImputerStep(), which fills them alike." : "";
              throw vfail("patworks:validation:CalibrationMismatch", `calibration must be the rows the model was fitted on (same ids, order and spectra): the T² and Q limits are the model's own.${gaps}`);
            }
            throw error;
          }
          limits = { t2: own.limits.t2, q: own.limits.q, confidence };
          diagnostics = true;
        }
        const S = plan.grid.length;
        const R = numRepeats;
        const computed = plan.computedRepeats;
        const challenged = new Float64Array(n * S * R).fill(NaN);
        const t2 = diagnostics ? new Float64Array(n * S * R).fill(NaN) : new Float64Array(0);
        const q = diagnostics ? new Float64Array(n * S * R).fill(NaN) : new Float64Array(0);
        for (let r = 1; r <= computed; r++) {
          for (let k = 0; k < S; k++) {
            if (plan.abstains(k)) continue;
            const disturbed = withX(validationCall("CHALLENGE_FAILED", () => plan.disturbed(k, r)));
            challenged.set(judgedOnly(await challengePredict(model, disturbed, width)), (k * R + r - 1) * n);
            if (diagnostics) {
              const d = await challengeDiagnostics(model, disturbed, confidence);
              t2.set(d.t2, (k * R + r - 1) * n);
              q.set(d.q, (k * R + r - 1) * n);
            }
          }
        }
        // Without a random element one repeat is computed and copied.
        for (let r = computed; r < R; r++) {
          for (let k = 0; k < S; k++) {
            challenged.copyWithin((k * R + r) * n, k * R * n, k * R * n + n);
            if (diagnostics) {
              t2.copyWithin((k * R + r) * n, k * R * n, k * R * n + n);
              q.copyWithin((k * R + r) * n, k * R * n, k * R * n + n);
            }
          }
        }
        const out = validationCall("CHALLENGE_FAILED", () => plan.summarize(original, challenged, t2, q, limits.t2, limits.q));
        let judged;
        let codes;
        try {
          judged = validationJSON(out.text);
          codes = out.codes;
        } finally {
          out.free();
        }
        const total = n * S * R;
        const cube = (values, map = (x) => x) => Array.from({ length: S }, (_, k) => Array.from({ length: R }, (_, r) => map(values.slice((k * R + r) * n, (k * R + r + 1) * n))));
        const flags = (offset) => cube(codes.subarray(offset, offset + total), (v) => Array.from(v, Boolean));
        const gridValues = Array.from(plan.grid);
        const design = {
          study: "challengeModel",
          disturbance,
          severityUnits: severityUnits(disturbance, axisUnits),
          combination: Object.fromEntries(CHALLENGE_COMPONENTS.map((c, j) => [c, plan.coefficients[j]])),
          order: CHALLENGE_COMPONENTS.join(" -> "),
          severity: gridValues,
          nominalAdded: plan.nominalAdded,
          axis: Array.from(axis),
          axisUnits,
          interpolation: "shift: linear on Axis; broadening: Gaussian kernel on Axis truncated at 8 sigma and renormalised at the axis ends; no extrapolation, no wrapping",
          requiredChannels: Array.from(plan.required, Boolean),
          edgePolicy,
          criterion,
          limit: options.limit,
          mandatoryRange: Array.from(plan.mandatory),
          minCoverage,
          response,
          ...(width > 1 ? { responseName: names[response - 1], responseNames: [...names] } : names[0] ? { responseName: names[0] } : {}),
          noiseSD,
          seed,
          numRepeats: R,
          repeatQuantile,
          randomStream: "mt19937ar (Seed); repeat r: NoiseSD from block 2r-1, the noise component from block 2r of n x p standard normals (inverse normal CDF of rand); the same draws at every severity",
          confidence,
          diagnostics: diagnostics ? "Hotelling T² (prediction limit) and Q (Jackson-Mudholkar) of the fitted model" : "none",
          numSamples: n,
          numChannels: p,
          dataFingerprint: Array.from(plan.fingerprint),
          references: y ? Array.from(y) : null,
        };
        return {
          summary: judged.summary,
          boundaries: judged.boundaries.map(({ kind, ...b }) => ({ ...b, interpretation: boundaryText({ kind, ...b }) })),
          passingRange: judged.passingRange,
          qualified: judged.qualified,
          mandatoryFailures: judged.mandatoryFailures,
          severity: gridValues,
          ids: dataset.ids.slice(),
          originalPrediction: original,
          challengedPrediction: cube(challenged),
          change: cube(challenged, (v) => v.map((x, i) => x - original[i])),
          abstained: gridValues.map((_, k) => plan.abstains(k)),
          failedSample: flags(0),
          t2: diagnostics ? cube(t2) : null,
          q: diagnostics ? cube(q) : null,
          alarm: flags(total),
          diagnosticsAvailable: diagnostics,
          limits,
          lostChannelIndex: gridValues.map((_, k) => Array.from(plan.lost(k))),
          edgeChannelIndex: gridValues.map((_, k) => Array.from(plan.edge(k))),
          repeatCriterion: gridValues.map((_, k) => Float64Array.from(judged.repeatCriterion.slice(k * R, (k + 1) * R))),
          nominalIdentityError: judged.nominalIdentityError,
          design: frozenCopy(design),
        };
      } finally {
        plan.free();
      }
    };
    return viaCopies(run, this, args);
  }

  // Whether two values are equal, NaN equal to NaN (MATLAB isequaln).
  function equalN(a, b) {
    if (typeof a === "number" && typeof b === "number") return a === b || (Number.isNaN(a) && Number.isNaN(b));
    if (Array.isArray(a) || ArrayBuffer.isView(a)) return (Array.isArray(b) || ArrayBuffer.isView(b)) && a.length === b.length && Array.from(a).every((v, i) => equalN(v, b[i]));
    if (a && b && typeof a === "object" && typeof b === "object") {
      const keys = Object.keys(a);
      return keys.length === Object.keys(b).length && keys.every((k) => equalN(a[k], b[k]));
    }
    return a === b;
  }

  const CHALLENGE_DESIGN_FIELDS = ["disturbance", "combination", "severity", "axis", "axisUnits", "edgePolicy", "criterion", "limit", "mandatoryRange", "minCoverage", "noiseSD", "seed", "numRepeats", "repeatQuantile", "confidence", "numSamples", "numChannels", "dataFingerprint", "references"];

  /**
   * Compare two procedures challenged with the same disturbances
   * (patworks.validation.compareChallenges): a procedure that does not pass
   * every severity in the mandatory range is disqualified, however low its
   * nominal RMSEP; the qualified ones are ordered by nominal RMSEP. `a`, `b`:
   * results of challengeModel() on the same specimens, disturbance, grid,
   * noise, seed and rules (CHALLENGE_MISMATCH otherwise, also for two
   * responses of models of several; their required channels may differ). `names` (default ["A", "B"]).
   *
   * Returns { procedures: [{ procedure, qualified, mandatoryTested,
   * mandatoryPassed, firstMandatoryFailure, nominalRMSEP, nominalCoverage,
   * lowerPassing, upperPassing, rank }], bySeverity, recommended, decision,
   * rule, design }.
   */
  function compareChallenges(...args) {
    const run = async (a, b, options = {}) => {
      onlyOptions("compareChallenges()", options, ["names"]);
      const names = options.names === undefined ? ["A", "B"] : Array.from(options.names);
      if (names.length !== 2 || names[0] === names[1] || !names.every((x) => typeof x === "string" && x.length > 0)) {
        throw vfail("patworks:validation:InvalidNames", "names must be two different, nonempty procedure names.");
      }
      [a, b].forEach((r, k) => {
        if (!r || r.design?.study !== "challengeModel" || !Array.isArray(r.summary) || !Array.isArray(r.passingRange)) {
          throw vfail("patworks:validation:InvalidChallengeResult", `The result for ${names[k]} is not a result of challengeModel().`);
        }
      });
      const different = CHALLENGE_DESIGN_FIELDS.filter((f) => !equalN(a.design[f], b.design[f]));
      if (different.length) {
        throw vfail("patworks:validation:ChallengeMismatch", `The two challenges differ in ${different.join(", ")}. Compare procedures on the same specimens, disturbances, seed and assessment rules.`);
      }
      // Equal references are those of one response, however it is called; without any only the names say which was judged.
      const judged = [a, b].map((r) => r.design.responseName);
      const theirs = [a, b].map((r) => r.design.responseNames ?? [r.design.responseName]); // (all that each model predicts)
      if (judged.every(Boolean) && !a.design.references?.some(Number.isFinite) && [0, 1].some((k) => responsePlace([judged[1 - k]], judged[k], theirs[k]) < 0)) {
        const shared = judged.find((name) => theirs.every((all) => all.some((one) => one.normalize("NFC") === name.normalize("NFC"))));
        throw vfail("patworks:validation:ChallengeMismatch", `The two challenges judge different responses, ${names[0]} ${JSON.stringify(judged[0])} and ${names[1]} ${JSON.stringify(judged[1])}: ${shared === undefined ? "if these are two names of one, give both challenges its reference values, challengeModel(..., { y }), which then tell" : `name one of them in both, challengeModel(..., { response: ${JSON.stringify(shared)} })`}.`);
      }
      const grid = a.design.severity;
      const nominal = grid.indexOf(0);
      const finite = (v) => (Number.isFinite(v) ? v : null);
      const request = {
        grid,
        mandatory: a.design.mandatoryRange,
        procedures: [a, b].map((r) => ({ statuses: r.summary.map((s) => s.status), nominalRMSEP: finite(r.summary[nominal].rmsep), nominalCoverage: finite(r.summary[nominal].coverage), passingRange: r.passingRange.map(finite) })),
      };
      const out = validationJSON(validationCall("COMPARISON_FAILED", () => xengine().compareChallenges(engineJSON(request))));
      const rows = out.procedures.map((row, k) => ({ procedure: names[k], ...row }));
      const recommended = out.recommended === null ? "" : names[out.recommended];
      const g = (x) => sprintfG(x, 6);
      const g4 = (x) => sprintfG(x, 4);
      let decision;
      const [qa, qb] = rows.map((r) => r.qualified);
      if (!qa && !qb) {
        decision = `Neither procedure qualifies: ${names[0]} fails at severity ${g(rows[0].firstMandatoryFailure)} and ${names[1]} at ${g(rows[1].firstMandatoryFailure)} inside the mandatory range.`;
      } else if (!qa || !qb) {
        const out_ = qa ? 1 : 0;
        decision = `${names[out_]} is disqualified (fails at severity ${g(rows[out_].firstMandatoryFailure)} inside the mandatory range`;
        const [mine, theirs] = [rows[out_].nominalRMSEP, rows[1 - out_].nominalRMSEP];
        if (Number.isFinite(mine) && Number.isFinite(theirs) && mine < theirs) decision += `, despite its lower nominal RMSEP ${g4(mine)} < ${g4(theirs)}`;
        decision += `); ${recommended} is preferred.`;
      } else if (recommended) {
        decision = `Both procedures qualify; ${recommended} has the lower nominal RMSEP.`;
      } else {
        decision = "Both procedures qualify; nominal RMSEP does not order them.";
      }
      return {
        procedures: rows,
        bySeverity: grid.map((s, k) => ({
          severity: s,
          statusA: a.summary[k].status,
          statusB: b.summary[k].status,
          criterionA: a.summary[k].criterionValue,
          criterionB: b.summary[k].criterionValue,
          coverageA: a.summary[k].coverage,
          coverageB: b.summary[k].coverage,
          silentA: a.summary[k].numSilentFailures,
          silentB: b.summary[k].numSilentFailures,
        })),
        recommended,
        decision,
        rule: "A procedure that does not pass every severity in the mandatory range is disqualified; qualified procedures are ordered by nominal RMSEP. Counts of criteria or severities passed are never used to rank.",
        design: a.design,
      };
    };
    return viaExtras(run, this, args);
  }

  // ---- assessSpectralPrecision

  const PRECISION_FACTORS = ["Preparation", "Day", "Analyst", "Instrument", "Lab"];
  const STUDY_FIELDS = ["Material", "Level", "ScanID", "Condition", ...PRECISION_FACTORS, "AcquisitionOrder", "ExclusionReason"];
  const PRECISION_OPTIONS = [
    "model", "responseNames", "responseUnits", "units", "axis", "axisName", "axisUnits", "scansPerResult", "preparationsPerResult", "scope",
    "targetSD", "cost", "baselineCondition", "numSimulations", "seed", "confidence", "columnMap", "spectralIntervals", "maxMemoryMB", "byMaterial",
  ];

  /** Of the entries as they are written of a column of numbers or times: what they are. */
  const orders = new WeakMap();

  /** Columns with a type (of a dataset, its samples or a CSV file) as those of a study: each entry as it is written, but numbers and moments for the order of the scans. */
  const typedColumns = (columns) =>
    Object.fromEntries(
      columns.map((column) => {
        const { name, type, values } = column;
        if (type === "text") return [name, values.slice()];
        const written = values.map((_, i) => entryLabel(column, i));
        // (what columnMap makes of it is not known yet)
        orders.set(written, Array.from(values, (v) => (isMissing(v) ? null : type === "time" ? new Date(v) : v)));
        return [name, written];
      }),
    );

  /** The study that a dataset is itself: its groups, classes and samples, with ScanID its ids; null where it has none. */
  function ownStudy(dataset) {
    const labels = labelColumns(dataset);
    const others = (dataset.samples?.columns ?? []).filter((column) => !labels.some(({ name }) => name.normalize("NFC") === column.name));
    if (!labels.length && !others.length) return null;
    return { columns: { ScanID: dataset.ids.map(String), ...typedColumns([...labels, ...others]) }, rows: dataset.rows };
  }

  /** A study as columns: an object of arrays, an array of row objects, the text of a CSV file, or the samples of a dataset (whose ids are then the ScanID, unless a column is called so). */
  function studyColumns(study) {
    if (typeof study === "string") {
      if (!/[\r\n]/.test(study.trim())) throw pfail("patworks:validation:Input", `${shown(study.slice(0, 60))} is no study: give the text of the CSV file. A name of a file is not enough: in the Script cell, files["study.csv"] is its text.`);
      try {
        const table = textColumns(study);
        const { samples } = sampleColumns(table, null);
        return { columns: typedColumns(samples.map((column, k) => ({ ...column, name: table[k].name }))), rows: table[0].cells.length };
      } catch (error) {
        if (!error.code) throw error;
        throw new PatworksError(error.code, `${error.message} (patworks:validation:Input)`, { ...error.details, id: "patworks:validation:Input" });
      }
    }
    if (study instanceof Dataset) throw pfail("patworks:validation:Input", "The study is a table with one row per scan, not a dataset. To use the columns of the dataset of the scans leave the study out; of another one give its samples.");
    if (Array.isArray(study?.ids) && Array.isArray(study.columns)) return { columns: { ScanID: study.ids.map(String), ...typedColumns(study.columns) }, rows: study.ids.length };
    if (Array.isArray(study)) {
      if (!study.every((row) => row && typeof row === "object" && !Array.isArray(row))) throw pfail("patworks:validation:Input", "Supply the study as an object of columns or an array of row objects.");
      const names = [...new Set(study.flatMap((row) => Object.keys(row)))];
      return { columns: Object.fromEntries(names.map((name) => [name, study.map((row) => row[name])])), rows: study.length };
    }
    if (study && typeof study === "object" && !ArrayBuffer.isView(study)) {
      const entries = Object.entries(study);
      for (const [name, values] of entries) {
        if (!values || typeof values === "string" || typeof values.length !== "number") throw pfail("patworks:validation:Input", `Study column ${name} must be an array with one entry per scan.`);
      }
      const heights = new Set(entries.map(([, v]) => v.length));
      if (heights.size > 1) throw pfail("patworks:validation:Input", "Every study column must have the same number of rows.");
      return { columns: Object.fromEntries(entries.map(([k, v]) => [k, Array.from(v)])), rows: entries.length ? entries[0][1].length : 0 };
    }
    throw pfail("patworks:validation:Input", "Supply the study as an object of columns or an array of row objects.");
  }

  // PATworks identifiers(): numbers as "%.17g" text, empty text and NaN missing (null).
  function studyIdentifiers(values, name, allowMissing) {
    const labels = values.map((v) => {
      if (typeof v === "number") return Number.isFinite(v) ? sprintfG(v, 17) : null;
      if (typeof v === "boolean") return v ? "1" : "0";
      if (typeof v === "bigint") return String(v);
      if (typeof v === "string") return v.trim() === "" ? null : v;
      if (v === null || v === undefined) return null;
      throw pfail("patworks:validation:Identity", `${name} requires one ID (text or number) per row.`);
    });
    if (!allowMissing && labels.some((l) => l === null)) throw pfail("patworks:validation:Identity", `${name} requires a nonmissing ID per row.`);
    return labels;
  }

  function acquisitionOrder(values) {
    if (values.every((v) => v instanceof Date || v === null || v === undefined) && values.some((v) => v instanceof Date)) {
      const times = values.map((v) => (v instanceof Date ? v.getTime() / 1000 : NaN));
      const first = core.least(times.filter(Number.isFinite));
      return times.map((t) => (Number.isFinite(t) ? t - first : NaN));
    }
    if (!values.every((v) => typeof v === "number" || v === null || v === undefined)) {
      throw pfail("patworks:validation:AcquisitionOrder", "AcquisitionOrder must be numeric or Date values.");
    }
    return values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : NaN));
  }

  function positiveWholeList(value, name) {
    const list = typeof value === "number" ? [value] : Array.from(value ?? []);
    if (!list.length || !list.every((v) => Number.isInteger(v) && v >= 1)) throw pfail("MATLAB:validators:mustBePositive", `${name} must be one or more positive whole numbers.`);
    return list;
  }

  /** The names and units of what `model`, a fitted model of several responses, predicts; null for any other. */
  const severalOf = (model) => (model?.responseNames?.length > 1 && model.responseUnits ? { names: [...model.responseNames], units: [...model.responseUnits] } : null);

  /**
   * Repeatability and reproducibility of spectra, and of the results a fixed
   * model predicts from them (patworks.validation.assessSpectralPrecision):
   * at every wavelength, how much of the variation between replicate scans of
   * one material comes from rescanning, fresh preparations, days, analysts,
   * instruments and laboratories (method of moments on pairs of scans of one
   * material, signed and nonnegative components), the precision of a result
   * that averages m scans on k preparations at each scope, an averaging check
   * of consecutive rescans, contrasts between conditions, a planning grid and
   * a recommendation.
   *
   * `X`: a Dataset or a matrix ({ X, rows, cols } or rows; non-finite rows
   * are excluded, with a reason). `study`: one row per scan, as an object of
   * columns, an array of row objects, the text of a CSV file or the samples of a
   * dataset; or left out (null), for the columns of the Dataset X itself (its
   * samples, groups and classes, with ScanID its ids). It has PATworks' column names Material
   * (or Level), ScanID, Preparation, Day, Analyst, Instrument, Lab,
   * Condition, AcquisitionOrder (numbers or Dates), ExclusionReason (rename
   * yours with `columnMap`, e.g. { Material: "Blend" }). With a Dataset and a
   * ScanID column the study is joined on the dataset's ids. Options (PATworks'
   * defaults): model (a fitted pipeline, or p x q coefficients as rows, one
   * column as a plain array; never refitted), responseNames, responseUnits
   * (those of a model of several responses, its units in one text),
   * units, axis, axisName, axisUnits, scansPerResult ([1, 2, 4, 8]),
   * preparationsPerResult ([1]), scope ("repeatability"), targetSD (NaN),
   * cost ([NaN, NaN]: [preparation, scan]), baselineCondition,
   * numSimulations (200; 0 = point estimates), seed (150), confidence
   * (0.95), spectralIntervals (false), maxMemoryMB (accepted; the port works
   * channel by channel), byMaterial (false).
   *
   * Returns PATworks' result with camelCase names: { design, exclusions,
   * observations, components, precision, averagingCheck, contrasts, response
   * { components, precision, averagingCheck, contrasts }, planning,
   * recommendation, byMaterial, options, axis, axisName, axisUnits, units,
   * responseNames, responseUnits }; tables are arrays of row objects, spectra
   * arrays of p numbers, row indices 0-based.
   */
  function assessSpectralPrecision(...args) {
    const run = async (X, study, options = {}) => {
      if (study && typeof study === "object" && !Array.isArray(study) && Object.keys(study).some((key) => PRECISION_OPTIONS.includes(key)) && !Object.values(study).some((v) => Array.isArray(v) && v.length === X?.rows)) {
        throw pfail("patworks:validation:Input", "The second argument is the study, and this looks like options, which come third: assessSpectralPrecision(dataset, null, { ... }) takes the study from the dataset's own columns.");
      }
      onlyOptions("assessSpectralPrecision()", options, PRECISION_OPTIONS, ["spectralIntervals", "byMaterial"]);
      const several = severalOf(options.model); // (else PATworks' words for results without a name)
      const {
        responseUnits = (several && (new Set(several.units).size > 1 ? several.units.map((unit) => unit || "no unit").join(", ") : several.units[0])) || "result units",
        units = "signal units",
        scope = "repeatability",
        targetSD = NaN,
        cost = [NaN, NaN],
        numSimulations = 200,
        seed = 150,
        confidence = 0.95,
        spectralIntervals = false,
        maxMemoryMB = 256,
        byMaterial = false,
        baselineCondition = "",
      } = options;
      if (!["scan", "repeatability", "intermediate", "reproducibility"].includes(scope)) throw pfail("MATLAB:validators:mustBeMember", `scope must be "scan", "repeatability", "intermediate" or "reproducibility"; got ${shown(scope)}.`);
      if (!Number.isInteger(numSimulations) || numSimulations < 0) throw pfail("MATLAB:validators:mustBeNonnegative", "numSimulations must be a whole number of at least 0.");
      if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw pfail("MATLAB:validators:mustBeLessThanOrEqual", "seed must be a whole number from 0 to 4294967295.");
      if (typeof targetSD !== "number") throw pfail("patworks:validation:Limit", "TargetSD must be NaN (none) or a positive finite SD.");
      const costs = Array.from(cost ?? []);
      if (costs.length !== 2 || !costs.every((c) => typeof c === "number")) throw pfail("patworks:validation:Cost", "Cost must be [NaN NaN] or two positive finite costs [preparation scan].");
      if (typeof maxMemoryMB !== "number" || !Number.isFinite(maxMemoryMB) || maxMemoryMB <= 0) throw pfail("MATLAB:validators:mustBePositive", "maxMemoryMB must be a positive number.");
      if (typeof baselineCondition !== "string") throw pfail("MATLAB:validators:mustBeText", "baselineCondition must be a condition name.");
      checkConfidence(confidence);
      const scans = positiveWholeList(options.scansPerResult ?? [1, 2, 4, 8], "scansPerResult");
      const preps = positiveWholeList(options.preparationsPerResult ?? [1], "preparationsPerResult");
      // Spectra (as alignStudy).
      let spectra;
      let dataset = null;
      if (X instanceof Dataset) {
        dataset = X;
        spectra = { X: X.X, rows: X.rows, cols: X.cols, axis: Float64Array.from(X.axis), axisName: X.axisName ?? "Variable", axisUnits: X.axisUnit ?? "" };
      } else {
        let m;
        try {
          m = matrixInput(X, "X");
        } catch {
          throw pfail("patworks:validation:Input", "X must be a real numeric matrix (scans in rows) or a Dataset.");
        }
        spectra = { ...m, axis: Float64Array.from({ length: m.cols }, (_, j) => j + 1), axisName: "Variable", axisUnits: "" };
      }
      const n = spectra.rows;
      const p = spectra.cols;
      if (n < 2 || p < 1) throw pfail("patworks:validation:Input", "Supply at least two scans and one spectral variable.");
      if (options.axis !== undefined && options.axis !== null) {
        const axis = Array.from(options.axis ?? []);
        if (axis.length !== p || !axis.every((v) => typeof v === "number" && Number.isFinite(v))) throw pfail("patworks:validation:AxisMismatch", `Axis must hold one finite value per spectral variable (${p}).`);
        spectra.axis = Float64Array.from(axis);
      }
      if (options.axisName) spectra.axisName = options.axisName;
      if (options.axisUnits) spectra.axisUnits = options.axisUnits;
      const own = study === undefined || study === null;
      const given = own ? dataset && ownStudy(dataset) : studyColumns(study);
      if (!given) throw pfail("patworks:validation:Input", `Supply a study table with one row per scan${dataset ? ", or a dataset with columns about its samples (withSamples())" : ""}.`);
      let { columns, rows: height } = given;
      // ColumnMap.
      const mapping = options.columnMap ?? {};
      if (typeof mapping !== "object" || Array.isArray(mapping)) throw pfail("patworks:validation:Mapping", `Use canonical study field names in ColumnMap (${STUDY_FIELDS.join(", ")}).`);
      const canonical = Object.keys(mapping);
      if (canonical.length) {
        if (!canonical.every((c) => STUDY_FIELDS.includes(c))) throw pfail("patworks:validation:Mapping", `Use canonical study field names in ColumnMap (${STUDY_FIELDS.join(", ")}).`);
        const original = Object.values(mapping);
        if (new Set(original).size !== original.length || !original.every((o) => typeof o === "string" && o in columns)) throw pfail("patworks:validation:Mapping", "Each mapped source column must exist and be unique.");
        const renamed = { ...columns };
        original.forEach((o) => delete renamed[o]);
        const twice = canonical.find((c) => c in renamed && !(own && c === "ScanID"));
        if (twice) throw pfail("patworks:validation:Mapping", `With this columnMap the study has two columns ${twice}: rename the one that is not meant.`);
        canonical.forEach((c, k) => (renamed[c] = columns[original[k]]));
        columns = renamed;
      }
      let alignment = own ? "columns of the dataset (ScanID = SampleID)" : "row order";
      if (dataset && !own && "ScanID" in columns) {
        const keys = studyIdentifiers(columns.ScanID, "ScanID", false);
        const ids = dataset.ids.map(String);
        const where = new Map(keys.map((k, i) => [k, i]));
        const found = ids.filter((id) => where.has(id)).length;
        if (where.size !== keys.length || height !== n || found !== n) {
          throw pfail("patworks:validation:ScanAlignment", `Each SampleID of X must match exactly one study ScanID (${n} scans, ${height} study rows, ${found} matched).`);
        }
        const order = ids.map((id) => where.get(id));
        columns = Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, order.map((i) => (k === "AcquisitionOrder" ? (orders.get(v) ?? v) : v)[i])]));
        alignment = "joined on ScanID = SampleID";
      }
      if (height !== n) throw pfail("patworks:validation:ScanAlignment", `The study has ${height} rows for ${n} scans; supply one row per scan.`);
      if (!("Material" in columns)) {
        if ("Level" in columns) columns.Material = columns.Level;
        else throw pfail("patworks:validation:Material", `Supply a Material column: only scans of a common material are contrasted. The columns are ${Object.keys(columns).slice(0, 15).join(", ") || "none"}; one of another name is given by columnMap: { Material: "its name" }.`);
      }
      const factors = {};
      for (const f of PRECISION_FACTORS) if (f in columns) factors[f] = studyIdentifiers(columns[f], f, true);
      const scanId = "ScanID" in columns ? studyIdentifiers(columns.ScanID, "ScanID", false) : Array.from({ length: n }, (_, i) => String(i + 1));
      if (new Set(scanId).size !== n) throw pfail("patworks:validation:ScanID", "Each physical observation requires a unique ScanID.");
      const condition = "Condition" in columns ? studyIdentifiers(columns.Condition, "Condition", false) : new Array(n).fill("all");
      const material = studyIdentifiers(columns.Material, "Material", true);
      const order = "AcquisitionOrder" in columns ? acquisitionOrder(orders.get(columns.AcquisitionOrder) ?? columns.AcquisitionOrder) : Array.from({ length: n }, (_, i) => i + 1);
      const exclusion = "ExclusionReason" in columns ? columns.ExclusionReason.map((r) => (r === null || r === undefined ? "" : String(r).trim())) : new Array(n).fill("");
      const studyJSON = engineJSON({
        material,
        scanId,
        condition,
        factors,
        order: order.map((v) => (Number.isFinite(v) ? v : null)),
        exclusion,
        alignment,
        orderBasis: "AcquisitionOrder" in columns ? "AcquisitionOrder" : "row order",
      });
      // Option checks first, as PATworks (NumSimulations, TargetSD, Cost), then the model.
      if (numSimulations === 1) throw pfail("patworks:validation:Simulations", "Use zero for point estimates or at least two bootstrap draws.");
      if (!Number.isNaN(targetSD) && !(Number.isFinite(targetSD) && targetSD > 0)) throw pfail("patworks:validation:Limit", "TargetSD must be NaN (none) or a positive finite SD.");
      if (!(costs.every(Number.isNaN) || costs.every((c) => Number.isFinite(c) && c > 0))) throw pfail("patworks:validation:Cost", "Cost must be [NaN NaN] or two positive finite costs [preparation scan].");
      const model = options.model ?? null;
      let kind = "none";
      let values = new Float64Array(0);
      let q = 0;
      let modelText = "";
      if (model !== null) {
        if (typeof model.predict === "function") {
          if (("model" in model && !model.model) || ("handle" in model && !model.handle)) throw pfail("patworks:validation:Model", "Model must be a fitted model or Pipeline with predict, or a coefficient matrix.");
          const used = Array.from(precisionCall("PRECISION_FAILED", () => xengine().spectralPrecisionUsed(spectra.X, n, p, studyJSON)));
          const keep = used.flatMap((u, i) => (u ? [i] : []));
          if (keep.length) {
            const input = dataset
              ? dataset.take(keep)
              : new Dataset({
                  name: "scans",
                  axis: Float64Array.from(options.axis ?? model.axis ?? spectra.axis),
                  axisName: spectra.axisName,
                  axisUnit: model.axisUnit ?? spectra.axisUnits,
                  responseName: "",
                  responseUnit: "",
                  X: Float64Array.from(keep.flatMap((i) => Array.from(spectra.X.subarray(i * p, (i + 1) * p)))),
                  y: new Float64Array(keep.length).fill(NaN),
                  ids: keep.map((i) => String(i + 1)),
                  roles: new Array(keep.length).fill("test"),
                  sourceRows: keep,
                  source: {},
                });
            let out;
            try {
              out = await model.predict(input);
            } catch (error) {
              throw pfail("patworks:validation:Model", `The model could not predict the study scans: ${error?.message ?? error}`);
            }
            values = Float64Array.from(out?.values ?? out ?? []);
            q = values.length / keep.length;
            if (!Number.isInteger(q) || q < 1 || !values.every(Number.isFinite)) throw pfail("patworks:validation:Model", "The model must return one finite prediction row per scan.");
          } else {
            q = 1;
          }
          kind = "predictions";
          modelText = model.constructor?.name ?? "model";
        } else {
          let m;
          if (ArrayBuffer.isView(model) || (Array.isArray(model) && model.every((v) => typeof v === "number"))) m = { X: Float64Array.from(model), rows: model.length, cols: 1 };
          else {
            try {
              m = matrixInput(model, "model");
            } catch {
              throw pfail("patworks:validation:Model", "Model must be a fitted model or Pipeline with predict, or a coefficient matrix.");
            }
          }
          if (m.rows !== p || m.cols < 1 || !m.X.every(Number.isFinite)) throw pfail("patworks:validation:Model", `Coefficients must be a finite p-by-q matrix (p = ${p}).`);
          kind = "coefficients";
          values = m.X;
          q = m.cols;
        }
      }
      const responseNames = options.responseNames === undefined ? (several?.names ?? []) : typeof options.responseNames === "string" ? [options.responseNames] : Array.from(options.responseNames);
      const request = engineJSON({
        scansPerResult: scans,
        preparationsPerResult: preps,
        scope,
        targetSD: Number.isNaN(targetSD) ? null : targetSD,
        cost: costs.map((c) => (Number.isNaN(c) ? null : c)),
        baselineCondition,
        numSimulations,
        seed,
        confidence,
        spectralIntervals,
        byMaterial,
        responseNames,
        responseUnits,
        units,
        axis: Array.from(spectra.axis),
        axisName: spectra.axisName,
        axisUnits: spectra.axisUnits,
      });
      const text = precisionCall("PRECISION_FAILED", () => xengine().assessSpectralPrecision(spectra.X, n, p, studyJSON, kind, values, q, request));
      const result = validationJSON(text);
      if (modelText) result.options.model = modelText;
      result.options.maxMemoryMB = maxMemoryMB;
      result.options.columnMap = { ...mapping };
      if (dataset) result.observations.forEach((o) => (o.sampleId = dataset.ids[o.originalRow]));
      return result;
    };
    return viaCopies(run, this, args);
  }

  // ------------------------------------------------------------ paired model comparison

  const PAIRED_OPTIONS = ["modelNames", "responseNames", "specimenIds", "batches", "weights", "numBootstraps", "bootstrapUnit", "confidence", "seed"];

  /** Distinct nonempty names (PATworks' distinctNames). */
  function distinctNames(value, count, kind) {
    const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
    if (!list || list.length !== count || list.some((v) => typeof v !== "string" || !v.trim()) || new Set(list).size !== count) {
      throw uncertaintyError("patworks:metrics:PairNames", `Supply ${count} distinct nonempty names for the ${kind}.`);
    }
    return list.slice();
  }

  /**
   * The held-out evidence of one model: a crossValidate or nestedValidate
   * result ({ foldIds, predictions }, or of a design that is no more than its
   * splits { splits, pooledPredictions }), or predictions ({ ids, values }).
   * `ids` and `rows` are of its samples, `sampleAt` and `splitAt` of each
   * prediction, which `matrix` holds in the same order.
   */
  const isValidationResult = (input) => Boolean(input && typeof input === "object" && Array.isArray(input.foldIds) && input.predictions && Array.isArray(input.predictions.ids));
  const isDesignResult = (input) => Boolean(input && typeof input === "object" && !Array.isArray(input.foldIds) && Array.isArray(input.splits) && input.pooledPredictions && Array.isArray(input.pooledSampleIndices) && Array.isArray(input.testCounts));
  const none = (v) => v === null || v === undefined || Number.isNaN(v);
  const alike = (a, b) => a.length === b.length && a.every((v, k) => v === b[k] || (none(v) && none(b[k])));
  const ascending = (rows) => [...rows].sort((x, y) => x - y);

  /** PATworks' checks of a run that keeps its splits: the pooled predictions, their rows, those of each split and those by row agree. Returns the splits. */
  function checkPooled({ splits: given, testCounts, pooledSampleIndices: pooledRows, pooledPredictions, splitPredictions, predictions }, dataset, what, others = "it was made on other rows than those of the dataset, or on these in another order. Run both on this dataset.") {
    const apart = (text) => uncertaintyError("patworks:metrics:PairAlignment", `${what}: ${text}`);
    const { ids, values } = pooledPredictions;
    if ((testCounts && testCounts.length !== dataset.rows) || ids.length !== pooledRows.length || !pooledRows.every((row, k) => dataset.ids[row] === ids[k])) throw apart(others);
    const splits = given && checkedSplits(given, dataset.rows);
    if (splits) {
      const counts = new Array(dataset.rows).fill(0);
      const tested = splits.flatMap((split) => split.testIndices);
      for (const row of tested) counts[row]++;
      if (!alike(counts, testCounts) || !alike(tested, pooledRows)) throw apart("the rows of its predictions are not the test rows of its splits.");
    }
    if (splitPredictions && !alike(splitPredictions.flatMap((part) => Array.from(part.values)), Array.from(values))) throw apart("the pooled predictions and those of each split disagree.");
    if (predictions?.values) {
      const cols = values.length / ids.length;
      if (predictions.values.length !== values.length || !alike(pooledRows.flatMap((row) => Array.from(predictions.values.slice(row * cols, (row + 1) * cols))), Array.from(values))) throw apart("the pooled predictions and those by row disagree.");
    }
    return splits;
  }

  function pairedEvidence(input, dataset, position, what) {
    const design = isDesignResult(input);
    const validation = design || isValidationResult(input);
    const predictions = design ? input.pooledPredictions : validation ? input.predictions : input;
    if (!predictions || typeof predictions !== "object" || !Array.isArray(predictions.ids) || !predictions.values || typeof predictions.values.length !== "number" || ("labels" in predictions && !("values" in predictions))) {
      if (predictions?.labels) throw uncertaintyError("patworks:metrics:PairEvidence", `${what} holds labels: compare classifiers with pairedClassifierComparison().`);
      if (input?.isPartition === false) throw uncertaintyError("patworks:metrics:PairEvidence", `${what} is the result of a list of splits without its held-out predictions together (pooledPredictions), which crossValidate() and nestedValidate() give.`);
      throw uncertaintyError("patworks:metrics:PairEvidence", `${what} must be a crossValidate or nestedValidate result, or predictions { ids, values }.`);
    }
    const ids = predictions.ids;
    const names = predictions.responseNames?.length > 1 ? predictions.responseNames : undefined;
    const cols = names?.length ?? 1;
    if (!ids.length || predictions.values.length !== ids.length * cols || (validation && !design && input.foldIds.length !== ids.length)) {
      throw uncertaintyError("patworks:metrics:PairEvidence", `${what}: every prediction needs an id${validation ? " and a fold" : ""}.`);
    }
    const splits = design ? checkPooled(input, dataset, what) : null;
    if (!design && new Set(ids).size !== ids.length) throw uncertaintyError("patworks:metrics:PairIdentity", `${what}: SampleID must uniquely identify every original scan.`);
    const rows = ids.map((id) => {
      if (!position.has(id)) throw uncertaintyError("patworks:metrics:PairIdentity", `${what}: "${id}" is not a row of the dataset.`);
      return position.get(id);
    });
    const values = Float64Array.from(predictions.values, (v) => (v === null || v === undefined ? NaN : v));
    if (values.some((v) => v === Infinity || v === -Infinity) || Array.from(predictions.values).some((v) => v !== null && v !== undefined && typeof v !== "number")) {
      throw uncertaintyError("patworks:metrics:PairEvidence", "Use a dense real response matrix with finite values or NaNs.");
    }
    const matrix = { values, rows: ids.length, cols, names, own: names ? undefined : predictions.responseName };
    if (design) {
      const splitAt = splits.flatMap(({ testIndices }, f) => testIndices.map(() => f));
      return { validation, ids: dataset.ids, rows: [...dataset.ids.keys()], sampleAt: rows, splitAt, splits, testCounts: input.testCounts, matrix };
    }
    let splitAt = ids.map(() => 0);
    let named = null;
    if (validation) {
      // (Its rows are those of the data it was made on, which may be a part of the dataset or in another order: the ids tell.)
      if (input.pooledPredictions?.values && Array.isArray(input.pooledSampleIndices)) checkPooled({ ...input, splits: null }, { rows: ids.length, ids }, what, "the pooled predictions are of other samples than those by row.");
      if (Array.isArray(input.splits) && input.splits.length === new Set(input.foldIds).size) named = input.splits;
      splitAt = input.foldIds.map((f) => {
        if (!Number.isInteger(f) || f < 0) throw uncertaintyError("patworks:metrics:PairEvidence", `${what}: fold ids must be whole numbers from 0.`);
        return f;
      });
    }
    return { validation, ids, rows, sampleAt: [...ids.keys()], splitAt, splits: null, named, testCounts: ids.map(() => 1), matrix };
  }

  /** Which split of `a` each split of `b` is (PATworks' matchSplits), by their rows in the dataset: the test rows with repeat and fold, and where these say it of several, the training and gap rows too. */
  function matchSplits(a, b) {
    const apart = (text) => uncertaintyError("patworks:metrics:PairSplits", text);
    // A run on folds: its training rows are the others, and what its folds are called says nothing.
    const listed = ({ splits, splitAt, sampleAt, rows }) => {
      if (splits) return splits.map(({ trainIndices, testIndices, gapIndices = [], repeat, fold }) => ({ test: ascending(testIndices), train: ascending(trainIndices), gap: ascending(gapIndices), repeat, fold }));
      const tests = [];
      splitAt.forEach((f, k) => (tests[f] ??= []).push(rows[sampleAt[k]]));
      return Array.from(tests, (test) => {
        if (!test) throw apart("The number of splits differs (or a split holds out nothing).");
        const held = new Set(test);
        return { test: ascending(test), train: a.splits || b.splits ? ascending(rows.filter((row) => !held.has(row))) : [], gap: [] };
      });
    };
    const [left, right] = [a, b].map(listed);
    const names = a.splits && b.splits ? ["repeat", "fold"] : [];
    const has = (splits, name) => splits.some((split) => split[name] !== undefined);
    if (left.length !== right.length || names.some((name) => has(left, name) !== has(right, name))) throw apart("The number of splits differs, or only one of the two runs numbers its repeats and folds.");
    let keys = [left, right].map((splits) => splits.map((split) => [split.test.join(","), ...names.map((name) => split[name] ?? "")].join("|")));
    const history = ({ train, gap }) => `${train.join(",")}|${gap.join(",")}`;
    if (keys.some((list) => new Set(list).size !== list.length)) keys = [left, right].map((splits, m) => splits.map((split, f) => `${keys[m][f]}|${history(split)}`));
    const at = new Map(keys[0].map((key, f) => [key, f]));
    const map = keys[1].map((key) => at.get(key));
    if (at.size !== left.length || map.includes(undefined) || new Set(map).size !== map.length) {
      throw apart("Outer splits differ or are ambiguous: the two runs held out different samples together, or a split is there twice. Repeated identical splits need distinct repeat and fold numbers, as makeSplits() gives them.");
    }
    map.forEach((f, k) => {
      if (history(left[f]) !== history(right[k])) throw apart(`Split ${f + 1} of a and split ${k + 1} of b test the same rows, but were trained on others, or left other rows out between (gapIndices).`);
    });
    return map;
  }

  /**
   * Port of patworks.metrics.pairedModelComparison: two models' held-out
   * predictions of the same samples, paired sample by sample and split by
   * split, with both models' RMSE, MAE, bias (prediction minus reference),
   * SEP, Syx and slope and the differences B - A (negative DeltaRMSE and
   * DeltaMAE favour B). Comparing two separately computed RMSECVs ignores
   * that both were measured on the same samples.
   *
   * `dataset` holds the reference values (matched by row id); `a` (baseline)
   * and `b` (candidate) are both crossValidate or nestedValidate results on
   * the same folds or splits (repeats, hold-outs, time windows: the same
   * test, training and gap rows, in any order), or both predictions { ids,
   * values } (an independent test set; any row order). Several responses are matched by
   * name, and each is compared by itself. options:
   *   modelNames     two names (default ["Baseline", "Candidate"])
   *   responseNames  one name for each response (default those of the dataset
   *                  when it has several, else ["Response 1"])
   *   specimenIds    the physical specimen of each dataset row (or true: the
   *                  dataset's groups): adds bySpecimen
   *   batches        the batch of each dataset row (or true): adds byBatch
   *   weights        one nonnegative weight per dataset row
   *   numBootstraps  cluster-bootstrap draws for intervals of the
   *                  differences (default 0: none)
   *   bootstrapUnit  "specimen" or "batch": the independent unit resampled
   *                  (required with numBootstraps)
   *   confidence     interval level (0.95)
   *   seed           of MATLAB's mt19937ar stream (2300): PATworks' draws
   * Returns summary (one row for each response), bySpecimen, byBatch, intervals
   * (DeltaRMSE, DeltaMAE, DeltaBias with percentile limits), appearances (every
   * paired prediction), all with their response, and coverage (every sample with
   * its number of appearances: 0 where no split tested it, several with
   * repeats). split and candidateSplit count from 1; repeat and foldInRepeat
   * are those of the splits. The intervals are conditional on these two
   * fitted models. Where samples were tested several times and no intervals
   * were asked for, `warnings` says so.
   */
  function pairedModelComparison(...args) {
    const run = async (dataset, a, b, options = {}) => {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "pairedModelComparison needs the dataset with the reference values first: (dataset, a, b, options).");
      const o = workflowOptions("pairedModelComparison", options, PAIRED_OPTIONS);
      const position = new Map(dataset.ids.map((id, i) => [id, i]));
      if ((isValidationResult(a) || isDesignResult(a)) !== (isValidationResult(b) || isDesignResult(b))) throw uncertaintyError("patworks:metrics:PairEvidence", "Supply two validation results or two sets of external predictions.");
      const A = pairedEvidence(a, dataset, position, "a");
      const B = pairedEvidence(b, dataset, position, "b");
      const q = dataset.responseNames.length;
      const names = distinctNames(o.responseNames ?? (q > 1 ? [...dataset.responseNames] : ["Response 1"]), q, "responses");
      // The columns of both in the order of the dataset's responses.
      const inputs = { dataset: { values: dataset.Y, rows: dataset.rows, cols: q, ...(q > 1 ? { names: dataset.responseNames } : { own: dataset.responseName }) }, ...Object.fromEntries([["a", A], ["b", B]].map(([what, { validation, matrix }]) => [validation ? `${what}.predictions` : what, matrix])) };
      const [observed, valuesA, valuesB] = alignedResponses(inputs).map((m, k) => {
        if (m.cols !== q) throw uncertaintyError("patworks:metrics:PairEvidence", `${"ab"[k - 1]} has ${m.cols} responses, and the dataset ${q}.`);
        return m.values;
      });
      const models = distinctNames(o.modelNames ?? ["Baseline", "Candidate"], 2, "models");
      const numBootstraps = wholeNumber(o.numBootstraps ?? 0, "numBootstraps", 0, Number.MAX_SAFE_INTEGER);
      const unit = oneOf(o.bootstrapUnit ?? "", "bootstrapUnit", ["", "specimen", "batch"]);
      const confidence = probability(o.confidence ?? 0.95, "confidence");
      const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
      const specimens = o.specimenIds === undefined ? null : rowLabels(o.specimenIds, dataset, dataset.rows, "specimenIds", "patworks:metrics:PairIdentity");
      const batches = o.batches === undefined ? null : rowLabels(o.batches, dataset, dataset.rows, "batches", "patworks:metrics:PairIdentity");
      let weights = null;
      if (o.weights !== undefined) {
        const w = o.weights;
        if (!w || typeof w.length !== "number" || w.length !== dataset.rows || !Array.from(w).every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
          throw uncertaintyError("patworks:metrics:PairAlignment", `Expected one finite nonnegative weight per row of the dataset (${dataset.rows}).`);
        }
        weights = Float64Array.from(w);
      }

      // matchSamples: the same original samples.
      const bRowOfA = new Map(B.ids.map((id, k) => [id, k]));
      if (A.ids.length !== B.ids.length || !A.ids.every((id) => bRowOfA.has(id))) {
        throw uncertaintyError("patworks:metrics:PairIdentity", "Both runs must identify the same original samples.");
      }
      // Appearances: split by split, the samples of a split in A's order; B's of the same split and sample.
      const splitInA = A.validation ? matchSplits(A, B) : [0];
      const placeInB = new Map(B.splitAt.map((f, k) => [splitInA[f] * dataset.rows + B.rows[B.sampleAt[k]], k]));
      const bySplit = [];
      A.splitAt.forEach((f, k) => (bySplit[f] ??= []).push(k));
      const order = bySplit.flat();
      const called = A.splits ?? A.named; // (its repeats and folds)
      const numbered = Object.entries({ repeat: "repeat", foldInRepeat: "fold" }).filter(([, name]) => called?.some((split) => split[name] !== undefined));
      const entriesOf = (response, j) => order.map((k) => {
        const sample = A.sampleAt[k];
        const id = A.ids[sample];
        const row = A.rows[sample];
        const kb = placeInB.get(A.splitAt[k] * dataset.rows + row);
        const weight = weights ? weights[row] : 1;
        const reference = observed[row * q + j];
        const predictionA = valuesA[k * q + j];
        const predictionB = valuesB[kb * q + j];
        return {
          id,
          ...(specimens ? { specimenId: specimens[row] } : {}),
          ...(batches ? { batch: batches[row] } : {}),
          rowA: sample,
          rowB: B.sampleAt[kb],
          split: A.splitAt[k] + 1,
          candidateSplit: B.splitAt[kb] + 1,
          ...Object.fromEntries(numbered.map(([key, name]) => [key, called[A.splitAt[k]][name]])),
          response,
          observed: reference,
          predictionA,
          predictionB,
          weight,
          included: Number.isFinite(reference) && Number.isFinite(predictionA) && Number.isFinite(predictionB) && weight > 0,
        };
      });
      const coverage = A.ids.map((id, k) => ({
        id,
        ...(specimens ? { specimenId: specimens[A.rows[k]] } : {}),
        ...(batches ? { batch: batches[A.rows[k]] } : {}),
        rowA: k,
        rowB: bRowOfA.get(id),
        testAppearances: A.testCounts[k],
      }));
      const again = A.testCounts.filter((count) => count > 1).length;
      const warnings = again && !numBootstraps ? [`${again} of the ${A.ids.length} samples were tested more than once: the ${order.length} pairs are of ${A.testCounts.filter(Boolean).length} samples (uniqueSamples), and predictions of one sample are not independent. For an interval give { numBootstraps: 1000, bootstrapUnit: "specimen"${specimens ? "" : ", specimenIds: dataset.ids"} }, which draws a ${specimens ? "specimen" : "sample"} with all its predictions.`] : [];

      await extras();
      // Every response by itself: the same draws for each, as PATworks' (one stream, the same seed).
      const responses = names.map((response, j) => {
        const entries = entriesOf(response, j);
        const engineArgs = [
          Uint32Array.from(entries, (e) => e.rowA),
          Float64Array.from(entries, (e) => e.observed),
          Float64Array.from(entries, (e) => e.predictionA),
          Float64Array.from(entries, (e) => e.predictionB),
          Float64Array.from(entries, (e) => e.weight),
        ];
        return { response, entries, engineArgs };
      });
      const summarize = (field) => responses.flatMap(({ response, entries, engineArgs }) => {
        const labels = field ? entries.map((e) => e[field]) : entries.map(() => "");
        const codes = stableCodes(labels);
        const distinct = [...new Set(labels)];
        let out;
        try {
          out = xengine().pairedSummary(...engineArgs, codes, distinct.length);
        } catch (error) {
          throw uncertaintyFailure(error, "COMPARISON_FAILED");
        }
        return distinct.map((label, g) => {
          const v = out.subarray(g * 18, (g + 1) * 18);
          return {
            ...(field ? { [field]: label } : {}),
            response,
            appearances: v[0],
            uniqueSamples: v[1],
            pairs: v[2],
            missingPairs: v[3],
            zeroWeightPairs: v[4],
            weightSum: v[5],
            rmseA: v[6],
            rmseB: v[7],
            deltaRMSE: v[7] - v[6],
            maeA: v[8],
            maeB: v[9],
            deltaMAE: v[9] - v[8],
            biasA: v[10],
            biasB: v[11],
            deltaBias: v[11] - v[10],
            sepA: v[12],
            sepB: v[13],
            deltaSEP: v[13] - v[12],
            syxA: v[14],
            syxB: v[15],
            deltaSyx: v[15] - v[14],
            slopeA: v[16],
            slopeB: v[17],
          };
        });
      });
      const summary = summarize(null);
      let intervals = [];
      if (numBootstraps > 0 || unit !== "") {
        if (numBootstraps < 2 || unit === "") throw uncertaintyError("patworks:metrics:PairBootstrap", "Specify at least two draws and an independent bootstrapUnit.");
        const field = unit === "batch" ? "batch" : "specimenId";
        if (!(unit === "batch" ? batches : specimens)) throw uncertaintyError("patworks:metrics:PairBootstrap", `Supply ${unit === "batch" ? "batches" : "specimenIds"} for clustered intervals.`);
        const { codes, count } = sortedCodes(responses[0].entries.map((e) => e[field]));
        if (count < 2) throw uncertaintyError("patworks:metrics:PairBootstrap", "At least two tested independent units are required.");
        const limits = responses.map(({ response, engineArgs }, j) => {
          const s = summary[j];
          const estimates = [s.deltaRMSE, s.deltaMAE, s.deltaBias];
          let out;
          try {
            out = xengine().pairedIntervals(...engineArgs, codes, count, numBootstraps, confidence, seed, Float64Array.from(estimates));
          } catch (error) {
            throw uncertaintyFailure(error, "COMPARISON_FAILED");
          }
          return (metric, m) => ({ response, metric, estimate: estimates[m], lower: out[4 * m], upper: out[4 * m + 1], clusters: out[4 * m + 2], validReplicates: out[4 * m + 3] });
        });
        intervals = ["DeltaRMSE", "DeltaMAE", "DeltaBias"].flatMap((metric, m) => limits.map((of) => of(metric, m)));
      }
      return {
        modelNames: models,
        responseNames: names,
        source: A.validation ? "cross-validation" : "external predictions",
        identity: "SampleID",
        coverage,
        appearances: responses.flatMap(({ entries }) => entries),
        summary,
        bySpecimen: specimens ? summarize("specimenId") : [],
        byBatch: batches ? summarize("batch") : [],
        intervals,
        numBootstraps,
        bootstrapUnit: unit,
        confidence,
        seed,
        ...(warnings.length ? { warnings } : {}),
      };
    };
    return viaCopies(run, this, args);
  }

  // A spectra argument: a Dataset, { X, rows, cols } or an array of rows.
  function spectraArgument(value, name) {
    if (value instanceof Dataset) {
      requireFinite(value);
      return { X: value.X, rows: value.rows, cols: value.cols, ids: value.ids.slice(), axis: value.axis };
    }
    const m = matrixInput(value, name);
    if (!m.X.every(Number.isFinite)) throw new PatworksError("NON_FINITE", `${name} must hold finite numbers only.`);
    if (!m.rows || !m.cols) throw new PatworksError("EMPTY", `${name} is empty.`);
    return { ...m, ids: null, axis: null };
  }

  // ---- spectralDistance

  const DISTANCE_METHODS = ["euclidean", "manhattan", "cosine", "correlation", "spectral-angle", "mahalanobis"];

  /**
   * Distances between every pair of spectra in two sets
   * (patworks.metrics.spectralDistance): distances[i][j] compares row i of
   * `X` with row j of `Y` (Datasets, { X, rows, cols } or arrays of rows, on
   * the same variables). method: "euclidean" (default), "manhattan",
   * "cosine" (1 - cosine similarity), "correlation" (1 - Pearson r across
   * the variables), "spectral-angle" (radians) or "mahalanobis" (the sample
   * covariance of `calibration` spectra, plus `regularization` times its
   * largest eigenvalue on every eigenvalue). An all-zero (for correlation:
   * flat) spectrum has no direction: its row or column is NaN and listed in
   * undefinedSamples / undefinedReferences.
   *
   * Returns { method, distances (n arrays of m), sampleIds, referenceIds
   * (null for plain matrices), undefinedSamples, undefinedReferences,
   * calibrationRows, calibrationRank, regularization }.
   */
  function spectralDistance(...args) {
    const run = async (X, Y, options = {}) => {
      onlyOptions("spectralDistance()", options, ["method", "calibration", "regularization"]);
      const { method = "euclidean", regularization = 0 } = options;
      if (!DISTANCE_METHODS.includes(method)) throw vfail("MATLAB:validators:mustBeMember", `method must be one of ${DISTANCE_METHODS.join(", ")}; got ${shown(method)}.`);
      if (typeof regularization !== "number" || !Number.isFinite(regularization) || regularization < 0) {
        throw vfail("MATLAB:validators:mustBeNonnegative", `regularization must be a finite number of at least 0; got ${shown(regularization)}.`);
      }
      const a = spectraArgument(X, "X");
      const b = spectraArgument(Y, "Y");
      if (a.cols !== b.cols) throw vfail("patworks:metrics:DistanceWidth", "X and Y must contain the same spectral bands in the same order.");
      if (a.axis && b.axis && !sameAxis(a.axis, b.axis)) throw new PatworksError("AXIS_MISMATCH", "X and Y are on different axes: compare spectra on the same variables.");
      const c = options.calibration === undefined || options.calibration === null ? null : spectraArgument(options.calibration, "calibration");
      if (c && a.axis && c.axis && !sameAxis(a.axis, c.axis)) throw new PatworksError("AXIS_MISMATCH", "calibration is on another axis than X and Y.");
      if (c && c.cols !== a.cols) throw vfail("patworks:metrics:DistanceCalibration", "Calibration must have at least two rows and the same spectral width.");
      return unpack(
        validationCall("DISTANCE_FAILED", () => xengine().spectralDistance(a.X, a.rows, b.X, b.rows, a.cols, method, c?.X ?? new Float64Array(0), c?.rows ?? 0, regularization)),
        (v, codes, text) => {
          const meta = JSON.parse(text);
          return {
            method,
            distances: rowsOf2(v, a.rows, b.rows),
            sampleIds: a.ids,
            referenceIds: b.ids,
            undefinedSamples: Array.from(codes.subarray(0, a.rows), Boolean),
            undefinedReferences: Array.from(codes.subarray(a.rows), Boolean),
            calibrationRows: meta.calibrationRows,
            calibrationRank: meta.calibrationRank,
            regularization,
          };
        },
      );
    };
    return viaExtras(run, this, args);
  }

  // ---- detectionPerformance

  // PATworks textColumn: labels as text; numbers as "%.17g".
  function detectionLabels(value, name, n) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") value = [value];
    if (!value || typeof value.length !== "number") throw vfail("patworks:metrics:DetectionIdentity", `${name} must be a vector of labels.`);
    const list = Array.from(value, (v) => {
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw vfail("patworks:metrics:DetectionIdentity", `${name} contains a missing label.`);
        return sprintfG(v, 17);
      }
      if (typeof v === "boolean") return String(v);
      if (typeof v !== "string" || v.trim() === "") throw vfail("patworks:metrics:DetectionIdentity", `${name} contains a missing label.`);
      return v;
    });
    if (n !== undefined && list.length !== 1 && list.length !== n) throw vfail("patworks:metrics:DetectionIdentity", `Supply one ${name === "cohort" ? "cohort" : "label"} per observation.`);
    return list;
  }

  function binaryColumn(value, n, name) {
    const list = value && typeof value.length === "number" ? Array.from(value) : null;
    if (!list || list.length !== n || !list.every((v) => v === true || v === false || v === 0 || v === 1)) {
      throw vfail("patworks:metrics:DetectionLabels", `${name} must contain one logical or 0/1 value per row.`);
    }
    return Uint8Array.from(list, (v) => (v ? 1 : 0));
  }

  /**
   * Choose a detection threshold for a continuous score (larger = more
   * likely positive) and report sensitivity and specificity
   * (patworks.metrics.detectionPerformance). By default the threshold
   * maximises Youden's J on the `calibrationCohort` (ties: the highest
   * threshold); `maxFalsePositiveRate` takes the highest sensitivity whose
   * calibration false-positive rate is at most the cap; `threshold` fixes it.
   * score >= threshold is positive; the rule is applied unchanged to every
   * cohort. Options: cohort (one label per row, or one for all; default
   * "calibration"), calibrationCohort, threshold, maxFalsePositiveRate,
   * specimenIds (adds specimen-level results: a specimen's score is its
   * largest callable score, it is positive if any row is),
   * calibrationUnit ("row" or "specimen"), noCall (rows without a call; their
   * score may be NaN), originalRows (kept in rows; unique within a cohort).
   *
   * Returns { threshold, selectionMethod ("youden",
   * "max-sensitivity-at-fpr", "fixed"), calibrationCohort, calibrationUnit,
   * maxFalsePositiveRate, summary (per unit and cohort: tp, fp, tn, fn,
   * sensitivity, specificity, precision, coverage, detectedPerPositive,
   * falseAlarmsPerBlank, rocArea, averagePrecision, ...), rows, specimens
   * (or null), curves (per unit and cohort: points { threshold, truePositive,
   * falsePositive, recall, falsePositiveRate, precision }, rocArea,
   * averagePrecision) }.
   */
  function detectionPerformance(...args) {
    const run = async (isPositive, scores, options = {}) => {
      onlyOptions("detectionPerformance()", options, ["cohort", "calibrationCohort", "threshold", "maxFalsePositiveRate", "calibrationUnit", "specimenIds", "noCall", "originalRows"]);
      const { calibrationCohort = "calibration", calibrationUnit = "row", threshold, maxFalsePositiveRate } = options;
      if (!scores || typeof scores.length !== "number" || !scores.length || !Array.from(scores).every((s) => typeof s === "number")) {
        throw vfail("patworks:metrics:DetectionScores", "Supply one continuous score per observation.");
      }
      const values = Float64Array.from(scores);
      const n = values.length;
      const truth = binaryColumn(isPositive, n, "isPositive");
      const noCall = options.noCall === undefined ? new Uint8Array(n) : binaryColumn(options.noCall, n, "noCall");
      if (calibrationUnit !== "row" && calibrationUnit !== "specimen") throw vfail("MATLAB:validators:mustBeMember", `calibrationUnit must be "row" or "specimen"; got ${shown(calibrationUnit)}.`);
      if (typeof calibrationCohort !== "string") throw vfail("MATLAB:validators:mustBeText", "calibrationCohort must be a cohort name.");
      if (threshold !== undefined && (typeof threshold !== "number" || Number.isNaN(threshold))) throw vfail("MATLAB:expectedNonNaN", "threshold must be a number (+Infinity calls nothing positive).");
      if (maxFalsePositiveRate !== undefined && !(typeof maxFalsePositiveRate === "number" && maxFalsePositiveRate >= 0 && maxFalsePositiveRate <= 1)) {
        throw vfail("MATLAB:notLessEqual", "maxFalsePositiveRate must be a number from 0 to 1.");
      }
      let cohort = detectionLabels(options.cohort ?? "calibration", "cohort", n);
      if (cohort.length === 1) cohort = Array(n).fill(cohort[0]);
      let originalRows = Array.from({ length: n }, (_, i) => i + 1);
      if (options.originalRows !== undefined) {
        const list = Array.from(options.originalRows ?? []);
        if (list.length !== n || !list.every((r) => Number.isInteger(r) && r > 0)) throw vfail("MATLAB:expectedInteger", "originalRows must be one positive whole number per row.");
        originalRows = list;
      }
      const seen = new Set(cohort.map((c, i) => JSON.stringify([c, originalRows[i]])));
      if (seen.size !== n) throw vfail("patworks:metrics:DetectionIdentity", "OriginalRows must be unique within each cohort.");
      const specimenIds = options.specimenIds === undefined ? null : detectionLabels(options.specimenIds, "specimenIds");
      if (specimenIds && specimenIds.length !== n) throw vfail("patworks:metrics:DetectionIdentity", "Supply one specimen identifier per observation.");
      const request = { cohort, calibrationCohort, calibrationUnit, specimenIds, noCall: Array.from(noCall), threshold: threshold ?? null, maxFalsePositiveRate: maxFalsePositiveRate ?? null };
      const text = validationCall("DETECTION_FAILED", () => xengine().detectionPerformance(truth, values, engineJSON(request)));
      const out = validationJSON(text);
      const rows = Array.from({ length: n }, (_, i) => ({
        cohort: cohort[i],
        originalRow: originalRows[i],
        truth: Boolean(truth[i]),
        score: values[i],
        noCall: Boolean(noCall[i]),
        ...(specimenIds ? { specimenId: specimenIds[i] } : {}),
        outcome: out.outcomes[i],
      }));
      const specimens = out.specimens
        ? out.specimens.specimenId.map((id, k) => ({
            cohort: out.specimens.cohort[k],
            specimenId: id,
            truth: out.specimens.truth[k],
            score: out.specimens.score[k],
            noCall: out.specimens.noCall[k],
            rows: out.specimens.rows[k],
            calledRows: out.specimens.calledRows[k],
            noCallRows: out.specimens.noCallRows[k],
            outcome: out.specimens.outcome[k],
          }))
        : null;
      const curves = out.curves.map(({ cohort: c, unit, rocArea, averagePrecision, ...points }) => ({ cohort: c, unit, points: Object.fromEntries(Object.entries(points).map(([k, v]) => [k, Float64Array.from(v)])), rocArea, averagePrecision }));
      return {
        threshold: out.threshold,
        selectionMethod: out.selectionMethod,
        calibrationCohort,
        calibrationUnit,
        maxFalsePositiveRate: maxFalsePositiveRate ?? null,
        summary: out.summary,
        rows,
        specimens,
        curves,
      };
    };
    return viaExtras(run, this, args);
  }

  // ---- pairedClassifierComparison

  // A class label as text (PATworks labelColumn); "" for a missing prediction.
  function pairLabel(value, allowMissing) {
    let label;
    if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value))) label = "";
    else if (typeof value === "number") label = matlabNumberLabel(value);
    else if (typeof value === "boolean") label = String(value);
    else if (typeof value === "string") label = value;
    else throw vfail("patworks:metrics:PairEvidence", "Use one number, boolean or string class label per held-out sample.");
    if (label === "" && !allowMissing) throw vfail("patworks:metrics:PairEvidence", "Every held-out sample needs a true class.");
    return label;
  }

  const pairKey = (row, name) => Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());

  // External predictions: rows { sampleId, observed, predicted, specimenId? }.
  function externalEvidence(table) {
    if (!Array.isArray(table) || !table.length || !table.every((r) => r && typeof r === "object")) {
      throw vfail("patworks:metrics:PairEvidence", "An external table needs rows with sampleId, observed and predicted.");
    }
    const keys = ["sampleId", "observed", "predicted"].map((k) => pairKey(table[0], k));
    if (keys.some((k) => !k)) throw vfail("patworks:metrics:PairEvidence", "An external table needs sampleId, observed and predicted.");
    const specimenKey = pairKey(table[0], "specimenId");
    const id = (v, what) => {
      if (typeof v === "number" && Number.isFinite(v)) return matlabNumberLabel(v);
      if (typeof v === "string" && v !== "") return v;
      throw vfail("patworks:metrics:PairIdentity", `Supply a ${what} for each original observation.`);
    };
    const sampleIds = table.map((r) => id(r[keys[0]], "SampleID"));
    if (new Set(sampleIds).size !== sampleIds.length) {
      throw vfail("patworks:metrics:RepeatedAppearances", "Each SampleID may appear once: repeated predictions of one sample are not independent. Aggregate them (e.g. majority vote) first.");
    }
    return {
      sampleIds,
      specimenIds: specimenKey ? table.map((r) => id(r[specimenKey], "SpecimenID")) : null,
      observed: table.map((r) => pairLabel(r[keys[1]], false)),
      predicted: table.map((r) => pairLabel(r[keys[2]], true)),
      splitKey: null,
    };
  }

  // A crossValidate() result of a classifier pipeline (plsda(), simca(), knn(), discriminantAnalysis()), with the dataset it ran on.
  function validationEvidence(cv, dataset, specimenIds) {
    if (!cv?.predictions?.labels || !Array.isArray(cv.foldIds)) {
      if (cv?.method === "splits" && cv.pooledPredictions?.labels) {
        throw vfail("patworks:metrics:PairEvidence", "This is the result of a design that does not test every row once, trained on all others (holdout, repeated or time splits): it has no fold for each row. Compare results of folds.");
      }
      throw vfail("patworks:metrics:PairEvidence", cv?.predictions?.values ? "Supply classification results (compare regression models with pairedModelComparison)." : "Supply a completed crossValidate() result of a classifier pipeline, or a table of predictions.");
    }
    if (!(dataset instanceof Dataset) || !dataset.classes) throw vfail("patworks:metrics:PairEvidence", "Comparing crossValidate() results needs the dataset they ran on (options.dataset, with classes).");
    const ids = cv.predictions.ids;
    if (ids.length !== dataset.rows || ids.some((id, i) => id !== dataset.ids[i])) throw vfail("patworks:metrics:PairAlignment", "The cross-validation ran on other rows than options.dataset.");
    return {
      sampleIds: ids.slice(),
      specimenIds,
      observed: dataset.classes.map((c) => pairLabel(c, false)),
      predicted: cv.predictions.labels.map((p) => pairLabel(p, true)),
      // Fold ids as a canonical partition, so relabelled folds still match.
      splitKey: JSON.stringify([...new Set(cv.foldIds)].map((f) => cv.foldIds.flatMap((g, i) => (g === f ? [i] : []))).sort((x, y) => x[0] - y[0])),
    };
  }

  /**
   * McNemar's test of two classifiers on the same held-out samples
   * (patworks.metrics.pairedClassifierComparison): b = units only the
   * baseline A classifies correctly, c = units only the candidate B does;
   * exact two-sided binomial p-value, the mid-p variant (Fagerland, Lydersen
   * and Laake 2013) and the continuity-corrected chi-square, with both
   * models' accuracy, balanced accuracy and MCC and the differences B - A.
   *
   * `a`, `b`: two crossValidate() results of classifier pipelines (plsda(), simca(),
   * knn(), discriminantAnalysis()) on the same
   * folds (pass options.dataset, the dataset they ran on), or two tables of
   * rows { sampleId, observed, predicted, specimenId? } (one row per sample,
   * any order; a missing prediction, null or "", counts as wrong). With
   * specimen ids the unit is the specimen: its prediction is the class most
   * of its scans get (a tie gives no class). Options: dataset, specimenIds
   * (one per dataset row, with crossValidate results), modelNames (default
   * ["Baseline", "Candidate"]), classOrder.
   *
   * Returns { modelNames, unit, source, identity, summary, test, units,
   * appearances, confusionA, confusionB, classOrder }.
   */
  function pairedClassifierComparison(...args) {
    const run = async (a, b, options = {}) => {
      onlyOptions("pairedClassifierComparison()", options, ["dataset", "specimenIds", "modelNames", "classOrder"]);
      const names = options.modelNames === undefined ? ["Baseline", "Candidate"] : Array.from(options.modelNames);
      if (names.length !== 2 || !names.every((x) => typeof x === "string" && x.trim() !== "") || names[0] === names[1]) {
        throw vfail("patworks:metrics:PairNames", "Supply 2 distinct nonempty names for the models.");
      }
      let baseline;
      let candidate;
      let source;
      let identity = "sampleId";
      if (Array.isArray(a) && Array.isArray(b)) {
        if (options.dataset !== undefined || options.specimenIds !== undefined) throw vfail("patworks:metrics:PairIdentity", "Put the row identities in each external prediction table.");
        baseline = externalEvidence(a);
        candidate = externalEvidence(b);
        source = "external predictions";
      } else if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
        const dataset = options.dataset;
        let specimens = null;
        if (options.specimenIds !== undefined) {
          specimens = Array.from(namedLabels(dataset, options.specimenIds, "specimenIds") ?? [], (s) => (typeof s === "number" ? matlabNumberLabel(s) : String(s)));
          if (specimens.length !== dataset?.rows) throw vfail("patworks:metrics:PairIdentity", "Supply one specimen id per row of options.dataset.");
        }
        baseline = validationEvidence(a, dataset, specimens);
        candidate = validationEvidence(b, dataset, specimens);
        if (baseline.splitKey !== candidate.splitKey) throw vfail("patworks:metrics:PairSplits", "Both runs must use the same splits (the same training and test rows in every fold).");
        source = "cross-validation";
        identity = "row ids";
      } else {
        throw vfail("patworks:metrics:PairEvidence", "Supply two validation results or two external prediction tables.");
      }
      // Pair the scans by sample id.
      const position = new Map(candidate.sampleIds.map((id, i) => [id, i]));
      if (baseline.sampleIds.length !== candidate.sampleIds.length || !baseline.sampleIds.every((id) => position.has(id))) {
        throw vfail("patworks:metrics:PairAlignment", "The runs contain different held-out samples.");
      }
      const order = baseline.sampleIds.map((id) => position.get(id));
      if (Boolean(baseline.specimenIds) !== Boolean(candidate.specimenIds) || (baseline.specimenIds && baseline.specimenIds.some((s, i) => s !== candidate.specimenIds[order[i]]))) {
        throw vfail("patworks:metrics:PairIdentity", "Specimen IDs disagree for a matched sample.");
      }
      if (baseline.observed.some((o, i) => o !== candidate.observed[order[i]])) throw vfail("patworks:metrics:PairAlignment", "Paired true classes must agree.");
      const predictionB = order.map((k) => candidate.predicted[k]);
      let classOrder = null;
      if (options.classOrder !== undefined) {
        if (!options.classOrder || typeof options.classOrder.length !== "number") throw vfail("patworks:metrics:ClassOrder", "ClassOrder must be a vector of class labels.");
        classOrder = Array.from(options.classOrder, (c) => pairLabel(c, true));
      }
      const request = { sampleIds: baseline.sampleIds, specimenIds: baseline.specimenIds, observed: baseline.observed, predictionA: baseline.predicted, predictionB, classOrder };
      const r = validationJSON(validationCall("COMPARISON_FAILED", () => xengine().pairedClassifierComparison(JSON.stringify(request))));
      const t = r.test;
      const [accA, accB] = r.accuracy;
      const [balA, balB] = r.balancedAccuracy;
      const [mccA, mccB] = r.mcc;
      return {
        modelNames: names,
        unit: r.unit,
        source,
        identity,
        summary: {
          unit: r.unit,
          units: r.units.id.length,
          bothCorrect: r.bothCorrect,
          onlyACorrect: t.b,
          onlyBCorrect: t.c,
          bothWrong: r.bothWrong,
          pValueExact: t.pValueExact,
          pValueMidP: t.pValueMidP,
          chiSquareCC: t.chiSquareCC,
          pValueChiSquareCC: t.pValueChiSquareCC,
          accuracyA: accA,
          accuracyB: accB,
          deltaAccuracy: accB - accA,
          balancedAccuracyA: balA,
          balancedAccuracyB: balB,
          deltaBalancedAccuracy: balB - balA,
          mccA,
          mccB,
          deltaMCC: mccB - mccA,
        },
        test: { ...t, method: "McNemar: exact binomial (two-sided), mid-p (Fagerland et al. 2013) and continuity-corrected chi-square" },
        units: r.units.id.map((id, k) => ({ id, scans: r.units.scans[k], observed: r.units.observed[k], predictionA: r.units.predictionA[k], predictionB: r.units.predictionB[k], correctA: r.units.correctA[k], correctB: r.units.correctB[k] })),
        appearances: baseline.sampleIds.map((id, i) => ({ sampleId: id, ...(baseline.specimenIds ? { specimenId: baseline.specimenIds[i] } : {}), observed: baseline.observed[i], predictionA: baseline.predicted[i], predictionB: predictionB[i] })),
        confusionA: r.confusionA,
        confusionB: r.confusionB,
        classOrder: r.classOrder,
      };
    };
    return viaExtras(run, this, args);
  }

  // ---- mccvOutlierMap

  const MCCV_CATEGORIES = ["inlier", "y-error-suspect", "leverage-sensitive", "joint-outlier"];

  /** An error of the splits, the steps' own with their code and the sample's id. When every split failed, its words stay before those of the first failure. */
  function mccvError(error, dataset) {
    const message = error?.message ?? String(error);
    const [none, cause] = /^(No split could be fitted.*? The first of \d+: )(.*)$/s.exec(message)?.slice(1) ?? ["", message];
    const plain = new Error(cause);
    const typed = STEP_ERROR.test(cause) ? preprocessError(plain, dataset, null, "MCCV_FAILED") : validationError(none ? plain : error, "MCCV_FAILED");
    return none ? new PatworksError(typed.code, none + typed.message, typed.details) : typed;
  }

  /**
   * Find samples that predict badly whichever samples train the model
   * (patworks.outliers.mccvOutlierMap; Cao et al. 2010): `numResamples`
   * random splits (default 250, at least 20) train on `sampleFraction` of the
   * samples (or of whole groups; default 0.8, 0.5 to 0.95), refit `template`
   * and record every left-out sample's error yhat - y. Samples whose mean
   * absolute error or error SD lies above median + thresholdZ (default 3)
   * robust SDs (1.4826 MAD) are flagged: "y-error-suspect" (high mean
   * error), "leverage-sensitive" (high SD) or "joint-outlier" (both); samples
   * left out fewer than twice are never flagged.
   *
   * `template`: a number of components (PLS without scaling) or a pipeline
   * ending with pls(), pcr() or mlr(); a plain PLS fits min(A, n_train - 1,
   * p) components per split, a pipeline refits every step on each training
   * subset (a step that reads the dataset's groups gets those of the subset);
   * a split that cannot be fitted is skipped (failedSplits), and when none can,
   * the error is that of the first.
   * `groups`: true (the dataset's groups), the name of a column or one label
   * per row (at least 4 groups). Splits come from MATLAB's mt19937ar stream (`seed`, default
   * 2300), not PATworks' mrg32k3a substreams: reproducible, but other splits
   * than PATworks draws.
   *
   * Returns { rows: [{ position, id, testCount, meanAbsError,
   * meanSignedError, errorSD, sampleRMSE, category }], flaggedIds, meanCutoff,
   * sdCutoff, thresholdZ, pooledRMSE, numResamples, sampleFraction, seed,
   * failedSplits, numTrainUnits, numUnits, errors (one Float64Array per row,
   * one value per split; NaN where it trained) }.
   */
  function mccvOutlierMap(...args) {
    const run = async (template, dataset, options = {}) => {
      onlyOptions("mccvOutlierMap()", options, ["numResamples", "sampleFraction", "groups", "thresholdZ", "seed"]);
      const { numResamples = 250, sampleFraction = 0.8, thresholdZ = 3, seed = 2300 } = options;
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "mccvOutlierMap() needs a dataset with reference values.");
      requireFinite(dataset, { response: true });
      if (!Number.isInteger(numResamples) || numResamples < 20) throw vfail("MATLAB:validators:mustBeGreaterThanOrEqual", `numResamples must be a whole number of at least 20; got ${shown(numResamples)}.`);
      if (typeof sampleFraction !== "number" || !(sampleFraction >= 0.5 && sampleFraction <= 0.95)) throw vfail("MATLAB:validators:mustBeGreaterThanOrEqual", `sampleFraction must lie from 0.5 to 0.95; got ${shown(sampleFraction)}.`);
      if (typeof thresholdZ !== "number" || !(thresholdZ > 0) || !Number.isFinite(thresholdZ)) throw vfail("MATLAB:validators:mustBePositive", `thresholdZ must be a positive finite number; got ${shown(thresholdZ)}.`);
      if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw vfail("MATLAB:validators:mustBeInteger", `seed must be a whole number from 0 to 4294967295; got ${shown(seed)}.`);
      let spec;
      let reads = [new Uint32Array(0), new Float64Array(0), new Uint32Array(0)];
      if (typeof template === "number") {
        if (!Number.isInteger(template) || template < 1) throw new PatworksError("INVALID_ESTIMATOR", "A numeric template is a number of PLS components: a whole number of at least 1.");
        spec = { kind: "plain", components: template, scale: false };
      } else {
        const plan = resolvePlan(isPipelineTemplate(template) ? template : null, "mccvOutlierMap");
        const pre = template.steps.slice(0, -1);
        const last = template.steps[template.steps.length - 1];
        const model = MODELS[last.op].engine;
        const payload = chainPayloadWithGroups(pre, dataset);
        reads = [payload.codes, payload.data, payload.shapes];
        if (plan.rows.length && !dataset.groups) {
          // Every split would fail for want of the groups, and be skipped: the fit on all rows says so.
          try {
            fitChain(payload, dataset, dataset.y).free();
          } catch (error) {
            throw preprocessError(error, dataset, null, "MCCV_FAILED");
          }
        }
        spec = pre.length === 0 && model === "pls"
          ? { kind: "plain", components: last.components, scale: last.scale ?? false }
          : { kind: "pipeline", steps: JSON.parse(payload.json), model, components: last.components ?? 1, fitIntercept: last.fitIntercept ?? true, scale: last.scale ?? false };
      }
      let groups = null;
      if (options.groups !== undefined && options.groups !== null && options.groups !== false) {
        const labels = Array.from(labelsOf(dataset, options.groups, "groups"), (g) => (typeof g === "number" ? matlabNumberLabel(g) : String(g)));
        if (labels.length !== dataset.rows) throw vfail("patworks:outliers:GroupMismatch", `Groups must have one entry per sample (${dataset.rows}).`);
        const codes = new Map();
        groups = labels.map((g) => (codes.has(g) ? codes.get(g) : (codes.set(g, codes.size), codes.size - 1)));
      }
      const request = { numResamples, sampleFraction, groups, thresholdZ, seed };
      let result;
      try {
        result = xengine().mccvOutlierMap(dataset.X, dataset.rows, dataset.cols, dataset.y, Float64Array.from(dataset.axis), JSON.stringify(spec), JSON.stringify(request), ...reads);
      } catch (error) {
        throw mccvError(error, dataset);
      }
      return unpack(
        result,
        (v, codes) => {
          const [n, B, meanCutoff, sdCutoff, pooledRMSE, failedSplits, numTrainUnits, numUnits] = v;
          let at = 8;
          const column = () => v.slice(at, (at += n));
          const [testCount, meanAbsError, meanSignedError, errorSD, sampleRMSE] = [column(), column(), column(), column(), column()];
          const errors = rowsOf2(v, n, B, at);
          const rows = dataset.ids.map((id, i) => ({ position: i, id, testCount: testCount[i], meanAbsError: meanAbsError[i], meanSignedError: meanSignedError[i], errorSD: errorSD[i], sampleRMSE: sampleRMSE[i], category: MCCV_CATEGORIES[codes[i]] }));
          return {
            rows,
            flaggedIds: rows.filter((r) => r.category !== "inlier").map((r) => r.id),
            meanCutoff,
            sdCutoff,
            thresholdZ,
            pooledRMSE,
            numResamples: B,
            sampleFraction,
            seed,
            failedSplits,
            numTrainUnits,
            numUnits,
            errors,
          };
        },
      );
    };
    return viaExtras(run, this, args);
  }

  // ---- propagateSpectralUncertainty

  const PROPAGATION_OPTIONS = ["noiseSD", "shiftSD", "baselineOffsetSD", "baselineSlopeSD", "multiplicativeSD", "axis", "numSimulations", "confidence", "decomposeVariance", "seed", "maxBatchRows"];

  /**
   * Simulate how instrument errors propagate into predictions
   * (patworks.validation.propagateSpectralUncertainty): every spectrum of
   * `X` (a Dataset, or a matrix with `axis`) gets random detector noise
   * (noiseSD, one value or one per channel), a horizontal shift (shiftSD,
   * axis units; second-order Taylor expansion along the axis), a baseline
   * offset and tilt (baselineOffsetSD, baselineSlopeSD over the axis scaled
   * to [-1, 1]) and a multiplicative gain (multiplicativeSD); `model` (a
   * fitted pipeline, or anything with predict(dataset) -> { values })
   * predicts every perturbed copy. Options (PATworks' defaults): the SDs (0),
   * axis (the dataset's), numSimulations (500, at least 20), confidence
   * (0.95), decomposeVariance (true: each perturbation alone, up to 250
   * copies), seed (2300), maxBatchRows (4096 rows per predict call).
   *
   * Returns { nominalPrediction, monteCarloMean, totalAnalyticalSD,
   * perturbationBias, intervalLower, intervalUpper (Float64Arrays, one value
   * per spectrum; arrays of q-value rows for several responses), confidence,
   * components { noiseSD, shiftSD, baselineSD, multiplicativeSD },
   * summaryTable (per response: totalAnalyticalRMSD, noiseRMSD, shiftRMSD,
   * baselineRMSD, multiplicativeRMSD, meanAbsBias; under its name for a model
   * of several, whose responseNames and responseUnits then stand here too, as
   * responseName and responseUnit do of one that has a name),
   * numSimulations, seed, ids }. Draws come from MATLAB's mt19937ar stream (see the README), not
   * PATworks' mrg32k3a substreams.
   */
  function propagateSpectralUncertainty(...args) {
    const run = async (model, X, options = {}) => {
      onlyOptions("propagateSpectralUncertainty()", options, PROPAGATION_OPTIONS, ["decomposeVariance"]);
      if (!model || typeof model.predict !== "function" || ("model" in model && !model.model) || ("handle" in model && !model.handle)) {
        throw pfail("patworks:validation:UnfittedModel", "Supply a fitted scalar estimator or Pipeline with a predict method.");
      }
      refuseClassifierModel(model, "propagateSpectralUncertainty()");
      let dataset;
      if (X instanceof Dataset) {
        requireFinite(X);
        dataset = X;
      } else {
        const m = matrixInput(X, "X");
        if (!m.rows || !m.cols) throw new PatworksError("EMPTY", "X is empty.");
        if (!m.X.every(Number.isFinite)) throw new PatworksError("NON_FINITE", "X must hold finite numbers only.");
        const axis = Float64Array.from(options.axis ?? model.axis ?? Array.from({ length: m.cols }, (_, j) => j + 1));
        dataset = new Dataset({ name: "spectra", axis, axisName: "Variable", axisUnit: model.axisUnit ?? "", responseName: "", responseUnit: "", X: m.X, y: new Float64Array(m.rows).fill(NaN), ids: Array.from({ length: m.rows }, (_, i) => String(i + 1)), roles: new Array(m.rows).fill("test"), sourceRows: Array.from({ length: m.rows }, (_, i) => i), source: {} });
      }
      const several = severalOf(model);
      const n = dataset.rows;
      const p = dataset.cols;
      const axis = options.axis === undefined ? Array.from(dataset.axis) : Array.from(options.axis ?? []);
      if (axis.length !== p || !axis.every((v) => typeof v === "number" && Number.isFinite(v))) throw pfail("patworks:validation:AxisMismatch", `Axis length (${axis.length}) must match spectral width (${p}).`);
      const { shiftSD = 0, baselineOffsetSD = 0, baselineSlopeSD = 0, multiplicativeSD = 0, numSimulations = 500, confidence = 0.95, decomposeVariance = true, seed = 2300, maxBatchRows = 4096 } = options;
      const noiseSD = typeof options.noiseSD === "number" || options.noiseSD === undefined ? [options.noiseSD ?? 0] : Array.from(options.noiseSD);
      for (const [name, value] of [["shiftSD", shiftSD], ["baselineOffsetSD", baselineOffsetSD], ["baselineSlopeSD", baselineSlopeSD], ["multiplicativeSD", multiplicativeSD], ...noiseSD.map((v) => ["noiseSD", v])]) {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw pfail("MATLAB:validators:mustBeNonnegative", `${name} must be finite and at least 0; got ${shown(value)}.`);
      }
      if (noiseSD.length !== 1 && noiseSD.length !== p) throw pfail("patworks:validation:NoiseDimension", `NoiseSD must be scalar or match spectral width (${p}).`);
      if (!Number.isInteger(numSimulations) || numSimulations < 20) throw pfail("MATLAB:validators:mustBeGreaterThanOrEqual", "numSimulations must be a whole number of at least 20.");
      if (!Number.isInteger(maxBatchRows) || maxBatchRows < 32) throw pfail("MATLAB:validators:mustBeGreaterThanOrEqual", "maxBatchRows must be a whole number of at least 32.");
      if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw pfail("MATLAB:validators:mustBeLessThanOrEqual", "seed must be a whole number from 0 to 4294967295.");
      checkConfidence(confidence);
      const request = engineJSON({ noiseSD, shiftSD, baselineOffsetSD, baselineSlopeSD, multiplicativeSD, axis, numSimulations, confidence, decomposeVariance, seed, maxBatchRows });
      const plan = precisionCall("PROPAGATION_FAILED", () => new (xengine().PropagationPlan)(dataset.X, n, p, request));
      try {
        const predictValues = async (ds) => Float64Array.from((await model.predict(ds)).values);
        const nominal = await predictValues(dataset);
        const q = nominal.length / n;
        if (!Number.isInteger(q) || q < 1) throw pfail("patworks:validation:UnfittedModel", "The model must return one prediction row per spectrum.");
        const stages = plan.stages;
        const copies = Array.from(plan.copies);
        const perBatch = plan.copiesPerBatch;
        const total = copies.reduce((s, b) => s + b, 0);
        const draws = new Float64Array(total * n * q);
        // Every copy has the group, the class and the columns of its spectrum, which steps may read.
        const copied = (list, rows) => list && Array.from({ length: rows }, (_, i) => list[i % n]);
        const table = (rows) => dataset.samples && dataset.samples.columns.map((column) => ({ ...column, values: copied(column.values, rows), ...(column.text ? { text: copied(column.text, rows) } : {}) }));
        let at = 0;
        for (let s = 0; s < stages.length; s++) {
          for (let done = 0; done < copies[s]; ) {
            const m = Math.min(perBatch, copies[s] - done);
            const stacked = precisionCall("PROPAGATION_FAILED", () => plan.perturbed(s, m));
            const batch = new Dataset({ ...withY(dataset, new Float64Array(n * m).fill(NaN)), X: stacked, ids: Array.from({ length: n * m }, (_, i) => `${dataset.ids[i % n]}#${Math.floor(i / n) + done + 1}`), roles: new Array(n * m).fill("test"), sourceRows: Array.from({ length: n * m }, (_, i) => i % n), groups: copied(dataset.groups, n * m), classes: copied(dataset.classes, n * m), samples: table(n * m) });
            const values = await predictValues(batch);
            if (values.length !== n * m * q) throw pfail("patworks:validation:UnfittedModel", "The model must return one prediction row per spectrum.");
            draws.set(values, at);
            at += values.length;
            done += m;
          }
        }
        const s = validationJSON(precisionCall("PROPAGATION_FAILED", () => plan.summarize(nominal, q, draws)));
        const shape = (v) => (q === 1 ? Float64Array.from(v) : rowsOf2(Float64Array.from(v), n, q));
        return {
          nominalPrediction: shape(nominal),
          monteCarloMean: shape(s.mean),
          totalAnalyticalSD: shape(s.sd),
          perturbationBias: shape(s.bias),
          intervalLower: shape(s.lower),
          intervalUpper: shape(s.upper),
          confidence,
          components: { noiseSD: shape(s.noiseSD), shiftSD: shape(s.shiftSD), baselineSD: shape(s.baselineSD), multiplicativeSD: shape(s.multiplicativeSD) },
          ...(several ? { responseNames: several.names, responseUnits: several.units } : q === 1 && model.responseName ? { responseName: model.responseName, responseUnit: model.responseUnit ?? "" } : {}),
          summaryTable: s.table.map((r, k) => ({ response: several?.names[k] ?? k + 1, totalAnalyticalRMSD: r[0], noiseRMSD: r[1], shiftRMSD: r[2], baselineRMSD: r[3], multiplicativeRMSD: r[4], meanAbsBias: r[5] })),
          numSimulations,
          seed,
          ids: dataset.ids.slice(),
        };
      } finally {
        plan.free();
      }
    };
    return viaCopies(run, this, args);
  }

  return { assessSpectralPrecision, challengeModel, compareChallenges, detectionPerformance, mccvOutlierMap, pairedClassifierComparison, pairedModelComparison, propagateSpectralUncertainty, spectralDistance };
}

// Studies of a fitted model and of its spectra: challenges with an instrument
// disturbance (pw.challengeModel, pw.compareChallenges), samples that predict
// badly whatever the training set (pw.mccvOutlierMap) and the precision of
// repeated spectra (pw.assessSpectralPrecision). patworks.js loads this file
// with the first call of one of them. No DOM.
//
// The engine (challenge.rs, spectral_precision.rs) disturbs, counts and
// judges; the options, the predictions of the model and the shape of the
// results are here. What these share with the functions that patworks.js
// starts with (codes, refusals, JSON for the engine) is there.

/** The four functions, made with what they take from patworks.js, which is the caller. */
export function functions({ Dataset, FittedPipeline, MODELS, PatworksError, STEP_ERROR, chainPayloadWithGroups, checkConfidence, core, engineJSON, fitChain, frozenCopy, isPipelineTemplate, labelsOf, matlabNumberLabel, matrixInput, onlyOptions, pfail, precisionCall, preprocessError, refuseClassifierModel, requireFinite, resolvePlan, rowsOf2, shown, sprintfG, unpack, validationCall, validationError, validationJSON, vfail, viaCopies, viaExtras, xengine }) {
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

  // Predict a block of rows; rows whose preprocessing fails (a flat spectrum
  // before SNV, a non-finite step output) give NaN, as a NaN prediction does
  // in PATworks.
  async function challengePredict(model, dataset) {
    try {
      return Float64Array.from((await model.predict(dataset)).values);
    } catch (error) {
      if (!(error instanceof PatworksError) || !["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code) || dataset.rows === 1) {
        if (dataset.rows === 1 && error instanceof PatworksError && ["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code)) return Float64Array.of(NaN);
        throw error;
      }
      const out = new Float64Array(dataset.rows);
      for (let i = 0; i < dataset.rows; i++) out[i] = (await challengePredict(model, dataset.take([i])))[0];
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
   * the dataset's reference values, null for none); response (1); axis
   * (default the dataset's axis); axisUnits (default the dataset's);
   * requiredChannels (0-based columns or a boolean mask; checked: changing
   * any other channel must not move a prediction); edgePolicy "abstain"
   * (default) or "error"; mandatoryRange [low, high]; minCoverage (1);
   * calibration (the model's own calibration rows: T² and Q alarms against
   * the model's limits at `confidence`, default 0.95; pls() and pcr() with
   * intercept); noiseSD (detector noise at every size, one seeded draw);
   * seed (2300); numRepeats (1) and repeatQuantile (0.95).
   *
   * The random draws come from MATLAB's mt19937ar stream, not PATworks'
   * mrg32k3a substreams (see the README): the same draws at every severity,
   * repeat 1 equal to the single-repeat study, but other numbers than PATworks.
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
      if (!model || typeof model.predict !== "function" || ("model" in model && !model.model) || ("handle" in model && !model.handle)) {
        throw vfail("patworks:validation:UnfittedModel", "Supply a fitted pipeline (or bias-corrected model) with a predict method.");
      }
      refuseClassifierModel(model, "challengeModel()");
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "challengeModel() needs a dataset of raw held-out spectra.");
      requireFinite(dataset);
      if (!CHALLENGE_KINDS.includes(disturbance)) throw vfail("MATLAB:validators:mustBeMember", `disturbance must be one of ${CHALLENGE_KINDS.join(", ")}; got ${shown(disturbance)}.`);
      const grid = typeof severity === "number" ? [severity] : Array.from(severity ?? []);
      if (!grid.length || !grid.every((s) => typeof s === "number" && Number.isFinite(s))) throw vfail("MATLAB:validators:mustBeFinite", "severity must be one or more finite numbers.");
      const {
        criterion = "MaxAbsChange",
        response = 1,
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
      if (!Number.isInteger(response) || response < 1) throw vfail("MATLAB:validators:mustBePositive", "response must be a whole number of at least 1.");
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
      if (options.y === undefined) y = Float64Array.from(dataset.y);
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
        const original = await challengePredict(model, dataset);
        if (original.length !== n || response > 1) {
          throw vfail("patworks:validation:InvalidResponse", `MODEL returned ${original.length}-by-1 predictions for ${n} rows; response ${response} is not available.`);
        }
        // A channel declared not required must not move any prediction.
        const probe = plan.probe();
        if (probe.length) {
          const probed = await challengePredict(model, withX(probe));
          const tolerance = 1e-9 * Math.max(1, core.greatest(Array.from(original, Math.abs).filter(Number.isFinite)));
          if (probed.length !== n || probed.some((v, i) => !(Math.abs(v - original[i]) <= tolerance) && !(Number.isNaN(v) && Number.isNaN(original[i])))) {
            throw vfail("patworks:validation:RequiredChannelsInfluence", "The predictions change when channels outside requiredChannels change: the procedure uses them. Declare every channel it uses as required.");
          }
        }
        // T² and Q against the model's own limits.
        let limits = { t2: NaN, q: NaN, confidence };
        let diagnostics = false;
        if (options.calibration !== undefined && options.calibration !== null) {
          const cal = options.calibration;
          if (!(cal instanceof Dataset) || cal.cols !== p) throw vfail("patworks:validation:CalibrationMismatch", `calibration must be a dataset with ${p} channels, the width of X.`);
          if (!(model instanceof FittedPipeline) || model.modelType === "mlr" || (model.modelType === "pcr" && !model.steps[model.steps.length - 1].fitIntercept)) {
            throw vfail("patworks:validation:DiagnosticsUnavailable", "T² and Q limits need a fitted pls() or pcr() pipeline (with intercept) and its calibration rows.");
          }
          let own;
          try {
            own = await model.diagnostics(cal, { confidence, cohort: "calibration" });
          } catch (error) {
            if (error instanceof PatworksError && error.code === "NOT_CALIBRATION") {
              throw vfail("patworks:validation:CalibrationMismatch", "calibration must be the rows the model was fitted on (same ids, order and spectra): the T² and Q limits are the model's own.");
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
            challenged.set(await challengePredict(model, disturbed), (k * R + r - 1) * n);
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
   * noise, seed and rules (CHALLENGE_MISMATCH otherwise; their required
   * channels may differ). `names` (default ["A", "B"]).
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

  /** A study as columns: an object of arrays, or an array of row objects. */
  function studyColumns(study) {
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
   * columns or an array of row objects, with PATworks' column names Material
   * (or Level), ScanID, Preparation, Day, Analyst, Instrument, Lab,
   * Condition, AcquisitionOrder (numbers or Dates), ExclusionReason (rename
   * yours with `columnMap`, e.g. { Material: "Blend" }). With a Dataset and a
   * ScanID column the study is joined on the dataset's ids. Options (PATworks'
   * defaults): model (a fitted pipeline, or p x q coefficients as rows, one
   * column as a plain array; never refitted), responseNames, responseUnits,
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
      onlyOptions("assessSpectralPrecision()", options, PRECISION_OPTIONS, ["spectralIntervals", "byMaterial"]);
      const {
        responseUnits = "result units",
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
      if (study === undefined || study === null) throw pfail("patworks:validation:Input", "Supply a study table with one row per scan.");
      let { columns, rows: height } = studyColumns(study);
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
        canonical.forEach((c, k) => (renamed[c] = columns[original[k]]));
        columns = renamed;
      }
      let alignment = "row order";
      if (dataset && "ScanID" in columns) {
        const keys = studyIdentifiers(columns.ScanID, "ScanID", false);
        const ids = dataset.ids.map(String);
        const where = new Map(keys.map((k, i) => [k, i]));
        const found = ids.filter((id) => where.has(id)).length;
        if (where.size !== keys.length || height !== n || found !== n) {
          throw pfail("patworks:validation:ScanAlignment", `Each SampleID of X must match exactly one study ScanID (${n} scans, ${height} study rows, ${found} matched).`);
        }
        const order = ids.map((id) => where.get(id));
        columns = Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, order.map((i) => v[i])]));
        alignment = "joined on ScanID = SampleID";
      }
      if (height !== n) throw pfail("patworks:validation:ScanAlignment", `The study has ${height} rows for ${n} scans; supply one row per scan.`);
      if (!("Material" in columns)) {
        if ("Level" in columns) columns.Material = columns.Level;
        else throw pfail("patworks:validation:Material", "Supply a Material column: only scans of a common material are contrasted.");
      }
      const factors = {};
      for (const f of PRECISION_FACTORS) if (f in columns) factors[f] = studyIdentifiers(columns[f], f, true);
      const scanId = "ScanID" in columns ? studyIdentifiers(columns.ScanID, "ScanID", false) : Array.from({ length: n }, (_, i) => String(i + 1));
      if (new Set(scanId).size !== n) throw pfail("patworks:validation:ScanID", "Each physical observation requires a unique ScanID.");
      const condition = "Condition" in columns ? studyIdentifiers(columns.Condition, "Condition", false) : new Array(n).fill("all");
      const material = studyIdentifiers(columns.Material, "Material", true);
      const order = "AcquisitionOrder" in columns ? acquisitionOrder(columns.AcquisitionOrder) : Array.from({ length: n }, (_, i) => i + 1);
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
      const responseNames = options.responseNames === undefined ? [] : typeof options.responseNames === "string" ? [options.responseNames] : Array.from(options.responseNames);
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

  return { challengeModel, compareChallenges, assessSpectralPrecision, mccvOutlierMap };
}

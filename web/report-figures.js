// The figures of the reports of a fitted model and of a validation: those that PATworks'
// calibration.m, classification.m, writeModelReport.m and validationDiagnostics.m put in, with their captions and their
// widths, drawn by pw.plots from what the report has worked out already. The
// predictions are those of its tables, so that no figure says another number than
// the text, and of a test set that is held back nothing is here but what the
// report itself has: it comes without its results. report-models.js loads this
// file and puts each where PATworks has it. No picture is made here: a report
// holds figures, and the page draws them when it saves one (report-pictures.js).

/**
 * `needs`: what report-models.js hands on. Each function gives a Map: what a figure
 * is called there => { caption, width (percent of the page), figure }. One that
 * does not apply, or fails, is in the list of what is not shown (`guarded`).
 */
export function functions({ Dataset, PatworksError, capital, placeOf, plots }) {
  /** Two lists of numbers, one after the other. */
  function joined(first, second) {
    const all = new Float64Array(first.length + second.length);
    all.set(first);
    all.set(second, first.length);
    return all;
  }

  /** Refuse a figure of both sets together that has other numbers than the tables: a step that looks at all rows of a call at once gives them. */
  function alike(figure, names, wanted, filled = false) {
    const { columns } = figure.tables[0];
    names.forEach((name, k) => {
      const own = typeof name === "number" ? columns[name].values : columns.find((column) => column.name === name).values;
      const size = wanted.reduce((most, row) => (Number.isFinite(row[k]) ? Math.max(most, Math.abs(row[k])) : most), 0);
      if (own.length !== wanted.length || wanted.some((row, i) => Number.isFinite(row[k]) && !(Math.abs(row[k] - own[i]) <= 1e-6 * size))) throw new PatworksError("UNSUPPORTED_MODEL", `${filled ? "the model filled gaps in the calibration spectra when it was fitted, and would fill them otherwise as new rows" : "a step of this model looks at all samples of a set together"}, so that a figure of both sets would have other numbers than the tables`);
    });
    return figure;
  }

  /** `data` with the role `role`, and what `more` says otherwise. (By name what may be in it: a field that a dataset gets later is not here by accident. One of several responses needs the `y` of one, or their `Y` with responseNames and responseUnits.) */
  function setOf(data, role, more = {}) {
    const { name, axis, axisName, axisUnit, X, ids, groups, groupName, samples, source } = data;
    const { y, responseName, responseUnit } = data.responseNames.length > 1 ? { responseName: "", responseUnit: "" } : data;
    return new Dataset({ name, axis, axisName, axisUnit, X, ids, ...(more.Y ? {} : { y, responseName, responseUnit }), groups, groupName, samples, source, roles: ids.map(() => role), ...more });
  }

  /** The references in `data` of all responses `names` that a model of several predicts, in its order and under its names: { Y, responseNames, responseUnits }; null where one is not there. */
  function referencesOf(data, names) {
    const places = names.map((_, at) => placeOf(data.responseNames, { at, names }));
    if (places.includes(-1)) return null;
    const [q, theirs] = [names.length, data.responseNames.length];
    return { Y: Float64Array.from({ length: data.rows * q }, (_, i) => data.Y[Math.floor(i / q) * theirs + places[i % q]]), responseNames: names, responseUnits: places.map((j) => data.responseUnits[j] ?? "") };
  }

  /**
   * Calibration and test samples as one dataset (combineSets.m), with the roles
   * "calibration" and "test". `more`: { y (or Y with its names and units), classes } of both. An ID that both have gets
   * " (test)". The columns about the samples are those of both: a step may read them.
   */
  function together(cal, test, more) {
    if (!test) return setOf(cal, "calibration", more);
    const taken = new Set(cal.ids);
    const theirs = test.ids.map((id) => {
      let own = id;
      while (taken.has(own)) own = `${own} (test)`;
      taken.add(own);
      return own;
    });
    const columns = (cal.samples?.columns ?? []).flatMap((column) => {
      const { name, unit, type, zone } = column;
      const other = test.samples?.columns.find((one) => one.name === name && one.type === type && one.zone === zone);
      if (!other || name.toLowerCase() === "class") return []; // (the classes are those of the report)
      const of = (key) => (column[key] && other[key] ? { [key]: [...column[key], ...other[key]] } : {});
      return [{ name, unit, type, ...of("values"), ...of("text"), ...(zone ? { zone } : {}) }];
    });
    return setOf(cal, "calibration", {
      X: joined(cal.X, test.X), ids: [...cal.ids, ...theirs], roles: [...cal.ids.map(() => "calibration"), ...theirs.map(() => "test")],
      groups: cal.groups && test.groups ? [...cal.groups, ...test.groups] : null, samples: columns.length ? columns : null, ...more,
    });
  }

  /** Collects figures: { all (the Map), add(key, section, caption, width, make, { calOnly, quiet }) }. `quiet`: what the model said of the rows of a test set that is held back can quote them, and is left out. */
  function collecting(guarded) {
    const all = new Map();
    let missing = null; // the file that draws did not load: said once
    const add = async (key, section, caption, width, make, { calOnly = true, quiet = false } = {}) => {
      if (missing) return;
      const figure = await guarded(`Figure: ${caption}`, async () => {
        try {
          return await make();
        } catch (error) {
          if (error?.code !== "LOAD_FAILED") throw error;
          missing = error;
          return null;
        }
      }, { section, calOnly });
      if (!figure) return;
      if (quiet) delete figure.note;
      all.set(key, { caption, width, figure });
    };
    return { all, add, lost: () => missing };
  }
  const lostFigures = (error) => ({ item: "Figures", reason: String(error.message), expected: true });

  /**
   * The figures of a calibration. `e`: its evidence (calibrationEvidence()); given:
   * { fitted, cal (with the response of the report alone), whole (cal with all that it
   * has), chosen (which that is, for placeOf()), test (as the model may see it, or null),
   * reference (of the test set, NaN where there is none), predicted (of cal), testPredicted,
   * crossValidated (a prediction for each row of cal, or null), crossValidation (the
   * run that it is of), search, bootstrap }.
   */
  async function ofCalibration(e, { fitted, cal, whole, chosen, test, reference, predicted, testPredicted, crossValidated, crossValidation, search, bootstrap }, { asked, many, guarded }) {
    const { all, add, lost } = collecting(guarded);
    const { heldBack } = e;
    if (test) test = setOf(test, "test", { y: reference });
    const named = { responseName: e.response.name, responseUnit: e.response.unit };
    const label = `${e.response.name}${e.response.unit ? ` (${e.response.unit})` : ""}`;
    // (`ours` has the name of the response that the model knows, `titled` the one that the report calls it.)
    const ours = setOf(cal, "calibration", { responseUnit: e.response.unit });
    // What was fitted on several responses is worked out again with all of them, not with this one alone.
    const learned = (names) => {
      const all = names?.length > 1 ? referencesOf(whole, names) : null;
      if (all) all.responseUnits[placeOf(names, chosen)] = e.response.unit;
      return all ? setOf(whole, "calibration", all) : ours;
    };
    const several = fitted.responseNames?.length > 1;
    const asFitted = learned(fitted.responseNames);
    const of = several ? { response: fitted.responseNames[placeOf(fitted.responseNames, chosen)] } : {};
    const titled = setOf(cal, "calibration", { ...named, samples: null, groups: null, groupName: null });
    const y = joined(cal.y, test ? reference : []);
    const scored = Boolean(test) && e.metrics.some(({ set }) => set === "test");
    const both = scored ? together(titled, setOf(test, "test", { samples: null, groups: null }), { y }) : null;
    const ofTest = scored ? setOf(test, "test", { ...named, y: reference }) : null;
    const { text } = e.model;

    if (asked.has("data")) await add("spectra", "data", `${capital(many)} coloured by ${label}`, 100, () => plots.spectra(together(titled, test && setOf(test, "test", { samples: null, groups: null }), { y }), { colorBy: "response", title: capital(many) }), { calOnly: false });
    if (asked.has("pipeline")) await add("pipeline", "pipeline", "How the model was built", 100, () => {
      const all = several && [crossValidation, crossValidation?.bestCV].map((run) => run?.predictions).find((one) => one?.responseNames?.join("\n") === fitted.responseNames.join("\n"));
      const left = several ? all : crossValidated;
      return plots.pipeline(fitted, asFitted, crossValidated && left ? { predictions: left } : {});
    });
    if (asked.has("preprocessing") && fitted.steps?.length > 1) {
      // At most three stages: before, in the middle and at the end.
      const last = fitted.steps.length - 1;
      const stages = last < 3 ? Array.from({ length: last + 1 }, (_, k) => k) : [0, Math.ceil(last / 2), last];
      await add("preprocessing", "preprocessing", `${capital(many)} by preprocessing stage`, 100, async () => {
        try {
          return await plots.preprocessing(fitted, several ? asFitted : setOf(ours, "calibration", named), { steps: stages, colorBy: asFitted === ours ? "response" : of.response });
        } catch (error) {
          if (!several || asFitted !== ours || error?.code !== "NOT_CALIBRATION") throw error;
          throw new PatworksError("UNSUPPORTED_MODEL", `a step of this model learned from ${fitted.responseNames.length} responses, and cal does not have all of them`);
        }
      });
    }
    if (e.selection) {
      /** A search without what the figure is of: it does not apply, and is no fault. */
      const ofSearch = (make) => async () => {
        try {
          return await make();
        } catch (error) {
          throw error?.code === "INVALID_OPTION" ? new PatworksError("UNSUPPORTED_MODEL", error.message) : error;
        }
      };
      const searched = learned(search.bestEstimator?.responseNames);
      if (search.models) await add("screening", "selection", "Screened pipelines: RMSECV against RMSECV/RMSEC", 70, ofSearch(() => plots.screening(search, searched)));
      else {
        if (search.results?.some((row) => "candidate" in row && "components" in row)) {
          await add("cvCurve", "selection", "Cross-validated error against the number of components", 80, ofSearch(async () => {
            try {
              return await plots.cvCurve(search, searched);
            } catch (error) {
              if (error?.code !== "NOT_CALIBRATION") throw error;
              return plots.cvCurve(search); // (cal has the samples in another order: without the error of the calibration)
            }
          }));
        }
        await add("candidates", "selection", "Cross-validation curve of every candidate", 80, ofSearch(async () => {
          try {
            return await plots.candidates(search, searched);
          } catch (error) {
            // (Its advice is an option that the figure has and a report has not.)
            const [, said] = /^(No setting of this search .*): say which with componentParameter\./.exec(error?.message) ?? [];
            throw said ? new PatworksError("UNSUPPORTED_MODEL", `${said}. If one of them is that number, call it components in the search, or draw pw.plots.candidates(search, cal, { componentParameter: "its name" }) and add the figure with pw.report.withFigures()`) : error;
          }
        }));
      }
    }
    if (asked.has("performance")) {
      const about = { subtitle: text };
      const calibration = { ids: cal.ids, values: predicted };
      const cv = crossValidated && { ids: cal.ids, values: crossValidated };
      if (scored) await add("predicted", "performance", "Predicted against reference: calibration and test", 60, () => plots.predicted({ ids: both.ids, values: joined(predicted, testPredicted) }, both, about));
      else await add("predicted", "performance", "Predicted against reference: calibration", 60, () => plots.predicted(calibration, titled, about));
      if (cv) await add("predictedCV", "performance", "Predicted against reference: calibration and cross-validation", 60, () => plots.predicted({ calibration, "cross-validation": cv }, titled, about));
      const [what, values, data] = scored ? ["the test set", { ids: test.ids, values: testPredicted }, ofTest] : cv ? ["the cross-validated predictions", cv, setOf(cal, "calibration", named)] : ["the calibration set", calibration, setOf(cal, "calibration", named)];
      // (One residual has no SD.)
      const limits = data.y.reduce((count, v, i) => count + (Number.isFinite(v) && Number.isFinite(values.values[i])), 0) > 1;
      await add("residuals", "performance", `Residuals of ${what}${limits ? " (limits: bias ± 2 SD)" : ""}`, 80, () => plots.residuals(values, data, { limits }));
      if (scored) await add("agreement", "performance", "Agreement with the reference method (test set; bias ± 1.96 SD)", 60, () => plots.blandAltman(values, data));
      if (timeColumn(cal)) {
        // (Of a test set without the column the cross-validation, or the calibration, is shown.)
        const column = timeColumn(data);
        const other = column ? { what, values, data } : cv ? { what: "the cross-validated predictions", values: cv, data: setOf(cal, "calibration", named) } : { what: "the calibration set", values: calibration, data: setOf(cal, "calibration", named) };
        await add("time", "performance", `Residuals of ${other.what} against time`, 80, () => plots.residuals(other.values, other.data, { versus: "time", timeColumn: column ?? timeColumn(cal) }));
      }
    }
    const pair = together(ours, test, { y });
    const hushed = { calOnly: false, quiet: heldBack };
    if (e.diagnostics && e.limits) await add("outlierMap", "diagnostics", "Outlier map: Hotelling T² against Q", 60, async () => alike(await plots.outlierMap(fitted, pair, { colorBy: "role", confidence: e.limits.confidence }), ["T2", "Q"], e.samples.map(({ t2, q }) => [t2, q]), Boolean((fitted.base ?? fitted).imputation) && cal.X.some(Number.isNaN)), hushed);
    if (e.diagnostics?.cooks) await add("cooks", "diagnostics", "Cook's distance of the calibration samples", 80, () => plots.distances(fitted, asFitted, { statistic: "cooks", ...of }));
    if (e.interpretation) {
      const { has, scores, importance } = e.interpretation;
      if (has.coefficients) await add("coefficients", "interpretation", "Regression vector", 100, () => plots.coefficients(fitted, ours, of));
      if (has.vip) await add("vip", "interpretation", "Variable importance (VIP)", 100, () => plots.importance(fitted, ours));
      if (has.loadings) await add("loadings", "interpretation", "Loadings of the first components", 100, () => plots.loadings(fitted, ours));
      if (has.scores) await add("scores", "interpretation", `Scores of ${test ? "calibration and test samples" : "the calibration samples"}`, 60, async () => alike(await plots.scores(fitted, pair, { colorBy: "role" }), [Object.keys(scores[0])[2]], scores.map((row) => [Object.values(row)[2]])), hushed);
      if (has.importance) await add("importance", "interpretation", `Permutation importance on the ${importance.source}: increase of RMSE${e.response.unit ? ` (${e.response.unit})` : ""} when a region is shuffled between samples`, 100, () => plots.shapley(importance.result, { title: "Permutation importance" }), { calOnly: false });
    }
    if (e.uncertainty) {
      await add("bootstrap", "uncertainty", "Bootstrap confidence bands", 100, async () => {
        // (After a selection of variables its axis is another one than that of cal.)
        const one = bootstrap.responseNames?.length > 1 && (bootstrap.vip || bootstrap.regressionCoefficients) ? { column: placeOf(bootstrap.responseNames, chosen) + 1 } : {};
        try {
          return await plots.bootstrap(bootstrap, ours, one);
        } catch (error) {
          if (error?.code === "LOAD_FAILED") throw error;
          return plots.bootstrap(bootstrap, one);
        }
      });
    }
    if (lost()) e.notShown.push(lostFigures(lost()));
    return all;
  }

  /** The name of the column Time of a dataset, or null (HasTime in groupSummary.m). */
  const timeColumn = (data) => data.samples?.names.find((name) => name.toLowerCase() === "time") ?? null;

  const NO_CLASS = "No true class";
  /** The figures of a classification. `e`: classificationEvidence(); given: { fitted, cal, test (as the model may see it, or null) }. */
  async function ofClassification(e, { fitted, cal, test }, { asked, many, guarded }) {
    const { all, add, lost } = collecting(guarded);
    const { classes, className, results, distances, scores } = e;
    if (test) test = setOf(test, "test", { y: new Float64Array(test.rows).fill(NaN) });
    const [own, theirs] = ["calibration", "test"].map((set) => results.find((one) => one.set === set));
    const truth = [...own.truth, ...(theirs ? theirs.truth ?? theirs.ids.map(() => NO_CLASS) : [])];
    const y = new Float64Array(truth.length).fill(NaN);
    const bare = (data, role) => setOf(data, role, { samples: null, groups: null, groupName: null, y: new Float64Array(data.rows).fill(NaN), responseName: "", responseUnit: "" });
    if (asked.has("data")) await add("spectra", "data", `${capital(many)} coloured by class`, 100, () => plots.spectra(together(bare(cal, "calibration"), test && bare(test, "test"), { y, classes: truth, className }), { colorBy: "class", title: capital(many) }), { calOnly: false });
    if (asked.has("performance")) {
      for (const [key, one, data] of [["confusion", own, cal], ["confusionTest", theirs, test]]) {
        if (one?.truth) await add(key, "performance", `Confusion matrix: ${one.set}`, 60, () => plots.confusion({ ids: one.ids, labels: one.predicted, classes }, bare(data, one.set), { truth: one.truth, subtitle: `${e.model.text}  ·  ${one.set}, n = ${one.ids.length}` }));
      }
    }
    const pair = together(cal, test, { y });
    const hushed = { calOnly: false, quiet: e.heldBack };
    // (What the distances of SIMCA are over their limits has the first of them in a column of its own: `wanted` is that of the tables.)
    if (asked.has("distances") && distances) await add("distances", "distances", "Class distances (Coomans plot)", 60, async () => alike(await plots.classScores(fitted, pair, { truth }), [2, 3], distances.flatMap((one) => one.distances)), hushed);
    if (asked.has("scores") && scores) await add("scores", "scores", "Scores coloured by class", 60, async () => alike(await plots.scores(fitted, pair, { colorBy: truth }), [scores[0].scores[0].length > 1 ? 1 : 2], scores.flatMap((one) => one.scores)), hushed);
    if (lost()) e.notShown.push(lostFigures(lost()));
    return all;
  }

  /**
   * The figures of a validation run (IncludePlots of validationDiagnostics.m): which
   * samples each split trains on and tests, and of a run that predicts numbers the
   * residuals of what it left out, per response. given: { dataset, splits ([{
   * train, test, gap, repeat, fold }], these two from 1 or null), groups (a label per
   * row, or null), stats (of regressionStatistics(), or null), unit ("scan" or
   * "specimen"), perFold, ids (of the samples of stats) }.
   */
  async function ofValidation({ dataset, splits, groups, stats, unit, perFold, ids }, { notShown, guarded }) {
    const { all, add, lost } = collecting(guarded);
    const plan = splits.map(({ train, test, gap, repeat, fold }) => ({ trainIndices: train, testIndices: test, ...(gap.length ? { gapIndices: gap } : {}), ...(repeat !== null && fold !== null ? { repeat: repeat - 1, fold: fold - 1 } : {}) }));
    await add("splits", "", "Validation split membership and sample coverage", 100, () => plots.splits(plan, dataset, groups ? { groupBy: groups } : {}));
    // (All folds in one panel, as in PATworks: a leave-one-out run has one for each sample.)
    const together = (list) => (perFold ? list.map(() => "All held-out folds") : list);
    const shown = stats && { ...stats, sampleNames: ids, cohorts: together(stats.cohorts), ...(unit === "specimen" ? { specimenMeans: stats.specimenMeans.map((row) => (perFold ? { ...row, cohort: "All held-out folds" } : row)) } : {}) };
    for (const response of stats?.responseNames ?? []) await add(`residuals ${response}`, "", `${capital(unit)} residuals for ${response}`, 80, () => plots.residuals(shown, { response, unit }));
    if (lost()) notShown.push(lostFigures(lost()));
    return all;
  }

  /**
   * The figures of a finished pls() (writeModelReport.m): predicted against observed
   * values of each response, and the X and Y scores of its first components. given: {
   * fitted, text (what it is), cal, test (null where there is none, or its results are held
   * back), names and units (of the responses), reference and predicted (a list per response, of the samples of
   * cal and then of test), most (how many components) }.
   */
  async function ofModel({ fitted, text, cal, test, names, units, reference, predicted, most }, { notShown, guarded }) {
    const { all, add, lost } = collecting(guarded);
    const bare = { samples: null, groups: null, groupName: null };
    for (const [j, name] of names.entries()) {
      await add(`predicted ${name}`, "", `Observed and predicted ${name}`, 60, () => {
        const both = together(setOf(cal, "calibration", bare), test && setOf(test, "test", bare), { y: reference[j], responseName: name, responseUnit: units[j] });
        return plots.predicted({ ids: both.ids, values: predicted[j] }, both, { subtitle: text });
      });
    }
    const components = Array.from({ length: Math.min(fitted.components, most) }, (_, k) => k + 1);
    await add("relations", "", "Observed-response inner relations; lines fitted on calibration only", 100, async () => {
      // (The Y scores of a model of several responses are of all of them together.)
      const q = names.length;
      const known = (rows) => (q > 1 ? { Y: Float64Array.from({ length: rows * q }, (_, i) => reference[i % q][Math.floor(i / q)]), responseNames: fitted.responseNames, responseUnits: units } : { y: reference[0].slice(0, rows), responseName: fitted.responseName ?? "", responseUnit: units[0] });
      const own = setOf(cal, "calibration", known(cal.rows));
      const both = test && together(own, setOf(test, "test"), known(reference[0].length));
      // (The line is through the samples of the fit: without two of these in cal it would be through the test samples too. A step that looks at all samples of a call together gives others for both sets at once.)
      const trained = new Set(fitted.trainIds);
      const alone = !both || cal.ids.filter((id) => trained.has(id)).length < 2 || (await fitted.predict(both)).values.some((v, i) => !(Math.abs(v - predicted[i % q][Math.floor(i / q)]) <= 1e-6 * Math.max(1e-9, Math.abs(v))));
      return plots.innerRelation(fitted, alone ? own : both, { components });
    });
    if (lost()) notShown.push(lostFigures(lost()));
    return { all, components };
  }

  return { ofCalibration, ofClassification, ofModel, ofValidation, referencesOf, timeColumn };
}

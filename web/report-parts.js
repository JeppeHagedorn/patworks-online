// The parts of the report of a calibration beyond its errors: how the model was
// chosen (Model selection), its unusual and influential samples (Diagnostics),
// what it goes by (Interpretation), how steady that is (Uncertainty) and the
// errors per group. Each part is worked out first, as data, and then put on the
// page, as tables beside the figures that PATworks has there (report-figures.js). The model is not refitted, and nothing here
// sees the results of a test set that is held back: `test` comes without them.
// report-models.js loads this file and gives it what both need. No DOM.

import { stepName } from "./contract.js";

export function functions({ PatworksError, capital, cleaned, columnNames, countOf, describedModel, finite, isAre, listed, magnitude, ofTheFit, permutationImportance, placeOf, reportError, settingText, shown, sprintfG }) {
  const missing = (message) => new PatworksError("UNSUPPORTED_MODEL", message);
  const number = (v) => sprintfG(v, 4);
  const isRecord = (value) => value !== null && typeof value === "object";

  // ---- Model selection (addSearch() in calibration.m)

  /** The ids of the rows that a result is of, or null where it names none; null too for lists that do not fit together. */
  function idsOf({ bestCV, bestPredictions, bestEstimator, ids }) {
    const { predictions, pooledPredictions } = bestCV ?? {};
    return bestEstimator?.trainIds ?? predictions?.ids ?? bestPredictions?.ids ?? pooledPredictions?.ids ?? (Array.isArray(ids) ? ids : null);
  }

  /** How many rows it is of, where it says so. (Of a bootstrap not by its resamples: one of whole groups has as many rows as the groups it drew.) */
  const countOfRows = ({ testCounts, foldIds, ids }) => testCounts?.length ?? foldIds?.length ?? (Array.isArray(ids) ? ids.length : null);

  /**
   * Refuses a cross-validation, a search or a bootstrap (`what`, its option `code`)
   * of other rows than those of cal, by their ids and by the spectra that its models
   * were fitted on. Where cal and the test set have the same ids and no spectra tell,
   * the numbers may: agrees() says whether they are those of cal (true, false, null
   * where they fit and that proves nothing, or undefined where there is nothing to
   * compare). While results are held back, numbers that are not those of cal are refused,
   * with the words `other`, and so is a result with nothing to compare, with what to
   * give instead (`better`): they may be of the test samples. `set`: what cal is
   * called. Returns whether it is certain that the rows are those of cal.
   */
  function checkRows(what, code, given, cal, { byRows, testIds, heldBack, wayOut, set = "cal" }, agrees, other, better) {
    const known = new Set(cal.ids);
    const refuse = (words) => reportError(code, `The ${what} is of other rows than ${set}: ${words}. Give the ${what} that was made with ${set === "cal" ? "these calibration samples" : "these samples"}.${wayOut}`);
    const ids = idsOf(given);
    const strange = ids?.find((id) => !known.has(id));
    if (strange !== undefined) throw refuse(`it has the sample ${strange}, which ${set} has not`);
    const n = countOfRows(given);
    if (n !== null && n !== cal.rows) throw refuse(`it has ${n}, ${set} has ${cal.rows}`);
    const models = [given.bestEstimator, ...(Array.isArray(given.outerFolds) ? given.outerFolds.map((fold) => fold?.search?.bestEstimator) : [])].filter(Boolean);
    const learnt = models.map(byRows);
    const changed = [...new Set(learnt.flatMap((rows) => rows ?? []).filter(({ is }) => !is).map(({ id }) => id))];
    if (changed.length) throw refuse(`${given.outerFolds ? "its models were" : "its model was"} fitted on other spectra under the ${changed.length === 1 ? "ID" : "IDs"} ${listed(changed)}`);
    if (learnt.length && learnt.every(Boolean)) return true;
    if (ids !== null && !ids.some((id) => testIds.has(id))) return true;
    const own = agrees();
    if (own === false && heldBack && testIds.size) throw reportError(code, `The ${what} may be of the test samples, which have the same IDs as those of ${set} (${listed([...testIds])}), and the results of the test set are held back: ${other}.${wayOut}`);
    if (own === undefined && heldBack && (testIds.size || ids === null)) throw reportError(code, `The ${what} may be of the test samples, whose results are held back: ${ids === null ? "it does not say which samples it was made of" : `they have the same IDs as those of ${set} (${listed([...testIds])}), and it keeps nothing that tells which it was made of`}. ${better}.${wayOut}`);
    return own === true;
  }

  /** The search that a report shows: the option `search`, or a search that was given as the cross-validation. */
  const searchOf = ({ search, crossValidation }) => (search !== undefined && search !== null ? search : crossValidation?.bestCV || Array.isArray(crossValidation?.models) ? crossValidation : null);

  /** The place in search.results of the candidate that it chose, or -1. A search of combinations of windows ranks them stage by stage, so each stage has a first: its choice is the one with its windows, components and recipe. */
  function chosenIn({ results, bestIndex, bestInterval, selectedIntervals, bestComponents, bestRecipe }) {
    if (!Array.isArray(results)) return -1;
    if (bestIndex !== undefined) return bestIndex;
    const windows = Array.isArray(selectedIntervals) ? String(selectedIntervals) : null;
    if (windows === null && bestInterval === undefined) return results.findIndex(({ rank }) => rank === 1);
    return results.findIndex((row) => passed(row) && (windows === null ? row.interval === bestInterval : String(row.intervals) === windows) && row.components === bestComponents && row.recipe === bestRecipe);
  }

  function checkSearch(name, search) {
    if (search instanceof Promise) throw reportError("Search", `search of ${name} is still running: write await in front of it.`);
    const rows = Object(search).results ?? Object(search).models;
    if (!isRecord(search) || !Array.isArray(rows) || !rows.every(isRecord)) throw reportError("Search", `search of ${name} must be the result of plsPathSearch(), gridSearch(), randomSearch(), screenPLS() or an interval search; got ${isRecord(search) ? "an object without a list of results" : shown(search)}.`);
    if (search.bestEstimator?.classes || search.classes || search.bestCV?.predictions?.labels || search.bestCV?.pooledPredictions?.labels || search.bestPredictions?.labels) throw reportError("Search", `search of ${name} is of classifiers, and this report is of a model that predicts numbers.`);
  }

  /** The names of the responses that a search is of; none where it kept neither predictions nor a model. */
  function responsesOf({ bestCV, bestPredictions, bestEstimator }) {
    const said = [bestCV?.predictions, bestCV?.pooledPredictions, bestPredictions, bestEstimator].find((one) => one && ("responseName" in one || Array.isArray(one.responseNames)));
    return said ? (said.responseNames ?? [said.responseName]) : [];
  }

  const passed = ({ status }) => status === undefined || status === "passed";
  /** How the search split the data, in words. */
  function designOf(search) {
    const { method, numFolds, numSplits, foldIds, splits } = search;
    const count = numSplits ?? numFolds;
    if (!Number.isInteger(count)) return "";
    return !foldIds && splits ? `${countOf(count, "split")}` : `${countOf(count, "fold")}${typeof method === "string" && method !== "foldIds" ? ` (${method})` : ""}`;
  }

  /**
   * A search as a table: { rows, caption, failed (how many of its models could not
   * be fitted), direction, facts: [[name, value]], chosen (the model it chose in
   * words, or null), several (how many responses its score is of), certain }.
   * Candidates count from 1.
   */
  function selectionOf(search, unit, certain) {
    const direction = search.direction === "maximize" ? "maximize" : "minimize";
    const list = search.models ?? search.results;
    const scoring = typeof search.scoring === "function" ? search.scoring.name || "a function of the caller" : String(search.scoring ?? "rmse");
    const { predictions, pooledPredictions } = search.bestCV ?? {};
    const several = (predictions ?? pooledPredictions)?.responseNames?.length ?? 1;
    // (A mean over several responses, which may have other units, has none.)
    const inUnit = unit && scoring === "rmse" && several === 1 ? ` (${unit})` : "";
    let rows;
    let caption;
    if (search.models) {
      // (Of a screen PATworks draws the models that could be fitted.)
      const { maxRatio, rmsecvLimit } = search.thresholds ?? {};
      rows = list.filter(passed).sort((a, b) => a.rank - b.rank).map((row) => ({ ModelID: row.modelId, Pipeline: row.recipe, NumComponents: row.numComponents, NumVariables: row.numVariables, RMSECV: row.rmsecv, RMSEC: row.rmsec, Ratio: row.ratio, Rank: row.rank, IsPareto: row.isPareto, InSweetSpot: row.inSweetSpot, IsChosen: row.modelId === search.bestModelId }));
      caption = `Screened models${unit ? ` (errors in ${unit})` : ""}: Ratio = RMSECV / RMSEC; IsPareto: no other model has both a smaller error and a smaller ratio${Number.isFinite(rmsecvLimit) && Number.isFinite(maxRatio) ? `; InSweetSpot: RMSECV up to ${number(rmsecvLimit)} and a ratio up to ${number(maxRatio)}` : ""}`;
    } else {
      const parameters = [...new Set(list.flatMap(({ parameters: own }) => (isRecord(own) ? Object.keys(own) : [])))];
      const names = columnNames(parameters, ["Candidate", "Interval", "Stage", "Intervals", "Preprocessing", "NumComponents", "Score", "Rank", "Status", "IsChosen"]);
      const at = (value) => (Number.isInteger(value) ? value + 1 : null);
      const chosen = chosenIn(search);
      const inStages = list.some((row) => "stage" in row);
      rows = list.map((row, k) => ({
        ...("candidate" in row ? { Candidate: at(row.candidate) } : {}), ...("interval" in row ? { Interval: at(row.interval) } : {}), ...(inStages ? { Stage: row.stage } : {}), ...(Array.isArray(row.intervals) ? { Intervals: row.intervals.map(at).join(" ") } : {}), ...("recipe" in row ? { Preprocessing: at(row.recipe) } : {}),
        ...Object.fromEntries(parameters.map((key, j) => [names[j], typeof row.parameters?.[key] === "number" ? row.parameters[key] : settingText(row.parameters?.[key])])),
        ...("components" in row ? { NumComponents: row.components } : {}),
        Score: row.score ?? row.selectionScore ?? NaN, Rank: row.rank ?? NaN, Status: row.status ?? "passed", IsChosen: k === chosen,
      }));
      caption = `Every candidate of the search: Score = ${scoring}${inUnit} in cross-validation${designOf(search) ? `, ${designOf(search)}` : ""}; ${direction === "maximize" ? "higher" : "lower"} is better; candidates count from 1${inStages ? "; Rank is within the stage, as each stage of the search compares combinations of another number of windows; IsChosen is the best of all" : ""}`;
    }
    const best = search.bestNumComponents ?? search.bestComponents;
    const steps = Array.isArray(search.bestSteps) ? search.bestSteps.map((step) => stepName(step?.op) ?? String(step?.op)).join(" + ") || "none" : null;
    const facts = [
      ["BestNumComponents", best], ["BestScore", search.bestScore], ["BestModelID", search.bestModelId], ["Scoring", scoring], ["ScoreTolerance", search.scoreTolerance],
      ["BestPreprocessing", steps], ["BestParameters", isRecord(search.bestParameters) ? Object.entries(search.bestParameters).map(([key, value]) => `${key}: ${settingText(value)}`).join("; ") : undefined], ["Cross-validation", designOf(search)],
    ].filter(([, value]) => value !== undefined && value !== null && value !== "" && !Number.isNaN(value));
    return {
      rows, caption, screen: Boolean(search.models), failed: list.filter((row) => !passed(row)).length, direction, facts, certain,
      chosen: search.bestEstimator?.predict ? describedModel(search.bestEstimator).text : null,
      several,
    };
  }

  function selectionPage({ builder, note, plain, lacking, draw }, e) {
    builder.addSection("Model selection");
    if (!e.selection) {
      note("How to read: this section shows how the model was chosen. It needs the result of the search: `{ search }`, of `plsPathSearch()`, `gridSearch()` or `screenPLS()`.");
      lacking("selection");
      return;
    }
    const { rows, caption, failed, direction, facts, several, chosen } = e.selection;
    note(`How to read: a ${direction === "maximize" ? "higher score" : "lower cross-validated error"} is better, but prefer the fewest components whose ${direction === "maximize" ? "score is close to the highest" : "error is close to the lowest"}; the chosen model is marked. The best of many is a little too good: it was chosen for it.`);
    lacking("selection");
    draw("screening", "cvCurve", "candidates");
    builder.addKeyValue(facts.map(([name]) => name), facts.map(([, value]) => value), { caption: "Search result" });
    if (several > 1) plain(`The score of the search is of ${several} responses together, not of ${e.response.name} alone.`);
    if (chosen) plain(`The search chose ${chosen}; the model of this report is ${e.model.text}.`);
    builder.addTable(rows, { caption, maxRows: 100 });
    if (failed) plain(`${countOf(failed, "candidate")} could not be fitted or scored${e.selection.screen ? `, and ${isAre(failed)} not in the table` : ""}.`);
  }

  // ---- errors per group (groupErrors() in calibration.m)

  /** Number, RMSE and bias per group and set: [{ Group, Set, N, RMSE, Bias }]; sets: [{ set, labels, reference, predicted }]. */
  function groupErrors(sets) {
    return sets.flatMap(({ set, labels, reference, predicted }) => {
      const scale = magnitude(reference);
      const groups = new Map();
      labels.forEach((label, i) => {
        const error = predicted[i] - reference[i];
        if (!Number.isFinite(error)) return;
        const own = groups.get(label) ?? { n: 0, sum: 0, squares: 0 };
        groups.set(label, { n: own.n + 1, sum: own.sum + error, squares: own.squares + error ** 2 });
      });
      return [...groups].map(([Group, { n, sum, squares }]) => ({ Group, Set: set, N: n, RMSE: cleaned(Math.sqrt(squares / n), scale), Bias: cleaned(sum / n, scale) }));
    });
  }

  // ---- Diagnostics

  /** The ten largest errors of the most honest predictions (largestErrors() in calibration.m): sets [{ set, ids, reference, predicted }], the most honest last. */
  function largestErrors(sets) {
    const { set, ids, reference, predicted } = sets.findLast(({ reference: own }) => own.some(Number.isFinite));
    const scale = magnitude(reference);
    return Array.from(ids, (SampleID, i) => ({ SampleID, Set: set, Reference: reference[i], Predicted: predicted[i], Error: cleaned(predicted[i] - reference[i], scale) }))
      .filter(({ Error: error }) => Number.isFinite(error))
      .sort((a, b) => Math.abs(b.Error) - Math.abs(a.Error))
      .slice(0, 10);
  }

  /** The quarters of the outlier map (outlierMap.m). */
  const quadrant = (highT2, highQ) => (highT2 ? (highQ ? "bad leverage" : "good leverage") : highQ ? "orthogonal outlier" : "regular");
  /** The samples outside the limit of T² for new samples or that of Q, whatever set they are of (flaggedSamples() in calibration.m). */
  const outsideRows = (samples, { t2, q }) => samples.map(({ id, set, ...own }) => ({ SampleID: id, Set: set, T2: own.t2, Q: own.q, Quadrant: quadrant(own.t2 > t2, own.q > q) })).filter(({ Quadrant }) => Quadrant !== "regular");

  /** Cook's distance of the calibration samples for the response that the report is of (a model of several needs the references of all in `cal`), the largest first: { limit, rows: [{ SampleID, CooksDistance, Leverage, AboveLimit }], undefined: how many have none }. */
  async function cooksOf(fitted, cal, ids, chosen) {
    if (typeof fitted.cooksDistance !== "function") throw missing(fitted.base && fitted.rotation ? "Cook's distance is of the model before the rotation: give model.base" : "Cook's distance needs a model that ends with pls(), pcr() or mlr()");
    if (!ofTheFit(ids, cal)) throw missing("Cook's distance is defined for the samples that the model was fitted on, and cal does not hold these");
    const rows = fitted.numOmittedRows ? fitted.calibration.ids : ids;
    const found = await fitted.cooksDistance(cal.select(rows));
    const result = found.perResponse?.[placeOf(fitted.responseNames, chosen)] ?? found;
    const order = (v) => (Number.isFinite(v) ? v : -Infinity);
    return {
      limit: result.criticalValue,
      rows: result.rows.map((row) => ({ SampleID: row.id, CooksDistance: row.cooksDistance, Leverage: row.leverage, AboveLimit: row.cooksDistance > result.criticalValue })).sort((a, b) => order(b.CooksDistance) - order(a.CooksDistance)),
    };
  }

  function diagnosticsPage({ builder, note, lacking, draw }, e, bracket) {
    const { limits, diagnostics } = e;
    const { cooks, outside, errors } = diagnostics;
    builder.addSection("Diagnostics");
    const percent = (v) => `${number(100 * v)} %`;
    const hint = limits
      ? `samples right of the T² limit are extreme within the model, samples above the Q limit contain structure the model lacks; both limits (${percent(limits.confidence)}) are set on the calibration data, so about ${percent(1 - limits.confidence)} of samples per limit fall outside by chance. The map and the table use the T² limit in its form for new samples for every sample${limits.ofFit ? "; the Summary counts the calibration samples against the slightly lower form that is exact for them" : ""}.`
      : "the table lists the samples with the largest prediction errors; look for a shared cause (a batch, a date, an extreme reference value).";
    note(`How to read: ${hint}${cooks ? " Cook's distance shows which calibration samples move the model most." : ""}`);
    draw("outlierMap");
    if (limits) {
      const level = percent(limits.confidence);
      builder.addTable(outside, { caption: `Samples outside the T² limit (${number(limits.t2)}: the ${level} limit for new samples, applied here to every sample) or the Q limit (${number(limits.q)})${limits.ofFit ? `; the Summary counts the calibration samples against the ${level} T² limit for calibration samples (${number(limits.t2Calibration)})` : ""}. Good leverage: beyond T² alone; orthogonal outlier: beyond Q alone; bad leverage: beyond both`, maxRows: 100 });
    } else builder.addTable(errors, { caption: `Largest prediction errors${bracket}: Error = Predicted − Reference; at most 10 samples` });
    draw("cooks");
    if (cooks) builder.addTable(cooks.rows, { caption: `Cook's distance of the calibration samples, the largest first; AboveLimit: more than 4/n (${number(cooks.limit)}), a line for a closer look and no test`, maxRows: 20 });
    lacking("diagnostics");
  }

  // ---- Interpretation

  /** What the variables of a model are called: { axis, columns (places among those of the data), names }, each a list or null. */
  const variablesOf = (fitted, p) => ({ axis: fitted.outputAxis?.length === p ? fitted.outputAxis : null, columns: fitted.keptColumns?.length === p ? fitted.keptColumns : null });

  /** The regression vector for the response that the report is of, in the preprocessed space (coefficients.m). */
  function coefficientsOf(fitted, chosen) {
    const each = fitted.details?.perResponse; // (of an lssvm() of several, by themselves)
    if (each) return coefficientsOf({ coef: each[placeOf(fitted.responseNames, chosen)].coef }, chosen);
    const own = fitted.coef ?? fitted.details?.coef;
    const q = fitted.responseNames?.length ?? 1;
    if (!own?.length || own.length % q || typeof own[0] !== "number") throw missing("this model has no regression vector");
    const p = own.length / q;
    const k = q > 1 ? placeOf(fitted.responseNames, chosen) : 0;
    return Float64Array.from({ length: p }, (_, j) => own[k * p + j]);
  }

  /** The loadings of the first components, at most three: { word ("LV" or "PC"), values: a list per component, explained: percent of X per component, or null }. */
  async function loadingsOf(fitted) {
    let columns;
    let explained = null;
    if (typeof fitted.latentVariables === "function") {
      const { numComponents: a, xLoadings, explainedXVarianceRatio, explainedVarianceRatio } = await fitted.latentVariables();
      columns = Array.from({ length: a }, (_, k) => Float64Array.from({ length: xLoadings.length / a }, (__, j) => xLoadings[j * a + k]));
      explained = explainedXVarianceRatio ?? explainedVarianceRatio ?? null;
    } else if (fitted.base && fitted.rotation) {
      const { numComponents: a, loadings, explainedXVarianceRatio } = fitted;
      columns = Array.from({ length: a }, (_, k) => loadings.filter((_, i) => i % a === k));
      explained = explainedXVarianceRatio;
    } else {
      const rows = fitted.details?.xLoadings;
      if (!Array.isArray(rows?.[0])) throw missing("loadings need a model with latent variables, such as pls() or pcr()");
      columns = rows[0].map((_, k) => Float64Array.from(rows, (row) => row[k]));
    }
    return { word: wordOf(fitted), values: columns.slice(0, 3), explained: explained && Array.from(explained).slice(0, 3) };
  }
  const wordOf = (fitted) => ((fitted.base ?? fitted).modelType === "pcr" ? "PC" : "LV");

  /** The scores of the samples of both sets: { word, rows: [{ SampleID, Set, LV1, ... }] }. */
  async function scoresOf(fitted, cal, test) {
    if (typeof fitted.transform !== "function") throw missing("scores need a model with latent variables, such as pls() or pcr()");
    const word = wordOf(fitted);
    const rows = [];
    for (const [set, data] of [["calibration", cal], ["test", test]]) {
      if (!data) continue;
      const { ids, scores } = await fitted.transform(data);
      const a = scores.length / ids.length;
      ids.forEach((SampleID, i) => rows.push({ SampleID, Set: set, ...Object.fromEntries(Array.from({ length: a }, (_, k) => [`${word}${k + 1}`, scores[i * a + k]])) }));
    }
    return { word, rows };
  }

  /**
   * For a model with neither a regression vector nor VIP: how much its error grows
   * when a region of the spectra, at most twelve of them, is shuffled between the
   * samples (permutationEvidence() in calibration.m). On the test set when it has
   * five reference values, which it never has while they are held back; else on cal.
   */
  async function importanceOf(fitted, cal, test, reference, response) {
    const onTest = Boolean(test) && finite(reference).length >= 5;
    const [data, y] = onTest ? [test, reference] : [cal, cal.y];
    const p = data.cols;
    let usable = Array.from(y.keys()).filter((i) => Number.isFinite(y[i]) && data.X.subarray(i * p, (i + 1) * p).every(Number.isFinite));
    const limit = 200; // rows: keeps the number of predictions small
    if (usable.length > limit) usable = Array.from({ length: limit }, (_, k) => usable[Math.round((k * (usable.length - 1)) / (limit - 1))]);
    if (usable.length < 5) throw reportError("TooFewSamples", "Permutation importance needs at least 5 samples with finite spectra and reference values.");
    const count = Math.min(p, 12);
    const edges = Array.from({ length: count + 1 }, (_, k) => Math.round((k * p) / count));
    const text = (v) => sprintfG(v, 5);
    const names = columnNames(Array.from({ length: count }, (_, k) => [data.axis[edges[k]], data.axis[edges[k + 1] - 1]].map(text)).map(([a, b]) => (a === b ? a : `${a}–${b}`)), []);
    const [numRepeats, seed] = [5, 2300];
    const result = await permutationImportance(fitted, data.take(usable), { variableGroups: names.map((_, k) => Array.from({ length: edges[k + 1] - edges[k] }, (__, j) => edges[k] + j)), variableGroupNames: names, numRepeats, seed, reference: Float64Array.from(usable, (i) => y[i]), ...(response === null ? {} : { response }) });
    return {
      result, source: onTest ? "test set" : "calibration set (optimistic: the model was fitted to it)", numRepeats, seed, numRows: usable.length,
      rows: names.map((Region, k) => ({ Region, MeanIncreaseOfRMSE: result.meanImportance[k], SD: result.standardDeviation[k] })),
    };
  }

  /**
   * Runs of neighbouring variables for which `holds`, with the largest of `values`
   * in each: [{ From, To, NumVariables, Highest, At }], along the axis. null where
   * the variables have no axis.
   */
  function regionsOf({ axis, columns }, values, holds) {
    if (!axis) return null;
    const runs = [];
    for (let j = 0; j < values.length; j++) {
      if (!holds(j)) continue;
      const run = runs.at(-1);
      if (run && run.last === j - 1 && (!columns || columns[j] === columns[j - 1] + 1)) run.last = j;
      else runs.push({ first: j, last: j, at: j });
      if (values[j] > values[runs.at(-1).at]) runs.at(-1).at = j;
    }
    return runs.map(({ first, last, at }) => ({ From: axis[first], To: axis[last], NumVariables: last - first + 1, Highest: values[at], At: axis[at] }));
  }
  /** The first columns of a table with a row per variable. */
  const variableAt = ({ axis, names }, j) => ({ Variable: j + 1, ...(axis ? { Axis: axis[j] } : names ? { Name: names[j] } : {}) });

  function interpretationOf(fitted, { coefficients, vip, loadings, scores, importance }) {
    const p = coefficients?.length ?? vip?.scores.length ?? loadings?.values[0].length ?? 0;
    const variables = { ...variablesOf(fitted, p), names: vip?.names ?? null };
    const rows = Array.from({ length: p }, (_, j) => ({
      ...variableAt(variables, j), ...(coefficients ? { Coefficient: coefficients[j] } : {}), ...(vip ? { VIP: vip.scores[j] } : {}),
      ...(loadings ? Object.fromEntries(loadings.values.map((values, k) => [`Loading${loadings.word}${k + 1}`, values[j]])) : {}),
    }));
    const by = (values) => Array.from(values.keys()).sort((a, b) => Math.abs(values[b]) - Math.abs(values[a])).slice(0, 10);
    const regions = vip && regionsOf(variables, vip.scores, (j) => vip.scores[j] > 1);
    const leading = regions ? null : vip ? by(vip.scores).map((j) => ({ ...variableAt(variables, j), VIP: vip.scores[j] })) : coefficients ? by(coefficients).map((j) => ({ ...variableAt(variables, j), Coefficient: coefficients[j] })) : null;
    return { has: { coefficients: Boolean(coefficients), vip: Boolean(vip), loadings: Boolean(loadings), scores: Boolean(scores), importance: Boolean(importance) }, explained: loadings?.explained ?? null, word: loadings?.word ?? null, rows, regions, leading, scores: scores?.rows ?? null, importance };
  }

  /** What to look for in what there is (interpretationHint() in calibration.m). */
  function interpretationHint({ coefficients, vip, loadings, scores, importance }) {
    const parts = [
      ...(coefficients && vip ? ["the regression vector and VIP show which variables drive the prediction (VIP above 1: more than average)"] : coefficients ? ["the regression vector shows which variables drive the prediction"] : vip ? ["VIP shows which variables drive the prediction (above 1: more than average)"] : []),
      ...(loadings ? ["loadings show what each component describes"] : []), ...(scores ? ["scores show how the samples group"] : []),
    ];
    const hint = parts.length ? `How to read: ${parts.join("; ")}. All are in the preprocessed space.` : "";
    const permuted = "permutation importance shows how much the prediction error grows when a region of variables is shuffled between samples: the larger, the more the model relies on that region (correlated regions share their importance).";
    if (importance) return hint ? `${hint} The model has no regression vector, so ${permuted}` : `How to read: ${permuted}`;
    return hint || "How to read: this model has no regression vector, loadings or scores to show; the reasons are listed below.";
  }

  function interpretationPage({ builder, note, lacking, draw }, e, axis, bracket) {
    const { has, explained, word, rows, regions, leading, scores, importance } = e.interpretation;
    builder.addSection("Interpretation");
    note(interpretationHint(has));
    draw("coefficients", "vip", "loadings", "scores", "importance");
    const where = `Axis: ${axis}`;
    const together = e.response?.together > 1 ? `of the ${e.response.together} responses together` : ""; // (the VIP of the model: that of the Uncertainty section is of one response)
    if (has.vip && e.response?.together > 1) note(`The VIP is of the ${e.response.together} responses that the model predicts together, not of ${e.response.name} alone.`);
    if (regions?.length) builder.addTable(regions.map(({ Highest, ...row }) => ({ From: row.From, To: row.To, NumVariables: row.NumVariables, HighestVIP: Highest, At: row.At })), { caption: `Regions with a VIP ${together && `${together} `}above 1 (${axis})`, maxRows: 30 });
    if (leading?.length) builder.addTable(leading, { caption: `The variables with the ${has.vip ? `highest VIP${together && ` ${together}`}` : "largest coefficients"}, at most 10${rows.some((row) => "Axis" in row) ? ` (${where})` : ""}` });
    if (rows.length) {
      const parts = [has.coefficients && "regression vector", has.vip && `variable importance (VIP${together && ` ${together}`})`, has.loadings && `loadings of the first components${explained ? ` (${explained.map((v, k) => `${word}${k + 1} ${sprintfG(100 * v, 3)} % of X`).join(", ")})` : ""}`].filter(Boolean);
      builder.addTable(rows, { caption: `${capital(parts.join(", "))}, for each variable that reaches the model${rows.some((row) => "Axis" in row) ? ` (${where})` : ""}`, maxRows: 20 });
    }
    if (scores) builder.addTable(scores, { caption: `Scores of ${scores.some(({ Set: set }) => set === "test") ? "calibration and test samples" : "the calibration samples"}` });
    if (importance) builder.addTable(importance.rows, { caption: `Permutation importance on the ${importance.source}: increase of RMSE${bracket} when a region is shuffled between samples (${axis}; mean and SD of ${importance.numRepeats} shuffles, seed ${importance.seed}, ${countOf(importance.numRows, "sample")})` });
    lacking("interpretation");
  }

  // ---- Uncertainty (addBootstrap() in calibration.m, bootstrap.m)

  function checkBootstrap(name, given) {
    if (given instanceof Promise) throw reportError("Bootstrap", `bootstrap of ${name} is still running: write await in front of bootstrapPLS().`);
    if (!isRecord(given) || !Number.isFinite(given.confidence) || !["vip", "regressionCoefficients", "loadings", "weights"].some((key) => given[key]?.original?.values)) throw reportError("Bootstrap", `bootstrap of ${name} must be the result of bootstrapPLS() or bootstrapPCA(); got ${isRecord(given) ? "an object without intervals" : shown(given)}.`);
  }

  /** Which column of its regression coefficients and VIP is of the response `chosen`. */
  function responseIn(given, chosen) {
    if (!(given.responseNames?.length > 1)) return 0;
    const k = placeOf(given.responseNames, chosen);
    if (k < 0) throw reportError("Bootstrap", `The bootstrap has no response ${shown(chosen.name)} (it has ${listed(given.responseNames)}). Give one of this model.`);
    return k;
  }

  /** The values of one column of a matrix, row by row. */
  const columnOf = ({ values, rows, cols }, k) => Float64Array.from({ length: rows }, (_, j) => values[j * cols + k]);

  /** Of how many responses the model is and the bootstrap, where these differ, or null. */
  function otherResponses(given, { responseNames }) {
    const [model, bootstrap] = [responseNames?.length ?? 1, given.responseNames?.length ?? 1];
    return given.type === "PCA" || model === bootstrap ? null : { model, bootstrap };
  }

  /** Whether it is of the model, by the number of responses and the regression vector of the one that the report is of: true, false, or null where one of them has no such vector. */
  function sameModel(given, coefficients, fitted, chosen) {
    if (otherResponses(given, fitted)) return false;
    const block = given.regressionCoefficients?.original;
    if (!block?.values || !coefficients) return null;
    const own = columnOf(block, responseIn(given, chosen));
    const scale = magnitude(coefficients);
    return own.length === coefficients.length && coefficients.every((v, j) => Math.abs(v - own[j]) <= 1e-6 * scale);
  }

  /**
   * A bootstrap as tables: { facts, bands: [{ quantity, rows, significant (how many
   * variables), regions }], warnings, same (sameModel()), otherResponses, certain },
   * of the response `chosen` where it has several. VIP is
   * significant where its lower bound is above 1, the others where the interval
   * leaves out 0.
   */
  function uncertaintyOf(given, coefficients, certain, fitted, chosen) {
    const k = responseIn(given, chosen);
    const several = given.responseNames?.length > 1;
    const p = (given.vip ?? given.regressionCoefficients ?? given.loadings ?? given.weights).original.rows;
    const variables = { axis: given.featureAxis?.length === p ? given.featureAxis : null, columns: given.keptColumns?.length === p ? given.keptColumns : null, names: null };
    const band = (quantity, key, above, column = 0) => {
      const { original, lower, upper, simultaneousLower, simultaneousUpper } = given[key];
      // (Loadings and weights: of the first component, as PATworks draws them.)
      const at = (matrix, j) => matrix?.values?.[j * matrix.cols + column] ?? NaN;
      const significant = Array.from({ length: p }, (_, j) => (above === null ? at(lower, j) > 0 || at(upper, j) < 0 : at(lower, j) > above));
      const estimates = Float64Array.from({ length: p }, (_, j) => at(original, j));
      return {
        quantity, significant: significant.filter(Boolean).length,
        rows: Array.from({ length: p }, (_, j) => ({ ...variableAt(variables, j), Estimate: estimates[j], Lower: at(lower, j), Upper: at(upper, j), SimultaneousLower: at(simultaneousLower, j), SimultaneousUpper: at(simultaneousUpper, j), Significant: significant[j] })),
        regions: above === null ? null : regionsOf(variables, estimates, (j) => significant[j]),
      };
    };
    const ofIt = several ? ` for ${chosen.name}` : "";
    const bands = [...(given.vip ? [band(`VIP${ofIt}${several ? " alone" : ""}`, "vip", 1, k)] : []), ...(given.regressionCoefficients ? [band(`Regression coefficient${ofIt}`, "regressionCoefficients", null, k)] : [])];
    if (!bands.length) bands.push(given.loadings ? band("Loading of the first component", "loadings", null) : band("Weight of the first component", "weights", null));
    const facts = [["Type", given.type], ["NumComponents", given.numComponents], ["NumBootstraps", given.numBootstraps], ["NumValid", given.numValid], ["Method", given.method], ["Resample", given.resample], ["Confidence", given.confidence], ["Seed", given.seed], ["Out-of-bag RMSE", several ? given.oobPrediction?.rmsePerResponse?.[k] : given.oobPrediction?.rmse]].filter(([, value]) => ["string", "number"].includes(typeof value) && value !== "");
    return { facts, bands, warnings: Array.isArray(given.warnings) ? given.warnings.map(String) : [], confidence: given.confidence, same: sameModel(given, coefficients, fitted, chosen), otherResponses: otherResponses(given, fitted), certain };
  }

  function uncertaintyPage({ builder, note, list, lacking, draw }, e, axis) {
    builder.addSection("Uncertainty");
    if (!e.uncertainty) {
      note("How to read: this section shows how stable the model is under resampling. It needs a bootstrap: `{ bootstrap }`, of `bootstrapPLS()`.");
      lacking("uncertainty");
      return;
    }
    const { facts, bands, warnings, confidence } = e.uncertainty;
    note("How to read: the inner band (Lower and Upper in the table) holds for each variable by itself, the wider one (SimultaneousLower and SimultaneousUpper) for all variables at once; variables whose interval excludes zero (or stays above 1 for VIP) matter beyond resampling noise.");
    lacking("uncertainty");
    draw("bootstrap");
    builder.addKeyValue(facts.map(([name]) => name), facts.map(([, value]) => value), { caption: "Bootstrap settings" });
    for (const { quantity, rows, significant, regions } of bands) {
      const with_ = rows.some((row) => "Axis" in row) ? ` (Axis: ${axis})` : "";
      if (regions?.length) builder.addTable(regions.map((row) => ({ From: row.From, To: row.To, NumVariables: row.NumVariables, HighestVIP: row.Highest, At: row.At })), { caption: `Regions whose ${quantity} stays above 1 in ${number(100 * confidence)} % intervals (${axis})`, maxRows: 30 });
      builder.addTable(rows, { caption: `${quantity} with ${number(100 * confidence)} % bootstrap intervals${with_}: ${significant} of ${countOf(rows.length, "variable")} ${isAre(significant)} significant, by the interval of each by itself`, maxRows: 20 });
    }
    if (warnings.length) list("What the bootstrap warned of", warnings.map((sentence) => ({ flagged: false, sentence })));
  }

  return { checkBootstrap, checkRows, checkSearch, chosenIn, coefficientsOf, cooksOf, diagnosticsPage, groupErrors, importanceOf, interpretationOf, interpretationPage, largestErrors, loadingsOf, otherResponses, outsideRows, responseIn, responsesOf, sameModel, scoresOf, searchOf, selectionOf, selectionPage, uncertaintyOf, uncertaintyPage };
}

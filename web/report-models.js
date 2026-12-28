// The reports of a fitted model as one page to save (pw.report.calibration and
// pw.report.classification; that of a validation is in report-validation.js):
// what its page says is worked out first, as data, from the model's
// predictions; then the page is made of it with the builder of reports.js, where
// the form of a report (a content) is explained. Nothing is refitted. No DOM.
// patworks.js loads this file with the first call.

import { spectrumMark } from "./batches.js";
import { stepName, walkSteps } from "./contract.js";
import { functions as figureFunctions } from "./report-figures.js";
import { functions as partFunctions } from "./report-parts.js";
import { functions as reportFunctions, whole } from "./reports.js";
import { functions as validationFunctions } from "./report-validation.js";
import { entryLabel } from "./sample-table.js";

export function functions(needs) {
  const { API_VERSION, Dataset, PatworksError, buildId, findColumn, labelsOf, nativeScore, numbersOf, onlyOptions, permutationImportance, plots, regressionStatistics, resolveSteps, responsePlace, rowsOfFit, scoreResponse, shown, sprintfG, stable, writtenApart } = needs;
  const { badOption, draft, reportError, settingsFile, textGiven, titleOf } = reportFunctions(needs);

  // -------------------------------- the evidence of a calibration, as data

  const mismatch = (message) => new PatworksError("RESPONSE_MISMATCH", `${message} (patworks:plot:ResponseMismatch)`, { id: "patworks:plot:ResponseMismatch" });

  /** A count with the noun that fits it: "1 sample", "3 samples". */
  const countOf = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const isAre = (n) => (n === 1 ? "is" : "are");
  const percent = (fraction) => `${sprintfG(100 * fraction, 4)} %`;
  const capital = (text) => text[0].toUpperCase() + text.slice(1);
  /** Up to six names, then how many more. */
  const listed = (names) => names.slice(0, 6).join(", ") + (names.length > 6 ? ` and ${names.length - 6} more` : "");
  const largest = (list) => list.reduce((most, v) => (v > most ? v : most), -Infinity);
  const smallest = (list) => list.reduce((least, v) => (v < least ? v : least), Infinity);
  const finite = (list) => Array.from(list).filter(Number.isFinite);
  const magnitude = (list) => finite(list).reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  /** An error that is zero but for rounding, against the largest reference value, as 0 (zeroToRounding.m). */
  const cleaned = (value, scale) => (Math.abs(value) < 1e-12 * scale ? 0 : value);

  /**
   * A name as it is compared: no case, no space around it. "" for a response
   * without a name of its own ("y" is what the engine calls one, "response"
   * what the readers of spectra do).
   */
  const nameKey = (name) => {
    const key = String(name ?? "").trim().toLowerCase();
    return key === "y" || key === "response" ? "" : key;
  };
  /** The place among `names` of the response `name`, which stands in its own dataset with `beside`, or -1: as it is written, else in any case, but never one of two ("CO" and "Co"). One without a name is at none. */
  const namedAt = (names, name, beside) => (nameKey(name) === "" ? -1 : responsePlace(names, name, beside));

  /**
   * Prediction metrics of one set (metricsRow.m), of the pairs that both have:
   * PATworks' predictionMetrics, the standard error of the slope and
   * RPD = SD / RMSE. null without a pair.
   */
  function metricsRow(set, metric, reference, predicted) {
    const pairs = Array.from(reference, (y, i) => i).filter((i) => Number.isFinite(reference[i]) && Number.isFinite(predicted[i]));
    if (!pairs.length) return null;
    const y = Float64Array.from(pairs, (i) => reference[i]);
    const s = scoreResponse(y, Float64Array.from(pairs, (i) => predicted[i]));
    const mean = y.reduce((sum, v) => sum + v, 0) / y.length;
    const scale = magnitude(y);
    const rmse = cleaned(s.rmse, scale);
    return {
      set, metric, n: y.length, rmse, sep: cleaned(s.sep, scale), bias: cleaned(s.bias, scale), r2: s.r2, slope: s.slope,
      intercept: cleaned(s.bias + mean * (1 - s.slope), scale), syx: cleaned(s.syx, scale), slopeSE: s.syx / Math.sqrt(y.reduce((sum, v) => sum + (v - mean) ** 2, 0)),
      rpdLabel: metric.replace("RMSE", "RPD"), referenceSD: s.referenceSD, rpd: rmse === 0 ? (s.referenceSD > 0 ? Infinity : NaN) : s.rpd,
    };
  }

  /** P(X >= k) of a binomial count: k or more of n, each with probability p. */
  function binomialTail(k, n, p) {
    if (k <= 0) return 1;
    // The side of k that does not hold the middle of the distribution, from k outwards.
    const upper = k > n * p;
    let j = upper ? k : k - 1;
    let log = j * Math.log(p) + (n - j) * Math.log1p(-p);
    for (let i = 1; i <= j; i++) log += Math.log((n - j + i) / i);
    let term = Math.exp(log);
    let sum = 0;
    while (term > 0 && j >= 0 && j <= n) {
      sum += term;
      if (upper) term *= ((n - j++) / j) * (p / (1 - p));
      else term *= (j / (n - --j)) * ((1 - p) / p);
    }
    return upper ? Math.min(1, sum) : Math.max(0, 1 - sum);
  }

  // ---- what is given

  function checkFitted(name, fitted, classifier = false) {
    if (fitted instanceof Promise) throw reportError("Model", `${name} takes a fitted model, and this one is still being fitted: write await in front of fit().`);
    if (fitted && typeof fitted === "object" && typeof fitted.predict !== "function" && typeof fitted.fit === "function") throw reportError("NotFitted", `${name} takes a fitted model, and this is a template: fit it first (await template.fit(cal)).`);
    if (!fitted || typeof fitted !== "object" || typeof fitted.predict !== "function") throw reportError("Model", `${name} takes a fitted ${classifier ? "classifier" : "regression model"} or pipeline; got ${shown(fitted)}.`);
    if (classifier) {
      if (!Array.isArray(fitted.classes) || !fitted.classes.length || !fitted.axis) throw reportError("NotClassifier", `${name} is for a classifier; this ${fitted.modelType ?? "model"} does not tell classes. For a model that predicts numbers there is report.calibration().`);
      return;
    }
    if ("classes" in fitted) throw reportError("NotRegression", `${name} is for a model that predicts numbers; this one is a classifier: report.classification() is for it.`);
    if (!("responseName" in fitted || Array.isArray(fitted.responseNames)) || !fitted.axis) throw reportError("Model", `${name} takes a fitted regression model, which predicts one value for each spectrum of a dataset; this ${fitted.modelType ?? "object"} does not.`);
  }

  function checkSets(name, cal, test) {
    for (const [what, data] of [["cal", cal], ["test", test]]) {
      if (what === "test" && (data === null || data === undefined)) continue;
      if (!(data instanceof Dataset)) throw reportError("Data", `${what} of ${name} must be a dataset${what === "test" ? ", or null for none" : ""}; got ${shown(data)}.`);
    }
    if (test && test.cols !== cal.cols) throw reportError("Data", `test has ${test.cols} variables; cal has ${cal.cols}.`);
  }

  /** Whether these are the names that responses have when nobody named them ("y1", "y2" for several). */
  const unnamed = (names) => (names.length === 1 ? nameKey(names[0]) === "" : names.every((name, j) => name === `y${j + 1}`));
  const quoted = (names) => names.map((name) => shown(name ?? "")).join(", ");

  /**
   * The response that the report is of, by the option `response` (a name, or its
   * place from 0): { at, name (what the report calls it), names (all of cal), cal
   * (with that response alone), complete }. A dataset has one or several.
   * complete(theirs) says of each row of cal whether it has a reference value of
   * every one of the responses `theirs` of a run; null where cal has not all of them.
   */
  function chosenResponse(cal, response) {
    const names = cal.responseNames;
    const at = typeof response === "string" ? (nameKey(response) === "" ? names.findIndex((name) => nameKey(name) === "") : responsePlace(names, response)) : response;
    if (at === -1) throw reportError("NoResponse", `cal has no response ${shown(response)} (it has ${quoted(names)}).`);
    if (!Number.isInteger(at) || !(at in names)) throw reportError("NoResponse", `response must be a name, or a place from 0 to ${names.length - 1}; got ${shown(response)}.`);
    const own = cal.response(at);
    if (!own.y.some(Number.isFinite)) throw reportError("NoResponse", `cal has no reference values${names.length > 1 ? ` of ${shown(names[at])}` : ""}.`);
    const complete = (theirs) => {
      if (theirs.length < 2) return Array.from(own.y, Number.isFinite);
      const places = names.map((_, j) => placeOf(theirs, { at: j, names }));
      const columns = theirs.map((_, k) => places.indexOf(k));
      return columns.includes(-1) ? null : cal.ids.map((_, i) => columns.every((j) => Number.isFinite(cal.Y[i * names.length + j])));
    };
    return { at, name: unnamed(names) ? `Response ${at + 1}` : names[at], names, cal: own, complete };
  }

  /**
   * The place among the responses `theirs` of the one that the report is of, or
   * -1: by its name; by its place where a side has no names and there are as many.
   * One name on both sides, such as "y2", and they count as names.
   */
  function placeOf(theirs, { at, names }) {
    const k = namedAt(theirs, names[at], names);
    if (k >= 0 || theirs.length !== names.length || theirs.some((other) => namedAt(names, other) >= 0)) return k;
    return unnamed(theirs) || unnamed(names) ? at : -1;
  }

  /**
   * Of predictions that `what` made ({ ids, values, responseName or
   * responseNames }), those of the response `chosen` (bResponseColumn.m). Different
   * responses are never compared.
   */
  function valuesOf(predictions, what, chosen) {
    const { at, name, names } = chosen;
    const theirs = predictions.responseNames ?? [predictions.responseName ?? ""];
    const q = theirs.length;
    const k = placeOf(theirs, chosen);
    if (k < 0) {
      const known = names.find((one) => namedAt(theirs, one, names) >= 0);
      const advice = known !== undefined ? ` For a report of the other one: response: ${JSON.stringify(known)}.` : q === 1 && names.length > 1 && unnamed(theirs) ? ` If they are the same, give the data with that response alone: cal.response(${JSON.stringify(names[at])}).` : "";
      throw mismatch(`${what} predicts ${quoted(theirs)}, and the reference values of cal are ${shown(nameKey(names[at]) ? names[at] : name)}.${advice}`);
    }
    return q === 1 ? predictions.values : Float64Array.from({ length: predictions.values.length / q }, (_, i) => predictions.values[i * q + k]);
  }

  /** What says that the results of the page's test set are not these. */
  const OTHERS = "say so with confirmation: false";
  const idKey = (id) => String(id).normalize("NFC").trim();
  /**
   * What the page hands to a script as `confirmation` (scriptConfirmation() of
   * app.js), or null: the log of the study on screen in the form of a recipe
   * (exposures null: none is kept), `testIds`, the test samples it is of, and
   * `hidden`: null, or { ids, shown }: every test sample whose results are hidden,
   * here or in another study that a script can read; and { ids, marks } of the
   * samples whose results the page shows, with the mark of each spectrum
   * (spectrumMark() in batches.js): whole, and as the page's own code cuts it.
   */
  const ofPage = (value) => (value !== null && typeof value === "object" && Array.isArray(value.testIds) && "hidden" in value ? value : null);

  /**
   * Whether row i of a dataset is a sample whose results the page shows: by its
   * ID and its whole spectrum as it was measured. An ID alone does not tell:
   * spectra that a script reads by themselves can be numbered from 1 as others are.
   */
  function shownOnPage({ shown: parts }) {
    const places = parts.map(({ ids }) => new Map(ids.map((id, k) => [idKey(id), k])));
    return ({ ids, X, cols }, i) => {
      const at = places.map((place) => place.get(idKey(ids[i])));
      if (at.every((k) => k === undefined)) return false;
      const mark = spectrumMark(X.subarray(i * cols, (i + 1) * cols));
      return at.some((k, part) => k !== undefined && parts[part].marks[k] === mark);
    };
  }

  /**
   * The option `confirmation`, in the form a recipe has it (whether the results
   * of the test set are held back, and the log), or false: no log. Without it
   * the page's own counts, where there is one: then every test set is held back
   * while the page hides one, unless all its samples are known as others. A
   * record that a script gives never stands in for that of the page it runs in.
   * { heldBack, exposures, log: "given", "page", "other" (the page's, of other
   * samples: not to be printed) or "none", checks, and of what the page hides:
   * hiding(dataset): the ids of its rows that may not be used, isHidden(id), known
   * (shownOnPage()), wayOut: what to do when that is wrong, overruled(id): whether the
   * page hides it and the option says otherwise }.
   */
  function confirmationOf(name, option, cal, test) {
    const page = ofPage(globalThis.confirmation) ?? ofPage(option);
    const hidden = page?.hidden ?? null;
    const known = hidden ? shownOnPage(hidden) : () => false;
    const hiddenIds = new Set((hidden?.ids ?? []).map(idKey));
    const isHidden = (id) => hiddenIds.has(idKey(id));
    const unknown = hidden && test ? test.ids.filter((_, i) => !known(test, i)) : [];
    const ofHidden = unknown.filter(isHidden).length;
    const checks = [];
    const byPage = option === undefined || option === null || ofPage(option) !== null;
    const testIds = new Set(page?.testIds.map(idKey));
    const own = Boolean(page?.exposures && (ofPage(option) || test?.ids.some((id) => testIds.has(idKey(id)))));
    const wayOut = hidden ? ` The page hides the results of a test set; if these are other samples, ${OTHERS}.` : "";
    const hiding = (data) => data.ids.filter((id, i) => (isHidden(id) || (hidden && data.roles?.[i] === "test")) && !known(data, i));
    if (byPage) {
      if (unknown.length) {
        checks.push({
          rule: "hidden by the page", flagged: false,
          sentence: ofHidden ? `The page hides the results of ${ofHidden === test.rows ? "these test samples" : `${ofHidden} of these ${test.rows} test samples`}, so this report holds them back. If they are other samples with the same IDs, ${OTHERS}.` : `The page hides the results of a test set, and this report cannot tell whether these samples are of it, under other IDs or changed, so it holds their results back. If they are others, ${OTHERS}.`,
        });
      }
      return { heldBack: unknown.length > 0, overruled: () => false, exposures: own ? page.exposures : null, log: own ? "page" : page?.exposures?.length ? "other" : "none", checks, hiding, isHidden, known, wayOut };
    }
    const { testResultsShown, exposures } = Object(option);
    if (option !== false && typeof testResultsShown !== "boolean") {
      throw new PatworksError("INVALID_OPTION", `confirmation of ${name} must be false, or say whether the test results were shown: { testResultsShown: true or false, exposures }, as a recipe has it; got ${typeof option === "object" ? `testResultsShown ${shown(testResultsShown)}` : shown(option)}.`);
    }
    if (exposures !== undefined && !(Array.isArray(exposures) && exposures.every((entry) => entry !== null && typeof entry === "object"))) throw new PatworksError("INVALID_OPTION", `exposures in confirmation of ${name} must be a list of entries { at, how, model }.`);
    // (The option is a record and no lock: it counts, and the report says that it did.)
    const flag = (rule, sentence) => checks.push({ rule, flagged: true, sentence });
    const open = testResultsShown !== false;
    if (open && unknown.length) flag("hidden by the page", `The page hides the results of ${ofHidden ? "test samples with these IDs" : "a test set"}, and this report shows those of its test samples because its option confirmation says so.`);
    const inCal = open ? cal.ids.filter((id, i) => isHidden(id) && !known(cal, i)) : [];
    if (inCal.length) flag("hidden by the page", `The page hides the results of samples with the IDs of ${countOf(inCal.length, "calibration row")} (${listed(inCal)}), and this report uses them because its option confirmation says so.`);
    const given = option === false ? null : (exposures ?? (own ? page.exposures : null));
    const alike = (a, b) => ["at", "how", "model"].every((key) => a[key] === b[key]);
    const left = own ? page.exposures.filter((entry) => !(given ?? []).some((one) => alike(one, entry))).length : 0;
    if (left) flag("log of the page", `The page keeps a log of looks at the results of test samples with these IDs, and ${left} of its ${countOf(page.exposures.length, "entry", "entries")} ${isAre(left)} not in this report, because its option confirmation ${given ? "gives another log" : "leaves the log out"}.`);
    return {
      heldBack: testResultsShown === false, exposures: given, log: option === false ? "none" : exposures ? "given" : own ? "page" : "none", checks, known, overruled: (id) => open && isHidden(id),
      // (Told to hold back, a report holds back what the page hides too.)
      ...(open ? { hiding: () => [], isHidden: () => false, wayOut: "" } : { hiding: (data) => [...new Set([...data.ids.filter((_, i) => data.roles?.[i] === "test"), ...hiding(data)])], isHidden, wayOut }),
    };
  }

  /**
   * The test set without what tells its results, by a list of what may stay:
   * a field that a dataset gets later is not kept by accident. `forModel` also
   * has the columns about the samples, as a step may read them; it goes to the
   * model alone. Its responses, however many, become one without a name.
   */
  function withoutResults(test, forModel) {
    const { name, axis, axisName, axisUnit, X, ids, roles, sourceRows, groups, groupName, samples } = test;
    return new Dataset({ name: forModel ? name : "", axis, axisName, axisUnit, responseName: "", responseUnit: "", X, y: new Float64Array(ids.length).fill(NaN), ids, roles, sourceRows, source: {}, ...(forModel ? { groups, groupName, samples } : {}) });
  }

  /** Whether row i of one dataset and row k of another have the same spectrum, number for number. */
  function sameSpectrum(a, i, b, k) {
    const p = a.cols;
    if (b.cols !== p) return false;
    for (let j = 0; j < p; j++) if (!Object.is(a.X[i * p + j], b.X[k * p + j])) return false;
    return true;
  }

  /** Whether these two rows can be one spectrum of which one has gaps where the other has values: equal wherever both were measured, which is half of it or more. */
  function sameButForGaps(a, i, b, k) {
    const p = a.cols;
    if (b.cols !== p) return false;
    let measured = 0;
    for (let j = 0; j < p; j++) {
      const [u, v] = [a.X[i * p + j], b.X[k * p + j]];
      if (Number.isNaN(u) || Number.isNaN(v)) continue;
      if (u !== v) return false;
      measured++;
    }
    return 2 * measured >= p;
  }

  /** The rows of `test` whose spectrum is in `cal` too: [{ k, sameId: whether under the same ID }]. */
  function rowsInBoth(cal, test) {
    const p = cal.cols;
    const key = (X, row) => `${X[row * p]} ${X[row * p + (p >> 1)]} ${X[row * p + p - 1]}`;
    const places = new Map();
    cal.ids.forEach((_, i) => {
      const at = key(cal.X, i);
      if (places.has(at)) places.get(at).push(i);
      else places.set(at, [i]);
    });
    return test.ids.flatMap((id, k) => {
      const alike = (places.get(key(test.X, k)) ?? []).filter((i) => sameSpectrum(cal, i, test, k));
      return alike.length ? [{ k, sameId: alike.some((i) => idKey(cal.ids[i]) === idKey(id)) }] : [];
    });
  }

  /**
   * The reference values of the test set for the response `chosen`, matched by
   * name, or by place where a side has no names, with their unit; or why there
   * are none (alignResponses.m).
   */
  function testReferences(chosen, test) {
    const { at, name, names } = chosen;
    const theirs = test.responseNames;
    const none = (note) => ({ y: new Float64Array(test.rows).fill(NaN), unit: "", note });
    if (!test.Y.some(Number.isFinite)) return none("the test set has no reference values");
    const k = placeOf(theirs, chosen);
    const someNamed = theirs.some((other) => namedAt(names, other) >= 0);
    if (k < 0 && unnamed(names) && !someNamed) return none(`the calibration responses have no names and the test set has ${countOf(theirs.length, "response")} (${theirs.join(", ")}) against ${names.length}, so they cannot be matched; name the responses of both sets`);
    if (k < 0) return none(`the test set has no response named "${someNamed ? names[at] : name}" (it has ${theirs.join(", ")})`);
    const { y, responseUnit } = test.response(k);
    return y.some(Number.isFinite) ? { y, unit: responseUnit ?? "", note: "" } : none(`the test set has no reference values of ${name}`);
  }

  // ---- the cross-validation

  /**
   * What the option crossValidation holds: { values, a prediction of each row of
   * cal, or null; pooled, those of repeated or partial splits with their rows;
   * splits, a list of { train, test } (positions) or null; components }.
   */
  function crossValidated(name, given, chosen) {
    const { cal } = chosen;
    const values = (p) => (Array.isArray(p?.values) || ArrayBuffer.isView(p?.values)) && Array.isArray(p.ids) && p.ids.length * (p.responseNames?.length ?? 1) === p.values.length;
    return ofFolds(name, given, cal, values, "regression model", (predictions) => valuesOf(predictions, "The cross-validation", chosen));
  }

  /** The same for a classifier: { values: a label as text for each row of cal, null for none }. */
  function crossValidatedClasses(name, given, cal) {
    const labels = (p) => p?.labels && typeof p.labels.length === "number" && Array.isArray(p.ids) && p.ids.length === p.labels.length;
    return ofFolds(name, given, cal, labels, "classifier", (predictions) => Array.from(predictions.labels, labelText));
  }

  /** What both read: `holds` says whether predictions are of the right kind, `read` takes them apart. */
  function ofFolds(name, given, cal, holds, model, read) {
    if (given === undefined || given === null) return null;
    const refuse = (message) => reportError("CrossValidation", message);
    if (given instanceof Promise) throw refuse(`crossValidation of ${name} is still running: write await in front of crossValidate().`);
    // (A search keeps the folds, its best cross-validation the predictions.)
    const cv = given.bestCV ? { ...given.bestCV, foldIds: given.foldIds, splits: given.splits } : given;
    const { predictions, pooledPredictions, pooledSampleIndices } = Object(cv);
    if (!holds(predictions) && !(holds(pooledPredictions) && Array.isArray(pooledSampleIndices))) throw refuse(`crossValidation of ${name} must be the result of crossValidate() or nestedValidate() for a ${model}, or of a search; got ${typeof given === "object" ? "an object without its predictions" : shown(given)}.`);
    const column = read(predictions ?? pooledPredictions);
    const out = { values: null, pooled: null, splits: splitsOf(cv, cal), components: componentsOf(given), warnings: Array.isArray(cv.warnings) ? cv.warnings.map(String) : [], seeds: seedsOf(given) };
    if (holds(predictions)) {
      if (predictions.ids.length !== cal.rows) throw refuse(`The cross-validation has ${predictions.ids.length} predictions for ${cal.rows} calibration samples.`);
      const at = predictions.ids.findIndex((id, i) => id !== cal.ids[i]);
      if (at >= 0) throw refuse(`The cross-validation is of other samples than cal, or of the same in another order: its sample ${at + 1} is ${predictions.ids[at]}, that of cal ${cal.ids[at]}.`);
      return { ...out, values: column };
    }
    if (pooledSampleIndices.length !== pooledPredictions.ids.length || !pooledSampleIndices.every((row, k) => Number.isInteger(row) && cal.ids[row] === pooledPredictions.ids[k])) throw refuse("The pooled predictions of the cross-validation are not of the samples of cal.");
    return { ...out, pooled: { rows: pooledSampleIndices, values: column } };
  }

  /** The ids of the rows that a run predicted and did not score, as they lack a reference (missingY: "omit"; with several responses one of them is enough). */
  const unscoredOf = (run) => new Set(run.unscoredIds ?? run.bestCV?.unscoredIds ?? []);
  /**
   * Whether the score that a run states over all its left-out rows is that of its
   * predictions against these references (or labels), so that it was made with
   * them: true, false, or undefined where it states none that can be worked out again.
   * false has two causes: other references, or weights, which a run does not keep.
   * `ids`: those of the rows; `placeIn`: the place of these among its responses, of
   * several. Of labels an equal score proves nothing, as two sets in the same order of
   * classes can share it: null.
   */
  function madeWith(given, { ids, truth, predicted }, placeIn) {
    const cv = given.bestCV ?? given;
    const scoring = cv.scoring ?? given.scoring;
    const ofRuns = cv.predictions ?? cv.pooledPredictions ?? {};
    const pooled = cv.pooledScore ?? (ofRuns.labels && cv.aggregation === undefined ? cv.score : undefined) ?? given.results?.[parts.chosenIn(given)]?.pooledScore;
    const several = ofRuns.responseNames?.length > 1;
    const [name, stated] = several ? ["rmse", cv.rmsePerResponse?.[placeIn(ofRuns.responseNames)]] : typeof cv.rmse === "number" ? ["rmse", cv.rmse] : [scoring, pooled];
    if (typeof name !== "string" || !Number.isFinite(stated)) return undefined;
    const left = unscoredOf(given);
    // (A row that was not scored for want of its reference, and has one here.)
    if (!several && !ofRuns.labels && ids.some((id, i) => left.has(id) && Number.isFinite(truth[i]))) return false;
    const pairs = Array.from(truth.keys()).filter((i) => ofRuns.labels || (!left.has(ids[i]) && Number.isFinite(truth[i]) && Number.isFinite(predicted[i])));
    let own;
    try {
      const [a, b] = [truth, predicted].map((list) => pairs.map((i) => list[i]));
      own = ofRuns.labels ? nativeScore(a, b, name) : scoreResponse(Float64Array.from(a), Float64Array.from(b))[name];
    } catch {
      return undefined; // (a score that these pairs do not have)
    }
    if (own === undefined || own === null) return undefined;
    const same = Math.abs(own - stated) <= 1e-9 * Math.abs(stated) + (ofRuns.labels ? 0 : 1e-12 * magnitude(truth));
    return same ? (ofRuns.labels ? null : true) : false;
  }
  /** What to do about a run whose score is not that of these references. */
  const OTHER_REFERENCES = "the score that it states is not that of its predictions against the references of these calibration samples. Give one that was made with cal, and without weights";
  /** What to give instead of a run that keeps nothing to tell its rows by. */
  const NAMED_SCORE = 'Give one that is scored by a metric with a name (scoring: "rmse"; for classes "accuracy"), over all left-out rows together';
  const KEPT_MODEL = `${NAMED_SCORE}, or a search that keeps its model (refit: true)`;
  /** madeWith() for a run of writeValidationReport(): ids, a value per prediction; truth, predicted: such a list per response. */
  const scoreFits = (run, { ids, classes, truth, predicted }) => {
    const left = unscoredOf(run);
    if (!classes && ids.some((id, k) => left.has(id) && truth.every((list) => Number.isFinite(list[k])))) return false;
    const each = truth.map((list, j) => madeWith(run, { ids, truth: list, predicted: predicted[j] }, () => j));
    return each.includes(false) ? false : each.includes(undefined) ? undefined : each.includes(null) ? null : true;
  };
  /** Whether a run of writeValidationReport() is certain to be of the dataset, as checkRows() has it. `held`: as for scoreFits(). */
  const checkRun = (run, dataset, { byRows, shared, hides, wayOut }, held) =>
    parts.checkRows("run", "CrossValidation", run, dataset, { byRows, testIds: shared, heldBack: hides, wayOut, set: "the dataset" }, () => scoreFits(run, held), OTHER_REFERENCES.replace("these calibration samples", "the dataset").replace("cal,", "it,"), KEPT_MODEL);
  /** The rows of cal that a run did not score as they lacked a reference, and that lack none now: it was made before. (A row that got one of several is not found: the run does not say which it lacked.) */
  function filledSince(run, chosen) {
    const left = unscoredOf(run);
    const { predictions, pooledPredictions } = run.bestCV ?? run;
    const { responseNames = [], responseName = "" } = predictions ?? pooledPredictions ?? {};
    // (A search of another response alone: its rows lacked that one, whatever this one has.)
    if (responseNames.length < 2 && placeOf([responseNames[0] ?? responseName ?? ""], chosen) < 0) return [];
    const complete = left.size ? chosen.complete(responseNames) : null;
    return complete ? chosen.cal.ids.filter((id, i) => left.has(id) && complete[i]) : [];
  }
  /** madeWith() for what crossValidated() read of a run; `truth`: the references or labels of cal; `chosen`: chosenResponse() of cal, for references. */
  const madeWithCal = (given, cv, cal, truth, chosen) => {
    const rows = cv.pooled?.rows ?? [...cal.ids.keys()];
    const made = madeWith(given, { ids: rows.map((i) => cal.ids[i]), truth: rows.map((i) => truth[i]), predicted: cv.pooled?.values ?? cv.values }, (names) => placeOf(names, chosen));
    return made && chosen && filledSince(given, chosen).length ? false : made;
  };
  /** checkRows() for the option crossValidation. */
  const checkFolds = (given, cv, cal, truth, rowsKnown, chosen) =>
    !cv || parts.checkRows(given.bestCV ? "search" : "cross-validation", given.bestCV ? "Search" : "CrossValidation", given, cal, rowsKnown, () => madeWithCal(given, cv, cal, truth, chosen), OTHER_REFERENCES, given.bestCV ? KEPT_MODEL : NAMED_SCORE);
  /** The check for a result that does not say whose rows it is of, in a report with a test set. */
  function unsureOf(what, { shared, hides, test }, add) {
    if (test || shared.size) add(`rows of the ${what}`, hides, `The ${what} does not record ${shared.size ? "the spectra it was made of, and test samples have the same IDs as those of cal" : "which samples it was made of"}, so the report cannot tell whether it is of the calibration samples.`);
  }

  /** The seeds that a result records (recordedSeeds.m). One that its folds did not use, as they were not random, says nothing (`always`: the seed is of something else). */
  const seedsOf = (given, name = "Cross-validation", always = false) => [
    ...new Set(
      [given, given.split, given.options]
        .filter((place) => place && Number.isFinite(place.seed) && (always || place.method === undefined || place.method === "kfold"))
        .map(({ seed }) => `${name}: seed = ${seed}`),
    ),
  ];

  /** The folds of a cross-validation as [{ train, test }], or fold ids as { foldIds }; null when they are not recorded for the rows of cal. */
  function splitsOf(cv, cal) {
    const n = cal.rows;
    const rows = (list) => Array.isArray(list) && list.length > 0 && list.every((i) => Number.isInteger(i) && i >= 0 && i < n);
    if (Array.isArray(cv.splits) && cv.splits.length) {
      return cv.splits.every((split) => rows(split?.trainIndices) && rows(split?.testIndices)) ? cv.splits.map((split) => ({ train: split.trainIndices, test: split.testIndices })) : null;
    }
    if (Array.isArray(cv.outerFolds) && cv.outerFolds.length) {
      const place = new Map(cal.ids.map((id, i) => [id, i]));
      const positions = (ids) => (Array.isArray(ids) ? ids.map((id) => place.get(id)) : null);
      const folds = cv.outerFolds.map((fold) => ({ train: positions(fold.trainIds), test: positions(fold.testIds) }));
      return folds.every(({ train, test }) => rows(train) && rows(test)) ? folds : null;
    }
    const { foldIds } = cv;
    return (Array.isArray(foldIds) || ArrayBuffer.isView(foldIds)) && foldIds.length === n ? { foldIds: Array.from(foldIds) } : null;
  }

  // ---- groups and repeats (groupSummary.m)

  const NO_LABEL = "(no label)";
  /** A label for each row: the entries of a column, one text for a moment however it was written. */
  const labelsIn = (dataset, name) => {
    const column = findColumn(dataset, name);
    return column.values.map((_, i) => entryLabel(column, i)).map((label) => (label.trim() === "" ? NO_LABEL : label));
  };
  const count = (labels) => labels.reduce((counts, label) => counts.set(label, (counts.get(label) ?? 0) + 1), new Map());
  const range = (counts) => (smallest(counts) === largest(counts) ? `${smallest(counts)}` : `${smallest(counts)} to ${largest(counts)}`);

  /** Which column of `cal` groups its samples: the one asked for, its groups, Batch, BatchID or Group, or repeated SampleIDs. */
  function groupingOf(cal, asked) {
    const names = cal.samples?.names ?? [];
    /** Its labels, and how many rows have none. */
    const labelled = (name) => {
      const labels = labelsIn(cal, name);
      return { labels, blank: labels.filter((label) => label === NO_LABEL).length };
    };
    if (asked !== "") {
      try {
        return { kind: "column", column: asked, ...labelled(asked) };
      } catch (error) {
        if (error.code !== "NO_COLUMN") throw error;
        throw reportError("GroupColumn", `groupColumn: ${error.message}`);
      }
    }
    if (cal.groups) return { kind: "column", column: cal.groupName ?? "group", ...labelled(cal.groupName ?? "group") };
    const named = ["batch", "batchid", "group"].map((wanted) => names.find((name) => name.toLowerCase() === wanted)).find(Boolean);
    if (named) return { kind: "column", column: named, ...labelled(named) };
    if (names.includes("SampleID")) {
      // (A sample without an ID is no repeat of another one.)
      const { labels: found, blank } = labelled("SampleID");
      const labels = found.map((label, i) => (label === NO_LABEL ? `(no ID, row ${i + 1})` : label));
      if (new Set(labels).size < labels.length) return { kind: "replicates", column: "SampleID", labels, blank };
    }
    return { kind: "none", column: "", labels: null, blank: 0 };
  }

  /** The labels of the test set in that column, a whole number written as in cal ("10.0" and "10" are one); null without the column. */
  function testLabels(cal, test, { column, labels }) {
    let theirs;
    try {
      theirs = labelsIn(test, column);
    } catch (error) {
      if (error.code !== "NO_COLUMN") throw error;
      return { labels: null, apart: null };
    }
    const twice = writtenApart([labels, theirs], [cal, test].map((data) => numbersOf(data, column)?.values));
    const ours = new Map(twice.filter(({ number }) => Number.isInteger(number)).flatMap(({ names: [here, there] }) => there.map((name) => [name, here[0]])));
    return { labels: theirs.map((label) => ours.get(label) ?? label), apart: twice.find(({ number }) => !Number.isInteger(number))?.names ?? null };
  }

  /** The groups with rows in both parts of a split, in PATworks' order: split by split, and there by name. */
  function dividedGroups(labels, splits) {
    const divided = new Set();
    const add = (names) => [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).forEach((name) => divided.add(name));
    if (splits.foldIds) {
      const folds = new Map(); // of each group
      labels.forEach((label, i) => folds.set(label, (folds.get(label) ?? new Set()).add(splits.foldIds[i])));
      const spread = [...folds].filter(([, own]) => own.size > 1);
      const order = [...new Set(spread.flatMap(([, own]) => [...own]))].sort((a, b) => a - b);
      for (const fold of order) add(spread.filter(([, own]) => own.has(fold)).map(([name]) => name));
    } else {
      for (const { train, test } of splits) {
        const trained = new Set(train.map((i) => labels[i]));
        add(new Set(test.map((i) => labels[i]).filter((label) => trained.has(label))));
      }
    }
    return [...divided];
  }

  /**
   * How the samples group, and what calibration, test set and folds did with
   * it: { kind: "column", "replicates" or "none", column, calibration, test (a
   * label per row, or null), table (rows per group and set) } and its checks.
   * `heldBack`: of the groups of the test set only how many are in cal as well,
   * as a name can hold a result.
   */
  function groupSummary(cal, test, asked, cv, heldBack, add) {
    const own = groupingOf(cal, asked);
    const { kind, column, labels, blank } = own;
    if (kind === "none") {
      add("groups", false, "Samples are treated as independent: the data have no groups, no column Batch, BatchID or Group (name another with groupColumn) and no repeated sample IDs, so nothing was grouped.");
      return { kind, column, calibration: null, test: null, table: null };
    }
    const n = labels.length;
    const counts = count(labels);
    const names = [...counts.keys()];
    const theirs = test ? testLabels(cal, test, own) : { labels: null, apart: null };
    const testNames = theirs.labels ? [...count(theirs.labels).keys()] : [];
    const shared = testNames.filter((name) => counts.has(name));
    const unnamed = "(they are not named while the test results are held back)";
    if (kind === "column") {
      const alone = names.filter((name) => counts.get(name) === 1);
      const single = names.length > 1 && alone.length ? `; ${alone.length} with a single sample (${listed(alone)})` : "";
      add("groups", false, names.length === 1 ? `The calibration samples form 1 group by ${column} (${names[0]}, ${countOf(n, "sample")}).` : `The calibration samples form ${names.length} groups by ${column} (${range([...counts.values()])} ${largest([...counts.values()]) === 1 ? "sample" : "samples"} per group)${single}.`);
      if (test && !theirs.labels) add("test groups", false, `The test set has no column ${column}, so it is not known whether its samples come from the calibration groups.`);
      else if (test && heldBack) add("test groups", false, shared.length ? `${countOf(shared.length, "group")} of the test set also ${shared.length === 1 ? "occurs" : "occur"} in the calibration set ${unnamed}: for these the test set describes new samples of a known group, not a new group.` : `No group of the test set is in the calibration set ${unnamed}: it estimates the performance on a new group.`);
      else if (test && !shared.length) add("test groups", false, `The test set holds ${countOf(testNames.length, "whole group")} that ${isAre(testNames.length)} not in the calibration set (${listed(testNames)}): it estimates the performance on a new group.`);
      else if (test) add("test groups", false, `${shared.length} of the ${countOf(testNames.length, "test group")} also ${shared.length === 1 ? "occurs" : "occur"} in the calibration set (${listed(shared)}): for these the test set describes new samples of a known group, not a new group.`);
    } else {
      add("groups", false, `The calibration set has repeated sample IDs: ${countOf(names.length, "sample")} in ${n} rows (${range([...counts.values()])} rows per sample ID); rows with the same ID are read as replicate scans of one sample.`);
      if (theirs.labels && !shared.length) add("test groups", false, "No test sample ID occurs in the calibration set.");
      else if (theirs.labels) add("test groups", true, `${countOf(shared.length, "sample ID")} ${shared.length === 1 ? "occurs" : "occur"} in both the calibration and the test set ${heldBack ? unnamed : `(${listed(shared)})`}: replicate scans of a calibration sample are not an independent test.`);
    }
    if (theirs.apart) add("test groups", false, `${heldBack ? "A group of the calibration set and one of the test set" : `"${theirs.apart[0][0]}" (calibration) and "${theirs.apart[1][0]}" (test)`} are one number, written in two ways, and count as two groups here; if they are one, write them alike in the files.`);
    if (cv) {
      const word = kind === "column" ? "group" : "sample ID";
      const divided = cv.splits && dividedGroups(labels, cv.splits);
      if (!divided) add("folds", false, `The cross-validation does not record its folds for these samples, so the report cannot tell whether a ${word} was kept in one fold.`);
      else if (!divided.length) add("folds", false, `Cross-validation kept every ${word} in one fold (${cv.splits.foldIds ? new Set(cv.splits.foldIds).size : cv.splits.length} splits): the cross-validated result estimates the performance on a new ${word}.`);
      else add("folds", true, `Cross-validation split ${divided.length} of ${names.length} ${word}s between training and test (${listed(divided)}): the cross-validated result is optimistic for a new ${word}. Keep them together with crossValidate(template, cal${cal.groups && column === (cal.groupName ?? "group") ? "" : `.withGroups(${JSON.stringify(column)})`}, { method: "groups" })${blank ? `, once every row has a label in ${column} (${blank} ${blank === 1 ? "has" : "have"} none)` : ""}.`);
    }
    const listedToo = test && theirs.labels && !heldBack;
    const inTest = listedToo ? count(theirs.labels) : null;
    const table = kind === "column" ? [...new Set([...names, ...(listedToo ? testNames : [])])].map((group) => ({ group, calibration: counts.get(group) ?? 0, ...(listedToo ? { test: inTest.get(group) ?? 0 } : {}) })) : null;
    return { kind, column, calibration: labels, test: listedToo ? theirs.labels : null, table };
  }

  // ---- T² and Q

  /** The fitted model that another one is around, as in correctBias() and splitConformal(); null for a pipeline, whose `model` is the engine's. */
  const innerOf = (fitted) => (!fitted.steps && typeof fitted.model?.predict === "function" ? fitted.model : null);
  /**
   * The ids of the rows a model was fitted on; null for one that does not keep
   * them. Of one around other models (correctBias(), splitConformal(),
   * predictionEnsemble()) the rows of those.
   */
  function fittedIds(fitted) {
    if (fitted.trainIds) return fitted.trainIds;
    if (fitted.trainingIds && fitted.calibrationIds) return [...fitted.trainingIds, ...fitted.calibrationIds];
    const inner = innerOf(fitted) ?? fitted.members?.[0];
    return inner ? fittedIds(inner) : null;
  }
  /**
   * Every row whose reference value it has learnt from, those of a correction made
   * afterwards and of its members too: [{ id, data, i }], row i of the dataset
   * `data`, which is null where the model has kept the id alone.
   */
  function lessons(fitted) {
    const kept = rowsOfFit(fitted) ?? [];
    const has = new Set(kept.flatMap(({ ids }) => ids));
    const alone = [...(fitted.trainIds ?? []), ...(fitted.trainingIds ?? []), ...(fitted.calibrationIds ?? []), ...(fitted.statistics?.ids ?? [])].filter((id) => !has.has(id));
    const inner = innerOf(fitted);
    return [...kept.flatMap((data) => data.ids.map((id, i) => ({ id, data, i }))), ...alone.map((id) => ({ id, data: null, i: -1 })), ...[...(fitted.members ?? []), ...(inner ? [inner] : [])].flatMap(lessons)];
  }
  /** Where a dataset has the row of an id: by the id, or by one that differs in form alone; undefined for none. */
  function placesOf({ ids }) {
    const [exact, loose] = [(id) => id, idKey].map((form) => new Map(ids.map((id, i) => [form(id), i])));
    return (id) => exact.get(id) ?? loose.get(idKey(id));
  }

  /** T² and Q of the rows the model was fitted on, against the limits for them; null when `cal` holds other spectra under their ids. */
  async function ownStatistics(fitted, cal, ids) {
    const ordered = ids.length === cal.rows && ids.every((id, i) => id === cal.ids[i]) ? cal : cal.select(ids);
    try {
      return await fitted.diagnostics(ordered, { cohort: "calibration" });
    } catch (error) {
      if (error.code !== "NOT_CALIBRATION") throw error;
    }
    // Gaps that the model filled itself: what was measured must be the same.
    const filled = fitted.calibration?.X;
    if (!ordered.X.some(Number.isNaN) || filled?.length !== ordered.X.length || !ordered.X.every((v, i) => Number.isNaN(v) || v === filled[i])) return null;
    return fitted.diagnostics();
  }

  /** A warning as a sentence, without PATworks' identifier at its end. */
  const withoutId = (text) => String(text).replace(/ \(patworks:[\w:]+\)$/, "");

  /** T² and Q of both sets: { ofFit (whether cal holds the rows of the fit), limits, confidence, warnings, calibration, test: rows by id }. */
  async function outlierStatistics(fitted, cal, test, ids, heldBack) {
    if (typeof fitted.diagnostics !== "function") throw new PatworksError("UNSUPPORTED_MODEL", "T² and Q need a fitted model with components, pls() or pcr().");
    // (A model that left out rows without a reference, missingY: "omit", has its own limits for the others alone.)
    const own = ids && !fitted.numOmittedRows ? await ownStatistics(fitted, cal, ids) : null;
    const sameRows = own !== null || Boolean(ids && fitted.numOmittedRows && (await ownStatistics(fitted, cal, fitted.calibration.ids)));
    const ours = own ?? (await fitted.diagnostics(cal));
    // (robustPls(), svr() and gaussianProcess() have diagnostics() of another kind.)
    if (!ours.limits || !Array.isArray(ours.rows)) throw new PatworksError("UNSUPPORTED_MODEL", `T² and Q with their limits need pls() or pcr(); what diagnostics() of ${fitted.modelType ?? "this model"} gives is of another kind, and is not in this report.`);
    const theirs = test ? await fitted.diagnostics(test) : null;
    const byId = (result) => new Map((result?.rows ?? []).map((row) => [row.id, row]));
    const warnings = [...new Set([...(ours.warnings ?? []), ...(heldBack ? [] : theirs?.warnings ?? [])])].map(withoutId);
    return { ofFit: own !== null, sameRows, limits: ours.limits, confidence: ours.confidence, warnings, calibration: byId(ours), test: byId(theirs) };
  }

  /** Whether more samples of the test set are outside than chance explains: a probability below 1 %, each of them outside with 1 - confidence² (excessOutside in calibration.m). */
  function excessOutside(outside, n, confidence) {
    const k = outside.length;
    const p = 1 - confidence ** 2;
    const tail = binomialTail(k, n, p);
    const limits = `${percent(confidence)} T² ${n === 1 ? "and" : "or"} Q limits set on the calibration data`;
    if (n === 1) return [tail < 0.01, k === 0 ? `The one test sample is inside the ${limits}.` : `The one test sample (${outside[0]}) is outside one of the ${limits}; a single sample does so by chance with probability ${sprintfG(p, 2)}.`];
    const chance = `${k} of ${n} test samples ${isAre(k)} outside the ${limits}; about ${sprintfG(100 * p, 3)} % (${sprintfG(n * p, 2)} samples) are expected by chance`;
    return [tail < 0.01, k === 0 ? `${chance}.` : `${chance}, and ${k} or more has probability ${sprintfG(tail, 2)} (binomial; flag below 0.01): ${listed(outside)}.`];
  }

  // ---- the checks (checks() in calibration.m)

  function slopeAndBias(rows, pooled, heldBack, units, add) {
    const least = 3;
    const number = (v) => sprintfG(v, 3);
    const [inTest, inCV] = ["test", "cross-validation"].map((set) => rows.find((row) => row.set === set));
    if (inTest && inTest.n < least) add("slope and bias", false, `Slope and bias are not checked on the test set: it has only ${countOf(inTest.n, "sample with a reference value", "samples with reference values")} (at least ${least} are needed).`);
    const row = [inTest, inCV].find((one) => one?.n >= least);
    if (!row) {
      if (!inTest && pooled) add("slope and bias", false, "Slope and bias are not checked: the repeated or partial predictions of this cross-validation are not independent samples.");
      else if (!inTest && !inCV) add("slope and bias", false, `Slope and bias are not checked: they need ${heldBack ? "the test results" : "a test set"} or cross-validation (calibration predictions are fitted to the reference).`);
      else if (!inTest) add("slope and bias", false, `Slope and bias are not checked: the cross-validated predictions have fewer than ${least} reference values.`);
      return;
    }
    const { set, slope, slopeSE: se, bias } = row;
    const off = Math.abs(slope - 1);
    const said = `The slope of the ${set} predictions (${number(slope)}) differs from 1 by ${number(off)}, `;
    if (!Number.isFinite(slope) || !Number.isFinite(se)) add("slope", false, `Slope is not checked on the ${set} predictions: it needs reference values that differ, and the ${row.n} values are all equal.`);
    else if (off > 2 * se + 1e-12) add("slope", true, `${said}more than 2 standard errors (SE ${number(se)}): predictions are compressed or stretched relative to the reference.`);
    else add("slope", false, `${said}within 2 standard errors (SE ${number(se)}).`);
    const seBias = row.sep / Math.sqrt(row.n);
    const beyond = Math.abs(bias) > 2 * seBias;
    add("bias", beyond, `The bias of the ${set} predictions (${number(bias)}${units}) is ${beyond ? "more than 2 standard errors from 0" : "within 2 standard errors of 0"} (SEP/√n = ${number(seBias)}${units}).`);
  }

  function outsideLimits(statistics, cal, test, reason, add) {
    if (!statistics) {
      add("T² and Q", false, `T² and Q are not available for this model: ${reason}`);
      return;
    }
    const { limits, confidence, ofFit, warnings } = statistics;
    const limit = ofFit ? limits.t2Calibration : limits.t2;
    // (Without one of the limits there is no such probability.)
    if (![limits.t2, limit, limits.q].every(Number.isFinite)) {
      add("T² and Q", false, `The samples are not held against the limits of T² and Q. ${warnings.join(" ")}`.trim());
      return;
    }
    const outside = (rows, ids) => ids.filter((id) => rows.get(id).beyond);
    const k = outside(statistics.calibration, cal.ids).length;
    const number = (v) => sprintfG(v, 4);
    add("calibration samples outside", false, `${k} of ${countOf(cal.rows, "calibration sample")} ${isAre(k)} outside the ${percent(confidence)} T² limit for ${ofFit ? "calibration" : "new"} samples (${number(limit)}) or the Q limit (${number(limits.q)}); about ${percent(1 - confidence)} per limit are expected by chance.${ofFit ? ` The T² limit for new samples is ${number(limits.t2)}.` : ""}`);
    if (!test) return;
    const [excess, sentence] = excessOutside(outside(statistics.test, test.ids), test.rows, confidence);
    add("test samples outside", excess, sentence);
  }

  // ---- the model in words (summary() of Pipeline.m, modelSettings.m)

  /** PATworks' names of the models that contract.js knows by another one. */
  const MODEL_NAMES = { pls1: "PLS", pcr: "PCR", mlr: "MLR", knnRegression: "KNN", cls: "CLS", pacls: "PACLS", plsda: "PLSDA", simca: "SIMCA", knn: "KNN", discriminantAnalysis: "DiscriminantAnalysis", RandomForestRegressor: "RandomForest", RandomForestClassifier: "RandomForest", GradientBoostingRegressor: "GradientBoosting", GradientBoostingClassifier: "GradientBoosting" };
  const within = (group, name) => (group ? `${group}, ${name}` : name);

  /** Whether orthomax() or rotatedPredictor() turned the components of a fitted pls(), pcr() or plsda(); that is told as a step of its own, after the fit. */
  const isRotated = (fitted) => Boolean(fitted.base && fitted.rotation);
  const ROTATION = "Rotation of the components";

  /** The steps of a fitted model in their order, [{ step, group }]: those of a branch, a view or a member after what holds them, a correction, an interval or a rotation (with its `matrix`) after its model. */
  function stepsOf(fitted, group = "") {
    const rows = [];
    const visit = (steps, at) =>
      walkSteps(steps, (step, branch) => {
        const here = branch ? within(at, `branch ${branch}`) : at;
        rows.push({ step, group: here });
        (step.views ?? []).forEach((view, k) => visit(view, within(here, `view ${k + 1}`)));
      });
    if (Array.isArray(fitted.steps)) {
      visit(fitted.steps, group);
      if (isRotated(fitted)) rows.push({ step: { op: ROTATION, ...Object.fromEntries(["method", "gamma", "normalize"].flatMap((key) => (fitted.rotationInformation?.[key] === undefined ? [] : [[key, fitted.rotationInformation[key]]]))) }, matrix: fitted.rotation, group });
    } else {
      if (fitted.members) fitted.members.forEach((member, k) => rows.push(...stepsOf(member, within(group, `member ${k + 1}`))));
      else if (innerOf(fitted)) rows.push(...stepsOf(innerOf(fitted), group));
      const op = fitted.members ? "PredictionEnsemble" : fitted.trainingIds ? "SplitConformalRegressor" : fitted.statistics?.ids ? "BiasCorrectedRegressor" : fitted.modelType ?? "a model of its own";
      rows.push({ step: { op, ...(fitted.options ?? fitted.template?.options) }, group });
    }
    return rows;
  }

  /** The value of an option in few words (shortText in modelSettings.m). */
  function settingText(value) {
    const list = ArrayBuffer.isView(value) ? Array.from(value) : Array.isArray(value) ? value.flat(2) : [value];
    const one = (v) => (v === null || v === undefined || v === "" || Number.isNaN(v) ? "not set" : v === Infinity ? "∞" : v === -Infinity ? "−∞" : typeof v === "number" ? sprintfG(v, 6) : typeof v === "function" ? `the function ${v.name || "without a name"}` : typeof v === "object" ? null : String(v));
    const parts = list.map(one);
    const text = !list.length ? "not set" : parts.includes(null) ? (Array.isArray(value) ? `[${countOf(value.length, "item")}]` : ArrayBuffer.isView(value?.values) ? `[${value.values.length} values]` : `{${Object.keys(value).join(", ")}}`) : list.length > 4 && list.every((v) => typeof v !== "string") ? `[${list.length} values]` : parts.join(typeof list[0] === "string" ? ", " : " ");
    return text.length > 80 ? `${whole(text.slice(0, 80))}…` : text;
  }

  /** The options of a step by the names a script gives them; `all`: those it was left to fill in too. */
  function settingsOf(step, all) {
    let options = step;
    if (all && stepName(step.op)) {
      try {
        [options] = resolveSteps([step]);
      } catch {
        options = step; // (one that the engine describes with its data alone)
      }
    }
    return Object.entries(options)
      .filter(([key]) => !["op", "version", "branches", "views"].includes(key.toLowerCase()))
      .map(([key, value]) => [key[0].toLowerCase() + key.slice(1), settingText(value)]);
  }

  /** The rows of a rotation as settings, in enough digits to turn the same model again. */
  function matrixRows(matrix) {
    const k = Math.sqrt(matrix.length);
    return Array.from({ length: k }, (_, i) => [`row ${i + 1} of the rotation`, `[${Array.from(matrix.subarray(i * k, (i + 1) * k), (v) => sprintfG(v, 10)).join(" ")}]`]);
  }

  /** What a report says of a fitted model: { text, steps: [{ step, name, settings, group }], settings: [{ step, name, setting, value }], preprocessed (whether a step stands before the model) }. */
  function describedModel(fitted) {
    const all = stepsOf(fitted);
    const nameOf = ({ op }) => MODEL_NAMES[op] ?? stepName(op) ?? String(op);
    const main = all.filter(({ group, matrix }) => group === "" && !matrix).map(({ step }) => nameOf(step));
    const own = innerOf(fitted) ?? fitted;
    const components = own.components ?? (isRotated(own) ? own.numComponents : null);
    return {
      text: main.join(" + ") + (components === null || typeof components === "object" ? "" : ` (${countOf(components, "component")}${isRotated(own) ? ", rotated" : ""})`),
      steps: all.map(({ step, group }, k) => ({ step: k + 1, name: nameOf(step), settings: settingsOf(step, false).map(([key, value]) => `${key}: ${value}`).join("; "), group })),
      preprocessed: all.filter(({ matrix }) => !matrix).length > 1,
      settings: all.flatMap(({ step, matrix }, k) => [...settingsOf(step, true), ...(matrix ? matrixRows(matrix) : [])].map(([setting, value]) => ({ step: k + 1, name: nameOf(step), setting, value }))),
    };
  }

  /**
   * Whose row a model has learnt from. (One that has learnt from the test references tells them with its predictions.
   * An ID that both sets have, as two files that are numbered from 1 do, does not tell which of the two it learnt from:
   * the spectrum does.) `test` may be null.
   */
  function whoseRows(cal, test) {
    const [atCal, atTest] = [placesOf(cal), test ? placesOf(test) : () => undefined];
    const is = (same, { id, data, i }, set, at) => at(id) !== undefined && same(data, i, set, at(id));
    // (A gap that was filled in cal after the fit does not make its row another sample.)
    const ofCal = (row) => (row.data ? is(sameSpectrum, row, cal, atCal) || (is(sameButForGaps, row, cal, atCal) && !is(sameSpectrum, row, test, atTest)) : atCal(row.id) !== undefined);
    /** For each row that a model has learnt from, whether it is one of cal: [{ id, is }]; null for a model that does not keep them. */
    const byRows = (model) => {
      const own = lessons(model);
      return own.length && own.every(({ data }) => data) ? own.map((row) => ({ id: row.id, is: ofCal(row) })) : null;
    };
    return { atCal, atTest, is, ofCal, byRows };
  }

  /** The predictions of a test set whose results are held back. A refusal names rows, not what a column holds. */
  async function predictHidden(fitted, test) {
    try {
      return await fitted.predict(test);
    } catch (error) {
      const ids = Array.isArray(error?.details?.ids) ? ` for ${listed(error.details.ids.map(String))}` : "";
      throw new PatworksError(error?.code ?? "PREDICT_FAILED", `The model could not predict the test set${ids}. The reason is not given while its results are held back: predict(test) says it.`);
    }
  }

  /**
   * What both reports do with the data before anything is computed from them:
   * { confirmation, heldBack, test, forModel (the test set as the page and as the
   * model may see it, without its results while they are held back), inBoth (the
   * places of test spectra that are in cal too), alike (of those that can be so by
   * chance), ids (of the fit, or null), learnt (test samples that the model was
   * fitted on), unsure (ids that cal and test share, where it is not known which
   * of the two the model was fitted on), strange (ids of test samples under which it
   * was fitted on a spectrum that neither set has), shared (ids of cal that the test
   * set has too, or samples that the page hides), hides (whether results are held
   * back, of this test set or of samples with those ids), byRows(model) }. While results are held back, data
   * and models that would tell them are refused.
   */
  function begin(NAME, fitted, cal, test, option) {
    const confirmation = confirmationOf(NAME, option, cal, test);
    const heldBack = confirmation.heldBack && Boolean(test);
    const { wayOut } = confirmation;
    const inCal = confirmation.hiding(cal);
    if (inCal.length) throw reportError("Data", `cal holds ${countOf(inCal.length, "row")} with the role ${inCal.some(confirmation.isHidden) ? "or the ID of a test sample" : '"test"'} (${listed(inCal)}), and the results of the test set are held back: give the calibration rows alone (data.role("calibration")).${wayOut}`);

    // From here on nothing sees the results of a test set that is held back.
    const forModel = heldBack ? withoutResults(test, true) : test;
    if (heldBack) test = withoutResults(test, false);
    const twice = test ? rowsInBoth(cal, test) : [];
    // (Of a few variables two samples can have the same values by chance: two flowers of iris do. Many such rows are no chance, nor is one with the same ID.)
    const few = cal.cols <= 20 && 2 * twice.length < test?.rows;
    const [inBoth, alike] = [true, false].map((sure) => twice.filter(({ sameId }) => (sameId || !few) === sure).map(({ k }) => k));
    if (heldBack && inBoth.length) throw reportError("Data", `cal holds the spectra of ${countOf(inBoth.length, "test sample")} (${listed(inBoth.map((k) => test.ids[k]))}), and the results of the test set are held back: give a calibration set without them.${wayOut}`);
    const ids = fittedIds(fitted);
    const { atCal, atTest, is, ofCal, byRows } = whoseRows(cal, test);
    // (Without a test set too: the page may hide samples with these IDs.)
    const shared = new Set(cal.ids.filter((id) => atTest(id) !== undefined || confirmation.isHidden(id)));
    const hides = heldBack || cal.ids.some(confirmation.isHidden);
    const others = lessons(fitted).filter((row) => !ofCal(row));
    const placed = others.filter(({ id }) => atTest(id) !== undefined);
    const ofTest = (row) => !row.data || is(sameButForGaps, row, test, atTest);
    const from = new Set(placed.filter(ofTest).map(({ id }) => atTest(id)));
    const learnt = test ? test.ids.filter((_, k) => from.has(k)) : [];
    const strange = [...new Set(placed.filter((row) => !ofTest(row)).map(({ id }) => id))];
    const unsure = test ? [...new Set(lessons(fitted).filter(({ id, data }) => !data && atCal(id) !== undefined && atTest(id) !== undefined).map(({ id }) => id))] : [];
    // (Also from hidden samples that are not in this test set; one that is here and shown is no secret.)
    const here = ({ id, data, i }) => atTest(id) !== undefined && (!data || sameButForGaps(data, i, test, atTest(id)));
    const secret = [...new Set([...(heldBack ? learnt : []), ...others.filter((row) => confirmation.isHidden(row.id) && !here(row) && !(row.data && confirmation.known(row.data, row.i))).map(({ id }) => id)])];
    if (secret.length) throw reportError("Data", `The model was fitted on ${countOf(secret.length, "row")} with the ${secret.length === 1 ? "ID of a test sample" : "IDs of test samples"} (${listed(secret)}), and the results of the test set are held back: give a model that is fitted on the calibration set alone.${wayOut}`);
    if (heldBack && strange.length) throw reportError("Data", `The model was fitted on ${countOf(strange.length, "row")} with the ${strange.length === 1 ? "ID" : "IDs"} of test samples (${listed(strange)}) and with spectra that neither cal nor the test set has, so this report cannot tell whether ${strange.length === 1 ? "that is a test sample" : "those are test samples"}, and the results of the test set are held back: give cal as the model was fitted on it.${wayOut}`);
    const overruled = [...new Set(others.filter((row) => confirmation.overruled(row.id) && !here(row) && !(row.data && confirmation.known(row.data, row.i))).map(({ id }) => id))];
    if (overruled.length) confirmation.checks.push({ rule: "hidden by the page", flagged: true, sentence: `The page hides the results of samples with the IDs of ${countOf(overruled.length, "row")} that this model has learnt from (${listed(overruled)}), and this report is made of it because its option confirmation says so.` });
    return { confirmation, heldBack, test, forModel, inBoth, alike, ids, learnt, unsure, strange, shared, hides, byRows, wayOut: confirmation.wayOut };
  }

  /**
   * For a report of data without a test set: refuses rows whose results are held
   * back. { checks (the flags about an option that says otherwise), and for
   * checkRows(): byRows, wayOut, shared (its ids that samples have whose results the
   * page hides: the run may be of those), hides }.
   */
  function noHidden(NAME, data, option) {
    const confirmation = confirmationOf(NAME, option, data, null);
    const rows = confirmation.hiding(data);
    if (rows.length) throw reportError("Data", `The dataset holds ${countOf(rows.length, "row")} with the role ${rows.some(confirmation.isHidden) ? "or the ID of a test sample" : '"test"'} (${listed(rows)}), and the results of the test set are held back: this report has every reference value in it. Give a run of the calibration rows alone.${confirmation.wayOut}`);
    const shared = new Set(data.ids.filter(confirmation.isHidden));
    return { checks: confirmation.checks, byRows: whoseRows(data, null).byRows, shared, hides: shared.size > 0, wayOut: confirmation.wayOut };
  }

  /** Whether `cal` has the ids of the rows of the fit, in any order. */
  const ofTheFit = (ids, cal) => {
    const known = ids && new Set(ids);
    return Boolean(known) && known.size === cal.rows && cal.ids.every((id) => known.has(id));
  };

  /** What an item does without, as it does not apply to the model or the data: codes of this API, and identifiers of PATworks (notApplicable.m). */
  const NOT_APPLICABLE = new Set(["UNSUPPORTED_MODEL", "UNKNOWN_RESPONSE", "NON_FINITE", "NOT_CALIBRATION", "patworks:diagnostics:InfluenceUnsupported", "patworks:diagnostics:InfluenceComponents", "patworks:diagnostics:InfluenceCalibrationOnly", "patworks:diagnostics:InfluencePrefix", "patworks:report:TooFewSamples", "patworks:featureSelection:InvalidModel", ...["UnsupportedModel", "NoScores", "NoLoadings", "NoWeights", "NoCoefficients", "NoExplainedVariance", "Components", "NoReference", "TooFewSamples", "NeedsData", "NoSimultaneous", "Axis", "Classifier", "ClassScoresModel", "Classes", "TimeColumn"].map((name) => `patworks:plot:${name}`)]);

  /** { notShown, warnings, guarded }: what an item that cannot be made leaves behind. */
  function guarding(heldBack) {
    const notShown = [];
    const warnings = [];
    /**
     * What `run` gives, or null and the reason in notShown: one item that fails does
     * not lose the report (guarded.m, failureReason.m). `section`: where it belongs;
     * calOnly: it is made of the calibration rows alone.
     */
    const guarded = async (item, run, { section = "", calOnly = false } = {}) => {
      try {
        return await run();
      } catch (error) {
        const own = error?.code === "UNSUPPORTED_MODEL";
        // (The figures have PATworks' identifier at the end of their messages alone.)
        const said = /\((patworks:[\w:]+)\)$/.exec(error?.message)?.[1];
        const expected = own || [error?.code, error?.details?.id, said].some((one) => NOT_APPLICABLE.has(one));
        // (A message can quote a column of the test samples.)
        const message = heldBack && !own && !calOnly ? "its message is not given while the test results are held back" : withoutId(String(error?.message ?? error).replace(/\s+/g, " ").trim());
        const id = error?.details?.id ?? error?.code ?? error?.name ?? "no identifier";
        notShown.push({ ...(section ? { section } : {}), item, reason: expected ? message : `it could not be produced because of an unexpected error (${id}): ${message}`, expected });
        if (!expected) warnings.push(`${item} could not be produced because of an unexpected error and is replaced by a note: ${message} (patworks:report:BlockFailed)`);
        return null;
      }
    };
    return { notShown, warnings, guarded };
  }

  /** The warnings of the fit, the predictions and the cross-validation, each with what it is of. */
  function saidOf(fitted, ofCal, ofTest, cv, heldBack) {
    return [
      ...(fitted.warnings ?? []).map((text) => ({ of: "the fit", text })),
      ...(ofCal.warnings ?? []).map((text) => ({ of: "the predictions of the calibration set", text })),
      ...(ofTest?.warnings ?? []).slice(0, heldBack ? 1 : undefined).map((text) => ({ of: "the predictions of the test set", text: heldBack ? "there are warnings, which are not given while the test results are held back" : text })),
      ...(cv?.warnings ?? []).map((text) => ({ of: "the cross-validation", text })),
    ].map(({ of, text }) => ({ of, text: withoutId(text) }));
  }

  /** The checks of which rows the model has seen, and of its fit. `error`: what is computed from cal; `counted`: the rows that the fit left out and it counts. */
  function rowChecks(fitted, { ids, learnt, unsure, strange, inBoth, alike, heldBack, test }, sameRows, error, add, counted = []) {
    if (ids && !sameRows) add("rows of the fit", true, `These are not the rows the model was fitted on: what is called calibration here, ${error} too, is of the rows given to this report.`);
    else if (!ids) add("rows of the fit", false, `This model (${fitted.modelType ?? "of its kind"}) does not record the rows it was fitted on, so the report cannot tell whether cal holds them${heldBack ? ", nor whether it has learnt from the test samples" : ""}.`);
    if (fitted.numOmittedRows) add("rows without a reference", false, `The model left out ${countOf(fitted.numOmittedRows, "row")} without a reference value${fitted.responseNames?.length > 1 ? " of every response" : ""} (missingY: "omit"); its limits for calibration samples are of the others alone, so all samples are held against those for new ones here.${counted.length ? ` ${counted.length} of them ${counted.length === 1 ? "has" : "have"} a value of this response (${listed(counted)}): ${error} and what goes with it count ${counted.length === 1 ? "it" : "them"}, though the model was not fitted on ${counted.length === 1 ? "it" : "them"}.` : ""}`);
    const doubts = [fitted, innerOf(fitted), ...(fitted.members ?? innerOf(fitted)?.members ?? [])].flatMap((one) => one?.doubts ?? []);
    if (doubts.length) add("doubts about the fit", true, `The numbers of this model are in doubt: ${[...new Set(doubts)].join("; ")}.`);
    if (learnt.length) add("test samples in the fit", true, `The model was fitted on ${countOf(learnt.length, "row")} with the ${learnt.length === 1 ? "ID of a test sample" : "IDs of test samples"} (${listed(learnt)}): for these the test is not independent.`);
    if (unsure.length) add("test samples in the fit", heldBack, `The calibration set and the test set share ${countOf(unsure.length, "ID")} (${listed(unsure)}), and this model does not record the spectra it learnt from, so the report cannot tell which of the two samples ${unsure.length === 1 ? "that was" : "those were"}.`);
    if (strange.length) add("test samples in the fit", false, `The model was fitted on ${countOf(strange.length, "row")} with the ${strange.length === 1 ? "ID" : "IDs"} of test samples (${listed(strange)}) and with spectra that neither set has: the report cannot tell whether ${strange.length === 1 ? "that is another sample with this ID, or the same one" : "those are other samples with these IDs, or the same ones"} with a changed spectrum.`);
    if (alike.length) add("test samples in calibration", false, `${countOf(alike.length, "test sample")} ${alike.length === 1 ? "has" : "have"} the same values as a calibration sample (${listed(alike.map((k) => test.ids[k]))}): with ${countOf(test.cols, "variable")} that can be chance, or one sample in both sets.`);
    if (inBoth.length) add("test samples in calibration", true, `${countOf(inBoth.length, "test sample")} ${isAre(inBoth.length)} in the calibration set too, with the same spectrum (${listed(inBoth.map((k) => test.ids[k]))}): for these the test is not independent.`);
  }

  /** How many components the model has that a cross-validation is of; of a search the one it chose (its `components` are those it tried). */
  function componentsOf(given) {
    if (!given?.bestCV) return given?.components ?? null;
    return given.bestCV.components ?? given.bestEstimator?.components ?? given.bestNumComponents ?? given.bestComponents ?? given.results?.[parts.chosenIn(given)]?.components ?? null;
  }

  function componentsCheck(fitted, cv, error, add) {
    const [used, asked] = [fitted.components ?? (isRotated(fitted) ? fitted.numComponents : null), componentsOf(cv)];
    if (used !== null && asked !== null && JSON.stringify(used) !== JSON.stringify(asked)) add("components", true, `The cross-validation is of ${Number(asked) === 1 ? "1 component" : `${asked} components`}, the model has ${used}: ${error} is not that of this model.`);
  }

  /**
   * The evidence of a report of a calibration (patworks.report.calibration) as
   * data: everything that its page says, before there is a page. The model is
   * not refitted: every number comes from its predictions.
   *
   * fitted: a fitted regression model or pipeline; cal: the calibration
   * samples; test: a test set, or null.
   * options: crossValidation (of crossValidate(), nestedValidate() or a search),
   * response (its name or its place from 0, where cal has several), units (those of cal), groupColumn (which column
   * groups the samples), confirmation (as in a recipe: with testResultsShown
   * false the results of the test set are held back), search (of plsPathSearch(),
   * gridSearch(), screenPLS() ...), bootstrap (of bootstrapPLS()), sections (what is
   * not asked for is not worked out).
   *
   * Returns { response: { name, unit, together (how many the model predicts) },
   * model: { text, steps, settings, given, used (variables) }, metrics (a row per
   * set), primary (the set that SEP, bias, slope, Syx and R² are taken from),
   * sets (name, size and ranges),
   * samples (a row per sample), limits (of T² and Q, or null), groups, checks:
   * [{ rule, flagged, sentence }], groupErrors (a row per group and set, or null),
   * selection, diagnostics, interpretation, uncertainty (see report-parts.js; null
   * where not asked for or not given), crossValidationNote, seeds, said: [{ of, text }] (warnings
   * of the fit, the predictions and the cross-validation), exposures (the log of
   * the test set, or null), log (where it is from: confirmationOf()), heldBack, notShown, warnings }.
   */
  async function calibrationEvidence(fitted, cal, test, options = {}) {
    const NAME = "report.calibration()";
    onlyOptions(NAME, options, ["crossValidation", "search", "bootstrap", "response", "units", "groupColumn", "confirmation", "sections"]);
    checkFitted(NAME, fitted);
    checkSets(NAME, cal, test);
    return evidenceOf(NAME, fitted, ...stable([cal, test ?? null, options]));
  }

  /** The regression vector of a model, or null for one that has none. */
  function vectorOf(fitted, chosen) {
    try {
      return parts.coefficientsOf(fitted, chosen);
    } catch {
      return null;
    }
  }

  /** `whole` with the references that a model of several responses learned from, in its order and under its names, which its own functions ask for; null for a model of one. */
  function underItsNames(whole, { responseNames }) {
    if (!(responseNames?.length > 1)) return null;
    const references = pictures.referencesOf(whole, responseNames);
    if (!references) return whole; // (the model says what is not there)
    const { responseName, responseUnit, y, ...rest } = whole.response(0);
    return new Dataset({ ...rest, ...references });
  }

  /** calibrationEvidence() of data that nobody can change any more. `drawn`: with `figures`, those of the page (report-figures.js). */
  async function evidenceOf(NAME, fitted, cal, test, options, drawn = false) {
    const whole = cal;
    const chosen = chosenResponse(cal, options.response ?? 0);
    cal = chosen.cal;
    const { units = cal.responseUnit ?? "", groupColumn = "" } = options;
    for (const [option, value] of [["units", units], ["groupColumn", groupColumn]]) if (typeof value !== "string") throw new PatworksError("INVALID_OPTION", `${option} of ${NAME} must be a text; got ${shown(value)}.`);
    const begun = begin(NAME, fitted, cal, test, options.confirmation);
    const { confirmation, heldBack, forModel, ids } = begun;
    test = begun.test;
    const cv = crossValidated(NAME, options.crossValidation, chosen);
    const asked = sectionsAsked(NAME, options.sections, SECTIONS);
    // (Of a search and a bootstrap the rows are held to those of cal: one with test samples in it would tell their results.)
    const rowsKnown = { byRows: begun.byRows, testIds: begun.shared, heldBack: begun.hides, wayOut: confirmation.wayOut };
    const foldsCertain = checkFolds(options.crossValidation, cv, cal, cal.y, rowsKnown, chosen);
    const search = asked.has("selection") ? parts.searchOf(options) : null;
    if (search) parts.checkSearch(NAME, search);
    const searchCertain = search && (search === options.crossValidation ? foldsCertain : parts.checkRows("search", "Search", search, cal, rowsKnown, () => {
      const best = search.bestCV?.predictions || search.bestCV?.pooledPredictions ? crossValidated(NAME, search, chosen) : null;
      return best ? madeWithCal(search, best, cal, cal.y, chosen) : undefined;
    }, OTHER_REFERENCES, 'Give one made with refit: true, which keeps its model, and scored by a metric with a name (scoring: "rmse"; for classes "accuracy")'));
    const bootstrap = asked.has("uncertainty") ? (options.bootstrap ?? null) : null;
    if (bootstrap !== null) {
      parts.checkBootstrap(NAME, bootstrap);
      parts.responseIn(bootstrap, chosen); // (one of other responses is refused before anything is computed)
    }
    const apart = bootstrap && parts.otherResponses(bootstrap, fitted);
    const bootstrapCertain = bootstrap && parts.checkRows("bootstrap", "Bootstrap", bootstrap, cal, rowsKnown, () => parts.sameModel(bootstrap, vectorOf(fitted, chosen), fitted, chosen) ?? (bootstrap.type === "PCA" ? null : undefined), `${apart ? `it is of a model of ${countOf(apart.bootstrap, "response")}, and this one is of ${apart.model}` : "its regression coefficients are not those of this model"}. Give one of the same pipeline, made with cal`, 'Give one with the regression coefficients (quantities: ["reg", "vip"]), of a model that has them');
    // (sbc() is fitted on spectra without the analyte: their response is another one.)
    const ofModel = (predictions) => valuesOf(fitted.modelType === "SBC" ? { ...predictions, responseName: "" } : { values: predictions.values, responseName: fitted.responseName, responseNames: fitted.responseNames }, "The model", chosen);
    ofModel({ values: [] }); // (a model of another response is refused before anything is computed)
    const groupChecks = [];
    const groups = groupSummary(cal, forModel, groupColumn, cv, heldBack, (rule, flagged, sentence) => groupChecks.push({ rule, flagged, sentence }));

    const { notShown, warnings, guarded } = guarding(heldBack);
    const ofCal = await fitted.predict(cal);
    const ofTest = test ? await (heldBack ? predictHidden(fitted, forModel) : fitted.predict(forModel)) : null;
    const predicted = ofModel(ofCal);
    const testPredicted = ofTest && ofModel(ofTest);
    const reference = test ? (heldBack ? { y: test.y, unit: "", note: "" } : testReferences(chosen, test)) : { y: new Float64Array(0), unit: "", note: "" };
    const said = saidOf(fitted, ofCal, ofTest, cv, heldBack);
    const pooled = cv?.pooled ? metricsRow("cross-validation", "RMSECV", cv.pooled.rows.map((i) => cal.y[i]), cv.pooled.values) : null;
    const rows = [
      metricsRow("calibration", "RMSEC", cal.y, predicted),
      cv?.values ? metricsRow("cross-validation", "RMSECV", cal.y, cv.values) : null,
      test ? metricsRow("test", "RMSEP", reference.y, testPredicted) : null,
    ].filter(Boolean);
    if (rows[0]?.set !== "calibration") throw reportError("NoResponse", "cal has no sample with both a reference value and a prediction.");
    const primary = rows.at(-1);
    let crossValidationNote = "";
    if (pooled) {
      const used = new Set(cv.pooled.rows.filter((i, k) => Number.isFinite(cal.y[i]) && Number.isFinite(cv.pooled.values[k]))).size;
      crossValidationNote = `RMSECV and RPDCV use ${countOf(pooled.n, "pooled prediction pair")} for ${countOf(used, "distinct calibration row")}. Each valid prediction contributes once. The reference SD is ${sprintfG(pooled.referenceSD, 5)}. Repeated predictions are not independent samples. Row plots and sample diagnostics require one held-out prediction per row.`;
    } else if (cv?.pooled) crossValidationNote = "Cross-validation supplied neither one prediction per row nor complete pooled pairs. RMSECV and RPDCV are not reported.";

    const sameIds = ofTheFit(ids, cal) ? ids : null;
    const of = (section, item, run, calOnly = true) => (asked.has(section) ? guarded(item, run, { section, calOnly }) : null);
    const statistics = await guarded("T² and Q of the samples", () => outlierStatistics(fitted, cal, forModel, sameIds, heldBack));
    const sameRows = statistics?.sameRows ?? Boolean(sameIds);

    const checks = [];
    const add = (rule, flagged, sentence) => checks.push({ rule, flagged, sentence: capital(sentence) });
    const suffix = units ? ` ${units}` : "";
    if (heldBack) {
      add("test results", false, "Held back: the test references were not used for this report.");
      notShown.push({ item: "RMSEP and the checks against the test references", reason: "held back: the test references were not used for this report", expected: true });
    }
    confirmation.checks.forEach((check) => checks.push(check));
    if (!heldBack && reference.note) add("test results", false, `RMSEP and the test-set checks are not reported: ${reference.note}.`);
    const leftOut = new Set(fitted.omittedIds ?? []);
    rowChecks(fitted, begun, sameRows, "RMSEC", add, cal.ids.filter((id, i) => leftOut.has(id) && Number.isFinite(cal.y[i])));
    if (units && reference.unit && cal.responseUnit && reference.unit !== cal.responseUnit && rows.some(({ set }) => set === "test")) add("units", true, `The reference values of the test set are in ${reference.unit}, those of the calibration set in ${cal.responseUnit}: they are compared as they are.`);
    componentsCheck(fitted, cv, "RMSECV", add);
    const sets = [{ set: "calibration", ids: cal.ids, reference: cal.y, predicted, labels: groups.calibration }, ...(cv?.values ? [{ set: "cross-validation", ids: cal.ids, reference: cal.y, predicted: cv.values, labels: groups.calibration }] : []), ...(test ? [{ set: "test", ids: test.ids, reference: reference.y, predicted: testPredicted, labels: groups.test }] : [])];
    const groupErrors = asked.has("performance") && groups.kind === "column" ? parts.groupErrors(sets.filter(({ labels }) => labels)) : null;

    // The parts beyond the errors: what each needs of the model, or why it is not there.
    const coefficients = await of("interpretation", "Regression vector", async () => parts.coefficientsOf(fitted, chosen));
    const selection = search && (await of("selection", "Search result", async () => parts.selectionOf(search, units, searchCertain)));
    const uncertainty = bootstrap && (await of("uncertainty", "Bootstrap result", async () => parts.uncertaintyOf(bootstrap, vectorOf(fitted, chosen), bootstrapCertain, fitted, chosen)));
    const cooks = await of("diagnostics", "Cook's distance of the calibration samples", () => parts.cooksOf(fitted, underItsNames(whole, fitted) ?? cal, sameIds, chosen));
    let interpretation = null;
    if (asked.has("interpretation")) {
      const vip = await of("interpretation", "Variable importance (VIP)", async () => {
        if (typeof fitted.vip !== "function") throw new PatworksError("UNSUPPORTED_MODEL", isRotated(fitted) && fitted.base.vip ? "VIP is of the model before the rotation: give model.base" : "VIP needs a model that ends with pls()");
        return fitted.vip();
      });
      const loadings = await of("interpretation", "Loadings of the first components", () => parts.loadingsOf(fitted));
      const scores = await of("interpretation", `Scores of ${test ? "calibration and test samples" : "the calibration samples"}`, () => parts.scoresOf(fitted, cal, forModel), false);
      const importance = coefficients || vip ? null : await of("interpretation", "Permutation importance", () => parts.importanceOf(fitted, cal, forModel, heldBack ? [] : reference.y, fitted.responseNames?.length > 1 ? placeOf(fitted.responseNames, chosen) : null), false);
      interpretation = parts.interpretationOf(fitted, { coefficients, vip, loadings, scores, importance });
    }
    const time = asked.has("performance") ? pictures.timeColumn(cal) : null;
    if (time && findColumn(cal, time).type !== "text") add("time", false, `The calibration set has a column ${time}: residuals are also shown against time under Performance, to reveal drift.`);
    if (cv && !foldsCertain && !(selection && search === options.crossValidation)) unsureOf("cross-validation", begun, add);
    if (selection && !searchCertain) unsureOf("search", begun, add);
    const ofSearch = selection ? parts.responsesOf(search) : [];
    if (ofSearch.some((other) => nameKey(other) !== "") && nameKey(chosen.names[chosen.at]) !== "" && placeOf(ofSearch, chosen) < 0) {
      add("response of the search", true, `The search is of ${quoted(ofSearch)}, and this report of ${shown(chosen.name)}: what it chose, it chose for another response. Run it again with cal.response(${JSON.stringify(chosen.names[chosen.at])}).`);
    }
    for (const [what, run] of [["cross-validation", cv && options.crossValidation], ["search", selection && search !== options.crossValidation && search]]) {
      const rows = run ? filledSince(run, chosen) : [];
      if (rows.length) add(`references since the ${what}`, true, `The ${what} left ${countOf(rows.length, "row")} out of its score for want of a reference value (${listed(rows)}), and cal lacks none there now: it is of the data as they were before. Run it again with cal.`);
    }
    if (uncertainty && !bootstrapCertain) unsureOf("bootstrap", begun, add);
    if (uncertainty?.same === false) add("model of the bootstrap", true, `The bootstrap is of another model than this one: ${uncertainty.otherResponses ? `it is of a model of ${countOf(uncertainty.otherResponses.bootstrap, "response")}, and this one is of ${uncertainty.otherResponses.model}` : "its regression coefficients differ from those of the model"}, and so its intervals are not of this model.`);
    slopeAndBias(rows, pooled, heldBack, suffix, add);
    const missing = [["SEP", primary.sep], ["slope", primary.slope], ["Syx", primary.syx], ["R²", primary.r2]].filter(([, value]) => !Number.isFinite(value)).map(([name]) => name);
    if (missing.length) add("statistics", false, `${missing.join(", ")} of the ${primary.set} set cannot be computed from its ${countOf(primary.n, "reference value")} (too few, or all equal) and ${missing.length === 1 ? "is" : "are"} shown as –.`);
    outsideLimits(statistics, cal, test, notShown.find(({ item }) => item === "T² and Q of the samples")?.reason, add);
    const inTest = test ? finite(reference.y) : [];
    if (inTest.length) {
      const [low, high] = [smallest(finite(cal.y)), largest(finite(cal.y))];
      const beyond = inTest.filter((v) => v < low || v > high).length;
      const span = `(${sprintfG(low, 3)}${suffix} to ${sprintfG(high, 3)}${suffix})`;
      add("reference range", beyond > 0, beyond === 0 ? `All test reference values lie inside the calibration range ${span}.` : beyond === 1 ? `1 test sample has a reference value outside the calibration range ${span}: its prediction is an extrapolation.` : `${beyond} test samples have reference values outside the calibration range ${span}: their predictions are extrapolations.`);
    }

    const setRow = (set, data, y) => ({ set, name: data.name ?? "", n: data.rows, responseMin: finite(y).length ? smallest(finite(y)) : NaN, responseMax: finite(y).length ? largest(finite(y)) : NaN, axisMin: smallest(data.axis), axisMax: largest(data.axis), variables: data.cols });
    const sampleRows = (set, data, y, values, byId, more = () => ({})) =>
      data.ids.map((id, i) => {
        const row = byId?.get(id);
        return { id, set, reference: y[i], predicted: values[i], ...more(i), ...(row ? { t2: row.t2, q: row.q, outside: row.beyond } : {}) };
      });
    const e = {
      response: { name: chosen.name, unit: units, together: fitted.responseNames?.length ?? 1 },
      model: { ...((await guarded("Steps of the fitted model", async () => describedModel(fitted))) ?? { text: fitted.modelType ?? "a model of its own", steps: [], settings: [], preprocessed: true }), given: cal.cols, used: fitted.outputAxis?.length ?? null },
      // The order of the sets is that of the page: calibration, cross-validation, test.
      metrics: [rows[0], ...(pooled ? [pooled] : []), ...rows.slice(1)],
      primary: primary.set,
      sets: [setRow("calibration", cal, cal.y), ...(test ? [setRow("test", test, reference.y)] : [])],
      samples: [...sampleRows("calibration", cal, cal.y, predicted, statistics?.calibration, (i) => (cv?.values ? { crossValidated: cv.values[i] } : {})), ...(test ? sampleRows("test", test, reference.y, testPredicted, statistics?.test) : [])],
      groupErrors, selection, uncertainty, interpretation,
      diagnostics: asked.has("diagnostics") ? { cooks, outside: null, errors: statistics ? null : parts.largestErrors(sets) } : null,
      limits: statistics && { confidence: statistics.confidence, t2: statistics.limits.t2, t2Calibration: statistics.limits.t2Calibration, q: statistics.limits.q, ofFit: statistics.ofFit },
      groups, checks: [...checks, ...groupChecks], crossValidationNote, said, exposures: confirmation.exposures, log: confirmation.log, heldBack, notShown, warnings,
      seeds: [...(cv?.seeds ?? []), ...(selection && search !== options.crossValidation ? seedsOf(search, "Search", Boolean(search.candidateIndices)) : []), ...(uncertainty ? seedsOf(bootstrap, "Bootstrap", true) : []), ...(interpretation?.importance ? [`Permutation importance: seed = ${interpretation.importance.seed}`] : [])],
    };
    if (e.diagnostics && e.limits) e.diagnostics.outside = parts.outsideRows(e.samples, e.limits);
    // (Of the test set the figures get what the model may see and the references of this report, none while they are held back.)
    if (drawn) e.figures = await guarded("Figures", () => pictures.ofCalibration(e, { fitted, cal, whole, chosen, test: forModel, reference: reference.y, predicted, testPredicted, crossValidated: cv?.values ?? null, crossValidation: options.crossValidation, search, bootstrap }, { asked, many: wordsFor(cal)[1], guarded }));
    return e;
  }

  // ----------------------------------------- the report of a calibration, as a page

  /** The sections of a calibration's report, in their order. */
  const SECTIONS = ["summary", "data", "pipeline", "preprocessing", "selection", "performance", "diagnostics", "interpretation", "uncertainty", "provenance"];
  const HELD_BACK = "Held back: the test references were not used for this report.";

  function notesGiven(name, { notes = [] }) {
    const lines = Array.isArray(notes) ? [...notes] : [notes];
    if (!lines.every((line) => typeof line === "string")) throw badOption(`notes of ${name} must be a text or a list of lines; got ${shown(notes)}.`);
    return lines;
  }

  function sectionsAsked(name, sections, all) {
    if (sections === undefined) return new Set(all);
    const list = typeof sections === "string" ? [sections] : sections;
    if (!Array.isArray(list) || !list.length) throw badOption(`sections of ${name} must be a list of ${all.map(shown).join(", ")}; got ${shown(sections)}.`);
    for (const section of list) {
      if (!all.includes(section)) throw badOption(`sections of ${name} must be of ${all.map(shown).join(", ")}; got ${shown(section)}.`);
    }
    return new Set(list);
  }

  /** The name of a set with its size (describeSet in calibration.m). */
  const describedSet = (set) => (set ? `${set.name ? `${set.name} (` : ""}n = ${set.n}${set.name ? ")" : ""}` : "none");

  /** Which error estimates that of future samples, naming only the sets that the report has (errorGuide in calibration.m). */
  function errorGuide(has, heldBack) {
    if (has("test")) return "RMSEP on the test set estimates the error on future samples, RMSEC is optimistic";
    if (has("cross-validation")) return "RMSECV estimates the error on future samples of the kind in the calibration set (it is not an independent test), RMSEC is optimistic";
    return `RMSEC is optimistic because it is computed on the samples the model was fitted to, and this report has ${heldBack ? "the test results held back" : "no test reference values"} and no cross-validation to estimate the error on future samples`;
  }

  /** The tiles of the Summary, { name: value } and their labels (summaryCard in calibration.m). */
  function summaryCard({ metrics, primary, sets }, units) {
    const suffix = units ? ` (${units})` : "";
    const [calibration, test] = sets;
    const main = metrics.find((row) => row.set === primary);
    const tiles = [
      ["NumCalibration", "n calibration", calibration.n],
      ...(test ? [["NumTest", "n test", test.n]] : []),
      ...metrics.flatMap((row) => [[row.metric, `${row.metric}${suffix}`, row.rmse], [row.rpdLabel, `${row.rpdLabel} (SD/RMSE)`, row.rpd]]),
      ["SEP", `SEP${suffix}`, main.sep], ["Bias", `Bias${suffix}`, main.bias], ["Slope", "Slope", main.slope], ["Syx", `Syx${suffix}`, main.syx], ["R2", "R²", main.r2],
    ];
    return [Object.fromEntries(tiles.map(([name, , value]) => [name, value])), tiles.map(([, label]) => label)];
  }

  /** The log of the test set as rows: what an entry holds besides these is not printed. */
  function useOfTestSet(exposures) {
    const text = (value) => (["string", "number", "boolean"].includes(typeof value) ? String(value) : "");
    return exposures.map((entry) => ({ Time: text(entry.at), What: text(entry.how), Model: text(entry.model), "Copied from": `${text(entry.imported)}${entry.conflict ? " (differs from this browser's own entry of that time)" : ""}` }));
  }

  /** The section on how often the results of the test set were looked at: the log, or that there is none. `held`: what to say of held-back results, or "". `nameLog` gives the CSV file of the log its name. */
  function testUse(builder, plain, e, held, nameLog = () => {}) {
    builder.addSection("Use of the test set", { level: 2 });
    if (held) plain(held);
    if (e.log === "other") builder.addText("The page keeps a log of looks at the results of its test set, but no test sample of this report has an ID of that set, so it is not printed: this report cannot say how often these results had been looked at. If they are the same samples under other IDs, give the log to the report: `{ confirmation }`.");
    else if (e.exposures === null) builder.addText("No log was given; this report cannot say how often these results had been looked at.");
    else {
      builder.addText(`${e.log === "page" ? "The page's own log, as it was when the script started: models whose test results it showed" : "The log that was given for this report: models whose test results were shown"}, and scripts run while they were hidden. Scripts run after that are not in it, nor is a look at the results outside the page.`);
      if (e.exposures.length) {
        builder.addTable(useOfTestSet(e.exposures), { caption: `Entries of the log (${e.exposures.length})`, maxRows: e.exposures.length });
        nameLog();
      } else builder.addText("The log has no entry.");
    }
    e.checks.filter(({ rule }) => rule === "log of the page").forEach(({ sentence }) => plain(sentence));
  }

  /** What the page calls one row of the data and several: spectra, or a few variables without a name (dataWords in classification.m). */
  const wordsFor = (cal) => (cal.cols <= 20 && /^(?:variable(?: index)?)?$/i.test(cal.axisName ?? "") ? ["sample", "variable profiles"] : ["spectrum", "spectra"]);

  /**
   * What the pages of both reports share: the builder with its words, `missing()`
   * (what the evidence lacks, once, in the first section that the page has), and
   * `draw(...keys)`, which puts the figures of these names in, those that there are,
   * and `finished()`, which adds the Provenance and gives the content.
   */
  function pageOf(e, cal, { title, author, engineBuild, held = HELD_BACK }) {
    const { heldBack } = e;
    const [calibrationSet, testSet] = e.sets;
    const { builder, put, content, created } = draft({ title, author, subtitle: [e.model.text, calibrationSet.name, heldBack ? held : ""].filter(Boolean).join("  ·  ") });
    const note = (text) => builder.addText(text, { style: "note" });
    /** A text with names in it: nothing in it is a mark. */
    const plain = (text) => put({ kind: "sentences", style: "note", lead: text, items: [] });
    const list = (lead, items) => put({ kind: "sentences", style: "normal", lead, items });
    const say = (entries) => entries.forEach(({ item, reason, expected }) => builder.addNotShown(item, reason, { expected }));
    const missing = () => {
      const here = e.notShown.filter(({ section }) => !section);
      e.notShown = e.notShown.filter(({ section }) => section);
      say(here);
    };
    /** What a section of its own lacks, there. */
    const lacking = (section) => say(e.notShown.filter((one) => one.section === section));

    const draw = (...keys) => keys.forEach((key) => {
      const { figure, caption, width } = e.figures?.get(key) ?? {};
      if (figure) builder.addFigure(figure, { caption, width });
    });

    function finished({ asked, crossValidation, name, ...more }) {
      const provenance = {
        Generator: `PATworks Online, API version ${API_VERSION}`, EngineBuild: engineBuild, Created: created, CalibrationData: describedSet(calibrationSet), TestData: describedSet(testSet), TestResultsHeldBack: heldBack,
        Model: e.model.text, ModelRefitted: false, CrossValidation: crossValidation, Seeds: e.seeds, ...(e.className ? { TrueClassesFrom: e.className } : {}), DataProvenance: Object.fromEntries(Object.entries(cal.source ?? {}).filter(([, value]) => typeof value === "string" && value.trim() !== "")),
      };
      if (asked.has("provenance")) {
        builder.addSection("Provenance");
        note("How to read: what produced this report, so that it can be reproduced.");
        missing();
        const data = Object.entries(provenance.DataProvenance);
        builder.addKeyValue(
          ["Software", "Engine build", "Report created (UTC)", "Calibration data", "Test data", ...(e.className ? ["True classes from"] : []), "Model", "Model refitted", "Cross-validation", "Random seeds", ...(data.length ? data.map(([key]) => `Data ${key}`) : ["Data provenance"])],
          [provenance.Generator, engineBuild, created, provenance.CalibrationData, provenance.TestData, ...(e.className ? [e.className] : []), e.model.text, "no: predictions use the supplied fitted model", crossValidation, e.seeds.length ? e.seeds.join("; ") : "none recorded in the supplied results", ...(data.length ? data.map(([, value]) => value) : ["not recorded"])],
          { caption: "Software, data and model" },
        );
        if (testSet) testUse(builder, plain, e, heldBack ? held : "");
        builder.addSection("Settings", { level: 2 });
        if (e.model.settings.length) builder.addTable(e.model.settings.map(({ step, name, setting, value }) => ({ Step: step, Name: name, Setting: setting, Value: value })), { caption: "Settings of every step: its options and their values in this model (given or left at the default; nothing that a fit produces is listed)", maxRows: 120 });
        else builder.addText("The steps of this model take no options, so there are no settings to list.");
      }
      return content({ name: `${name}${heldBack ? "-blind" : ""}.html`, heldBack, provenance, ...more, checks: e.checks, warnings: e.warnings });
    }
    return { builder, note, plain, list, missing, lacking, draw, finished };
  }

  /**
   * The report of a fitted regression model (patworks.report.calibration): its
   * errors, the checks that raise flags, the data, the steps and where it all
   * comes from, as one page. The model is not refitted. `fitted`, `cal` and
   * `test` (null for none) and the options crossValidation, search, bootstrap,
   * response, units, groupColumn and confirmation as for calibrationEvidence(); and
   *   title     ("Calibration report: <response>"), author, notes (a text or a
   *             list of lines, as addText() takes them; under the checks)
   *   sections  which of SECTIONS (all)
   * Returns a content (see the top of reports.js) that also has metrics, checks
   * [{ rule, flagged, sentence }] and warnings (items that failed).
   */
  async function calibration(fitted, cal, test, options = {}) {
    const NAME = "report.calibration()";
    onlyOptions(NAME, options, ["crossValidation", "search", "bootstrap", "response", "units", "groupColumn", "confirmation", "title", "author", "notes", "sections"]);
    checkFitted(NAME, fitted);
    checkSets(NAME, cal, test);
    const [author, title] = [textGiven(`author of ${NAME}`, options.author), titleOf(NAME, options, null)];
    const lines = notesGiven(NAME, options);
    const asked = sectionsAsked(NAME, options.sections, SECTIONS);
    const { crossValidation, search, bootstrap, response, units: given, groupColumn, confirmation } = options;
    const own = stable([cal, test ?? null, { crossValidation, search, bootstrap, sections: [...asked], response, ...(given === undefined ? {} : { units: given }), ...(groupColumn === undefined ? {} : { groupColumn }), confirmation }]);
    const e = await evidenceOf(NAME, fitted, ...own, true);
    // From here on the page has the evidence, and of the data cal alone: what is held back is not at hand.
    return calibrationPage(e, own[0], { title, author, lines, asked, engineBuild: await buildId().catch(() => "unavailable") });
  }

  function calibrationPage(e, cal, { title, author, lines, asked, engineBuild }) {
    const { heldBack, response, metrics, groups } = e;
    const [calibrationSet, testSet] = e.sets;
    const { unit } = response;
    const [suffix, bracket] = unit ? [` ${unit}`, ` (${unit})`] : ["", ""];
    const has = (set) => metrics.some((row) => row.set === set);
    const [one, many] = wordsFor(cal);
    const axis = `${cal.axisName || "variable"}${cal.axisUnit ? ` (${cal.axisUnit})` : ""}`;
    const label = `${response.name}${bracket}`;
    const page = pageOf(e, cal, { title: title ?? `Calibration report: ${response.name}`, author, engineBuild });
    const { builder, note, plain, list, missing, lacking, draw, finished } = page;

    if (asked.has("summary")) {
      builder.addSection("Summary");
      plain(`How to read: the errors are in the response units${suffix}; ${errorGuide(has, heldBack)}, and every flag below states the rule that raised it.`);
      const [card, labels] = summaryCard(e, unit);
      builder.addMetrics(card, { caption: "Model performance", labels });
      if (e.crossValidationNote) note(e.crossValidationNote);
      builder.addKeyValue(
        ["Model", "Response", "Calibration data", "Test data", "SEP, bias, slope, Syx and R² from"],
        [e.model.text, `${label}${response.together > 1 ? `; the model predicts ${response.together} responses together, and this report is of this one` : ""}`, describedSet(calibrationSet), `${describedSet(testSet)}${heldBack ? "; results held back" : ""}`, e.primary],
      );
      builder.addText("**Checks**");
      list("", e.checks);
      if (lines.some((line) => line.trim())) builder.addText(["**Notes**", "", ...lines]);
      missing();
      if (asked.size === SECTIONS.length) {
        const without = [...(e.selection ? [] : ["Model selection (give `search`, a result of `plsPathSearch()`, `gridSearch()` or `screenPLS()`)"]), ...(e.uncertainty ? [] : ["Uncertainty (give `bootstrap`, a result of `bootstrapPLS()`)"])];
        if (without.length) note(`Not included: ${without.join(" and ")}.`);
      }
    }

    if (asked.has("data")) {
      builder.addSection("Data");
      note(`How to read: each ${one} is coloured by its reference value; look for ${many} that stand apart${has("test") ? ", and check in the table that the test range lies inside the calibration range" : `; the table gives the response range of the calibration set and the axis range of ${testSet ? "both sets" : "it"}`}.`);
      missing();
      draw("spectra");
      lacking("data");
      builder.addTable(e.sets.map((set) => ({ Set: set.set, N: set.n, ResponseMin: set.responseMin, ResponseMax: set.responseMax, AxisMin: set.axisMin, AxisMax: set.axisMax, NumVariables: set.variables })), { caption: `Samples, response and axis range per set (response: ${label}; axis: ${axis})` });
      if (groups.table) builder.addTable(groups.table.map((row) => ({ Group: row.group, Calibration: row.calibration, ...("test" in row ? { Test: row.test } : {}) })), { caption: `Samples per group (${groups.column}) and set`, maxRows: 60 });
      if (heldBack) plain(HELD_BACK);
      else if (testSet && !has("test")) plain(`No test reference values for ${label}: ${e.checks.find(({ rule }) => rule === "test results")?.sentence ?? "there are none."}`);
    }

    if (asked.has("pipeline")) {
      builder.addSection("Pipeline");
      note(`How to read: the steps run in this order on every new ${one}; each was fitted together with the model and is reused unchanged for prediction.`);
      missing();
      draw("pipeline");
      lacking("pipeline");
      builder.addTable(e.model.steps.map(({ step, name, settings, group }) => ({ Step: step, Name: name, Settings: settings, ...(e.model.steps.some((other) => other.group) ? { Group: group } : {}) })), { caption: "Steps of the fitted model", maxRows: 100 });
      if (e.model.used !== null) plain(`The ${many} have ${countOf(e.model.given, "variable")}; ${countOf(e.model.used, "value")} of each ${one} ${e.model.used === 1 ? "reaches" : "reach"} the model.`);
      const fit = e.said.filter(({ of }) => of === "the fit");
      if (fit.length) list("What the fit warned of", fit.map(({ text }) => ({ flagged: false, sentence: text })));
    }

    if (asked.has("preprocessing")) {
      builder.addSection("Preprocessing");
      note(`How to read: the raw ${many} and the ${many} after the preprocessing steps; differences that remain after preprocessing are what the model sees.`);
      missing();
      if (!e.model.preprocessed) builder.addText("The model has no preprocessing steps.");
      draw("preprocessing");
      lacking("preprocessing");
    }

    // (Without its result a section is there only when it was asked for by name; the Summary says so otherwise.)
    const shows = (section) => asked.has(section) && (e[section] || asked.size < SECTIONS.length);
    if (shows("selection")) parts.selectionPage(page, e);

    if (asked.has("performance")) {
      builder.addSection("Performance");
      note(`How to read: points should follow the 1:1 line with a slope near 1 and a bias near 0; residuals should scatter randomly around zero. The residual limits are the bias ± 2 SD${has("test") ? " and the Bland-Altman limits of agreement the bias ± 1.96 SD of the same differences (prediction − reference)" : " of the differences (prediction − reference)"}; check whether they are acceptable for the intended use.`);
      missing();
      if (heldBack) plain(HELD_BACK);
      builder.addMetrics(
        metrics.map((row) => ({ Set: row.set, Metric: row.metric, N: row.n, RMSE: row.rmse, SEP: row.sep, Bias: row.bias, R2: row.r2, Slope: row.slope, Intercept: row.intercept, Syx: row.syx, SlopeSE: row.slopeSE, RPDLabel: row.rpdLabel, ReferenceSD: row.referenceSD, RPD: row.rpd })),
        { caption: `Prediction metrics per set (errors in the response units${suffix}; SlopeSE = Syx / sqrt(sum((y - mean(y))²)); RPD = ReferenceSD / RMSE)` },
      );
      note("RPD is the sample SD of each set's reference values divided by its RMSE (SD/RMSE). RPDC uses fitted pairs, RPDCV uses out-of-fold pairs and RPDP uses held-out pairs. Compare reference ranges and sample counts before comparing ratios.");
      draw("predicted", "predictedCV");
      if (e.crossValidationNote) note(e.crossValidationNote);
      draw("residuals", "agreement", "time");
      lacking("performance");
      const rest = e.said.filter(({ of }) => of !== "the fit");
      if (rest.length) list("Warnings", rest.map(({ of, text }) => ({ flagged: false, sentence: `${capital(of)}: ${text}` })));
      if (e.groupErrors) builder.addTable(e.groupErrors, { caption: `Errors per group (${groups.column}): RMSE and bias${bracket}; bias = mean of prediction − reference`, maxRows: 60 });
      const crossed = e.samples.some((row) => "crossValidated" in row);
      const scale = magnitude(e.samples.map((row) => row.reference));
      builder.addTable(
        e.samples.map((row) => ({
          SampleID: row.id, Set: row.set, Reference: row.reference, Predicted: row.predicted, ...(crossed ? { CrossValidated: row.crossValidated ?? NaN } : {}), Error: cleaned(row.predicted - row.reference, scale),
          ...(e.limits ? { T2: row.t2, Q: row.q, Outside: row.outside } : {}),
        })),
        { caption: `Predicted against reference, for each sample${bracket}: Error = Predicted − Reference${e.limits ? `; Outside: beyond the ${percent(e.limits.confidence)} limit of T² or Q (T² ${e.limits.ofFit ? `${sprintfG(e.limits.t2Calibration, 4)} for calibration and ` : ""}${sprintfG(e.limits.t2, 4)} for ${e.limits.ofFit ? "test" : "all"} samples; Q ${sprintfG(e.limits.q, 4)})` : ""}`, maxRows: 200 },
      );
    }

    if (asked.has("diagnostics")) parts.diagnosticsPage(page, e, bracket);
    if (asked.has("interpretation")) parts.interpretationPage(page, e, axis, bracket);
    if (shows("uncertainty")) parts.uncertaintyPage(page, e, axis);

    const crossValidation = e.crossValidationNote || (has("cross-validation") ? "supplied result (out-of-fold predictions), as given by the caller" : "none");
    return finished({ asked, crossValidation, name: "calibration-report", metrics: metrics.map((row) => ({ ...row })) });
  }

  const pictures = figureFunctions({ Dataset, PatworksError, capital, placeOf, plots });
  const parts = partFunctions({ PatworksError, capital, cleaned, columnNames, countOf, describedModel, finite, isAre, listed, magnitude, ofTheFit, permutationImportance, placeOf, reportError, settingText, shown, sprintfG });

  const { writeModelReport, writeValidationReport } = validationFunctions({ guarding, pictures, checkRun, chosenIn: parts.chosenIn, componentsCheck, scoreFits, testUse, unscoredOf, HELD_BACK, API_VERSION, Dataset, PatworksError, begin, capital, checkSets, cleaned, countOf, describedModel, draft, isAre, labelText: (label) => labelText(label), labelsOf, magnitude, nativeScore, noHidden, onlyOptions, placeOf, regressionStatistics, rowChecks, scoreResponse, settingText, settingsFile, shown, stable, titleOf });

  // ------------------------------------ the evidence of a classification, as data

  const NOT_ASSIGNED = "Not assigned";
  const HELD_BACK_CLASSES = "Held back: the true classes of the test set were not used for this report.";
  /** A label as text, as PATworks compares them; null for a sample that is in no class, or in several. */
  const labelText = (label) => (label === null || label === undefined || label === "" || Number.isNaN(label) ? null : String(label));
  const distinct = (list) => [...new Set(list)];

  /**
   * Counts of predicted against true classes: { order, counts (true classes in
   * rows) }. In `order` are the classes of the model, then others that occur, then
   * null if a sample is not assigned (confusionCounts in classification.m).
   */
  function confusionOf(truth, predicted, classes) {
    const others = distinct([...truth, ...predicted]).filter((label) => label !== null && !classes.includes(label));
    const order = [...classes, ...others, ...(predicted.includes(null) ? [null] : [])];
    const place = new Map(order.map((label, k) => [label, k]));
    const counts = order.map(() => order.map(() => 0));
    truth.forEach((label, i) => counts[place.get(label)][place.get(predicted[i])]++);
    return { order, counts };
  }

  /** One row per class of the model (classMetrics in classification.m): how many are truly of it, sensitivity, specificity and precision; NaN where nothing can tell. */
  function classRows(set, { order, counts }, classes) {
    const sum = (list) => list.reduce((a, b) => a + b, 0);
    const ratio = (part, all) => (all > 0 ? part / all : NaN);
    const total = sum(counts.map(sum));
    return classes.map((name) => {
      const k = order.indexOf(name);
      const [found, own, called] = [counts[k][k], sum(counts[k]), sum(counts.map((row) => row[k]))];
      return { set, class: name, n: own, sensitivity: ratio(found, own), specificity: ratio(total - own - called + found, total - own), precision: ratio(found, called) };
    });
  }

  /** The distance of each sample to each class, as in the Coomans plot (coomansData.m): { of, distances: [a list per sample] }. */
  function classDistances(fitted, predictions) {
    const { reducedQ, reducedT2, rule, scores, labels } = predictions;
    const q = fitted.classes.length;
    if (q < 2) throw new PatworksError("UNSUPPORTED_MODEL", "the model has fewer than two classes");
    const each = (distance) => Array.from({ length: labels.length }, (_, i) => Array.from({ length: q }, (__, k) => distance(i, k)));
    if (reducedQ && reducedT2) {
      const both = { q: (a) => a, t2: (_, b) => b, combined: (a, b) => Math.hypot(a, b) / Math.SQRT2, both: Math.max }[rule];
      return { of: "SIMCA", distances: each((i, k) => both(reducedQ[i * q + k], reducedT2[i * q + k])) };
    }
    if (fitted.centroids && scores) {
      const a = fitted.centroids.length / q;
      return { of: "PLSDA", distances: each((i, k) => Math.sqrt(Array.from({ length: a }, (_, c) => (scores[i * a + c] - fitted.centroids[k * a + c]) ** 2).reduce((x, y) => x + y, 0))) };
    }
    throw new PatworksError("UNSUPPORTED_MODEL", isRotated(fitted) ? "the distances to the classes are measured in the scores before the rotation: give model.base" : "class distances need a model that ends with simca() or plsda()");
  }

  /** The scores of each sample of `data` on the latent variables of the model: [a list per sample]. (What a rotated model predicts comes from the model before, with the scores of that: its own are those of transform().) */
  async function latentScores(fitted, predictions, data) {
    return scoresIn(fitted, isRotated(fitted) ? { ...predictions, scores: (await fitted.transform(data)).scores, components: fitted.numComponents } : predictions);
  }
  function scoresIn(fitted, { scores, components, labels }) {
    if (fitted.modelType === "simca") throw new PatworksError("UNSUPPORTED_MODEL", "a SIMCA model has one principal component model per class, so there is no common score space for all samples");
    if (!scores || !Number.isInteger(components) || scores.length !== labels.length * components) throw new PatworksError("UNSUPPORTED_MODEL", "scores need a model with latent variables, plsda()");
    return Array.from({ length: labels.length }, (_, i) => Array.from(scores.subarray(i * components, (i + 1) * components)));
  }

  /** The checks of PATworks' report (classChecks in classification.m), on the most honest set that can be scored: the last. */
  function classChecks(results, classes, detail, add) {
    const { set, truth, predicted } = results.findLast((one) => one.truth);
    const n = truth.length;
    if (set === "calibration") add("calibration only", false, "Accuracy is from the calibration set only; add a test set with true classes or cross-validation for an honest estimate.");
    const wrong = truth.filter((label, i) => label !== predicted[i]).length;
    add("misclassified", wrong > 0, wrong ? `${wrong} of ${n} ${set} samples ${isAre(wrong)} misclassified (listed under Misclassified samples).` : `Every ${set} sample is classified correctly.`);
    const none = predicted.filter((label) => label === null).length;
    if (none) {
      const row = detail.find((one) => one.set === set);
      const split = Number.isFinite(row?.noClass) && Number.isFinite(row?.severalClasses) ? ` (${row.noClass} accepted by no class, ${row.severalClasses} by several)` : "";
      add("not assigned", false, `${none} of ${n} ${set} samples ${none === 1 ? "is assigned to no single class and counts" : "are assigned to no single class and count"} as misclassified${split}.`);
    }
    const unknown = distinct(truth).filter((label) => !classes.includes(label));
    if (unknown.length) {
      const count = truth.filter((label) => unknown.includes(label)).length;
      add("unknown classes", true, `${countOf(count, `${set} sample`)} ${count === 1 ? "belongs" : "belong"} to ${unknown.length === 1 ? "a class" : "classes"} the model was not trained on (${unknown.join(", ")}): ${count === 1 ? "it" : "they"} cannot be classified correctly.`);
    }
    const absent = classes.filter((name) => !truth.includes(name));
    if (absent.length && set !== "calibration") add("absent classes", true, `The ${set} set has no samples of ${absent.join(", ")}, so ${absent.length === 1 ? "its" : "their"} sensitivity is not tested.`);
    for (const name of classes) if (truth.includes(name) && !truth.some((label, i) => label === name && predicted[i] === name)) add("class never found", true, `No ${set} sample of class ${name} is assigned to it (sensitivity 0).`);
  }

  /**
   * The evidence of a report of a classification (patworks.report.classification)
   * as data. The model is not refitted.
   *
   * fitted: a fitted classifier or a pipeline that ends in one, of any kind: what
   * it lacks (distances, scores) is said; cal, test (or null) and the options
   * crossValidation, groupColumn and confirmation as for calibrationEvidence().
   * The true classes are those of the datasets (withClasses()), compared as text.
   * A test set without classes is predicted and counted, not scored.
   *
   * Returns { classes, className, model, metrics: [{ set, n, correct, accuracy }] and
   * confusion: [{ set, order, counts }] of each set that is scored, classMetrics (a
   * row per class and set), assignments (how many are in one class, in none, in
   * several; empty when all are in one), sets, results: [{ set, ids, truth
   * or null, predicted (null: not assigned) }], distances, scores, and the rest as
   * calibrationEvidence() has it }.
   */
  async function classificationEvidence(fitted, cal, test, options = {}) {
    const NAME = "report.classification()";
    onlyOptions(NAME, options, ["crossValidation", "groupColumn", "confirmation"]);
    checkFitted(NAME, fitted, true);
    checkSets(NAME, cal, test);
    return classEvidenceOf(NAME, fitted, ...stable([cal, test ?? null, options]));
  }

  async function classEvidenceOf(NAME, fitted, cal, test, options, drawn = null) {
    const { groupColumn = "" } = options;
    if (typeof groupColumn !== "string") throw badOption(`groupColumn of ${NAME} must be a text; got ${shown(groupColumn)}.`);
    if (!cal.classes) throw reportError("NoClasses", `cal has no true classes: give them with pw.datasets.withClasses(cal, labels), or the name of a column.${cal.classProblem ? ` ${cal.classProblem}` : ""}`);
    const begun = begin(NAME, fitted, cal, test, options.confirmation);
    const { confirmation, heldBack, forModel, ids } = begun;
    test = begun.test;
    const cv = crossValidatedClasses(NAME, options.crossValidation, cal);
    const foldsCertain = checkFolds(options.crossValidation, cv, cal, Array.from(cal.classes, labelText), { byRows: begun.byRows, testIds: begun.shared, heldBack: begun.hides, wayOut: confirmation.wayOut });
    const groupChecks = [];
    const groups = groupSummary(cal, forModel, groupColumn, cv, heldBack, (rule, flagged, sentence) => groupChecks.push({ rule, flagged, sentence }));
    const { notShown, warnings, guarded } = guarding(heldBack);

    const classes = fitted.classes.map(String);
    const className = cal.className ?? "class";
    const ofCal = await fitted.predict(cal);
    const ofTest = test ? await (heldBack ? predictHidden(fitted, forModel) : fitted.predict(forModel)) : null;
    for (const [predictions, data] of [[ofCal, cal], [ofTest, test]]) if (data && predictions?.labels?.length !== data.rows) throw reportError("NotClassifier", `${NAME}: predict() of this ${fitted.modelType ?? "model"} gives no class for each sample.`);
    const said = saidOf(fitted, ofCal, ofTest, cv, heldBack);
    const texts = (labels) => Array.from(labels, labelText);
    const results = [
      { set: "calibration", ids: cal.ids, truth: texts(cal.classes), predicted: texts(ofCal.labels) },
      ...(cv?.values ? [{ set: "cross-validation", ids: cal.ids, truth: texts(cal.classes), predicted: cv.values }] : []),
      ...(test ? [{ set: "test", ids: test.ids, truth: test.classes ? texts(test.classes) : null, predicted: texts(ofTest.labels) }] : []),
    ];
    const scored = results.filter(({ truth }) => truth);
    const confusion = scored.map(({ set, truth, predicted }) => ({ set, ...confusionOf(truth, predicted, classes) }));
    const metrics = scored.map(({ set, truth, predicted }) => {
      const correct = truth.filter((label, i) => label === predicted[i]).length;
      return { set, n: truth.length, correct, accuracy: correct / truth.length };
    });
    // Which of those in no single class are in none and which in several, only the model's own answer tells (assignmentDetail in classification.m).
    const assignments = results.map(({ set, predicted }) => {
      const oneClass = predicted.filter((label) => label !== null).length;
      const { rejected, ambiguous } = { calibration: ofCal, test: ofTest }[set] ?? {};
      const number = (list) => (oneClass === predicted.length ? 0 : list ? Array.from(list).filter(Boolean).length : NaN);
      return { set, n: predicted.length, oneClass, noClass: number(rejected), severalClasses: number(ambiguous) };
    });
    const detail = assignments.some(({ n, oneClass }) => oneClass < n) ? assignments : [];
    const both = (run) => () => [["calibration", ofCal], ["test", ofTest]].filter(([, predictions]) => predictions).map(([set, predictions]) => ({ set, ...run(predictions) }));
    const distances = await guarded("Distances to the classes", async () => both((p) => classDistances(fitted, p))());
    const scores = await guarded("Scores of the samples", async () => {
      const own = [];
      for (const [set, predictions, data] of [["calibration", ofCal, cal], ["test", ofTest, forModel]]) if (predictions) own.push({ set, scores: await latentScores(fitted, predictions, data) });
      return own;
    });

    const checks = [];
    const add = (rule, flagged, sentence) => checks.push({ rule, flagged, sentence: capital(sentence) });
    let testNote = "";
    if (heldBack) {
      add("test results", false, HELD_BACK_CLASSES);
      notShown.push({ item: "Accuracy, confusion matrix and class metrics of the test set", reason: "held back: the true classes of the test set were not used for this report", expected: true });
    }
    confirmation.checks.forEach((check) => checks.push(check));
    if (test && !heldBack && !test.classes) {
      const column = test.samples?.names.find((name) => nameKey(name) === nameKey(className));
      testNote = `it has no true classes${column ? `, though a column ${column}: withClasses(test, ${JSON.stringify(column)}) makes them of it` : ""}${test.classProblem ? `. ${test.classProblem.replace(/\.$/, "")}` : ""}`;
      add("test results", false, `The test set is predicted but not scored: ${testNote}.`);
    }
    // ("class" is what withClasses() calls labels without a name.)
    const named = [["the test set", test?.classes ? test.className : null], ["the model", fitted.className]].filter(([, name]) => name && nameKey(name) !== "class" && nameKey(className) !== "class" && nameKey(name) !== nameKey(className));
    for (const [what, name] of named) add("name of the classes", true, `The classes of ${what} are called ${name}, those of the calibration set ${className}: they are compared by their labels.`);
    rowChecks(fitted, begun, ofTheFit(ids, cal), "its accuracy", add);
    if (cv && !foldsCertain) unsureOf("cross-validation", begun, add);
    componentsCheck(fitted, cv, "its accuracy", add);
    if (cv?.pooled) add("cross-validation", false, "The cross-validation gives no single prediction for each calibration sample (its splits are repeated or partial), so it is not scored here.");
    classChecks(results, classes, detail, add);

    const e = {
      classes, className, testNote,
      model: { ...((await guarded("Steps of the fitted model", async () => describedModel(fitted))) ?? { text: fitted.modelType ?? "a model of its own", steps: [], settings: [], preprocessed: true }), given: cal.cols, used: fitted.outputAxis?.length ?? null },
      metrics, confusion, classMetrics: confusion.flatMap((one) => classRows(one.set, one, classes)), assignments: detail,
      sets: [["calibration", cal], ...(test ? [["test", test]] : [])].map(([set, data]) => ({ set, name: data.name ?? "", n: data.rows })),
      results, distances, scores,
      groups, checks: [...checks, ...groupChecks], seeds: cv?.seeds ?? [], said, exposures: confirmation.exposures, log: confirmation.log, heldBack, notShown, warnings,
    };
    // (`drawn`: the sections whose figures the page has.)
    if (drawn) e.figures = await guarded("Figures", () => pictures.ofClassification(e, { fitted, cal, test: forModel }, { asked: drawn, many: wordsFor(cal)[1], guarded }));
    return e;
  }

  // ------------------------------------- the report of a classification, as a page

  const CLASS_SECTIONS = ["summary", "data", "performance", "distances", "scores", "misclassified", "provenance"];

  /** Names for the columns of a table, each once, and no longer than 60 characters (confusionTable in classification.m). */
  function columnNames(names, taken) {
    const used = new Set(taken);
    return names.map((name) => {
      const short = name.length > 60 ? `${whole(name.slice(0, 60))}…` : name;
      let own = short;
      for (let k = 1; used.has(own); k++) own = `${short}_${k}`;
      used.add(own);
      return own;
    });
  }

  /** Which accuracy estimates that of future samples, naming only the sets that are scored (accuracyGuide in classification.m). */
  function accuracyGuide(has, heldBack) {
    if (has("test")) return "accuracy on the test set estimates performance on future samples; calibration accuracy is optimistic.";
    if (has("cross-validation")) return "cross-validated accuracy estimates performance on future samples of the kind in the calibration set (it is not an independent test); calibration accuracy is optimistic.";
    return `calibration accuracy is optimistic because the model was fitted to these samples, and this report has ${heldBack ? "the test results held back" : "no scored test set"} and no cross-validation to estimate performance on future samples.`;
  }

  /**
   * The report of a fitted classifier (patworks.report.classification): accuracy,
   * confusion matrices, sensitivity, specificity and precision of each class, the
   * checks that raise flags, the samples per class, the distances to the classes,
   * the scores, every sample in a wrong class and where it all comes from, as one
   * page. Arguments and the options crossValidation, groupColumn and confirmation as
   * for classificationEvidence(); title ("Classification report"), author, notes and
   * sections (of CLASS_SECTIONS, all) as for calibration(). Returns a content
   * that also has metrics, classMetrics, confusion, checks and warnings.
   */
  async function classification(fitted, cal, test, options = {}) {
    const NAME = "report.classification()";
    onlyOptions(NAME, options, ["crossValidation", "groupColumn", "confirmation", "title", "author", "notes", "sections"]);
    checkFitted(NAME, fitted, true);
    checkSets(NAME, cal, test);
    const [author, title] = [textGiven(`author of ${NAME}`, options.author), titleOf(NAME, options, "Classification report")];
    const lines = notesGiven(NAME, options);
    const asked = sectionsAsked(NAME, options.sections, CLASS_SECTIONS);
    const { crossValidation, groupColumn, confirmation } = options;
    const own = stable([cal, test ?? null, { crossValidation, ...(groupColumn === undefined ? {} : { groupColumn }), confirmation }]);
    const e = await classEvidenceOf(NAME, fitted, ...own, asked);
    // From here on the page has the evidence, and of the data cal alone: what is held back is not at hand.
    return classificationPage(e, own[0], { title, author, lines, asked, engineBuild: await buildId().catch(() => "unavailable") });
  }

  function classificationPage(e, cal, { title, author, lines, asked, engineBuild }) {
    const { heldBack, classes, groups, metrics, results } = e;
    const [calibrationSet, testSet] = e.sets;
    const has = (set) => metrics.some((row) => row.set === set);
    const [, many] = wordsFor(cal);
    const { builder, note, plain, list, missing, lacking, draw, finished } = pageOf(e, cal, { title, author, engineBuild, held: HELD_BACK_CLASSES });
    const label = (name) => name ?? NOT_ASSIGNED;
    const setName = (set) => capital(set);
    /** What cannot be shown belongs to its own section; the first section of the page says it where that one is not asked for. */
    const apart = (item, section) => {
      const at = asked.has(section) ? e.notShown.findIndex((one) => one.item === item) : -1;
      return at < 0 ? [] : e.notShown.splice(at, 1);
    };
    const lacks = { distances: apart("Distances to the classes", "distances"), scores: apart("Scores of the samples", "scores") };
    // (What there is instead, if there is.)
    if (e.distances?.[0].of === "SIMCA") lacks.scores = lacks.scores.map((one) => ({ ...one, reason: `${one.reason}; ${asked.has("distances") ? "Class distances gives" : 'the section "distances" gives'} the distance of each sample to the class models` }));
    const notHere = (entries) => entries.forEach(({ item, reason, expected }) => builder.addNotShown(item, reason, { expected }));
    // (Only what was asked for can be missed.)
    const unasked = new Set([["Distances to the classes", "distances"], ["Scores of the samples", "scores"]].flatMap(([item, section]) => (asked.has(section) ? [] : [item])));
    e.notShown = e.notShown.filter(({ item, expected }) => !expected || !unasked.has(item));
    /** The rows of the two sets that the model has seen or predicted: [{ set, ids, truth, predicted, i }]. */
    const samples = results.filter(({ set }) => set !== "cross-validation").flatMap(({ set, ids, truth, predicted }) => ids.map((id, i) => ({ set, id, truth: truth ? truth[i] : null, predicted: predicted[i], i })));
    const perSample = (of, values, names) => {
      const own = new Map(of.map((one) => [one.set, one]));
      return samples.map(({ set, id, truth, predicted, i }) => ({ SampleID: id, Set: set, TrueClass: truth, PredictedClass: label(predicted), ...Object.fromEntries(names.map((name, k) => [name, values(own.get(set))[i][k]])) }));
    };
    const FIXED = ["SampleID", "Set", "TrueClass", "PredictedClass"];

    if (asked.has("summary")) {
      builder.addSection("Summary");
      note(`How to read: ${accuracyGuide(has, heldBack)} Check per-class sensitivity in Performance: a high overall accuracy can hide a class that is missed.`);
      const tiles = [
        ["NumCalibration", "n calibration", calibrationSet.n], ...(testSet ? [["NumTest", "n test", testSet.n]] : []), ["NumClasses", "Classes", classes.length],
        ...metrics.map(({ set, accuracy }) => [`Accuracy_${set.replace("-", "_")}`, `Accuracy (${set})`, accuracy]),
      ];
      builder.addMetrics(Object.fromEntries(tiles.map(([name, , value]) => [name, value])), { caption: "Classification performance", labels: tiles.map(([, words]) => words) });
      builder.addKeyValue(["Model", "Classes", "Calibration data", "Test data"], [e.model.text, classes.join(", "), describedSet(calibrationSet), `${describedSet(testSet)}${heldBack ? "; results held back" : ""}`]);
      builder.addText("**Checks**");
      list("", e.checks);
      if (lines.some((line) => line.trim())) builder.addText(["**Notes**", "", ...lines]);
      missing();
    }

    if (asked.has("data")) {
      builder.addSection("Data");
      note(`How to read: ${many} are coloured by their true class; the table gives the number of samples per class in each set${heldBack ? "; the classes of the test set are held back" : ""}.`);
      missing();
      draw("spectra");
      lacking("data");
      // The classes of the model, then others that occur, then samples without a true class (classCounts in classification.m).
      const sets = results.filter(({ set, truth }) => set !== "cross-validation" && (truth || !heldBack));
      const present = distinct([...classes, ...sets.flatMap(({ truth }) => truth ?? [])]);
      const rows = present.map((name) => ({ Class: name, ...Object.fromEntries(sets.map(({ set, truth }) => [setName(set), (truth ?? []).filter((one) => one === name).length])) }));
      if (sets.some(({ truth }) => !truth)) rows.push({ Class: "No true class", ...Object.fromEntries(sets.map(({ set, truth, predicted }) => [setName(set), truth ? 0 : predicted.length])) });
      builder.addTable(rows, { caption: `Samples per class (${e.className}) and set`, maxRows: 200 });
      if (groups.table) builder.addTable(groups.table.map((row) => ({ Group: row.group, Calibration: row.calibration, ...("test" in row ? { Test: row.test } : {}) })), { caption: `Samples per group (${groups.column}) and set`, maxRows: 60 });
      if (heldBack) plain(HELD_BACK_CLASSES);
    }

    if (asked.has("performance")) {
      builder.addSection("Performance");
      note("How to read: rows are true classes and columns predicted classes; the diagonal holds the correct assignments. Sensitivity is the share of a class that is found, precision the share of a predicted class that is correct.");
      missing();
      if (heldBack) plain(HELD_BACK_CLASSES);
      for (const { set, order, counts } of e.confusion) {
        draw({ calibration: "confusion", test: "confusionTest" }[set]);
        const truly = new Set(results.find((one) => one.set === set).truth);
        const names = columnNames(order.map((name) => `Predicted ${label(name)}`), ["TrueClass"]);
        builder.addTable(
          order.flatMap((name, k) => (name !== null && (truly.has(name) || classes.includes(name)) ? [{ TrueClass: name, ...Object.fromEntries(names.map((column, j) => [column, counts[k][j]])) }] : [])),
          { caption: `Confusion matrix: ${set} (rows true, columns predicted)`, maxRows: 200 },
        );
      }
      const test = results.find(({ set }) => set === "test");
      if (test && !test.truth) {
        if (!heldBack) builder.addNotShown("Confusion matrix: test", `the test set is predicted but not scored: ${e.testNote}. Give it the true classes with pw.datasets.withClasses(test, labels) to score it.`);
        builder.addTable(distinct(test.predicted).map((name) => ({ PredictedClass: label(name), N: test.predicted.filter((one) => one === name).length })), { caption: `Predicted classes of the test set (${heldBack ? "the true classes are held back" : "no true classes to compare with"})` });
      }
      lacking("performance");
      builder.addMetrics(e.classMetrics.map((row) => ({ Set: row.set, Class: row.class, N: row.n, Sensitivity: row.sensitivity, Specificity: row.specificity, Precision: row.precision })), { caption: "Sensitivity, specificity and precision per class and set" });
      if (e.assignments.length) builder.addTable(e.assignments.map((row) => ({ Set: row.set, N: row.n, OneClass: row.oneClass, NoClass: row.noClass, SeveralClasses: row.severalClasses })), { caption: "Assignments per set: samples assigned to one class, to no class and to several classes (not assigned samples count as misses)" });
      if (e.said.length) list("Warnings", e.said.map(({ of, text }) => ({ flagged: false, sentence: `${capital(of)}: ${text}` })));
      const crossed = results.find(({ set }) => set === "cross-validation")?.predicted;
      builder.addTable(
        samples.map(({ set, id, truth, predicted, i }) => ({ SampleID: id, Set: set, TrueClass: truth, PredictedClass: label(predicted), ...(crossed ? { CrossValidated: set === "calibration" ? label(crossed[i]) : null } : {}) })),
        { caption: `Predicted class of each sample${crossed ? "; CrossValidated: by a model that was fitted without it" : ""}` },
      );
    }

    if (asked.has("distances")) {
      builder.addSection("Class distances");
      if (e.distances) {
        note(e.distances[0].of === "SIMCA" ? "How to read: each sample's distance to each class model, relative to its limit; a sample is accepted by a class whose distance is at most 1. The figure has the first two classes, the table all." : "How to read: each sample's distance to the centroid of each class, in the score space of the model; it is assigned to the nearest. The figure has the first two classes (its 1:1 line is as near to both), the table all.");
        missing();
        draw("distances");
        lacking("distances");
        const names = columnNames(classes.map((name) => `To ${name}`), FIXED);
        builder.addTable(perSample(e.distances, ({ distances }) => distances, names), { caption: "Distance of each sample to the classes" });
      } else {
        note("How to read: class distances are given for SIMCA and PLS-DA models with at least two classes; this report has none, for the reason below.");
        missing();
        notHere(lacks.distances);
      }
    }

    if (asked.has("scores")) {
      builder.addSection("Scores");
      if (e.scores) {
        note(`How to read: samples of one class should form a group separated from the others${testSet ? "; test samples should fall among the calibration samples of their class" : ""}.`);
        missing();
        draw("scores");
        lacking("scores");
        const names = Array.from({ length: e.scores[0].scores[0].length }, (_, k) => `LV${k + 1}`);
        builder.addTable(perSample(e.scores, ({ scores }) => scores, names), { caption: "Scores of each sample on the latent variables" });
      } else {
        note("How to read: scores are given for models with one set of latent variables for all classes; this report has none, for the reason below.");
        missing();
        notHere(lacks.scores);
      }
    }

    if (asked.has("misclassified")) {
      builder.addSection("Misclassified samples");
      note(`How to read: every sample whose predicted class differs from its true class; check these for labelling errors, unusual ${many} or overlapping classes.`);
      missing();
      if (heldBack) plain(HELD_BACK_CLASSES);
      const wrong = results.flatMap(({ set, ids, truth, predicted }) => (truth ? ids.flatMap((id, i) => (truth[i] === predicted[i] ? [] : [{ SampleID: id, Set: set, TrueClass: truth[i], PredictedClass: label(predicted[i]) }])) : []));
      if (wrong.length) builder.addTable(wrong, { caption: "Misclassified samples", maxRows: 100 });
      else builder.addText("No sample is misclassified.");
    }

    const crossValidation = has("cross-validation") ? "supplied result (out-of-fold predictions), as given by the caller" : e.checks.some(({ rule }) => rule === "cross-validation") ? "supplied result, not scored: it has no single prediction for each sample" : "none";
    const copied = (rows) => rows.map((row) => ({ ...row }));
    return finished({ asked, crossValidation, name: "classification-report", metrics: copied(metrics), classMetrics: copied(e.classMetrics), confusion: e.confusion.map(({ set, order, counts }) => ({ set, classes: order, counts })) });
  }

  return { calibration, calibrationEvidence, classification, classificationEvidence, writeModelReport, writeValidationReport };
}

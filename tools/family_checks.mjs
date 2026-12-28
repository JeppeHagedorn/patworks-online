// What every pipeline model and step of a later family must do, whatever it
// computes (docs/ADDING_A_FAMILY.md). The check of a family
// (tools/check_<family>.mjs) calls these for each of its models and steps, by
// PATworks' name as a string, and adds the checks of its numbers:
//
//   import { loadEngine, familyChecks } from "./family_checks.mjs";
//   const pw = await loadEngine();
//   const { check, finish, model, step } = familyChecks(pw);
//   await model("PredictorEnvelope", pw.predictorEnvelope, { data, settings: [{ dimension: 1 }, { dimension: 2 }] });
//   await step("RobustPCA", pw.robustPca, { data, settings: [...], before: pw.pls({ components: 2 }) });
//   await called("tsne()", (d) => pw.tsne(d, { numComponents: 2 }), { data });
//   finish();
//
// A step that learns from the reference values is declared so in contract.js,
// `{ ...laterStep, learns: "y", response: "numeric" }`: step() then expects
// fitSteps() to refuse it. One that says nothing does not get them.
// A dataset with several responses is tried too, by called() as well: what
// learns none of them gives the same, what learns one says so (contract.js:
// `responses`, 1 if not said), what learns all of them, as a step before pls(),
// predicts all. There the second response is twice the first, and each is
// predicted as alone; a model for which that holds with some settings only
// (no random starts, no trimming) names them: model(..., { twice: { ... } }).
//
// Results are compared number for number (Object.is), not within a limit: a
// refit in a fold, a grid search and a reopened recipe run the same code on the
// same rows as a fit by hand. tools/check_contract.mjs looks for the names in
// the checks that use this file, so one that is registered and not tried fails
// there.

import { readFileSync } from "node:fs";

const web = new URL("../web/", import.meta.url);

/** patworks.js with the start module and the one of the later families; the extras are where they are (read when something needs them). */
export async function loadEngine() {
  const pw = await import(new URL("patworks.js", web).href);
  const bytes = (name) => readFileSync(new URL(`pkg/${name}_bg.wasm`, web));
  await pw.load({ module: bytes("patworks_wasm"), more: bytes("patworks_more"), prefetch: false });
  return pw;
}

/** The numbers and labels of a result, for comparison. */
const said = (p) => (p === null || p === undefined ? p : [Array.from(p.values ?? []), Array.from(p.labels ?? []), Array.from(p.probabilities ?? [])].flat());
const alike = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => Object.is(v, b[i]));

/** The engine's objects made and freed while `run` runs, by class: of its three modules in `at`, where patworks.js was loaded from. */
async function counted(run, at) {
  const glue = Object.assign({}, ...(await Promise.all(["more", "extra", "wasm"].map((name) => import(new URL(`pkg/patworks_${name}.js`, at).href)))));
  const counts = {};
  const undo = [];
  for (const [name, c] of Object.entries(glue)) {
    if (typeof c !== "function" || !c.prototype?.free || !c.__wrap) continue;
    const count = (counts[name] = { made: 0, freed: 0 });
    const { __wrap: wrap } = c;
    const { free } = c.prototype;
    c.__wrap = (ptr) => (count.made++, wrap(ptr));
    c.prototype.free = function () {
      count.freed++;
      return free.call(this);
    };
    undo.push(() => ((c.__wrap = wrap), (c.prototype.free = free)));
  }
  try {
    await run();
  } finally {
    undo.forEach((restore) => restore());
  }
  return Object.entries(counts).filter(([, { made }]) => made);
}

/** The lists (typed arrays too) and plain objects in `value`, itself first. */
const insides = (value) => (ArrayBuffer.isView(value) ? [value] : Array.isArray(value) || Object.getPrototypeOf(value ?? 0) === Object.prototype ? [value, ...Object.values(value).flatMap(insides)] : []);
/** A copy of options as a script may write them: its lists and plain objects are new. */
const written = (value) => (ArrayBuffer.isView(value) ? value.slice() : Array.isArray(value) ? value.map(written) : insides(value).length ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, written(v)])) : value);

/** `at`: the folder of the patworks.js that `pw` is, web/ if not said. */
export function familyChecks(pw, at = web) {
  let failures = 0;
  /** Print one check; `detail` is said when it fails. */
  const check = (what, ok, detail = "") => {
    if (!ok) failures++;
    console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail !== "" ? `: ${detail}` : ""}`);
    return ok;
  };
  /** Print an observed difference against its limit. */
  const within = (what, observed, limit) => check(`${what.padEnd(78)} ${Number(observed).toExponential(1)}  (limit ${limit.toExponential(0)})`, observed <= limit);
  /** How a call is refused: "CODE", or what it gave instead. */
  const refusal = (run) => Promise.resolve().then(run).then(() => "no error", (error) => `${error.code}${error.details?.id ? ` ${error.details.id}` : ""}: ${error.message}`);
  const finish = (done = "All checks passed.") => {
    console.log(failures ? `\n${failures} check(s) FAILED.` : `\n${done}`);
    process.exit(failures ? 1 : 0);
  };

  /** The same rows with two responses, the first theirs, the second twice as large. */
  const twoResponses = ({ y, responseName: _, responseUnit: __, ...rest }) => new pw.Dataset({ ...rest, Y: Float64Array.from({ length: 2 * y.length }, (_, k) => (1 + (k % 2)) * y[k >> 1]), responseNames: ["first", "second"] });

  /** What holds for a pipeline, given by `make(settings, own)`, `own` the step or model itself (by its factory if not said): used by model() and step(). */
  async function pipelineHolds(name, make, { data, settings, classes, gaps, twice = settings[0] }) {
    const contract = await import(new URL("contract.js", at).href);
    const template = () => make(settings[0]);
    const asGiven = [data.X, data.y].map((list) => Float64Array.from(list));
    const foldIds = Array.from({ length: data.rows }, (_, i) => i % 4);
    const rows = (test) => foldIds.map((_, i) => i).filter(test);
    const held = async (settings, d = data) => {
      const out = new Array(d.rows);
      for (let fold = 0; fold < 4; fold++) {
        const test = rows((i) => foldIds[i] === fold);
        const fitted = await make(settings).fit(d.take(rows((i) => foldIds[i] !== fold)));
        const p = said(await fitted.predict(d.take(test)));
        fitted.dispose();
        test.forEach((row, k) => (out[row] = p[k]));
      }
      return out;
    };
    const fitted = await template().fit(data);
    const all = said(await fitted.predict(data));
    check("fit and predict: every row gets a result, the same in a second fit", all.length >= data.rows && alike(all, said(await (await template().fit(data)).predict(data))));
    const some = rows((i) => i % 5 === 2);
    const few = said(await fitted.predict(data.take(some))).slice(0, some.length);
    check("a row's result does not depend on the rows beside it", alike(few, some.map((i) => all[i])));
    const unknown = new pw.Dataset({ ...data, y: new Float64Array(data.rows).fill(NaN), classes: null });
    check("nor on the reference value or the class it has itself", alike(said(await fitted.predict(unknown)), all));
    const byHandWritten = await make(settings[0], { op: name, version: 1, ...settings[0] }).fit(data);
    check("written by hand, { op, version, ... }, it is the same step", alike(said(await byHandWritten.predict(data)), all));
    byHandWritten.dispose();

    const cv = await pw.crossValidate(template(), data, { foldIds });
    const byHand = await held(settings[0]);
    check("crossValidate = a fit by hand on the rows of the other folds, in every fold", alike(said(cv.predictions).slice(0, data.rows), byHand));
    // Splits that are no partition: one alone.
    const splitOf = (fold) => ({ trainIndices: rows((i) => foldIds[i] !== fold), testIndices: rows((i) => foldIds[i] === fold) });
    const one = await pw.crossValidate(template(), data, { splits: [splitOf(1)] });
    check("... and with splits", alike(said(one.splitPredictions[0]).slice(0, splitOf(1).testIndices.length), splitOf(1).testIndices.map((i) => byHand[i])));

    // (A method without options has one setting.)
    const search = () => pw.gridSearch(({ k }) => make(settings[k]), { k: settings.map((_, k) => k) }, data, { foldIds });
    const trial = () => pw.permutationTest(template(), data, { numPermutations: 3, cv: { foldIds } });
    const { results, bestParameters, bestEstimator } = await search();
    const scores = [];
    for (const s of settings) scores.push((await pw.crossValidate(make(s), data, { foldIds, scoring: classes ? "accuracy" : "rmse" })).score);
    const best = scores.indexOf(classes ? Math.max(...scores) : Math.min(...scores));
    // (Two settings of a classifier can be right as often.)
    check(`gridSearch chooses among ${settings.length} settings as their cross-validations say`, (classes || new Set(scores).size > 1 || settings.length === 1) && bestParameters.k === best && results.every(({ score }, k) => Math.abs(score - scores[k]) <= 1e-12 * scores[k]), `${JSON.stringify(bestParameters)}, scores ${scores}`);
    check("... and its bestEstimator is that pipeline, fitted on all rows", alike(said(await bestEstimator.predict(data)), said(await (await make(settings[best]).fit(data)).predict(data))));
    const { pValue, observedStatistic } = await trial();
    const { score } = await pw.crossValidate(template(), data, { foldIds, scoring: "auto" });
    check("permutationTest runs, and its statistic of the data as they are is crossValidate's score", pValue > 0 && pValue <= 1 && Math.abs(observedStatistic - score) <= 1e-12 * Math.abs(score), `${pValue}, ${observedStatistic} and ${score}`);
    const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => make(settings[k]), { k: settings.map((_, k) => k) }, train, inner), data, { method: data.groups ? "groups" : "venetian", folds: 3 });
    const positions = (ids) => ids.map((id) => data.ids.indexOf(id));
    const outer = [];
    for (const { bestParameters: { k }, trainIds, testIds } of nested.outerFolds) {
      const kept = await make(settings[k]).fit(data.take(positions(trainIds)));
      outer.push(alike(said(await kept.predict(data.take(positions(testIds)))).slice(0, testIds.length), positions(testIds).map((i) => said(nested.predictions)[i])));
    }
    check("nestedValidate: each outer fold is predicted by its chosen model, fitted without it", outer.length > 1 && outer.every(Boolean), outer.join(" "));

    if (classes) {
      const several = await template().fit(twoResponses(data));
      check("a dataset with several responses gives the same: none is read", alike(said(await several.predict(twoResponses(data))), all));
      several.dispose();
    } else if (!contract.responsesRefusal(contract.planOf(template(), "fit"), ["first", "second"])) {
      // The second is twice the first, so one model of both is that of the first.
      const several = await make(twice).fit(twoResponses(data));
      const alone = twice === settings[0] ? all : said(await (await make(twice).fit(data)).predict(data));
      const { values, cols } = await several.predict(twoResponses(data));
      const size = Math.max(...alone.map(Math.abs));
      const off = values.length === 2 * data.rows && cols === 2 ? Math.max(...Array.from(values, (v, k) => Math.abs(v / (1 + (k % 2)) - alone[k >> 1]))) / size : NaN;
      check("two responses, one twice the other, are fitted together: each is predicted as alone (limit 1e-9)", off <= 1e-9, `${off}`);
      several.dispose();
    } else {
      const answer = await refusal(() => template().fit(twoResponses(data)));
      const [, named] = answer.match(/^SEVERAL_RESPONSES: (\w+)\(\) (?:takes|works with) one response/) ?? [];
      check(`several responses are refused by the function that takes one: ${named}()`, typeof pw[named] === "function", `${answer} (responsesRefusal() of web/contract.js writes it)`);
    }

    const wrong = [];
    for (const s of settings) {
      const file = JSON.stringify(pw.recipe({ study: data, window: [data.axis[0], data.axis[data.cols - 1]], template: make(s) }));
      const opened = pw.openRecipe(file);
      // (An opened recipe spells out the defaults of the engine's own steps: here only this one must be the same letter for letter.)
      const own = ({ steps }) => JSON.stringify(steps.filter((step) => step.op === name));
      const results = async (t) => said(await (await t.fit(data)).predict(data));
      if (JSON.stringify(opened.recipe) !== file) wrong.push(`${JSON.stringify(s)}: not the same text`);
      if (own(opened.template) !== own(make(s)) || own(make(s)) === "[]") wrong.push(`${JSON.stringify(s)}: not the same options`);
      if (!alike(await results(opened.template), await results(make(s)))) wrong.push(`${JSON.stringify(s)}: not the same results`);
    }
    check("a recipe, saved and opened, has the same text, the same step and gives the same results", !wrong.length, wrong.join("; "));

    const given = new pw.Dataset({ ...data, X: Float64Array.from(data.X), y: Float64Array.from(data.y), classes: data.classes?.slice() });
    const coming = template().fit(given);
    given.X.fill(1);
    given.y.reverse();
    check("the data changed right after the call do not reach the fit", alike(said(await (await coming).predict(data)), all));

    const gap = new pw.Dataset({ ...data, X: Float64Array.from(data.X, (v, i) => (i === 3 * data.cols + 1 ? NaN : v)) });
    const answer = await refusal(() => template().fit(gap));
    check(gaps === "taken" ? "a missing value is taken" : "a missing value is refused, and the sample named", gaps === "taken" ? answer === "no error" : answer.startsWith("NON_FINITE") && answer.includes(data.ids[3]), answer);

    check("predict() without a dataset is refused by name", (await refusal(() => fitted.predict())).startsWith("INVALID_OPTION"), await refusal(() => fitted.predict()));
    fitted.dispose();
    check("dispose() ends it", (await refusal(() => fitted.predict(data))).startsWith("STALE_HANDLE"), await refusal(() => fitted.predict(data)));
    const objects = await counted(async () => {
      await pw.crossValidate(template(), data, { foldIds });
      await pw.gridSearch(({ k }) => make(settings[k]), { k: [0] }, data, { foldIds, refit: false });
      if (classes) await trial();
    }, at);
    check(`the engine's objects made in the folds are freed (${objects.map(([n, { made }]) => `${n} ${made}`).join(", ") || "none"})`, objects.every(([, { made, freed }]) => made === freed), JSON.stringify(objects));
    check("the data are left as they were", alike(Array.from(data.X), Array.from(asGiven[0])) && alike(Array.from(data.y), Array.from(asGiven[1])));
    return { all, byHand };
  }

  /** What holds for the options of a factory. */
  async function optionsHold(name, factory, settings) {
    const made = factory(settings[0]);
    check(`${name}: the factory gives a plain step of that name, which cannot be changed`, made.op === name && Object.isFrozen(made) && JSON.stringify(JSON.parse(JSON.stringify(made))) === JSON.stringify(made), JSON.stringify(made));
    const unknown = await refusal(() => factory({ noSuchOption: 1 }));
    check("an option it does not have is refused by name", unknown.startsWith("INVALID_OPTION") && unknown.includes("noSuchOption"), unknown);
    const loose = settings.filter((s) => {
      const given = written(s);
      const step = factory(given);
      const text = JSON.stringify(step);
      for (const inside of insides(given)) for (const key of Object.keys(inside)) inside[key] = 0;
      return JSON.stringify(step) !== text || !insides(step).every(Object.isFrozen);
    });
    check("what the caller changes in its lists afterwards does not reach it", !loose.length, JSON.stringify(loose));
  }

  /** A model at the end of a pipeline: `name` PATworks' name, `factory` its function, `settings` two or more that differ, the first the one looked at; `gaps: "taken"` where it takes missing values; `twice`: the settings with which a response and its double are predicted as alone, where the first are not. */
  async function model(name, factory, { data, settings, steps = () => [pw.snv()], gaps = "refused", twice }) {
    console.log(`\n${name} as a pipeline model\n`);
    await optionsHold(name, factory, settings);
    const make = (s, own = factory(s)) => pw.pipeline(...steps(), own);
    const kind = pw.pipeline(factory(settings[0])).constructor.name;
    const asStep = await Promise.all([() => pw.resolveSteps([pw.snv(), factory(settings[0])]), () => pw.preprocess(data, [factory(settings[0])])].map(refusal));
    check("among preprocessing steps it is refused", asStep[0].startsWith("INVALID_STEP") && asStep[1].startsWith("INVALID_OPTION"), asStep.join(" / "));
    return pipelineHolds(name, make, { data, settings, classes: /Classifier/.test(kind), gaps, twice });
  }

  /** A step before a model (`before`, which decides the kind of the pipeline). What contract.js says that it learns is held too. */
  async function step(name, factory, { data, settings, steps = () => [], before = pw.pls({ components: 1 }), gaps = "refused" }) {
    console.log(`\n${name} as a step\n`);
    await optionsHold(name, factory, settings);
    const { declared } = await import(new URL("contract.js", at).href);
    const { learns, response } = declared(factory(settings[0]));
    const make = (s, own = factory(s)) => pw.pipeline(...steps(), own, before);
    const out = await pipelineHolds(name, make, { data, settings, classes: /Classifier/.test(make(settings[0]).constructor.name), gaps });
    if (response === "numeric") {
      // fitSteps() has no reference values to give, and before a classifier they do not reach a step.
      check('it learns from the reference values, and web/contract.js says so: learns "y"', learns === "y", learns);
      const alone = await refusal(() => pw.fitSteps([...steps(), factory(settings[0])], data));
      check("pw.fitSteps() refuses it and says why", alone.startsWith("INVALID_OPTION") && alone.includes(name) && /reference values/.test(alone), alone);
      const two = new pw.Dataset({ ...data, classes: data.ids.map((_, i) => (i % 2 ? "a" : "b")), className: "class" });
      const blind = await refusal(() => pw.pipeline(...steps(), factory(settings[0]), pw.knn({ neighbors: 3 })).fit(two));
      check("before a classifier it is refused too", /^(INVALID_STEP patworks:preprocessing:MissingResponse|UNSUPPORTED_PIPELINE)/.test(blind), blind);
      return out;
    }
    const alone = await pw.fitSteps([...steps(), factory(settings[0])], data);
    const transformed = await alone.transform(data);
    check("pw.fitSteps() fits and applies it alone", transformed.X.length === data.rows * transformed.cols && transformed.X.every(Number.isFinite), `${transformed.X.length}`);
    alone.dispose();
    const several = await pw.fitSteps([...steps(), factory(settings[0])], twoResponses(data));
    const both = await several.transform(twoResponses(data));
    check("... also of a dataset with several responses, which stay with their rows", alike(both.X, transformed.X) && both.responseNames.join() === "first,second", both.responseNames.join());
    several.dispose();
    // What it may not learn from: changed for the fit alone, it changes nothing in what the step gives.
    const ready = steps().length ? await (await pw.fitSteps(steps(), data)).transform(data) : data;
    const given = async (d) => {
      const fitted = await pw.fitSteps([factory(settings[0])], d);
      const { X } = await fitted.transform(ready);
      fitted.dispose();
      return Array.from(X);
    };
    const changed = {};
    if (learns !== "y" && ready.classes) changed["the classes"] = new pw.Dataset({ ...ready, classes: ready.classes.slice().reverse() });
    if (learns === "none") changed["the rows it is fitted on"] = ready.take(ready.ids.flatMap((_, i) => (i % 2 ? [] : [i])));
    const whole = await given(ready);
    const found = [];
    for (const [what, other] of Object.entries(changed)) if (!alike(await given(other), whole)) found.push(what);
    if (Object.keys(changed).length) check(`web/contract.js says learns "${learns}", and it does not learn from ${Object.keys(changed).join(" or ")}`, !found.length, `it does from ${found.join(" and ")}`);
    return out;
  }

  /** A function that is no model or step (`pw.tsne(dataset, options)`): `run(d)` calls it on the dataset `d`; `keeps` when its result is a fitted object, which holds the engine's; `several(result)` of one that takes several responses: whether that of "first" and "second" has both. */
  async function called(name, run, { data, keeps = false, several }) {
    console.log(`\n${name}\n`);
    const text = (result) => JSON.stringify(result, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v, (x) => (Number.isFinite(x) || typeof x !== "number" ? x : String(x))) : v));
    const copy = () => new pw.Dataset({ ...data, X: Float64Array.from(data.X), y: data.y && Float64Array.from(data.y), ids: data.ids.slice(), groups: data.groups?.slice(), classes: data.classes?.slice() });
    let first;
    const objects = await counted(async () => (first = text(await run(data))), at);
    check("a second call gives the same", first !== undefined && first !== "{}" && text(await run(data)) === first, String(first).slice(0, 80));
    if (!keeps) check(`the engine's objects are freed (${objects.map(([n, { made }]) => `${n} ${made}`).join(", ") || "none"})`, objects.every(([, { made, freed }]) => made === freed), JSON.stringify(objects));
    const given = copy();
    const coming = run(given);
    given.X.fill(1);
    given.y?.reverse();
    given.groups?.reverse();
    given.classes?.reverse();
    check("the data changed right after the call do not reach it", text(await coming) === first);
    const left = copy();
    await run(left);
    check("the data are left as they were", text(left) === text(copy()));
    // (A dataset in the result holds the references it was given.)
    const bare = (result) => JSON.stringify(JSON.parse(result), (key, v) => (["y", "responseName", "responseUnit", "Y", "responseNames", "responseUnits"].includes(key) ? undefined : v));
    const two = await Promise.resolve().then(() => run(twoResponses(data))).then(text, (error) => error);
    // (RESPONSE_MISMATCH: it takes one of them, and none has the name of the response that a model in the call predicts.)
    if (several) check("a dataset with several responses gives both", typeof two === "string" && several(JSON.parse(two)), String(two?.message ?? two).slice(0, 200));
    else check(`a dataset with several responses ${two?.code ? "is refused" : "gives the same"}`, ["SEVERAL_RESPONSES", "RESPONSE_MISMATCH"].includes(two?.code) || (typeof two === "string" && bare(two) === bare(first)), String(two?.message ?? two).slice(0, 200));
    return JSON.parse(first);
  }

  return { check, within, refusal, finish, model, step, called };
}

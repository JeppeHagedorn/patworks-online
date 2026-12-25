#!/usr/bin/env node
// The Library (docs/library/*.md) agrees with the engine, and its examples
// run. Needs no browser:
//   - the two built files are what tools/build_library.mjs builds now. The
//     build refuses a method without an entry or with two, an entry of
//     something that is not here, an option the engine does not take or that
//     nobody describes, evidence that leads nowhere, a place the page has not;
//   - an entry without its advice stands in tools/fixtures/
//     library_missing.json, and nothing else does; that list only shrinks;
//   - defaults: what the engine prints, or a person wrote where it prints
//     none, is the value in PATworks' source (tools/fixtures/
//     library_defaults.json); and one that was written is shown by behaviour:
//     leaving the option out gives the same to the last bit, another value
//     changes the result or is refused;
//   - every choice is accepted and "__x" is not; the lowest value is accepted
//     and one below it is not;
//   - every example runs on every study it says it fits, on every design of
//     cross-validation the page writes, with batches kept whole (many and few,
//     equal and not), and with the models it says it takes and no other; it
//     prints what it says, no NaN, and draws no gap. On beer it prints the
//     numbers written below. Three channels and raw counts are among the
//     studies;
//   - what it calls is watched: each cross-validation is given the design on
//     screen, and with batches kept whole each function that can keep them
//     together is told to, or the example says why not. A part of the study
//     splits no batch that is kept whole, and an error is that of the spectra
//     as measured, not of copies made from them;
//   - the advice is short enough for the drawer, and where a run of the
//     engine can show a sentence of it, it does;
//   - the search of the page's drawer finds what a person types: each of the
//     words in tools/fixtures/library_queries.json has one of its methods
//     among the first three;
//   - an example uses the names it is given and no others: not the study
//     itself (`data`), whose test rows hold the test results, no file, no
//     network, no folds of its own.
// Deliberate faults, put into copies, must all be found.
//
//   node tools/check_library.mjs
//   node tools/check_library.mjs SNIPBaseline   the runs of one entry, with what it prints on each study
//   node tools/check_library.mjs --time         how long each example takes on 786 spectra of 2729 points

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { planOf } from "../web/contract.js";
import { searchOf } from "../web/library.js";
import { MIN_GROUPS_EXCHANGED } from "../web/model-checks.js";
import { BUILT, MISSING, build, context, literal, readSources, rowsOf } from "./build_library.mjs";
import { CALLS, about, asker, asNew, namesOf, nothing, optionsIn, run, runSeen, runWith, setting, studies, synthetic, toldBy } from "./library_engine.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, "utf8");

let failures = 0;
/** One line of the report: `faults` is a list of what is wrong. */
function check(what, faults) {
  if (faults.length) failures++;
  console.log(`${faults.length ? "FAIL" : "ok  "} ${what}${faults.map((fault) => `\n       ${fault}`).join("")}`);
}

const ctx = await context();
const { pw } = ctx;
const sources = readSources();
const now = await build(sources, ctx);
const upstream = JSON.parse(read("tools/fixtures/library_defaults.json")).functions;
const listing = JSON.parse(read(MISSING));

/** The entries with an example, each with its options as they were built. */
const withExample = (built) => {
  const { e } = JSON.parse(built.data);
  return built.entries.filter(({ name, code }) => code !== null && name in e).map((entry) => ({ ...entry, options: e[entry.name].o ?? [], models: e[entry.name].m, seconds: e[entry.name].sec }));
};

// ---------------------------------------------------------- the built files

/** What is wrong with the list of entries that are not written: `known` is what library_missing.json holds. */
function missingFaults({ entries }, { first, missing }) {
  const begun = new Set(Object.values(first).flat());
  const listed = Object.entries(missing).flatMap(([file, names]) => names.map((name) => `${file}: ${name}`));
  const open = entries.filter((entry) => !entry.written).map(({ file, name }) => `${file}: ${name}`);
  return [
    ...open.filter((name) => !listed.includes(name)).map((name) => `${name} has no advice ("Use it when", "Not when", its options, an example) and is not in the list of missing entries`),
    ...listed.filter((name) => !open.includes(name)).map((name) => `${name} is written, or gone: take it off the list`),
    ...Object.values(missing).flat().filter((name) => !begun.has(name)).map((name) => `${name} was not in the first list: a method that comes later brings its entry with it`),
  ];
}
const staleFaults = (built, committed) => ["list", "data"].filter((file) => built[file] !== committed[file]).map((file) => `${BUILT[file]} is not what its sources give: run node tools/build_library.mjs`);

// ----------------------------------------------------------------- defaults

/** A default as MATLAB writes it, as a value; undefined for an expression this does not read. */
function fromMatlab(text) {
  if (text === null) return undefined;
  if (/^(?:\[\]|""|''|\{\}|NaN|table\(\)|struct\(\)|strings\([01], ?[01]\)|zeros\([01], ?[0-9]\))$/.test(text)) return null;
  if (text === "Inf") return "Infinity";
  const [, from, to] = /^(\d+):(\d+)$/.exec(text) ?? [];
  if (from) return Array.from({ length: to - from + 1 }, (_, k) => Number(from) + k);
  if (/^\[.*\]$/.test(text)) {
    const list = text.slice(1, -1).split(/[\s,]+/).map(literal);
    return list.includes(undefined) ? undefined : list;
  }
  return literal(text);
}
/** Options with another name in PATworks. */
const RENAMED = { components: "NumComponents", neighbors: "NumNeighbors", constraint: "ConstraintFcn", test: "XTest", xexternal: "XExternal" };
/** Defaults that are not PATworks', each with the reason. */
const DIFFERS = {
  "SPORT.components": "one component per view, as PATworks fills in when none are given",
  "GLSW.numComponents": "none stands for all, as Inf there",
  "CanonicalCorrelationTransfer.numCanonical": "none stands for all, as Inf there",
  "SpectralBandFeatures.bandNames": "the names Band1, Band2, ... are filled in, which PATworks does later",
  "FoldPLSSelector.threshold": "filled in for the method, which PATworks does later",
  "MCUVESelector.threshold": "filled in, which PATworks does later",
  "FoldPLSSelector.supportModel": "the model PATworks makes when none is given",
  "IntervalPLSSelector.modelOptions": "the one option that is taken, at its default",
  "estimateDetectorNoise.saturationLevel": "none stands for no such level, as Inf there",
  "removeCosmicRays.saturationLevel": "none stands for no such level, as Inf there",
  "checkMetadataFunction.metadata": "no values, an empty struct there",
  "imputedCrossValidate.scoring": "left out, there is no score beside the RMSE",
  "imputedCrossValidate.aggregation": "as for scoring",
  "pairedModelComparison.responseNames": "the names Response 1, Response 2, ... are filled in, which PATworks does later",
};
/** Compare every known default with PATworks' source. Returns { same, faults }. */
function sourceFaults(built, only = null) {
  let same = 0;
  const faults = [];
  for (const [name, { o = [] }] of Object.entries(JSON.parse(built.data).e)) {
    if (only && name !== only) continue;
    const theirs = new Map(rowsOf(name, ctx.rows).flatMap((row) => row.names.flatMap((n) => Object.entries(upstream[[row.section, n].filter(Boolean).join(".")] ?? {}))).map(([key, value]) => [key.toLowerCase(), value]));
    for (const { n, d } of o) {
      const text = theirs.get(n.toLowerCase()) ?? theirs.get(RENAMED[n]?.toLowerCase());
      const value = text === undefined ? undefined : fromMatlab(text);
      if (d === undefined || value === undefined) continue;
      const alone = (v) => JSON.stringify(Array.isArray(v) && v.length === 1 ? v[0] : v); // MATLAB knows no difference
      if (alone(value) === alone(d)) same++;
      else if (!(`${name}.${n}` in DIFFERS)) faults.push(`${name}.${n}: ${JSON.stringify(d)} here, ${text} in PATworks`);
    }
  }
  return { same, faults };
}

/** Everything an example gave: what it printed, listed and drew, and what the call it is about gave back. Numbers to the last bit; no addresses in the engine's memory, and no times taken. */
function outcome(done) {
  const seen = new Set();
  // (what a result repeats of its options, as a step or a template does, says nothing of what they do)
  return JSON.stringify([done.text, done.tables, done.plots, done.calls.map(({ result }) => (result?.op ? null : result))], (key, value) => {
    if (/ptr|handle|^_|^(?:options|seconds)$/.test(key) || typeof value === "function") return undefined;
    if (typeof value === "number") return Object.is(value, -0) ? "-0" : Number.isFinite(value) ? value : String(value);
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return "seen";
    seen.add(value);
    return ArrayBuffer.isView(value) ? Array.from(value) : value;
  });
}
/**
 * Whether two runs of an example gave another outcome, `option` being `from`
 * in the first and `to` in the second. What only repeats the option shows
 * nothing: a field of its name, or one that holds `from` in the first and
 * `to` in the second (limitOfDetection gives back alpha whether it used it or
 * not, a plan its numStarts as numTries). Yes and no are too common for that:
 * there the name decides.
 */
function changed(first, second, { option, from, to }) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const differ = (a, b) => {
    if (same(a, b) || (typeof from !== "boolean" && same(a, from) && same(b, to))) return false;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return true;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].some((key) => key.toLowerCase() !== option.toLowerCase() && differ(a[key], b[key]));
  };
  return differ(JSON.parse(outcome(first)), JSON.parse(outcome(second)));
}
/** Values other than the default, of the same kind. */
function otherValues({ d, c, k }) {
  if (c) return c.filter((choice) => choice !== d);
  if (typeof d === "boolean" || k === "flag") return [!d];
  if (typeof d === "string") return [`${d}2`];
  if (typeof d === "number") return Number.isInteger(d) ? [d + 1, 2 * d + 1, Math.max(1, Math.floor(d / 2))] : [d / 2, d < 1 ? (1 + d) / 2 : 2 * d];
  if (Array.isArray(d) && d.every((v) => typeof v === "string")) return [d.map((v) => `${v}2`), d.slice(1)]; // names, or choices
  if (Array.isArray(d) && d.every((v) => typeof v === "number")) return [d.map((v) => v + 1), d.slice(1)];
  if (d && typeof d === "object" && !Array.isArray(d)) return Object.entries(d).filter(([, value]) => typeof value === "number").map(([key, value]) => ({ ...d, [key]: value - 1 }));
  return [];
}
/** Written defaults no call can show, each with the reason. PATworks' source stands for them. */
const NOT_SHOWN = {
  "replayReferenceRun.spectralWindow": "1 is the only value that is taken",
  "design.mixtureDegree": "needs factors that are parts of a mixture",
  "permutationTest.direction": "of an error only a low score is good: minimize is what auto finds, and maximize is refused",
  "correctBias.maxIterations": "the weights settle in fewer than 50 rounds on a small study",
  "BiasCorrectedRegressor.maxIterations": "as for correctBias",
  "design.maxCandidates": "a limit on the size of a list, which no small study reaches",
  "exportModel.filename": "free text, of which this check knows no other value; tools/check_export.mjs tries names",
  "exportModel.language": "it has one choice",
  "exportModel.allowTrainingData": "no model of this port needs it (tools/check_export.mjs)",
  "bootstrapPCA.maxMemoryMB": "a limit on memory, which no small study reaches (tools/check_uncertainty.mjs)",
  "bootstrapPLS.maxMemoryMB": "as for bootstrapPCA",
  "kernelTwoSampleTest.maxKernelBytes": "as for bootstrapPCA (tools/check_adaptation.mjs)",
  "challengeModel.response": "1 is the only value that is taken",
  "challengeModel.minCoverage": "a share, of which this check tries only whole numbers, and 1 is all",
  "pairedClassifierComparison.modelNames": "names, which the result gives back and uses nowhere else",
  "pairedModelComparison.modelNames": "as for pairedClassifierComparison",
  "propagateSpectralUncertainty.maxBatchRows": "how many spectra are predicted at a time, not what comes out",
  "writeValidationReport.includePlots": "no figure is drawn, as the entry says",
  "exportModel.allowNonconvergedEM": "needs a model whose gaps were filled and did not converge (tools/check_missing.mjs)",
};
/** What else an option needs before it can be shown, beside its "only with". */
const SHOWN_WITH = { "design.numStarts": { numRuns: 14 }, "design.avoidDuplicates": { numRuns: 14 } };
/** A script that shows a default where the example cannot: it calls the function twice, and the options of the second call are refused with the default. */
const SHOWN_BY = {
  // Only a refit that comes out mirrored shows it, as with more components than the example has.
  "bootstrapPCA.allowReflection": 'await pw.bootstrapPCA({ components: 6 }, cal, { alignment: "procrustes", numBootstraps: 200 });',
  "estimateDetectorNoise.method": "await pw.estimateDetectorNoise(cal);",
  // The model of the example loses no channel in a shift, and gets no noise.
  "challengeModel.edgePolicy": 'await pw.challengeModel(await template.fit(cal), cal, "shift", [0, 1], { limit: 1 });',
  "challengeModel.repeatQuantile": 'await pw.challengeModel(await template.fit(cal), cal, "noise", [0, 0.01], { limit: 1, numRepeats: 9 });',
  // The cohorts of the example are the two halves, and its bootstrap needs both options.
  "detectionPerformance.cohort": "await pw.detectionPerformance([true, false], [1, 0]);",
  // The distance of the default method needs neither calibration spectra nor this.
  "spectralDistance.regularization": "const rows = [[1, 2], [2, 1], [3, 3], [4, 5], [1, 5]]; await pw.spectralDistance(rows, rows, { calibration: rows });",
  "scoreEllipse.components": "await pw.scoreEllipse([[1, 2, 4], [2, 1, 3], [3, 3, 1], [4, 5, 2], [1, 5, 5]]);",
  "kernelTwoSampleTest.numPermutations": "await pw.kernelTwoSampleTest([[1], [2], [3]], [[4], [5], [7]]);", // the example prints its p-value
  "pairedModelComparison.numBootstraps": "const cv = await pw.crossValidate(template, cal, folds); await pw.pairedModelComparison(cal, cv, cv, {});",
  // Four runs, of which one is measured twice.
  "joinSpectra.replicates": `const plan = await pw.doe.design(pw.doe.factorSchema(["a", "b"]), {});
    const ids = pw.doe.planRunSheet(plan).runs.map(({ RunID }) => RunID);
    print(await pw.doe.joinSpectra(plan, [...ids, ids[0]], [[1], [2], [3], [4], [5]], {}).then(({ X }) => X.join(), (error) => error.message));`,
  // Dates: the unit of the lag is that of plain numbers when the times are numbers.
  "alignMeasurements.timeUnit": `const at = (second) => new Date(1000 * second);
    const run = Array.from({ length: 200 }, (_, k) => ({ runId: "r", scanId: k, scanTime: at(k) }));
    print(JSON.stringify((await pw.alignMeasurements(run, [{ runId: "r", sampleId: 1, sampleTime: at(100) }], 2, {})).matched));`,
  // The example lists moments, which need causal.
  "alignMeasurements.causal": `const run = [1, 2, 3].map((time) => ({ runId: "r", scanId: time, scanTime: time }));
    print(JSON.stringify((await pw.alignMeasurements(run, [{ runId: "r", sampleId: 1, sampleTime: 2, availableTime: 3 }], 1, {})).matched));`,
  "kalmanFilter.tolerance": "print(await pw.kalmanFilter([[1, 2]], { F: [[1, 0], [0, 1]], H: [[1, 0], [0, 1]], R: [[1, 0.5], [0.4, 1]], x0: [0, 0], P0: [[1, 0], [0, 1]], Q: [[1, 0], [0, 1]] }).then(({ state }) => state.join(), (error) => error.message));",
  "correctBias.minSamples": "print((await pw.correctBias(await pw.pipeline(pw.pls({ components: 2 })).fit(cal), cal.take([0, 1, 2]))).model.warnings.length);",
  // Two bands of 100 points on an axis in mm, each with a small neighbour, and a window around each.
  ...Object.fromEntries(
    ["maxShift", "polarity", "minProminence"].map((option) => [
      `PiecewiseSpectralRegistration.${option}`,
      `const axis = Float64Array.from({ length: 100 }, (_, j) => j / 4);
      const shape = (x) => Math.exp(-((x - 6) ** 2)) + Math.exp(-((x - 18) ** 2)) + 0.4 * Math.exp(-(((x - 8) / 0.3) ** 2));
      const rows = (moves) => new pw.Dataset({ name: "bands", axis, axisUnit: "mm", X: Float64Array.from(moves.flatMap((move) => Array.from(axis, (x) => shape(x + move)))), y: new Float64Array(moves.length).fill(NaN), ids: moves.map(String), roles: moves.map(() => "calibration"), sourceRows: moves.map((_, i) => i) });
      const registration = await pw.piecewiseSpectralRegistration({ anchorWindows: [[4, 9], [15, 21]], reference: Array.from(axis, (x) => shape(x) - 0.4 * Math.exp(-(((x - 8) / 0.3) ** 2))) }).fit(rows([0]));
      print(JSON.stringify((await registration.register(rows([0, 0.4, 1.4]))).anchorStatus));`,
    ]),
  ),
};
/** The defaults a person wrote, by behaviour, and each "only with". Returns { shown, faults }. */
async function behaviourFaults(entry, given) {
  const faults = [];
  let shown = 0;
  const written = new Set((entry.table ?? []).filter((row) => row.written).map((row) => row.name));
  for (const option of entry.options) {
    const name = `${entry.name}.${option.n}`;
    if (!(written.has(option.n) || option.only) || nothing(option.d) || name in NOT_SHOWN) continue;
    const partner = { ...(option.only && { [option.only[0]]: option.only[1] }), ...(option.only && SHOWN_WITH[name]) };
    const result = async (options) => runWith(pw, SHOWN_BY[name] ?? entry.code, given, entry.js, { ...partner, ...options });
    // (the example itself may give the option: left out means given as undefined, which every function reads so)
    const without = await result({ [option.n]: undefined });
    if (without.error) {
      faults.push(`${name}: the example does not run without it: ${without.error.message}`);
      continue;
    }
    const same = await result({ [option.n]: option.d });
    if (same.error || outcome(same) !== outcome(without)) faults.push(`${name}: ${JSON.stringify(option.d)} is not its default: ${same.error?.message ?? "the result is another than without it"}`);
    let [changes, refused, taken] = [false, 0, 0];
    for (const value of otherValues(option)) {
      const other = await result({ [option.n]: value });
      if (other.error) refused++;
      else taken++;
      changes ||= !other.error && changed(without, other, { option: option.n, from: option.d, to: value });
      if (changes) break;
    }
    if (!changes && (taken || !refused)) faults.push(`${name}: another value has no effect; write what it needs: "${option.n} (only with otherOption: value)"`);
    else shown++;
  }
  return { shown, faults };
}

// ------------------------------------------------------- choices and limits

/** Every choice is taken and "__x" is not; the lowest value is taken and one below is not. Returns { choices, limits, faults }. */
async function valueFaults(name, js, code, options, given) {
  const faults = [];
  const count = { choices: 0, limits: 0 };
  if (!options.some(({ c, low }) => c || low)) return { ...count, faults };
  const ask = asker(pw, js, code, given);
  for (const { n, c, low } of options) {
    // What the engine says of a value, alone or as a list of one ("one per view", "one or two").
    const wrong = async (value) => {
      const told = await ask({ [n]: value });
      if (told === null || !about(told, n)) return {};
      const listed = await ask({ [n]: [value] });
      return listed === null || !about(listed, n) ? {} : toldBy([told]);
    };
    if (c) {
      count.choices++;
      if (!(await wrong("__x")).choices) faults.push(`${name}.${n}: "__x" is taken`);
      for (const choice of c) if ((await wrong(choice)).choices) faults.push(`${name}.${n}: ${JSON.stringify(choice)} is refused`);
    }
    if (low) {
      count.limits++;
      const [value, open] = low;
      if (Boolean((await wrong(value)).low) !== open) faults.push(`${name}.${n}: ${value} is ${open ? "taken" : "refused"}`);
      if (!(await wrong(value - 1)).low) faults.push(`${name}.${n}: ${value - 1} is taken`);
    }
  }
  return { ...count, faults };
}

// --------------------------------------------------------------- the example

/** The code without its comments and texts; the code inside a template's ${...} stays. */
export function bare(code) {
  let out = "";
  const inside = []; // open braces of each ${ we are in
  for (let k = 0; k < code.length; k++) {
    const two = code.slice(k, k + 2);
    const text = (quote) => {
      for (k++; k < code.length && code[k] !== quote; k++) {
        if (code[k] === "\\") k++;
        else if (quote === "`" && code.startsWith("${", k)) {
          inside.push(0);
          k++;
          return;
        }
      }
      out += '""';
    };
    if (two === "//") {
      while (k + 1 < code.length && code[k + 1] !== "\n") k++;
    } else if (two === "/*") k = code.indexOf("*/", k + 2) + 1 || code.length;
    else if (`"'\``.includes(code[k])) text(code[k]);
    else if (code[k] === "}" && inside.at(-1) === 0) {
      inside.pop();
      out += " ";
      text("`");
    } else {
      if (inside.length && code[k] === "{") inside[inside.length - 1]++;
      if (inside.length && code[k] === "}") inside[inside.length - 1]--;
      out += code[k];
    }
  }
  return out;
}

const FOLDED = "crossValidate|imputedCrossValidate|permutationTest|gridSearch|randomSearch|nestedValidate|plsPathSearch|plsdaPathSearch|screenPLS|screenPLSDA|intervalPLSSearch|multiIntervalPLSSearch";
/** What an example may not say. */
function wordFaults({ code, fields }) {
  const text = bare(code);
  const faults = [];
  // (`data:` in an object and `.data` are a field of a matrix, not the study)
  if (/(?<![.\w$])data(?![\w$])(?!\s*:)|\?\s*data\b/.test(text)) faults.push("it uses `data`, the study with its test rows; use cal, or fresh for the test spectra");
  if (/\brole\s*\(/.test(text)) faults.push("it asks for the rows of a role; use cal, or fresh for the test spectra");
  for (const word of ["files", "import", "fetch"]) if (new RegExp(`(?<![.\\w$])${word}\\b`).test(text)) faults.push(`it uses \`${word}\`: an example needs no file and no network`);
  // Whole batches left out are always fair; any other design must be the one on screen.
  const whole = /method: "groups"/.test(code) && !/method: "(?!groups")/.test(code);
  if (new RegExp(`\\bpw\\.(?:${FOLDED})\\(`).test(text) && !/(?<![.\w$])folds(?![\w$:])/.test(text) && !whole && fields.Stage !== "splits") faults.push("it cross-validates with folds of its own, which can split a batch; use `folds`, the design on screen");
  // A window of a fixed number of points is a good one for one study only, and the errors would tell of the window.
  if (new RegExp(`\\bpw\\.(?:${FOLDED})\\(`).test(text) && /\bwindow: \d+\s*[,}]/.test(text)) faults.push("it judges a window of a fixed number of points; take the window from cal.cols");
  const unused = [...code.matchAll(/for \(const \[([\w, ]+)\] of (\[\[.*\]\])\) \{/g)].filter(([, , rows]) => rows.split(/\], \[(?=")/).every((row) => /, \[\]\]*$/.test(row)));
  if (unused.length) faults.push(`its loop carries an empty list in every row: ${unused[0][1].split(", ").at(-1)}`);
  for (const line of code.split("\n")) if (line.length > LONGEST_LINE) faults.push(`a line of ${line.length} characters, more than ${LONGEST_LINE}: ${line.slice(0, 60)}...`);
  return faults;
}
/** What the drawer (440 px) holds without a long scroll: words of "Use it when" or "Not when", characters of a line of code. */
const MOST_WORDS = 90;
const LONGEST_LINE = 280;
/** The search words of a written entry stand apart: "drift shift new spectra" is no phrase anybody looks for. */
const commaFaults = ({ name, written, fields }) => (written && /\s/.test(fields["Also called"] ?? "") && !fields["Also called"].includes(",") ? [`${name}: "Also called" has no commas between its words`] : []);
const lengthFaults = ({ name, fields }) =>
  ["Use it when", "Not when"].map((field) => [field, (fields[field] ?? "").split(/\s+/).length]).filter(([, words]) => words > MOST_WORDS).map(([field, words]) => `${name}: "${field}" has ${words} words, more than ${MOST_WORDS}`);

/** What an example calls of an engine whose options are asked for once. */
const known = new Map();
/** The names of the options of the function `name`, which the example calls. */
async function optionsOf(entry, given, name) {
  if (!known.has(name)) known.set(name, await namesOf(pw, entry.code, given, name));
  return known.get(name);
}
const SPLIT = ["method", "folds", "blockSize", "foldIds", "splits"];
const folded = new RegExp(`^(?:${FOLDED})$`);
/** Whether the spread of a sample in an outlier map is only rounding. */
const onlyRounding = (row) => row.errorSD < 1e-9 * row.meanAbsError;

/**
 * What is wrong with the calls of an example (`done`, a run of runSeen()),
 * which no word in it can tell:
 *   - a cross-validation of the rows on screen is given the design on screen,
 *     or leaves whole batches out; one of other rows (inside another, as
 *     nestedValidate asks for) must not split batches that are kept whole;
 *   - with batches kept whole, a function that has a `groups` or `groupField`
 *     of its own, because it draws or shuffles samples, is given the batches.
 *     Without them only where the engine refuses them for this study, or
 *     where so few batches are shuffled that no low p can come out; then the
 *     example must print that it took samples "one by one". A permutation
 *     test does so whatever the folds are, as the page's does;
 *   - an outlier map leaves at least two samples or batches out: with one,
 *     each sample always meets the same model, and rounding is its spread.
 * An entry about a way of splitting is about splits of its own.
 */
async function callFaults(entry, given, done) {
  if (entry.fields.Stage === "splits") return [];
  const faults = new Set();
  const { cal, folds, whole } = given;
  const same = (a, b) => a === b || (a?.length > 0 && a.length === b?.length && typeof a !== "string" && Array.from(a).every((v, i) => v === b[i]));
  const alone = [];
  // Copies made from the spectra may train a model. What it is judged by are the spectra as measured.
  for (const { name, args, result } of done.seen) {
    const rows = args.find((arg) => arg instanceof pw.Dataset);
    if (name !== "crossValidate" || !rows || rows.rows <= cal.rows || !cal.ids.every((id, i) => rows.ids[i] === id)) continue;
    const errors = result.outOfFold.map((column) => Math.sqrt(cal.y.reduce((sum, y, i) => sum + (column[i] - y) ** 2, 0) / cal.rows));
    if (!done.text.includes(Math.min(...errors).toFixed(4))) faults.add(`pw.crossValidate() on ${rows.rows} rows: the example does not print the error of the ${cal.rows} spectra as measured (${Math.min(...errors).toFixed(4)})`);
  }
  // (an example may try whole batches first; what it shows is its last outlier map)
  const map = done.seen.filter(({ name }) => name === "mccvOutlierMap").at(-1);
  const still = map ? map.result.rows.filter(onlyRounding).length : 0;
  if (still) faults.add(`pw.mccvOutlierMap() gives ${still} samples a spread that is only rounding: each always meets the same model; leave at least 2 out`);
  const inBatches = cal.groups ? cal.groupNames().length > 1 : false;
  for (const { name, args } of done.seen) {
    const options = optionsIn(args);
    const rows = args.find((arg) => arg instanceof pw.Dataset);
    if (folded.test(name) && !(name === "permutationTest" && typeof args[0] === "function")) {
      const design = (name === "permutationTest" ? options.cv : options) ?? {};
      if (rows && rows.rows !== cal.rows) {
        if (whole && !design.foldIds && !design.splits && design.method !== "groups") faults.add(`pw.${name}() inside another cross-validation is given folds that can split a batch`);
        if (whole && design.foldIds && rows.rows < cal.rows && !/one by one/.test(done.text) && new Set(rows.groups.map((group, i) => `${group}|${design.foldIds[i]}`)).size > new Set(rows.groups).size) faults.add(`pw.${name}() on a part of the study is given folds that split a batch`);
      } else if (design.method !== "groups") {
        const other = SPLIT.some((key) => (design[key] !== undefined || folds[key] !== undefined) && !same(design[key], folds[key])) || (folds.seed !== undefined && (design.splitSeed ?? design.seed) !== folds.seed);
        if (other) faults.add(`pw.${name}() is given folds of its own, which can split a batch; give it \`folds\`, the design on screen`);
      }
      if (name !== "permutationTest") continue;
    }
    if (!(name === "permutationTest" ? inBatches : whole) || name.startsWith("datasets.")) continue;
    const key = (await optionsOf(entry, given, name)).find((option) => option === "groups" || option === "groupField");
    if (!key) continue;
    const value = options[key];
    const right = key === "groupField" ? value === cal.groupName : value === true || same(value, (rows ?? cal).groups);
    if (!value) alone.push([name, key]);
    else if (!right) faults.add(`pw.${name}() is given other batches in "${key}" than those on screen`);
    else if (name === "permutationTest" && cal.groupNames().length < MIN_GROUPS_EXCHANGED) faults.add(`pw.permutationTest() shuffles ${cal.groupNames().length} whole batches: they have too few orders for the p it prints (the page asks for ${MIN_GROUPS_EXCHANGED})`);
  }
  if (alone.length) {
    const extra = Object.fromEntries(alone.map(([name, key]) => [name, { [key]: key === "groups" ? true : cal.groupName }]));
    const few = cal.groupNames().length < MIN_GROUPS_EXCHANGED;
    const rest = alone.filter(([name]) => !(name === "permutationTest" && few));
    // (an outlier map skips a split that is too small for the model; then some samples are never judged, or always
    // by the same model. That is no reason where only one batch was left out)
    const batches = cal.groupNames().length;
    const twoOut = (args) => batches - Math.round(batches * (optionsIn(args).sampleFraction ?? 0.8)) >= 2;
    const cannot = ({ error, seen }) => error !== null || seen.some(({ name, args, result }) => name === "mccvOutlierMap" && result.rows.some((row) => row.testCount < 2 || (twoOut(args) && onlyRounding(row))));
    const refused = rest.length > 0 && cannot(await runSeen(pw, entry.code, given, (name) => extra[name]));
    const names = [...new Set((refused ? [] : rest).map(([name, key]) => `pw.${name}() is not told in "${key}" that batches are kept whole`))];
    for (const fault of names) faults.add(fault);
    if (!names.length && !/one by one/.test(done.text)) faults.add(`it takes single samples of batches that are kept whole and does not print so ("one by one")`);
  }
  return [...faults];
}

/** Examples whose parts of the study may share a batch, each with the reason. */
const SHARED = {
  MinMaxScaler: "it asks how far later readings leave the range of the first ones, in the order of the file, and judges no error",
  GLSW: "the filter learns the difference between two instruments, not the samples; the example says that the standards had better be others",
  PiecewiseDirectStandardization: "the same: it learns the way from one instrument to the other",
  stack: "the halves stand for two days with batches of their own; it joins them again and fits nothing",
};
/**
 * Run an example as runSeen() does, and note in `split` the batches of which
 * two parts of `cal`'s rows without a row in common, as one to fit and one to
 * judge, both hold scans. A single row, as for a plot, is no part.
 */
async function runParted(entry, given) {
  const { prototype } = pw.Dataset;
  const { take } = prototype;
  const { cal } = given;
  const parts = [];
  prototype.take = function (indices, ...more) {
    const list = Array.from(indices);
    if (cal.groups && this.rows === cal.rows && list.length > 1) parts.push(list);
    return take.call(this, indices, ...more);
  };
  try {
    const done = await runSeen(pw, entry.code, given);
    const split = new Set();
    for (const [k, one] of parts.entries()) {
      const batches = new Set(one.map((i) => cal.groups[i]));
      for (const other of parts.slice(k + 1)) if (!other.some((i) => one.includes(i))) for (const i of other) if (batches.has(cal.groups[i])) split.add(cal.groups[i]);
    }
    return { ...done, split: [...split] };
  } finally {
    prototype.take = take;
  }
}

/** Whether a study has what an entry needs. */
function fits({ fields }, given) {
  const { cal, fresh } = given;
  const needs = fields.Needs.split(", ");
  const has = {
    response: () => cal.y?.every(Number.isFinite),
    classes: () => Boolean(cal.classes),
    batches: () => Boolean(cal.groups),
    "new spectra": () => Boolean(fresh?.rows),
    "no negative values": () => cal.X.every((v) => v >= 0),
  };
  return needs.every((need) => has[need]?.() ?? true);
}

const NOT_A_VALUE = /\b(?:NaN|undefined|Infinity)\b/;
/** What is wrong with a run of an example. */
function runFaults({ expect }, done) {
  if (done.error) return [`${done.error.code ?? done.error.name}: ${done.error.message}`];
  const faults = expect.filter((pattern) => !pattern.test(done.text)).map((pattern) => `it does not print ${pattern}, but: ${done.text}`);
  if (NOT_A_VALUE.test(done.text)) faults.push(`it prints ${NOT_A_VALUE.exec(done.text)[0]}: ${done.text}`);
  for (const rows of done.tables) if (!rows?.length || rows.some((row) => Object.values(row).some((v) => v === undefined || Number.isNaN(v)))) faults.push("a table is empty or has an empty cell");
  for (const { x, y, ys = [y] } of done.plots) if (!x?.length || !ys.every((line) => line?.length === x.length && Array.from(line).every(Number.isFinite))) faults.push("a plot has a gap");
  const texts = done.saved.map(([, content]) => content);
  if (new Set(texts).size < texts.length) faults.push(`it saves one text under two names: ${done.saved.map(([name]) => name).join(", ")}`);
  return faults;
}

/** What the design measured on beer, SNV and 4 components: the numbers an example must print there, at the printed digits. */
const ON_BEER = {
  CLS: ["path 10 % longer: fractions off by up to 0.108, Q x 4270; with estimateScale 0.001, Q x 1", "5 % of something else: fractions off by up to 0.067, Q x 833; with estimateScale 0.015, Q x 122"],
  PACLS: ["0 shapes: RMSECV 2.5115", "1 shape: RMSECV 10.4799", "4 shapes: RMSECV 1.0774", "with a band of something new 15.8783; with its shape in augmentation 0.8845"],
  SBC: ["regularization 0: error 0.638", "regularization 0.0001: error 0.048, stated 0.0000", "analyte varies in the noise spectra: error 3.925"],
  asca: ["Temperature: 23.0 % of the variation", "Supplier: 0.7 % of the variation"],
  designSpaceMC: ["at 53 % of the settings; a future run does with 90 % probability at 39 %", "with only 43 %", '"mean" instead of "predictive": 46 %'],
  desirability: ["equal importance: Temperature 42, pH 6.6: yield 90.1, impurity 1.01, score 0.64", "impurity counts three times: Temperature 34, pH 6.8"],
  fitResponseSurface: ["Temperature 55, pH 6.4: 91.8; the mean lies between 91.2 and 92.4, one new run between 90.3 and 93.3"],
  joinSpectra: ["joined by RunID: 0.302 per half range of Temperature, 0.003 of pH; as measured: -0.150 and -0.001"],
  MultiwayPCA: ["half as fast: T² x 20.0, Q x 7.7", "a pause of 4 steps: T² x 0.3, Q x 3.6", "a new band at the end: T² x 0.0, Q x 2.7"],
  alignMeasurements: ["lag 0, window 5: 7 of 10 samples adequate; scans and laboratory differ by 0.67", "lag 10, window 5: 7 of 10 samples adequate; scans and laboratory differ by 0.06", "lag 10, window 40: 8 of 10 samples adequate; scans and laboratory differ by 0.36"],
  kalmanFilter: ["Q 0.0001: error 0.08 while nothing changes, stated 0.06; 77 values", "Q 0.01: error 0.15 while nothing changes, stated 0.16; 7 values to follow the step; innovations² x 1.31", "0.16 before the gap, 0.35 at its end", "every value 0.5 too high: error 0.43, stated 0.16"],
  kalmanModel: ["randomWalk: at hour 12 17.1 (true 17); forecast for hour 21 17.1 +- 6.0", "constantVelocity: at hour 12 17.0 (true 17); forecast for hour 21 26.7 +- 4.0"],
  replayReferenceRun: ["your line only: error of the 6 judging samples 2.51", "results after 6 hours: error of the 6 judging samples 1.34; slope 1.00 from hour 0, 0.85 from hour 27.5", "as if known at once: error of the 6 judging samples 0.70"],
  variogram: ["values vary by 3.9 % of the mean", "the nugget says 1.2 %, with 2 distances 1.7 %", "every 12 minutes: error 2.3 %", "every 24 minutes: error 3.9 %", "neighbours differ by 23 %"],
  CanonicalCorrelationTransfer: ["0.0569 before", "3 components: error 0.0168, of which 0.0168 is lost"],
  TransferOrthogonalProjection: ['"means": the second instrument moves a prediction by 0.0115; RMSECV 1.1376', "by 0.0082; RMSECV 0.8406"],
  DynamicOrthogonalProjection: ["without DOP: error 5.3182", "2 directions: error 0.7152"],
  correctBias: ["their bias -5.4621; what chance alone explains: up to 1.03", "their slope 0.68; on the first instrument 0.68", "bias corrected 0.6958; slope and bias corrected 1.0358"],
  BiasCorrectedRegressor: ["bias only, robust: error of the others 0.6552; weight of the wrong one 0.00", "slope and bias, robust: error of the others 15.6137; weight of the wrong one 1.00"],
  DomainInvariantPLS: ["PLS as it is: error 3.8519", "regularization 0: error 0.7071", "regularization 1000: error 0.6573"],
  SpectralRegistration: ["where there are none: typically 0.551 points, 3 of 40 at the limit"],
  PiecewiseSpectralRegistration: ["peaks at 976 and 1194", "by the stretch: 0.00733; once aligned 0.00562"],
  LoadingSpaceStandardization: ["by 0.0528 against 30 degrees", "3 components: 0.0172; if the thermometer reads 5 degrees too low, 0.0255"],
  CARSSelector: ["kept 6 of 926", "RMSECV 0.4789 with 2 components; full spectrum 1.3014 with 3, at best 1.0892 with 7"],
  SplitConformalRegressor: ["+- 2.542 at 90 % coverage"],
  SIMCA: ["8 of 40 in the right class only"],
  permutationTest: ["observed RMSECV 1.1864, p = 0.010", "choosing it again in every shuffle is the honest test"],
  limitOfDetection: ["detection limit 3.076 to 4.321"],
  mccvOutlierMap: ["9 of 40 samples stand out"],
  design: ["18 runs, 10 effects"],
  // The filter takes away nearly all of a difference between two instruments; with the mean difference left in, 0.8046 stays.
  GLSW: ["without GLSW: the second instrument moves a prediction by 1.3922", "alpha 0.005: the second instrument moves a prediction by 0.0118"],
  // A window that suits 926 points: with 3 points the branches gave 1.9509, and the derivative alone with 5 gave 1.9970.
  ColumnTransformer: ["SNV alone: RMSECV 1.4463", "in the second half: RMSECV 0.8061"],
  FeatureUnion: ["derivative alone: RMSECV 0.5163"],
  Augmenter: ["copies kept with their original: RMSECV 1.1415"],
  bootstrapPCA: ["agrees with it by 0.99", "agrees with it by 0.51"],
  bootstrapPLS: ["as measured: 513 of 926 coefficients clear of zero one by one, 228 all together", "values of other samples: 426 of 926 coefficients clear of zero one by one, 8 all together", "all together 8 still are: so few prove nothing"],
  nestedValidate: ["best of 32 settings: RMSECV 0.7078 with derivative, components 6", "on samples it did not use: RMSECV 0.7540"],
  imputedCrossValidate: ["nothing missing: RMSECV 1.1864; the samples without a gap 1.3273", "filled with interpolate: RMSECV 1.6670; the samples without a gap 1.6758", "without that stretch in any sample: RMSECV 2.3648"],
  challengeModel: ["shift: downwards passes to -0.2, fails at -0.4; upwards passes to 0.2, fails at 0.4; at 0.80: 20 of 20 predictions too far off, 18 of them without an alarm; undisturbed, 4 of 20 raise one"],
  compareChallenges: ["RMSEP as measured: without preprocessing 0.8114, as on screen 0.9272", "without preprocessing is disqualified"],
  propagateSpectralUncertainty: ["predictions scatter by 0.3634: noise 0.0126, shift 0.3276, baseline 0.1609, gain 0.0000; RMSECV 1.1864"],
  pairedModelComparison: ["with a derivative: RMSECV 0.9310 instead of 1.1864; difference -0.2554, between -0.4344 and -0.1461"],
  pairedClassifierComparison: ["only PLS-DA right: 5; only k-NN right: 6; both 14, none 15 of 40 samples"],
  detectionPerformance: ["Youden's J, threshold 0.483: 5 of 7 found, 1 false alarm in 14", "the others: 5 of 6 found, 0 false alarms in 13", "at most 5 % false alarms, here 0 of 14, threshold 0.525: 3 of 7 found"],
  summarizeWorkflow: ["RMSEC 0.1379, RMSECV 1.1864; warnings: InfluentialAssaySuspects, GoodLeverageAnchorsPresent"],
  assessSpectralPrecision: ["Scan: SD 0.11, between 0.08 and 0.13", "Preparation: SD 0.49, between 0.27 and 0.69", "4 preparation(s) x 1 scan(s)"],
  fitNetAnalyteSignal: ["5 % of it: signal 0.052, 71.2 x the noise", "nothing in it, but something new: signal 0.052, 71.6 x the noise"],
  spectralDistance: ["as measured, euclidean: 7 of 40 find their own sample; 40 of 40 others are inside the limit", "as measured, spectral-angle: 16 of 40 find their own sample", "as measured, correlation: 40 of 40 find their own sample; 0 of 40 others are inside the limit"],
  scoreEllipse: ["components 1 and 2: 2 of 40 outside: C7, C32", "components 3 and 4: 4 of 40 outside: C1, C7, C29, C40", "not in the PCA: 2 of 40 outside the ellipse of components 1 and 2; 5 % would be 2.0"],
  latentDiagnostics: ["4 components: Q above the limit for 6 % of the samples in the fit and 15 of 40 left out, T² for 2; RMSECV 1.1864; a limit from the samples left out is 4.9 x as high", "10 components: Q above the limit for 6 % of the samples in the fit and 31 of 40 left out"],
  SpectralData: ["119 scans of 40 samples, averaged to 40 spectra; noise 0.58 % of the range of the data before, 0.34 % after"],
  subtractReference: ["dark forgotten, a white for each sample: absorbance off by up to 0.307, after SNV 0.113", "dark subtracted, only the first white: absorbance off by up to 0.097, after SNV 0.000"],
  FeatureSchema: ["tolerance 0.05 step refused; tolerance 0.45 step passes, spectra off by 1.8 %"],
  kernelTwoSampleTest: ["two halves of the calibration: p = 0.635", "moved by one point: p = 0.075 (20 against 20 samples", "the new spectra: p = 0.950 (40 against 20 samples"],
};
/** What an example must print on a study that leaves it little to show, so that it says so. */
const ON_LITTLE = {
  "24x3 filter instrument": { ColumnTransformer: ["whose derivative is 0"] },
  "24x4 filter instrument": { ColumnTransformer: ["whose derivative is 0"] },
  "24x5 filter instrument": { ColumnTransformer: ["a derivative in the second half"] },
  "24x40 a single batch": { GroupCenter: ["all samples are of one batch, batch 1"] },
  "6x40, 3 test": { correctBias: ["what chance alone explains: unknown, fewer than 3"], BiasCorrectedRegressor: ["of 2 new values nobody can tell which one is wrong"] },
  "24x6 filter instrument": { SpectralRegistration: ["shifts found where there are none"] },
  "24x5 uneven axis": { SpectralRegistration: ["5 channels are too few"] },
  "whole: 4 samples scanned 6 times": { OSC: ["is unknown in the samples of the fit and unknown in the others"], correctBias: ["with reference values: 1; others that judge: 1", "explains: unknown, fewer than 3"] },
  "whole: 7 samples scanned 4 times": { correctBias: ["with reference values: 2; others that judge: 2", "explains: unknown, fewer than 3"], DynamicOrthogonalProjection: ["batches: 3 for the calibration, 2 new with reference values, 2 that judge"] },
  "whole: 6 equal batches": { kernelTwoSampleTest: ["(3 against 3 batches, the largest difference there can be gives about 0.100)"] },
  "beer 1100-1328 nm": { challengeModel: ["the smallest shift fails already"] },
  "30x60 two classes in turn": { detectionPerformance: ["8 of 8 found, 0 false alarms in 8 among the samples that chose it", "the others: 7 of 7 found"] },
  "one sample of the first class": { detectionPerformance: ["too few: 1 of the first class and 29 of the others"] },
  "one sample of the others": { detectionPerformance: ["too few: 29 of the first class and 1 of the others"] },
  "two samples of the others": { detectionPerformance: ["0 false alarms in 1 among the samples that chose it"] },
  "two samples of the first class": { detectionPerformance: ["no threshold does that and finds one: 0 of 1 found"] },
  "whole: 3 batches": { correctBias: ["samples of the second instrument with reference values: 7 from 3 batches; others that judge: 7 from 3 batches"], DynamicOrthogonalProjection: ["samples: 16 from 3 batches for the calibration, 7 from 3 batches new with reference values, 7 from 3 batches that judge"] },
  "whole: 2 batches": { PACLS: ["divided one by one to choose the number of shapes"] },
  "whole: 2 samples scanned 6 and 2 times": { correctBias: ["; slope and bias corrected unknown"], BiasCorrectedRegressor: ["only its bias can be corrected"] },
  "whole: a single scan first": { CanonicalCorrelationTransfer: ["one by one"], TransferOrthogonalProjection: ["one by one"], LoadingSpaceStandardization: ["one by one"] },
};

const all = studies(pw);
/** Beer without its references: for what says it needs none. */
all["beer without references"] = asNew(pw, all.beer);
/** Instruments with a few filters, and a study in raw counts. */
for (const cols of [3, 4, 5, 6, 7]) all[`24x${cols} filter instrument`] = synthetic(pw, { cols, test: 4 });
all["24x40 counts"] = ((study) => new pw.Dataset({ ...study, X: study.X.map((v) => Math.max(1, Math.round(1e4 * v + 500))) }))(synthetic(pw, { test: 4 }));
/** Five filters at uneven distances. */
all["24x5 uneven axis"] = new pw.Dataset({ ...synthetic(pw, { cols: 5, test: 4, falling: false }), axis: Float64Array.of(1445, 1680, 1722, 1759, 1818) });
/** The fewest calibration samples the page takes. */
all["6x40, 3 test"] = synthetic(pw, { rows: 6, test: 3 });
/** A batch column in which every sample has the same batch. */
all["24x40 a single batch"] = synthetic(pw, { batches: 1, test: 4 });
/** Two classes that follow each other in turn, as good and bad samples in a file: no division by odd and even rows holds both. */
all["30x60 two classes in turn"] = synthetic(pw, { rows: 30, cols: 60, classes: 2, test: 4 });
/** Studies for one entry only, which others refuse for good reason: classes of one or two samples. */
const rare = (hit) => new pw.Dataset({ ...synthetic(pw, { rows: 30, cols: 60, classes: 2 }), classes: Array.from({ length: 30 }, (_, i) => (hit(i) ? "good" : "bad")) });
const ODD = {
  detectionPerformance: {
    "one sample of the first class": rare((i) => i === 0),
    "one sample of the others": rare((i) => i !== 7),
    "two samples of the first class": rare((i) => i === 0 || i === 5),
    "two samples of the others": rare((i) => i !== 1 && i !== 6),
  },
};
/** The model on screen with that many components, or as many as the channels allow. */
const upTo = (study, components) => ({ model: pw.pls({ components: Math.min(components, study.cols - 1) }) });
/** Every study an entry fits, as [name, study]: one for an entry that uses none of the study. */
const studiesFor = (entry, given = (study) => setting(pw, study, upTo(study, 4))) => {
  const fitting = Object.entries({ ...all, ...ODD[entry.name] }).filter(([, study]) => fits(entry, given(study)));
  return /\b(?:cal|fresh|template)\b/.test(bare(entry.code)) ? fitting : fitting.slice(0, 1);
};

/** Run an entry's example on every study it fits. Returns { runs, faults }. */
async function studyFaults(entry, told = null) {
  const faults = [];
  const fitting = studiesFor(entry);
  if (!fitting.length) faults.push(`${entry.name}: it fits none of the studies`);
  for (const [name, study] of fitting) {
    const done = await run(pw, entry.code, setting(pw, study, upTo(study, 4)));
    const wrong = runFaults(entry, done);
    if (study === (/\bclasses\b/.test(entry.fields.Needs) ? all["beer classes"] : all.beer)) for (const text of ON_BEER[entry.name] ?? []) if (!done.text.includes(text)) wrong.push(`on beer it prints not "${text}", but: ${done.text}`);
    for (const text of ON_LITTLE[name]?.[entry.name] ?? []) if (!done.text.includes(text)) wrong.push(`it prints not "${text}", but: ${done.text}`);
    faults.push(...wrong.map((what) => `${entry.name} on ${name}: ${what}`));
    told?.(`${wrong.length ? "FAIL" : "ok  "} ${name}, ${done.ms.toFixed(0)} ms\n       ${wrong.concat(done.text).join("\n").replace(/\n/g, "\n       ")}`);
  }
  return { runs: fitting.length, faults };
}

/** The designs of cross-validation the page writes. */
async function pageDesigns(cal) {
  const { foldIds } = await pw.makeSplits(cal, { method: "group", groups: true, numFolds: 4, seed: 7201 });
  return {
    "whole batches": [{ foldIds }, true],
    "one batch at a time": [{ method: "groups" }, true],
    venetian: [{ method: "venetian", folds: 5, blockSize: 1 }, false],
    "venetian with 2 folds": [{ method: "venetian", folds: 2, blockSize: 1 }, false], // every second sample is one fold
    "at random": [{ method: "kfold", folds: 5, seed: 7201 }, false],
    "one at a time": [{ method: "loo" }, false],
  };
}

/**
 * Examples on each of those designs, and on studies with few batches, or of
 * unequal size, that are kept whole; with what they call. One that uses
 * neither the design nor `whole` nor the batches, nor takes a part of the
 * rows, runs once, with batches kept whole.
 * Returns { runs, faults }.
 */
async function designFaults(entry, inBatches) {
  const faults = [];
  let runs = 0;
  if (!/\b(?:cal|fresh|template)\b/.test(bare(entry.code))) return { runs, faults };
  const uses = /(?<![.\w$])(?:folds|whole|cal\.groups)(?![\w$:])|\.(?:take|select)\(cal\./.test(bare(entry.code));
  const kind = /\bclasses\b/.test(entry.fields.Needs) ? "classes" : "response";
  const cases = Object.entries(await pageDesigns(inBatches[kind].role("calibration"))).map(([name, design]) => [name, inBatches[kind], ...design]);
  for (const [name, sizes] of Object.entries(kind === "classes" ? FEW : { ...FEW, ...REPEATS })) {
    const study = few[kind][name];
    const { foldIds } = await pw.makeSplits(study.role("calibration"), { method: "group", groups: true, numFolds: 2, seed: 7201 });
    // (SIMCA wants three rows of each class in every training set: with these batches no design that keeps them whole gives it that)
    if (kind === "classes" && SMALL.includes(name)) continue;
    // (without one of two samples a single content is left, which CARS and others refuse; only what divides the batches itself has another way)
    if (name === TWO && !ALONE.includes(entry.name)) continue;
    cases.push([`one batch at a time, ${name} (${sizes})`, study, { method: "groups" }, true], [`2 folds of whole batches, ${name} (${sizes})`, study, { foldIds }, true], [`venetian, ${name} (${sizes})`, study, { method: "venetian", folds: 5, blockSize: 1 }, false]);
  }
  for (const [name, study, folds, whole] of uses ? cases : cases.slice(0, 1)) {
    // The model on screen has no more components than the page allows: the rows of the smallest training set.
    const cal = study.role("calibration");
    const parts = folds.foldIds ?? (whole ? cal.groups : null);
    const smallest = parts ? cal.rows - Math.max(...[...new Set(parts)].map((part) => parts.filter((other) => other === part).length)) : cal.rows;
    const sizes = name.split(", ")[1]?.split(" (")[0];
    const given = setting(pw, study, { model: pw.pls({ components: Math.min(LARGER[sizes] ?? 3, smallest) }), folds, whole });
    const done = await runParted(entry, given);
    runs++;
    const parted = whole && done.split.length && !(entry.name in SHARED) && !/one by one/.test(done.text) ? [`it fits on one part and judges on another, and both hold scans of ${done.split[0]}, which is kept whole`] : [];
    const little = (whole ? ON_LITTLE[`whole: ${sizes}`]?.[entry.name] ?? [] : []).filter((text) => !done.text.includes(text)).map((text) => `it prints not "${text}", but: ${done.text}`);
    const silent = !whole && WARNS.includes(entry.name) && !done.error && study.role("calibration").groupNames().length > 1 && !TOO_GOOD.test(done.text) ? ["the folds divide batches, and it does not say that its numbers are then too good"] : [];
    faults.push(...runFaults(entry, done).concat(parted, little, silent, done.error ? [] : await callFaults(entry, given, done)).map((what) => `${entry.name}, cross-validation ${name}: ${what}`));
  }
  // One batch cannot be left out whole. The page refuses that; an example that divides the batches itself still says what it does.
  if (ALONE.includes(entry.name)) {
    const done = await run(pw, entry.code, setting(pw, all["24x40 a single batch"], { model: pw.pls({ components: 3 }), whole: true }));
    runs++;
    faults.push(...runFaults(entry, done).concat(done.error || /one by one/.test(done.text) ? [] : [`it does not print that the samples are divided one by one: ${done.text}`]).map((what) => `${entry.name}, a single batch kept whole: ${what}`));
  }
  return { runs, faults };
}

/** The model on screen: an example that uses it runs with each model it says it takes and is refused with the others. Returns { runs, faults }. */
async function modelFaults(entry, study) {
  const faults = [];
  let runs = 0;
  if (!entry.models) return { runs, faults };
  const classes = /\bclasses\b/.test(entry.fields.Needs);
  const { cal } = setting(pw, study[classes ? "classes" : "response"]);
  const spectra = Array.from({ length: 2 }, (_, i) => Array.from(cal.X.subarray(i * cal.cols, (i + 1) * cal.cols)));
  const models = classes
    ? { plsda: pw.plsda({ components: 2 }), simca: pw.simca(), knn: pw.knn(), discriminantAnalysis: pw.discriminantAnalysis() }
    : { pls: pw.pls({ components: 3 }), pcr: pw.pcr({ components: 3 }), mlr: pw.mlr(), huberPls: pw.huberPls(), kernelPls: pw.kernelPls(), locallyWeightedPls: pw.locallyWeightedPls(), lssvm: pw.lssvm(), knnRegression: pw.knnRegression(), sport: pw.sport({ views: [[]], components: [2] }), cls: pw.cls({ pureSpectra: spectra }) };
  for (const [name, model] of Object.entries(models)) {
    const given = setting(pw, study[classes ? "classes" : "response"], { model });
    const says = Array.isArray(entry.models) ? entry.models.includes(model.op) : planOf(given.template, entry.models, { got: "", what: "", k: 0 }).refusal === null;
    const wrong = runFaults(entry, await run(pw, entry.code, given));
    runs++;
    if (says && wrong.length) faults.push(`${entry.name} with ${name}: ${wrong.join("; ")}`);
    if (!says && !wrong.length) faults.push(`${entry.name} runs with ${name} too, which its "Model" leaves out`);
  }
  return { runs, faults };
}

/**
 * PACLS judges half of the samples: their reference values may not choose the
 * number of its shapes. The example runs with those values as they are and
 * with others; the last three models, which are judged, must be the same.
 */
async function judgedFaults(entry) {
  const faults = [];
  for (let seed = 1; seed <= 6; seed++) {
    const study = synthetic(pw, { rows: 20, seed });
    const other = new pw.Dataset({ ...study, y: study.y.map((v, i) => (i % 2 ? 15 - v : v)) });
    const shapes = [];
    for (const rows of [study, other]) {
      const { seen, error } = await runSeen(pw, entry.code, setting(pw, rows));
      if (error) throw error;
      shapes.push(seen.filter(({ name }) => name === "pacls").slice(-3).map(({ args }) => args[0].numResidualComponents).join());
    }
    if (shapes[0] !== shapes[1]) faults.push(`${entry.name}: the reference values of the half that judges change the model that is judged (${shapes.join(" and ")} shapes, seed ${seed})`);
  }
  return faults;
}

/**
 * ... and what PACLS prints as chosen was chosen: the half that makes the
 * model compared several numbers of shapes, whatever the folds on screen, and
 * the judged models have the best of them. With 2 venetian folds, and with 2
 * batches, that half lies in a single fold on screen.
 */
async function chosenFaults(entry) {
  const faults = [];
  const cases = { "beer, 2 venetian folds": [all.beer, { folds: { method: "venetian", folds: 2, blockSize: 1 } }], "2 whole batches": [few.response["2 batches"], { folds: { method: "groups" }, whole: true }], beer: [all.beer, {}] };
  for (const [name, [study, more]] of Object.entries(cases)) {
    const given = setting(pw, study, more);
    const { seen, error, text } = await runSeen(pw, entry.code, given);
    if (error) {
      faults.push(`${entry.name} on ${name}: ${error.message}`);
      continue;
    }
    const compared = seen.filter(({ name, args }) => name === "crossValidate" && args[1].rows < given.cal.rows).map(({ result }) => result.rmse);
    const used = seen.filter(({ name }) => name === "pacls").slice(-3).map(({ args }) => args[0].numResidualComponents);
    const best = compared.indexOf(Math.min(...compared));
    if (compared.length < 2) faults.push(`${entry.name} on ${name}: the half that makes the model compares no numbers of shapes, and ${used[0]} is taken`);
    else if (used.some((shapes) => shapes !== best) || !text.includes(`chooses ${best} shape`)) faults.push(`${entry.name} on ${name}: ${best} shapes are best on the half that makes the model; the judged models have ${used.join()}`);
  }
  return faults;
}

const inBatches = { response: synthetic(pw, { rows: 32, batches: 8, test: 4 }), classes: synthetic(pw, { rows: 30, cols: 60, classes: 3, batches: 5, test: 4 }) };
/** Batches kept whole as they come: their sizes. (With this seed CARS keeps a single wavelength in some folds.) */
const FEW = { "7 equal batches": [5, 5, 5, 5, 5, 5, 5], "6 equal batches": [5, 5, 5, 5, 5, 5], "4 equal batches": [6, 6, 6, 6], "3 batches": [10, 10, 10], "2 batches": [12, 12], "batches of unequal size": [5, 4, 6, 3, 7, 5, 4], "one large batch": [20, 3, 3, 3], "a large and a small batch": [20, 3], "a batch of two scans": [9, 2], "four single scans": [20, 1, 1, 1, 1], "one pair for the model": [20, 2, 2, 1], "a single scan first": [1, 5, 5], "3 pairs": [2, 2, 2] };
const SMALL = ["a large and a small batch", "a batch of two scans", "four single scans", "one pair for the model", "a single scan first", "3 pairs"];
/** Examples that give an interval, a p-value or an error from samples drawn or judged one by one. Where the folds on screen divide batches, they say that it is too good. */
const WARNS = ["nestedValidate", "pairedClassifierComparison", "pairedModelComparison", "bootstrapPCA", "bootstrapPLS", "writeValidationReport", "kernelTwoSampleTest", "detectionPerformance"];
const TOO_GOOD = /batch.*(?:too (?:low|narrow|good))/;
/** Examples that divide the batches into parts themselves, and so must say what they do with a single one. */
const ALONE = ["BiasCorrectedRegressor", "correctBias", "DomainInvariantPLS", "DynamicOrthogonalProjection", "PACLS", "SBC", "CanonicalCorrelationTransfer", "LoadingSpaceStandardization", "TransferOrthogonalProjection", "scoreEllipse", "latentDiagnostics"];
/** Batches that are one sample each, scanned several times: every scan has the same reference value. */
const TWO = "2 samples scanned 6 and 2 times";
const REPEATS = { [TWO]: [6, 2], "4 samples scanned 6 times": [6, 6, 6, 6], "7 samples scanned 4 times": [4, 4, 4, 4, 4, 4, 4] };
/** The components of the model on screen where they are not 3: more than all but 2 of the batches may have rows. */
const LARGER = { "four single scans": 4, "one pair for the model": 4 };
const few = Object.fromEntries([["response", 0], ["classes", 3]].map(([kind, classes]) => [kind, Object.fromEntries(Object.entries(FEW).map(([name, sizes]) => [name, synthetic(pw, { rows: sizes.reduce((a, b) => a + b), batches: sizes, classes, test: 4, seed: 2 })]))]));
for (const [name, sizes] of Object.entries(REPEATS)) few.response[name] = synthetic(pw, { rows: sizes.reduce((a, b) => a + b), batches: sizes, test: 4, seed: 2, repeats: true });
const instrument = { response: synthetic(pw, { cols: 8, test: 4 }), classes: synthetic(pw, { rows: 30, cols: 8, classes: 3, test: 4 }) };
/** The study a written default is shown on: it must fit, and be quick. */
const quick = (entry) => [all["beer 1100-1328 nm"], ...Object.values(all)].map((study) => setting(pw, study, /\bclasses\b/.test(entry.fields.Needs) ? {} : { model: pw.pls({ components: 3 }) })).find((given) => fits(entry, given));

// ---------------------------------------------------------------- the advice

/** What a step makes of a dataset, and the largest size of a value in it. */
const after = async (data, ...steps) => (await pw.fitSteps(steps, data)).transform(data);
const largest = ({ X }) => X.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
/** Rows of numbers as a dataset. */
const rowsAs = (rows) => new pw.Dataset({ ...synthetic(pw, { rows: rows.length, cols: rows[0].length }), X: Float64Array.from(rows.flat()) });
/** What the example of an entry prints on beer; `change` is what is replaced in its code first. */
const printed = async (name, study = "beer", ...change) => {
  const { code } = examples.find((entry) => entry.name === name);
  if (change.some(([from]) => (from instanceof RegExp ? !from.test(code) : !code.includes(from)))) throw new Error(`the example of ${name} has changed`);
  const { text, error } = await run(pw, change.reduce((changed, [from, to]) => changed.replace(from, () => to), code), setting(pw, all[study]));
  if (error) throw error;
  return text;
};
const numberIn = (text, pattern) => Number(pattern.exec(text)[1]);
/**
 * Sentences of the advice a run can show: what the entry must say, what it said
 * before and may not say again, and the run, which gives true when it is so.
 * An entry may have a list of these.
 */
/** Transfer on beer: how much of the Q residual of a new band is left in the spectra a method corrects (1: all of it). */
const leftOfNewBand = async (method) => {
  const { cal } = setting(pw, all.beer);
  const changed = (rows, value) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => value(v, k % rows.cols)) });
  const second = (rows) => changed(rows, (v, j) => 0.02 + (0.97 + (0.06 * j) / rows.cols) * v);
  const [here, others] = [true, false].map((both) => cal.select(cal.ids.filter((_, i) => (i % 3 === 0) === both)));
  const band = changed(others, (v, j) => v + 0.1 * Math.exp(-(((j - 300) / 4) ** 2)));
  const model = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
  const added = async (to) => {
    const [plain, more] = await Promise.all([others, band].map(async (rows) => (await model.diagnostics(await to(rows))).rows.reduce((sum, { q }) => sum + q, 0)));
    return more - plain;
  };
  const transfer = await method.fit({ primary: here, secondary: second(here) });
  return (await added((rows) => transfer.transform(second(rows)))) / (await added((rows) => rows));
};
/** Two factors, and a plan for them. */
const twoFactors = async (options) => {
  const factors = pw.doe.factorSchema(["T", "pH"], { bounds: [[20, 80], [4, 8]] });
  return { factors, plan: await pw.doe.design(factors, options) };
};
/** Made-up scans: `rows` of `cols` channels, each of value(row, channel) and noise of SD 0.01; always the same for the same `seed`. */
const noisyRows = (rows, cols, value, seed = 1) => {
  let state = seed;
  const uniform = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => value(i, j) + 0.01 * normal()));
};
/** Made-up spectra of batches of one kind: they differ in four bands, their scans a fifth as much; the content is that of the first two. */
const batchesOf = (batches, scans, seed) => {
  const [four, inside] = [batches, batches * scans].map((rows, k) => noisyRows(rows, 4, () => 0, 7919 * seed + k));
  const amounts = inside.map((row, i) => row.map((v, k) => 100 * (four[Math.floor(i / scans)][k] + 0.2 * v)));
  const rows = rowsAs(noisyRows(batches * scans, 60, (i, j) => amounts[i].reduce((sum, v, k) => sum + v * [1, 0.7, 0.5, 0.35][k] * Math.exp(-(((j - 12 * k - 10) / 8) ** 2)), 0), 7919 * seed + 2));
  return new pw.Dataset({ ...rows, y: Float64Array.from(amounts, (v) => v[0] + v[1]), groups: amounts.map((_, i) => `batch ${Math.floor(i / scans)}`), groupName: "batch" });
};
const refused = (call) => call().then(() => false, () => true);
/** A table of three spectra and a last column, as fromCSV() reads it. */
const threeRows = (ids, last = ["fat (%)", 4, 5.5, 6]) => pw.datasets.fromCSV([["id", 1000, 1010, 1020, last[0]], ...ids.map((id, i) => [id, i + 1, i + 2, i + 3, last[i + 1]])].join("\n"));
const SAYS = {
  SpectralData: [
    {
      says: /withGroups\("SampleID"\) for the data and \{ method: "groups" \} for the folds/,
      was: [' and { method: "groups" } for the folds', ""],
      shown: async () => {
        const { cal, template, folds } = setting(pw, all.beer);
        const pairs = cal.withSamples([{ name: "SampleID", values: cal.ids.map((_, i) => `S${i >> 1}`) }]).withGroups("SampleID");
        const [split, whole] = await Promise.all([folds, { method: "groups" }].map((design) => pw.crossValidate(template, pairs, design)));
        return split.warnings.some((text) => text.startsWith("20 of 20 groups (SampleID) have rows in more than one fold")) && !whole.warnings.length;
      },
    },
    {
      says: /Words such as low and high have no order, so sortBy\(\) refuses them/,
      was: ["so sortBy() refuses them", "so sortBy() takes them by the alphabet"],
      shown: async () => {
        const levels = all.beer.withSamples([{ name: "Level", values: all.beer.ids.map((_, i) => ["low", "high"][i % 2]) }]);
        return refused(async () => levels.sortBy("Level"));
      },
    },
  ],
  "load+loadStudy": {
    says: /These are 60 samples .* the test beers lie inside the range of the calibration.*Above 1358 nm the mean absorbance is over 3.*almost half of the points/,
    was: ["Above 1358 nm", "Above 1700 nm"],
    shown: async () => {
      const [cal, test] = ["calibration", "test"].map((role) => all.beer.role(role));
      const mean = Array.from(cal.axis, (_, j) => cal.ids.reduce((sum, _, i) => sum + cal.X[i * cal.cols + j], 0) / cal.rows);
      const dark = mean.findIndex((v) => v > 3);
      const [low, high] = [Math.min(...cal.y), Math.max(...cal.y)];
      return cal.axis[dark] === 1358 && mean.slice(dark).every((v) => v > 3) && (cal.cols - dark) / cal.cols > 0.45 && all.beer.rows === 60 && !all.beer.groups && test.y.every((v) => v > low && v < high);
    },
  },
  subtractReference: {
    says: /Subtracting one solvent spectrum from all absorbance spectra does not change a PLS model, unless SNV, MSC or another step/,
    was: ["does not change a PLS model, unless", "changes a PLS model, even when no"],
    shown: async () => {
      const { cal, folds } = setting(pw, all.beer);
      const less = pw.subtractReference(cal, Array.from(cal.axis, (_, j) => 0.3 * Math.exp(-(((j / cal.cols - 0.4) / 0.1) ** 2))));
      const change = async (...steps) => {
        const [before, after] = await Promise.all([cal, less].map(async (rows) => (await pw.crossValidate(pw.pipeline(...steps, pw.pls({ components: 4 })), rows, folds)).rmse));
        return Math.abs(after / before - 1);
      };
      const [plain, scaled, derivative, snv, msc] = [await change(), await change(pw.step("StandardScaler")), await change(pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })), await change(pw.snv()), await change(pw.msc())];
      return Math.max(plain, scaled, derivative) < 1e-9 && Math.min(snv, msc) > 1e-3;
    },
  },
  XAxisInterpolator: {
    says: /nothing is extrapolated, and points outside become gaps.*Beside sharp Raman bands and steps "cubic" can swing over; take "pchip"/,
    was: ['take "pchip"', 'take "cubic"'],
    shown: async () => {
      const rows = { X: Float64Array.of(0, 0, 0, 0, 1, 1, 1, 1), rows: 1, cols: 8, axis: [1, 2, 3, 4, 5, 6, 7, 8] };
      const at = (method, commonXAxis) => pw.interpolateAxis(rows, { commonXAxis, method }).X;
      const fine = Array.from({ length: 71 }, (_, i) => 1 + i / 10);
      const beyond = (method) => at(method, fine).reduce((most, v) => Math.max(most, -v, v - 1), 0);
      const ends = at("cubic", [0.9, 1, 8, 8.1]);
      return beyond("cubic") > 0.05 && beyond("pchip") < 1e-12 && [...ends].map(Number.isNaN).join() === "true,false,false,true";
    },
  },
  FeatureSchema: {
    says: /A fitted model already refuses an axis with other values\. This also looks at the unit, forgives values that were rounded in the file/,
    was: ["already refuses an axis with other values", "takes any axis"],
    shown: async () => {
      const { cal, fresh, template } = setting(pw, all.beer);
      const model = await template.fit(cal);
      const schema = await pw.featureSchema({ axisTolerance: 0.01 }).fit(cal);
      const [rounded, otherUnit] = [{ axis: fresh.axis.map((v) => v + 0.005) }, { axisUnit: "cm-1" }].map((fields) => new pw.Dataset({ ...fresh, ...fields }));
      const [as, back] = await Promise.all([model.predict(fresh), model.predict(await schema.transform(rounded))]);
      return (await refused(() => model.predict(rounded))) && back.values.every((v, i) => v === as.values[i]) && !(await refused(() => model.predict(otherUnit))) && refused(() => schema.transform(otherUnit));
    },
  },
  importSpectra: {
    says: /with nothing but numbers in the first row, these are read as a spectrum and the axis becomes 1, 2, 3/,
    was: ["these are read as a spectrum and the axis becomes 1, 2, 3", "these are the axis"],
    shown: async () => {
      const read = (text) => pw.datasets.importSpectra({ name: "a.csv", text });
      const [bare, named] = [await read("1100,1110,1120\n1,2,3\n2,3,4"), await read("SampleID,1100,1110,1120\na,1,2,3\nb,2,3,4")];
      return bare.rows === 3 && [...bare.axis].join() === "1,2,3" && named.rows === 2 && [...named.axis].join() === "1100,1110,1120";
    },
  },
  readTable: {
    says: /repeatedIds: "number" keeps the scans apart as S1#1 and S1#2, with S1 in the column SampleID.*without response: "Fat" there are no reference values.*not as "1100 nm"/s,
    was: ['without response: "Fat" there are no reference values', "the reference values are found by themselves"],
    shown: async () => {
      const read = (first, options) => pw.datasets.fromTable(`${first}\nS1,4,1,2,3\nS1,4,2,3,4`, { repeatedIds: "number", ...options });
      const [plain, asked] = [read("SampleID,Fat,1100,1110,1120"), read("SampleID,Fat,1100,1110,1120", { response: "Fat" })];
      return plain.ids.join() === "S1#1,S1#2" && [...plain.column("SampleID").values].join() === "S1,S1" && !plain.y.some(Number.isFinite) && asked.y[0] === 4 && refused(async () => read("SampleID,Fat,1100 nm,1110 nm,1120 nm"));
    },
  },
  fromCSV: {
    says: /Without "role" every row is calibration, and there is no test\..*Each id may occur once\./,
    was: ["every row is calibration, and there is no test", "one row in three is a test"],
    shown: async () => threeRows(["a", "b", "c"]).roles.every((role) => role === "calibration") && refused(async () => threeRows(["a", "a", "c"])),
  },
  withReferences: {
    says: /"s1" is not "S1"\. A spectrum without a row stops everything\. A row without a spectrum is left out/,
    was: ["A spectrum without a row stops everything", "A spectrum without a row is left out"],
    shown: async () => {
      const spectra = threeRows(["S1", "S2", "S3"]);
      const join = (first, more = "") => pw.datasets.withReferences(spectra, `id,fat\n${first},1.5\nS2,2.5\nS3,3${more}`);
      return (await refused(async () => join("s1"))) && join("S1", "\nS4,9").source.references.ignored.join() === "S4";
    },
  },
  stack: {
    says: /Batches with one name in two files become one batch/,
    was: ["become one batch", "stay two batches"],
    shown: async () => {
      const [monday, tuesday] = ["mo", "tu"].map((day) => new pw.Dataset({ ...threeRows(["1", "2", "3"].map((id) => day + id)), groups: ["batch 1", "batch 1", "batch 2"], groupName: "batch" }));
      return pw.datasets.stack([monday, tuesday]).groupNames().join() === "batch 1,batch 2";
    },
  },
  summarizeWorkflow: {
    says: /It does not compare RMSECV with the error of the fit: on beer the one is almost nine times the other, and nothing is said/,
    was: ["It does not compare RMSECV with the error of the fit", "It warns when RMSECV is far above the error of the fit"],
    shown: async () => {
      const [, fit, left, warnings] = /with the cross-validation: RMSEC (\S+), RMSECV (\S+); warnings: (.*)/.exec(await printed("summarizeWorkflow"));
      return left / fit > 8.5 && left / fit < 9 && warnings === "InfluentialAssaySuspects, GoodLeverageAnchorsPresent";
    },
  },
  rpd: {
    says: /for many samples RPD² = 1 \/ \(1 - R²\), so 3 is R² 0\.89 and 2 is 0\.75/,
    was: ["so 3 is R² 0.89 and 2 is 0.75", "so 3 is R² 0.95 and 2 is 0.80"],
    shown: async () => {
      const y = Array.from({ length: 2000 }, (_, i) => i / 100);
      const spread = Math.sqrt(y.reduce((sum, v) => sum + (v - 9.995) ** 2, 0) / 1999);
      const r2 = async (ratio) => (await pw.regressionStatistics(y, y.map((v, i) => v + (i % 2 ? 1 : -1) * (spread / ratio)))).summary[0].r2.toFixed(2);
      return (await r2(3)) === "0.89" && (await r2(2)) === "0.75";
    },
  },
  randomizationTest: {
    says: /With 2 to 4 batches p cannot get below 0\.05, so the rule always takes 1.*In a script the test is two-sided unless you give tail; then 5 batches are too few as well/,
    was: [" In a script the test is two-sided unless you give tail; then 5 batches are too few as well.", ""],
    shown: async () => {
      const p = async (units, options) => (await pw.randomizationTest(new Array(units).fill(0), new Array(units).fill(5), new Array(units).fill(0.1), options)).pValue; // as different as can be
      return (await p(4, { tail: "left" })) > 0.05 && (await p(5, { tail: "left" })) < 0.05 && (await p(5, {})) > 0.05 && (await p(6, {})) < 0.05;
    },
  },
  bootstrapPLS: [
    {
      says: /With many components for few samples the intervals for all together fail too: with 4, a few coefficients stayed clear in each of 20 shuffles, with 2 in none/,
      was: [/With many components for few samples.*?with 2 in none\./, "The intervals for all together hold."],
      shown: async () => {
        const { cal } = setting(pw, all.beer);
        const clear = async (components, k) => {
          const place = noisyRows(cal.rows, 1, () => 0, k + 1).flat();
          const order = Array.from(place.keys()).sort((a, b) => place[a] - place[b]);
          const { regressionCoefficients: b } = await pw.bootstrapPLS(pw.pipeline(pw.snv(), pw.pls({ components })), new pw.Dataset({ ...cal, y: cal.y.map((_, i) => cal.y[order[i]]) }), { numBootstraps: 100, quantities: ["reg"] });
          return b.original.values.some((_, j) => b.simultaneousLower.values[j] > 0 || b.simultaneousUpper.values[j] < 0);
        };
        const count = async (components) => (await Promise.all(Array.from({ length: 20 }, (_, k) => clear(components, k)))).filter(Boolean).length;
        return (await count(4)) === 20 && (await count(2)) === 0;
      },
    },
    {
      says: /At 95 % it takes 19 calibration spectra; with fewer it has no end\. It counts scans, not batches: with 5 or 10 batches the interval is too narrow for a new one, also with resample: "groups"/,
      was: [/ It counts scans, not batches:.*?resample: "groups"\./, ""],
      shown: async () => {
        // The content of a batch and a reference error that all its scans share.
        const study = (batches, scans, seed) => {
          const [five, inside] = [noisyRows(batches, 5, () => 0, 7919 * seed), noisyRows(batches * scans, 4, () => 0, 7919 * seed + 1)];
          const spectra = noisyRows(batches * scans, 40, (i, j) => inside[i].reduce((sum, v, k) => sum + 100 * (five[Math.floor(i / scans)][k] + 0.05 * v) * Math.exp(-(((j - 8 * k - 6) / 5) ** 2)), 0), 7919 * seed + 2);
          const batch = spectra.map((_, i) => Math.floor(i / scans));
          return new pw.Dataset({ ...rowsAs(spectra), y: Float64Array.from(batch, (k) => 100 * (five[k][0] + 0.5 * five[k][4])), groups: batch.map((k) => `batch ${k}`), groupName: "batch" });
        };
        const intervals = async (batches, scans, seed) => {
          const queryX = study(40, 1, 2 * seed + 2);
          const drawn = scans > 1 ? { resample: "groups", groups: true } : {};
          const { queryPrediction } = await pw.bootstrapPLS(pw.pipeline(pw.pls({ components: 3 })), study(batches, scans, 2 * seed + 1), { numBootstraps: 50, queryX, quantities: ["reg"], jackknife: "off", method: "percentile", ...drawn });
          return Array.from(queryX.y, (v, i) => [queryPrediction.lower[i], v, queryPrediction.upper[i]]);
        };
        const covered = async (batches, scans) => {
          const found = (await Promise.all(Array.from({ length: 60 }, (_, k) => intervals(batches, scans, k)))).flat();
          return found.filter(([lower, v, upper]) => lower <= v && v <= upper).length / found.length;
        };
        const [none] = await intervals(18, 1, 0);
        const [some] = await intervals(19, 1, 0);
        const [five, ten, single] = [await covered(5, 10), await covered(10, 6), await covered(40, 1)];
        return none[2] === Infinity && Number.isFinite(some[2]) && five < 0.92 && ten < 0.94 && single > 0.94;
      },
    },
  ],
  assessSpectralPrecision: {
    says: /Every new preparation needs a label of its own, or its scatter counts as that of the scans.*Scans of one preparation share its label/,
    was: [/Every new preparation needs.*?share its label\./, "Give one label to all scans without a new preparation, or the scan part swallows the other."],
    shown: async () => {
      // 20 preparations with an SD of 0.4, 4 scans of each with one of 0.1.
      const band = Array.from({ length: 60 }, (_, j) => Math.exp(-(((j - 30) / 8) ** 2)));
      const size = band.reduce((sum, v) => sum + v * v, 0);
      const content = noisyRows(20, 1, () => 0, 5).flat();
      const X = noisyRows(80, 60, (i, j) => (0.1 / Math.sqrt(size)) * (10 + 40 * content[Math.floor(i / 4)]) * band[j], 6).map((row) => row.map((v) => 10 * Math.sqrt(size) * v));
      const parts = async (label) => {
        const { response } = await pw.assessSpectralPrecision(X, { Material: X.map(() => "A"), Preparation: X.map((_, i) => `p${label(i)}`) }, { model: band.map((v) => v / size) });
        return ["Scan", "Preparation"].map((name) => response.components.find(({ source }) => source === name).sd);
      };
      const [right, shared, alone] = [await parts((i) => i >> 2), await parts((i) => i >> 3), await parts((i) => i)];
      return right[0] < 0.12 && right[1] > 0.3 && shared[0] > 2 * right[0] && alone.every((sd) => !Number.isFinite(sd));
    },
  },
  propagateSpectralUncertainty: {
    says: /fit each scan by least squares as the mean scan plus an offset, a tilt, a gain \(a share of the mean\) and a shift \(a multiple of its slope\).*\| noiseSD \|[^|]*\| signal \| 0 \| SD of what that fit leaves\. The SD between the scans themselves holds the other errors too, and would count them twice \|/s,
    was: [/SD of what that fit leaves\..*? count them twice \|/, "SD between scans of one sample that stays in place |"],
    shown: async () => {
      // 100 scans of the first beer with errors of known size; then the SDs that the fit gives, and the SD between the scans.
      const { cal, template } = setting(pw, all.beer);
      const p = cal.cols;
      const sizeOf = { noiseSD: 0.0008, baselineOffsetSD: 0.015, baselineSlopeSD: 0.015, multiplicativeSD: 0.01, shiftSD: 0.2 };
      const slope = (row) => Array.from(row, (_, j) => (row[Math.min(p - 1, j + 1)] - row[Math.max(0, j - 1)]) / (cal.axis[Math.min(p - 1, j + 1)] - cal.axis[Math.max(0, j - 1)]));
      const shapes = (row) => [row.map(() => 1), row.map((_, j) => (2 * j) / (p - 1) - 1), row, slope(row)];
      const sizes = [sizeOf.baselineOffsetSD, sizeOf.baselineSlopeSD, sizeOf.multiplicativeSD, sizeOf.shiftSD];
      const own = shapes(Array.from(cal.X.slice(0, p)));
      const amounts = noisyRows(100, 4, () => 0, 3).map((row) => row.map((v, k) => 100 * v * sizes[k]));
      const scans = noisyRows(100, p, () => 0, 4).map((row, i) => row.map((v, j) => own[2][j] + (sizeOf.noiseSD / 0.01) * v + amounts[i].reduce((sum, a, k) => sum + a * own[k][j], 0)));
      const mean = own[2].map((_, j) => scans.reduce((sum, row) => sum + row[j], 0) / scans.length);
      const sd = (values) => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / (scans.length - 1)); // about a mean of 0
      // least squares: the shapes made orthogonal one after the other, and the way back
      const dot = (a, b) => a.reduce((sum, v, j) => sum + v * b[j], 0);
      const basis = [];
      const back = shapes(mean).map((shape, k) => {
        const parts = basis.map((q) => dot(q, shape));
        const rest = shape.map((v, j) => v - parts.reduce((sum, c, m) => sum + c * basis[m][j], 0));
        const length = Math.sqrt(dot(rest, rest));
        basis.push(rest.map((v) => v / length));
        return [...parts, length];
      });
      const fitted = scans.map((row) => {
        const off = row.map((v, j) => v - mean[j]);
        const along = basis.map((q) => dot(q, off));
        const rest = off.map((v, j) => v - along.reduce((sum, c, k) => sum + c * basis[k][j], 0));
        for (let k = 3; k >= 0; k--) along[k] = (along[k] - [3, 2, 1].filter((m) => m > k).reduce((sum, m) => sum + back[m][k] * along[m], 0)) / back[k][k];
        return { along, left: Math.sqrt(dot(rest, rest) / p) };
      });
      const [baselineOffsetSD, baselineSlopeSD, multiplicativeSD, shiftSD] = [0, 1, 2, 3].map((k) => sd(fitted.map(({ along }) => along[k])));
      const found = { noiseSD: sd(fitted.map(({ left }) => left)), baselineOffsetSD, baselineSlopeSD, multiplicativeSD, shiftSD };
      const model = await template.fit(cal);
      const scatter = async (errors) => (await pw.propagateSpectralUncertainty(model, cal.take([0, 10, 20, 30]), { ...errors, numSimulations: 200 })).summaryTable[0];
      const [truth, fit, twice] = [await scatter(sizeOf), await scatter(found), await scatter({ ...found, noiseSD: mean.map((v, j) => sd(scans.map((row) => row[j] - v))) })];
      const near = (a, b) => Math.abs(a / b - 1) < 0.2;
      return Object.keys(sizeOf).every((key) => near(found[key], sizeOf[key])) && near(fit.totalAnalyticalRMSD, truth.totalAnalyticalRMSD) && fit.shiftRMSD > 10 * fit.noiseRMSD && twice.totalAnalyticalRMSD > 1.4 * truth.totalAnalyticalRMSD && twice.noiseRMSD > twice.shiftRMSD;
    },
  },
  detectionPerformance: {
    says: /with fewer than 20 negatives 0\.05 allows no false alarm at all/,
    was: ["what you can live with; with fewer than 20 negatives 0.05 allows no false alarm at all", "0.05, or what you can live with"],
    shown: async () => {
      // The highest score is that of a negative: to find anything, one false alarm must be allowed.
      const alarms = async (negatives) => (await pw.detectionPerformance([...new Array(negatives).fill(false), true], [...new Array(negatives - 1).fill(0), 2, 1], { maxFalsePositiveRate: 0.05 })).summary[0].fp;
      return (await alarms(19)) === 0 && (await alarms(20)) === 1;
    },
  },
  pairedClassifierComparison: [{
    says: /where each batch is of one class, give the batches as specimenIds\. Where batches hold several classes, that is refused/,
    was: [/where each batch is of one class, give the batches.*?that is refused, and/, "if they are not one specimen of one class,"],
    shown: async () => {
      // 20 batches of 5 scans; the first classifier has 3 batches wrong, the second none.
      const rows = (wrong, whole, mixed = false) => Array.from({ length: 100 }, (_, i) => {
        const observed = "ab"[(mixed ? i : Math.floor(i / 5)) % 2];
        return { sampleId: `s${i}`, observed, predicted: i < 5 * wrong ? "ab"[observed === "a" ? 1 : 0] : observed, ...(whole && { specimenId: `batch ${Math.floor(i / 5)}` }) };
      });
      const p = async (...how) => (await pw.pairedClassifierComparison(rows(3, ...how), rows(0, ...how))).summary.pValueExact;
      return (await p(false)) < 0.001 && Math.abs((await p(true)) - 0.25) < 1e-9 && (await p(false, true)) < 0.001 && refused(() => p(true, true));
    },
  }, {
    says: /with 5 of them the exact p cannot fall below 0\.06/,
    was: ["with 5 of them", "with 9 of them"],
    shown: async () => {
      const p = async (count) => {
        const truth = Array.from({ length: 20 }, (_, i) => (i % 2 ? "a" : "b"));
        const rows = (wrong) => truth.map((observed, i) => ({ sampleId: `s${i}`, observed, predicted: i < wrong ? (observed === "a" ? "b" : "a") : observed }));
        return (await pw.pairedClassifierComparison(rows(count), rows(0))).summary.pValueExact;
      };
      return (await p(5)) > 0.06 && (await p(6)) < 0.06;
    },
  }],
  matthewsCorrelation: [{
    says: /Take it from the cross-validation: a test set that ranks is no test any more\..*about 0 for guessing, even if nearly every guess is the largest class, where accuracy is high.*- On the page: ctile-cv-acc/s,
    was: ["- On the page: ctile-cv-acc", "- On the page: ctile-test-acc"],
    shown: async () => {
      // 90 of a and 10 of b; "a" is said to 81 of the first and to 9 of the others.
      const [truth, guess] = [Array.from({ length: 100 }, (_, i) => (i < 90 ? "a" : "b")), Array.from({ length: 100 }, (_, i) => (i < 81 || i > 90 ? "a" : "b"))];
      const score = async (metric) => (await pw.classificationScore(truth, guess, { metric })).value;
      return Math.abs(await score("mcc")) < 1e-9 && (await score("accuracy")) > 0.8 && /\$\("ctile-cv-acc-note"\)\.textContent = `MCC /.test(readFileSync(new URL("../web/classify.js", import.meta.url), "utf8"));
    },
  }, {
    says: /When all samples are given one class there is no value, not a 0/,
    was: ["there is no value, not a 0", "it is 0"],
    shown: async () => Number.isNaN((await pw.classificationScore(["a", "a", "b"], ["a", "a", "a"], { metric: "mcc" })).value),
  }],
  challengeModel: {
    says: /a size that loses one the model uses fails, as nothing can be predicted.*After SNV a gain or an offset passes by itself/,
    was: ["a size that loses one the model uses fails, as nothing can be predicted", 'every size that loses one the model uses is "unevaluated"'],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
      const challenge = async (disturbance, size) => (await pw.challengeModel(model, cal, disturbance, [0, size], { limit: 1 })).summary[1];
      const [shift, gain, offset] = [await challenge("shift", 1), await challenge("gain", 0.2), await challenge("offset", 0.5)];
      return shift.status === "fail" && shift.numPredicted === 0 && [gain, offset].every(({ maxAbsChange }) => maxAbsChange < 1e-6);
    },
  },
  imputedCrossValidate: [{
    says: /\| imputer \|[^|]*Left out, the mean \| \| none \| "interpolate" for gaps of a few points; for wider ones compare \|/,
    was: ["Left out, the mean |", "Left out, the neighbouring wavelengths |"],
    shown: async () => {
      const { cal, template, folds } = setting(pw, all.beer);
      const error = async (width, strategy) => {
        const gappy = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (Math.floor(k / cal.cols) % 4 === 1 && k % cal.cols >= 300 && k % cal.cols < 300 + width ? NaN : v)) });
        return (await pw.imputedCrossValidate(template, gappy, { ...folds, ...(strategy && { imputer: pw.fittedImputer({ strategy }) }) })).rmse;
      };
      const { rmse } = await pw.crossValidate(template, cal, folds);
      const [out, mean, line] = [await error(10), await error(10, "mean"), await error(10, "interpolate")];
      return out === mean && Math.abs(line - rmse) < 0.1 * Math.abs(mean - rmse);
    },
  }, {
    says: /gaps in the calibration can make predictions of complete spectra worse too/,
    was: ["can make predictions of complete spectra worse too", "do not touch the predictions of complete spectra"],
    shown: async () => {
      const text = await printed("imputedCrossValidate");
      const complete = (name) => numberIn(text, new RegExp(`${name}: RMSECV \\S+; the samples without a gap ([\\d.]+)`));
      return ["mean", "median", "interpolate"].every((strategy) => complete(`filled with ${strategy}`) > 1.2 * complete("nothing missing"));
    },
  }],
  movingBlockSD: [{
    says: /Take the threshold beforehand from uniform blends that kept moving past the probe.*A sample that stands still shows only the noise of the instrument, and a moving blend hardly gets that low/,
    was: ["uniform blends that kept moving past the probe", "scans of a uniform blend or of a sample that stands still"],
    shown: async () => {
      // A blend of two substances, each scan of which sees a little more or less of the first, and with another scatter; and one that stands still.
      const scans = async (moves) => {
        const seen = noisyRows(120, 3, () => 0, 11).map((row) => row.map((v) => 100 * v * moves));
        const share = seen.map(([v]) => 0.1 * (1 + 0.03 * v)); // 3 % between scans
        const rows = noisyRows(120, 60, () => 0, 13).map((row, i) => row.map((v, j) => (1 + 0.05 * seen[i][1]) * (share[i] * Math.exp(-(((j - 20) / 5) ** 2)) + (1 - share[i]) * Math.exp(-(((j - 40) / 8) ** 2))) + 0.02 * seen[i][2] + 0.03 * v));
        return Array.from((await pw.movingBlockSD(pw.preprocess(rowsAs(rows), [pw.snv()]), { blockSize: 10 })).value);
      };
      const [still, moving] = [await scans(0), await scans(1)];
      return Math.min(...moving) > Math.max(...still);
    },
  }, {
    says: /stands still in front of it gives the lowest value of all; .*A slow drift stays hidden.*A band of a few wavelengths is lost in the mean/s,
    was: [/A slow drift stays hidden.*?its own few scans\./, "A slow drift shows."],
    shown: async () => {
      const middle = async (value, statistic = "mean") => {
        const { value: blocks } = await pw.movingBlockSD(rowsAs(noisyRows(60, 100, value)), { blockSize: 5, statistic });
        return blocks.reduce((sum, v) => sum + v, 0) / blocks.length;
      };
      const still = await middle(() => 0);
      const stuck = await pw.movingBlockSD(rowsAs(Array.from({ length: 10 }, () => [1, 2, 3])), { blockSize: 5 });
      const drift = await middle((i) => 0.002 * i); // over the run 12 times the noise
      const narrow = (i, j) => (j < 3 ? 0.06 * Math.sin(1.7 * i) : 0); // 3 of the 100 channels
      return stuck.value.every((v) => v === 0) && drift < 1.1 * still && (await middle(narrow)) < 1.2 * still && (await middle(narrow, "max")) > 2 * (await middle(() => 0, "max"));
    },
  }],
  BatchMonitor: {
    says: /with many scans of few batches, good new ones exceed them far too often\. Those by "resubstitution" are tighter still\. A 99 % limit needs about 100 old spectra\. PSI is above 0\.2 for nearly every good batch of a few dozen spectra/,
    was: [/with many scans of few batches.*?far too often\./, "with many scans of a batch they are safer."],
    shown: async () => {
      // 100 old spectra: of 100 batches, or of 10. New batches of the same kind, 10 spectra each.
      let [seed, flags, own] = [1, 0, 0]; // own: how often the limits from the spectra of the fit themselves are exceeded
      const spectra = (batches, scans) => {
        const four = noisyRows(batches, 4, () => 0, (seed += 7919)); // what the batches differ in; their scans differ a fifth as much
        const inside = noisyRows(batches * scans, 4, () => 0, (seed += 7919));
        return rowsAs(noisyRows(batches * scans, 20, (i, j) => [0, 1, 2, 3].reduce((sum, k) => sum + 100 * (four[Math.floor(i / scans)][k] + 0.2 * inside[i][k]) * Math.exp(-(((j - 4 * k - 3) / 3) ** 2)), 0), (seed += 7919)));
      };
      const beyond = async (batches, scans) => {
        let count = 0;
        for (let k = 0; k < 6; k++) {
          const [old, fresh] = [spectra(batches, scans), spectra(10, 10)];
          const monitor = await pw.batchMonitor({ confidence: 0.95 }).fit(old);
          count += (await monitor.compare(fresh)).t2Exceeded.filter(Boolean).length;
          const tight = await pw.batchMonitor({ confidence: 0.95, limitMethod: "resubstitution" }).fit(old);
          own += (await tight.compare(fresh)).t2Exceeded.filter(Boolean).length;
          tight.dispose();
          flags += (await monitor.compare(spectra(36, 1))).psiFlag;
          monitor.dispose();
        }
        return count;
      };
      const [apart, together] = [await beyond(100, 1), await beyond(10, 10)];
      return together > 2 * apart && flags >= 11 && own > apart + together;
    },
  },
  alignMeasurements: {
    says: /with a wrong one each sample gets the spectrum of other material without a warning.*A sample with too few scans still gets a mean: use only those that are adequate/s,
    was: ["other material without a warning", "other material, and a warning"],
    shown: async () => {
      const scans = [0, 1, 2, 8, 9, 10].map((scanTime) => ({ runId: "r", scanId: scanTime, scanTime }));
      const values = scans.map(({ scanTime }) => [scanTime]);
      const { matched, averaged } = await pw.alignMeasurements(scans, [{ runId: "r", sampleId: "a", sampleTime: 9 }, { runId: "r", sampleId: "b", sampleTime: 3 }], 2, { values, minScans: 2 });
      return matched[0].status === "matched" && matched[0].reason === "" && averaged.X[0] === 8.5 && !matched[1].adequate && averaged.X[1] === 2;
    },
  },
  kalmanFilter: {
    says: /Several sources can feed one level.*one row of H for each, NaN where there is no value\..*Too small a Q lags behind every change and states too small an SD\..*a calibration error that is the same in every scan stays, unknown to the SD/s,
    was: [/a calibration error that is.*?unknown to the SD\./, "it takes away the error of the calibration too."],
    shown: async () => {
      const text = await printed("kalmanFilter", "beer");
      const lag = (q) => numberIn(text, new RegExp(`Q ${q}: .*; (\\d+) values`));
      const { state, covariance } = await pw.kalmanFilter([[1, NaN], [NaN, 2]], { F: 1, H: [[1], [1]], Q: 1e-9, R: [[1, 0], [0, 0.25]], x0: 0, P0: 1e6 });
      const small = numberIn(text, /Q 0\.0001: .*x (\S+)/);
      return lag(0.0001) > 5 * lag(0.01) && small > 4 && numberIn(text, /too high: error (\S+),/) > 2 * numberIn(text, /too high: .*stated (\S+)/) && Math.abs(state[1][0] - 1.8) < 1e-3 && Math.abs(covariance[1][0][0] - 0.2) < 1e-3;
    },
  },
  kalmanModel: {
    says: /when the rise ends unseen, its forecast is far off, and further than it states; "randomWalk" stays where it was/,
    was: [", and further than it states", ", as it states"],
    shown: async () => {
      const text = await printed("kalmanModel", "beer");
      const forecast = (name) => [1, 2].map((k) => Number(new RegExp(`${name}: .*hour 21 (\\S+) \\+- (\\S+) \\(true 21\\)`).exec(text)[k]));
      const [[walk], [rate, wide]] = [forecast("randomWalk"), forecast("constantVelocity")];
      return rate - 21 > wide && Math.abs(walk - 17) < 0.3;
    },
  },
  replayReferenceRun: {
    says: /absorbances give wrong contents without a warning\. What the library lacks goes into the amounts, and no Q tells you\. The first new line replaces yours altogether: when its few samples are alike in content, it follows their errors and can do great harm/,
    was: ["absorbances give wrong contents without a warning", "absorbances are refused"],
    shown: async () => {
      const first = async (...change) => numberIn(await printed("replayReferenceRun", "beer", ...change), /your line only: error of the 6 judging samples (\S+?);/);
      const after = async (...change) => numberIn(await printed("replayReferenceRun", "beer", ...change), /results after 6 hours: error of the 6 judging samples (\S+?);/);
      const usual = await first();
      const absorbances = await first([".map((a) => 1000 * 10 ** -a)", ".map((a) => a + 1)"]);
      const unknown = await first(["0.2 * hour * library[1][j]", "0.2 * hour * library[1][j] + 0.01 * hour * Math.exp(-(((j - 12) / 2) ** 2))"]);
      const early = await after(["Array.from({ length: 13 }, (_, k) => 3 * (k + 1))", "[1, 6, 2, 12, 3, 18, 4, 24, 41, 30, 42, 36]"]); // four results while nothing has changed
      return absorbances > 3 * usual && unknown > 1.5 * usual && early > 3 * usual;
    },
  },
  ResidualControlChart: {
    says: /The page takes 0 as the mean and the SD of the cross-validated residuals of the calibration; where routine errors are larger than these, it alarms too often\..*A bias that was already there in the first period counts as normal, unless the mean is taken as 0, in a script by fit\(residuals, \{ target: 0 \}\)\. Fewer than about 50 errors give limits with too many false alarms, and so do errors that resemble the one before/s,
    was: ["The page takes 0 as the mean and the SD of the cross-validated residuals of the calibration", "On the page these are the residuals of the calibration"],
    shown: async () => {
      let seed = 1;
      const errors = (count, bias = 0, memory = 0) => {
        let last = 0;
        return noisyRows(count + 20, 1, () => 0, (seed += 7919)).map(([v]) => bias + (last = memory * last + Math.sqrt(1 - memory ** 2) * 100 * v)).slice(20);
      };
      // How many of 200 charts alarm within 30 checks, though nothing changed after the first period.
      const alarms = (first, options, bias = 0, memory = 0, size = 1) => {
        const kind = [bias, memory];
        let count = 0;
        for (let k = 0; k < 200; k++) {
          const { ewmaAlarm, cusumAlarm } = pw.residualControlChart({}).fit(errors(first, ...kind), options).update(errors(30, ...kind).map((v) => size * v));
          count += ewmaAlarm.some(([v], i) => v || cusumAlarm[i][0]);
        }
        return count;
      };
      const usual = alarms(50, {});
      const onPage = /residualControlChart\(chartOptions\)\.fit\(reference, \{ target: 0 \}\)/.test(read("web/monitor-worker.js"));
      return onPage && alarms(50, { target: 0 }, 0, 0, 1.3) > 1.5 * usual && usual < 40 && alarms(50, {}, 1) < 50 && alarms(50, { target: 0 }, 1) > 180 && alarms(10, {}) > 1.5 * usual && alarms(50, {}, 0, 0.7) > 2 * usual;
    },
  },
  variogram: {
    says: /At the length of a cycle the variogram is low.*there a sample always meets the same phase, and its error is as large as without a plan\..*The range has no meaning with a cycle or a trend/s,
    was: [/but there a sample always meets.*?without a plan\./, "and there its error is the smallest."],
    shown: async () => {
      const cycle = Array.from({ length: 480 }, (_, k) => 10 + Math.sin((2 * Math.PI * k) / 24));
      const { V, systematic, random, range } = await pw.variogram(cycle);
      const trend = async (length) => (await pw.variogram(Array.from({ length }, (_, k) => k + 1))).range / length;
      return V[23] < 0.01 * random && Math.abs(systematic[23] / random - 1) < 0.05 && systematic[11] < 0.2 * random && range < 8 && Math.abs((await trend(100)) - (await trend(300))) < 0.02;
    },
  },
  asca: {
    says: /The plan is not balanced, or has more than two factors; it is refused\. The share alone proves nothing: a factor that does nothing gets one too, by chance.*no test is built in.*20, 40 and 60 degrees are three groups, not a line/s,
    was: [/The share alone proves nothing.*?by chance\./, "A share above 0 proves an effect."],
    shown: async () => {
      const text = await printed("asca", "beer");
      const row = (i) => [Math.sin(i * i), Math.cos(3 * i * i), Math.sin(5 * i)];
      const table = (levels) => levels.map((_, i) => row(i + 1));
      const share = async (levels) => (await pw.doe.asca(table(levels), { a: levels }, {})).summary[0].fractionOfTotal;
      const more = { a: [1, 1, 1, 1, 2, 2, 2, 2], b: [1, 1, 2, 2, 1, 1, 2, 2], c: [1, 2, 1, 2, 1, 2, 1, 2] };
      return (
        numberIn(text, /Supplier: (\S+) %/) > 0 &&
        numberIn(text, /Supplier: .*labels give (\S+) %/) > 1 &&
        (await share([20, 20, 40, 40, 60, 60])) === (await share([20, 20, 60, 60, 40, 40])) && // which level is which does not matter
        (await refused(() => share([1, 1, 1, 2, 2]))) &&
        (await refused(() => pw.doe.asca(table(more.a), more, {})))
      );
    },
  },
  designSpaceMC: {
    says: /with no spare runs it is refused\. They also take each run to have its own error: do not trust them if a factor was set only now and then \(hardToChange\)\. A setting whose mean just meets a limit fails about every second time.*also corners a constraint kept out of the plan/s,
    was: [/They also take each run to have its own error.*?\(hardToChange\)\./, "They allow for factors set only now and then."],
    shown: async () => {
      const { factors, plan } = await twoFactors({ family: "central-composite", centerPoints: 4, model: "quadratic", constraint: (runs) => runs.map(({ T, pH }) => !(T === 80 && pH === 8)) });
      const settings = plan.physicalRuns;
      const surface = await pw.doe.fitResponseSurface(factors, settings, settings.map(({ T }, i) => T / 10 + 0.3 * Math.sin(5 * i)));
      const at = (await surface.predict([{ T: 50, pH: 6 }])).prediction.X[0]; // the limit is the mean in the middle
      const { jointProbability: P } = await pw.doe.designSpaceMC(surface, [[at, null]], { gridSize: 5, numSimulations: 20000 });
      const none = await pw.doe.fitResponseSurface(factors, [[20, 4], [80, 4], [20, 8]].map(([T, pH]) => ({ T, pH })), [1, 2, 4]);
      return !settings.some(({ T, pH }) => T === 80 && pH === 8) && P.X.at(-1) > 0.9 && Math.abs(P.X[12] - 0.5) < 0.02 && (await refused(() => pw.doe.designSpaceMC(none, [[0, 3]], { numSimulations: 100 })));
    },
  },
  desirability: {
    says: /one response that is not acceptable makes the whole 0\..*The score is what you declared, not a probability; it takes predictions as exact, and the best setting may lie at a limit/s,
    was: ["not a probability; it takes predictions as exact, and", "and a probability;"],
    shown: async () => {
      const { overall } = await pw.doe.desirability([[95, 1.8], [87.5, 1.15]], { goals: ["maximize", "minimize"], bounds: [[80, 95], [0.5, 1.8]] });
      const text = await printed("desirability", "beer");
      const [equal, three] = [...text.matchAll(/Temperature (\d+)/g)].map(([, v]) => Number(v));
      return overall[0] === 0 && Math.abs(overall[1] - 0.5) < 1e-12 && equal !== three;
    },
  },
  FactorSchema: {
    says: /Nothing is said about settings outside the ranges; they are refused, not cut off\..*they need the plan "mixture" or "d-optimal"/s,
    was: ["they are refused, not cut off", "they are cut off"],
    shown: async () => {
      const mixed = pw.doe.factorSchema(["a", "b"], { types: ["mixture", "mixture"] });
      const surface = await (async ({ factors, plan }) => pw.doe.fitResponseSurface(factors, plan.physicalRuns, plan.physicalRuns.map((_, i) => i)))(await twoFactors({}));
      const kinds = await Promise.all(["full-factorial", "central-composite", "mixture", "d-optimal"].map((family) => refused(() => pw.doe.design(mixed, { family, ...(family === "d-optimal" && { numRuns: 4 }) }))));
      return (await refused(() => surface.predict([{ T: 81, pH: 6 }]))) && kinds.join() === "true,true,false,false";
    },
  },
  fitResponseSurface: [{
    says: /A factor set only now and then \(hardToChange\) gives runs that share an error: intervals are then too narrow, without a warning/,
    was: [/A factor set only now and then.*?without a warning; use a mixed model\./, ""],
    shown: async () => {
      const { factors, plan } = await twoFactors({ replicates: 3, hardToChange: ["T"], blocks: Array.from({ length: 12 }, (_, i) => `day ${Math.floor(i / 4) + 1}`) });
      // The true mean is 0 everywhere. The errors: one for each setting of T in each block and a smaller one for each run; or as much scatter, for each run its own.
      let [together, apart, warnings] = [0, 0, 0];
      const errors = noisyRows(200, 24, () => 0, 11).map((row) => row.map((v) => 100 * v));
      const covers = async (results) => {
        const surface = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, results, {});
        const { lower, upper } = await surface.predict([{ T: 80, pH: 6 }]);
        warnings += surface.warnings?.length ?? 0;
        return lower.X[0] <= 0 && upper.X[0] >= 0;
      };
      for (const row of errors) {
        together += await covers(plan.physicalRuns.map(({ T }, i) => row[12 + 2 * Math.floor(i / 4) + (T > 50 ? 1 : 0)] + 0.5 * row[i]));
        apart += await covers(plan.physicalRuns.map((_, i) => Math.sqrt(1.25) * row[i]));
      }
      return together < 0.9 * 200 && apart > 0.92 * 200 && !warnings && !plan.warnings?.length;
    },
  }, {
    says: /they must stand in the order of plan\.physicalRuns, and nothing warns.*there is no SD and no interval\..*Coefficients are per half range, not per unit/s,
    was: ["and nothing warns", "or a warning follows"],
    shown: async () => {
      const { factors, plan } = await twoFactors({});
      const { runs } = pw.doe.planRunSheet(plan);
      const made = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, runs.map(({ T }) => T / 10)); // in the order they were made
      const right = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, plan.physicalRuns.map(({ T }) => T / 10));
      const full = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, [1, 2, 4, 9], { model: "interactions" });
      const { lower } = await full.predict([{ T: 50, pH: 6 }]);
      return Math.abs(right.coefficients.X[1] - 3) < 1e-9 && Math.abs(made.coefficients.X[1] - 3) > 1 && !made.warnings?.length && full.dfe === 0 && Number.isNaN(full.residualVariance[0]) && Number.isNaN(lower.X[0]);
    },
  }],
  joinSpectra: {
    says: /Runs are missing or were added: both are refused\..*fitResponseSurface takes any list of runs/s,
    was: ["both are refused", "both are left out"],
    shown: async () => {
      const { factors, plan } = await twoFactors({ replicates: 2 });
      const ids = pw.doe.planRunSheet(plan).runs.map(({ RunID }) => RunID);
      const join = (list) => pw.doe.joinSpectra(plan, list, list.map((_, i) => [i]));
      const some = await pw.doe.fitResponseSurface(factors, plan.physicalRuns.slice(1), [1, 2, 3, 4, 5, 6, 7]);
      return (await join(ids)).rows === 8 && (await refused(() => join(ids.slice(1)))) && (await refused(() => join([...ids, "another"]))) && some.dfe === 4;
    },
  },
  modelMatrix: {
    says: /All figures hold for the effects you named, and none warns of one you left out: a two-level plan looks perfect for "interactions" and says nothing of a curve/,
    was: [/All figures hold for.*?nothing of a curve\./, "They warn of a curve."],
    shown: async () => {
      const { plan } = await twoFactors({ family: "full-factorial", replicates: 2, model: "interactions" });
      const seen = await pw.doe.diagnostics(plan);
      const curved = (await twoFactors({ family: "full-factorial", replicates: 2, model: "quadratic" })).plan.diagnostics;
      return seen.isFullRank && Math.abs(seen.conditionNumber - 1) < 1e-9 && !seen.warnings?.length && !curved.isFullRank;
    },
  },
  CLS: [{
    says: /so close to % by volume, not by weight, and nothing warns\. For weight multiply each by its density and divide by the sum\..*For fractions by weight divide each by the density of its material, and set estimateScale\..*It does not turn volume into weight/s,
    was: [/with pure spectra of one path length they are shares.*?divide by the sum\./, "with it take estimateScale if path length, packing or density varies."],
    shown: async () => {
      // Half ethanol and half water by weight, as if their volumes added up.
      const [density, weight] = [[0.789, 0.998], [0.5, 0.5]];
      const pure = [10, 14].map((middle) => Array.from({ length: 30 }, (_, j) => Math.exp(-(((j - middle) / 4) ** 2))));
      const volume = weight.map((w, k) => w / density[k]);
      const whole = volume[0] + volume[1];
      const row = { X: Float64Array.from(pure[0], (_, j) => (volume[0] * pure[0][j] + volume[1] * pure[1][j]) / whole), rows: 1, cols: 30 };
      const fit = async (pureSpectra, estimateScale) => (await pw.fitCLS(row, null, { algorithm: "iot", pureSpectra, estimateScale })).predict(row);
      const found = [await fit(pure, false), await fit(pure, true)];
      const back = density.map((d, k) => d * found[0].concentrations.X[k]);
      const direct = await fit(pure.map((values, k) => values.map((v) => v / density[k])), true);
      return found.every(({ concentrations, qResiduals }) => Math.abs(concentrations.X[0] - volume[0] / whole) < 1e-6 && concentrations.X[0] > 0.55 && qResiduals[0] < 1e-12) && [back[0] / (back[0] + back[1]), direct.concentrations.X[0]].every((v) => Math.abs(v - 0.5) < 1e-6);
    },
  }, {
    says: /Its signal is then shared out among the components, and "iot" still gives fractions that sum to one\. Look at Q, which rises, though only with more channels than components/,
    was: [/Look at Q, which rises.*?components\./, "The sum shows it."],
    shown: async () => {
      const spectrum = (...values) => ({ X: Float64Array.from(values), rows: 1, cols: values.length });
      const fit = async (pureSpectra, row) => (await pw.fitCLS(row, null, { algorithm: "iot", pureSpectra })).predict(row);
      const [seen, blind] = [await fit([[1, 0, 0], [0, 1, 0]], spectrum(0.6, 0.3, 0.1)), await fit([[1, 0], [0, 1]], spectrum(0.6, 0.4))]; // a third substance on a third channel, and one that no channel tells apart
      const sum = (values) => values.reduce((a, b) => a + b, 0);
      return Math.abs(sum(seen.concentrations.X) - 1) < 1e-9 && seen.concentrations.X[0] > 0.62 && seen.qResiduals[0] > 0.01 && blind.qResiduals[0] < 1e-12;
    },
  }],
  PACLS: [{
    says: /from repeated scans of one sample subtract their mean first, or the analyte is fitted away without a warning.*For a drift: repeated scans of one sample, each less the mean of them/s,
    was: [/ The shape must hold nothing of the analyte.*?without a warning\./, ""],
    shown: async () => {
      // Ten scans of one beer while the instrument drifts; the model is made on every second beer and judged on the others, with and without that drift.
      const { cal } = setting(pw, all.beer);
      const p = cal.cols;
      const drift = (j) => 0.05 * Math.sin((3 * j) / p) + (0.02 * j) / p;
      const scans = noisyRows(10, p, () => 0).map((row, i) => row.map((v, j) => cal.X[5 * p + j] + (i / 10) * drift(j) + 0.01 * v));
      const mean = scans[0].map((_, j) => scans.reduce((sum, row) => sum + row[j], 0) / 10);
      const [half, others] = [0, 1].map((part) => cal.take(cal.ids.map((_, i) => i).filter((i) => i % 2 === part)));
      const drifted = new pw.Dataset({ ...others, X: others.X.map((v, k) => v + ((Math.floor(k / p) % 4) / 2) * drift(k % p)) });
      const error = async (options) => {
        const model = await pw.pipeline(pw.pacls(options)).fit(half);
        const { values } = await model.predict(drifted);
        return model.warnings?.length ? 0 : Math.sqrt(values.reduce((sum, v, i) => sum + (v - others.y[i]) ** 2, 0) / others.rows);
      };
      for (const numResidualComponents of [0, 4]) {
        const without = await error({ numResidualComponents });
        const [raw, less] = [await error({ numResidualComponents, augmentation: scans, numAugmentationComponents: 1 }), await error({ numResidualComponents, augmentation: scans.map((row) => row.map((v, j) => v - mean[j])), numAugmentationComponents: 1 })];
        if (raw < 2 * without || less > 1.05 * without) return false;
      }
      return true;
    },
  }, {
    says: /on beer one shape gives four times the error of none, and four shapes less than half of it/,
    was: [/on beer one shape.*?half of it\./, "more is better."],
    shown: async () => {
      const text = await printed("PACLS", "beer");
      const [none, one, four] = [/^0 shapes: RMSECV (\S+)/m, /^1 shape: RMSECV (\S+)/m, /^4 shapes: RMSECV (\S+)/m].map((what) => numberIn(text, what));
      return Math.round(one / none) === 4 && four < none / 2;
    },
  }],
  SBC: {
    says: /the error in the example on beer is 13 times as large.*every result is then off by about its mean there.*noiseStandardDeviation, the error it states.*can be far too small/s,
    was: [/can be far too small when they are few;/, "is the error to expect;"],
    shown: async () => {
      const text = await printed("SBC", "beer");
      const [without, error, stated, varies] = [/regularization 0: error (\S+?),/, /regularization 0\.0001: error (\S+?),/, /regularization 0\.0001: .*stated (\S+)/, /noise spectra: error (\S+?),/].map((what) => numberIn(text, what));
      return Math.round(without / error) === 13 && stated < error / 100 && varies > 2.5;
    },
  },
  MultiwayPCA: {
    says: /T² rises when it goes further than they did along known ways, as when it is slow; Q when it does what they never did, as a pause or a new band.*Q of the batches in the fit is lower than that of new ones as good/s,
    was: [/Q of the batches in the fit is lower than that of new ones as good\./, "their highest Q is the limit."],
    shown: async () => {
      const text = await printed("MultiwayPCA", "beer");
      const times = (name, what) => numberIn(text, new RegExp(`${name}: .*${what} x ([\\d.]+)`));
      let state = 7;
      const cube = (batches) => Array.from({ length: batches }, () => Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => (state = (state * 48271) % 2147483647) / 2147483647)));
      const own = cube(12);
      const model = await pw.multiwayPCA({ numComponents: 2 }).fit(own);
      const mean = async (rows) => (await model.diagnostics(rows)).qResiduals.reduce((a, b) => a + b, 0) / rows.length;
      return times("half as fast", "T²") > 5 && ["a pause of 4 steps", "a new band at the end"].every((name) => times(name, "T²") < 1 && times(name, "Q") > 2) && (await mean(cube(40))) > 1.2 * (await mean(own));
    },
  },
  correctBias: [{
    says: /A slope below 1 is normal: a model with errors shows one when nothing has changed, however many samples you take\./,
    was: [/A slope below 1 is normal.*?you take\./, "With few samples correct the bias only."],
    shown: async () => {
      // Two overlapping bands; calibration, correction and judges all from the same instrument.
      let seed = 1;
      const make = (rows) => {
        const own = noisyRows(rows, 33, () => 0, (seed += 7919)).map((row) => row.map((v) => 100 * v)); // two contents, the error of the reference, 30 channels
        const X = own.map(([a, b, , ...noise]) => noise.map((v, j) => 0.1 * (10 + a) * Math.exp(-(((j - 10) / 4) ** 2)) + 0.1 * (5 + b) * Math.exp(-(((j - 14) / 5) ** 2)) + 0.05 * v));
        return new pw.Dataset({ ...rowsAs(X), y: Float64Array.from(own, ([a, , error]) => 10 + a + 0.5 * error) });
      };
      const rmse = async (model, rows) => Math.sqrt((await model.predict(rows)).values.reduce((sum, v, i) => sum + (v - rows.y[i]) ** 2, 0) / rows.rows);
      let worse = 0;
      for (let k = 0; k < 10; k++) {
        const [fitted, few, judges] = [await pw.pipeline(pw.pls({ components: 2 })).fit(make(60)), make(200), make(200)];
        const { model } = await pw.correctBias(fitted, few);
        worse += model.slope < 0.9 && (await rmse(model, judges)) > (await rmse(fitted, judges));
      }
      return worse >= 9;
    },
  }, {
    says: /The new samples are few or alike in content: a slope then follows their errors and can do great harm\. Scans of one sample count as one/,
    was: [/ Scans of one sample count as one\./, ""],
    shown: async () => {
      const text = await printed("correctBias", "24x3 filter instrument"); // 6 new samples
      return numberIn(text, /; slope and bias corrected (\S+)/) > 5 * numberIn(text, /error of the others (\S+?);/);
    },
  }],
  BiasCorrectedRegressor: {
    says: /a wrong one far outside the others pulls the line to itself, and then looks right/,
    was: [/Do not count on "robust".*?looks right\./, '"robust" finds it.'],
    shown: async () => {
      const text = await printed("BiasCorrectedRegressor", "beer");
      return numberIn(text, /bias only, robust: .*wrong one (\S+)/) < 0.1 && numberIn(text, /slope and bias, robust: .*wrong one (\S+)/) > 0.9;
    },
  },
  DomainInvariantPLS: [{
    says: /The size of the penalty depends on the units of the spectra and of the response: 1 can mean nothing for absorbance, and 1000 something else for % than for mg\/g/,
    was: [/on the units of the spectra and of the response: 1.*?mg\/g\./, "on the units of the spectra, so 1 can mean nothing for absorbance."],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const [calibration, few] = [[0, 1], [2]].map((places) => cal.take(cal.ids.map((_, i) => i).filter((i) => places.includes(i % 4))));
      const predicted = async (unit, regularization) => (await (await pw.domainInvariantPls({ components: 4, regularization }).fit(new pw.Dataset({ ...calibration, y: calibration.y.map((v) => unit * v) }), few)).predict(cal)).values.map((v) => v / unit);
      const apart = async (regularization) => {
        const [a, b] = [await predicted(1, regularization), await predicted(10, regularization)];
        return a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0);
      };
      return (await apart(0)) < 1e-6 && (await apart(1000)) > 0.01;
    },
  }, {
    says: /regularization 0, which only gives each set its own mean: on the beer spectra that is nearly all of the gain.*predicts the calibration's mean content for their mean spectrum, and that difference becomes a bias of every prediction/s,
    was: [/and that difference becomes a bias of every prediction\./, "which it corrects."],
    shown: async () => {
      const text = await printed("DomainInvariantPLS", "beer");
      const [plain, zero, most] = [/PLS as it is: error (\S+)/, /regularization 0: error (\S+)/, /regularization 1000: error (\S+)/].map((what) => numberIn(text, what));
      const { cal } = setting(pw, all.beer);
      const [few, rest] = [true, false].map((low) => cal.select(cal.ids.filter((_, i) => cal.y[i] < 9 === low))); // new spectra of low content only
      const { values } = await (await pw.domainInvariantPls({ components: 4 }).fit(rest, few)).predict(few);
      const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
      return plain - zero > 0.9 * (plain - most) && Math.abs(mean(values) - mean(rest.y)) < 1e-6 && mean(rest.y) - mean(few.y) > 1;
    },
  }],
  SpectralRegistration: {
    says: /The bands are broad, as in NIR: other content or scatter then reads as a shift/,
    was: [/The bands are broad.*?reads as a shift\./, "The bands are narrow."],
    shown: async () => numberIn(await printed("SpectralRegistration", "beer"), /where there are none: typically (\S+) points/) > 0.3,
  },
  LoadingSpaceStandardization: {
    says: /The calibration samples can be measured over the temperatures of use: one model for all is simpler, needs no thermometer and can be as good\. The temperature is not measured, or not that of the sample: the example shows what an error of 5 degrees costs/,
    was: [/The calibration samples can be measured.*?as good\. /, ""],
    shown: async () => {
      const text = await printed("LoadingSpaceStandardization", "beer 1100-1328 nm");
      return numberIn(text, /too low, (\S+)/) > 5 * numberIn(text, /3 components: (\S+?);/);
    },
  },
  CanonicalCorrelationTransfer: {
    says: /the rest is lost, the noise but also a new substance, and with it most of the Q residual that should warn of it/,
    was: [/the rest is lost.*?warn of it\./, "the rest is noise."],
    shown: async () => (await leftOfNewBand(pw.canonicalCorrelationTransfer({ numComponents: 5 }))) < 0.1,
  },
  DirectStandardization: {
    says: /whatever they do not show is lost: noise, but also a new substance, and with it much of the Q residual that should warn of it/,
    was: [/so whatever they do not show.*?warn of it\./, "so the noise is lost."],
    shown: async () => (await leftOfNewBand(pw.directStandardization())) < 0.1,
  },
  SpectralSpaceTransform: {
    says: /the rest stays as measured, so that Q can still warn of a new substance/,
    was: [/the rest stays as measured.*?new substance\./, "the rest is lost."],
    shown: async () => (await leftOfNewBand(pw.spectralSpaceTransform())) > 0.9,
  },
  DynamicOrthogonalProjection: {
    says: /A lower error does not prove that the conditions changed: like OSC it also removes variation unrelated to the content/,
    was: [/A lower error does not prove.*?to the content\./, "A lower error proves that the conditions changed."],
    shown: async () => {
      // The same example where nothing has changed.
      const text = await printed("DynamicOrthogonalProjection", "beer", [/const second = \(rows\) => .*;/, "const second = (rows) => rows;"]);
      return numberIn(text, /2 directions: error (\S+)/) < 0.8 * numberIn(text, /without DOP: error (\S+)/);
    },
  },
  GLSW: {
    says: /Between two instruments it is often the largest part.*so take false.*false for "paired", true for "grouped"/,
    was: [/ Between two instruments it is often.*?\| \|.*?\|/, " | | true |"],
    shown: async () => {
      // An axis that is off by half a point: with the mean left in, GLSW does not help.
      const { cal, template } = setting(pw, all.beer);
      const moved = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => ((k + 1) % cal.cols ? v + 0.5 * (cal.X[k + 1] - v) : v)) });
      const shift = async (...filter) => {
        const [rows, there] = filter.length ? await Promise.all([after(cal, ...filter), pw.fitSteps(filter, cal).then((fitted) => fitted.transform(moved))]) : [cal, moved];
        const fitted = await template.fit(rows);
        const [a, b] = [await fitted.predict(rows), await fitted.predict(there)];
        return a.values.reduce((sum, v, i) => sum + Math.abs(b.values[i] - v), 0) / cal.rows;
      };
      const paired = (center) => pw.glsw({ alpha: 0.02, mode: "paired", center, xReference: cal, xExternal: moved });
      const without = await shift();
      return (await shift(paired(true))) > 0.8 * without && (await shift(paired(false))) < 0.25 * without;
    },
  },
  OPLEC: {
    says: /all positive prove nothing: on beer from 1100 to 1328 nm they are, and the error is 16 times as large/,
    was: [/ Path lengths that are all positive.*? without the step\./, ""],
    shown: async () => {
      const text = await printed("OPLEC", "beer 1100-1328 nm");
      return /, 0 of 40 of them/.test(text) && Math.round(numberIn(text, /with it (\S+)/) / numberIn(text, /without OPLEC (\d+\.\d+)/)) === 16;
    },
  },
  Transformer: {
    says: /A wrong option shows up only then in most of those functions too; pw\.snv\(\) and some others refuse it at once/,
    was: [/- Not when: .*/, "- Not when: You write a new script: pw.snv() and the like refuse a wrong name or option as soon as you make them. This one finds a wrong name or option only when the step is fitted."],
    shown: async () => {
      const made = (js) => {
        try {
          return Boolean(pw[js]({ windw: 3 })?.op);
        } catch (error) {
          return /windw/.test(error.message) ? false : null;
        }
      };
      const told = now.entries.filter(({ js, fields }) => fields.Stage === "preprocess" && typeof pw[js] === "function").map(({ js }) => made(js));
      return made("savgol") && made("snv") === false && told.filter((late) => late).length > told.filter((late) => late === false).length;
    },
  },
  BandNormalizer: {
    says: /as after SNV or in a derivative, gives huge values without meaning, and nothing warns you/,
    was: ["gives huge values without meaning, and nothing warns you", "cannot be divided by"],
    shown: async () => largest(await after(all.beer.role("calibration"), pw.snv(), pw.bandNormalize({ start: 1100, end: 1500 }))) > 1000,
  },
  PQN: {
    says: /Derivatives and SNV spectra give factors without meaning, and nothing warns you/,
    was: ["give factors without meaning, and nothing warns you", "cannot be used"],
    shown: async () => {
      const spectra = await after(all.beer.role("calibration"), pw.snv());
      return Math.min(...(await (await pw.fitSteps([pw.pqn()], spectra)).dilutionFactors(spectra))) > 100;
    },
  },
  AddNoise: {
    says: /1 when one count is one electron, else √gain, with the gain in counts per electron/,
    was: [/a factor before the square root.*?per electron \|/, "a factor, 1 for raw counts |"],
    shown: async () => {
      // Light of 4000 counts on a detector with 2 counts per electron: 2000 electrons, so an SD of 2 √2000 counts.
      const flat = rowsAs(Array.from({ length: 50 }, () => Array(200).fill(4000)));
      const noisy = await pw.augmentation.addNoise({ distribution: "poisson", scale: Math.SQRT2, seed: 1 }).fitTransform(flat);
      const sd = Math.sqrt(noisy.X.reduce((sum, v) => sum + (v - 4000) ** 2, 0) / noisy.X.length);
      return Math.abs(sd / (2 * Math.sqrt(2000)) - 1) < 0.03;
    },
  },
  estimateDetectorNoise: {
    says: /the gain comes out too low, or, when the read variance is fitted too, that one does, even below zero/,
    was: [/it counts as light: the gain.*?below zero/, "it counts as light and the gain comes out too low"],
    shown: async () => {
      const text = await printed("estimateDetectorNoise", "beer", ["groups: levels, readVariance: dark.readVariance }", "groups: levels }"], ["${without.gain.toFixed(2)}", "${without.gain.toFixed(2)}, read variance ${without.readVariance}"]);
      return Math.abs(numberIn(text, /left in: gain (\S+),/) - 2) < 0.15 && numberIn(text, /read variance (\S+)/) < 0 && numberIn(await printed("estimateDetectorNoise"), /left in: gain (\S+)/) < 1.7;
    },
  },
  ArPLS: {
    says: /With λ too large.*: lower λ\. On spectra with almost no noise it can do so at any λ.*use airPLS or AsLS/,
    was: [/With λ too large.*?use airPLS or AsLS there\./, "On very smooth spectra, or with λ too large for the bend of the background, the baseline can end far below the spectrum and leave most of it there: lower λ, or try airPLS."],
    shown: async () => {
      const points = Array.from({ length: 800 }, (_, j) => j);
      const peaks = points.map((j) => Math.exp(-(((j - 200) / 12) ** 2)) + 0.7 * Math.exp(-(((j - 500) / 18) ** 2)));
      const data = rowsAs([peaks.map((v, j) => v + 2 * ((2 * j) / 799 - 1) ** 2)]);
      const noisy = await pw.augmentation.addNoise({ scale: 0.01, seed: 1 }).fitTransform(data);
      const rest = async (rows, step) => Math.sqrt((await after(rows, step)).X.reduce((sum, v, j) => sum + (v - peaks[j]) ** 2, 0) / 800);
      const smooth = [];
      for (const lambda of [1e4, 1e5, 1e6, 1e7]) smooth.push(await rest(data, pw.arpls({ lambda })));
      return Math.min(...smooth) > 0.5 && (await rest(data, pw.airpls({ lambda: 1e5 }))) < 0.05 && (await rest(data, pw.asls({ lambda: 1e5, asymmetry: 0.01 }))) < 0.05 && (await rest(noisy, pw.arpls({ lambda: 1e5 }))) < 0.05 && (await rest(noisy, pw.arpls({ lambda: 1e10 }))) > 0.5;
    },
  },
  SplitConformalRegressor: {
    says: /\| groups \| [^|]*true for the batches of the data, or the name of another column of the samples \|/,
    was: ["the batches of the data, or the name of another column of the samples |", "the batches of the data, the name of another column of the samples, or a label for each sample |"],
    shown: async () => {
      const cal = all.beer.role("calibration");
      const scans = cal.withSamples([{ name: "SampleID", values: cal.ids.map((_, i) => `S${i >> 1}`) }]);
      const takes = async (groups) => {
        try {
          await pw.splitConformal(pw.pipeline(pw.pls({ components: 2 })), { groups }).fit(scans);
          return true;
        } catch (error) {
          return error.code === "INVALID_OPTION" ? false : null;
        }
      };
      return (await takes("SampleID")) && (await takes(scans.column("SampleID").values)) === false;
    },
  },
  PCA: {
    says: /In beer from 400 to 2250 nm, after SNV, the first holds 90 % of the variation, and its correlation with the extract is 0\.16/,
    was: ["its correlation with the extract is 0.16", "it follows the extract"],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const spectra = pw.preprocess(cal, [pw.snv()]);
      const model = await pw.pca({ numComponents: 2 }).fit(spectra);
      const { scores } = await model.transform(spectra);
      const mean = cal.y.reduce((sum, v) => sum + v, 0) / cal.rows;
      const [t, y] = [cal.y.map((_, i) => scores[2 * i]), cal.y.map((v) => v - mean)];
      const sum = (a, b) => a.reduce((total, v, i) => total + v * b[i], 0);
      return Math.round(100 * model.explainedVarianceRatio[0]) === 90 && Math.abs(sum(t, y) / Math.sqrt(sum(t, t) * sum(y, y))).toFixed(2) === "0.16";
    },
  },
  DModX: {
    says: /For new samples it puts the spectra in the same order as Q.*With 926 wavelengths it is 1\.04, and 15 of the 40 calibration samples of beer are above it \(SNV, 4 components\).*beyond in a script, look at T² and Q only/s,
    was: ["15 of the 40 calibration samples of beer are above it", "2 of the 40 calibration samples of beer are above it"],
    shown: async () => {
      const { cal, fresh, template } = setting(pw, all.beer);
      const fitted = await template.fit(cal);
      const [own, others] = [await fitted.diagnostics(), await fitted.diagnostics(fresh)];
      const order = (key) => others.rows.slice().sort((a, b) => a[key] - b[key]).map(({ id }) => id).join();
      return cal.cols === 926 && own.limits.dmodx.toFixed(2) === "1.04" && own.rows.filter(({ dmodxRatio }) => dmodxRatio > 1).length === 15 && order("q") === order("dmodx") && own.rows.some(({ dmodxRatio, beyond }) => dmodxRatio > 1 && !beyond);
    },
  },
  HotellingT2: {
    says: /the lower one for the samples of the model, the higher one for new samples.*with 20 scans of each of 10 batches, about 3 in 10 scans of new good batches lay beyond in a made-up test/s,
    was: ["about 3 in 10 scans", "about 1 in 20 scans"],
    shown: async () => {
      const share = async (batches, scans) => {
        let [count, of, ordered] = [0, 0, true];
        for (let k = 0; k < 20; k++) {
          const model = await pw.pipeline(pw.pls({ components: 4 })).fit(batchesOf(batches, scans, 2 * k + 1));
          const { rows, limits } = await model.diagnostics(batchesOf(100, 1, 2 * k + 2));
          ordered &&= limits.t2Calibration < limits.t2;
          count += rows.filter(({ t2Ratio }) => t2Ratio > 1).length;
          of += rows.length;
        }
        return ordered ? count / of : NaN;
      };
      const [together, apart] = [await share(10, 20), await share(200, 1)];
      return together > 0.25 && together < 0.35 && apart > 0.03 && apart < 0.07;
    },
  },
  latentDiagnostics: {
    says: /Of 40 beers left out, 15 are above that of Q with 4 components and 31 with 10; above the limit of the outlier plot, which lies higher, 7 with 4\./,
    was: ["lies higher, 7 with 4", "lies lower, 20 with 4"],
    shown: async () => {
      const { cal, template } = setting(pw, all.beer);
      let [below, count] = [0, 0];
      for (let part = 0; part < 5; part++) {
        const rows = (left) => cal.take([...cal.ids.keys()].filter((i) => (i % 5 === part) === left));
        const model = await template.fit(rows(false));
        const [plot, path] = [await model.diagnostics(rows(true)), await model.latentDiagnostics(rows(false))];
        if (path.qLimit.at(-1) < plot.limits.q) below++;
        count += plot.rows.filter(({ qRatio }) => qRatio > 1).length;
      }
      return below === 5 && count === 7;
    },
  },
  QResiduals: [{
    says: /a wavelength axis that moved far\..*A small shift of the axis hardly shows: 1 nm on beer spoiled all 20 test predictions, and Q flagged 3\. Guard the axis with a stable standard/s,
    was: [/ A small shift of the axis hardly shows:.*?stable standard; see challengeModel\./, ""],
    shown: async () => {
      const { cal, fresh, template, folds } = setting(pw, all.beer);
      const { rmse } = await pw.crossValidate(template, cal, folds);
      const model = await template.fit(cal);
      const before = (await model.predict(fresh)).values;
      const seen = async (steps) => {
        const at = (k) => k - (k % fresh.cols) + Math.min(fresh.cols - 1, (k % fresh.cols) + 1);
        const moved = new pw.Dataset({ ...fresh, X: fresh.X.map((v, k) => v + steps * (fresh.X[at(k)] - v)) });
        const after = (await model.predict(moved)).values;
        return [after.filter((v, i) => Math.abs(v - before[i]) > rmse).length, (await model.diagnostics(moved)).rows.filter(({ qRatio }) => qRatio > 1).length].join();
      };
      return (await seen(0.5)) === "20,3" && (await seen(1)) === "20,20";
    },
  }, {
    says: /On beer 7 of 40 samples that were left out did with 4 components, 18 with 7\./,
    was: ["18 with 7.", "2 with 7."],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const beyond = async (components) => {
        let count = 0;
        for (let part = 0; part < 5; part++) {
          const rows = (left) => cal.take(cal.ids.map((_, i) => i).filter((i) => (i % 5 === part) === left));
          const fitted = await pw.pipeline(pw.snv(), pw.pls({ components })).fit(rows(false));
          count += (await fitted.diagnostics(rows(true))).rows.filter(({ qRatio }) => qRatio > 1).length;
        }
        return count;
      };
      return (await beyond(4)) === 7 && (await beyond(7)) === 18;
    },
  }],
  spectralDistance: {
    says: /"correlation" when path length or packing changes size and offset; Euclidean distance after SNV gives the same order.*A small one lets directions that hold only noise decide; a large one comes close to Euclidean distance/s,
    was: ["Euclidean distance after SNV gives the same order", "Euclidean distance as measured gives the same order"],
    shown: async () => {
      const { cal } = setting(pw, all["beer 1100-1328 nm"]);
      const [set, first] = [0, 1].map((k) => cal.take(cal.ids.map((_, i) => i).filter((i) => i % 2 !== k)));
      const noisy = await pw.augmentation.addNoise({ scale: 0.0005, seed: 1 }).fitTransform(first);
      const snv = (rows) => pw.preprocess(rows, [pw.snv()]);
      const order = ({ distances }) => distances.map((row) => row.map((_, k) => k).sort((a, b) => row[a] - row[b]).join()).join("|");
      const apart = async (options) => order(await pw.spectralDistance(noisy, first, options));
      const found = async (regularization) => {
        const { distances } = await pw.spectralDistance(snv(noisy), snv(first), { method: "mahalanobis", calibration: snv(set), regularization });
        return distances.filter((row, i) => row.indexOf(Math.min(...row)) === i).length;
      };
      const euclidean = order(await pw.spectralDistance(snv(noisy), snv(first)));
      const wide = order(await pw.spectralDistance(snv(noisy), snv(first), { method: "mahalanobis", calibration: snv(set), regularization: 1e6 }));
      return (await apart({ method: "correlation" })) === euclidean && (await apart({})) !== euclidean && wide === euclidean && (await found(1e-6)) < (await found(0.01));
    },
  },
  scoreEllipse: {
    says: /it can lie inside this ellipse and far out in the next two components.*made from 20 scans of each of 10 batches, it left out about twice as many good new ones as it says, in a made-up test/s,
    was: ["about twice as many good new ones as it says", "no more good new ones than it says"],
    shown: async () => {
      const share = async (batches, scans) => {
        let count = 0;
        for (let k = 0; k < 20; k++) {
          const [old, later] = [batchesOf(batches, scans, 2 * k + 1), batchesOf(100, 1, 2 * k + 2)];
          const model = await pw.pca({ numComponents: 2 }).fit(old);
          const [scores, points] = [await model.transform(old), await model.transform(later)].map(({ scores: X }) => ({ X, rows: X.length / 2, cols: 2 }));
          count += (await pw.scoreEllipse(scores, { points })).outside.filter(Boolean).length;
        }
        return count / 2000;
      };
      const [together, apart] = [await share(10, 20), await share(200, 1)];
      return together > 0.08 && together < 0.12 && apart > 0.03 && apart < 0.06;
    },
  },
  kernelTwoSampleTest: {
    says: /for a shift of one point, which moves the predictions by 2\.6 times the RMSECV.*another range of content is enough\. Name the sample of each scan in the two lists of specimens, or p is small though nothing changed/s,
    was: ["or p is small though nothing changed", "or p is a little too high"],
    shown: async () => {
      const { cal, template, folds } = setting(pw, all.beer);
      const fitted = await template.fit(cal);
      const moved = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => ((k + 1) % cal.cols ? cal.X[k + 1] : v)) });
      const [before, after] = [await fitted.predict(cal), await fitted.predict(moved)];
      const change = Math.sqrt(before.values.reduce((sum, v, i) => sum + (v - after.values[i]) ** 2, 0) / cal.rows);
      const window = pw.preprocess(all["beer 1100-1328 nm"].role("calibration"), [pw.snv()]);
      const byContent = window.ids.map((_, i) => i).sort((a, b) => window.y[a] - window.y[b]);
      const content = await pw.kernelTwoSampleTest(window.take(byContent.slice(0, 20)), window.take(byContent.slice(20)), { numPermutations: 199 });
      const small = [0, 0]; // p of 0.05 or less among 40 comparisons of batches of one kind: by scans, by batches
      for (let k = 0; k < 40; k++) {
        const [a, b] = [batchesOf(8, 5, 2 * k + 1), batchesOf(8, 5, 2 * k + 2)];
        for (const [j, names] of [{}, { referenceSpecimenIds: a.groups.map((name) => `old ${name}`), newSpecimenIds: b.groups }].entries()) small[j] += (await pw.kernelTwoSampleTest(a, b, { numPermutations: 99, ...names })).pValue <= 0.05;
      }
      return (change / (await pw.crossValidate(template, cal, folds)).rmse).toFixed(1) === "2.6" && content.pValue <= 0.005 && small[0] > 30 && small[1] < 7;
    },
  },
  EPO: {
    says: /then change the prediction much less/,
    was: ["change the prediction much less", "give the same prediction"],
    shown: async () => {
      const [without, left] = [...(await printed("EPO")).matchAll(/move a prediction by (\S+);/g)].map(([, v]) => Number(v));
      return left > 0.01 && left < without / 3;
    },
  },
};
/** What is wrong with the sentences of SAYS; `text` gives the block of an entry. */
const SAID = Object.entries(SAYS).flatMap(([name, said]) => [said].flat().map((one) => ({ name, ...one })));
const saidFaults = (block, list = SAID) => list.filter(({ name, says }) => !says.test(block(name))).map(({ name, says }) => `${name} does not say ${says}`);
/** The text of one entry in the sources. */
function blockOf(texts, name) {
  const { file } = now.entries.find((entry) => entry.name === name);
  const start = texts[file].indexOf(`## ${name}\n`);
  const end = texts[file].indexOf("\n## ", start + 1);
  return texts[file].slice(start, end < 0 ? undefined : end);
}

// ------------------------------------------------------------------- run it

const [only] = process.argv.slice(2);
const examples = withExample(now);
if (only === "--time") {
  const large = { response: synthetic(pw, { rows: 786, cols: 2729, batches: 6, test: 60 }), classes: synthetic(pw, { rows: 786, cols: 2729, classes: 3, test: 60 }) };
  for (const entry of examples) {
    const { ms, error } = await run(pw, entry.code, setting(pw, large[/\bclasses\b/.test(entry.fields.Needs) ? "classes" : "response"]));
    const seconds = ms / 1000;
    if (error || (seconds > 5 && !entry.seconds)) failures++;
    const long = seconds > 5 && !entry.seconds;
    console.log(`${error || long ? "FAIL" : "ok  "} ${entry.name}: ${error ? error.message : `${seconds.toFixed(1)} s`}${entry.seconds ? ` (written: ${entry.seconds} s)` : ""}${long ? `; its entry needs the line "- Time: ${Math.round(seconds)} s"` : ""}`);
  }
  process.exit(failures ? 1 : 0);
}
if (only) {
  const mine = now.faults.filter((fault) => fault.includes(`, ${only}: `));
  if (mine.length) console.log(mine.join("\n"));
  const entry = examples.find(({ name }) => name === only);
  if (!entry) console.log(`${only}: ${now.entries.some(({ name }) => name === only) ? "no example yet" : "no such entry"}`);
  else {
    for (const fault of wordFaults(entry)) console.log(`FAIL ${fault}`);
    const { faults } = await studyFaults(entry, console.log);
    const onDesigns = await designFaults(entry, inBatches);
    for (const fault of onDesigns.faults) console.log(`FAIL ${fault}`);
    if (!onDesigns.faults.length) console.log(`ok   ${onDesigns.runs} runs on the page's designs of cross-validation, with batches kept whole`);
    failures += faults.length + onDesigns.faults.length + wordFaults(entry).length;
  }
  process.exit(failures || mine.length || !entry ? 1 : 0);
}

check(`the sources give a whole Library (${now.entries.length} entries, ${now.entries.filter((e) => e.written).length} written)`, now.faults);
const committed = Object.fromEntries(["list", "data"].map((file) => {
  try {
    return [file, read(BUILT[file])];
  } catch {
    return [file, null];
  }
}));
check("the built files are those of the sources, the engine and docs/PORTING.md, byte for byte", staleFaults(now, committed));
check(`the ${Object.values(listing.missing).flat().length} entries that are not written yet are those of the list, which only shrinks`, missingFaults(now, listing));

const source = sourceFaults(now);
check(`${source.same} defaults are those of PATworks' source (${Object.keys(DIFFERS).length} are known to differ)`, source.faults);

const values = { choices: 0, limits: 0, faults: [] };
for (const entry of now.entries) {
  const { o = [] } = JSON.parse(now.data).e[entry.name];
  if (!entry.js) continue;
  const found = await valueFaults(entry.name, entry.js, entry.code ?? CALLS[entry.js], o, /\bclasses\b/.test(entry.fields.Needs) ? ctx.small.classes : ctx.small.other);
  values.choices += found.choices;
  values.limits += found.limits;
  values.faults.push(...found.faults);
}
check(`${values.choices} options take each of their choices and no other word; ${values.limits} take their lowest value and none below`, values.faults);

const total = async (of, ...more) => {
  const sum = { runs: 0, shown: 0, faults: [] };
  for (const entry of examples) {
    const { runs = 0, shown = 0, faults } = await of(entry, ...more);
    sum.runs += runs;
    sum.shown += shown;
    sum.faults.push(...faults);
  }
  return sum;
};
const behaviour = await total((entry) => behaviourFaults(entry, quick(entry)));
check(`${behaviour.shown} written defaults and options that need another one: the default does what leaving it out does, another value does not (${Object.keys(NOT_SHOWN).length} cannot be shown)`, behaviour.faults);
check(`${examples.length} examples use no study, file, network or folds of their own`, examples.flatMap((entry) => wordFaults(entry).map((what) => `${entry.name}: ${what}`)));
check(`the advice fits the drawer: at most ${MOST_WORDS} words in "Use it when" and in "Not when"`, now.entries.flatMap(lengthFaults));
check('the words of "Also called" stand apart, with commas', now.entries.flatMap(commaFaults));
const notShown = [];
for (const { name, says, shown } of SAID) if (!(await shown())) notShown.push(`${name}: the engine does not do what ${says} says`);
check(`${Object.keys(SAYS).length} entries say what a run of the engine shows, in ${SAID.length} places`, [...saidFaults((name) => blockOf(sources, name)), ...notShown]);
const onStudies = await total((entry) => studyFaults(entry));
check(`${examples.length} examples on ${Object.keys(all).length} studies: ${onStudies.runs - onStudies.faults.length} of ${onStudies.runs} runs print what they say`, onStudies.faults);
const onDesigns = await total(designFaults, inBatches);
check(`... on the designs of cross-validation the page writes, and with whole batches of ${Object.keys(FEW).length} other sizes: ${onDesigns.runs} runs, each cross-validation with the folds on screen, each draw told of the batches`, onDesigns.faults);
check("... and the half that judges PACLS does not choose its shapes", await judgedFaults(examples.find(({ name }) => name === "PACLS")));
check("... and the other half does, whatever the folds on screen", await chosenFaults(examples.find(({ name }) => name === "PACLS")));
const onModels = await total(modelFaults, instrument);
check(`... with the models they say they take, and no other: ${onModels.runs} runs`, onModels.faults);
{
  // The example and crossValidate are the same calculation.
  const given = setting(pw, all.beer);
  const { calls } = await runWith(pw, examples.find(({ name }) => name === "permutationTest").code, given, "permutationTest", {});
  const { rmse } = await pw.crossValidate(given.template, given.cal, given.folds);
  check("the permutation test starts from the RMSECV of crossValidate on the same folds, to the last bit", calls[0].result.observedStatistic === rmse ? [] : [`${calls[0].result.observedStatistic} and ${rmse}`]);
}

// ---------------------------------------------------------- deliberate faults

/** The sources with a text of one entry replaced; throws when it is not there, so that no fault is planted in nothing. */
function spoilt(name, from, to) {
  const { file } = now.entries.find((entry) => entry.name === name);
  const block = blockOf(sources, name);
  const changed = block.replace(from, () => to);
  if (changed === block) throw new Error(`${name} does not hold ${from}`);
  return { ...sources, [file]: sources[file].replace(block, () => changed) };
}
const building = async (name, from, to, context = ctx) => build(spoilt(name, from, to), context, { only: [name] });
/** An entry with an example, from spoilt sources. */
const entryFrom = async (...change) => withExample(await building(...change)).find(({ name }) => name === change[0]);
const beer = setting(pw, all.beer);
const deaf = (f) => (template, cal, { numResamples, sampleFraction, groups, thresholdZ, seed } = {}) => f(template, cal, { numResamples, sampleFraction, groups, thresholdZ, seed });
/** The faults of an example with a change, on the page's designs and with whole batches of every size. */
const onBatches = async (...change) => (await designFaults(await entryFrom(...change), inBatches)).faults;
/** An example of a search inside a cross-validation, for which no entry is written yet. */
const nested = (inner) => ({ name: "a nested search", fields: { Stage: "validate" }, code: `await pw.nestedValidate((train, inner) => pw.gridSearch(({ components }) => pw.pipeline(pw.snv(), pw.pls({ components })), { components: [1, 2] }, train, ${inner}), cal, folds);` });
const nestedFaults = async (inner) => {
  const given = setting(pw, inBatches.response, { folds: { method: "groups" }, whole: true });
  const done = await runSeen(pw, nested(inner).code, given);
  if (done.error) throw done.error;
  return callFaults(nested(inner), given, done);
};
check("a search inside a cross-validation that hands on the folds it is given is no fault", await nestedFaults("inner"));
/** What is typed into the search -> the methods of which one must be among the first three. */
const queries = Object.entries(JSON.parse(read("tools/fixtures/library_queries.json")));
const searchFaults = (list) => {
  const search = searchOf(list);
  return queries.filter(([typed, wanted]) => !search(typed).found.slice(0, 3).some(({ n }) => wanted.includes(n))).map(([typed, wanted]) => `"${typed}" finds ${search(typed).found.slice(0, 3).map(({ n }) => n).join(", ") || "nothing"} first, not ${wanted.join(" or ")}`);
};
check(`the search of the page finds what is meant among the first three, for ${queries.length} searches`, searchFaults(JSON.parse(now.list)));

const planted = {
  "a list without search words": async () => searchFaults({ ...JSON.parse(now.list), e: JSON.parse(now.list).e.map((entry) => ({ ...entry, q: "" })) }),
  "an option that does not exist": async () => (await building("permutationTest", "| numPermutations |", "| numPermutation |")).faults,
  "an option left out of the table": async () => (await building("MCR", /\| closure \|.*\n/, "")).faults,
  "a default that is not PATworks'": async () => sourceFaults(await building("mccvOutlierMap", "| 3 | 3 |", "| 4 | 3 |"), "mccvOutlierMap").faults,
  "a default the engine does not have": async () => (await behaviourFaults(await entryFrom("mccvOutlierMap", "| 250 | 250 |", "| 200 | 250 |"), beer)).faults,
  "a default typed where the engine prints it": async () => (await building("MCR", "| numStarts | Random starts; the best is kept | | |", "| numStarts | Random starts; the best is kept | | 1 |")).faults,
  "an option that needs another one than it says": async () => (await behaviourFaults(await entryFrom("MCR", "(only with closure: true)", "(only with closure: false)"), beer)).faults,
  "a status typed by hand": async () => (await building("SIMCA", "- Stage: model", "- Stage: model\n- Status: ported")).faults,
  "evidence that leads nowhere": async () => (await building("limitOfDetection", "uncertainty_patworks.json#lod", "uncertainty_patworks.json#lot")).faults,
  "evidence in what a check leaves out": async () => (await building("PiecewiseDirectStandardization", /transfer_patworks\.json#\S+/, "transfer_patworks.json#skipped[adaptation_DirectStandardization_identity]")).faults,
  "a property no check script has": async () => (await building("design", /doe_patworks\.json#design/, "check_doe.mjs[a line that is not there] nothing")).faults,
  "a place the page does not have": async () => (await building("permutationTest", "- On the page: check-perm", "- On the page: check-perms")).faults,
  "a script's name that is no function": async () => (await building("SplitConformalRegressor", "- Script name: splitConformal", "- Script name: splitConformals")).faults,
  "a method without an entry": async () => (await build({ ...sources, monitoring: sources.monitoring.replace("## variogram\n", "## variograms\n") }, ctx, { only: [] })).faults,
  "a function that ignores what it does not know": async () => (await building("mccvOutlierMap", "- Title: ", "- Title: The ", { ...ctx, facts: new Map(), pw: { ...pw, mccvOutlierMap: deaf(pw.mccvOutlierMap) } })).faults,
  "a choice the engine refuses": async () => (await valueFaults("SIMCA", "simca", null, [{ n: "rule", c: ["both", "Q2"] }], beer)).faults,
  "a lowest value the engine refuses": async () => (await valueFaults("SIMCA", "simca", null, [{ n: "components", low: [0, false] }], beer)).faults,
  "an example that reads the test rows": async () => wordFaults(await entryFrom("ResidualControlChart", "= Math.floor(residuals.length / 2);", '= Math.floor(residuals.length / 2), later = data.role("test");')),
  "folds of its own": async () => wordFaults(await entryFrom("ResidualControlChart", "crossValidate(template, cal, folds)", "crossValidate(template, cal, { folds: 5 })")),
  "folds of its own beside the word `folds`": async () => onBatches("permutationTest", "cv: folds, numPermutations: 99, groups: batches });", "cv: { folds: 5 }, numPermutations: 99, groups: batches });\nfolds;"),
  "folds of its own inside another cross-validation": async () => nestedFaults("{ folds: 3 }"),
  "batches forgotten in the outlier map": async () => onBatches("mccvOutlierMap", "{ groups, sampleFraction", "{ sampleFraction"),
  "one batch left out of each split of the outlier map": async () => onBatches("mccvOutlierMap", "Math.min(0.8, 1 - 2 / units)", "0.8"),
  "an outlier map with samples that are never judged": async () => onBatches("mccvOutlierMap", "map.rows.every((r) => r.testCount > 1 && r.errorSD > 1e-9 * r.meanAbsError)", "true"),
  "a large batch that always meets the same model": async () => onBatches("mccvOutlierMap", " && r.errorSD > 1e-9 * r.meanAbsError", ""),
  "a permutation test that follows the folds, not the page": async () => onBatches("permutationTest", "const batches = sizes", "const batches = whole && sizes"),
  "batches shuffled apart without a word where the folds split them": async () => onBatches("permutationTest", "if (sizes.length > 1 && !batches)", "if (whole && !batches)"),
  "whole batches set aside that the model cannot do without": async () => onBatches("SplitConformalRegressor", /\.catch\(\(error\) => .*?\); \/\//, "; //"),
  "more components than there are samples without the largest batch": async () => onBatches("GroupCenter", "Math.min(3, cal.rows - largest)", "3"),
  "more components than the smallest training set has rows": async () => onBatches("CARSSelector", "Math.min(3, full.rmsecv.length)", "3"),
  "batches forgotten in the permutation test": async () => onBatches("permutationTest", ", groups: batches", ""),
  "batches forgotten in the intervals": async () => onBatches("SplitConformalRegressor", "calibrationFraction, groups }", "calibrationFraction }"),
  "batches forgotten in a selection": async () => onBatches("CARSSelector", "{ numComponents: 3, groupField: byBatch ? cal.groupName : \"\" }", "{ numComponents: 3 }"),
  "batches of another column": async () => onBatches("mccvOutlierMap", "{ groups, sampleFraction", "{ groups: groups && cal.ids.map((_, i) => String(i >> 2)), sampleFraction"),
  "batches of unequal size shuffled whole": async () => onBatches("permutationTest", " && new Set(sizes).size === 1", ""),
  "too few batches shuffled whole": async () => onBatches("permutationTest", "sizes.length >= 7", "sizes.length >= 2"),
  "enough batches not shuffled whole": async () => onBatches("permutationTest", "sizes.length >= 7", "sizes.length >= 8"),
  "too few batches for the outlier map": async () => onBatches("mccvOutlierMap", "whole && batches >= 4 ?", "whole ?"),
  "too few batches for a selection": async () => onBatches("CARSSelector", /whole && training\.every\(.*?\) > 1\)|whole && training\.every\(.*\.size > 1\)/, "whole"),
  "a selection that keeps one wavelength": async () => onBatches("CARSSelector", ".catch(() => ((components = 1), chosen()))", ""),
  "single samples taken without a word": async () => onBatches("mccvOutlierMap", "drawn one by one: ", "drawn: "),
  "an option that works only with another one": async () => (await behaviourFaults(await entryFrom("limitOfDetection", "alpha (only with multiplier: null)", "alpha"), beer)).faults,
  "the same, repeated in the result under another name": async () => (await behaviourFaults(await entryFrom("design", 'numStarts (only with family: "d-optimal")', "numStarts"), beer)).faults,
  "the name of a work package": async () => (await build(sources, { ...ctx, rows: ctx.rows.map((row) => (row.title === "PredictionGateway" ? { ...row, note: "see package A10" } : row)) }, { only: [] })).faults,
  "components of two models left unsaid": async () => (await studyFaults(await entryFrom("CARSSelector", " with ${three}, at best", ", at best"))).faults,
  "a permutation test silent about its number of components": async () => (await studyFaults(await entryFrom("permutationTest", /print\("Every shuffle keeps.*\n/, ""))).faults,
  "an example that prints something else": async () => (await studyFaults(await entryFrom("ResidualControlChart", "print(`first alarm", "print(`first alert"))).faults,
  "an example that stops": async () => (await studyFaults(await entryFrom("PiecewiseDirectStandardization", "cal.ids.filter((_, i) => i % 4 === 0)", "cal.ids.filter((_, i) => i % 4 === 9)"))).faults,
  "a plot with a gap": async () => (await studyFaults(await entryFrom("SNIPBaseline", "ys: [row(cal.X)", "ys: [row(cal.X).slice(1)"))).faults,
  "a model it cannot take": async () => (await modelFaults(await entryFrom("limitOfDetection", "- Model: pls, pcr", "- Model: pls, pcr, huberPls"), instrument)).faults,
  "a model it leaves out": async () => (await modelFaults(await entryFrom("limitOfDetection", "- Model: pls, pcr", "- Model: pls"), instrument)).faults,
  "a need it does not name": async () => (await studyFaults(await entryFrom("GroupCenter", "- Needs: batches, response", "- Needs: response"))).faults,
  "built files that are older than a source": async () => staleFaults(await build({ ...sources, studies: sources.studies.replace("MCR-ALS", "MCR") }, ctx), committed),
  "too many words for the drawer": async () => (await building("removeCosmicRays", "- Not when: ", `- Not when: ${"One more word. ".repeat(20)}`)).entries.flatMap(lengthFaults),
  "a line of code too long for the drawer": async () => wordFaults(await entryFrom("estimateDetectorNoise", 'const about = { name: "made up", axis', `const about = { name: "${"made up ".repeat(30)}", axis`)),
  "a window of three points whatever the study": async () => wordFaults(await entryFrom("ColumnTransformer", "2 * Math.max(1, Math.round(cal.cols / 40)) + 1", "3")),
  "a loop that carries nothing": async () => wordFaults(await entryFrom("AddNoise", '[name, copies] of [["no copies", 0], ["3 copies of each", 3]]', '[name, copies, steps] of [["no copies", 0, []], ["3 copies of each", 3, []]]')),
  "copies among the spectra that judge": async () => onBatches("Augmenter", /const best = .*/, "const best = ({ rmsecv }) => Math.min(...rmsecv).toFixed(4);"),
  "half of the samples that splits a batch": async () => onBatches("OSC", "whole ? cal.groups : cal.ids", "cal.ids"),
  "the correlation of two samples": async () => onBatches("OSC", 'return "unknown"', "return (0 / 0).toFixed(3)"),
  "scans of two samples counted as many": async () => onBatches("OSC", "whole ? rows.groups : rows.ids", "rows.ids"),
  "a bias judged by scans, not by batches": async () => onBatches("correctBias", "whole ? rows.groups : rows.ids);", "rows.ids);"),
  "new samples counted by their scans": async () => onBatches("DynamicOrthogonalProjection", "whole ? rows.groups : rows.ids", "rows.ids"),
  "six samples divided by four": async () => (await studyFaults(await entryFrom("BiasCorrectedRegressor", "turn.length >= 8", "turn.length >= 6"))).faults,
  "six samples divided by four, one spectrum for di-PLS": async () => (await studyFaults(await entryFrom("DomainInvariantPLS", "turn.length >= 8", "turn.length >= 6"))).faults,
  "the chance limit of two samples": async () => (await studyFaults(await entryFrom("correctBias", 'n < 3 ? "unknown, fewer than 3"', 'n < 2 ? "unknown, fewer than 3"'))).faults,
  "a single spectrum measured on both instruments (CCA)": async () => onBatches("CanonicalCorrelationTransfer", "here.rows < 3 || !others.rows", "!others.rows"),
  "a single spectrum measured on both instruments (TOP)": async () => onBatches("TransferOrthogonalProjection", "here.rows < 3 || !others.rows", "!others.rows"),
  "a temperature design of a single spectrum": async () => onBatches("LoadingSpaceStandardization", "few.rows < 3 || !others.rows", "!others.rows"),
  ...Object.fromEntries([["CanonicalCorrelationTransfer", "here.rows < 3 || !others.rows", "here.rows < 3"], ["TransferOrthogonalProjection", "here.rows < 3 || !others.rows", "here.rows < 3"], ["LoadingSpaceStandardization", "few.rows < 3 || !others.rows", "few.rows < 3"], ...["PACLS", "SBC"].map((name) => [name, "new Set(unit).size < 2", "new Set(unit).size < 1"])].map((change) => [`a single batch kept whole in the example of ${change[0]}`, async () => onBatches(...change)])),
  "a shift that leaves too few of 6 channels": async () => (await studyFaults(await entryFrom("SpectralRegistration", ".find((shift) => left(shift) >= 3)", ".find((shift) => shift <= ((cal.cols - 3) / 2) * step)"))).faults,
  "shapes chosen with the reference values that judge": async () => judgedFaults(await entryFrom("PACLS", "await errors(half, { foldIds: own }, own)", "await errors(cal, folds, Array.from(foldIds))")),
  "shapes chosen with the folds on screen": async () => chosenFaults(await entryFrom("PACLS", /const own = parts[^]*?const best = .*/, "const own = mine.map((i) => foldIds[i]);\nconst found = await errors(half, { foldIds: own }, own);\nconst best = Math.max(0, found.indexOf(Math.min(...found)));")),
  "shapes chosen in folds that split a batch": async () => onBatches("PACLS", "indexOf(part) % 5", "indexOf(part) * 0 + 1).map((_, i) => i % 2"),
  "one batch divided without a word to choose the shapes": async () => onBatches("PACLS", /  print\("one half is a single batch.*\n/, ""),
  "scans of the same batches named as other batches (correctBias)": async () => onBatches("correctBias", "return whole && !enough ?", "return false ?"),
  "scans of the same batches named as other batches (DOP)": async () => onBatches("DynamicOrthogonalProjection", "return whole && !enough ?", "return false ?"),
  "a slope of a model made from scans of one sample": async () => onBatches("correctBias", 'flat ? "unknown" : await corrected(true)', "await corrected(true)"),
  "a slope behind a model made from scans of one sample": async () => onBatches("BiasCorrectedRegressor", "flat ? [false] : [false, true]", "[false, true]"),
  "search words that run together": async () => (await building("variogram", /- Also called: .*/, "- Also called: sampling interval time")).entries.flatMap(commaFaults),
  "the derivative of one channel, which is 0": async () => (await studyFaults(await entryFrom("ColumnTransformer", "middle === last;", "false;"))).faults,
  "a study with a single batch": async () => (await studyFaults(await entryFrom("GroupCenter", "if (batches.length < 2) print", "if (batches.length < 1) print"))).faults,
  "a mean difference between two instruments that stays": async () => (await studyFaults(await entryFrom("GLSW", "center: false, xReference", "center: true, xReference"))).faults,
  "spectra in counts read as absorbances": async () => (await studyFaults(await entryFrom("IntensityConverter", "const spectra = most > 10", "const spectra = most < 0"))).faults,
  "a polynomial of degree 5 on 5 channels": async () => (await studyFaults(await entryFrom("IModPolyBaseline", "Math.min(order, cal.cols - 2)", "order"))).faults,
  "a window of one point on 3 channels": async () => (await studyFaults(await entryFrom("SIMCADerivative", "Math.max(3, ", "Math.max(1, "))).faults,
  "a band wider than 3 channels": async () => (await studyFaults(await entryFrom("SpectralBandFeatures", "Math.min(2, Math.floor((cal.cols - 1) / 2))", "2"))).faults,
  "three species in 3 channels": async () => (await studyFaults(await entryFrom("OPLEC", "Math.min(3, cal.cols - 1, training - 1)", "3"))).faults,
  "three components in 3 channels after SNV": async () => (await studyFaults(await entryFrom("OPLSFilter", "Math.min(2, cal.cols - 2)", "2"))).faults,
  "four levels of 3 channels": async () => (await studyFaults(await entryFrom("FeatureModeScaler", "Math.min(4, cal.cols)", "4"))).faults,
  "an SNV of a single channel": async () => (await studyFaults(await entryFrom("ColumnTransformer", '["bands", "passthrough"', '["bands", pw.snv()'))).faults.filter((fault) => fault.includes("24x3")),
  "a gain that misses what the detector was made with": async () => (await studyFaults(await entryFrom("estimateDetectorNoise", "scale: 1, seed: 10", "scale: 1, seed: 1"))).faults,
  ...Object.fromEntries(SAID.map((one, k) => [`${one.name} saying what it said before (${k + 1})`, async () => saidFaults((entry) => blockOf(spoilt(one.name, ...one.was), entry), [one])])),
  "two kinds divided by odd and even rows": async () => (await studyFaults(await entryFrom("detectionPerformance", "[true, false].map((kind) => [...new Set(unit)].filter((name) => found.has(name) === kind))", "[[...new Set(unit)]]"))).faults.filter((fault) => fault.includes("in turn")),
  "one sample of a kind divided into two halves": async () => (await studyFaults(await entryFrom("detectionPerformance", "if (!both(cohort)) print", "if (!cohort.length) print"))).faults,
  "a threshold printed as Infinity": async () => (await studyFaults(await entryFrom("detectionPerformance", /\$\{Number\.isFinite\(threshold\) \? .*? : "no threshold does that and finds one"\}/, "threshold ${threshold.toFixed(3)}"))).faults,
  "one page saved under two names": async () => (await studyFaults(await entryFrom("writeValidationReport", 'const parts = written["files"];', 'const parts = { "report.html": written.html, ...written["files"] };'))).faults,
  ...Object.fromEntries(["pairedModelComparison", "bootstrapPCA", "bootstrapPLS", "writeValidationReport", "kernelTwoSampleTest"].map((name) => [`no word that the folds divide batches in ${name}`, async () => onBatches(name, /\n *if \(!whole && new Set\(cal\.groups\)\.size > 1\) print\(.*/, "")])),
  "the same in detectionPerformance": async () => onBatches("detectionPerformance", "!byBatch && new Set(cal.groups).size > 1", "whole && !byBatch"),
  "steps of a shift that are too wide": async () => (await studyFaults(await entryFrom("challengeModel", "-0.1, -0.05, -0.02, 0, 0.02, 0.05, 0.1,", "0,"))).faults.filter((fault) => /on beer:/.test(fault)),
  "an option the function's refusal does not name, left out of the table": async () => (await building("imputedCrossValidate", /\| imputer \|.*\n/, "")).faults,
  "an entry that loses its advice": async () => missingFaults({ entries: now.entries.map((entry) => (entry.name === "MCR" ? { ...entry, written: false } : entry)) }, listing),
  "a longer list of missing entries": async () => missingFaults({ entries: now.entries.map((entry) => (entry.name === "MCR" ? { ...entry, written: false } : entry)) }, { ...listing, missing: { ...listing.missing, studies: [...(listing.missing.studies ?? []), "MCR"] } }),
};
for (const [what, find] of Object.entries(planted)) {
  const found = await find();
  check(`caught: ${what}${found.length ? ` (${found[0].slice(0, 110)})` : ""}`, found.length ? [] : ["it was not found"]);
}

if (failures) {
  console.error(`${failures} check(s) failed. docs/library/README.md says how an entry is written; after a change run node tools/build_library.mjs.`);
  process.exit(1);
}
console.log("Library checks passed.");
process.exit(0);

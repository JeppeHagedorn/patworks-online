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
//     numbers written below;
//   - what it calls is watched: each cross-validation is given the design on
//     screen, and with batches kept whole each function that can keep them
//     together is told to, or the example says why not;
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

/** Everything an example gave: what it printed, listed and drew, and what the call it is about gave back. Numbers to the last bit; no addresses in the engine's memory. */
function outcome(done) {
  const seen = new Set();
  // (what a result repeats of its options, as a step or a template does, says nothing of what they do)
  return JSON.stringify([done.text, done.tables, done.plots, done.calls.map(({ result }) => (result?.op ? null : result))], (key, value) => {
    if (/ptr|handle|^_|^options$/.test(key) || typeof value === "function") return undefined;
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
  if (d && typeof d === "object" && !Array.isArray(d)) return Object.entries(d).filter(([, value]) => typeof value === "number").map(([key, value]) => ({ ...d, [key]: value - 1 }));
  return [];
}
/** Written defaults no call can show, each with the reason. PATworks' source stands for them. */
const NOT_SHOWN = {
  "design.mixtureDegree": "needs factors that are parts of a mixture",
  "permutationTest.direction": "of an error only a low score is good: minimize is what auto finds, and maximize is refused",
  "design.maxCandidates": "a limit on the size of a list, which no small study reaches",
};
/** What else an option needs before it can be shown, beside its "only with". */
const SHOWN_WITH = { "design.numStarts": { numRuns: 14 }, "design.avoidDuplicates": { numRuns: 14 } };
/** A script that shows a default where the example cannot: it calls the function twice, and the options of the second call are refused with the default. */
const SHOWN_BY = { "estimateDetectorNoise.method": "await pw.estimateDetectorNoise(cal);" };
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
  return faults;
}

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
  return faults;
}

/** What the design measured on beer, SNV and 4 components: the numbers an example must print there, at the printed digits. */
const ON_BEER = {
  CARSSelector: ["kept 6 of 926", "RMSECV 0.4789 with 2 components; full spectrum 1.3014 with 3, at best 1.0892 with 7"],
  SplitConformalRegressor: ["+- 2.542 at 90 % coverage"],
  SIMCA: ["8 of 40 in the right class only"],
  permutationTest: ["observed RMSECV 1.1864, p = 0.010", "choosing it again in every shuffle is the honest test"],
  limitOfDetection: ["detection limit 3.076 to 4.321"],
  mccvOutlierMap: ["9 of 40 samples stand out"],
  design: ["18 runs, 10 effects"],
};

const all = studies(pw);
/** Beer without its references: for what says it needs none. */
all["beer without references"] = asNew(pw, all.beer);
/** Every study an entry fits, as [name, study]: one for an entry that uses none of the study. */
const studiesFor = (entry, given = (study) => setting(pw, study)) => {
  const fitting = Object.entries(all).filter(([, study]) => fits(entry, given(study)));
  return /\b(?:cal|fresh|template)\b/.test(bare(entry.code)) ? fitting : fitting.slice(0, 1);
};

/** Run an entry's example on every study it fits. Returns { runs, faults }. */
async function studyFaults(entry, told = null) {
  const faults = [];
  const fitting = studiesFor(entry);
  if (!fitting.length) faults.push(`${entry.name}: it fits none of the studies`);
  for (const [name, study] of fitting) {
    const done = await run(pw, entry.code, setting(pw, study));
    const wrong = runFaults(entry, done);
    if (study === all.beer || (entry.name === "SIMCA" && study === all["beer classes"])) for (const text of ON_BEER[entry.name] ?? []) if (!done.text.includes(text)) wrong.push(`on beer it prints not "${text}", but: ${done.text}`);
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
    "at random": [{ method: "kfold", folds: 5, seed: 7201 }, false],
    "one at a time": [{ method: "loo" }, false],
  };
}

/**
 * Examples on each of those designs, and on studies with few batches, or of
 * unequal size, that are kept whole; with what they call. One that uses
 * neither the design nor `whole` nor the batches runs once, with batches kept
 * whole.
 * Returns { runs, faults }.
 */
async function designFaults(entry, inBatches) {
  const faults = [];
  let runs = 0;
  if (!/\b(?:cal|fresh|template)\b/.test(bare(entry.code))) return { runs, faults };
  const uses = /(?<![.\w$])(?:folds|whole|cal\.groups)(?![\w$:])/.test(bare(entry.code));
  const kind = /\bclasses\b/.test(entry.fields.Needs) ? "classes" : "response";
  const cases = Object.entries(await pageDesigns(inBatches[kind].role("calibration"))).map(([name, design]) => [name, inBatches[kind], ...design]);
  for (const [name, sizes] of Object.entries(FEW)) {
    const study = few[kind][name];
    const { foldIds } = await pw.makeSplits(study.role("calibration"), { method: "group", groups: true, numFolds: 2, seed: 7201 });
    // (SIMCA wants three rows of each class in every training set: with these batches no design that keeps them whole gives it that)
    if (kind === "classes" && SMALL.includes(name)) continue;
    cases.push([`one batch at a time, ${name} (${sizes})`, study, { method: "groups" }, true], [`2 folds of whole batches, ${name} (${sizes})`, study, { foldIds }, true], [`venetian, ${name} (${sizes})`, study, { method: "venetian", folds: 5, blockSize: 1 }, false]);
  }
  for (const [name, study, folds, whole] of uses ? cases : cases.slice(0, 1)) {
    // The model on screen has no more components than the page allows: the rows of the smallest training set.
    const cal = study.role("calibration");
    const parts = folds.foldIds ?? (whole ? cal.groups : null);
    const smallest = parts ? cal.rows - Math.max(...[...new Set(parts)].map((part) => parts.filter((other) => other === part).length)) : cal.rows;
    const given = setting(pw, study, { model: pw.pls({ components: Math.min(LARGER[name.split(", ")[1]?.split(" (")[0]] ?? 3, smallest) }), folds, whole });
    const done = await runSeen(pw, entry.code, given);
    runs++;
    faults.push(...runFaults(entry, done).concat(done.error ? [] : await callFaults(entry, given, done)).map((what) => `${entry.name}, cross-validation ${name}: ${what}`));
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

const inBatches = { response: synthetic(pw, { rows: 32, batches: 8, test: 4 }), classes: synthetic(pw, { rows: 30, cols: 60, classes: 3, batches: 5, test: 4 }) };
/** Batches kept whole as they come: their sizes. (With this seed CARS keeps a single wavelength in some folds.) */
const FEW = { "7 equal batches": [5, 5, 5, 5, 5, 5, 5], "6 equal batches": [5, 5, 5, 5, 5, 5], "4 equal batches": [6, 6, 6, 6], "3 batches": [10, 10, 10], "2 batches": [12, 12], "batches of unequal size": [5, 4, 6, 3, 7, 5, 4], "one large batch": [20, 3, 3, 3], "a large and a small batch": [20, 3], "a batch of two scans": [9, 2], "four single scans": [20, 1, 1, 1, 1], "one pair for the model": [20, 2, 2, 1] };
const SMALL = ["a large and a small batch", "a batch of two scans", "four single scans", "one pair for the model"];
/** The components of the model on screen where they are not 3: more than all but 2 of the batches may have rows. */
const LARGER = { "four single scans": 4, "one pair for the model": 4 };
const few = Object.fromEntries([["response", 0], ["classes", 3]].map(([kind, classes]) => [kind, Object.fromEntries(Object.entries(FEW).map(([name, sizes]) => [name, synthetic(pw, { rows: sizes.reduce((a, b) => a + b), batches: sizes, classes, test: 4, seed: 2 })]))]));
const instrument = { response: synthetic(pw, { cols: 8, test: 4 }), classes: synthetic(pw, { rows: 30, cols: 8, classes: 3, test: 4 }) };
/** The study a written default is shown on: it must fit, and be quick. */
const quick = (entry) => [all["beer 1100-1328 nm"], ...Object.values(all)].map((study) => setting(pw, study, /\bclasses\b/.test(entry.fields.Needs) ? {} : { model: pw.pls({ components: 3 }) })).find((given) => fits(entry, given));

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
const onStudies = await total((entry) => studyFaults(entry));
check(`${examples.length} examples on ${Object.keys(all).length} studies: ${onStudies.runs - onStudies.faults.length} of ${onStudies.runs} runs print what they say`, onStudies.faults);
const onDesigns = await total(designFaults, inBatches);
check(`... on the five designs of cross-validation the page writes, and with whole batches of ${Object.keys(FEW).length} other sizes: ${onDesigns.runs} runs, each cross-validation with the folds on screen, each draw told of the batches`, onDesigns.faults);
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
  const start = sources[file].indexOf(`## ${name}\n`);
  const end = sources[file].indexOf("\n## ", start + 1);
  const block = sources[file].slice(start, end < 0 ? undefined : end);
  const changed = block.replace(from, () => to);
  if (changed === block) throw new Error(`${name} does not hold ${from}`);
  return { ...sources, [file]: sources[file].slice(0, start) + changed + (end < 0 ? "" : sources[file].slice(end)) };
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
const planted = {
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

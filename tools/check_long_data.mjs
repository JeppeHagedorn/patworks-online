#!/usr/bin/env node
// Data with many rows: every way through the API that spread an array as long
// as the data into the arguments of a function (Math.max(...foldIds),
// order.push(...rows)) ended in "Maximum call stack size exceeded" from about
// 1.2e5 rows here, and from 65,536 in Safari.
//
// 1. The calls themselves with 150,000 rows of three variables, and one with
//    150,000 variables. Where the number is known without the call, it is
//    compared; the others have their own checks on data of ordinary size.
// 2. The source of web/: a call with a spread among its arguments (push,
//    Math.max, replaceChildren, append, concat, splice, String.fromCharCode
//    and any other), and f.apply(of, list), of anything not listed here as
//    short. A new one fails until it is a loop (greatest() and least() of
//    web/fit-core.js, setOptions() of web/app.js) or is listed with its bound.
//    What strings, templates, comments and regular expressions hold is not
//    taken for code around it; the scripts that the page gives out, which are
//    strings and templates, are read as code of their own.
//
//   node tools/check_long_data.mjs
//
// Exits non-zero on any failure.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { componentLimit } from "../web/analysis.js";
import { mapLayout } from "../web/batch-card.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
/** The call ends in a result for which `right` holds. */
const runs = async (what, call, right) => {
  try {
    const got = await call();
    check(what, right(got), "a wrong result");
  } catch (error) {
    check(what, false, `${error.name}: ${error.message}`.slice(0, 200));
  }
};

// ------------------------------------------------------- many rows, then many variables

console.log("\nCalls with 150,000 rows");
const n = 150000;
const p = 3;
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const X = Float64Array.from({ length: n * p }, (_, i) => 1 + random() + (i % p) * 0.3);
const y = Float64Array.from({ length: n }, (_, i) => 2 * X[i * p] + X[i * p + 1] + 0.01 * random());
const all = Array.from({ length: n }, (_, i) => i);
const rows = (X, y, cols, more = {}) =>
  new pw.Dataset({
    name: "long", X, y, axis: Float64Array.from({ length: cols }, (_, k) => k + 1), axisName: "x", axisUnit: "", responseName: "y", responseUnit: "",
    ids: Array.from(y, (_, i) => `r${i}`), roles: Array(y.length).fill("calibration"), sourceRows: Array.from(y, (_, i) => i), ...more,
  });
const data = rows(X, y, p);
const labelled = rows(X, y, p, { classes: all.map((i) => (X[i * p] > 1.5 ? "high" : "low")), groups: all.map((i) => `g${i % 5}`) });
const pls = (components = 1) => pw.pipeline(pw.pls({ components }));
const two = { folds: 2 };
const good = (v) => Number.isFinite(v) && v >= 0 && v < 1;

/** The model fitted on the first thousand rows. */
const first = all.slice(0, 1000);
const early = await pls().fit(rows(X.slice(0, 1000 * p), y.slice(0, 1000), p));
const answer = await early.predict(data);
const predicted = answer.values ?? answer;
const cv = await pw.crossValidate(pls(), data, two);
await runs("crossValidate with one split: the RMSE of the rows held out", () => pw.crossValidate(pls(), data, { splits: [{ trainIndices: first, testIndices: all.slice(1000) }] }), (r) => {
  const rmse = Math.sqrt(all.slice(1000).reduce((sum, i) => sum + (predicted[i] - y[i]) ** 2, 0) / (n - 1000));
  return Math.abs((r.rmse ?? r.score) - rmse) <= 1e-12;
});
await runs("crossValidate: CLS", () => pw.crossValidate(pw.pipeline(pw.cls({ algorithm: "ls" })), data, two), (r) => r.numFolds === 2);
await runs("crossValidate: Huber PLS", () => pw.crossValidate(pw.pipeline(pw.huberPls({ components: 1 })), data, two), (r) => r.numFolds === 2);
await runs("crossValidate: LDA", () => pw.crossValidate(pw.pipeline(pw.discriminantAnalysis()), labelled, two), (r) => r.numFolds === 2);
const grid = (template, study, options) => pw.gridSearch(({ k }) => template(k), [{ k: 1 }], study, { ...two, ...options });
await runs("gridSearch: the RMSE of crossValidate", () => grid(pls, data), (r) => Math.abs(r.bestScore - cv.rmse) <= 1e-12);
await runs("gridSearch, the mean of the folds", () => grid(pls, data, { scoring: "mae", aggregation: "mean-fold" }), (r) => good(r.bestScore));
await runs("nestedValidate", () => pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => pls(k), [{ k: 1 }], train, inner), data, { folds: 2, numInnerFolds: 2 }), () => true);
await runs("plsPathSearch", () => pw.plsPathSearch([[]], [1], data, two), () => true);
await runs("plsdaPathSearch", () => pw.plsdaPathSearch([[]], [1], labelled, two), () => true);
await runs("permutationTest", () => pw.permutationTest(pls(), data, { numPermutations: 1, cv: two }), (r) => r.nullStatistics.length === 1);
await runs("screenPLS", () => pw.screenPLS({ a: [null] }, [1], data, two), () => true);
await runs("screenPLSDA", () => pw.screenPLSDA({ a: [null] }, [1], labelled, two), () => true);
const fitted = await pls().fit(data);
await runs("sampleDiagnostics with rows outside the training rows", () => early.sampleDiagnostics(data, { trainingRows: data.ids.slice(0, 1000) }), (r) => (r.rows?.length ?? r.ids?.length) === n);
await runs("challengeModel with a channel declared not required", async () => {
  const model = await pw.pipeline(pw.selectFeatures({ features: [1, 2] }), pw.pls({ components: 1 })).fit(data);
  return pw.challengeModel(model, data, "offset", [0, 1], { limit: 10, requiredChannels: [1, 2] });
}, () => true);
await runs("stack: every row keeps its own record", () => {
  const source = (name) => ({ spectra: all.map((i) => ({ file: `${name}${i}` })) });
  const part = (name, more) => rows(X, y, p, { ids: all.map((i) => `${name}${i}`), ...more });
  return pw.datasets.stack([part("a", { source: source("a") }), part("b", {})]);
}, (d) => d.rows === 2 * n && d.source.spectra[d.sourceRows[n - 1]].file === `a${n - 1}` && d.source.spectra[d.sourceRows[2 * n - 1]] === null);

console.log("\nCalls with 150,000 variables");
const wide = rows(Float64Array.from({ length: 4 * n }, random), Float64Array.of(1, 2, 3, 4), n);
await runs("summarizeWorkflow: the span of the axis", async () => pw.summarizeWorkflow(await pls().fit(wide), wide), (r) => JSON.stringify(r).includes(`[1,${n}]`));

console.log("\nThe page");
await runs("the component limit of 150,000 folds of a row each", () => componentLimit(all, p), (limit) => limit === p);
await runs("the map of 150,000 batches", () => mapLayout(all.map((i) => ({ set: i % 2 ? "test" : "cal", rows: 1, excluded: 0, parts: [[i % 5, 1]] })), 600), (map) => map.columns.length + map.tests.length === n);

// ------------------------------------------------------------------------- the source

console.log("\nThe source of web/");
/** Spreads that stay short whatever the data: by file, what is spread, and what bounds it. */
const SHORT = {
  "analysis.js": { "asScored(t, labels)": "the true labels and the assigned ones: two lists", labels: "the same two lists" },
  "app.js": {
    curations: "the stored logs of a study", "keys.flatMap((key) => [readRecord(key)?.curation, key === info().key ? state.curationLog : curationRecords.get(key)?.log])": "two logs per split of a file",
    parts: "the parts of a sentence, and the lines of one page of a log", "parts.splice(0)": "the parts of a sentence", summary: "the parts of a sentence",
    'logList(state.curationLog, (entry) => curationLogText(entry, shortTime), "curation")': "a list of one page, and its buttons",
    "choices.map(([value, text]) => new Option(text, value))": "the ways to give batches", "rules.map(([value, text]) => new Option(text, value))": "the rules for a number of components",
    "options.map(([value, text]) => new Option(text, value))": "the ways to give classes",
    "Array.from({ length: state.recipe?.model.components ?? MAX_COMPONENTS }, (_, k) => new Option(String(k + 1), String(k + 1)))": "numbers of components",
    'recipe.words.map((text) => line("li", { textContent: text }))': "the steps of a recipe", '(recipe.stored ? [line("p", { className: "hint", textContent: recipe.stored })] : [])': "one line",
    "withBatches(header, rows)": "a header and its rows: two lists", args: "the arguments a chart gives",
    '(marks.length ? [" ", short] : [])': "two parts", "(late || again ? [warning()] : [])": "one part",
    'logList(state.exposures, blindLogText, "blind")': "the lines of one page of a log",
    a: "a range: two ends", b: "a range: two ends", r: "a range: two ends", "entry.range": "a range: two ends",
    "engine.waiting.keys()": "the calls sent to the worker and not answered",
    "(given?.spelling ?? [])": "warnings about names",
    "pw.groupSpellingWarnings({ groupName: name }, all.sizes.map(([label]) => label))": "warnings about names",
    "(unit ? [`rmse_every_batch_equal${tag}`, `rmse_mean_of_batches${tag}`] : [])": "two column names",
    "extent(outcomes.map((set) => residuals[set].y)).map(Math.abs)": "a range: two ends",
    "files.map((file) => file.name)": "at most two files",
  },
  "batch-card.js": { "apply: given": "a method of the page, not Function.apply", children: "the parts of the card, as written there", marks: "the marks of a pattern" },
  "classify.js": { items: "a key per class", "withBatches(header, rows)": "a header and its rows: two lists" },
  "contract.js": { "steps.map((s) => order.indexOf(s[key]))": "the steps of a pipeline", of: "the arguments of a rule" },
  "model-checks-worker.js": { counts: "numbers of components", "job.components": "numbers of components" },
  "model-checks.js": {
    counts: "the bars of a histogram, at most 40",
    "best.map((b) => (Number.isFinite(b.value) ? b.value : 0))": "the intervals of a chart",
    curve: "a value per number of components", rmsecv: "a value per number of components",
    "Array.from(ipls.rmsecv[k]).filter(Number.isFinite)": "a value per number of components",
    values: "two ends per interval chosen", "w.span": "a range: two ends",
    "all.flatMap((row) => row.result.rmsecv)": "a value per candidate and number of components",
    "all.map((row) => row.choice.rmsecv)": "a value per candidate",
    '${model.cvCode}${excluded.length ? ", excludedFeatures" : ""}': "options, in an object of a script",
  },
  "monitor.js": {
    'parts.filter((p) => p !== null && p !== undefined && p !== "").map((p) => (typeof p === "string" ? document.createTextNode(p) : p))': "the parts of a sentence",
    'items.map((parts) => { const li = document.createElement("li"); say(li, parts); return li; })': "a sentence per limit or note",
    "tokens.filter(isPreprocessToken).map((token) => { const option = new Option(capital(describePreprocess(token)), token); option.selected = token === chosen; return option; })": "the choices of preprocessing",
    '(ordered ? [node("td", r.orderKind === "column" && r.sequence.orderColumn.kind === "number" ? sig(Number(r.orderText[i]), 6) : r.orderText[i])] : [])': "one cell",
    '(r.withReferences ? [node("td", sig(r.references[i], 4)), node("td", sig(r.residuals[i], 3))] : [])': "two cells",
    "Array.from({ length: 10 }, (_, k) => new Option(String(k + 1), String(k + 1), k === 3, k === 3))": "ten options",
    "seq.lines": "lines of code",
    "(withRefs ? [ `const known = [...seq.ids.keys()].filter((i) => Number.isFinite(seq.y[i]));`, `if (known.length >= 2) {`, ` const [s] = (await pw.regressionStatistics(known.map((i) => seq.y[i]), known.map((i) => predicted[i]))).summary;`, ` print(\\`RMSEP \\${s.rmse.toFixed(4)}, bias \\${s.bias.toFixed(4)}, SEP \\${s.sep.toFixed(4)}, R² \\${s.r2.toFixed(4)}, RPDP (SD/RMSE) \\${s.rpd.toFixed(4)}\\`);`, `}`, ] : [])": "lines of code",
  },
  "opus.js": { "apply: bytes.subarray(k, Math.min(end, k + 8192))": "at most 8192 bytes" },
  "prep-card.js": { "values.map((value) => new Option(label(value), String(value)))": "the choices of a control" },
  "recipe-card.js": {
    'Object.values(SAYS).filter((said) => said !== words).map((said) => { const room = line("i"); room.dataset.room = said; return room; })': "the sentences of the card",
    'next.notes.map((note) => line("li", { textContent: note }))': "sentences about a recipe",
    "design.notes": "sentences about a recipe", "design.unused": "sentences about a recipe",
    "r.notes.filter((note) => !/^(It names no window|It records no folds|Its author had seen)/.test(note))": "sentences about a recipe",
  },
  "recipe-fit.js": { "p.classes.map((_, j) => (j === k ? -Infinity : at(p.probabilities, j)))": "a value per class" },
  "recipe-views.js": { nodes: "what a line held, as written in the page" },
  "script-worker.js": { "NAMES.map((name) => cell[name])": "the names a script can use" },
  "split-card.js": { children: "the parts of the card, as written there", "apply: { blind, reason, confirmSeen, file, said }": "a method of the page, not Function.apply" },
  "patworks.js": {
    given: "the arguments of a call", args: "the arguments of a call", rest: "the arguments of a call", "apply: args": "the arguments of a call", "apply: copies": "the arguments of a call",
    "apply: args.map((value) => stable(value))": "the arguments of a call", engineArgs: "the arguments of a call", refit: "the arguments of a call", reads: "the arguments of a call", nuisance: "the arguments of a call", rule: "the arguments of a call",
    "apply: bytes.subarray(i, i + 8192)": "at most 8192 bytes", "apply: dataset.rows": "a method of the engine, not Function.apply",
    'emStages(this, model).flatMap((stage) => stage.warning(""))': "a warning per step", "em.warnings": "a warning per step and fold",
    "em.warnings.map((text) => `Candidate ${k}: ${text}`)": "a warning per step and fold",
    'emWarnings(bestEstimator, "the refit on all rows")': "a warning per step",
    "emWarnings(result.bestEstimator, `outer fold ${k + 1} of ${plan.numFolds}`)": "a warning per step",
    "warning(`cross-validation fold ${k + 1} of ${numFolds}`)": "a warning per step",
    "texts.map((text) => `Cross-validation fold ${k + 1} of ${numFolds}: ${text}`)": "the warnings of one prediction",
    "groupSpellingWarnings(dataset, names)": "warnings about names", "groupSpellingWarnings(dataset, plan.names)": "warnings about names",
    window: "a range: two ends", pair: "a range: two ends",
    components: "numbers of components", "this.appliedRegularization": "a number per class",
    links: "the files of a report", w: "a weight per member of an ensemble", cvErrors: "an error per member of an ensemble",
    "step.steps": "the steps of a chain",
  },
};
/** Functions whose arguments are few whatever the data: what they take. */
const FEW = { pipeline: "the steps of a pipeline", padded: "a range: two ends", axisRange: "a range: two ends", axis: "a range: two ends", spacing: "a range: two ends", range: "a range: two ends", AsyncFunction: "the names a script can use" };
/** Words after which a slash begins a regular expression, and those whose brackets are followed by a statement. */
const BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "instanceof", "new", "throw", "do", "else", "await", "yield"]);
const HEADS = new Set(["if", "while", "for", "with"]);
const NAME = /^[\w$#\\\u0080-\uffff]/;
/**
 * JavaScript with what is not code as spaces of the same length: { code: without comments and what strings, templates
 * and regular expressions hold (what a template computes is code), text: without comments only, held: where the strings
 * and templates are ([from, to]), problem: why it could not be read, or "" }. A bracket counted in the wrong place would
 * hide a spread: what does not add up is a problem.
 */
function codeOf(source) {
  const [code, text] = [source.split(""), source.split("")];
  const blank = (list, from, to) => {
    for (let k = from; k < to; k++) if (list[k] !== "\n") list[k] = " ";
  };
  const held = [];
  const open = []; // the brackets open here: { is, head: of an if, value: what it closes is a value, from: of the template }
  let last = ""; // the token before: a word, a sign, or "value" (a string, a template, a regular expression, what brackets closed)
  let word = ""; // the word before that, or "."
  let at = 0;
  const problem = (why, where = at) => ({ code: code.join(""), text: text.join(""), held, problem: `line ${source.slice(0, where).split("\n").length}: ${why}` });
  /** Is what comes now a value of its own (so that a slash begins a regular expression, and a brace an object)? */
  const begins = () => !NAME.test(last) || (BEFORE_REGEX.has(last) && word !== ".");
  const token = (is) => ([word, last] = [last, is]);
  /** The rest from `from` of the template that began at `began`: to its end, or to what it computes next. */
  const template = (from, began = from) => {
    let to = from;
    while (to < source.length && source[to] !== "`" && !source.startsWith("${", to)) to += source[to] === "\\" ? 2 : 1;
    blank(code, from, Math.min(to, source.length));
    if (source[to] === "`") {
      held.push([began, to]);
      token("value");
    } else {
      open.push({ is: "${", from: began });
      token("(");
      to++;
    }
    at = to + 1;
    return to < source.length;
  };
  while (at < source.length) {
    const c = source[at];
    const from = at;
    if (/\s/.test(c)) at++;
    else if (source.startsWith("//", at) || source.startsWith("/*", at)) {
      const end = source[at + 1] === "/" ? source.indexOf("\n", at) : source.indexOf("*/", at + 2) + 2;
      if (end === 1) return problem("a comment that does not end");
      at = end < 0 ? source.length : end;
      for (const list of [code, text]) blank(list, from, at);
    } else if (c === '"' || c === "'") {
      for (at++; at < source.length && source[at] !== c && source[at] !== "\n"; at++) if (source[at] === "\\") at++;
      if (source[at] !== c) return problem("a string that does not end", from);
      held.push([from + 1, at]);
      blank(code, from + 1, at++);
      token("value");
    } else if (c === "`") {
      if (!template(at + 1)) return problem("a template that does not end", from);
    } else if (c === "/" && begins()) {
      let set = false; // (a slash in square brackets does not end it)
      for (at++; at < source.length && source[at] !== "\n" && (set || source[at] !== "/"); at++) {
        if (source[at] === "\\") at++;
        else if (source[at] === "[") set = true;
        else if (source[at] === "]") set = false;
      }
      if (source[at] !== "/") return problem("a regular expression that does not end", from);
      blank(code, from + 1, at++);
      while (/[a-z]/.test(source[at] ?? "")) blank(code, at, ++at);
      token("value");
    } else if (NAME.test(c)) {
      while (at < source.length && (NAME.test(source[at]) || (/\d/.test(c) && source[at] === "." && source[at + 1] !== "."))) at++;
      token(source.slice(from, at));
    } else if ("([{".includes(c)) {
      open.push({ is: c, head: c === "(" && HEADS.has(last) && word !== ".", value: c !== "{" || (begins() && !["", ";", "{", "=>", "do", "else"].includes(last)) });
      token(c);
      at++;
    } else if (")]}".includes(c)) {
      const was = open.pop();
      if (was?.is === "${" && c === "}") {
        if (!template(at + 1, was.from)) return problem("a template that does not end", was.from);
      } else {
        if (was?.is !== { ")": "(", "]": "[", "}": "{" }[c]) return problem(`a ${c} that closes nothing`);
        // (After the brackets of an if, and after a block, a statement begins.)
        token(was.head || !was.value ? ";" : "value");
        at++;
      }
    } else {
      const sign = /^(?:\+\+|--|=>|\.\.\.|\?\.(?!\d))/.exec(source.slice(at, at + 4))?.[0] ?? c;
      at += sign.length;
      if (sign === "?.") token(".");
      else if (!((sign === "++" || sign === "--") && !begins())) token(sign); // (i++ is a value as i is)
    }
  }
  return { ...problem(""), problem: open.length ? `${open.length} brackets that are not closed` : "" };
}
/** The lists among the arguments of the calls in `source`: { found: [{ line, of }], problem }. */
function spreadsIn(source) {
  const { code: whole, text: said, held, problem } = codeOf(source);
  const found = new Map(); // by where they are
  const look = (code, text, from, script) => {
    const add = (at, of) => found.set(from + at, { line: source.slice(0, from + at).split("\n").length, of });
    /** Where the argument that begins at `at` ends: at the comma or closing bracket after it. */
    const endOf = (at) => {
      let to = at;
      for (let depth = 0; to < code.length && !(depth === 0 && ",)]}".includes(code[to])); to++) depth += "([{".includes(code[to]) ? 1 : ")]}".includes(code[to]) ? -1 : 0;
      return to;
    };
    const argument = (at) => text.slice(at, endOf(at)).trim().replace(/\s+/g, " ");
    // A spread directly between the brackets of a call: f(...list), f(a, ...list), new F(...list). (In a list or an object it takes no stack.)
    for (const m of code.matchAll(script ? /\.\.\.(?=[\w$([{])/g : /\.\.\./g)) {
      let open = m.index - 1;
      for (let depth = 0; open >= 0 && !(depth === 0 && "([{".includes(code[open])); open--) depth += ")]}".includes(code[open]) ? 1 : "([{".includes(code[open]) ? -1 : 0;
      const callee = code[open] === "(" ? /([\w$]+|[)\]])\s*(?:\?\.)?\s*$/.exec(code.slice(Math.max(0, open - 60), open))?.[1] : null;
      // (The bracket can be in another line of the script.)
      if (!callee && !(script && open < 0)) continue;
      let end = open + 1;
      for (let depth = 1; end < code.length && depth; end++) depth += "([{".includes(code[end]) ? 1 : ")]}".includes(code[end]) ? -1 : 0;
      // (Not the parameters of a function that is being defined.)
      if (!Object.hasOwn(FEW, callee) && !/^\s*(=>|\{)/.test(code.slice(end, end + 8))) add(m.index, argument(m.index + 3));
    }
    // The same with f.apply(of, list).
    for (const m of code.matchAll(/\.apply\(/g)) {
      const list = endOf(m.index + m[0].length);
      if (code[list] === ",") add(m.index, `apply: ${argument(list + 1)}`);
    }
  };
  look(whole, said, 0, false);
  // The scripts that the page gives out are strings and templates: each read as code of its own. (Most hold none, and need not add up.)
  for (const [from, to] of held) {
    const script = source.slice(from, to).replace(/\\([\s\S])/g, (_, c) => (c === "n" ? "  " : ` ${c}`));
    if (!/\.\.\.|\.apply\(/.test(script)) continue;
    const { code, text } = codeOf(script);
    look(code, text, from, true);
  }
  return { found: [...found].sort(([a], [b]) => a - b).map(([, one]) => one), problem };
}
// Brackets that are not code hide no spread, and make none.
for (const [what, source, wanted] of [
  ["a string", 'list.push("2) the ids", ...ids); list.push(\'(\', "\\")", ...more);', ["ids", "more"]],
  ["a template", "list.push(`2) ${name(\")\")} (`, ...ids); list.push(`${`)${[1].length}`}`, ...more);", ["ids", "more"]],
  ["a comment", "list.push(1, // 2) the ids: g(...a)\n  /* ) */ ...ids);", ["ids"]],
  ["a regular expression", "list.push(/[/)]\\)/g.test(name), ...ids); if (a) /\\(/.exec(b); list.push(a / 2, (b) / 3, c[0] / 4, i++ / 5, `)` / 6, ...more); /g(...a)/.test(b);", ["ids", "more"]],
  ["a script in a string or a template", 'run("print(\\"(\\"); Math.min(...ids)"); run(`print("2) ${name}"); Math.max(...more)`, `f(`, `  ...rest`, `)`, `(so on ...)`);', ["ids", "more", "rest"]],
]) {
  const { found, problem } = spreadsIn(source);
  check(`the rule below reads ${what} as such`, !problem && JSON.stringify(found.map(({ of }) => of)) === JSON.stringify(wanted), problem || JSON.stringify(found));
}
const spreads = [];
const unread = [];
for (const file of readdirSync(root + "web").filter((name) => name.endsWith(".js")).sort()) {
  const { found, problem } = spreadsIn(readFileSync(root + "web/" + file, "utf8"));
  if (problem) unread.push(`web/${file}, ${problem}`);
  spreads.push(...found.map((one) => ({ file, ...one })));
}
check("every file is read to its end, and its brackets match", !unread.length, unread.join("\n         "));
const unknown = spreads.filter(({ file, of }) => !Object.hasOwn(SHORT[file] ?? {}, of));
check(`each of the ${spreads.length} lists given as the arguments of a call is of something short`, spreads.length > 0 && !unknown.length, unknown.map((s) => `web/${s.file}:${s.line} ...${s.of}`).join("\n         "));
const gone = Object.entries(SHORT).flatMap(([file, list]) => Object.keys(list).filter((of) => !spreads.some((s) => s.file === file && s.of === of)).map((of) => `${file}: ${of}`));
check("and the list names nothing that is gone", !gone.length, gone.join("\n         "));

console.log(`\n${count - failures} of ${count} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);

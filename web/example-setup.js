// An example of the Library as a script for the Script cell: what stands
// before the example's own code. It gives the example the study, the model and
// the cross-validation on screen under fixed names (docs/library/README.md):
//   cal       the calibration samples, without the excluded ones
//   template  the model on screen, not fitted
//   folds     the cross-validation on screen
//   whole     whether batches are kept whole
//   fresh     the test spectra as new samples: nothing measured goes with them
// The study is read by the same code as in the code panel (dataCode of app.js).
// All of it stands in a function of its own, which gives back these names only:
// the example can use any other name, and the test results, which are in the
// study that is read, are out of its reach.
//
// Loaded with the first example. No DOM.

import { isClassifier, isRecipeModel, oneLine } from "./analysis.js";
import { planOf } from "./contract.js";
import { greatest } from "./fit-core.js";

const NAMES = ["cal", "template", "folds", "whole", "fresh"];
/** Whether code uses a name: not as a key of an object, nor as a property (`...name` is a use). */
const uses = (code, name) => new RegExp(`(^|\\.\\.\\.|[^.\\w$])${name}(?![\\w$:])`, "m").test(code);

/** What an entry needs that a study can lack: a test, and the words for a study that lacks it. */
const NEEDS = {
  response: [({ cal }) => cal().y.some(Number.isFinite), "has no reference values that are numbers"],
  "something to predict": [(page) => NEEDS.response[0](page) || NEEDS.classes[0](page), "has neither reference values that are numbers nor classes"],
  classes: [({ classSource, cal }) => Boolean(classSource || cal().classes), "has no classes"],
  batches: [({ shown }) => shown.batch?.kind === "batches", "has no two batches in use"],
  "new spectra": [({ hasTest }) => hasTest, "has no test samples"],
  "no negative values": [({ cal }) => cal().X.every((value) => !(value < 0)), "has values below 0 in its spectra"],
};
/** Why the study on screen (null: no model of it) does not fit an entry's `need`, in words; "" when it does. */
export function whyNot(need, page) {
  if (!page) return "No model is on screen.";
  const lacks = (need ?? "").split(", ").find((what) => NEEDS[what] && !NEEDS[what][0](page));
  return lacks ? `The study on screen ${NEEDS[lacks][1]}.` : "";
}

/** The model of an example that takes these models (`takes`: ops, or a route of contract.js), as { line, not }: the one on screen, or what it gets instead and why (`not`, a sentence). */
function modelFor(takes, page) {
  const { template, shown, lv, foldIds, chain, ranges, apiSteps } = page;
  const classifies = isClassifier(shown.model);
  const taken = !classifies && (Array.isArray(takes) ? takes.includes(template.steps.at(-1).op) : planOf(template, takes, { got: "", what: "", k: 0 }).refusal === null);
  const code = (steps) => steps.map((step) => step.code).join(", ");
  if (taken) return { line: `const template = pw.pipeline(${code([...chain.steps(ranges), chain.model(lv)])}); // the model on screen`, not: "" };
  const sizes = new Map();
  for (const fold of foldIds) sizes.set(fold, (sizes.get(fold) ?? 0) + 1);
  const count = Math.max(1, Math.min(4, isRecipeModel(shown.model) ? 4 : lv, foldIds.length - greatest(sizes.values()) - 1, page.cal().cols - 1));
  return {
    line: `const template = pw.pipeline(${code(apiSteps("snv", ranges))}, pw.pls({ components: ${count}, scale: false })); // not the model on screen: see above`,
    not: `${classifies ? "The example needs a model that predicts a number" : "This method does not take the model on screen"} (${classifies ? "on screen: " : ""}${page.modelName}): it gets SNV and PLS with ${count} component${count === 1 ? "" : "s"}.`,
  };
}

/** The setup on the study on screen, as lines: what it needs attached, and what it reads. `not`: why the model on screen is not in it. */
function onScreen(entry, names, page) {
  const { shown, ids, ranges, unit } = page;
  const has = (name) => names.includes(name);
  // (Complete spectra, also when the model on screen fills the gaps itself: an example uses cal for more than that model.)
  const { needs, source, calibration, design } = page.dataCode(shown, ids, false);
  const whole = Boolean(shown.batch?.whole);
  const model = has("template") ? modelFor(entry.m, page) : { line: "", not: "" };
  return {
    needs,
    not: model.not,
    lines: [
      ...(page.classSource?.(source) ?? source),
      ...calibration.map((line) => line.replace(", and predicted below as new samples", "")),
      ...(ranges ? [`// (The excluded regions are still in cal: the model${model.not ? "" : " on screen"} leaves them out itself.)`] : []),
      ...(has("template") && page.fillsGaps && !model.not ? ["// (The gaps are filled in cal already; the model on screen fills them itself, in every fold.)"] : []),
      ...(model.line ? [model.line] : []),
      ...(has("folds") ? [...design, ...(unit && unit.name !== "row" ? [`// Errors here give every row the same weight; the page shows: ${unit.words}.`] : []), `const folds = ${page.cvCode(shown)}; // the cross-validation on screen`] : []),
      ...(has("whole") ? [`const whole = ${whole}; // ${whole ? "batches are kept whole, as on screen" : "no batches are kept whole"}`] : []),
      ...(has("fresh") ? FRESH : []),
    ],
  };
}
/** (Other columns about the samples go too: one of them can be measured as well.) */
const FRESH = [
  `// The test spectra as new samples: without reference values, classes or other columns.`,
  `const testRows = data.role("test");`,
  `const fresh = new pw.Dataset({ ...testRows, y: new Float64Array(testRows.rows).fill(NaN), classes: null, className: null, samples: null, source: {} });`,
];

/** The setup on built-in data, which has what the entry needs. */
function builtIn(entry, names) {
  const needs = (entry.need ?? "").split(", ");
  const batches = needs.includes("batches");
  const beer = `await pw.datasets.load("beer")`;
  const [words, source] = batches
    ? ["the built-in beer data with five made-up batches", [
        `const beer = ${beer};`,
        `// Made up: five batches, each with a constant background of its own.`,
        `const groups = beer.ids.map((_, i) => \`batch \${(i % 5) + 1}\`);`,
        `const background = groups.map((name) => Array.from(beer.axis, (v) => 0.02 * Number(name.slice(6)) * Math.sin(v / 300)));`,
        `const data = pw.addOffset(new pw.Dataset({ ...beer, groups, groupName: "batch" }), background);`,
      ]]
    : needs.includes("classes")
      ? ["the built-in beer data in three classes of extract", [
          `const beer = ${beer};`,
          `const data = pw.datasets.withClasses(beer, (row) => (row.reference < 10.6 ? "low" : row.reference < 11.5 ? "medium" : "high"), { name: "extract class" });`,
        ]]
      : ["the built-in beer data", [`const data = ${beer};`]];
  const made = {
    template: [`const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));`],
    folds: [batches ? `const folds = { method: "groups" }; // one batch at a time` : `const folds = { method: "venetian", folds: 5, blockSize: 1 };`],
    whole: [`const whole = ${batches};${batches ? " // batches are kept whole" : ""}`],
    fresh: FRESH,
  };
  return { needs: [], words, lines: [...source, `const cal = data.role("calibration");`, ...NAMES.slice(1).flatMap((name) => (names.includes(name) ? made[name] : []))] };
}

/**
 * An entry of the Library as a script: { code, own, why }. `entry`: its two
 * parts of the built files in one (n, t, need, c, m). `page`: what app.js says
 * of the screen (exampleScreen), or null without a model. `own`: whether it
 * runs on the study on screen (null: the example makes all its data itself);
 * `why`: why it does not, and on what it does; or, on that study, why it does
 * not have the model on screen. Without an example: "" for the script, and why
 * the study does not fit the method.
 */
export function exampleSetup(entry, page) {
  if (!entry.c) return { own: null, why: page ? whyNot(entry.need, page) : "", code: "" }; // (its control is on the page)
  const names = NAMES.filter((name) => uses(entry.c, name));
  const used = names.length > 0;
  const why = used ? whyNot(entry.need, page) : "";
  const { needs, lines, words, not = "" } = !used ? { needs: [], lines: [] } : why ? builtIn(entry, names) : onScreen(entry, names, page);
  const given = [...new Set(["cal", ...names])].join(", ");
  const own = used ? !why : null;
  const said = why ? `${why} The example runs on ${words}.` : not;
  return {
    own,
    why: said,
    code: [
      `// PATworks Library: ${oneLine(entry.t)} (${oneLine(entry.n)}).`,
      `// ${why ? said : !own ? "Uses nothing of the study on screen." : not ? `Runs on the study on screen, but not with its model. ${not}` : `Runs on the study${names.includes("template") ? " and the model" : ""} on screen.`}`,
      ...needs,
      `const pw = await import("./patworks.js");`,
      `await pw.load();`,
      ...(used ? [`const { ${given} } = await (async () => {`, ...lines.join("\n").split("\n").map((line) => `  ${line}`), `  return { ${given} };`, `})();`] : []),
      ``,
      `${entry.c.trimEnd()}\n`,
    ].join("\n"),
  };
}

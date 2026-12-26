#!/usr/bin/env node
// The performance of a finished method (pw.assessMethodPerformance;
// web/method-performance.js, method_performance.rs in the engine's third
// module) through the public API.
//
//   node tools/check_performance.mjs
//
// - What PATworks' own tests state, with their tolerances
//   (performance_patworks.json, tools/extract_performance_fixtures.py): the
//   numbers (`cases`, which crates/patworks-core/tests/performance.rs holds
//   the engine to as well) and what is said of the study as a whole
//   (`assessments`: criteria, levels, conclusion, refusals).
// - The demonstration study of demoMethodPerformance.m, 370 scans, against an
//   independent calculation by NumPy and SciPy (performance_reference.json,
//   tools/make_performance_reference.py): every number a criterion rests on,
//   and the verdicts for four sets of limits. Limit: 1e-9 of the value, or
//   1e-12 of the study's largest number where it may be 0.
// - The rules of the verdicts at their edges, by hand; the same study in units
//   a million million times larger, with the same verdicts.
// - The study as columns, as rows and as a CSV file, decimal commas, names of
//   one's own, IDs of every kind, numbers that may be marked thousands; and
//   what is refused, with PATworks' identifier and the row.
// - The advice of the Library and the README, where it depends on a rule: which
//   unit to name with two laboratories (by simulated studies), and which
//   interval may cross its limit.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { saidBy, without } from "./later_parts.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish } = familyChecks(pw);
const upstream = json("crates/patworks-core/tests/fixtures/performance_patworks.json");
const reference = json("crates/patworks-core/tests/fixtures/performance_reference.json").assessment;
const assess = (study, options) => pw.assessMethodPerformance(study, options);
/** The entry of the Library, as the drawer shows it. */
const entry = json("web/library-data.json").e.assessMethodPerformance;
const readme = readFileSync(new URL("README.md", root), "utf8").split("### The performance of a finished method")[1].split("\n### ")[0].replace(/\s+/g, " ");
const text = (value) => JSON.stringify(value, (_, v) => (Number.isNaN(v) ? "NaN" : v));

/** The study that demoMethodPerformance.m makes, as columns. */
function demonstration() {
  const rows = [];
  const curvature = [0.36, -0.18, -0.36, -0.18, 0.36];
  for (let l = 1; l <= 5; l++) for (let lab = 1; lab <= 4; lab++) for (let day = 1; day <= 3; day++) for (let prep = 1; prep <= 2; prep++) for (let scan = 1; scan <= 3; scan++) {
    const at = 5 + 5 * l;
    const id = `P${l}-${lab}-${day}-${prep}`;
    rows.push([at, at + curvature[l - 1] + 0.16 * (scan - 2) + 0.22 * (prep - 1.5) + 0.24 * (day - 2) + 0.3 * (lab - 2.5), 3 * at + 0.12 * (scan - 2), id, id, `L${lab}D${day}`, `L${lab}`, "validation"]);
  }
  const extra = [[0, -0.02, -0.12], [0, 0.01, 0.08], [0, -0.01, -0.08], [0, 0.02, 0.12], [1, -0.11, -0.06], [1, -0.06, -0.03], [1, 0.06, 0.03], [1, 0.11, 0.06], [20, 0.08, 0], [20, 0.48, 0]];
  extra.forEach(([at, error, signal], k) => rows.push([at, at + error, 3 * at + signal, `extra${k + 1}`, `extra${k + 1}`, `extra-day${k + 1}`, `L${(k % 4) + 1}`, k < 4 ? "blank" : k < 8 ? "low-level" : "system-check"]));
  return Object.fromEntries(["Reference", "Result", "Signal", "Preparation", "ReportID", "Day", "Lab", "Role"].map((name, j) => [name, rows.map((row) => row[j])]));
}
const demo = demonstration();
const DEMO = { units: "mg/mL", signalUnits: "AU", scope: "intermediate", scansPerResult: 3, independentUnit: "Lab" };

/** The numbers (or labels) at a place such as `levels.bias`, `testedLevels[1].status` or `precisionByLevel[scope=scan].sd`. */
function at(result, place) {
  if (place === "conclusion") return result.conclusion;
  const [, table, pick, key] = /^(\w+)(?:\[(.*?)\])?(?:\.(\w+))?$/.exec(place);
  const value = result[table];
  if (!Array.isArray(value)) return value[key];
  if (/^\d+$/.test(pick)) return value[pick][key];
  const [name, wanted] = pick?.split("=") ?? [];
  const rows = pick ? value.filter((row) => row[name] === wanted) : value;
  return key ? rows.map((row) => row[key]) : rows;
}
const list = (value) => (Array.isArray(value) ? value : [value]);
const near = (a, b, tol) => (typeof b === "string" || typeof b === "boolean" ? a === b : b === null || Number.isNaN(b) ? Number.isNaN(a) : Math.abs(a - b) <= tol);
const allNear = (a, b, tol) => a.length === b.length && a.every((v, i) => near(v, b[i], tol));

console.log(`\nPATworks' own tests (${upstream.patworksCommit.slice(0, 7)}): the numbers\n`);
for (const { name, study, options, expect } of upstream.cases) {
  const result = await assess(study, options);
  const wrong = [];
  for (const [place, [value, tol]] of Object.entries(expect)) {
    let ok;
    if (place === "notes") ok = result.design.notes.length > 0 && value.every((word) => result.design.notes.join().includes(word));
    else if (place === "reusedIdentity") ok = value.every((word) => result.warnings.join().includes(word));
    else if (place === "levels.futureWiderThanBias") ok = result.levels.every((row) => row.futureUpper - row.futureLower > row.biasUpper - row.biasLower);
    else if (place === "agreement.demingSlopePositive") ok = result.agreement[0].demingSlope > 0;
    else if (place === "precision.upperAboveLower") ok = result.precision.every((row) => Number.isNaN(row.sd) || row.upper > row.lower) && text(await assess(study, options)) === text(result);
    else if (/^precision\.(scan|repeatability|intermediate|reproducibility)$/.test(place)) ok = allNear(at(result, `precision[scope=${place.slice(10)}].sd`), [value], tol);
    else if (place === "precision.variance") ok = allNear(at(result, "precision.sd").map((sd) => sd ** 2), value, tol);
    else ok = allNear(at(result, place), list(value), tol);
    if (!ok) wrong.push(`${place}: ${text(value)}, got ${place.includes(".") ? text(at(result, place)) : text([result.design.notes, result.warnings])}`);
  }
  check(`${name} (${Object.keys(expect).join(", ")})`, !wrong.length, wrong.join("; "));
}

console.log("\nPATworks' own tests: the study as a whole\n");
for (const { name, study, options, expect } of upstream.assessments) {
  const run = () => assess(study === "demonstration" ? demo : study, options);
  if (expect[0][1] === "refused") {
    const said = await refusal(run);
    check(`${name}: ${expect[0][2]}`, said.split(": ")[0].endsWith(` ${expect[0][2]}`), said);
    continue;
  }
  const result = await run();
  const wrong = expect.filter(([place, how, value, tol = 0]) => {
    const got = at(result, place);
    if (how === "rows") return got.length !== value;
    if (how === "any") return !got.includes(value);
    if (how === "all") return !got.length || !got.every((v) => near(v, value, tol));
    return !allNear(how === "sorted" ? [...got].sort((a, b) => a - b) : list(got), list(value), tol);
  });
  check(`${name} (${expect.map(([place]) => place).join(", ")})`, !wrong.length, wrong.map(([place, how, value]) => `${place} ${how} ${text(value)}, got ${text(at(result, place))}`).join("; "));
}
{
  const { study, options, scansPerResult: [one, four], widthTolerance, biasTolerance } = upstream.projected;
  const [a, b] = [await assess(study, { ...options, scansPerResult: one }), await assess(study, { ...options, scansPerResult: four })];
  const width = ({ levels }) => levels.map((row) => row.projectedUpper - row.projectedLower);
  check("the interval of a result of four scans is half as wide, about the same bias", allNear(width(a), width(b).map((w) => 2 * w), widthTolerance) && allNear(at(b, "levels.bias"), at(a, "levels.bias"), biasTolerance) && at(a, "levels.futureUpper").every(Number.isNaN));
}

console.log("\nThe demonstration study against NumPy and SciPy\n");
{
  const LARGEST = Math.max(...demo.Result);
  let worst = 0;
  const compare = (got, want) => {
    if (want === null || Number.isNaN(want)) worst = Math.max(worst, Number.isNaN(got) ? 0 : Infinity);
    else worst = Math.max(worst, Number.isFinite(got) ? Math.abs(got - want) / Math.max(Math.abs(want), 1e-3 * LARGEST) : Infinity);
  };
  const { conclusion, ...result } = await assess(demo, DEMO);
  const [fit] = result.agreement;
  const sameRow = (row, want) => {
    for (const [key, value] of Object.entries(want)) {
      if (!key.endsWith("Interval")) compare(row[key], value);
      else ["Lower", "Upper"].forEach((end, k) => compare(row[key.slice(0, -8) + end], value[k]));
    }
  };
  sameRow(fit, reference.agreement);
  within("the line, its intervals, the bias and the RMSE", worst, 1e-9);
  worst = 0;
  result.levels.forEach((row, i) => sameRow(row, reference.levels[i]));
  within("every level: bias, recovery, scatter and the three intervals", result.levels.length === 5 ? worst : Infinity, 1e-9);
  worst = 0;
  result.components.forEach((row, i) => compare(row.variance, reference.variance[i]));
  result.precision.forEach((row, i) => compare(row.sd ** 2, reference.scopes[i]));
  within("the variance components and the SD of a result at each scope", result.components.length === 4 && result.precision.length === 4 ? worst : Infinity, 1e-9);
  worst = 0;
  for (const key of ["slope", "blankSD", "estimatedDL", "estimatedQL"]) compare(result.sensitivity[0][key], reference[key]);
  compare(result.lowLevels[0].bias, reference.lowBias);
  compare(result.lowLevels[0].rmse, reference.lowRMSE);
  within("the signal's slope, the blanks and the low level", worst, 1e-9);
  check("the slope of the signal comes from the validation and the low-level reports, 124 at 6 levels", result.sensitivity[0].standards === 124 && result.sensitivity[0].levels === 6);
  check("the error of a report is what it has too much", allNear(at(result, "systemChecks.error"), [0.08, 0.48], 1e-12) && allNear(at(result, "reports.error").slice(-3), [0.11, 0.08, 0.48], 1e-12), text(at(result, "systemChecks.error")));
  check("no limit, no verdict; the options are those that were used, and reproducible", conclusion === "no criteria supplied" && !result.criteria.length && result.testedLevels.every((row) => row.status === conclusion) && result.options.seed === 150 && result.options.scope === "intermediate");

  const OPTION = { "Projected error": "projectedErrorLimit", "Individual error": "errorLimit", Bias: "biasLimit", Linearity: "linearityLimit", Slope: "slopeLimits", Intercept: "interceptLimits" };
  for (const which of ["strict", "wide", "unclear", "single"]) {
    const { limits, criteria, conclusion } = reference[which];
    const judged = await assess(demo, { ...DEMO, ...Object.fromEntries(Object.entries(limits).map(([name, limit]) => [OPTION[name], limit])) });
    worst = 0;
    const order = criteria.every((want, i) => {
      const got = judged.criteria[i];
      compare(got.evidenceLower, want.interval[0]);
      compare(got.evidenceUpper, want.interval[1]);
      return got.characteristic === want.characteristic && near(got.reference, want.reference, 0) && got.limitLower === want.limits[0] && got.limitUpper === want.limits[1];
    });
    const states = criteria.map((row) => row.status);
    check(`${which} limits: ${criteria.length} criteria, "${conclusion}"`, order && judged.criteria.length === criteria.length && worst <= 1e-9 && judged.conclusion === conclusion && text(judged.criteria.map((row) => row.status)) === text(states), text(judged.criteria));
  }
}

console.log("\nThe verdicts at their edges\n");
{
  // Four reports per level, errors 0.1 and 0.3 above it: bias 0.2, RMSE and all by hand.
  const study = { Reference: [1, 1, 2, 2], Result: [1.125, 1.375, 2.125, 2.375], ReportID: ["a", "b", "c", "d"] };
  const base = await assess(study, { independentUnit: "ReportID", numSimulations: 0 });
  const [first] = base.levels;
  const status = async (options) => (await assess(study, { independentUnit: "ReportID", numSimulations: 0, ...options })).criteria.map((row) => row.status);
  check("evidence that ends at the limit is within it", (await status({ biasLimit: first.biasUpper }))[0] === "within criterion" && (await status({ biasLimit: first.biasUpper * (1 - 1e-12) }))[0] === "insufficient evidence");
  const bent = { Reference: [1, 2, 3, 4], Result: [1, 2.25, 3.25, 4] };
  const { maxDeparture } = (await assess(bent)).agreement[0];
  const line = async (linearityLimit) => (await assess(bent, { linearityLimit })).conclusion;
  check("a departure from the line that is the limit is within it; one above it is outside", maxDeparture > 0 && (await line(maxDeparture)) === "within supplied criteria at tested levels" && (await line(maxDeparture * (1 - 1e-12))) === "outside criterion", String(maxDeparture));
  check("an interval of a single report that crosses its limit is outside, that of a mean undecided", text(await status({ errorLimit: 0.3, biasLimit: 0.3 })) === text(["insufficient evidence", "insufficient evidence", "outside criterion", "outside criterion"]), text(await status({ errorLimit: 0.3, biasLimit: 0.3 })));
  // (Three scans, 10, 10.2 and 10.4: their SD is 0.2, so 95 % of single ones lie between -0.192 and 0.592.)
  const single = await assess({ Reference: [10, 10, 10], Result: [10, 10.2, 10.4], Preparation: ["a", "a", "a"] }, { scope: "scan", numSimulations: 0, projectedErrorLimit: 0.5 });
  check("the projected error is that of a single result too: outside as soon as it reaches past the limit", single.conclusion === "outside criterion" && allNear([single.criteria[0].evidenceLower, single.criteria[0].evidenceUpper], [0.2 - 0.2 * 1.959963984540054, 0.2 + 0.2 * 1.959963984540054], 1e-12), text(single.criteria));
  const option = (name) => entry.o.find(({ n }) => n === name);
  check("the README and the Library say which limits an interval may not cross at all", /That of a single result, which `errorLimit` and `projectedErrorLimit` judge, must be inside whole/.test(readme) && !/not all inside its limits and not all outside decides nothing/.test(readme) && /only reaches past it is already "outside criterion"/.test(option("errorLimit").h) && /judged alike/.test(option("projectedErrorLimit").h));
  const narrow = await assess({ Reference: [10, 10, 10], Result: [10.95, 11, 11.05], ReportID: [1, 2, 3] }, { biasLimit: 1, independentUnit: "ReportID", numSimulations: 0 });
  const [{ evidenceLower, evidenceUpper, status: undecided }] = narrow.criteria;
  check('"insufficient evidence" is an interval across a limit, however narrow, or none; so says the Library', undecided === "insufficient evidence" && evidenceUpper - evidenceLower < 0.3 && evidenceLower < 1 && evidenceUpper > 1 && (await assess(study, { biasLimit: 9 })).conclusion === "insufficient evidence" && /an interval crosses a limit, .* or there is none, as without independentUnit/.test(entry.w) && !/wider than the limits/.test(entry.w), text(narrow.criteria));
  check("the slope and the intercept have limits of their own", text(await status({ slopeLimits: [2, 3], interceptLimits: [-100, 100] })) === text(["outside criterion", "within criterion"]));
  const levels = await assess({ Reference: [1, 1, 1, 2, 2, 2], Result: [1, 1.01, 0.99, 5, 5.01, 4.99], ReportID: ["a", "b", "c", "d", "e", "f"] }, { independentUnit: "ReportID", numSimulations: 0, biasLimit: 1, precisionLimit: 1 });
  check("a level is as bad as its worst criterion; those of no level count for all, and they are named", text(at(levels, "testedLevels.status")) === text(["insufficient evidence", "outside criterion"]) && text(at(levels, "testedLevels.limitingCharacteristics")) === text(["Precision", "Bias, Precision"]), text(levels.testedLevels));
  const precision = levels.criteria.find((row) => row.characteristic === "Precision");
  const told = levels.precision.find((row) => row.scope === "repeatability");
  check("the precision criterion says why there is no interval", precision.basis === `repeatability SD confidence interval. ${told.reason}` && told.reason !== "", precision.basis);
  const none = await assess({ Result: [1, 2, 3] }, { biasLimit: 1, errorLimit: 1, projectedErrorLimit: 1 });
  check("a limit without any reference value: asked for, and not answered", text(none.criteria.map(({ characteristic, reference, status }) => [characteristic, reference, status])) === text([["Bias", NaN, "insufficient evidence"], ["Individual error", NaN, "insufficient evidence"], ["Projected error", NaN, "insufficient evidence"]]) && none.testedLevels.length === 0 && none.conclusion === "insufficient evidence", text(none.criteria));
  const checks = await assess({ Reference: [1, 1, 1], Result: [1.5, 0.5, 1], Role: ["system-check", "system-check", "validation"] }, { checkLimit: 0.5 });
  check("system checks at the limit pass, on either side", text(checks.systemSuitability) === text([{ condition: "all", checks: 2, outside: 0, missingPairs: 0, status: "within criterion" }]), text(checks.systemSuitability));
}

console.log("\nWhat the options reach\n");
{
  const plain = await assess(demo, { ...DEMO, independentUnit: "ReportID" });
  const other = async (options) => assess(demo, { ...DEMO, independentUnit: "ReportID", ...options });
  const width = (result, name) => result.levels[0][`${name}Upper`] - result.levels[0][`${name}Lower`];
  const [covered, sure] = [await other({ coverage: 0.9 }), await other({ confidence: 0.9 })];
  // The quantiles of the normal distribution for 90 and 95 %.
  const ratio = 1.6448536269514722 / 1.959963984540054;
  check("coverage: how many single results the projected interval holds, and the interval of one report; not the interval of the mean", near(width(covered, "projected") / width(plain, "projected"), ratio, 1e-12) && width(covered, "future") < width(plain, "future") && width(covered, "bias") === width(plain, "bias"));
  check("confidence: the intervals of the mean, the line and the SDs, and no other", width(sure, "bias") < width(plain, "bias") && width(sure, "projected") === width(plain, "projected") && width(sure, "future") === width(plain, "future") && sure.agreement[0].slopeUpper < plain.agreement[0].slopeUpper && sure.precision[2].upper < plain.precision[2].upper);
  const share = at(await other({ errorLimit: 0.5 }), "levels.fractionWithinLimit");
  const within05 = plain.levels.map(({ reference }) => { const own = plain.reports.filter((report) => report.role === "validation" && report.reference === reference); return own.filter(({ error }) => Math.abs(error) <= 0.5).length / own.length; });
  check("errorLimit: the share of the reports inside it", allNear(share, within05, 1e-12) && share.some((v) => v > 0 && v < 1) && at(plain, "levels.fractionWithinLimit").every(Number.isNaN), text(share));
  const reseeded = await other({ seed: 151 });
  check("seed: other intervals of the precision, and nothing else", reseeded.precision[2].upper !== plain.precision[2].upper && text({ ...reseeded, precision: 0, components: 0, options: 0 }) === text({ ...plain, precision: 0, components: 0, options: 0 }));
  const uneven = { Reference: [1, 1, 1, 1, 9, 9, 9, 9], Result: [1, 1.2, 2, 2.2, 9, 11, 19, 21], Preparation: ["a", "a", "b", "b", "c", "c", "d", "d"] };
  const byLevel = await assess(uneven, { precisionByLevel: true, scope: "scan", numSimulations: 0 });
  // The SD of two values is their distance by the root of 2.
  check("precisionByLevel: the SD of each level from its own scans, and its projected interval with it", allNear(at(byLevel, "precisionByLevel[scope=scan].sd"), [0.2 / Math.SQRT2, 2 / Math.SQRT2], 1e-12) && near(byLevel.levels[1].projectedUpper - byLevel.levels[1].bias, 1.959963984540054 * Math.SQRT2, 1e-12) && near(byLevel.precision[0].sd, Math.sqrt((0.02 + 2) / 2), 1e-12), text(byLevel.precisionByLevel));
}

console.log("\nThe same study in other units\n");
{
  // Twelve results of one level, two of each of 6 preparations, two preparations of each of 3 days; errors in % of the value.
  const errors = [0.9, 1.1, -0.4, -0.1, 1.8, 2.1, 1.2, 0.8, -2, -1.7, -0.6, -0.9];
  const inUnit = (k) => assess({ Reference: errors.map(() => k), Result: errors.map((e) => (1 + e / 100) * k), Preparation: errors.map((_, i) => i >> 1), Day: errors.map((_, i) => i >> 2) }, { scope: "intermediate", projectedErrorLimit: 0.02 * k, precisionLimit: 0.05 * k });
  const plain = await inUnit(1);
  const numbersOf = ({ precision, components, criteria }, k) => [...precision, ...components].flatMap(({ sd, lower, upper }) => [sd / k, lower / k, upper / k]).concat(criteria.flatMap(({ evidenceLower, evidenceUpper }) => [evidenceLower / k, evidenceUpper / k]));
  // By hand, in %²: half the mean square of the differences between scans; between preparations of a day, less half of that; between days, less half of the one before.
  const scan = 0.56 / 12;
  const ofPreparations = (1.25 ** 2 + 0.95 ** 2 + 1.1 ** 2) / 6;
  const ofDays = [0.375, 1.475, -1.3].reduce((sum, mean) => sum + (mean - 0.55 / 3) ** 2, 0) / 2;
  const byHand = [scan, ofPreparations - scan / 2, ofDays - ofPreparations / 2];
  check("the variances of scans, preparations and days, by hand; the projected error reaches past 2 %", allNear(plain.components.map(({ variance }) => variance * 1e4), byHand, 1e-10) && allNear(plain.precision.slice(0, 3).map(({ sd }) => sd ** 2 * 1e4), [byHand[0], byHand[0] + byHand[1], byHand[0] + byHand[1] + byHand[2]], 1e-10) && plain.conclusion === "outside criterion", text([plain.components, byHand]));
  for (const k of [1e-12, 1e-9, 1e-6, 1e-5, 1e-3, 1e3, 1e9]) {
    const other = await inUnit(k);
    check(`values of about ${k}: the same SDs, intervals and verdicts`, allNear(numbersOf(other, k), numbersOf(plain, 1), 1e-10) && text(other.criteria.map((row) => row.status)) === text(plain.criteria.map((row) => row.status)) && other.conclusion === plain.conclusion, `${other.conclusion}; ${text(other.precision.map(({ sd }) => sd / k))}`);
  }
}

console.log("\nWhich unit to name with two laboratories\n");
{
  // Studies without any bias, 2 laboratories of 6 days: how often its 95 % interval holds 0.
  let state = 12345;
  const uniform = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const normal = (sd) => sd * Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  const held = { Lab: 0, Day: 0 };
  const count = 400;
  for (let k = 0; k < count; k++) {
    const study = [];
    for (const lab of ["A", "B"]) {
      const ofLab = normal(0.4);
      for (let day = 1; day <= 6; day++) {
        const ofDay = normal(0.3);
        for (let p = 0; p < 2; p++) study.push({ Reference: 100, Result: 100 + ofLab + ofDay + normal(0.3), Lab: lab, Day: lab + day });
      }
    }
    for (const unit of ["Lab", "Day"]) {
      const [level] = (await assess(study, { independentUnit: unit, numSimulations: 0 })).levels;
      if (level.biasLower <= 0 && level.biasUpper >= 0) held[unit]++;
    }
  }
  // (The share of 400 studies is within 0.04 of 0.95 but for one time in 4000.)
  check("the interval by laboratory holds the bias as often as it says, that by day far too seldom", held.Lab / count > 0.91 && held.Day / count < 0.75, text(held));
  check("so the Library advises the laboratory as soon as there are two", entry.o.find(({ n }) => n === "independentUnit").s === '"Lab" when there is more than one, else "Day"', entry.o.find(({ n }) => n === "independentUnit").s);
}

console.log("\nHow a study is given\n");
{
  const options = { ...DEMO, numSimulations: 50, biasLimit: 0.3, precisionByLevel: true };
  const names = Object.keys(demo);
  const rows = demo.Result.map((_, i) => Object.fromEntries(names.map((name) => [name, demo[name][i]])));
  const file = (separator, mark = ".") => [names.join(separator), ...rows.map((row) => names.map((name) => String(row[name]).replace(".", typeof row[name] === "number" ? mark : ".")).join(separator))].join("\r\n");
  const whole = text(await assess(demo, options));
  const typed = { ...demo, Reference: Float64Array.from(demo.Reference), Result: Float64Array.from(demo.Result) };
  check("columns, typed arrays, rows and the text of a CSV file give the same", (await Promise.all([rows, typed, file(","), file("\t"), `\ufeff${file(";")}`].map((study) => assess(study, options)))).every((result) => text(result) === whole));
  check("a file with decimal commas too", text(await assess(file(";", ","), options)) === whole);
  const renamed = { PAT: demo.Result, "HPLC (mg/mL)": demo.Reference, Signal: demo.Signal, Batch: demo.Preparation, ReportID: demo.ReportID, Day: demo.Day, Lab: demo.Lab, Role: demo.Role };
  const columnMap = { Result: "PAT", Reference: "HPLC (mg/mL)", Preparation: "Batch" };
  const mapped = await assess(renamed, { ...options, columnMap });
  check("columns of other names, by columnMap; the map is kept with the options", text({ ...mapped, observations: 0, options: 0 }) === text({ ...JSON.parse(whole), observations: 0, options: 0 }) && text(mapped.options.columnMap) === text(columnMap));
  const swapped = await assess({ Reference: [1.1, 2.1], Result: [1, 2] }, { columnMap: { Result: "Reference", Reference: "Result" } });
  check("two names may change places", allNear(at(swapped, "levels.bias"), [0.1, 0.1], 1e-12));
  check("a study of one's own is left as it was", text(demo) === text(demonstration()));
  const changed = { ...demo, Result: [...demo.Result], Role: [...demo.Role] };
  const given = { ...options };
  const coming = assess(changed, given);
  changed.Result.fill(0);
  changed.Role.fill("blank");
  given.biasLimit = 9;
  check("the study and options changed right after the call do not reach it", text(await coming) === whole);

  const ids = await assess({ Result: [1, 2, 3, 4], Reference: [1, 1, 2, 2], ScanID: [1, 0.1, 1e20, -3], ReportID: [true, false, 7n, new Date(Date.UTC(2026, 0, 2))], Lab: [null, undefined, NaN, " A "] });
  check("IDs may be numbers, dates and true or false; a factor may be missing", text(ids.observations.map((row) => [row.scanId, row.reportId, row.lab])) === text([["1", "true", null], ["0.10000000000000001", "false", null], ["1e+20", "7", null], ["-3", "2026-01-02T00:00:00.000Z", " A "]]), text(ids.observations.map((row) => [row.scanId, row.reportId, row.lab])));
  const csv = await assess("Result,Reference,ReportID,Lab,Note\n1,1,01, A ,x\n2,1,1,A,\n3,NA,1.0,B,\n,2,e\u0301,B,y\n4,2,\u00e9,B,z\n");
  check("in a file, IDs stay as written, without the spaces about them; e and its accent are one letter", text(csv.reports.map((row) => [row.reportId, row.lab, row.scans, row.usableScans, row.result])) === text([["01", "A", 1, 1, 1], ["1", "A", 1, 1, 2], ["1.0", "B", 1, 1, 3], ["\u00e9", "B", 2, 1, NaN]]), text(csv.reports));
  check("and a number written in two ways is pointed out", csv.warnings.some((w) => w.includes('ReportID has "01" and "1"')), text(csv.warnings));
  const named = await assess("Result,Reference,Lab,Day\n1,1,EU,1\n2,2,NA,\n");
  check("NA for a laboratory is none, as in every file of the page, and that is said; an empty cell needs no word", text(named.observations.map((row) => [row.lab, row.day])) === text([["EU", "1"], [null, null]]) && text(named.warnings) === text(['Lab has "NA", which counts as none given. If that is a label, write another.']), text(named.warnings));
  check("missing results and references are counted", csv.design.missingResults === 1 && csv.design.missingReferences === 1 && csv.design.rows === 5 && csv.design.reports === 4);
  const headed = async (header, options) => assess(`${header}\n10,10.1,A,1,validation\n10,9.9,B,1,validation\n10,12,A,2,system-check\n`, options);
  const asWritten = await headed("Reference,Result,Lab,Report ID,Role");
  check("a column that is nearly one of the names is not read, and that is said, with what to write", text(asWritten.warnings) === text(['The column "Report ID" is not read as ReportID, as names must agree in every letter and capital. If it is meant, give columnMap: { ReportID: "Report ID" }.']) && asWritten.systemChecks.length === 1, text(asWritten.warnings));
  const lower = await headed("Reference,Result,lab,batch,role");
  check("so a role in small letters, which would count the system checks as results", lower.systemChecks.length === 0 && lower.levels[0].reports === 3 && lower.warnings.length === 2 && ["Role", "Lab"].every((name) => lower.warnings.some((w) => w.includes(`columnMap: { ${name}: "${name.toLowerCase()}" }`))), text(lower.warnings));
  const mappedRole = await headed("Reference,Result,Lab,batch,role", { columnMap: { Role: "role" } });
  check("and with that columnMap it is read, without a word", mappedRole.systemChecks.length === 1 && !mappedRole.warnings.length, text(mappedRole.warnings));

  // 1200 and 2400, all found about 100 too high; German and Danish spreadsheets write them "1.200" between semicolons, others "1,200" between tabs.
  const high = [["1.200", "1.290", "a"], ["1.200", "1.300", "b"], ["1.200", "1.310", "c"], ["2.400", "2.490", "d"], ["2.400", "2.500", "e"], ["2.400", "2.510", "f"]];
  const marked = (mark) => high.map(([reference, result, id]) => [reference.replace(".", mark), result.replace(".", mark), id]);
  const table = (separator, rows) => [["Reference", "Result", "ReportID"].slice(0, rows[0].length), ...rows].map((row) => row.join(separator)).join("\n");
  const judged = (separator, rows) => assess(table(separator, rows), { biasLimit: 5, independentUnit: "ReportID" });
  const saidOf = (cell, read, meant) => [`Result has "${cell}", which is read as ${read}. If the mark stands for thousands, write the numbers of this file without it: ${meant}.`];
  const points = await judged(";", high);
  const plain = await judged(";", marked(""));
  check('thousands with a point between semicolons are read as decimals, which turns the verdict: that is said', points.conclusion === "within supplied criteria at tested levels" && plain.conclusion === "outside criterion" && text(points.warnings) === text(saidOf("1.290", 1.29, 1290)) && !plain.warnings.length, text([points.conclusion, points.warnings, plain.conclusion, plain.warnings]));
  const commas = await judged("\t", [...marked(","), ["980", "981", "g"]]);
  check("with a comma between tabs too", text(commas.warnings) === text(saidOf("1,290", 1.29, 1290)), text(commas.warnings));
  const warned = async (separator, ...rows) => (await assess(table(separator, rows))).warnings.length;
  const doubted = {
    "references without marks": await warned(";", ["1200", "1.290"], ["980", "981"]), "results without marks": await warned("\t", ["1,200", "998"]), "both below and above 1000 in one report": await warned("\t", ["980", "1.010"], ["20", "19"]),
    "commas between semicolons, beside 980": await warned(";", ["980", "981"], ["1,200", "1,201"]), "points between commas, beside 980": await warned(",", ["980", "981"], ["1.200", "1.201"]), "negative ones": await warned(";", ["-1.200", "-1.290"]), "low levels beside them": await warned(";", ["10", "11"], ["1.200", "1.290"]),
  };
  check("so wherever such numbers may be thousands", Object.values(doubted).every((count) => count === 1), text(doubted));
  const sure = {
    "a number below 1": await warned(";", ["0.980", "1.200"], ["1.200", "1.290"]), "one with another number of digits": await warned("\t", ["1.25", "1.200"]), "whole references near them": await warned(";", ["100", "99.874"], ["0", "1.001"], ["120", "119.200"]), "the same between tabs": await warned("\t", ["100", "99,874"]),
    "a decimal comma between semicolons": await warned(";", ["10,000", "10,211"], ["12,500", "12,488"]), "a decimal point between commas": await warned(",", ["10.000", "10.211"], ["12.500", "12.488"]), "no mark at all": await warned(";", ["1200", "1290"]),
  };
  check("and nothing is said of a file that shows its decimals", Object.values(sure).every((count) => count === 0), text(sure));
  check("the Library's example prints such warnings, so that they are seen when a file of one's own is put there", entry.c.includes("for (const warning of byLab.warnings) print(warning);"));
  const own = await assess(JSON.parse('{ "Result": [1, 2], "result": ["a", "b"], "constructor": ["c", "d"], "__proto__": [1, 2], "Note": [null, "n"] }'));
  check("any other column is kept, also one named as one of the results", text(Object.keys(own.observations[0])) === text(["result", "result_1", "constructor", "__proto__", "Note", "reference", "signal", "scanId", "reportId", "condition", "role", "level", "independentId"]) && own.observations[1].result_1 === "b", text(Object.keys(own.observations[0])));
  check("a missing Level comes from the reference", text(own.observations[0].level) === "null" && (await assess({ Result: [1], Reference: [0.1] })).observations[0].level === "0.10000000000000001");
  const lone = await assess({ Result: [1] });
  check("one result alone: counted, and nothing concluded from it", lone.design.reports === 1 && lone.agreement[0].reports === 0 && Number.isNaN(lone.agreement[0].bias) && lone.conclusion === "no criteria supplied", text(lone.agreement));
}

console.log("\nWhat is refused, and how\n");
{
  const good = { Result: [1, 2, 3], Reference: [1, 2, 3] };
  const cases = [
    ["a study of no rows", {}, {}, "INVALID_STUDY patworks:validation:Result", /no rows/],
    ["results headed in small letters", { "result ": [1], HPLC: [1] }, {}, "INVALID_STUDY patworks:validation:Result", /columnMap: \{ Result: "result " \}/],
    ["no column Result", { PAT: [1], HPLC: [1] }, {}, "INVALID_STUDY patworks:validation:Result", /It has PAT, HPLC.*columnMap/],
    ["a dataset of spectra", new pw.Dataset({ name: "s", axis: Float64Array.of(1, 2), axisName: "a", axisUnit: "", X: new Float64Array(4), y: new Float64Array(2), ids: ["a", "b"], roles: ["calibration", "calibration"], sourceRows: [0, 1] }), {}, "INVALID_INPUT patworks:validation:Input", /dataset of spectra/],
    ["a workbook", new Uint8Array(4), {}, "INVALID_INPUT patworks:validation:Input", /save a workbook as CSV/],
    ["the name of a file", "study.csv", {}, "INVALID_INPUT patworks:validation:Input", /name of a file/],
    ["a number", 3, {}, "INVALID_INPUT patworks:validation:Input", /got 3/],
    ["a broken file", 'Result,Reference\n"1,2\n', {}, "INVALID_CSV patworks:validation:Input", /./],
    ["columns of unlike length", { Result: [1, 2], Reference: [1] }, {}, "INVALID_INPUT patworks:validation:Input", /Result has 2, Reference has 1/],
    ["a row that is none", [{ Result: 1 }, 5], {}, "INVALID_INPUT patworks:validation:Input", /row 2 .* is 5/],
    ["text among the results", { ...good, Result: [1, "2", 3] }, {}, "INVALID_STUDY patworks:validation:Numeric", /row 2 has "2"/],
    ["an infinite reference", { ...good, Reference: [1, 2, Infinity] }, {}, "INVALID_STUDY patworks:validation:Numeric", /Reference.*row 3/],
    ["both decimal marks in one file", 'Result;Reference\n1,5;1.5\n2,5;2,5\n', {}, "INVALID_STUDY patworks:validation:Numeric", /row 1 has "1,5" \(some cells have a decimal point/],
    ["thousands marked with a comma, between commas", 'Reference,Result,ReportID\n"1,200","1,290",0\n"2,400","2,510",1\n', { biasLimit: 5, independentUnit: "ReportID" }, "INVALID_STUDY patworks:validation:Numeric", /Result .*row 1 has "1,290" \(commas separate the columns.*1200, not 1,200\)/],
    ["such a cell beside whole numbers", 'Reference,Result\n980,981\n1200,"1,201"\n', {}, "INVALID_STUDY patworks:validation:Numeric", /Result .*row 2 has "1,201"/],
    ["one ScanID twice", { ...good, ScanID: ["a", "b", "a"] }, {}, "DUPLICATE_ID patworks:validation:ScanID", /"a" is in rows 1 and 3/],
    ["a scan without its ID", { ...good, ScanID: ["a", null, "c"] }, {}, "INVALID_STUDY patworks:validation:Identity", /ScanID.*row 2 has none/],
    ["an empty text as a laboratory", { ...good, Lab: ["a", " ", "c"] }, {}, "INVALID_STUDY patworks:validation:Identity", /Lab.*row 2 has an empty text/],
    ["a role of its own", { ...good, Role: ["validation", "Blank", "blank"] }, {}, "INVALID_STUDY patworks:validation:Role", /row 2 has "Blank"/],
    ["a report of two roles", { ...good, ReportID: [1, 1, 2], Reference: [1, 1, 1], Role: ["blank", "validation", "blank"] }, {}, "INVALID_STUDY patworks:validation:MixedReport", /same Role; "1" has blank in row 1 and validation in row 2/],
    ["a report of two references", { ...good, ReportID: ["x", "y", "x"] }, {}, "INVALID_STUDY patworks:validation:MixedReport", /same Reference; "x" has 1 in row 1 and 3 in row 3/],
    ["a report of two levels", { Result: [1, 2], Level: ["low", "high"], ReportID: [1, 1] }, {}, "INVALID_STUDY patworks:validation:MixedReport", /same Level/],
    ["a report half of whose scans have a laboratory", { Result: [1, 2], Lab: ["A", null], ReportID: [1, 1] }, {}, "INVALID_STUDY patworks:validation:MixedReport", /same Lab; "1" has A in row 1 and none in row 2/],
    ["a report of two units", { Result: [1, 2], Batch: ["A", "B"], ReportID: [1, 1] }, { independentUnit: "Batch" }, "INVALID_STUDY patworks:validation:MixedReport", /same Batch/],
    ["a unit that is no column", good, { independentUnit: "Batch" }, "INVALID_OPTION patworks:validation:Unit", /no column "Batch"/],
    ["a unit by the heading that columnMap changes", { PAT: [1, 2], HPLC: [1, 2], Batch: ["a", "b"] }, { columnMap: { Result: "PAT", Reference: "HPLC", Preparation: "Batch" }, independentUnit: "Batch" }, "INVALID_OPTION patworks:validation:Unit", /columnMap gives your column "Batch" the name Preparation; write independentUnit: "Preparation"/],
    ["the results as unit, by their own heading", { PAT: [1, 2] }, { columnMap: { Result: "PAT" }, independentUnit: "PAT" }, "INVALID_OPTION patworks:validation:Unit", /independent of each other.*; PAT does not/],
    ["the reference as unit", good, { independentUnit: "Reference" }, "INVALID_OPTION patworks:validation:Unit", /independent of each other/],
    ["a map to a name that is not read", good, { columnMap: { Results: "Result" } }, "INVALID_STUDY patworks:validation:Mapping", /"Results" is no column/],
    ["a map from a column that is not there", good, { columnMap: { Result: "PAT" } }, "INVALID_STUDY patworks:validation:Mapping", /"PAT".*columns are Result, Reference/],
    ["a map that gives one column two meanings", good, { columnMap: { Result: "Result", Signal: "Result" } }, "INVALID_STUDY patworks:validation:Mapping", /both Result and Signal/],
    ["a map that makes two columns of one name", { ...good, PAT: [1, 2, 3] }, { columnMap: { Result: "PAT" } }, "INVALID_STUDY patworks:validation:Mapping", /two columns Result/],
    ["one simulated study", good, { numSimulations: 1 }, "INVALID_OPTION patworks:validation:Simulations", /at least 2/],
    ["a limit below 0", good, { biasLimit: -1 }, "INVALID_OPTION patworks:validation:Limit", /biasLimit.*got -1/],
    ["an infinite limit", good, { linearityLimit: Infinity }, "INVALID_OPTION patworks:validation:Limit", /linearityLimit/],
    ["a variance ratio of 0", good, { varianceRatio: 0 }, "INVALID_OPTION patworks:validation:Limit", /varianceRatio.*got 0/],
    ["limits of the slope the wrong way round", good, { slopeLimits: [1.1, 0.9] }, "INVALID_OPTION patworks:validation:Limit", /slopeLimits.*got \[1.1, 0.9\]/],
    ["half a pair of limits", good, { interceptLimits: [NaN, 1] }, "INVALID_OPTION patworks:validation:Limit", /interceptLimits/],
    ["three limits", good, { slopeLimits: [1, 2, 3] }, "INVALID_OPTION", /two numbers/],
    ["a confidence of 1", good, { confidence: 1 }, "INVALID_OPTION", /between 0 and 1/],
    ["a scope that is none", good, { scope: "lab" }, "INVALID_OPTION", /"reproducibility"; got "lab"/],
    ["half a scan", good, { scansPerResult: 0.5 }, "INVALID_OPTION", /scansPerResult.*got 0.5/],
    ["a seed below 0", good, { seed: -1 }, "INVALID_OPTION", /seed/],
    ["precisionByLevel as text", good, { precisionByLevel: "yes" }, "INVALID_OPTION", /precisionByLevel/],
    ["an option it does not have", good, { InterruptFcn: () => {} }, "INVALID_OPTION", /InterruptFcn/],
  ];
  for (const [what, study, options, code, words] of cases) {
    const said = await refusal(() => assess(study, options));
    check(`${what}: ${code}`, said.startsWith(`${code}: `) && words.test(said), said);
  }
  check("null, as JSON writes it, is no limit", text((await assess(good, { biasLimit: null, slopeLimits: [null, null] })).criteria) === "[]");
  const part = await without("method-performance.js", (other) => saidBy(other.assessMethodPerformance(good)));
  check("where its file cannot be had, that is said", /^LOAD_FAILED: .*method's performance did not load/.test(part), part);
}

finish();

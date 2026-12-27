#!/usr/bin/env node
// pw.doe.design and pw.doe.designSpaceMC through the public API
// (web/patworks.js) on the built WebAssembly modules:
//
// 1. every case of doe_patworks.json (tools/extract_doe_fixtures.py: the
//    tests of DOEDesignTest and DOEBudgetBoundaryTest and the design-space
//    tests of MonteCarloSuiteTest and AxisAndBugFixesTest), asserting what
//    the MATLAB tests assert;
// 2. the independent NumPy/SciPy reference doe_reference.json
//    (tools/make_doe_reference.py): the rows MathWorks prints, Box-Behnken
//    plans from a second reading of the 1960 paper, alias groups, Latin
//    hypercubes and run orders from NumPy's uniforms, D-optimal plans
//    against exhaustive search, Hadamard's bound and another search, the
//    design space against NumPy's normals in the same order and against the
//    exact t distributions;
// 3. the API's own contract: refusals and their codes, the constraint
//    function, blocks, progress and stopping, what planRunSheet, exportPlan,
//    joinSpectra and optimizeCandidates make of a plan, and timings.
//
// The determinant of a D-optimal plan is computed here from the runs it
// returns, with a model matrix and an elimination of this file's own.
//
//   node tools/check_doe.mjs          (VERBOSE=1 lists every check)
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { atStart, saidBy, without } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const P = JSON.parse(readFileSync(fixtures + "doe_patworks.json", "utf8"));
const R = JSON.parse(readFileSync(fixtures + "doe_reference.json", "utf8"));
const { design, designSpaceMC } = pw.doe;

let failures = 0;
let checks = 0;
const check = (what, ok, detail = "") => {
  checks++;
  if (!ok) failures++;
  if (!ok || process.env.VERBOSE) console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail !== "" ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}`);
const same = (what, actual, expected) => check(what, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)?.slice(0, 300)}\n         want ${JSON.stringify(expected)?.slice(0, 300)}`);
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
/** `run` is refused with this PATworks id (short form) and code. */
const refused = async (what, run, id, code = "INVALID_OPTION") => {
  const { error } = await outcome(run);
  check(`${what}: ${id}, ${code}`, error?.details?.id === (id.includes(":") ? id : `patworks:doe:${id}`) && error.code === code, error ? `${error.code}: ${error.message}` : "no error");
};
const num = (v) => (v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v === null ? NaN : v);
const flat = (rows) => rows.flat(Infinity).map(num);
const worst = (a, b) => (a.length === b.length ? a.reduce((w, v, i) => Math.max(w, Math.abs(v - b[i])), 0) : Infinity);
const isPermutation = (order, n) => order.length === n && order.slice().sort((a, b) => a - b).every((v, i) => v === i + 1);
const range = (n) => Array.from({ length: n }, (_, i) => i);

const unit = (p, options = {}) => pw.doe.factorSchema(range(p).map((k) => `x${k + 1}`), options);
const schemaOf = (factors) =>
  pw.doe.factorSchema(factors.map((f) => f.name), {
    types: factors.map((f) => f.type),
    bounds: factors.map((f) => (f.bounds ? f.bounds.map(num) : [NaN, NaN])),
    levels: factors.map((f) => f.levels ?? null),
    mixtureGroups: factors.map((f) => f.group ?? ""),
  });
/** Rows of values (labels as text) as row objects. */
const table = (schema, rows) => (rows ? rows.map((r) => Object.fromEntries(schema.names.map((n, k) => [n, r[k]]))) : null);
const rowsOf = (schema, runs) => runs.map((r) => schema.names.map((n) => r[n]));
const optionsOf = (schema, o) => {
  const { forcedRuns, candidates, ...rest } = o;
  return { ...rest, ...(forcedRuns ? { forcedRuns: table(schema, forcedRuns) } : {}), ...(candidates ? { candidates: table(schema, candidates) } : {}) };
};

/** log det(X'X) of coded runs under a default model: this file's own arithmetic. */
function logDet(schema, codedRuns, model) {
  const last = new Map();
  schema.types.forEach((t, k) => t === "mixture" && last.set(schema.mixtureGroups[k], k));
  const basis = schema.names.flatMap((name, k) => {
    if (schema.types[k] === "categorical") return schema.levels[k].slice(1).map((_, i) => ({ name, square: false, of: (r) => (r[name] === i + 2 ? 1 : 0) }));
    return [...last.values()].includes(k) ? [] : [{ name, square: true, of: (r) => r[name] }];
  });
  const rows = codedRuns.map((r) => {
    const b = basis.map((f) => f.of(r));
    const row = [1, ...b];
    if (model !== "linear") basis.forEach((f, i) => basis.slice(i + 1).forEach((g, j) => f.name !== g.name && row.push(b[i] * b[i + 1 + j])));
    if (model === "quadratic") basis.forEach((f, i) => f.square && row.push(b[i] ** 2));
    return row;
  });
  const q = rows[0].length;
  const M = range(q).map((a) => range(q).map((b) => rows.reduce((s, r) => s + r[a] * r[b], 0)));
  let sum = 0;
  for (let k = 0; k < q; k++) {
    if (!(M[k][k] > 1e-10)) return -Infinity;
    sum += Math.log(M[k][k]);
    for (let i = k + 1; i < q; i++) {
      const f = M[i][k] / M[k][k];
      for (let j = k; j < q; j++) M[i][j] -= f * M[k][j];
    }
  }
  return sum;
}

section("The first call, before the extras module is loaded");
{
  const blocks = ["a", "a", "b", "b"];
  const forced = [{ x1: 0.5, x2: 0.5 }];
  const early = design(unit(2), { blocks });
  const other = design(unit(2), { forcedRuns: forced });
  blocks[0] = "z";
  forced[0].x1 = 0.25;
  same("uses the arguments as they were when it was called", [(await early).blocks[0], (await other).physicalRuns[0].x1], ["a", 0.5]);
}

section("PATworks' tests of design");
const upstream = async (test, more = {}) => {
  const c = P.design[test];
  const schema = schemaOf(c.factors);
  return { c, schema, plan: await design(schema, { ...optionsOf(schema, c.options), ...more }) };
};
{
  const { plan } = await upstream("fullFactorialContainsEveryKnownCorner");
  for (const [t, ph] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) check(`the corner ${t}, ${ph} once`, plan.codedRuns.filter((r) => r.Temperature === t && r.pH === ph).length === 1);
  same("standard order when not randomised", plan.runOrder, [1, 2, 3, 4]);
}
{
  const { plan } = await upstream("levelsCategoricalFactorsAndReplicatesAreExplicit");
  same("levels x labels x 2: 12 runs, 6 groups, indices 1 and 2 six times each", [plan.physicalRuns.length, Math.max(...plan.replicateGroup), ...[1, 2].map((k) => plan.replicateIndex.filter((v) => v === k).length)], [12, 6, 6, 6]);
  check("labels come back as text", plan.physicalRuns.every((r) => typeof r.Catalyst === "string") && plan.codedRuns.every((r) => Number.isInteger(r.Catalyst)));
}
{
  const { c, schema, plan } = await upstream("centersForcedRowsAndBudgetHaveNoSilentOverrun");
  same("7 runs, the forced one first, two centres last", [plan.physicalRuns.length, plan.physicalRuns[0], plan.runTypes], [7, { Temperature: 35, pH: 5 }, ["forced", ...Array(4).fill("design"), "center", "center"]]);
  await refused("a budget the family does not meet", () => design(schema, c.also[0]), c.error);
}
{
  const { plan } = await upstream("latinHypercubeHasOneValuePerStratum");
  for (const name of ["Temperature", "pH"]) check(`one ${name} per stratum`, isPermutation(plan.codedRuns.map((r) => Math.floor(((r[name] + 1) / 2) * 9) + 1), 9));
  check("inside the bounds", plan.physicalRuns.every((r) => r.Temperature >= 20 && r.Temperature <= 80));
}
{
  const one = await upstream("localSeedDoesNotConsumeTheCallerStream");
  const two = await upstream("localSeedDoesNotConsumeTheCallerStream");
  same("a seed repeats its plan", one.plan.physicalRuns.concat(one.plan.runOrder), two.plan.physicalRuns.concat(two.plan.runOrder));
}
{
  const { c, schema, plan } = await upstream("runIDsDoNotDependOnRandomizedOrder");
  const second = await design(schema, c.also[0]);
  same("two seeds: the same runs and ids", [plan.physicalRuns, plan.runIds], [second.physicalRuns, second.runIds]);
  check("and orders that are permutations", isPermutation(plan.runOrder, 4) && isPermutation(second.runOrder, 4));
}
{
  const { plan } = await upstream("blocksAndWholePlotsRemainContiguous");
  const { runs } = pw.doe.planRunSheet(plan);
  const changes = (v) => v.slice(1).filter((x, i) => x !== v[i]).length;
  same("blocks in order, one change of Temperature in each", [runs.map((r) => r.Block), changes(runs.slice(0, 4).map((r) => r.Temperature)), changes(runs.slice(4).map((r) => r.Temperature))], [[1, 1, 1, 1, 2, 2, 2, 2], 1, 1]);
}
{
  const { plan } = await upstream("constrainedMixtureLatticeStaysOnSimplex");
  check("every blend sums to one, within its bounds", plan.physicalRuns.every((r) => Math.abs(r.A + r.B + r.C - 1) <= 1e-12 && r.A >= 0.2 - 1e-12 && Math.max(r.A, r.B, r.C) <= 0.8 + 1e-12));
}
{
  const c = P.design.constraintsCannotBeSilentlyIgnored;
  await refused("a constraint nothing meets", () => design(schemaOf(c.factors), { ...c.options, constraint: (runs) => runs.map((r) => r.Temperature < 0) }), c.error, "EMPTY");
  const d = P.design.rankDeficientDOptimalCandidateSetFailsClearly;
  const schema = schemaOf(d.factors);
  await refused("candidates that cannot identify the model", () => design(schema, optionsOf(schema, d.options)), d.error, "RANK_DEFICIENT");
}
{
  const { plan } = await upstream("fractionalFactorialUsesAnExplicitGenerator");
  check("a b ab: 4 runs, C = A B", plan.codedRuns.length === 4 && plan.codedRuns.every((r) => Math.abs(r.C - r.A * r.B) <= 1e-14));
}
{
  const { schema, plan } = await upstream("centralCompositeUsesBoundedFaceCenteredAxialPoints");
  const coded = rowsOf(schema, plan.codedRuns);
  same("faced composite: 10 runs within the bounds, two centres", [coded.length, coded.flat().every((v) => Math.abs(v) <= 1 + 1e-14), coded.filter((r) => r.every((v) => v === 0)).length], [10, true, 2]);
}
{
  const { schema, plan } = await upstream("boxBehnkenUsesTheInstalledStatisticsEngine");
  same("Box-Behnken, 3 factors: 13 runs, one centre", [plan.codedRuns.length, rowsOf(schema, plan.codedRuns).filter((r) => r.every((v) => v === 0)).length], [13, 1]);
  const six = await upstream("sixFactorBoxBehnkenFitsItsActualFortyEightRunBudget");
  check("Box-Behnken, 6 factors: 48 runs under a cap of 50", six.plan.physicalRuns.length === 48);
  const c = P.design.aCapBelowTheActualBoxBehnkenSizeStillRejects;
  await refused("and not under a cap of 47", () => design(schemaOf(c.factors), c.options), c.error, "TOO_LARGE");
}
{
  const { plan } = await upstream("dOptimalRetainsForcedRowsAndFitsTheRunBudget");
  same("D-optimal: 5 runs, the forced one first, rank 3", [plan.physicalRuns.length, plan.physicalRuns[0], plan.diagnostics.rank], [5, { Temperature: 35, pH: 5 }, 3]);
}

section("Fixed families against published rows");
for (const c of R.published.fracfact) {
  const p = c.rows[0].length;
  const plan = await design(unit(p), { family: "fractional-factorial", generators: c.generators });
  same(`fracfact "${c.generators}": ${c.rows.length} printed rows of ${c.of}`, [rowsOf(plan.schema, plan.codedRuns).slice(0, c.rows.length), plan.codedRuns.length], [c.rows, c.of]);
}
same("ccdesign(3), faced: the printed rows", rowsOf(unit(3), (await design(unit(3), { family: "central-composite" })).codedRuns), R.published.ccdesign3faced);
for (const c of R.boxBehnken) {
  const k = c.factors;
  const plan = await design(unit(k), { family: "box-behnken" });
  const expected = c.rows.map((r) => [...r].map((s) => ({ "-": -1, "+": 1 })[s] ?? 0));
  check(`Box-Behnken, ${k} factors: ${c.rows.length} runs of the paper's blocks`, JSON.stringify(rowsOf(plan.schema, plan.codedRuns)) === JSON.stringify(expected));
  if (k > 7) continue;
  for (const [centerPoints, short] of [[0, 1], [1, 0]]) {
    const { diagnostics: d } = await design(unit(k), { family: "box-behnken", model: "quadratic", centerPoints });
    same(`  the quadratic with ${centerPoints} centre runs is ${short} short of full rank`, [d.numTerms, d.numTerms - d.rank, d.isFullRank], [c.quadraticTerms, short, short === 0]);
  }
}
for (const c of R.confounding) {
  const p = c.rows[0].length;
  const plan = await design(unit(p), { family: "fractional-factorial", generators: c.generators });
  const effects = plan.provenance.confounding;
  const terms = effects.map((e) => e.term);
  const text = effects.map((_, e) => c.groups.find((g) => g.includes(e)).map((i) => terms[i]).join(" + "));
  same(`aliases of "${c.generators}"`, [rowsOf(plan.schema, plan.codedRuns), effects.map((e) => e.confounding)], [c.rows, text]);
}

section("Latin hypercubes, blocks and whole plots from NumPy's uniforms");
for (const c of R.random) {
  const p = c.factors;
  const plan = await design(unit(p, c.levels === 3 ? { levels: Array(p).fill([-1, 0, 1]) } : {}), {
    family: c.family,
    seed: c.seed,
    replicates: c.replicates,
    numRuns: c.numRuns ?? null,
    forcedRuns: c.forced ? [Object.fromEntries(range(p).map((k) => [`x${k + 1}`, 0.5]))] : null,
    blocks: c.blocks ? [...c.blocks] : null,
    hardToChange: (c.hard ?? []).map((k) => `x${k + 1}`),
  });
  const w = worst(rowsOf(plan.schema, plan.codedRuns).flat(), flat(c.coded));
  check(`${c.name}: settings (worst ${w.toExponential(1)}, AbsTol 1e-14)`, w <= 1e-14);
  same(`${c.name}: run order`, plan.runOrder, c.runOrder.map((i) => i + 1));
}

section("D-optimal plans, the determinant computed here from the runs");
for (const c of R.dOptimal) {
  const schema = schemaOf(c.factors);
  const rare = ["3^3 quadratic n=14", "3^4 quadratic n=18"].includes(c.name); // 1 start in 90 and in 30 finds these
  const search = async (numStarts, seed) => {
    const plan = await design(schema, {
      family: "d-optimal",
      numRuns: c.numRuns,
      model: c.model,
      replicates: c.replicates,
      avoidDuplicates: c.avoidDuplicates,
      forcedRuns: c.forced.length ? table(schema, c.forced) : null,
      candidates: table(schema, c.candidates),
      constraint: c.constraint ? (runs) => runs.map((r) => schema.names.reduce((s, n) => s + r[n], 0) <= 1) : null,
      numStarts,
      seed,
    });
    return { plan, value: logDet(schema, plan.codedRuns, c.model) };
  };
  const t = performance.now();
  const starts = rare || c.method === "search" ? 1000 : 100;
  const { plan, value } = await search(starts, 2300);
  const ms = performance.now() - t;
  const { startsAtBest, unfinishedStarts, selectedCandidateIndices } = plan.provenance;
  check(`${c.name}: log det ${value.toFixed(9)}, ${c.method === "search" ? "not below" : "equal to"} ${c.logDet.toFixed(9)} by more than 1e-8 (${startsAtBest} of ${starts} starts)`, c.method === "search" ? value > c.logDet - 1e-8 : Math.abs(value - c.logDet) < 1e-8);
  if (value > c.logDet + 1e-8) console.log(`    ${c.name}: a better plan than the reference's (${value}); update the reference.`);
  if (c.method === "search" || rare) console.log(`    ${c.name}, ${starts} starts: ${ms.toFixed(0)} ms`);
  check(`${c.name}: the diagnostics' log det is that of the runs`, Math.abs(plan.diagnostics.logDetInformation - value) < 1e-9);
  const chosen = (c.numRuns - c.forced.length) / c.replicates;
  const groups = Math.max(...plan.replicateGroup);
  same(`${c.name}: runs, chosen candidates, distinct settings, starts cut short`, [plan.physicalRuns.length, selectedCandidateIndices.length, c.avoidDuplicates ? groups : null, unfinishedStarts], [c.numRuns, chosen, c.avoidDuplicates ? c.forced.length + chosen : null, 0]);
  if (c.forced.length) check(`${c.name}: the forced runs come first`, worst(rowsOf(schema, plan.physicalRuns).slice(0, c.forced.length).flat(), flat(c.forced)) < 1e-12);
  // The default, 10 starts: a smoke test, not a claim of optimality.
  for (const seed of [2300, 1, 2]) {
    const d = await search(10, seed);
    const efficiency = Math.exp((d.value - c.logDet) / c.terms);
    check(`${c.name}, 10 starts, seed ${seed}: D-efficiency ${efficiency.toFixed(4)} of at least 0.98`, efficiency >= 0.98);
  }
}

section("Design space: NumPy's normals in the same order, and the exact t");
const surfaceOf = async (m) => {
  const schema = schemaOf(m.factors);
  return pw.doe.fitResponseSurface(schema, table(schema, m.runs), m.y, { model: m.model });
};
const columns = (grids) => grids.map((g) => g.X);
/** A grid's values in gridTable's order (the second factor fastest). */
const listed = (g) => (g.cols === 1 ? Array.from(g.X) : range(g.cols).flatMap((j) => range(g.rows).map((i) => g.X[i * g.cols + j])));
for (const c of R.designSpace) {
  const models = await Promise.all(c.models.map(surfaceOf));
  // One case with null for no limit, one model not in a list.
  const specs = c.specs.map((r) => r.map((v) => (typeof v === "string" ? null : v)));
  const input = models.length === 1 ? models[0] : models;
  const ds = await designSpaceMC(input, specs, c.options);
  const draws = c.options.numSimulations;
  const q = specs.length;
  const joint = listed(ds.jointProbability);
  const marginal = ds.marginalProbability.map(listed);
  same(`${c.name}: points and feasible ones`, [ds.gridTable.length, listed(ds.feasible).flatMap((v, i) => (v ? [i] : []))], [c.points, c.feasible]);
  same(`${c.name}: joint counts`, c.feasible.map((i) => Math.round(joint[i] * draws)), c.joint);
  same(`${c.name}: marginal counts`, c.feasible.map((i) => marginal.map((m) => Math.round(m[i] * draws))), c.marginal);
  const sd = flat(c.sd);
  for (const [what, m, want] of [["mean", ds.meanPredictions, flat(c.mean)], ["SD", ds.predictionSD, sd]]) {
    const got = c.feasible.flatMap((i) => Array.from(m.X.subarray(i * q, (i + 1) * q)));
    const w = Math.max(...want.map((v, k) => Math.abs(got[k] - v) / Math.max(sd[k], Math.abs(v))));
    check(`${c.name}: ${what} (worst ${w.toExponential(1)}, RelTol 1e-9)`, got.length === want.length && w <= 1e-9);
  }
  same(`${c.name}: warnings`, ds.warnings.map((w) => /\((patworks:[\w:]+)\)$/.exec(w)?.[1]), c.warnings);
  const top = Math.max(...joint);
  const { jointProbability, ...best } = ds.bestOperatingPoint;
  same(`${c.name}: the first best point`, [best, jointProbability], [ds.gridTable[joint.indexOf(top)], top]);
  if (!c.exact) continue;
  // The method, whatever the draws: 4.5 standard errors at this seed.
  const many = 40000;
  const big = await designSpaceMC(input, specs, { ...c.options, numSimulations: many });
  const off = (got, want) => Math.max(...got.map((g, i) => Math.abs(g - want[i]) / Math.max(Math.sqrt((want[i] * (1 - want[i])) / many), 1 / many)));
  const w = Math.max(off(listed(big.jointProbability), flat(c.exact.joint)), ...big.marginalProbability.map((g, r) => off(listed(g), c.exact.marginal.map((row) => num(row[r])))));
  check(`${c.name}: ${many} draws against the exact t, worst ${w.toFixed(2)} of at most 4.5 standard errors`, w < 4.5);
}

{
  const runs = range(12).map((i) => ({ x1: (i % 3) - 1 }));
  const noise = range(12).map((i) => Math.sin(5 * i));
  const [a, b] = [noise.map((e) => 1e9 + 1e3 * e), noise.map((e, i) => 1 + e + 0.01 * Math.cos(i))];
  const fit = (y) => pw.doe.fitResponseSurface(unit(1), runs, y);
  const o = { gridSize: 5, numSimulations: 2000 };
  const open = await designSpaceMC(await fit(a), [[0, null]], o);
  const least = await designSpaceMC(await fit(a.map((v) => -v)), [[null, 0]], o);
  check("null is no limit, however large the response", [...open.jointProbability.X, ...least.jointProbability.X].every((p) => p === 1) && open.specs[0][1] === Infinity && least.specs[0][0] === -Infinity);
  // Correlated responses: one model draws them together, separate models do
  // not and, as in PATworks, give no warning (README and help say so).
  const limits = [[1e9, null], [1, null]];
  const together = await designSpaceMC(await fit(a.map((v, i) => [v, b[i]])), limits, o);
  const apart = await designSpaceMC([await fit(a), await fit(b)], limits, o);
  const gain = (ds) => Math.max(...ds.jointProbability.X.map((p, i) => Math.abs(p - ds.marginalProbability[0].X[i] * ds.marginalProbability[1].X[i])));
  check(`one model: the joint probability is up to ${gain(together).toFixed(2)} from the product of the two; separate models: ${gain(apart).toFixed(2)}`, gain(together) > 0.15 && gain(apart) < 0.05);
  same("neither warns", [together.warnings, apart.warnings], [[], []]);
}

section("PATworks' tests of designSpaceMC");
{
  const c = P.designSpace.designSpaceJointProbabilityUsesResidualCovariance;
  const ds = await designSpaceMC(await surfaceOf(c), c.specs.map((r) => r.map(num)), c.options);
  const marginal = columns(ds.marginalProbability).map((m) => m[c.point]);
  const joint = ds.jointProbability.X[c.point];
  check(`joint ${joint.toFixed(4)} against ${c.joint.toFixed(4)}, marginals too (AbsTol ${c.absTol})`, Math.abs(joint - c.joint) <= c.absTol && worst(marginal, c.marginal) <= c.absTol);
  check("the joint probability is not the product of the marginals", joint - marginal[0] * marginal[1] > 0.05);
  same("one factor: grids of one column, no second axis", [ds.jointProbability.rows, ds.jointProbability.cols, ds.grid1.X[1] === ds.axis1[1], ds.grid2, ds.axis2.length, ds.gridTable[2].Temperature], [5, 1, true, null, 0, ds.axis1[2]]);
}
{
  const c = P.designSpace.designSpaceMCAndPlotCaptureJointMultiCQACompliance;
  const model = await surfaceOf(c);
  const ds = await designSpaceMC([model], c.specs, c.options);
  const J = ds.jointProbability;
  same("25 x 25 grids of the two responses named", [J.rows, J.cols, ds.marginalProbability.length, ds.responseNames, ds.plotFactors], [25, 25, 2, ["Assay", "Impurity"], ["Temperature", "Speed"]]);
  check(`design space fraction ${ds.designSpaceFraction.toFixed(3)} between 0.05 and 0.95`, ds.designSpaceFraction > 0.05 && ds.designSpaceFraction < 0.95);
  check("joint at most each marginal; inside where it is at least minProbability", J.X.every((p, i) => ds.marginalProbability.every((m) => p <= m.X[i] + 1e-12) && ds.inDesignSpace.X[i] === Number(p >= 0.9)));
  // Orientation: rows the second factor, columns the first; the table lists the second fastest.
  check("rows are the second factor, columns the first", range(625).every((k) => ds.grid1.X[k] === ds.axis1[k % 25] && ds.grid2.X[k] === ds.axis2[Math.floor(k / 25)]) && range(625).every((r) => ds.gridTable[r].Temperature === ds.axis1[Math.floor(r / 25)] && ds.gridTable[r].Speed === ds.axis2[r % 25]));
  const { prediction } = await model.predict(ds.gridTable);
  const at = (i, j) => (ds.meanPredictions.X[(j * 25 + i) * 2] - prediction.X[(j * 25 + i) * 2]) / ds.predictionSD.X[(j * 25 + i) * 2];
  check("the simulated means are the model's predictions, within 5 standard errors", range(625).every((k) => Math.abs(at(Math.floor(k / 25), k % 25)) < 5 / Math.sqrt(2000)));
  const best = J.X.indexOf(Math.max(...J.X));
  check("the best point lies at its cell of the grid", J.X[best] === ds.bestOperatingPoint.jointProbability && J.X[ds.axis2.indexOf(ds.bestOperatingPoint.Speed) * 25 + ds.axis1.indexOf(ds.bestOperatingPoint.Temperature)] === J.X[best]);
  c.specs.forEach(([low, high], r) => {
    const m = ds.marginalProbability[r].X;
    const mean = m.reduce((a, b) => a + b) / 625;
    const { cqa, lsl, usl, meanGridCompliance, minGridCompliance, maxGridCompliance } = ds.summaryTable[r];
    check(`the summary of ${ds.responseNames[r]}: its limits; mean, least and largest marginal probability`, cqa === ds.responseNames[r] && lsl === num(low ?? -Infinity) && usl === num(high ?? Infinity) && Math.abs(meanGridCompliance - mean) < 1e-12 && minGridCompliance === Math.min(...m) && maxGridCompliance === Math.max(...m));
  });
  // Another limit than the default: more points, by the same draws.
  const lower = await designSpaceMC([model], c.specs, { ...c.options, minProbability: 0.6 });
  const within = lower.jointProbability.X.filter((p) => p >= 0.6).length;
  check(`minProbability 0.6: ${within} points inside, ${Math.round(625 * ds.designSpaceFraction)} at 0.9`, lower.minProbability === 0.6 && lower.jointProbability.X.every((p, i) => p === J.X[i] && lower.inDesignSpace.X[i] === Number(p >= 0.6)) && lower.designSpaceFraction === within / 625 && within > 625 * ds.designSpaceFraction);
}
{
  const c = P.designSpace.designSpaceClosesUnvariedMixtureFactors;
  const ds = await designSpaceMC(await surfaceOf(c), c.specs[0], c.options); // one response: [low, high] alone
  check("every grid row's blend sums to one, B and C sharing alike", ds.gridTable.every((r) => Math.abs(r.A + r.B + r.C - 1) <= 1e-12 && Math.abs(r.B - r.C) <= 1e-12));
  const J = ds.jointProbability;
  check("A below 0.4: not feasible, probability 0, NaN mean and SD, outside the design space", range(121).every((k) => {
    const [i, j] = [Math.floor(k / 11), k % 11];
    const open = ds.axis1[j] < 0.4 - 1e-9;
    const row = j * 11 + i;
    return ds.feasible.X[k] === Number(!open) && (!open || (J.X[k] === 0 && ds.inDesignSpace.X[k] === 0 && Number.isNaN(ds.meanPredictions.X[row]) && Number.isNaN(ds.predictionSD.X[row])));
  }));
}

section("Refusals");
{
  const s = unit(2);
  const mixed = pw.doe.factorSchema(["x", "c"], { types: ["continuous", "categorical"], levels: [null, ["P", "Q"]] });
  const blend = pw.doe.factorSchema(["A", "B"], { types: ["mixture", "mixture"] });
  const corners = [[-1, -1], [-1, 1], [1, -1], [1, 1], [0, 0], [0, 0]].map(([x1, x2]) => ({ x1, x2 }));
  const twoResponses = await pw.doe.fitResponseSurface(s, corners, corners.map((r, i) => [r.x1 + (i % 2), r.x2 - (i % 3)]), { model: "linear" });
  await refused("a family that does not exist", () => design(s, { family: "factorial" }), "MATLAB:validators:mustBeMember");
  await refused("a mixture in a factorial", () => design(blend), "UnsupportedFamily");
  await refused("no mixture in a mixture design", () => design(s, { family: "mixture" }), "UnsupportedFamily");
  for (const family of ["fractional-factorial", "central-composite", "box-behnken", "latin-hypercube"]) await refused(`a category in ${family}`, () => design(mixed, { family }), "UnsupportedFamily");
  await refused("Box-Behnken of two factors", () => design(s, { family: "box-behnken" }), "UnsupportedFamily");
  await refused("a central composite of one", () => design(unit(1), { family: "central-composite" }), "UnsupportedFamily");
  for (const numRuns of [0, 2.5, NaN, "8"]) await refused(`numRuns ${numRuns}`, () => design(s, { numRuns }), "RunBudget");
  for (const family of ["latin-hypercube", "d-optimal"]) await refused(`${family} without numRuns`, () => design(s, { family }), "RunBudget");
  await refused("fewer runs than terms", () => design(s, { family: "d-optimal", numRuns: 2 }), "RunBudget");
  await refused("a centre with a category", () => design(mixed, { centerPoints: 1 }), "CenterPoints");
  await refused("candidates of a factorial", () => design(s, { candidates: [{ x1: 0, x2: 0 }] }), "Candidates");
  for (const generators of ["", "a b", "a b -ab", "a b aa"]) await refused(`generators "${generators}"`, () => design(unit(3), { family: "fractional-factorial", generators }), "Generators");
  for (const [what, blocks] of [["too few", [1, 1, 1]], ["one missing", [1, 1, 2, null]], ["NaN", [1, 1, 2, NaN]], ["an empty text", ["a", "a", "b", ""]], ["numbers and texts", [1, 1, "b", "b"]], ["objects", [{}, {}, {}, {}]]]) await refused(`blocks: ${what}`, () => design(s, { blocks }), "Blocks");
  for (const hardToChange of [["y"], ["x1", "x1"], [1]]) await refused(`hardToChange ${JSON.stringify(hardToChange)}`, () => design(s, { hardToChange }), "HardToChange");
  // Why the responses of one model are drawn independently, with a warning: the reasons README gives.
  const [first, second] = [0, 1].map((k) => corners.map((r, i) => 5 + r.x1 - k * r.x2 + Math.sin(12.9 * (i + 1) * (k + 1))));
  for (const [why, independent, columns, runs = corners] of [
    ["two responses with 3 degrees of freedom: drawn jointly", false, [first, second]],
    ["fewer degrees of freedom than responses", true, [first, second], corners.slice(0, 4)],
    ["a response that repeats another", true, [first, first]],
    ["parts that add up to 100", true, [first, second, first.map((v, i) => 100 - v - second[i])]],
    ["a response of 0 in every run", true, [first, first.map(() => 0)]],
  ]) {
    const model = await pw.doe.fitResponseSurface(s, runs, runs.map((_, i) => columns.map((y) => y[i])), { model: "linear" });
    const { warnings } = await designSpaceMC(model, columns.map(() => [0, 100]), { gridSize: 5, numSimulations: 100 });
    same(`${why}: ${independent ? "drawn independently, with a warning" : "no warning of independent draws"}`, warnings.some((w) => w.includes("patworks:doe:IndependentResponses")), independent);
  }
  // A list with a hole is a list with a missing text: refused by the name of its option, wherever the hole is.
  for (const [where, hole] of [["first", [, "x1"]], ["last", Object.assign(["x1"], { length: 2 })], ["alone", Array(1)]]) {
    await refused(`hardToChange with a hole, ${where}`, () => design(s, { hardToChange: hole }), "HardToChange");
    await refused(`factor names with a hole, ${where}`, () => pw.doe.factorSchema(hole), "FactorNames");
    await refused(`responseNames with a hole, ${where}`, () => designSpaceMC(twoResponses, [[0, 1], [0, 1]], { gridSize: 5, numSimulations: 100, responseNames: hole }), "ResponseNames");
  }
  const typed = (more) => pw.doe.factorSchema(["x1", "x2"], more);
  for (const [what, bounds] of [["for the first factor", [, [0, 1]]], ["for the last factor", Object.assign(Array(2), { 0: [0, 1] })], ["for every factor", Array(2)], ["in place of a lower bound", [[, 1], [0, 1]]], ["in place of an upper bound", [[0, 1], Object.assign(Array(2), { 0: 0 })]]]) {
    await refused(`factorSchema: a hole in bounds ${what}`, () => typed({ bounds }), "FactorBounds");
  }
  await refused("factorSchema: a hole for the labels of a categorical factor", () => typed({ types: ["categorical", "continuous"], levels: [, [0, 1]] }), "FactorLevel");
  same("factorSchema: a hole for the levels of a numeric factor is none, as null", typed({ levels: [, [0, 1]] }).levels, typed({ levels: [null, [0, 1]] }).levels);
  await refused("a forced run outside the bounds", () => design(s, { forcedRuns: [{ x1: 0, x2: 1.5 }] }), "FactorBounds");
  await refused("a forced run with another column", () => design(s, { forcedRuns: [{ x1: 0, X2: 0 }] }), "FactorNames");
  await refused("a forced run with an unknown label", () => design(mixed, { forcedRuns: [{ x: 0, c: "R" }] }), "FactorLevel");
  await refused("a forced blend that does not sum to one", () => design(blend, { family: "mixture", forcedRuns: [{ A: 0.5, B: 0.6 }] }), "MixtureSum");
  await refused("exponents of one factor for two", () => design(s, { terms: [[0], [1]] }), "ModelTerms");
  await refused("17 factors at two levels", () => design(unit(17)), "CandidateBudget", "TOO_LARGE");
  await refused("10 factors at three levels", () => design(unit(10), { family: "d-optimal", numRuns: 20 }), "CandidateBudget", "TOO_LARGE");
  await refused("22 factors, though maxCandidates allows them", () => design(unit(22), { maxCandidates: 1e7 }), "TooLarge", "TOO_LARGE");
  await refused("1e12 replicates", () => design(s, { replicates: 1e12 }), "TooLarge", "TOO_LARGE");
  await refused("half a replicate", () => design(s, { replicates: 1.5 }), "MATLAB:validators:mustBeInteger");
  await refused("a seed of 2^32", () => design(s, { seed: 2 ** 32 }), "MATLAB:validators:mustBeLessThanOrEqual");
  await refused("too few distinct settings for the terms", () => design(s, { family: "d-optimal", numRuns: 4, replicates: 2 }), "RankDeficient", "RANK_DEFICIENT");
  for (const [what, options] of [["an unknown option", { numrun: 4 }], ["randomize as a number", { randomize: 1 }], ["onProgress as a text", { onProgress: "log" }]]) {
    const { error } = await outcome(() => design(s, options));
    check(`${what}: INVALID_OPTION`, error?.code === "INVALID_OPTION", error?.message ?? "no error");
  }
  check("PATworks' capitals work: Family, NumRuns, Seed", (await design(s, { Family: "latin-hypercube", NumRuns: 5, Seed: 1 })).physicalRuns.length === 5);

  const c = P.designSpace.designSpaceMCAndPlotCaptureJointMultiCQACompliance;
  const model = await surfaceOf(c);
  const o = { gridSize: 5, numSimulations: 150 };
  const ds = (models, specs, options) => () => designSpaceMC(models, specs, { ...o, ...options });
  for (const [what, models] of [["none", []], ["a plan", {}], ["null in the list", [model, null]]]) await refused(`models: ${what}`, ds(models, c.specs), "InvalidModels");
  for (const bad of [[2, 1], [1, 1], [NaN, 1], [1], ["1", 2]]) await refused(`limits ${JSON.stringify(bad)}`, ds(model, [bad, c.specs[1]]), "InvalidSpecs");
  await refused("one row of limits for two responses", ds(model, [c.specs[0]]), "SpecCountMismatch", "SHAPE_MISMATCH");
  const renamed = await pw.doe.fitResponseSurface(unit(2), range(9).map((i) => ({ x1: (i % 3) - 1, x2: Math.floor(i / 3) - 1 })), range(9).map((i) => i % 4));
  await refused("models over other factors", ds([model, renamed], [...c.specs, [0, 1]]), "SchemaMismatch", "SHAPE_MISMATCH");
  const saturated = await pw.doe.fitResponseSurface(unit(1), [{ x1: -1 }, { x1: 1 }], [1, 2]);
  await refused("a model without residual degrees of freedom", ds(saturated, [0, 1]), "InsufficientDFE", "FIT_FAILED");
  await refused("one name for two responses", ds(model, c.specs, { responseNames: ["one"] }), "ResponseNames");
  for (const plotFactors of [3, [1, 1], 0, 1.5, "speed", [null], ["Speed", "Temperature", "Speed"]]) await refused(`plotFactors ${JSON.stringify(plotFactors)}`, ds(model, c.specs, { plotFactors }), "InvalidPlotFactors");
  for (const [what, fixedValues] of [["a misspelled name", { speed: 200 }], ["a plotted factor", { Temperature: 60 }], ["a label for a number", { Speed: "fast" }], ["a list", { Speed: [200] }], ["NaN", { Speed: NaN }], ["null", { Speed: null }], ["an array", [200]], ["a Map", new Map([["Speed", 200]])], ["a misspelled Map", new Map([["speed", 200]])], ["a Date", new Date(0)], ["an object that inherits its values", Object.create({ Speed: 200 })]]) {
    await refused(`fixedValues: ${what}`, ds(model, c.specs, { plotFactors: "Temperature", fixedValues }), "FixedValues");
  }
  check("fixedValues without a prototype is a plain object too", (await ds(model, c.specs, { plotFactors: "Temperature", fixedValues: Object.assign(Object.create(null), { Speed: 200 }) })()).gridTable.every((r) => r.Speed === 200));
  await refused("a list of limits with a hole", ds(model, [c.specs[0], , c.specs[1]]), "InvalidSpecs");
  await refused("a list of models with a hole", ds([, model], c.specs), "InvalidModels");
  await refused("a fixed value outside the bounds", ds(model, c.specs, { plotFactors: 1, fixedValues: { Speed: 301 } }), "FactorBounds");
  await refused("251 x 251 points, 50000 draws, two responses", ds(model, c.specs, { gridSize: 251, numSimulations: 50000 }), "TooLarge", "TOO_LARGE");
  for (const [option, value, id] of [["gridSize", 4, "mustBePositive"], ["gridSize", 252, "mustBeLessThanOrEqual"], ["numSimulations", 99, "mustBePositive"], ["mode", "future", "mustBeMember"], ["minProbability", 1, "mustBeGreaterThan"]]) await refused(`${option} ${value}`, ds(model, c.specs, { [option]: value }), `MATLAB:validators:${id}`);
  const m = P.designSpace.designSpaceClosesUnvariedMixtureFactors;
  await refused("a part fixed where the others cannot make up the rest", ds(await surfaceOf(m), m.specs, { plotFactors: "T", fixedValues: { A: 0.2 } }), "InfeasibleMixture", "EMPTY");
}

section("Options: the defaults, what is refused by name, what is copied");
{
  const s = unit(2);
  const whole = (value) => JSON.stringify(value, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v, String) : typeof v === "number" ? String(v) : v));
  // Help and README name these defaults; an option left out is the default given.
  const designDefaults = { replicates: 1, centerPoints: 0, forcedRuns: null, candidates: null, constraint: null, generators: "", mixtureDegree: 3, numStarts: 10, avoidDuplicates: true, maxCandidates: 50000, randomize: true, blocks: null, hardToChange: [], seed: 2300, model: "linear", terms: null };
  const blend = pw.doe.factorSchema(["A", "B", "C"], { types: Array(3).fill("mixture") });
  for (const [schema, options] of [[s, {}], [s, { family: "d-optimal", numRuns: 6 }], [s, { family: "latin-hypercube", numRuns: 7 }], [blend, { family: "mixture" }]]) {
    const plan = await design(schema, options);
    const { family } = plan.provenance;
    check(`${family}: the plan of the defaults is that of the defaults given`, whole(plan) === whole(await design(schema, { family: "full-factorial", numRuns: null, ...designDefaults, ...options })));
    same(`${family}: the plan names its family, model, seed and settings`, [family, plan.model, plan.modelInfo.model, plan.provenance.seed, plan.provenance.randomized, plan.provenance.algorithmSettings], [options.family ?? "full-factorial", "linear", "linear", 2300, true, { generators: "", mixtureDegree: 3, numTries: 10, numStarts: 10, avoidDuplicates: true, maxCandidates: 50000 }]);
  }
  const bent = await design(s, { model: "interactions", centerPoints: 4 });
  same("another model is recorded as the plan's and its columns'", [bent.model, bent.modelInfo.model, bent.modelInfo.termNames.length], ["interactions", "interactions", 4]);
  same("a plan has one block, 1, and no prediction variances: diagnostics(plan) neither", [bent.blocks, bent.diagnostics.predictionVariance.length, (await pw.doe.diagnostics(bent)).predictionVariance.length], [Array(8).fill(1), 0, 0]);
  const model = await pw.doe.fitResponseSurface(s, bent.physicalRuns, bent.physicalRuns.map((r, i) => [r.x1 + Math.sin(i), r.x2 + Math.cos(3 * i)]), { model: "interactions" });
  const limits = [[-1, 1.5], [null, 1]];
  const space = await designSpaceMC(model, limits);
  same("designSpaceMC: 41 points per factor, 5000 draws, predictive, 0.9, seed 2300", [space.axis1.length, space.axis2.length, space.numSimulations, space.mode, space.minProbability, space.seed, space.responseNames, space.plotFactors], [41, 41, 5000, "predictive", 0.9, 2300, ["CQA 1", "CQA 2"], ["x1", "x2"]]);
  check("... and these defaults given are the same design space", whole(space) === whole(await designSpaceMC(model, limits, { plotFactors: null, fixedValues: null, gridSize: 41, numSimulations: 5000, mode: "predictive", minProbability: 0.9, responseNames: null, seed: 2300 })));

  // A number that is none, or out of range, is refused by the option's name, before the engine sees it.
  const o = { gridSize: 5, numSimulations: 100 };
  const byName = async (what, run, option, id, code = "INVALID_OPTION") => {
    const { error } = await outcome(run);
    check(`${what}: refused as ${option}, ${id ?? code}`, error?.code === code && error.details?.id === (id && (id.includes(":") ? id : `MATLAB:validators:${id}`)) && error.message.startsWith(`${option} `), error ? `${error.code}: ${error.message}` : "no error");
  };
  const numbers = [[-1, "mustBeNonnegative"], [1.5, "mustBeInteger"], ["2", "mustBeNumeric"], [null, "mustBeNumeric"], [NaN, "mustBeFinite", "NON_FINITE"], [Infinity, "mustBeFinite", "NON_FINITE"]];
  const counts = [[0, "mustBePositive"], ...numbers.map((row) => (row[0] === -1 ? [-1, "mustBePositive"] : row))];
  for (const [option, values] of [["replicates", counts], ["mixtureDegree", counts], ["numStarts", counts], ["maxCandidates", counts], ["centerPoints", numbers], ["seed", [...numbers, [2 ** 32, "mustBeLessThanOrEqual"]]]]) {
    for (const [value, id, code] of values) await byName(`design: ${option} ${JSON.stringify(value) === "null" ? value : JSON.stringify(value)}`, () => design(s, { [option]: value }), option, id, code);
  }
  const ends = [[0, "mustBeGreaterThan"], [1, "mustBeGreaterThan"], [-0.5, "mustBeGreaterThan"], [1.5, "mustBeGreaterThan"], ["0.5", "mustBeNumeric"], [NaN, "mustBeFinite", "NON_FINITE"]];
  for (const [option, values] of [["gridSize", [[4, "mustBePositive"], [5.5, "mustBeInteger"], [252, "mustBeLessThanOrEqual"], ["5", "mustBeNumeric"]]], ["numSimulations", [[99, "mustBePositive"], [100.5, "mustBeInteger"], ["100", "mustBeNumeric"]]], ["minProbability", ends], ["seed", [...numbers, [2 ** 32, "mustBeLessThanOrEqual"]]]]) {
    for (const [value, id, code] of values) await byName(`designSpaceMC: ${option} ${JSON.stringify(value) === "null" ? value : JSON.stringify(value)}`, () => designSpaceMC(model, limits, { ...o, [option]: value }), option, id, code);
  }
  for (const option of ["avoidDuplicates", "randomize"]) for (const value of [0, 1, "true", null]) await byName(`design: ${option} ${JSON.stringify(value)}`, () => design(s, { [option]: value }), option, undefined);
  for (const value of [1, null, ["a", "b"]]) await byName(`design: generators ${JSON.stringify(value)}`, () => design(s, { generators: value }), "generators", "patworks:doe:Generators");
  for (const family of ["factorial", 1, null]) await byName(`design: family ${JSON.stringify(family)}`, () => design(s, { family }), "family", "mustBeMember");
  for (const plotFactors of [[{}], true, Array(1), ["x1", null]]) await byName(`designSpaceMC: plotFactors ${JSON.stringify(plotFactors)}`, () => designSpaceMC(model, limits, { ...o, plotFactors }), "plotFactors", "patworks:doe:InvalidPlotFactors");
  for (const [what, specs] of [["a list of two holes", Array(2)], ["a limit left out", [Object.assign([0], { length: 2 }), [0, 1]]]]) await byName(`designSpaceMC: ${what}`, () => designSpaceMC(model, specs, o), "specs", "patworks:doe:InvalidSpecs");
  // The ends of each range are in it, and an empty table or list is none.
  const least = await designSpaceMC(model, limits, { ...o, minProbability: 1e-9, seed: 2 ** 32 - 1 });
  same("5 points, 100 draws, seed 4294967295 are allowed", [least.gridTable.length, least.numSimulations, least.seed], [25, 100, 2 ** 32 - 1]);
  same("so are 251 points", (await designSpaceMC(model, limits, { ...o, gridSize: 251, plotFactors: "x1" })).axis1.length, 251);
  same("and in design seed 4294967295, and one run in all", [(await design(s, { seed: 2 ** 32 - 1 })).provenance.seed, (await design(unit(1), { family: "latin-hypercube", numRuns: 1, terms: [[0]] })).physicalRuns.length], [2 ** 32 - 1, 1]);
  for (const [what, none] of [["candidates: []", { candidates: [] }], ["candidates: {}", { candidates: {} }], ["forcedRuns: []", { forcedRuns: [] }], ["blocks: []", { blocks: [] }]]) check(`${what} is none`, whole(await design(s, none)) === whole(await design(s)));
  same("an empty name of a response is kept, no names are CQA 1, CQA 2", [(await designSpaceMC(model, limits, { ...o, responseNames: ["", "b"] })).responseNames, (await designSpaceMC(model, limits, { ...o, responseNames: [] })).responseNames], [["", "b"], ["CQA 1", "CQA 2"]]);

  // Typed arrays do as lists, and the plan keeps its own copies.
  const half = await design(s, { terms: [Float64Array.of(0, 0), Uint8Array.of(1, 0)], blocks: Int32Array.of(7, 7, 5, 5) });
  same("terms and blocks as typed arrays", [half.terms, half.modelInfo.termNames, half.blocks, half.runOrder.slice(0, 2).sort()], [[[0, 0], [1, 0]], ["Intercept", "x1"], [7, 7, 5, 5], [1, 2]]);
  same("one label for a plan of one run", (await design(unit(1), { family: "latin-hypercube", numRuns: 1, terms: [[0]], blocks: "Mon" })).blocks, ["Mon"]);
  same("plotFactors and limits as typed arrays", (({ plotFactors, specs }) => [plotFactors, specs.map(([a, b]) => [a, String(b)])])(await designSpaceMC(model, [Float64Array.of(0, Infinity), [0, 1]], { ...o, plotFactors: Uint8Array.of(2, 1) })), [["x2", "x1"], [[0, "Infinity"], [0, "1"]]]);
  const own = { blocks: ["Mon", "Mon", "Tue", "Tue"], hardToChange: ["x1"], terms: [[0, 0], [1, 0], [0, 1]] };
  const plan = await design(s, own);
  const before = whole(plan);
  own.blocks.fill("Wed");
  own.hardToChange[0] = "x2";
  own.terms[1][0] = 9;
  check("the caller's lists changed afterwards leave the plan as it was", whole(plan) === before && plan.blocks[0] === "Mon");
  const names = ["one", "two"];
  const rows = [[-1, 1.5], [-2, 1]];
  const named = await designSpaceMC(model, rows, { ...o, responseNames: names });
  const was = whole(named);
  names[0] = "three";
  rows[0][0] = 0;
  check("and the design space", whole(named) === was && named.specs[0][0] === -1);
}

section("A caller's own plan");
{
  const s = unit(2);
  const plan = { schema: s, physicalRuns: [{ x1: 1, x2: -1 }, { x1: -1, x2: -1 }, { x1: 1, x2: -1 }] };
  const sheet = pw.doe.planRunSheet(plan).runs;
  same("runs alone: ids, one block, standard order, types and repeats are filled in", sheet, [[1, 2, 1], [2, 1, 1], [3, 2, 2]].map(([at, ReplicateGroup, ReplicateIndex]) => ({ RunID: `RUN-00000${at}`, Block: 1, StandardOrder: at, RunOrder: at, RunType: "design", ReplicateGroup, ReplicateIndex, ...plan.physicalRuns[at - 1] })));
  for (const what of ["planRunSheet", "exportPlan"]) {
    for (const bad of [undefined, null, "plan", 3, [plan]]) {
      const { error } = await outcome(async () => pw.doe[what](bad, "csv"));
      check(`${what} of ${JSON.stringify(bad)?.slice(0, 12)}: it needs a plan`, error?.code === "INVALID_OPTION" && error.message.startsWith(`${what}() needs a plan`), error ? `${error.code}: ${error.message}` : "no error");
    }
  }
  const good = { runIds: ["a", "b", "c"], runOrder: [2, 3, 1], blocks: ["p", "p", "q"], runTypes: ["design", "design", "own"], replicateGroup: [1, 2, 1], replicateIndex: [1, 1, 2] };
  same("fields given are used", pw.doe.planRunSheet({ ...plan, ...good }).runs.map((r) => [r.RunID, r.Block, r.StandardOrder, r.RunType, r.ReplicateGroup, r.ReplicateIndex]), [["b", "p", 2, "design", 2, 1], ["c", "q", 3, "own", 1, 2], ["a", "p", 1, "design", 1, 1]]);
  const wrong = {
    runIds: [["a", "b"], ["a", "b", ""], ["a", "b", 3], ["a", "b", "b"]],
    runOrder: [[1, 2], [1, 2, 2], [1, 2, 2.5], [0, 1, 2], [2, 3, 4], ["1", "2", "3"]],
    blocks: [["p", "q"], ["p", "q", ""], ["p", "q", null], [1, 2, NaN], [1, 2, Infinity]],
    runTypes: [["design"], ["design", "design", ""], ["design", "design", 1]],
    replicateGroup: [[1, 2], [1, 2, 0], [1, 2, 1.5], [1, 2, "1"]],
    replicateIndex: [[1, 1], [1, 1, 0], [1, 1, 1.5], [1, 1, -1]],
  };
  for (const [field, values] of Object.entries(wrong)) for (const value of values) await refused(`${field} ${JSON.stringify(value)}`, async () => pw.doe.planRunSheet({ ...plan, ...good, [field]: value }), "RunIdentity");
}

section("The constraint function");
{
  const s = pw.doe.factorSchema(["T", "Cat"], { types: ["continuous", "categorical"], bounds: [[20, 80], [NaN, NaN]], levels: [null, ["P", "Q"]] });
  const seen = [];
  const plan = await design(s, { forcedRuns: { Cat: ["Q"], T: [35] }, constraint: (runs) => (seen.push(runs), runs.map((r) => !(r.T === 80 && r.Cat === "Q"))) });
  same("called for the fixed runs, then for the generated ones, with labels", seen, [[{ T: 35, Cat: "Q" }], [{ T: 20, Cat: "P" }, { T: 80, Cat: "P" }, { T: 20, Cat: "Q" }, { T: 80, Cat: "Q" }]]);
  same("the runs it rejects are counted", [plan.physicalRuns.length, plan.provenance.candidateCount, plan.provenance.rejectedCandidateCount, plan.provenance.constraintApplied], [4, 4, 1, true]);
  const own = new RangeError("mine");
  const thrown = await outcome(() => design(s, { constraint: () => { throw own; } }));
  check("an exception it throws comes back unchanged", thrown.error === own);
  for (const [what, constraint] of [["one boolean", () => true], ["too few", () => [true]], ["numbers", (r) => r.map(() => 1)], ["a promise", async (r) => r.map(() => true)]]) await refused(`it returns ${what}`, () => design(s, { constraint }), "Constraint");
  // An array filled by index, with holes where a run is not allowed: not one boolean per run.
  const holes = (runs) => Object.assign(Array(runs.length), { 0: true, 1: true, 2: true });
  await refused("it returns an array with holes", () => design(s, { constraint: holes }), "Constraint");
  await refused("the same for D-optimal candidates", () => design(unit(2), { family: "d-optimal", numRuns: 3, constraint: holes }), "Constraint");
  const line = await pw.doe.fitResponseSurface(unit(1), [-1, 0, 0, 1].map((x1) => ({ x1 })), [1, 2, 2.1, 3]);
  const settings = [-1, 0, 0.5, 1].map((x1) => ({ x1 }));
  await refused("and for optimizeCandidates", () => pw.doe.optimizeCandidates(line, settings, { bounds: [[0, 4]], constraint: holes }), "Constraint");
  // A refused promise that fails later must not end the process as an unhandled rejection.
  const unhandled = [];
  const listen = (reason) => unhandled.push(reason.message);
  process.on("unhandledRejection", listen);
  const failing = async () => { throw new Error("inner"); };
  await refused("it returns a promise that fails", () => design(s, { constraint: failing }), "Constraint");
  await refused("so for optimizeCandidates", () => pw.doe.optimizeCandidates(line, settings, { bounds: [[0, 4]], constraint: failing }), "Constraint");
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off("unhandledRejection", listen);
  same("and its own failure is handled", unhandled, []);
  check("a promise is named in the message", /async/.test((await outcome(() => design(s, { constraint: async () => [] }))).error.message));
  await refused("it is not a function", () => design(s, { constraint: true }), "Constraint");
  await refused("it rejects a centre run", () => design(unit(2), { centerPoints: 1, constraint: (runs) => runs.map((r) => r.x1 !== 0) }), "InfeasibleForcedRun");
  check("the engine works after all these", (await design(s)).physicalRuns.length === 4);
}

section("Provenance, explicit terms, units");
{
  const s = pw.doe.factorSchema(["T", "Cat"], { types: ["continuous", "categorical"], bounds: [[20, 80], [NaN, NaN]], levels: [null, ["P", "Q"]], units: ["degC", ""] });
  const list = [{ T: 50, Cat: "P" }, { T: 20, Cat: "P" }, { T: 80, Cat: "P" }, { T: 50, Cat: "Q" }, { T: 20, Cat: "Q" }, { T: 80, Cat: "Q" }];
  const constraint = (runs) => runs.map((r) => r.T !== 50);
  const plan = await design(s, { family: "d-optimal", numRuns: 5, candidates: list, forcedRuns: [{ T: 35, Cat: "P" }], hardToChange: "Cat", constraint, seed: 3 });
  same("selectedCandidateIndices are 1-based rows of the list given", plan.provenance.selectedCandidateIndices.map((i) => list[i - 1]), plan.physicalRuns.slice(1));
  same("the whole provenance of a D-optimal plan", plan.provenance, {
    family: "d-optimal",
    engine: "patworks-online:row-exchange",
    seed: 3,
    randomized: true,
    hardToChange: ["Cat"],
    replicates: 1,
    centerPoints: 0,
    forcedRunCount: 1,
    candidateCount: 4,
    rejectedCandidateCount: 2,
    constraintApplied: true,
    selectedCandidateIndices: [2, 3, 5, 6],
    globalOptimumCertified: false,
    randomizationScope: "Within fixed blocks; whole-plot settings contiguous; block effects not automatically fitted",
    algorithmSettings: { generators: "", mixtureDegree: 3, numTries: 10, numStarts: 10, avoidDuplicates: true, maxCandidates: 50000 },
    constraintFunction: "(runs) => runs.map((r) => r.T !== 50)",
    startsAtBest: 10,
    unfinishedStarts: 0,
  });
  const other = await design(s, { family: "d-optimal", numRuns: 5, numStarts: 17, maxCandidates: 60, avoidDuplicates: false });
  same("algorithmSettings are the options given", other.provenance.algorithmSettings, { generators: "", mixtureDegree: 3, numTries: 17, numStarts: 17, avoidDuplicates: false, maxCandidates: 60 });
  // A simplex lattice {3, m} has (m + 1)(m + 2) / 2 blends, every part a multiple of 1 / m.
  const blend = pw.doe.factorSchema(["A", "B", "C"], { types: Array(3).fill("mixture") });
  for (const mixtureDegree of [1, 2, 5]) {
    const lattice = await design(blend, { family: "mixture", mixtureDegree });
    const size = ((mixtureDegree + 1) * (mixtureDegree + 2)) / 2;
    const whole = new Set(rowsOf(blend, lattice.physicalRuns).filter((r) => r.every((v) => Math.abs(v * mixtureDegree - Math.round(v * mixtureDegree)) < 1e-12)).map((r) => r.map((v) => Math.round(v * mixtureDegree)).join(" ")));
    same(`mixtureDegree ${mixtureDegree}: the ${size} blends of the simplex lattice`, [lattice.physicalRuns.length, whole.size, lattice.provenance.algorithmSettings.mixtureDegree], [size, size, mixtureDegree]);
    same("  the model leaves out the last part of the mixture, and says so", [lattice.modelInfo.droppedMixtureFactors, lattice.diagnostics.droppedMixtureFactors, lattice.diagnostics.termNames], [["C"], ["C"], ["Intercept", "A", "B"]]);
  }
  const terms = [[0, 0], [1, 0], [0, 1], [2, 0]];
  const curved = await design(s, { family: "d-optimal", numRuns: 6, terms });
  same("explicit terms: three levels of T in both categories", [curved.terms, curved.modelInfo.termNames, curved.diagnostics.numTerms, new Set(curved.physicalRuns.map((r) => r.T)).size], [terms, ["Intercept", "T", "Cat=Q", "T^2"], 4, 3]);
  const y = curved.physicalRuns.map((r, i) => r.T / 10 + (r.Cat === "Q") + Math.sin(i));
  const model = await pw.doe.fitResponseSurface(s, curved.physicalRuns, y, { terms });
  const ds = await designSpaceMC(model, [[null, 7]], { gridSize: 5, numSimulations: 4000 });
  const { prediction } = await model.predict(ds.gridTable);
  same("designSpaceMC: the first label where none is given, the factor's unit", [ds.gridTable[0].Cat, ds.plotFactors, ds.plotFactorUnits, ds.specs, ds.mode, ds.minProbability, ds.numSimulations, ds.seed], ["P", ["T"], ["degC"], [[null, 7]], "predictive", 0.9, 4000, 2300]);
  // Three factors of different units: each plotted one with its own, in the order asked for.
  const three = pw.doe.factorSchema(["Time", "Temp", "Load"], { bounds: [[1, 9], [20, 80], [0, 5]], units: ["min", "degC", "kg"] });
  const settings = (await design(three, { family: "central-composite" })).physicalRuns;
  const surface = await pw.doe.fitResponseSurface(three, settings, settings.map((r, i) => r.Time + r.Temp / 10 - r.Load + Math.sin(i)), { model: "linear" });
  for (const [plotFactors, units] of [[["Temp"], ["degC"]], [["Load", "Time"], ["kg", "min"]], [[2, 3], ["degC", "kg"]]]) {
    const map = await designSpaceMC(surface, [[null, 7]], { plotFactors, gridSize: 5, numSimulations: 100 });
    same(`designSpaceMC: the unit of each factor plotted (${plotFactors.join(", ")})`, map.plotFactorUnits, units);
  }
  check("and the fit's own terms", prediction.X.every((v, i) => Math.abs(v - ds.meanPredictions.X[i]) < (5 * ds.predictionSD.X[i]) / Math.sqrt(4000)));
}

section("Progress and stopping");
{
  const s = unit(5);
  const small = unit(2);
  const big = { family: "d-optimal", numRuns: 26, model: "quadratic", numStarts: 400 };
  const events = [];
  const watched = await design(s, { ...big, onProgress: async (e) => void events.push(e) });
  const silent = await design(s, big);
  check(`the search reports (${events.length} times), never backwards, to the end`, events.length > 2 && events.every((e, i) => e.stage === "search" && e.total === 400 && (i === 0 || e.done >= events[i - 1].done)) && events.at(-1).done === 400);
  same("reporting does not change the plan", watched.provenance.selectedCandidateIndices, silent.provenance.selectedCandidateIndices);
  const stop = new Error("stop");
  let calls = 0;
  const t = performance.now();
  const stopped = await outcome(() => design(s, { ...big, numStarts: 1e6, onProgress: () => { if (++calls === 2) throw stop; } }));
  check(`a callback that throws ends a search of a million starts (${(performance.now() - t).toFixed(0)} ms)`, stopped.error === stop && calls === 2);
  const c = P.designSpace.designSpaceMCAndPlotCaptureJointMultiCQACompliance;
  const model = await surfaceOf(c);
  const draws = [];
  const o = { gridSize: 41, numSimulations: 4000 };
  const a = await designSpaceMC(model, c.specs, { ...o, onProgress: (e) => void draws.push(e) });
  const b = await designSpaceMC(model, c.specs, o);
  check(`the draws report (${draws.length} times) to the end`, draws.length > 1 && draws.every((e) => e.stage === "draws" && e.total === 4000) && draws.at(-1).done === 4000);
  check("and the result is the same", worst(a.jointProbability.X, b.jointProbability.X) === 0);
  const half = await outcome(() => designSpaceMC(model, c.specs, { ...o, numSimulations: 100000, onProgress: () => { throw stop; } }));
  check("a callback that throws ends the draws", half.error === stop);

  // Few points and many residual degrees of freedom: the draws of the
  // variance are work too, 2e7 numbers here, reported every 5e6.
  const x = range(1002).map((i) => ({ x1: (i % 3) - 1 }));
  const many = await pw.doe.fitResponseSurface(unit(1), x, x.map((r, i) => r.x1 + Math.sin(i)));
  const few = [];
  await designSpaceMC(many, [[0, null]], { gridSize: 5, numSimulations: 20000, onProgress: (e) => void few.push(e) });
  check(`5 points, ${many.dfe} degrees of freedom, 20,000 draws: ${few.length} reports, at least 4`, many.dfe === 1000 && few.length >= 4);
  // Six factors, a quadratic model of 28 terms: the products over the terms are most of the work, 32 of them as one number.
  const six = await design(unit(6), { family: "latin-hypercube", numRuns: 40, model: "quadratic" });
  const long = [];
  const wide = await pw.doe.fitResponseSurface(unit(6), six.physicalRuns, six.physicalRuns.map((r, i) => r.x1 + Math.sin(i)), { model: "quadratic" });
  await designSpaceMC(wide, [[0, null]], { numSimulations: 4000, onProgress: (e) => void long.push(e) });
  // The work between two reports, that of 5e6 random numbers as DESIGN_SPACE_WORK sets, whether the points, the degrees of freedom or the terms take it.
  for (const [what, events, perDraw] of [["41 x 41 points, two responses", draws, 2 * (41 * 41 + model.dfe)], ["5 points, 1000 degrees of freedom", few, 5 + 1000], ["41 x 41 points, 28 terms", long, 41 * 41 * (1 + 28 / 32)]]) {
    const between = events.slice(0, -1).map((e, i) => (e.done - (events[i - 1]?.done ?? 0)) * perDraw);
    check(`${what}: ${between.map((v) => v.toExponential(1)).join(", ")} numbers' work from report to report, 2.5e6 to 1e7`, between.length > 0 && between.every((v) => v >= 2.5e6 && v <= 1e7));
  }

  const engine = await import("../web/pkg/patworks_extra.js");
  // The engine's memory is given back once, whether a run ends or is stopped.
  for (const [Engine, run] of [
    [engine.DesignPlanner, (onProgress) => design(small, { family: "d-optimal", numRuns: 6, onProgress })],
    [engine.DesignSpaceRun, (onProgress) => designSpaceMC(many, [[0, null]], { gridSize: 5, numSimulations: 100, onProgress })],
  ]) {
    const { free } = Engine.prototype;
    let freed = 0;
    Engine.prototype.free = function () {
      freed++;
      free.call(this);
    };
    const counts = [];
    for (const onProgress of [() => {}, () => { throw stop; }]) {
      freed = 0;
      const { error } = await outcome(() => run(onProgress));
      counts.push([freed, error === stop]);
    }
    Engine.prototype.free = free;
    same(`${Engine.name}: freed once when it ends and once when it is stopped`, counts, [[1, false], [1, true]]);
  }

  // The size of the engine's steps changes nothing: one unit at a time.
  const options = { family: "d-optimal", numRuns: 6, replicates: 1, centerPoints: 0, model: "quadratic", terms: null, generators: "", mixtureDegree: 3, numStarts: 10, avoidDuplicates: true, maxCandidates: 50000, randomize: true, blocks: null, hardToChange: [], seed: 7 };
  const byStep = (work) => {
    const planner = new engine.DesignPlanner(small.engineJSON(), JSON.stringify(options), new Float64Array(0), new Float64Array(0));
    let steps = 1;
    while (!planner.step(work)) steps++;
    const out = [planner.finish(), Array.from(planner.values())];
    planner.free();
    return { out, steps };
  };
  const [one, all] = [byStep(0), byStep(Infinity)];
  check(`the search in ${one.steps} steps or in ${all.steps}`, one.steps > 10 && all.steps === 1);
  same("gives the same plan", one.out, all.out);
}

section("What a plan is used for");
{
  const s = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
  const plan = await design(s, { family: "central-composite", centerPoints: 3, model: "quadratic", blocks: ["Mon", "Mon", "Mon", "Mon", "Mon", "Mon", "Tue", "Tue", "Tue", "Tue", "Tue"], seed: 4 });
  same("ids RUN-000001 on, in standard order", [plan.runIds[0], plan.runIds[10]], ["RUN-000001", "RUN-000011"]);
  const sheet = pw.doe.planRunSheet(plan);
  same("planRunSheet: execution order, own block labels", [sheet.runs.map((r) => r.StandardOrder), sheet.runs.map((r) => r.Block), sheet.runs.map((r) => r.RunType).filter((t) => t === "center").length], [plan.runOrder, plan.runOrder.map((i) => plan.blocks[i - 1]), 3]);
  const { runIds, replicateGroup, replicateIndex, blocks, runTypes, runOrder, ...bare } = plan;
  const bareSheet = pw.doe.planRunSheet(bare).runs;
  same("the groups planRunSheet finds itself are the engine's", [bareSheet.map((r) => r.ReplicateGroup), bareSheet.map((r) => r.ReplicateIndex)], [replicateGroup, replicateIndex]);
  const own = await pw.doe.diagnostics(plan);
  same("the plan's diagnostics are those of diagnostics(plan)", Object.values(plan.diagnostics).map((v) => (v?.X ? Array.from(v.X) : v)), Object.values(own).map((v) => (v?.X ? Array.from(v.X) : v)));
  const coded = s.encode(plan.physicalRuns);
  check("the coded runs are the schema's coding", worst(rowsOf(s, plan.codedRuns).flat(), rowsOf(s, coded).flat()) === 0);
  const csv = await pw.doe.exportPlan(plan, "csv");
  check("exportPlan csv: a header and 11 runs", csv.trim().split("\n").length === 12 && csv.startsWith("RunID,Block,"));
  const record = JSON.parse(await pw.doe.exportPlan(plan, "json"));
  same("exportPlan json: PATworks' field names in Provenance", Object.keys(record.Provenance), ["Family", "Engine", "Seed", "Randomized", "HardToChange", "Replicates", "CenterPoints", "ForcedRunCount", "CandidateCount", "RejectedCandidateCount", "ConstraintApplied", "SelectedCandidateIndices", "GlobalOptimumCertified", "RandomizationScope", "AlgorithmSettings", "ConstraintFunction"]);
  same("with the settings under theirs", record.Provenance.AlgorithmSettings, { Generators: "", MixtureDegree: 3, NumTries: 10, NumStarts: 10, AvoidDuplicates: true, MaxCandidates: 50000 });
  same("a caller's own provenance is left as it is", JSON.parse(await pw.doe.exportPlan({ ...plan, provenance: { family: "mine" } }, "json")).Provenance, { family: "mine" });
  const joined = await pw.doe.joinSpectra(plan, plan.runIds.slice().reverse(), range(11).map((i) => [i, 1]));
  same("joinSpectra takes the plan", Array.from(joined.X).filter((_, k) => k % 2 === 0), range(11).reverse());

  const y = plan.physicalRuns.map((r, i) => [80 + 15 * Math.exp(-(((r.Temperature - 60) / 30) ** 2)) + Math.sin(i), r.pH / 4 + 0.1 * Math.cos(2 * i)]);
  const model = await pw.doe.fitResponseSurface(s, plan.physicalRuns, y, { model: "quadratic" });
  const ds = await designSpaceMC(model, [[90, null], [null, 1.8]], { gridSize: 11 });
  const best = await pw.doe.optimizeCandidates(model, ds.gridTable, { goals: ["maximize", "minimize"], bounds: [[80, 95], [1, 2]] });
  check("optimizeCandidates takes the grid's settings", best.physicalRuns.length === 1 && best.evaluatedCount === 121);
  // The model's own fit is used, whatever a script does to its public copy.
  const before = ds.jointProbability.X.slice();
  model.coefficients.X.fill(0);
  check("designSpaceMC uses the fit, not the public copy of the coefficients", worst((await designSpaceMC(model, [[90, null], [null, 1.8]], { gridSize: 11 })).jointProbability.X, before) === 0);
}

section("What exportPlan writes");
{
  // Numbers as C prints them with %.15g; the texts are Python's '%.15g' % v.
  const wide = pw.doe.factorSchema(["x"], { bounds: [[-2e22, 2e22]] });
  const printed = [[1e-5, "1e-05"], [0.0001, "0.0001"], [0.00001234, "1.234e-05"], [123456789012345, "123456789012345"], [1e15, "1e+15"], [1 / 3, "0.333333333333333"], [0, "0"], [-0, "-0"], [0.1 + 0.2, "0.3"], [-2.5, "-2.5"], [1e22, "1e+22"], [999999999999999.9, "1e+15"], [(2 / 3) * 1e-7, "6.66666666666667e-08"], [1234567.891, "1234567.891"], [100, "100"], [10203040, "10203040"], [-1.5e-10, "-1.5e-10"]];
  const written = (await pw.doe.exportPlan({ schema: wide, physicalRuns: printed.map(([x]) => ({ x })), blocks: printed.map((_, i) => i % 2 === 0) }, "csv")).trimEnd().split("\n");
  same("csv: numbers with up to 15 digits, true and false as 1 and 0", written, ["RunID,Block,StandardOrder,RunOrder,RunType,ReplicateGroup,ReplicateIndex,x", ...printed.map(([, text], i) => [`RUN-${String(i + 1).padStart(6, "0")}`, i % 2 === 0 ? 1 : 0, i + 1, i + 1, "design", written[i + 1]?.split(",")[5], written[i + 1]?.split(",")[6], text].join(","))]);
  // Every field of the json, for a plan of full rank and one whose T^2 repeats the intercept (its infinities are null).
  const s = pw.doe.factorSchema(["T", "Cat"], { types: ["continuous", "categorical"], bounds: [[20, 80], [NaN, NaN]], levels: [null, ["P", "Q"]], units: ["degC", ""] });
  const json = (value) => JSON.parse(JSON.stringify(value));
  const nested = (m) => range(m.cols === 0 ? 0 : m.rows).map((i) => Array.from(m.X.subarray(i * m.cols, (i + 1) * m.cols)));
  for (const [what, options, aliases] of [["full rank", { model: "interactions", blocks: [1, 1, 2, 2] }, 0], ["T^2 aliased", { terms: [[0, 0], [1, 0], [2, 0]] }, 1], ["a mean alone", { terms: [[0, 0]] }, 0]]) {
    const plan = await design(s, options);
    const text = await pw.doe.exportPlan(plan, "json");
    const { Provenance, ...record } = JSON.parse(text);
    const { diagnostics: d, modelInfo: m } = plan;
    check(`${what}: ${d.aliasDirections.cols} alias directions`, d.aliasDirections.cols === aliases && d.isFullRank === (aliases === 0));
    same(`${what}: every field of the plan in the json`, record, json({
      FormatVersion: "1.0",
      Factors: { Names: ["T", "Cat"], Types: ["continuous", "categorical"], Bounds: [[20, 80], [null, null]], Levels: [[], ["P", "Q"]], Units: ["degC", ""], MixtureGroups: ["", ""] },
      Model: plan.model,
      Terms: plan.terms,
      ModelInfo: { Terms: m.terms, TermNames: m.termNames, BasisNames: m.basisNames, BasisFactorIndices: m.basisFactorIndices, DroppedMixtureFactors: [], Model: plan.model },
      Diagnostics: { Rank: d.rank, NumTerms: d.numTerms, NumRuns: 4, ResidualDegreesOfFreedom: d.residualDegreesOfFreedom, IsFullRank: aliases === 0, ConditionNumber: d.conditionNumber, SingularValues: Array.from(d.singularValues), AliasDirections: nested(d.aliasDirections), NormalizedTermGram: nested(d.normalizedTermGram), PredictionVariance: [], Leverage: Array.from(d.leverage), LogDetInformation: d.logDetInformation, TermNames: m.termNames, DroppedMixtureFactors: [], Scope: d.scope },
      Runs: pw.doe.planRunSheet(plan).runs,
      CodedRuns: plan.codedRuns,
      CodedRunOrder: "StandardOrder",
    }));
    check(`${what}: indented by two spaces, one line end at the end`, text.startsWith('{\n  "FormatVersion"') && text.endsWith("}\n") && !text.endsWith("\n\n"));
  }
  const words = await design(unit(3), { family: "fractional-factorial", generators: "a b ab" });
  const listed = JSON.parse(await pw.doe.exportPlan(words, "json")).Provenance;
  same("the generators given are in the plan and in the json", [words.provenance.algorithmSettings.generators, listed.AlgorithmSettings?.Generators], ["a b ab", "a b ab"]);
  same("the table of confounding in the json: PATworks' capitals in every row", listed.Confounding, words.provenance.confounding.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k[0].toUpperCase() + k.slice(1), v]))));
}

section("Timings");
{
  const s = unit(8);
  const plan = await design(s, { replicates: 26 });
  let t = performance.now();
  const { physicalRuns, schema } = plan;
  pw.doe.planRunSheet({ schema, physicalRuns });
  const ms = performance.now() - t;
  // 11 s at 6,561 runs before the grouping was by sorting.
  check(`planRunSheet groups ${physicalRuns.length} runs in ${ms.toFixed(0)} ms (at most 2000)`, ms < 2000);
  const c = P.designSpace.designSpaceMCAndPlotCaptureJointMultiCQACompliance;
  const model = await surfaceOf(c);
  for (const [what, run] of [
    ["6 factors, 729 candidates, 100 starts", () => design(unit(6), { family: "d-optimal", numRuns: 32, model: "quadratic", numStarts: 100 })],
    ["8 factors, 6,561 candidates, 1 start", () => design(s, { family: "d-optimal", numRuns: 55, model: "quadratic", numStarts: 1 })],
    ["design space at the defaults, two joint responses", () => designSpaceMC(model, c.specs)],
  ]) {
    t = performance.now();
    await run();
    console.log(`    ${what}: ${(performance.now() - t).toFixed(0)} ms`);
  }
}

section("The file of these functions");
check("web/doe-design.js is not among the files that patworks.js starts with", atStart().has("fit-core.js") && !atStart().has("doe-design.js"), [...atStart()].join(", "));
{
  const said = await without("doe-design.js", async ({ doe }) => {
    const s = doe.factorSchema(["x1", "x2"]);
    const runs = [[-1, -1], [-1, 1], [1, -1], [1, 1], [0, 0]].map(([x1, x2]) => ({ x1, x2 }));
    const plan = { schema: s, physicalRuns: runs, runIds: ["a", "b", "c", "d", "e"], model: "linear" };
    const calls = {
      design: [s], designSpaceMC: [null, [0, 6]], modelMatrix: [s, runs], diagnostics: [plan], fitResponseSurface: [s, runs, [1, 2, 3, 5, 4]], desirability: [[[1]], { bounds: [[0, 2]] }],
      optimizeCandidates: [null, runs], asca: [[[1, 2]], [{ x1: 1 }]], joinSpectra: [plan, plan.runIds, runs.map(() => [1, 2])], exportPlan: [plan, "csv"],
    };
    const answers = Object.keys(doe).filter((name) => !(name in calls)).join();
    return [answers, doe.planRunSheet(plan).runs.length, await Promise.all(Object.entries(calls).map(([name, args]) => saidBy(doe[name](...args))))];
  });
  check("where it does not load that is LOAD_FAILED", said[2].length === 10 && said[2].every((words) => words.startsWith("LOAD_FAILED: The functions that plan experiments did not load; is the device offline?")), said[2].join(" | "));
  check("... and factorSchema() and planRunSheet(), which answer at once, do not need it", said[0] === "factorSchema,planRunSheet" && said[1] === 5, said.slice(0, 2).join(" | "));
}

console.log(`\n${checks - failures} of ${checks} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);

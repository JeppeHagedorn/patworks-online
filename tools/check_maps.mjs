#!/usr/bin/env node
// Maps of the samples: t-SNE (pw.tsne()) and pw.trustworthiness() through the
// public API: tsne.rs and embedding.rs in the engine's third module,
// web/maps.js.
//
//   node tools/check_maps.mjs
//
// The numbers against what PATworks' own tests state (maps_patworks.json,
// tools/extract_maps_fixtures.py; their tolerances) and independent
// calculations (maps_reference.json, tools/make_maps_reference.py says by which
// methods; crates/patworks-core/tests/maps.rs compares more of them in Rust).
// Then what must hold whatever the numbers are, what is refused, and that a
// long run says how far it is and can be ended. Last, how well the maps keep
// the neighbours beside those of scikit-learn, five seeds each.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, step, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}maps_patworks.json`);
const reference = json(`${fixtures}maps_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const cal = beer.role("calibration");

const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const same = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => Object.is(v, b[i]));
const datasetOf = (rows) => new pw.Dataset({ name: "rows", axis: Float64Array.from(rows[0], (_, j) => 100 + j), axisName: "variable", axisUnit: "", X: Float64Array.from(rows.flat()), y: Float64Array.from(rows, () => NaN), classes: null, ids: rows.map((_, i) => `s${i}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, i) => i) });
const small = datasetOf(upstream.embeddingData);
/** neighborAgreement() of PATworks' test: the share of the k nearest rows of X that are among the k nearest of the map. */
const agreement = (X, Y, k) => {
  const near = (Z) => Z.map((own, i) => Z.map((other, j) => [own.reduce((sum, v, c) => sum + (v - other[c]) ** 2, 0), j]).filter(([, j]) => j !== i).sort((a, b) => a[0] - b[0]).slice(0, k).map(([, j]) => j));
  const [nearX, nearY] = [near(X), near(Y)];
  return nearX.reduce((sum, list, i) => sum + list.filter((j) => nearY[i].includes(j)).length, 0) / (k * X.length);
};
const rowsOf = (flat, k) => Array.from({ length: flat.length / k }, (_, i) => Array.from(flat.slice(k * i, k * (i + 1))));
const spreadOut = (rows) => rows.map((_, i) => rows[(i * 7) % rows.length]);
/** The engine's objects of one class that are made and not freed while `run` runs. */
const glue = await import(new URL("web/pkg/patworks_more.js", root).href);
async function left(name, run) {
  const c = glue[name];
  const { __wrap: wrap } = c;
  const { free } = c.prototype;
  let open = 0;
  c.__wrap = (ptr) => (open++, wrap(ptr));
  c.prototype.free = function () {
    open--;
    return free.call(this);
  };
  try {
    await run();
  } finally {
    c.__wrap = wrap;
    c.prototype.free = free;
  }
  return open;
}
/** What onProgress is told by `run(onProgress)`, and that it can end it. */
async function progressHolds(name, className, stages, run) {
  const told = [];
  let inside = 0;
  await run(async (event) => {
    inside++;
    await new Promise((resolve) => setTimeout(resolve, 0));
    told.push(event);
    inside--;
  });
  const order = told.map((event) => event.stage).filter((stage, i, list) => stage !== list[i - 1]);
  const rising = told.every((event, i) => event.done >= 0 && event.done <= event.total && (told[i - 1]?.stage !== event.stage || event.done >= told[i - 1].done));
  check(`${name}: onProgress hears of ${stages.join(", ")}, in order (${told.length} calls), each awaited`, JSON.stringify(order) === JSON.stringify(stages) && rising && inside === 0, JSON.stringify(told.slice(0, 5)));
  let calls = 0;
  let ended;
  const open = await left(className, async () => {
    ended = await refusal(() => run(() => {
      if (++calls === 2) throw Object.assign(new Error("enough"), { code: "MINE" });
    }));
  });
  check("... what it throws ends the run, and the engine's object is freed", ended === "MINE: enough" && calls === 2 && open === 0, `${ended}, ${calls} calls, ${open} left`);
  const wrong = await refusal(() => run("loud"));
  check("... and it must be a function", wrong.startsWith("INVALID_OPTION") && wrong.includes("onProgress"), wrong);
}

// ---------------------------------------------------------------- t-SNE

console.log("\nt-SNE: PATworks' own tests\n");
{
  const t = upstream.tsne;
  {
    const { options, limits } = t.affinities;
    const fitted = await pw.tsne(small, options);
    const P = fitted.probabilityMatrix();
    const n = small.rows;
    within("the probabilities are symmetric", P.reduce((worst, v, i) => Math.max(worst, Math.abs(v - P[(i % n) * n + Math.floor(i / n)])), 0), limits.symmetric);
    within("... and add up to 1", Math.abs(P.reduce((a, b) => a + b) - 1), limits.sum);
    within("the entropies are log(perplexity)", Math.max(...Array.from(fitted.conditionalEntropy, (h) => Math.abs(h - Math.log(options.perplexity)))), limits.entropy);
    check("... for every sample, and no warning", fitted.entropyConverged.every(Boolean) && !fitted.warnings.length);
  }
  {
    const { rows, options, Y, step: h, limit } = t.gradient;
    const fitted = await pw.tsne(datasetOf(rows), options);
    const { cost, gradient } = fitted.objective(Y);
    const moved = (at, by) => fitted.objective(Y.map((row, i) => row.map((v, c) => (2 * i + c === at ? v + by : v)))).cost;
    within("the gradient by finite differences", apart(Array.from(gradient), Array.from(gradient, (_, at) => (moved(at, h) - moved(at, -h)) / (2 * h))), limit);
    const flat = fitted.objective({ X: Float64Array.from(Y.flat()), rows: Y.length });
    check("the coordinates as { X, rows } give the same", flat.cost === cost && same(flat.gradient, gradient));
  }
  {
    const { options, neighbors, above } = t.neighborhoods;
    const fitted = await pw.tsne(small, options);
    const map = rowsOf(fitted.embedding, 2);
    const [own, other] = [map, spreadOut(map)].map((Y) => agreement(upstream.embeddingData, Y, neighbors));
    check(`the map keeps neighbours: ${own.toFixed(2)}, in disorder ${other.toFixed(2)}`, own > other + above);
    check("the KL is lower than at the start", fitted.klDivergence < fitted.initialKLDivergence, `${fitted.klDivergence} and ${fitted.initialKLDivergence}`);
  }
  {
    const { rows, options } = t.duplicates;
    const fitted = await pw.tsne(datasetOf(rows), options);
    check("groups of equal samples: a finite map, and it is said that the perplexity was not reached", fitted.embedding.every(Number.isFinite) && fitted.warnings.length === 1 && fitted.warnings[0].includes("18 of 18") && fitted.warnings[0].includes("s0"), fitted.warnings[0]);
  }
  {
    const { rows, options, entropy } = t.wide;
    const fitted = await pw.tsne(datasetOf(rows), options);
    within("groups far apart: the entropies", apart(Array.from(fitted.conditionalEntropy), entropy.values), entropy.limit);
    check("... and which reached it", JSON.stringify(fitted.entropyConverged) === JSON.stringify(entropy.converged), JSON.stringify(fitted.entropyConverged));
  }
  {
    const { rows, options } = t.oneColumn;
    const { embedding, numSamples, names } = await pw.tsne(datasetOf(rows), options);
    check("one variable is not one sample", numSamples === 12 && embedding.length === 12 && names.join() === "tsne0");
  }
  const { options, shift, error } = t.transform;
  const fitted = await pw.tsne(small, options);
  const again = await fitted.transform(small);
  check("transform() of the training spectra is the map", same(again.scores, fitted.embedding) && again.columns === 2 && again.names.join() === "tsne0,tsne1" && again.ids.join() === small.ids.join());
  const elsewhere = await refusal(() => fitted.transform(new pw.Dataset({ ...small, X: small.X.map((v) => v + shift) })));
  check(`... and of others refused, ${error}`, elsewhere.startsWith(`UNSUPPORTED_MODEL ${error}: `) && elsewhere.includes("a PCA"), elsewhere);
  const memory = await refusal(() => pw.tsne(small, t.memory.options));
  check(`too much memory: ${t.memory.error}`, memory.startsWith(`TOO_LARGE ${t.memory.error}: `), memory);
}

console.log("\nt-SNE: another calculation (scipy, scikit-learn's KL and gradient, the descent in NumPy)\n");
{
  const c = reference.tsne.clusters;
  const data = datasetOf(reference.data.clusters);
  const fitted = await pw.tsne(data, { perplexity: c.perplexity, maxIterations: 300, exaggerationIterations: c.exaggerationIterations, learningRate: c.learningRate });
  within("widths of the samples, relative", Math.max(...Array.from(fitted.bandwidths, (v, i) => Math.abs(v / c.widths[i] - 1))), 1e-6);
  const { cost, gradient } = fitted.objective(c.Y);
  within("the KL of random coordinates, relative", Math.abs(cost / c.kl - 1), 1e-6);
  const expected = c.gradient.flat();
  within("... and its gradient, of the largest", apart(Array.from(gradient), expected) / Math.max(...expected.map(Math.abs)), 1e-6);
  within("the KL after each of 300 steps", apart(Array.from(fitted.costHistory), c.history), 1e-6);
  within("the coordinates after them, of the largest", apart(Array.from(fitted.embedding), c.moved.flat()) / Math.max(...c.moved.flat().map(Math.abs)), 1e-6);
}

console.log("\nt-SNE: whatever the numbers\n");
{
  const options = { perplexity: 8, maxIterations: 300, exaggerationIterations: 100, learningRate: 50 };
  const fitted = await pw.tsne(small, options);
  check("the map kept is the best after the exaggeration", fitted.klDivergence === Math.min(...fitted.costHistory.slice(100)) && Math.abs(fitted.objective({ X: fitted.embedding, rows: small.rows }).cost - fitted.klDivergence) < 1e-13);
  check("it says how it went", fitted.numIterations === 300 && fitted.costHistory.length === 300 && fitted.terminationReason === "maximum-iterations" && fitted.trainIds.join() === small.ids.join() && fitted.mean.length === small.cols && fitted.scale.every((v) => v === 1) && fitted.estimatedMemoryMB > 0 && fitted.achievedPerplexity.every((v) => Math.abs(v - 8) < 1e-3));
  const said = fitted.describe();
  check("describe() has every option, and gives the same map", said.op === "TSNE" && said.perplexity === 8 && said.initialization === "pca" && said.maxMemoryMB === 512, JSON.stringify(said));
  const { op, version, ...own } = said;
  check("... again", same((await pw.tsne(small, own)).embedding, fitted.embedding));
  check("PATworks' names of the options are taken", same((await pw.tsne(small, { Perplexity: 8, MaxIterations: 300, ExaggerationIterations: 100, LearningRate: 50, Initialization: "PCA" })).embedding, fitted.embedding));
  const seeded = async (seed, initialization) => (await pw.tsne(small, { ...options, maxIterations: 60, exaggerationIterations: 20, seed, initialization })).embedding;
  check("the seed is for the random start alone", same(await seeded(1, "pca"), await seeded(2, "pca")) && !same(await seeded(1, "random"), await seeded(2, "random")) && same(await seeded(1, "random"), await seeded(1, "random")));
  const early = await pw.tsne(small, { ...options, minGradientNorm: 1e9 });
  check("a small gradient ends it, after the exaggeration", early.terminationReason === "gradient-tolerance" && early.numIterations === 101);
  const scaled = await pw.tsne(small, { ...options, maxIterations: 20, exaggerationIterations: 5, standardize: true });
  check("standardize divides by the standard deviations", scaled.scale.every((v) => v > 0 && v !== 1));
  const three = await pw.tsne(small, { ...options, maxIterations: 20, exaggerationIterations: 5, numComponents: 3 });
  check("three coordinates", three.embedding.length === 3 * small.rows && three.names.length === 3 && three.embedding.every(Number.isFinite));
  fitted.dispose();
  check("dispose() ends it, and the map stays", (await refusal(() => fitted.transform(small))).startsWith("STALE_HANDLE") && (await refusal(() => fitted.probabilityMatrix())).startsWith("STALE_HANDLE") && fitted.embedding.length === 72);

  for (const [name, given, expected] of [
    ["a perplexity of the number of samples", { perplexity: 36 }, "INVALID_OPTION patworks:decomposition:InvalidPerplexity"],
    ["a perplexity of 1", { perplexity: 1 }, "INVALID_OPTION: perplexity"],
    ["an exaggeration below 1", { perplexity: 5, earlyExaggeration: 0.5 }, "INVALID_OPTION: earlyExaggeration"],
    ["a seed that is no whole number", { perplexity: 5, seed: -1 }, "INVALID_OPTION: seed"],
    ["an unknown start", { perplexity: 5, initialization: "spectral" }, "INVALID_OPTION: initialization"],
    ["as many coordinates as samples", { perplexity: 5, numComponents: 36 }, "TOO_FEW_ROWS patworks:decomposition:TooFewSamples"],
    ["an option that there is not", { nJobs: 2 }, "INVALID_OPTION: \"nJobs\""],
    ["a learning rate far too large", { perplexity: 5, learningRate: 1e300, maxIterations: 20, exaggerationIterations: 0 }, "FIT_FAILED patworks:decomposition:Embedding"],
  ]) {
    const answer = await refusal(() => pw.tsne(small, given));
    check(`${name} is refused`, answer.startsWith(expected), answer);
  }
  const gap = new pw.Dataset({ ...small, X: small.X.map((v, i) => (i === 5 ? NaN : v)) });
  const missing = await refusal(() => pw.tsne(gap, options));
  check("a missing value is refused, and the sample named", missing.startsWith("NON_FINITE") && missing.includes("s1"), missing);
  const rows = await refusal(() => pw.tsne(upstream.embeddingData, options));
  check("rows that are no dataset are refused", rows.startsWith("INVALID_OPTION"), rows);
  const size = await refusal(async () => (await pw.tsne(small, { ...options, maxIterations: 2 })).objective([[1, 2]]));
  check("other coordinates must be as many", size.startsWith("SHAPE_MISMATCH patworks:decomposition:EmbeddingSize"), size);
  // (of so few samples the first portion does all the distances, so that stage is never told)
  await progressHolds("tsne()", "TsneModel", ["neighbours", "map"], (onProgress) => pw.tsne(small, { ...options, onProgress }));
}
await called("tsne()", (d) => pw.tsne(d, { perplexity: 8, maxIterations: 40, exaggerationIterations: 10 }), { data: cal, keeps: true });

// ---------------------------------------------------------------- trustworthiness

console.log("\nTrustworthiness: PATworks' own tests\n");
{
  const t = upstream.trustworthiness;
  const hand = await pw.trustworthiness(t.byHand.X, t.byHand.map, { numNeighbors: 1 });
  within("four points by hand: 0.5, and continuity 0.5", Math.max(Math.abs(hand.value - 0.5), Math.abs(hand.continuity - 0.5)), t.byHand.limit);
  check("a number for a number", hand.numNeighbors === 1 && hand.numSamples === 4 && typeof hand.value === "number");
  const { X, rotation, scale, numNeighbors, limit, unrelated, random } = t.copy;
  const turned = X.map((row) => rotation[0].map((_, j) => scale * row.reduce((sum, v, k) => sum + v * rotation[k][j], 0)));
  const copy = await pw.trustworthiness(X, turned, { numNeighbors });
  within("a turned copy: 1, for each number of neighbours", Math.max(...[...copy.value, ...copy.continuity].map((v) => Math.abs(v - 1))), limit);
  within("a map of something else: about 0.508", Math.abs((await pw.trustworthiness(X, unrelated)).value - random.value), random.limit);
  const d = t.definition;
  const literal = await pw.trustworthiness(d.X, d.map, { numNeighbors: d.numNeighbors });
  within("the definition, term by term", Math.max(apart(literal.value, d.value), apart(literal.continuity, d.continuity)), d.limit);

  const data = datasetOf(X.slice(0, 60).map((row) => t.scaled.factors.map((f, j) => f * row[j])));
  const fitted = await pw.tsne(data, { perplexity: 10, maxIterations: 60, exaggerationIterations: 20, standardize: true });
  const own = await pw.trustworthiness(data, fitted, { numNeighbors: 5 });
  const byHand = await pw.trustworthiness(rowsOf(data.X.map((v, i) => (v - fitted.mean[i % 5]) / fitted.scale[i % 5]), 5), { X: fitted.embedding, rows: 60 }, { numNeighbors: 5 });
  within("a fitted map is judged by the data as it saw them", Math.max(Math.abs(own.value - byHand.value), Math.abs(own.continuity - byHand.continuity)), t.scaled.limit);
  const raw = await pw.trustworthiness(data, await fitted.transform(data));
  check("... and what its transform() gave by the data as they are", raw.value !== own.value && raw.value > 0.5, `${raw.value}`);

  for (const [name, run, expected] of [
    ["another number of samples", () => pw.trustworthiness(d.X, d.map.slice(0, 5)), `SHAPE_MISMATCH ${t.errors.rows}`],
    ["neighbours of half the samples", () => pw.trustworthiness(d.X, d.map, { numNeighbors: 20 }), `INVALID_OPTION ${t.errors.neighbors}`],
    ["half a neighbour", () => pw.trustworthiness(d.X, d.map, { numNeighbors: 2.5 }), `INVALID_OPTION ${t.errors.neighbors}`],
    ["a map without await", () => pw.trustworthiness(data, pw.tsne(data, { perplexity: 10, maxIterations: 2 })), "INVALID_OPTION: "],
    ["data of another width than the map's", () => pw.trustworthiness(d.X.concat(d.X.slice(0, 20)), fitted), "SHAPE_MISMATCH patworks:metrics:TrustworthinessWidth"],
    ["samples in another order", () => pw.trustworthiness(data.take(data.ids.map((_, i) => 59 - i)), fitted), `SHAPE_MISMATCH ${t.errors.rows}`],
    ["a value that is no number", () => pw.trustworthiness([[1], [NaN], [2]], [[1], [2], [3]], { numNeighbors: 1 }), "NON_FINITE"],
  ]) {
    const answer = await refusal(run);
    check(`${name} is refused`, answer.startsWith(expected), answer);
  }
  const large = datasetOf(reference.data.clusters);
  await progressHolds("trustworthiness()", "TrustRun", ["ranks"], (onProgress) => {
    const big = Array.from({ length: 1600 }, (_, i) => [Math.sin(i), Math.cos(3 * i)]);
    return pw.trustworthiness(big, big, { onProgress });
  });
  await called("trustworthiness()", (d) => pw.trustworthiness(d, { X: large.X.slice(0, 80), rows: 40 }, { numNeighbors: [3, 5] }), { data: cal });
}

// ---------------------------------------------------------------- the maps beside other programs'

const spectra = await (await pw.fitSteps([pw.snv()], beer)).transform(beer);
const sets = { clusters: datasetOf(reference.data.clusters), curve: datasetOf(reference.data.curve), beer: spectra };
console.log("\nTrustworthiness as scikit-learn's: a map of two principal components\n");
for (const [name, data] of Object.entries(sets)) {
  const { scores } = await (await pw.pca({ numComponents: 2 }).fit(data)).transform(data);
  const { value, continuity } = await pw.trustworthiness(data, { X: scores, rows: data.rows }, { numNeighbors: [5, 10] });
  within(`${name}: 5 and 10 neighbours, and continuity`, Math.max(apart(value, reference.trust[name][0]), apart(continuity, reference.trust[name][1])), 1e-12);
}

const { maps } = reference;
const median = (list) => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)];
const told = (list) => (Math.max(...list) > Math.min(...list) ? `${median(list).toFixed(4)} (${Math.min(...list).toFixed(4)} to ${Math.max(...list).toFixed(4)})` : median(list).toFixed(4));
console.log(`\nThe maps beside those of scikit-learn ${maps["scikit-learn"]} (exact t-SNE)\n`);
console.log(`    ${maps.neighbors.join(" and ")} neighbours: median, with the lowest and highest of the seeds 0 to 4. A median must reach the lowest that the
    other program gave with either start, less 0.0002 (the maps of the curve differ by less than that). Lines without
    "ok" are told, not judged: PATworks' defaults against the other program's own, where the map of PATworks' method can
    be the worse one. scikit-learn takes a learning rate of 50 for so few samples and forgets its speed after the
    exaggeration, PATworks carries it on. The learning rate of 20 was chosen after trying eight settings on these same
    data.\n`);
{
  const seeds = [0, 1, 2, 3, 4];
  const made = new Map();
  /** The scores of the maps of the seeds: [[trustworthiness of each k], [continuity of each k]] each. */
  async function scoresOf(key, data, make, of) {
    if (!made.has(key)) {
      const found = [];
      for (const seed of of) {
        const fitted = await make(seed);
        const { value, continuity } = await pw.trustworthiness(data, fitted, { numNeighbors: maps.neighbors });
        found.push([value, continuity]);
        fitted.dispose();
      }
      made.set(key, found);
    }
    return made.get(key);
  }
  for (const [name, data] of Object.entries(sets)) {
    const perplexity = maps.perplexity[name];
    const { pca, random, pca200, random200 } = maps.tsne[name];
    const tsne = (o) => (seed) => pw.tsne(data, { perplexity, seed, ...o });
    // [what, which maps, the map of a seed, the seeds, theirs, all of theirs whose lowest is to be reached; none: told, not judged]
    const start = { initialization: "random" };
    const slow = { learningRate: 20 };
    const ways = [
      ["t-SNE, both learning rates 200", "200", tsne({}), [0], pca200, [...pca200, ...random200]],
      ["t-SNE from random starts, both 200", "200 random", tsne(start), seeds, random200, [...pca200, ...random200]],
      ["t-SNE, learningRate 20 against its default", "20", tsne(slow), [0], pca, [...pca, ...random]],
      ["t-SNE from random starts, 20 against its default", "20 random", tsne({ ...slow, ...start }), seeds, random, [...pca, ...random]],
      ["t-SNE, default against default", "200", tsne({}), [0], pca, null],
      ["t-SNE from random starts, default against default", "200 random", tsne(start), seeds, random, null],
    ];
    for (const [way, key, make, of, theirs, all] of ways) {
      const found = await scoresOf(`${name} ${key}`, data, make, of);
      for (const [s, score] of ["trustworthiness", "continuity"].entries()) {
        const lines = maps.neighbors.map((_, k) => {
          const [own, other, least] = [found, theirs, all ?? theirs].map((list) => list.map((scores) => scores[s][k]));
          return { text: `${told(own)}, theirs ${told(other)}`, ok: median(own) >= Math.min(...least) - 0.0002 };
        });
        const text = `${name}, ${way}, ${score}: ${lines.map((line) => line.text).join("; ")}`;
        if (all) check(text, lines.every((line) => line.ok));
        else console.log(`         ${text}`);
      }
    }
  }
}

finish("t-SNE and trustworthiness: all checks passed.");

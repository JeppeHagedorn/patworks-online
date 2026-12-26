#!/usr/bin/env node
// The predictor envelope (pw.predictorEnvelope(); predictor_envelope.rs in the
// engine's third module, web/envelope.js) through the public API.
//
//   node tools/check_envelope.mjs
//
// Its numbers against what PATworks' own tests state
// (envelope_patworks.json, tools/extract_envelope_fixtures.py; their
// tolerances) and an independent calculation in 40-digit arithmetic on beer
// (envelope_reference.json, tools/make_envelope_reference.py; the limit and
// what was observed are in crates/patworks-core/tests/envelope.rs, which
// compares the same numbers in Rust). Then what every model of a pipeline
// must do (tools/family_checks.mjs), and what is said when the search does not
// settle, the dimension is all there is, or the data do not do.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, model } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}envelope_patworks.json`);
const reference = json(`${fixtures}envelope_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];
const datasetOf = (X, y) => {
  const [rows, cols] = [X.length, X[0].length];
  return new pw.Dataset({ name: "small", axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `r${i}`), roles: Array(rows).fill("calibration"), sourceRows: X.map((_, i) => i) });
};
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const envelope = (options) => pw.pipeline(pw.predictorEnvelope(options));

console.log(`\nPATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
for (const { name, X, y, options, expect, error } of upstream.cases) {
  const data = datasetOf(X, y);
  if (error) {
    const said = await refusal(() => envelope(options).fit(data));
    check(`${name}: refused, ${error}`, said.startsWith(`COMPONENTS_UNAVAILABLE ${error}: `), said);
    continue;
  }
  const fitted = await envelope(options).fit(data);
  const { details } = fitted;
  const predicted = (await fitted.predict(data)).values;
  if (expect.predictionsTol) within(`${name}: predictions`, apart(predicted, expect.predictions), expect.predictionsTol);
  if (expect.coefficientsTol) within(`${name}: coefficients`, apart(details.coef, expect.coefficients), expect.coefficientsTol);
  if (expect.trainingRank) check(`${name}: rank ${expect.trainingRank}, finite predictions`, details.trainingRank === expect.trainingRank && predicted.every(Number.isFinite), String(details.trainingRank));
  const along = (a, b) => details.basis.reduce((sum, row) => sum + row[a] * row[b], 0);
  const width = details.basis[0].length;
  let off = 0;
  for (let a = 0; a < width; a++) for (let b = 0; b < width; b++) off = Math.max(off, Math.abs(along(a, b) - (a === b)));
  within(`${name}: the basis is orthonormal`, off, expect.basisTol ?? 1e-10);
  check(`${name}: the objective never rises`, details.objectivePath.every((v, i, path) => i === 0 || v <= path[i - 1]));
  const scores = await fitted.transform(data);
  check(`${name}: transform() gives ${width} columns by name`, scores.columns === width && scores.scores.length === width * data.rows && scores.names.join() === (expect.names ?? Array.from({ length: width }, (_, k) => `envelope${k}`)).join(), scores.names.join());
}

console.log("\nThe calculation in 40-digit arithmetic\n");
for (const c of reference.cases) {
  const { X, y } = upstream.cases[1];
  const [data, fresh] = c.data === "beer" ? [cal, test] : [datasetOf(X, y), datasetOf(X, y)];
  const fitted = await envelope({ dimension: c.dimension, numBasis: c.numBasis, maxIterations: c.maxIterations }).fit(data);
  const what = `${c.data}, dimension ${c.dimension} of ${c.numBasis} functions, ${c.maxIterations} steps`;
  within(`${what}: predictions`, apart((await fitted.predict(fresh)).values, c.predicted), 1e-6);
  within(`${what}: the objective at the end`, Math.abs(fitted.details.objectivePath.at(-1) - c.objective.at(-1)), 1e-6);
  check(`${what}: ${c.data === "beer" ? "says that the search did not settle" : "settled"}`, fitted.details.converged === (c.data !== "beer") && fitted.warnings.some((w) => /still improved after/.test(w)) === (c.data === "beer"), fitted.warnings.join(" "));
}

await model("PredictorEnvelope", pw.predictorEnvelope, { data: cal, settings: [{ dimension: 2 }, { dimension: 5 }, { dimension: 1, numBasis: 12 }] });

console.log("\nWhat is said\n");
{
  const all = await envelope({ dimension: 5, numBasis: 5 }).fit(cal);
  check("a dimension that is all there is: ordinary least squares, said so", all.warnings.some((w) => /ordinary least squares/.test(w)), all.warnings.join(" "));
  const few = await envelope({ dimension: 2 }).fit(cal.take(Array.from({ length: 20 }, (_, i) => 2 * i)));
  const own = await few.predict(cal.take(Array.from({ length: 20 }, (_, i) => 2 * i)));
  check("as many directions as samples: the fit is exact whatever the dimension, said so", apart(own.values, own.ids.map((id) => cal.y[cal.ids.indexOf(id)])) < 1e-6 && few.warnings.length === 1 && /numBasis well below the number of samples/.test(few.warnings[0]), few.warnings.join(" "));
  const flat = await refusal(() => envelope().fit(new pw.Dataset({ ...cal, y: new Float64Array(cal.rows).fill(3) })));
  check("a response that does not vary is refused", /patworks:regression:Response/.test(flat), flat);
  for (const options of [{ dimension: 0 }, { numBasis: 1.5 }, { maxIterations: -1 }, { dimension: "2" }]) {
    const said = await refusal(() => pw.predictorEnvelope(options));
    check(`${JSON.stringify(options)} is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(options)[0]), said);
  }
}

finish("Predictor envelope checks passed.");

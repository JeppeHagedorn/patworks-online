#!/usr/bin/env node
// The first PATworks Studio calculation, from code: SNV on the full
// 400-2250 nm beer spectra, a four-component PLS1 model fitted on the 40
// calibration beers, predictions of the 20 held-out test beers, and which
// beers drive the test error. Same API and engine as the web page.
//
//   node examples/beer_snv_pls4.mjs
//
// In a browser console on the page, the equivalent is
//   const pw = await import(new URL("patworks.js", location.href)); await pw.load();
//   const beer = await pw.datasets.load("beer");  ...and the lines below.

import { readFileSync } from "node:fs";
import * as pw from "../web/patworks.js";

const web = new URL("../web/", import.meta.url);
await pw.load({ module: readFileSync(new URL("pkg/patworks_wasm_bg.wasm", web)) });
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(new URL("data/beer.json", web), "utf8")));

const cal = beer.role("calibration");
const test = beer.role("test");

// The number of components is fixed before the test rows are opened.
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false }));

const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
const fitted = await template.fit(cal);
const predictions = await fitted.predict(test);
const evaluation = await pw.evaluate(test, predictions);
fitted.dispose();

const f = (value, digits = 10) => value.toFixed(digits);
console.log(`engine ${(await pw.load({})).engine}, build ${await pw.buildId()}`);
console.log(`RMSECV (5 venetian blinds) ${f(cv.rmse)} % Plato`);
console.log(`RMSEP  (20 test beers)     ${f(evaluation.rmse)} % Plato`);
console.log(`bias                       ${evaluation.bias >= 0 ? "+" : ""}${f(evaluation.bias)} % Plato`);
console.log(`R² test                    ${f(evaluation.r2)}`);

const ranked = evaluation.rows.slice().sort((a, b) => b.squaredErrorShare - a.squaredErrorShare);
console.log("\nWhich test beers drive the error (share of the test squared error):");
for (const row of ranked.slice(0, 5)) {
  console.log(
    `  ${row.id.padEnd(4)} measured ${row.reference.toFixed(2).padStart(6)}  predicted ${row.predicted.toFixed(3).padStart(7)}  ` +
      `residual ${(row.residual >= 0 ? "+" : "") + row.residual.toFixed(3)}  ${(100 * row.squaredErrorShare).toFixed(1).padStart(5)} %`,
  );
}
const top = beer.row(ranked[0].id);
console.log(`\n${top.id} is source row ${top.sourceRow + 1} of the ${top.role} set; its spectrum has ${top.spectrum.length} points.`);

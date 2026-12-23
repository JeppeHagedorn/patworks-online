#!/usr/bin/env node
// Recipes as earlier releases of this app wrote them, with the predictions of
// their pipelines, for tools/check_open_recipe.mjs: a file that someone kept
// must go on opening to the model it describes. Each release runs its own
// web/patworks.js and engine, taken out of git into a folder, on the data of
// tools/fixtures/contract_data.json:
//
//   for c in 1b1f9f1 dcd2896 d09b256 2beefbf; do
//     mkdir -p /tmp/old/$c && git archive $c web | tar x -C /tmp/old/$c
//   done
//   node tools/make_old_recipes.mjs /tmp/old/*   # writes tools/fixtures/old_recipes.json
//
// The name of a folder is the commit recorded; releases that wrote the same text
// and numbers share an entry. A step a release did not have is left out.

import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const data = JSON.parse(readFileSync(root + "tools/fixtures/contract_data.json", "utf8"));

const CASES = {
  pls: (pw) => [pw.pls({ components: 2 })],
  "SNV, pls": (pw) => [pw.snv(), pw.pls({ components: 2, scale: true })],
  "SavGol, SNV, pcr": (pw) => [pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.snv(), pw.pcr({ components: 3 })],
  "RangeSelector, MSC, plsda": (pw) => [pw.selectRange({ start: 1050, end: 1300 }), pw.msc(), pw.plsda({ components: 2 })],
  "IndexSelector, mlr": (pw) => [pw.selectFeatures({ features: [2, 11, 25, 30] }), pw.mlr()],
  "AsLS, EMSC, pls": (pw) => [pw.asls(), pw.emsc(), pw.pls({ components: 2 })],
  "Whittaker(gcv), pls": (pw) => [pw.whittaker({ lambda: "gcv", lambdaScope: "calibration" }), pw.pls({ components: 2 })],
  "CARS, pls": (pw) => [pw.carsSelector({ numIterations: 8, numComponents: 2 }), pw.pls({ components: 2 })],
  "EPO, pls": (pw) => [pw.epo({ xExternal: data.external }), pw.pls({ components: 2 })],
  "SNV, simca": (pw) => [pw.snv(), pw.simca({ components: 2 })],
  "SNV, knn": (pw) => [pw.snv(), pw.knn({ neighbors: 3 })],
  "SNV, lssvm": (pw) => [pw.snv(), pw.lssvm()],
  pacls: (pw) => [pw.pacls()],
  // The views as they were typed: these releases did not resolve them.
  sport: (pw) => [pw.sport({ views: [[pw.savgol({ window: 7, polyOrder: 2 })], [pw.snv(), pw.meanCenter()], []], components: [1, 1, 1] })],
};

const out = [];
for (const folder of process.argv.slice(2)) {
  const at = resolve(folder);
  const pw = await import(at + "/web/patworks.js");
  await pw.load({ module: readFileSync(at + "/web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(at + "/web/pkg/patworks_extra_bg.wasm") });
  const rows = data.y.map((_, i) => i);
  const study = new pw.Dataset({
    name: "contract", X: Float64Array.from(data.X.flat()), y: Float64Array.from(data.y), axis: Float64Array.from(data.axis), axisName: "x", axisUnit: "nm",
    responseName: "y", responseUnit: "", ids: rows.map((i) => "r" + i), roles: rows.map(() => "calibration"), sourceRows: rows,
    groups: rows.map((i) => "g" + Math.floor(i / 6)), groupName: "GroupLabels", classes: rows.map((i) => (i % 2 ? "b" : "a")), className: "class",
  });
  for (const [name, steps] of Object.entries(CASES)) {
    let template;
    try {
      template = pw.pipeline(...steps(pw));
    } catch (error) {
      console.log(`${basename(at)} has no ${name}: ${error.message.slice(0, 80)}`);
      continue;
    }
    const recipe = JSON.stringify(pw.recipe({ study, window: [1000, 1390], template }));
    const predicted = await (await template.fit(study)).predict(study);
    const entry = { name, recipe, predicted: Array.from(predicted.values ?? predicted.labels) };
    const before = out.find((other) => JSON.stringify({ ...other, releases: undefined }) === JSON.stringify(entry));
    if (before) before.releases.push(basename(at));
    else out.push({ ...entry, releases: [basename(at)] });
  }
}
writeFileSync(root + "tools/fixtures/old_recipes.json", `[\n${out.map((entry) => JSON.stringify(entry)).join(",\n")}\n]\n`);
console.log(`${out.length} recipes`);

// Error codes, details and messages of existing preprocessing steps through
// the public API. tools/check_orthogonal.mjs compares them with
// tools/fixtures/preprocess_error_codes.json, written from commit 1b1f9f1
// (before the orthogonal filters) by
//
//   node tools/error_code_probes.mjs /path/to/checkout-of-1b1f9f1 > tools/fixtures/preprocess_error_codes.json
//
// so that the filters' error mapping cannot change what other steps report.

import { readFileSync } from "node:fs";

export async function probes(pw, cal) {
  const out = [];
  const run = async (name, f) => {
    try {
      await f();
      out.push({ name, error: null });
    } catch (e) {
      out.push({ name, code: e.code, details: e.details ?? null, message: e.message });
    }
  };
  const P = (...s) => pw.pipeline(...s, pw.pls({ components: 2 }));
  await run("fit StandardScaler ddof", () => P(pw.standardScale({ ddof: 1 })).fit(cal));
  await run("fit SavGol windw", () => P(pw.savgol({ windw: 5 })).fit(cal));
  await run("fit SavGol window -3", () => P(pw.savgol({ window: -3 })).fit(cal));
  await run("preprocess SavGol window -3", () => pw.preprocess(cal, [pw.savgol({ window: -3 })]));
  await run("crossValidate SavGol window -3", () => pw.crossValidate(P(pw.savgol({ window: -3 })), cal, {}));
  await run("fit EMSC order 1e9", () => P(pw.emsc({ order: 1e9 })).fit(cal));
  await run("fit Whittaker lambda -1", () => P(pw.whittaker({ lambda: -1 })).fit(cal));
  await run("fit MSC method zz", () => P(pw.msc({ method: "zz" })).fit(cal));
  await run("fit RangeSelector start text", () => P(pw.selectRange({ start: "x" })).fit(cal));
  await run("fit EMSC 99 interferent components", () => P(pw.emsc({ interferences: [Array.from(cal.axis, (_, i) => i)], numInterferentComponents: 99 })).fit(cal));
  await run("fit SavGol -3 before FoldPLSSelector", () => P(pw.savgol({ window: -3 }), pw.foldPLSSelector({ topK: 5 })).fit(cal));
  await run("crossValidate SavGol -3 before FoldPLSSelector", () => pw.crossValidate(P(pw.savgol({ window: -3 }), pw.foldPLSSelector({ topK: 5 })), cal, {}));
  await run("fit FoldPLSSelector sr without threshold", () => P(pw.foldPLSSelector({ method: "sr" })).fit(cal));
  await run("resolveSteps SavGol window -3", () => pw.resolveSteps([pw.savgol({ window: -3 })]));
  await run("fit SNV flat spectrum", () => P(pw.snv()).fit(new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k < cal.cols ? 1 : v)) })));
  await run("fit PolynomialBaseline order -1", () => P(pw.detrend({ order: -1 })).fit(cal));
  const grid = await pw.gridSearch((s) => P(pw.savgol({ window: s.w })), { w: [-3, 7] }, cal, { folds: 3 });
  out.push({ name: "gridSearch SavGol -3 candidate", code: grid.results[0].errorCode ?? null, message: grid.results[0].errorMessage ?? null });
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  const pw = await import(dir + "/web/patworks.js");
  await pw.load({ module: readFileSync(dir + "/web/pkg/patworks_wasm_bg.wasm") });
  const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(dir + "/web/data/beer.json", "utf8")));
  const result = await probes(pw, beer.role("calibration"));
  process.stdout.write(JSON.stringify({ commit: process.argv[3] ?? null, probes: result }, null, 1) + "\n");
}

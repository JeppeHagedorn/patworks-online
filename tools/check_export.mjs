#!/usr/bin/env node
// pw.exportModel and pw.exportBundle (web/patworks.js) on the built
// WebAssembly modules, with the generated Python executed by python3:
//
// 1. PATworks' own assertions (crates/patworks-core/tests/fixtures/
//    export_patworks.json, tools/extract_export_fixtures.py, pinned to
//    PATworks 004e1f4): the T2, Q, leverage and flags of
//    RawSpectrumExportTest (AbsTol 1e-12), the data and refusals of
//    ExportBundleTest (those that check the axis of each row too) and
//    ExportMissingDataTest, the limits, flags and
//    refusals of ExportLimitTest (both limit methods), and the pipelines, data
//    and controls of PortableExportRuntimeTest as far as the port covers them.
//    Every bundle's verify.py runs with its own tolerance, 1e-10 absolute
//    plus 1e-10 relative, as PATworks' CI;
// 2. the independent NumPy/SciPy reference export_reference.json
//    (tools/make_export_reference.py), against what the generated Python
//    itself returns, with the same tolerance (SVR and SVMDA fitted with a
//    solver tolerance of 1e-11 for this: the reference has the exact solution);
// 3. the contract: refusals by name, wrong rows, infinite values, NaN,
//    the disclosure guard, that no text or row of the data reaches the
//    source, that probes change neither source nor limits, that a model or
//    bundle whose arithmetic would differ from the engine's is refused, and
//    that a damaged bundle fails;
//    and a pls(), pcr(), mlr(), lssvm() or svr() of several responses, whose program gives a list of outputs:
//    ExportBundleTest's own two, and three against the NumPy reference
//    responses_reference.json (tools/make_responses_reference.py);
// 4. the file of the two functions (web/model-export.js): it loads with the
//    first call, which holds what it was given, and LOAD_FAILED without it.
//
//   node tools/check_export.mjs
//
// Needs python3 (3.8 or later, standard library only). Exits non-zero on
// any failure, a missing python3 included.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { atStart, saidBy, without } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "export_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "export_reference.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const refused = async (what, run, code, id) => {
  try {
    await run();
    check(what, false, "accepted");
  } catch (error) {
    check(what, error instanceof pw.PatworksError && error.code === code && (!id || (error.details?.id === id && error.message.includes(id))), `${error.code} ${error.message}`);
  }
};
const rows = (m) => m.map((r) => r.map((v) => (v === null ? NaN : v)));
/** Largest |a - e| / (abs + rel |e|); infinite on a length mismatch or NaN. */
const worst = (actual, expected, abs = 1e-10, rel = 1e-10) => {
  const [a, e] = [Array.from(actual), Array.from(expected)];
  if (a.length !== e.length || !a.every(Number.isFinite)) return Infinity;
  return a.reduce((w, v, i) => Math.max(w, Math.abs(v - e[i]) / (abs + rel * Math.abs(e[i]))), 0);
};
const close = (what, actual, expected, abs, rel) => {
  const w = worst(actual, expected, abs, rel);
  check(`${what} (${Number.isFinite(w) ? w.toExponential(1) : w} of the tolerance)`, w <= 1);
};
function dataset(X, y, axis = X[0].map((_, j) => j + 1), more = {}) {
  return new pw.Dataset({
    name: "synthetic", axis: Float64Array.from(axis), axisName: "Wavelength", axisUnit: "nm", responseName: "y", responseUnit: "",
    X: Float64Array.from(X.flat()), y: Float64Array.from(y ?? X.map(() => 0)), ids: X.map((_, i) => `s${i + 1}`),
    roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), source: {}, ...more,
  });
}
/** `one` with the responses `names` in the place of its own: `Y` row by row. */
function several(one, Y, names, units = names.map(() => "")) {
  const { y, responseName, responseUnit, ...rest } = one;
  return new one.constructor({ ...rest, Y: Float64Array.from(Y), responseNames: names, responseUnits: units });
}
const make = ({ op, ...options }) => ({ pls: pw.pls, pcr: pw.pcr, mlr: pw.mlr, pca: pw.pca, lssvm: pw.lssvm, svr: pw.svr, svmda: pw.svmda }[op] ?? ((o) => pw.step(op, o)))(options);
/** A pipeline fitted on `cal`, or a PCA, alone or as the last of fitSteps(). */
const fitOf = (steps, cal) => {
  const made = steps.map(make);
  if (steps.at(-1).op !== "pca") return pw.pipeline(...made).fit(cal);
  return made.length === 1 ? made[0].fit(cal) : pw.fitSteps(made, cal);
};

// ---- running the generated Python

const scratch = mkdtempSync(join(tmpdir(), "patworks-export-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const python = (args, input) => spawnSync("python3", ["-I", "-B", ...args], { encoding: "utf8", input, maxBuffer: 1 << 28 });
const version = python(["-c", "import sys; print('.'.join(map(str, sys.version_info[:3])), sys.version_info >= (3, 8))"]);
check(`python3 is available (${(version.stdout ?? "").trim() || "missing"})`, version.status === 0 && /True/.test(version.stdout));
if (version.status !== 0) process.exit(1);
let folders = 0;
function unpack(files) {
  const folder = join(scratch, `bundle${folders++}`);
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return folder;
}
const verify = (files) => python([join(unpack(files), "verify.py")]);
// Calls `calls` ([function, argument, or a tuple of several, as Python text]) of a module: value or [exception, message].
const RUNNER = `
import importlib.util, json, sys
from math import inf, nan
from fractions import Fraction
spec = importlib.util.spec_from_file_location("m", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
for name, argument in json.load(sys.stdin):
    try:
        given = eval(argument)
        print(json.dumps({"value": getattr(m, name)(*given) if isinstance(given, tuple) else getattr(m, name)(given)}))
    except Exception as e:
        print(json.dumps({"error": type(e).__name__, "message": str(e)}))
`;
writeFileSync(join(scratch, "runner.py"), RUNNER);
function call(source, calls) {
  const out = python([join(scratch, "runner.py"), join(unpack({ "Calibration.py": source }), "Calibration.py")], JSON.stringify(calls));
  if (out.status !== 0) return calls.map(() => ({ error: "runner", message: out.stderr }));
  return out.stdout.trim().split("\n").map((line) => JSON.parse(line));
}
const list = (row) => `[${Array.from(row, (v) => (Number.isNaN(v) ? "nan" : v === Infinity ? "inf" : v === -Infinity ? "-inf" : Object.is(v, -0) ? "-0.0" : String(v))).join(",")}]`;
const passes = (what, files, lines) => {
  const out = verify(files);
  check(`verify.py passes: ${what}`, out.status === 0 && lines.every((l) => out.stdout.includes(l)), out.stderr.trim().split("\n").pop() || out.stdout);
};
const fails = (what, files, text) => {
  const out = verify(files);
  check(`verify.py fails: ${what}`, out.status !== 0 && out.stderr.includes(text), out.stderr.trim().split("\n").pop() || out.stdout);
};
const same = (a, b) => a.length === b.length && Array.from(a).every((v, i) => v === b[i]);
/** Predictions and assess() of the generated module against the NumPy reference. */
function independent(name, source, probes, expected, method = "parametric") {
  const scores = Array.isArray(expected.predictions[0]);
  const out = call(source, probes.map((r) => [expected.t2 ? "assess" : "predict", list(r)]));
  if (out.some((o) => o.error)) return check(`${name}: the generated Python runs`, false, JSON.stringify(out.find((o) => o.error)));
  const values = out.map((o) => o.value);
  close(`${name}: Python ${scores ? "scores" : "predictions"} equal NumPy's`, values.flatMap((v) => (expected.t2 ? v.output : v)), expected.predictions.flat());
  if (!expected.t2) return;
  for (const key of ["t2", "q", "leverage"]) close(`${name}: Python ${key} equals NumPy's`, values.map((v) => v[key]), expected[key]);
  const limits = expected.limits[method];
  close(`${name}: the ${method} limits equal NumPy's`, [values[0].t2_limit, values[0].q_limit, values[0].leverage_limit], limits);
  check(
    `${name}: the flags follow`,
    values.every((v, i) => ["t2", "q", "leverage"].every((key, k) => v[`${key}_flag`] === expected[key][i] > limits[k]) && v.outside_domain === (v.t2_flag || v.q_flag || v.leverage_flag)),
  );
}

// ---------------------------------------------------- 1 and 2: values

console.log("PATworks: RawSpectrumExportTest, the analytical axes");
{
  const { X, query, t2, q, leverage, flags, absTol } = patworks.axes;
  // PATworks fits a PCA; the PCR of the same X has its scores and variances.
  const cal = dataset(X, X.map((r) => r[0]));
  const fitted = await pw.pipeline(pw.pcr({ components: 2 })).fit(cal);
  const bundle = await pw.exportBundle(fitted, query, { calibration: cal });
  const out = call(bundle.files["Calibration.py"], query.map((r) => ["assess", list(r)])).map((o) => o.value);
  close("T2 is 0, 35, 0, 35", out.map((o) => o.t2), t2, absTol, 0);
  close("Q is 0, 0, 25, 25", out.map((o) => o.q), q, absTol, 0);
  close("leverage is 1/8 + (0, 5, 0, 5)", out.map((o) => o.leverage), leverage, absTol, 0);
  check("the flags are PATworks'", JSON.stringify(out.map((o) => [o.t2_flag, o.q_flag, o.leverage_flag, o.outside_domain].map(Number))) === JSON.stringify(flags));
  const tsv = bundle.files["reference.tsv"].trim().split("\n").slice(4).map((l) => l.split("\t").map(Number));
  close("reference.tsv holds the same", tsv.flatMap((r) => [...r.slice(4, 7), ...r.slice(-4)]), t2.flatMap((v, i) => [v, q[i], leverage[i], ...flags[i]]), absTol, 0);
  check("8 calibration rows, format 2", bundle.manifest.Domain.CalibrationRows === 8 && bundle.manifest.FormatVersion === 2);
  passes("axes", bundle.files, ["PASS reference.tsv (4 rows)"]);
  const [a, b] = [await pw.exportBundle(fitted, [[1, 0, 0]], { calibration: cal, confidence: 0.9 }), await pw.exportBundle(fitted, [[0, 0, 1000]], { calibration: cal, confidence: 0.9 })];
  check("changing the probes changes neither limits nor source", a.files["Calibration.py"] === b.files["Calibration.py"] && JSON.stringify(a.manifest.Domain) === JSON.stringify(b.manifest.Domain) && a.manifest.Domain.Confidence === 0.9);
  await refused("a missing training row", () => pw.exportBundle(fitted, query, { calibration: cal.take([1, 2, 3, 4, 5, 6, 7]) }), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  await refused("training rows in another order", () => pw.exportBundle(fitted, query, { calibration: cal.take([7, 6, 5, 4, 3, 2, 1, 0]) }), "NOT_CALIBRATION", "patworks:diagnostics:InfluenceCalibrationOnly");
  const reordered = await pw.exportBundle(fitted, query, { calibration: cal.take([7, 6, 5, 4, 3, 2, 1, 0]) }).catch((error) => error.message);
  check("... and the message names the other cause, scores too ill-conditioned", /in the fitted order\. If these are the rows of the fit, in that order, the scores are too ill-conditioned/.test(reordered), String(reordered));
  const plain = await pw.exportModel(fitted);
  check("no limits without calibration", plain.report.domain === null && !plain.source.includes("def assess(") && plain.source.includes("def predict(row):"));
  const mlr = await pw.pipeline(pw.mlr()).fit(cal);
  await refused("limits of an MLR", () => pw.exportModel(mlr, { calibration: cal }), "UNSUPPORTED_MODEL", "patworks:io:ExportDomain");
}

console.log("PATworks: ExportBundleTest");
{
  const { X, y, probes, modelID, absTol } = patworks.bundle;
  const cal = dataset(X, y);
  const fitted = await pw.pipeline(pw.pls({ components: 2 })).fit(cal);
  const { files, manifest } = await pw.exportBundle(fitted, probes, { modelID });
  const entry = JSON.parse(files["manifest.json"]);
  check("the manifest round-trips ModelID", entry.ModelID === modelID && JSON.stringify(entry) === JSON.stringify(manifest));
  check("operation, outputs and rows", entry.Operation === "predict" && entry.NumOutputs === 1 && entry.Checks.length === 1 && entry.Checks[0].Rows === 2 && entry.FormatVersion === 1);
  check("the model id is in no program", !files["Calibration.py"].includes("batch") && !files["verify.py"].includes("batch"));
  const values = files["reference.tsv"].trim().split("\n").slice(4).map((l) => l.split("\t").map(Number));
  check("the probes are exact in reference.tsv", JSON.stringify(values.map((r) => r.slice(0, 4))) === JSON.stringify(probes));
  const native = await fitted.predict(dataset(probes));
  close("the outputs are the engine's", values.map((r) => r[4]), native.values, absTol, 0);
  check("verify.py calls predict", files["verify.py"].includes("model.predict(row)"));
  passes("bundle", files, ["PASS reference.tsv (2 rows)"]);
  await refused("metadata of a positional model", () => pw.exportBundle(fitted, probes, { metadata: { XAxis: [1, 2, 3, 4] } }), "INVALID_OPTION", "patworks:io:NoExportSchema");
}

console.log("The axis of each row (PATworks' FeatureSchema, here the option alignment)");
{
  const A = patworks.alignment;
  const { X, y } = patworks.bundle;
  const names = (manifest) => [manifest.Checks.map((c) => c.File).join(), manifest.Checks.map((c) => c.Rejection).join()];
  const meta = (axis, unit) => `{"XAxis": ${Array.isArray(axis) ? list(axis) : axis}${unit === undefined ? "" : `, "XAxisUnits": ${JSON.stringify(unit)}`}}`;
  const fitOn = (axis, unit) => pw.pipeline(pw.pls({ components: 2 })).fit(dataset(X, y, axis, { axisUnit: unit }));

  // ExportBundleTest: reorder with a unit, strict with an axis alone.
  const [nm, bare] = [await fitOn(A.axis, A.unit), await fitOn(A.axis, "")];
  const reorder = await pw.exportBundle(nm, A.probe, { alignment: "reorder" });
  const strict = await pw.exportBundle(bare, A.probe, { alignment: "strict" });
  for (const [name, { files, manifest, report }, required] of [["reorder", reorder, "XAxis,XAxisUnits"], ["strict", strict, "XAxis"]]) {
    const [checked, rejections] = names(manifest);
    check(`${name}: PATworks' files and refusals`, checked === A.files.join() && rejections === A.rejection[name].join(), `${checked} ${rejections}`);
    check(`${name}: the manifest and the report say what a row needs`, manifest.Alignment === name && report.alignment === name && manifest.RequiredMetadata.join() === required && report.requiredMetadata.join() === required && manifest.AxisTolerance === 0 && JSON.stringify(manifest.FittedSchema) === JSON.stringify({ XAxis: A.axis, ...(name === "reorder" ? { XAxisUnits: A.unit } : {}) }));
    passes(name, files, A.files.map((f, k) => `PASS ${f} (1 rows) ${A.rejection[name][k] ? `rejected with ${A.rejection[name][k]}` : "max absolute error"}`));
    check(`${name}: predict() asks for the metadata`, files["Calibration.py"].includes("def predict(row, metadata):") && !files["Calibration.py"].includes("def predict(row):") && /and their axis for 1 output\./.test(files["README.md"]) && !/positional/.test(files["README.md"]));
    const one = await pw.exportModel(name === "strict" ? bare : nm, { alignment: name });
    check(`${name}: exportModel() gives the same source`, one.source === files["Calibration.py"] && one.report.alignment === name);
  }
  const without = (files, from, to) => ({ ...files, "Calibration.py": files["Calibration.py"].replace(from, to) });
  fails("a program that no longer looks at the axis", without(strict.files, "> _TOL for", "> 9 for"), "reversed.tsv row 1 should have failed with FeatureAxis");
  fails("a program that no longer looks at the unit", without(reorder.files, "_AXIS_UNIT != unit", "False"), "invalid-header.tsv row 1 should have failed with FeatureUnits");
  fails("a program that does not reorder", without(reorder.files, "_REORDER = True", "_REORDER = False"), "reversed.tsv row 1 unexpectedly rejected: FeatureAxis");

  // Beer, with limits: what an instrument may send.
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const plain = await pw.exportModel(fitted, { calibration: cal });
  const row = Array.from(test.X.subarray(0, test.cols));
  const axis = Array.from(cal.axis);
  const [unit, step] = [cal.axisUnit, Math.min(...axis.slice(1).map((v, j) => Math.abs(v - axis[j])))];
  const shuffled = axis.map((_, j) => (j * 367) % axis.length); // (367 and 926 have no common factor)
  const [known] = call(plain.source, [["assess", list(row)]]);
  const said = (o) => (o.value ? "accepted" : `${o.error} ${o.message.split(":")[0]}`);
  const [AXIS, UNITS, MISSING] = ["ValueError FeatureAxis", "ValueError FeatureUnits", "ValueError MissingFeatureMetadata"];
  for (const alignment of ["strict", "reorder"]) {
    const { files } = await pw.exportBundle(fitted, test, { calibration: cal, alignment });
    passes(`beer, ${alignment}`, files, ["PASS reference.tsv (20 rows)", "PASS invalid-header.tsv (1 rows) rejected with FeatureUnits", `PASS reversed.tsv (1 rows) ${alignment === "strict" ? "rejected with FeatureAxis" : "max absolute error"}`]);
    const turned = alignment === "strict" ? AXIS : "accepted";
    const cases = [
      ["the axis of the calibration", list(row), meta(axis, unit), "accepted"],
      ["the axis from high to low", list(row.toReversed()), meta(axis.toReversed(), unit), turned],
      ["channels in any order", list(shuffled.map((j) => row[j])), meta(shuffled.map((j) => axis[j]), unit), turned],
      ["an axis moved by one channel", list(row), meta(axis.map((v) => v + step), unit), AXIS],
      ["one coordinate a little off", list(row), meta(axis.map((v, j) => (j === 500 ? v + 1e-6 : v)), unit), AXIS],
      ["wavenumbers in cm⁻¹", list(row), meta(axis.map((v) => 1e7 / v), "cm-1"), AXIS],
      ["the right numbers in another unit", list(row), meta(axis, "cm-1"), UNITS],
      ["a unit that is no text", list(row), `{"XAxis": ${list(axis)}, "XAxisUnits": 7}`, UNITS],
      ["no unit", list(row), meta(axis), MISSING],
      ["no axis", list(row), `{"XAxisUnits": ${JSON.stringify(unit)}}`, MISSING],
      ["no dictionary", list(row), list(axis), MISSING],
      ["a coordinate twice", list(row), meta(axis.map((v, j) => (j === 1 ? axis[0] : v)), unit), AXIS],
      ["a coordinate missing", list(row), meta(axis.slice(1), unit), AXIS],
      ["NaN in the axis", list(row), meta(axis.map((v, j) => (j === 1 ? NaN : v)), unit), AXIS],
      ["text in the axis", list(row), meta(`["a"]*${axis.length}`, unit), AXIS],
      ["one number as axis", list(row), meta("5.0", unit), AXIS],
      ["a value missing in the row", list(row.slice(1)), meta(axis, unit), "ValueError Expected 926 input columns"],
    ];
    const out = call(files["Calibration.py"], cases.flatMap(([, x, m]) => [["predict", `(${x}, ${m})`], ["predict_many", `([${x}], ${m})`], ["assess", `(${x}, ${m})`]]));
    cases.forEach(([what, , , expected], k) => {
      const three = out.slice(3 * k, 3 * k + 3);
      const [one, many, full] = three.map((o) => o.value);
      const same = expected !== "accepted" || (one?.[0] === known.value.output[0] && many?.[0][0] === one[0] && JSON.stringify(full) === JSON.stringify(known.value));
      check(`${alignment}, ${what}: ${expected === "accepted" ? "as the positional program" : expected}, by every function`, three.every((o) => said(o) === expected) && same, three.map(said).join(" | "));
    });
    const loose = await pw.exportModel(fitted, { alignment, axisTolerance: step / 4 });
    const near = call(loose.source, [5, 3].map((part) => ["predict", `(${list(row)}, ${meta(axis.map((v) => v + step / part), unit)})`])).map(said);
    check(`${alignment}, axisTolerance of a quarter of a channel: a fifth is accepted, a third is not`, near.join() === `accepted,${AXIS}`, near.join());
  }
  const ordered = (await pw.exportModel(fitted, { calibration: cal, alignment: "strict" })).source;
  const numbers = (source) => source.split("\n").filter((line) => /^_[SD]\w+ = /.test(line)).join("\n");
  check("the numbers of the model are those of the positional program", numbers(ordered) === numbers(plain.source) && plain.source.includes("def predict(row):") && !plain.source.includes("metadata"));

  // The unit is the one text of a user in the source: digits, never code.
  for (const [what, label] of [
    ["PATworks' label", A.label],
    ["quotes, a backslash, line breaks and a comma", "'\"\\\n\r,\t\"\"\"'''"],
    ["code", "'); __import__('os').abort()  #"],
    ["a template's name", "@OUTER@ @AXIS@ @_finite"],
    ["letters beyond ASCII", "µm · cm⁻¹ 😀"],
  ]) {
    const { files, manifest } = await pw.exportBundle(await fitOn(A.axis, label), A.probe, { alignment: "strict" });
    const source = files["Calibration.py"];
    const texts = [source, files["reference.tsv"], files["verify.py"], files["README.md"]];
    check(`${what} as unit: hexadecimal digits in the source and in the rows`, /^[\x20-\x7e\n]*$/.test(source) && source.split("\n").length === reorder.files["Calibration.py"].split("\n").length && texts.every((text) => !text.includes(label)) && files["reference.tsv"].split("\n")[2] === `XAxisUnits\t${Buffer.from(label, "utf8").toString("hex")}` && manifest.FittedSchema.XAxisUnits === label);
    passes(`${what} as unit`, files, ["PASS reference.tsv (1 rows)", "PASS invalid-header.tsv (1 rows) rejected with FeatureUnits"]);
  }

  // Gaps: a row refused for its infinite value has the right header.
  const holes = X.map((r, i) => r.map((v, j) => (i === 3 && j === 1 ? NaN : v)));
  const imputed = await pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: 2 })).fit(dataset(holes, y, A.axis));
  const gaps = await pw.exportBundle(imputed, [[1, NaN, 1, 0]], { alignment: "reorder" });
  passes("an imputer behind the check of the axis (ExportMissingDataTest)", gaps.files, ["PASS reference.tsv (1 rows)", "PASS invalid-header.tsv", "PASS reversed.tsv (1 rows) max", "PASS nonfinite.tsv (3 rows)"]);
  const single = await pw.pipeline(pw.pls({ components: 1 })).fit(dataset(X.map((r) => [r[0]]), y, [900]));
  const alone = await pw.exportBundle(single, [[1]], { alignment: "strict" });
  check("one channel cannot be turned round", names(alone.manifest)[0] === "reference.tsv,invalid-header.tsv");
  passes("one channel", alone.files, ["PASS invalid-header.tsv"]);

  await refused("a tolerance that leaves two channels in doubt", () => pw.exportModel(fitted, { alignment: "strict", axisTolerance: step / 2 }), "AXIS_MISMATCH", "patworks:io:FeatureAxis");
  // featureSchema() has it for both of its alignments, and its Library entry and that of exportModel() say so.
  const rounded = new pw.Dataset({ ...test, axis: cal.axis.map((v) => v + step / 5) });
  for (const alignment of ["strict", "reorder"]) {
    const passed = (axisTolerance) => pw.featureSchema({ alignment, axisTolerance }).fit(cal).then((schema) => schema.transform(rounded)).then(() => "accepted", (e) => e.code);
    const both = [await passed(step / 4), await passed(0)].join();
    check(`featureSchema(), ${alignment}: the tolerance counts`, both === "accepted,AXIS_MISMATCH", both);
  }
  const { e: entries } = JSON.parse(readFileSync(root + "web/library-data.json", "utf8"));
  const tolerance = (name) => entries[name].o.find(({ n }) => n === "axisTolerance");
  check("the Library says so", !tolerance("FeatureSchema").only && /in the same way with alignment: "reorder"/.test(tolerance("exportModel").h));
  await refused("a tolerance without an alignment that uses it", () => pw.exportModel(fitted, { axisTolerance: 0.1 }), "INVALID_OPTION");
  check("... the default written out asks for nothing", (await pw.exportModel(fitted, { calibration: cal, alignment: "positional", axisTolerance: 0 })).source === plain.source);
  for (const axisTolerance of [-1, NaN, Infinity, "0", null]) await refused(`axisTolerance ${axisTolerance}`, () => pw.exportModel(fitted, { alignment: "strict", axisTolerance }), "INVALID_OPTION");
  for (const alignment of ["Strict", "", null, true]) await refused(`alignment ${JSON.stringify(alignment)}`, () => pw.exportModel(fitted, { alignment }), "INVALID_OPTION");
  await refused("metadata given: the header is the model's own", () => pw.exportBundle(nm, A.probe, { alignment: "strict", metadata: { XAxis: A.axis } }), "INVALID_OPTION", "patworks:io:NoExportSchema");
  await refused("half a surrogate pair as unit", async () => pw.exportModel(await fitOn(A.axis, "\ud800"), { alignment: "strict" }), "INVALID_OPTION", "patworks:io:FeatureUnits");
}

console.log("PATworks: the executed pipelines (exportCases) and the NumPy reference");
const raw = patworks.raw;
const bundles = {};
for (const { name, steps, data, probes, domain, limitMethod } of [...raw.cases, { ...raw.beer, data: null, domain: true }]) {
  const cal = data ? dataset(rows(raw[data]), raw.y, raw.axis) : beer.role("calibration");
  const test = data ? rows(raw[probes]) : beer.role("test");
  const fitted = await fitOf(steps, cal);
  const bundle = await pw.exportBundle(fitted, test, { modelID: name, absTol: raw.absTol, relTol: raw.relTol, ...(domain ? { calibration: cal, ...(limitMethod && { limitMethod }) } : {}) });
  bundles[name] = { ...bundle, fitted, cal, test };
  const list_ = data ? test : Array.from({ length: test.rows }, (_, i) => test.X.subarray(i * test.cols, (i + 1) * test.cols));
  passes(name, bundle.files, [`PASS reference.tsv (${list_.length} rows)`]);
  independent(name, bundle.files["Calibration.py"], list_, reference.cases[name], limitMethod);
  if (domain && !limitMethod) independent(name, (await pw.exportModel(fitted, { calibration: cal, limitMethod: "percentile" })).source, list_, reference.cases[name], "percentile");
}
{
  const { X, y, axis, probes } = patworks.rawWidth;
  const cal = dataset(X, y, axis);
  const fitted = await pw.pipeline(pw.msc(), pw.savgol({ window: 7, polyOrder: 2, derivative: 1, paddingMode: "interp" }), pw.selectRange({ ranges: [[900, 909], [920, 930]] }), pw.pls({ components: 2, scale: true })).fit(cal);
  const { files, manifest } = await pw.exportBundle(fitted, probes, { calibration: cal });
  check("the raw width survives selection", manifest.NumFeaturesIn === 31 && manifest.Domain.Components === 2 && manifest.Domain.CalibrationRows === 30);
  check("the manifest names the steps and the axis", manifest.Steps.join() === "patworks.preprocessing.MSC,patworks.preprocessing.SavGol,patworks.preprocessing.RangeSelector,patworks.regression.PLS" && manifest.Axis[0] === 900 && manifest.AxisUnit === "nm");
  passes("rawWidth", files, ["PASS reference.tsv (3 rows)"]);
  independent("rawWidth", files["Calibration.py"], probes, reference.cases.rawWidth);
}

console.log("The scores of a PCA (operation transform)");
{
  // RawSpectrumExportTest, the analytical axes, with the whitened PCA of the test itself.
  const { X, query, t2, q, leverage, flags, absTol } = patworks.axes;
  const eight = dataset(X);
  const axes = await pw.pca({ numComponents: 2, whiten: true }).fit(eight);
  const { files, manifest, report } = await pw.exportBundle(axes, query, { calibration: eight });
  passes("the analytical axes", files, ["PASS reference.tsv (4 rows)"]);
  const tsv = files["reference.tsv"].trim().split("\n").slice(4).map((l) => l.split("\t").map(Number));
  close("the scores are those of transform()", tsv.flatMap((r) => r.slice(3, 5)), (await axes.transform(dataset(query))).scores, absTol, 0);
  close("T2, Q, leverage and the flags are PATworks'", tsv.flatMap((r) => [...r.slice(5, 8), ...r.slice(-4)]), t2.flatMap((v, i) => [v, q[i], leverage[i], ...flags[i]]), absTol, 0);
  check("the report and the manifest say transform, two outputs", report.operation === "transform" && manifest.Operation === "transform" && report.numOutputs === 2 && manifest.NumOutputs === 2 && report.alignment === "positional" && report.requiredMetadata.length === 0 && manifest.Steps.join() === "patworks.decomposition.PCA");
  check("the functions are transform(), transform_many() and assess()", ["def transform(row):", "def transform_many(rows):", "def assess(row):"].every((f) => files["Calibration.py"].includes(f)) && !/predict\(|predict_many/.test(files["Calibration.py"] + files["verify.py"]) && files["README.md"].includes("Call Calibration.transform with 3 finite inputs for 2 outputs.") && files["README.md"].includes("scores of a principal component analysis"));
  const [a, b] = [await pw.exportBundle(axes, [[1, 0, 0]], { calibration: eight, confidence: 0.9 }), await pw.exportBundle(axes, [[0, 0, 1000]], { calibration: eight, confidence: 0.9 })];
  check("changing the probes changes neither limits nor source", a.files["Calibration.py"] === b.files["Calibration.py"] && JSON.stringify(a.manifest.Domain) === JSON.stringify(b.manifest.Domain));
  await refused("a missing training row", () => pw.exportBundle(axes, query, { calibration: eight.take([1, 2, 3, 4, 5, 6, 7]) }), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  await refused("training rows in another order", () => pw.exportBundle(axes, query, { calibration: eight.take([7, 6, 5, 4, 3, 2, 1, 0]) }), "NOT_CALIBRATION", "patworks:diagnostics:InfluenceCalibrationOnly");
  const plain = await pw.exportModel(axes);
  check("no limits without calibration", plain.report.domain === null && !plain.source.includes("def assess("));
  const closed = (await pw.exportModel(axes, { calibration: eight })).report.domain;
  close("the closed form of both limits (ExportLimitTest)", [closed.t2Limit, closed.qLimit], [patworks.limits.axes.t2, patworks.limits.axes.q], 0, patworks.limits.axes.relTol);

  // ExportLimitTest and PortableExportRuntimeTest: what each rule flags.
  const L = patworks.limits;
  const { probes, ...expected } = reference.cases.Limits_pca;
  const cal = dataset(L.X);
  const two = await pw.pca({ numComponents: 2 }).fit(cal);
  for (const limitMethod of ["parametric", "percentile"]) {
    const bundle = await pw.exportBundle(two, probes, { calibration: cal, limitMethod });
    passes(`limitRules, ${limitMethod}`, bundle.files, ["PASS reference.tsv (4 rows)"]);
    independent(`limitRules, ${limitMethod}`, bundle.files["Calibration.py"].replaceAll("def transform", "def predict").replaceAll("[transform(", "[predict("), probes, expected, limitMethod);
    const out = call(bundle.files["Calibration.py"], probes.map((r) => ["assess", list(r)])).map((o) => o.value);
    check(`limitRules, ${limitMethod}: PATworks' flags`, JSON.stringify(out.map((o) => [Number(o.t2_flag), Number(o.q_flag)])) === JSON.stringify(L.flags[limitMethod]));
  }
  const three = dataset(L.undefined.X);
  const exact = await pw.pca({ numComponents: 3 }).fit(three);
  await refused("three components describe three channels exactly", () => pw.exportModel(exact, { calibration: three }), "UNSUPPORTED_MODEL", "patworks:io:ExportLimit");
  check("... without limits they are exported", (await pw.exportModel(exact)).report.numOutputs === 3);
  const line = dataset(Array.from({ length: 10 }, (_, i) => [i + 1, 0, 0]));
  const unresolved = await pw.pca({ numComponents: 2 }).fit(line);
  await refused("an unresolved component path (RawSpectrumExportTest)", () => pw.exportModel(unresolved, { calibration: line }), "UNSUPPORTED_MODEL", "patworks:io:ExportDomain");

  // ExportMissingDataTest: a PCA whose imputation stopped, and one that ended.
  const g = patworks.gapped;
  const gapped = dataset(rows(g.gapped));
  const stopped = await pw.pca({ numComponents: 2, missingX: "em", maxIterations: 2 }).fit(gapped);
  await refused("a PCA whose imputation stopped", () => pw.exportModel(stopped), "NONCONVERGED_EM", "patworks:io:NonconvergedEM");
  const { report: allowed } = await pw.exportModel(stopped, { allowNonconvergedEM: true });
  check("... or it is allowed, and the report has it", allowed.em.length === 1 && allowed.em[0].model === "patworks.decomposition.PCA" && allowed.em[0].converged === false && allowed.em[0].numIterations === 2 && allowed.em[0].maxIterations === 2 && allowed.em[0].terminationReason === "maximum-iterations" && allowed.em[0].numMissing === gapped.X.filter(Number.isNaN).length && allowed.em[0].lastRelativeChange === stopped.lastRelativeChange, JSON.stringify(allowed.em));
  const ended = await pw.pca({ numComponents: 2, missingX: "em", maxIterations: 5000 }).fit(gapped);
  const filled = await pw.exportBundle(ended, rows(g.X).slice(0, 3), { calibration: gapped });
  passes("a PCA of filled gaps, with the limits of the filled rows", filled.files, ["PASS reference.tsv (3 rows)"]);
  await refused("... whose program takes no gap", () => pw.exportBundle(ended, rows(g.probes)), "INVALID_PROBES", "patworks:io:ExportProbes");
  await refused("... nor other gaps in the calibration rows", () => pw.exportModel(ended, { calibration: dataset(rows(g.gapped).map((r, i) => (i ? r : r.map((v, j) => (j === 0 ? NaN : v))))) }), "NOT_CALIBRATION", "patworks:io:ExportCalibrationMissing");

  // Beer: steps that end in pca(), and a pca() before a regression.
  const beers = beer.role("calibration");
  const test = beer.role("test");
  const spectra = Array.from({ length: test.rows }, (_, i) => test.X.subarray(i * test.cols, (i + 1) * test.cols));
  for (const name of ["BeerPCA", "BeerScoresPLS"]) {
    const { steps, ...values } = reference.cases[name];
    const fitted = await fitOf(steps, beers);
    const { files: made, manifest: its } = await pw.exportBundle(fitted, test, { calibration: beers });
    passes(name, made, ["PASS reference.tsv (20 rows)"]);
    independent(name, made["Calibration.py"], spectra, values);
    check(`${name}: the manifest names every step`, its.Steps.at(name === "BeerPCA" ? -1 : -2) === "patworks.decomposition.PCA" && its.Steps.length === steps.length);
    keepsRows(name, made, beers, test.X);
  }
  const scored = await pw.fitSteps([pw.asls(), pw.snv(), pw.pca({ numComponents: 3, whiten: true })], beers);
  const strict = await pw.exportBundle(scored, test, { calibration: beers, alignment: "reorder" });
  passes("AsLS, SNV and a whitened PCA, which check the axis", strict.files, ["PASS reference.tsv (20 rows)", "PASS invalid-header.tsv (1 rows) rejected with FeatureUnits", "PASS reversed.tsv (1 rows) max absolute error"]);
  check("... by transform(row, metadata)", strict.files["Calibration.py"].includes("def transform(row, metadata):") && strict.files["README.md"].includes("transform(row, {"));
  close("... the scores of the steps", strict.files["reference.tsv"].trim().split("\n").slice(4).flatMap((l) => l.split("\t").slice(926, 929).map(Number)), (await scored.transform(test)).X);
  const grouped = new pw.Dataset({ ...beers, groups: beers.ids.map((_, i) => `g${i % 4}`), groupName: "batch" });
  passes("GroupCenter (centroid) and a PCA", (await pw.exportBundle(await pw.fitSteps([pw.groupCenterStep({ mode: "centroid" }), pw.pca({ numComponents: 3 })], grouped), test, { calibration: grouped })).files, ["PASS reference.tsv (20 rows)"]);
  const holes = new pw.Dataset({ ...beers, X: beers.X.map((v, i) => (i % 97 === 0 ? NaN : v)) });
  const imputed = await pw.fitSteps([pw.fittedImputerStep(), pw.snv(), pw.pca({ numComponents: 2 })], holes);
  passes("an imputer and a PCA", (await pw.exportBundle(imputed, holes.take([0, 1]), { calibration: holes })).files, ["PASS reference.tsv (2 rows)", "PASS nonfinite.tsv (3 rows)"]);
  passes("a PCA of a share of the variance", (await pw.exportBundle(await pw.pca({ numComponents: 0.99 }).fit(beers), test, { calibration: beers })).files, ["PASS reference.tsv (20 rows)"]);
  const pair = several(beers, Array.from(beers.y).flatMap((v, i) => [v, Math.sin(i)]), ["a", "b"]);
  passes("a PCA before two responses", (await pw.exportBundle(await pw.pipeline(pw.snv(), pw.pca({ numComponents: 5 }), pw.pls({ components: 2 })).fit(pair), test, { calibration: pair })).files, ["PASS reference.tsv (20 rows)"]);

  // What is refused, and when.
  const unknown = await pw.exportModel(await pw.fitSteps([pw.snv(), pw.step("FeatureModeScaler", {}), pw.pca({ numComponents: 2 })], beers)).catch((error) => error);
  check("a step without a program before it is named", unknown.code === "UNSUPPORTED_EXPORT" && unknown.message.startsWith("Step 2 (FeatureModeScaler) cannot be exported."), String(unknown.message));
  const later = await pw.exportModel(await pw.fitSteps([pw.pcaImputerStep(), pw.pca({ numComponents: 2 })], beers)).catch((error) => error);
  check("so is one of a later family", later.code === "UNSUPPORTED_EXPORT" && later.message.includes("PCAImputer"), String(later.message));
  await refused("an unfitted pca()", () => pw.exportModel(pw.pca()), "NOT_FITTED", "patworks:io:UnfittedExport");
  const noise = await pw.pca({ numComponents: 3, whiten: true }).fit(dataset(Array.from({ length: 12 }, (_, i) => Array.from({ length: 9 }, (_, j) => 1 + Math.sin(i) * j + 1e-10 * Math.cos(7 * i * j)))));
  const worn = await pw.exportModel(noise).catch((error) => error);
  check("whitening of a component without variance is refused with the cause", worn.code === "UNSUPPORTED_EXPORT" && worn.message.includes("whitening divides it by its standard deviation"), String(worn.message));
  const edited = new pw.Dataset({ ...beers, X: beers.X.slice() });
  const own = await pw.pca({ numComponents: 2 }).fit(edited);
  const before = (await pw.exportModel(own)).source;
  edited.X[5] += 1;
  await refused("spectra edited after the fit", () => pw.exportModel(own), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  edited.X[5] = beers.X[5];
  const waiting = [pw.exportModel(own), pw.exportBundle(own, test)];
  own.dispose();
  scored.dispose();
  const [one, many] = await Promise.all(waiting);
  check("a PCA disposed after the call is exported, in a bundle too", one.source === before && many.files["Calibration.py"] === before);
  await refused("... and refused by the next", () => pw.exportModel(own), "STALE_HANDLE");
  await refused("... as the steps are", () => pw.exportBundle(scored, test), "STALE_HANDLE");
}

console.log("Preprocessing alone");
{
  // exportPlan.m: a transformer or a Pipeline without a model is exported as it is, operation "transform", an output for each variable that leaves it.
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const p = cal.cols;
  const asked = (source, data, name = "transform", more = "") => call(source, data.ids.map((_, i) => [name, more ? `(${list(data.X.subarray(i * p, (i + 1) * p))}, ${more})` : list(data.X.subarray(i * p, (i + 1) * p))])).flatMap((o) => o.value ?? [NaN]);

  // SNV and autoscaling, written here from their definitions.
  {
    const rowsOf = (data) => data.ids.map((_, i) => Array.from(data.X.subarray(i * p, (i + 1) * p)));
    const mean = (v) => v.reduce((sum, x) => sum + x, 0) / v.length;
    const normal = (row) => { const m = mean(row); const sd = Math.sqrt(mean(row.map((x) => (x - m) ** 2))); return row.map((x) => (x - m) / sd); };
    const learned = rowsOf(cal).map(normal);
    const columns = learned[0].map((_, j) => learned.map((row) => row[j]));
    const centers = columns.map(mean);
    const scales = columns.map((v, j) => Math.sqrt(v.reduce((sum, x) => sum + (x - centers[j]) ** 2, 0) / v.length)); // (StandardScaler.m: var(X, 1, 1))
    const expected = rowsOf(test).flatMap((row) => normal(row).map((x, j) => (x - centers[j]) / scales[j]));
    const fitted = await pw.fitSteps([pw.snv(), pw.standardScale()], cal);
    const { files, manifest, report } = await pw.exportBundle(fitted, test);
    passes("SNV and autoscaling, without a model", files, ["PASS reference.tsv (20 rows)"]);
    const got = asked(files["Calibration.py"], test);
    // (Autoscaling divides by a spread that is small beside the values: 1e-10 of the size is some 1e5 roundings.)
    close("... the program gives what the definitions give", got, expected);
    check("... and an operation transform with an output for each channel", report.operation === "transform" && manifest.Operation === "transform" && report.numOutputs === p && manifest.NumOutputs === p && manifest.Domain === null && report.svm === null && report.em.length === 0 && manifest.Steps.join() === "patworks.preprocessing.SNV,patworks.preprocessing.StandardScaler" && !files["Calibration.py"].includes("predict"));
    check("... at the axis that the report and the manifest name", JSON.stringify(report.outputAxis) === JSON.stringify(Array.from(cal.axis)) && JSON.stringify(manifest.OutputAxis) === JSON.stringify(report.outputAxis) && files["README.md"].includes("The outputs are the spectrum as the last step leaves it, one value for each of OutputAxis in manifest.json."));
    check("exportModel and exportBundle give the same source", (await pw.exportModel(fitted)).source === files["Calibration.py"]);
    keepsRows("steps alone", files, cal, test.X);
    const row = list(test.X.subarray(0, p));
    const said = call(files["Calibration.py"], [["transform_many", `[${row}, ${row}]`], ["transform", "[1.0, 2.0]"], ["transform", `[inf] + ${row}[1:]`], ["transform", `[0.5]*${p}`]]);
    check("... transform_many() takes several rows, and a wrong row is refused", said[0].value.length === 2 && said[0].value[0].length === p && said.slice(1).every((o) => o.error === "ValueError"), JSON.stringify(said.slice(1)));
    fails("a changed scale", { ...files, "Calibration.py": files["Calibration.py"].replace(/(_S2_SCALE = \[)(-?[\d.e-]+)/, "$1$2+1e-3") }, "output 1");
    await refused("limits, which are those of a model", () => pw.exportModel(fitted, { calibration: cal }), "UNSUPPORTED_MODEL", "patworks:io:ExportDomain");
  }

  // Every kind of step that changes how many outputs there are, and those that other modules fit, against fitSteps().transform().
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 4}`), groupName: "batch" });
  const chains = {
    "one row-wise step": [pw.vectorNormalize()],
    "MSC": [pw.msc()],
    "EMSC and Pareto scaling": [pw.emsc(), pw.paretoScale()],
    "a baseline, a derivative and SNV": [pw.asls(), pw.savgol({ window: 9, polyOrder: 2, derivative: 1 }), pw.snv()],
    "a range of channels": [pw.selectRange({ start: 600, end: 900 }), pw.snv()],
    "a cropped derivative": [pw.simcaDerivative({ window: 15, paddingMode: "crop" })],
    "a PCA before another step": [pw.snv(), pw.pca({ numComponents: 4 }), pw.standardScale()],
    "GroupCenter (centroid)": [pw.groupCenterStep({ mode: "centroid" })],
    "band features": [pw.spectralBandFeatures({ bands: [[700, 750], [800, 900]], measures: ["area", "height"] })],
  };
  for (const [name, steps] of Object.entries(chains)) {
    const fitted = await pw.fitSteps(steps, grouped);
    const { files, report, manifest } = await pw.exportBundle(fitted, test, { alignment: "strict" });
    passes(name, files, ["PASS reference.tsv (20 rows)", "PASS invalid-header.tsv (1 rows) rejected with FeatureUnits", "PASS reversed.tsv (1 rows) rejected with FeatureAxis"]);
    close(`${name}: what fitSteps() gives`, asked(files["Calibration.py"], test, "transform", `{"XAxis": ${list(cal.axis)}, "XAxisUnits": "${cal.axisUnit}"}`), (await fitted.transform(new pw.Dataset({ ...test, groups: test.ids.map(() => "g1"), groupName: "batch" }))).X);
    const computed = fitted.features !== null;
    check(`${name}: its outputs`, report.numOutputs === fitted.outputAxis.length && (computed ? !report.outputAxis && !("OutputAxis" in manifest) && files["README.md"].includes("one value for each feature that it computes") : JSON.stringify(report.outputAxis) === JSON.stringify(Array.from(fitted.outputAxis))));
  }
  const holes = new pw.Dataset({ ...cal, X: cal.X.map((v, i) => (i % 97 === 0 ? NaN : v)) });
  const imputed = await pw.exportBundle(await pw.fitSteps([pw.fittedImputerStep(), pw.snv()], holes), holes.take([0, 1]));
  passes("an imputer and SNV", imputed.files, ["PASS reference.tsv (2 rows)", "PASS nonfinite.tsv (3 rows)"]);

  // What is refused, and when.
  const unknown = await pw.exportModel(await pw.fitSteps([pw.snv(), pw.step("FeatureModeScaler", {})], cal)).catch((error) => error);
  check("a step without a program is named", unknown.code === "UNSUPPORTED_EXPORT" && unknown.message.startsWith("Step 2 (FeatureModeScaler) cannot be exported. No steps have been skipped."), String(unknown.message));
  const later = await pw.exportModel(await pw.fitSteps([pw.pcaImputerStep(), pw.snv()], cal)).catch((error) => error);
  check("so is one of a later family", later.code === "UNSUPPORTED_EXPORT" && later.message.includes("PCAImputer"), String(later.message));
  await refused("GroupCenter within groups", async () => pw.exportModel(await pw.fitSteps([pw.groupCenterStep()], grouped)), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  for (const [what, steps] of [["a step", pw.snv()], ["a list of steps", [pw.snv(), pw.savgol()]]]) await refused(`${what} that is not fitted`, () => pw.exportModel(steps), "NOT_FITTED", "patworks:io:UnfittedExport");
  const single = await pw.exportModel(await pw.fitStep(pw.whittaker({ lambda: 10 }), cal)).catch((error) => error);
  check("a step of fitStep() is refused with the way round", single.code === "UNSUPPORTED_EXPORT" && single.message.includes("Fit the step with pw.fitSteps([step], dataset)"), String(single.message));
  const worn = await pw.exportModel(await pw.fitSteps([pw.snv()], dataset(Array.from({ length: 12 }, (_, i) => Array.from({ length: 9 }, (_, j) => 1e9 + Math.sin(i * j + j)))))).catch((error) => error);
  check("steps whose rounding shows are refused, as such", worn.code === "UNSUPPORTED_EXPORT" && worn.message.startsWith("The steps are too ill-conditioned to export: on calibration row 0 (0-based) and variable ") && worn.message.includes("Subtract the constant baseline from the spectra before fitting."), String(worn.message));
  const edited = new pw.Dataset({ ...cal, X: cal.X.slice() });
  const own = await pw.fitSteps([pw.msc()], edited);
  const before = (await pw.exportModel(own)).source;
  edited.X[5] += 1;
  await refused("spectra edited after the fit", () => pw.exportModel(own), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  edited.X[5] = cal.X[5];
  const waiting = [pw.exportModel(own), pw.exportBundle(own, test)];
  own.dispose();
  own.dispose();
  const [one, many] = await Promise.all(waiting);
  check("steps disposed after the call are exported, in a bundle too", one.source === before && many.files["Calibration.py"] === before && own.disposed);
  await refused("... and refused by the next", () => pw.exportModel(own), "STALE_HANDLE");
}

console.log("Support vector machines");
{
  const M = patworks.machines;
  /** The rows of `data` as the machine at the end of `fitted` sees them. */
  const seen = async (fitted, data) => {
    const { xMean, xScale } = fitted.details;
    const before = fitted.steps.slice(0, -1);
    const X = before.length ? (await pw.fitSteps(before, data)).transformed.X : data.X;
    return Array.from(X, (v, k) => (v - xMean[k % xMean.length]) / xScale[k % xMean.length]);
  };
  const holds = (text, values) => {
    const numbers = new Set(text.match(/-?\d+\.\d+(?:e[+-]?\d+)?/g)?.map(Number));
    return values.filter((v) => !Number.isInteger(v) && numbers.has(v)).length;
  };
  const beers = beer.role("calibration");
  const test = beer.role("test");
  const spectra = Array.from({ length: test.rows }, (_, i) => test.X.subarray(i * test.cols, (i + 1) * test.cols));

  const supports = ({ details }) => new Set(details.supportIndices ?? details.binaryModels.flatMap((m) => m.supportIndices)).size;
  /** A solver that goes on until its solution is that of the reference, which has no tolerance. */
  const exactly = { tolerance: 1e-11, maxIterations: 1e7 };
  /** The program of `fitted` against NumPy's: predictions, or decision values and the class that they give. */
  const numpy = async (name, fitted, op, probes, expected) => {
    const { source } = await pw.exportModel(fitted, { allowTrainingData: true });
    if (op === "lssvm") return independent(name, source, probes, expected);
    const out = call(source, probes.map((r) => [op === "svmda" ? "decision" : "predict", list(r)])).map((o) => o.value);
    close(`${name}: Python's ${op === "svmda" ? "decision values" : "predictions"} equal those of libsvm's solution`, out.flat(), expected.predictions.flat());
    if (op !== "svmda") return;
    const names = call(source, probes.map((r) => ["classify", list(r)])).map((o) => o.value);
    check(`${name}: classify() names its largest`, names.every((c, i) => c === fitted.classes[expected.predictions[i].indexOf(Math.max(...expected.predictions[i]))]), names.join());
  };

  // exportCases, supportVectorMachines and scaledExactZeros: PATworks' data and options, NumPy's values.
  for (const group of [M.machines, M.zeros]) {
    for (const { name, answer, steps } of group.cases) {
      const { kernel, op } = steps.at(-1);
      const isClass = op === "svmda";
      for (const [k, y] of (answer === "y" ? group.y : [null]).entries()) {
        const data = dataset(group.X, y, group.axis, { axisUnit: group.axisUnit, ...(isClass && { classes: group.group, className: "level" }) });
        const fitted = await fitOf(steps, data);
        const { files, manifest, report } = await pw.exportBundle(fitted, group.probes, { modelID: name, alignment: group.alignment, allowTrainingData: true });
        const label = answer === "y" && group.y.length > 1 ? `${name}${k + 1}` : name;
        const lines = [`PASS reference.tsv (${group.probes.length} rows)`, ...(group.alignment === "reorder" ? ["PASS invalid-header.tsv (1 rows) rejected with FeatureUnits", "PASS reversed.tsv (1 rows) max"] : [])];
        passes(label, files, lines);
        await numpy(label, op === "lssvm" ? fitted : await fitOf(steps.with(-1, { ...steps.at(-1), ...exactly }), data), op, group.probes, reference.cases[label]);
        const nonlinear = kernel !== "linear";
        const svm = { kernel, containsFittedSpectra: nonlinear, dataIncluded: !nonlinear ? "linear weights" : op === "lssvm" ? "all standardized training spectra" : "standardized support vectors", ...(op !== "lssvm" && { converged: true }), ...(isClass && { classes: fitted.classes }) };
        check(`${label}: the report and the manifest say what is in it`, JSON.stringify(report.svm) === JSON.stringify(svm) && JSON.stringify(manifest.SVM) === JSON.stringify({ Kernel: kernel, ContainsFittedSpectra: nonlinear, DataIncluded: svm.dataIncluded, ...(op !== "lssvm" && { Converged: true }), ...(isClass && { Classes: fitted.classes }) }) && manifest.Steps.at(-1) === { lssvm: "patworks.regression.LSSVM", svr: "patworks.regression.SVR", svmda: "patworks.classification.SVMDA" }[op] && report.numOutputs === (isClass ? fitted.classes.length : 1) && report.operation === (isClass ? "decision" : "predict") && report.domain === null, JSON.stringify([report.svm, manifest.SVM, manifest.Steps]));
        const own = await seen(fitted, data);
        const [found, all] = [holds(files["Calibration.py"], own), own.filter((v) => !Number.isInteger(v)).length];
        check(`${label}: ${!nonlinear ? "no value of a calibration row is in the program" : op === "lssvm" ? "every calibration row is in the program, as the report says" : "the support vectors are in the program, once each"}`, !nonlinear ? found === 0 : op === "lssvm" ? found > 0.99 * all : Math.abs(found / data.cols - supports(fitted)) < 1 && files["Calibration.py"].split("_CENTERS = [")[1].split("]")[0].split(",").length === supports(fitted) * data.cols, `${found} of ${all}`);
        check(`${label}: the README says so`, files["README.md"].includes(`This export contains ${svm.dataIncluded}`) && files["README.md"].includes("individual calibration rows") === nonlinear);
      }
    }
  }
  {
    // RawSpectrumExportTest, linearAndNonlinearSvmDiscloseDifferentParameters
    const { X, y, dataIncluded } = M.disclosed;
    const data = dataset(X, y);
    const first = (await pw.exportModel(await pw.pipeline(pw.lssvm({ kernel: "linear" })).fit(data))).report.svm;
    const second = await pw.pipeline(pw.lssvm({ kernel: "rbf" })).fit(data);
    await refused("PATworks: an rbf LS-SVM without allowTrainingData", () => pw.exportModel(second), "TRAINING_DATA_EXPORT", "patworks:io:TrainingDataExport");
    const words = await pw.exportModel(second).catch((error) => error.message);
    check("... in PATworks' words", words.startsWith("This rbf export would contain all standardized training spectra (individual training rows). Check that the recipients may see the calibration data, then pass allowTrainingData: true."), words);
    const allowed = (await pw.exportModel(second, { allowTrainingData: true })).report.svm;
    check("... which discloses other parameters than a linear one", first.containsFittedSpectra === false && allowed.containsFittedSpectra === true && allowed.dataIncluded === dataIncluded);
  }

  {
    // RawSpectrumExportTest, classDecisionAndLabelOrderAreExplicit
    const { X, labels, probes, outputs, absTol } = M.decided;
    const data = dataset(X, null, undefined, { classes: labels, className: "kind" });
    const fitted = await pw.pipeline(pw.svmda({ kernel: "rbf" })).fit(data);
    await refused("PATworks: an rbf SVMDA without allowTrainingData", () => pw.exportBundle(fitted, X.slice(0, probes)), "TRAINING_DATA_EXPORT", "patworks:io:TrainingDataExport");
    const { files, manifest, report } = await pw.exportBundle(fitted, X.slice(0, probes), { allowTrainingData: true });
    check("... the operation is decision, with the classes in their order", manifest.Operation === "decision" && report.operation === "decision" && JSON.stringify(manifest.SVM.Classes) === JSON.stringify(["alpha", "beta", "gamma"]) && manifest.NumOutputs === outputs);
    const said = await fitted.predict(data.take([0, 1, 2]));
    close("... and the decision values are the engine's", files["reference.tsv"].trim().split("\n").slice(4).flatMap((l) => l.split("\t").slice(3).map(Number)), said.decision, absTol, 0);
    passes("PATworks' three classes", files, ["PASS reference.tsv (3 rows)"]);
    const source = files["Calibration.py"];
    check("the functions are decision(), decision_many() and classify()", ["def decision(row):", "def decision_many(rows):", "def classify(row):"].every((f) => source.includes(f)) && !source.includes("def predict") && files["README.md"].includes("Call Calibration.decision with 3 finite inputs for 3 outputs.") && files["README.md"].includes("Use classify for the winning text label") && files["README.md"].includes("not calibrated probabilities"));
    // The verifier compares the class too.
    fails("a program with its classes in another order", { ...files, "Calibration.py": source.replace(/(CLASS_NAMES = tuple\(.* for s in \[)('\w+'), ('\w+')/, "$1$3, $2") }, "Class names differ from the exported ones");
    fails("a program that takes the smallest value", { ...files, "Calibration.py": source.replace("CLASS_NAMES[max(", "CLASS_NAMES[min(") }, "the class differs");
    const lines = files["reference.tsv"].split("\n");
    const row = lines[4].split("\t");
    [row[3], row[4]] = [row[4], row[3]];
    fails("two decision values exchanged", { ...files, "reference.tsv": lines.with(4, row.join("\t")).join("\n") }, "reference.tsv row 1");
    // Class names are the user's text: digits in the program.
    const evil = ["'''; import os #", "\\", "line\nbreak \"q\" µ 😀"];
    const hostile = await pw.pipeline(pw.svmda()).fit(dataset(X, null, undefined, { classes: labels.map((c) => evil[["alpha", "beta", "gamma"].indexOf(c)]), className: evil[0] }));
    const its = await pw.exportBundle(hostile, X.slice(0, 5));
    passes("hostile class names", its.files, ["PASS reference.tsv (5 rows)"]);
    check("... are digits in the source", /^[\x20-\x7e\n]*$/.test(its.files["Calibration.py"]) && ["Calibration.py", "verify.py", "README.md", "reference.tsv"].every((f) => !/import os|break/.test(its.files[f])));
    check("... and come back whole", call(its.files["Calibration.py"], X.map((r) => ["classify", list(r)])).map((o) => o.value).join("|") === (await hostile.predict(dataset(X))).labels.join("|"));
    // Numbers as classes, two classes, and probabilities, which stay here.
    const numbered = await pw.pipeline(pw.svmda({ probability: true, kernel: "rbf" })).fit(dataset(X, null, undefined, { classes: labels.map((c) => (c === "beta" ? 10 : 2)), className: "k" }));
    const two = await pw.exportBundle(numbered, X, { allowTrainingData: true, alignment: "reorder" });
    passes("two classes, with a check of the axis", two.files, ["PASS reference.tsv (24 rows)", "PASS invalid-header.tsv", "PASS reversed.tsv"]);
    check("... classify(row, metadata), and no probability", two.files["Calibration.py"].includes("def classify(row, metadata):") && !/proba/i.test(two.files["Calibration.py"]) && two.report.numOutputs === 2 && two.report.svm.classes.join() === "2,10");
    // One spectrum in both classes and midway between the others: rounding decides the vote.
    const torn = await pw.exportModel(await pw.pipeline(pw.svmda({ scale: false })).fit(dataset([[0, 0], [1, 1], [1, 1], [2, 2]], null, undefined, { classes: ["a", "a", "b", "b"], className: "k" }))).catch((error) => error);
    check("a spectrum on the boundary between two classes stops the export, which names them", torn.code === "UNSUPPORTED_EXPORT" && /on calibration row 1 \(0-based\) and class 0 \(0-based\) the exported arithmetic gives [\d.]+ and the engine/.test(torn.message) && torn.message.includes("lies on the boundary between class 0 and class 1"), String(torn.message));
  }

  // Beer: NumPy on the test beers.
  const levels = new pw.Dataset({ ...beers, classes: Array.from(beers.y, (v) => (v < 10.6 ? "low" : v < 11.5 ? "medium" : "high")), className: "extract" });
  for (const name of ["BeerLSSVM", "BeerLSSVMPolynomial", "BeerSVR", "BeerSVRLinear", "BeerSVMDA", "BeerSVMDALinear"]) {
    const { steps, ...values } = reference.cases[name];
    const { op } = steps.at(-1);
    const fitted = await fitOf(steps, levels);
    const { files } = await pw.exportBundle(fitted, test, { alignment: "strict", allowTrainingData: true });
    passes(name, files, ["PASS reference.tsv (20 rows)", "PASS reversed.tsv (1 rows) rejected with FeatureAxis"]);
    await numpy(name, op === "lssvm" ? fitted : await fitOf(steps.with(-1, { ...steps.at(-1), ...exactly }), levels), op, spectra, values);
  }

  // Every kernel and other options, behind other steps; a new spectrum far from the others too.
  const strange = [spectra[0].map((v) => -v), spectra[0].map((v) => v / 1000), spectra[0].map((v, j) => (j < 400 ? 0 : v)), spectra[0].map((v) => 3 * v + 1), spectra[0].map((_, j) => j / 926)];
  for (const [what, steps, options, kind] of [
    ["raw spectra, rbf", [], {}],
    ["raw spectra, not autoscaled", [], { scale: false, kernelScale: 2 }],
    ["AsLS and SNV, a cubic kernel", [pw.asls({ lambda: 1e5 }), pw.snv()], { kernel: "polynomial" }],
    ["a selection, a sigmoid of a small gamma", [pw.snv(), pw.selectRange({ ranges: [[1200, 1500]] })], { kernel: "sigmoid", kernelScale: 30, gamma: 0.5, coef0: -1 }],
    ["OPLS, linear", [pw.snv(), pw.oplsFilter()], { kernel: "linear", gamma: 0.01 }],
    ["few megabytes for the kernel", [pw.msc()], { cacheSizeMB: 0.001 }],
    ["SVR on spectra, rbf", [pw.detrend(), pw.snv()], { boxConstraint: 10 }, "svr"],
    ["nu-SVR, sigmoid", [pw.snv()], { type: "nu", nu: 0.3, kernel: "sigmoid", kernelScale: 60 }, "svr"],
    ["SVR, every sample in the tube", [pw.snv()], { epsilon: 9 }, "svr"],
    ["SVMDA, cubic", [pw.snv()], { kernel: "polynomial" }, "svmda"],
    ["nu-SVMDA behind GLSW", [pw.snv(), pw.glsw({ alpha: 0.1, xExternal: beers.take([0, 1, 2, 3]) })], { type: "nu", nu: 0.2, kernel: "rbf" }, "svmda"],
    ["SVMDA, linear, by wss2, not autoscaled", [pw.pca({ numComponents: 5 })], { solver: "wss2", scale: false, classWeights: [1, 2, 3] }, "svmda"],
  ]) {
    const [op, isClass] = [kind ?? "lssvm", kind === "svmda"];
    const fitted = await pw.pipeline(...steps, pw[op](options)).fit(levels);
    const { files } = await pw.exportBundle(fitted, test, { allowTrainingData: true });
    passes(what, files, ["PASS reference.tsv (20 rows)"]);
    const out = call(files["Calibration.py"], strange.map((r) => [isClass ? "decision" : "predict", list(r)]));
    const engine = await Promise.all(strange.map((r) => fitted.predict(dataset([Array.from(r)], null, beers.axis, { axisUnit: beers.axisUnit })).then(({ values, decision }) => Array.from(values ?? decision), () => null)));
    check(`${what}: on five strange spectra Python gives the engine's prediction or refuses`, out.every((o, i) => o.error === "ValueError" || (engine[i] !== null && worst(o.value, engine[i]) <= 1)), JSON.stringify([out.map((o) => o.value ?? o.message), engine]));
  }
  const holes = new pw.Dataset({ ...beers, X: beers.X.map((v, i) => (i % 97 === 0 ? NaN : v)) });
  const filled = await pw.pipeline(pw.fittedImputerStep(), pw.snv(), pw.lssvm()).fit(holes);
  passes("spectra with gaps", (await pw.exportBundle(filled, holes.take([0, 1]), { allowTrainingData: true })).files, ["PASS reference.tsv (2 rows)", "PASS nonfinite.tsv (3 rows)"]);
  const grouped = new pw.Dataset({ ...beers, groups: beers.ids.map((_, i) => `g${i % 4}`), groupName: "batch" });
  passes("GroupCenter (centroid)", (await pw.exportBundle(await pw.pipeline(pw.groupCenterStep({ mode: "centroid" }), pw.lssvm({ kernel: "linear" })).fit(grouped), test)).files, ["PASS reference.tsv (20 rows)"]);

  // Refusals.
  for (const [name, last] of [["svr()", pw.svr({ kernel: "linear", maxIterations: 3 })], ["svmda()", pw.svmda({ maxIterations: 1, solver: "wss2" })], ["svmda() with a kernel", pw.svmda({ kernel: "rbf", maxIterations: 1 })]]) {
    const early = await pw.pipeline(pw.snv(), last).fit(levels);
    await refused(`${name} whose solver stopped early`, () => pw.exportModel(early), "NOT_CONVERGED", "patworks:io:UnconvergedSVM");
    await refused("... with allowTrainingData too", () => pw.exportModel(early, { allowTrainingData: true }), "NOT_CONVERGED", "patworks:io:UnconvergedSVM");
    const said = await pw.exportModel(early).catch((error) => error.message);
    check("... with the advice of its own warning", /exported: the solver stopped at its limit of [13] steps .* Raise maxIterations; a smaller boxConstraint also needs fewer steps\. Then fit it again\./.test(said), said);
  }
  // PATworks' own solver finds no step any more on a few overlapping samples: more steps do not help, the other solver does.
  const few = levels.take([...Array(12).keys()]);
  const mixed = new pw.Dataset({ ...few, classes: few.ids.map((_, i) => "abc"[i % 3]) });
  const machine = (options) => pw.pipeline(pw.snv(), pw.svmda({ kernel: "rbf", ...options })).fit(mixed);
  const stalled = await machine({});
  const advice = 'Choose solver: "wss2".';
  const said = await pw.exportModel(stalled, { allowTrainingData: true }).catch((error) => error);
  check("svmda() whose solver found no step any more: refused with the advice of its warning", said.code === "NOT_CONVERGED" && said.message.includes(advice) && !/maxIterations/.test(said.message) && stalled.warnings.some((w) => w.includes(advice)), `${said.message} ${stalled.warnings}`);
  check("... where more steps and a tolerance ten times as large do not help", !(await machine({ maxIterations: 1e7 })).details.converged && !(await machine({ tolerance: 0.01 })).details.converged);
  passes("... and the advice helps", (await pw.exportBundle(await machine({ solver: "wss2" }), test, { allowTrainingData: true })).files, ["PASS reference.tsv (20 rows)"]);
  await refused("limits of an svr()", async () => pw.exportModel(await pw.pipeline(pw.svr({ kernel: "linear" })).fit(beers), { calibration: beers }), "UNSUPPORTED_MODEL", "patworks:io:ExportDomain");
  await refused("a one-class machine, which PATworks does not export", async () => pw.exportModel(await pw.pipeline(pw.oneClassSvm({ kernel: "linear", scale: false })).fit(beers)), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  const linear = await pw.pipeline(pw.snv(), pw.lssvm({ kernel: "linear" })).fit(beers);
  await refused("limits of a support vector machine", () => pw.exportModel(linear, { calibration: beers }), "UNSUPPORTED_MODEL", "patworks:io:ExportDomain");
  const power = await pw.pipeline(pw.lssvm({ kernel: "polynomial", degree: 9, kernelScale: 30 })).fit(beers);
  const { source } = await pw.exportModel(power, { allowTrainingData: true });
  const large = call(source, [["predict", list(spectra[0].map((v) => v * 1e40))]])[0];
  await refused("a probe with a kernel value beyond the range of a double", () => pw.exportBundle(power, [spectra[0].map((v) => v * 1e40)], { allowTrainingData: true }), "EXPORT_FAILED", "patworks:regression:KernelRange");
  check("a kernel value beyond the range of a double is refused by name", large.error === "ValueError" && large.message === "Nonfinite input or intermediate result", JSON.stringify(large));
  const stiff = await pw.exportModel(await pw.pipeline(pw.snv(), pw.lssvm({ gamma: 1e14, kernelScale: 3e4 })).fit(beers), { allowTrainingData: true }).catch((error) => error);
  check("a model whose terms cancel is refused with the cause", stiff.code === "UNSUPPORTED_EXPORT" && /too ill-conditioned to export: on calibration row 0 \(0-based\) the exported arithmetic gives \d/.test(stiff.message) && stiff.message.includes("Use a smaller gamma"), String(stiff.message));
  const unknown = await pw.exportModel(await pw.pipeline(pw.snv(), pw.step("FeatureModeScaler", {}), pw.lssvm({ kernel: "linear" })).fit(beers)).catch((error) => error);
  check("a step without a program before it is named", unknown.code === "UNSUPPORTED_EXPORT" && unknown.message.startsWith("Step 2 (FeatureModeScaler) cannot be exported."), String(unknown.message));
  const later = await pw.exportModel(await pw.pipeline(pw.pcaImputerStep(), pw.lssvm({ kernel: "linear" })).fit(beers)).catch((error) => error);
  check("so is one of a later family", later.code === "UNSUPPORTED_EXPORT" && later.message.includes("PCAImputer"), String(later.message));
  await refused("a flat probe", () => pw.exportBundle(linear, [Array(926).fill(1)]), "FLAT_SPECTRUM");
  await refused("an unfitted pipeline", () => pw.exportModel(pw.pipeline(pw.lssvm())), "NOT_FITTED", "patworks:io:UnfittedExport");

  // The spectra of the fit and dispose(), as for the other models.
  const edited = new pw.Dataset({ ...beers, X: beers.X.slice() });
  const own = await pw.pipeline(pw.snv(), pw.lssvm({ kernel: "linear" })).fit(edited);
  const before = (await pw.exportModel(own)).source;
  edited.X[5] += 1;
  await refused("spectra edited after the fit", () => pw.exportModel(own), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  edited.X[5] = beers.X[5];
  const { model, preprocessor } = own;
  const waiting = [pw.exportModel(own), pw.exportBundle(own, test)];
  own.dispose();
  const [one, many] = await Promise.all(waiting);
  check("a pipeline disposed after the call is exported, in a bundle too", one.source === before && many.files["Calibration.py"] === before);
  check("... and then its engine objects are free", model.__wbg_ptr === 0 && preprocessor.__wbg_ptr === 0);
  await refused("... and refused by the next", () => pw.exportModel(own), "STALE_HANDLE");
  own.dispose();
  check("a second dispose() does nothing", own.model === null);
}

console.log("PATworks: ExportLimitTest, the two limit methods");
{
  const L = patworks.limits;
  const counts = (out) => ["t2_flag", "q_flag"].map((key) => out.filter((o) => o[key]).length);
  /** The limits equal those of fitted.diagnostics(), which the page shows, within ExportLimitTest's 1e-13. */
  const asShown = async (name, fitted, domain, confidence = 0.95) => {
    const { limits } = await fitted.diagnostics(undefined, { confidence });
    close(`${name}: the limits of assess() are those of diagnostics() at ${confidence}`, [domain.T2Limit, domain.QLimit], [limits.t2, limits.q], 0, 1e-13);
  };
  const cal = dataset(L.X, L.y);
  for (const op of ["pls", "pcr"]) {
    const { probes, ...expected } = reference.cases[`Limits_${op}`];
    const fitted = await pw.pipeline(make({ op, components: 2 })).fit(cal);
    const seen = {};
    for (const limitMethod of ["parametric", "percentile"]) {
      const { files, manifest } = await pw.exportBundle(fitted, probes, { calibration: cal, limitMethod });
      passes(`${op}, ${limitMethod}`, files, ["PASS reference.tsv (4 rows)"]);
      independent(`${op}, ${limitMethod}`, files["Calibration.py"], probes, expected, limitMethod);
      const out = (seen[limitMethod] = call(files["Calibration.py"], probes.map((r) => ["assess", list(r)])).map((o) => o.value));
      check(`${op}, ${limitMethod}: PATworks' flags`, JSON.stringify(out.map((o) => [Number(o.t2_flag), Number(o.q_flag)])) === JSON.stringify(L.flags[limitMethod]));
      if (limitMethod === "parametric") {
        await asShown(op, fitted, manifest.Domain);
        const page = await fitted.diagnostics(dataset(probes));
        check(`${op}: the flags are those of diagnostics()`, page.rows.every((row, i) => row.t2Ratio > 1 === out[i].t2_flag && row.qRatio > 1 === out[i].q_flag && row.beyond === (out[i].t2_flag || out[i].q_flag)));
      }
    }
    const others = ({ t2, q, leverage, leverage_limit }) => [t2, q, leverage, leverage_limit];
    check(`${op}: the distances and the leverage check are the same with either`, JSON.stringify(seen.parametric.map(others)) === JSON.stringify(seen.percentile.map(others)));
    const [plain, named] = [await pw.exportModel(fitted, { calibration: cal }), await pw.exportModel(fitted, { calibration: cal, limitMethod: "parametric" })];
    check(`${op}: parametric is the default`, plain.source === named.source && plain.report.domain.limitMethod === "parametric");
  }

  // Beer after SNV: on the 20 test beers the methods differ in both directions.
  const beers = beer.role("calibration");
  const test = beer.role("test");
  const spectra = Array.from({ length: test.rows }, (_, i) => test.X.subarray(i * test.cols, (i + 1) * test.cols));
  for (const [name, last] of [["LimitsBeerPCR", pw.pcr({ components: 3 })], ["LimitsBeerPLS", pw.pls({ components: 3, scale: true })]]) {
    const fitted = await pw.pipeline(pw.snv(), last).fit(beers);
    for (const limitMethod of ["percentile", "parametric"]) {
      const { files, manifest } = await pw.exportBundle(fitted, test, { calibration: beers, limitMethod });
      passes(`${name}, ${limitMethod}`, files, ["PASS reference.tsv (20 rows)"]);
      independent(name, files["Calibration.py"], spectra, reference.cases[name], limitMethod);
      if (limitMethod === "parametric") await asShown(name, fitted, manifest.Domain);
      if (name !== "LimitsBeerPCR") continue;
      const flags = counts(call(files["Calibration.py"], spectra.map((x) => ["assess", list(x)])).map((o) => o.value));
      check(`beer, SNV + PCR(3), ${limitMethod}: T2 flags ${flags[0]} and Q ${flags[1]} of the 20 test beers, as PATworks`, JSON.stringify(flags) === JSON.stringify(L.beerFlags[limitMethod]));
    }
    await asShown(name, fitted, (await pw.exportBundle(fitted, test, { calibration: beers, confidence: 0.99 })).manifest.Domain, 0.99);
    fitted.dispose();
  }

  // Eight points on the axes: both limits have a closed form.
  const axes = dataset(patworks.axes.X, patworks.axes.X.map((r) => r[0]));
  const closed = (await pw.exportModel(await pw.pipeline(pw.pcr({ components: 2 })).fit(axes), { calibration: axes })).report.domain;
  close("eight points on the axes: the closed form of both limits", [closed.t2Limit, closed.qLimit], [L.axes.t2, L.axes.q], 0, L.axes.relTol);

  // Gaps: the limits are those of the filled rows.
  const holes = dataset(rows(L.gapped), L.y);
  const filled = await pw.pipeline(pw.fittedImputerStep({ strategy: "mean" }), pw.pls({ components: 2 })).fit(holes);
  await asShown("behind an imputer", filled, (await pw.exportBundle(filled, [L.X[0]], { calibration: holes })).manifest.Domain);
  const em = await pw.pipeline(pw.pls({ components: 2, missingX: "em", maxIterations: 5000 })).fit(holes);
  await asShown('missingX: "em"', em, (await pw.exportBundle(em, [L.X[0]], { calibration: holes })).manifest.Domain);
  {
    const { rowStep, columns: [from, to], strategy, components } = L.gappedBeer;
    const [X, new_] = [beers.X.slice(), test.X.slice()];
    for (let i = 0; i < beers.rows; i += rowStep) X.fill(NaN, i * beers.cols + from, i * beers.cols + to);
    new_.fill(NaN, from, to);
    const gappy = new pw.Dataset({ ...beers, X });
    const fitted = await pw.pipeline(pw.fittedImputerStep({ strategy }), pw.snv(), pw.pls({ components })).fit(gappy);
    const { files, manifest } = await pw.exportBundle(fitted, new pw.Dataset({ ...test, X: new_ }), { calibration: gappy });
    passes("beer with gaps, imputer and SNV", files, ["PASS reference.tsv (20 rows)", "PASS nonfinite.tsv (3 rows)"]);
    independent("beer with gaps", files["Calibration.py"], spectra.map((_, i) => new_.subarray(i * test.cols, (i + 1) * test.cols)), reference.cases.LimitsGappedPLS);
    await asShown("beer with gaps", fitted, manifest.Domain);
  }

  // Where a parametric limit is undefined nothing is exported.
  const LIMIT = ["UNSUPPORTED_MODEL", "patworks:io:ExportLimit"];
  for (const [op, y] of [["pls", L.undefined.yPLS], ["pcr", L.undefined.yPCR]]) {
    const three = dataset(L.undefined.X, y);
    const fitted = await pw.pipeline(make({ op, components: 3 })).fit(three);
    await refused(`${op}: three components describe three channels exactly`, () => pw.exportModel(fitted, { calibration: three }), ...LIMIT);
    await refused("... in a bundle", () => pw.exportBundle(fitted, L.undefined.X.slice(0, 1), { calibration: three }), ...LIMIT);
    const said = await pw.exportModel(fitted, { calibration: three }).catch((error) => error.message);
    check("... and the message says why, and what to do", said.startsWith("The parametric Q limit is undefined: the 3 components leave no residual variation in the 12 calibration rows. Fit fewer components or use more calibration rows."), said);
    check("... without limits it is exported", (await pw.exportModel(fitted)).report.domain === null);
  }
  const origin = await pw.pipeline(pw.pcr({ components: 2, fitIntercept: false })).fit(cal);
  await refused("a PCR without intercept", () => pw.exportModel(origin, { calibration: cal }), ...LIMIT);
  const advice = await pw.exportModel(origin, { calibration: cal }).catch((error) => error.message);
  check("... the message names the way out", advice.includes('fitIntercept: true, or use limitMethod: "percentile"'), advice);
  check("... and percentile works", (await pw.exportModel(origin, { calibration: cal, limitMethod: "percentile" })).report.domain.limitMethod === "percentile");

  // Every record names the rule and the limits.
  const { probes } = reference.cases.Limits_pls;
  const fitted = await pw.pipeline(pw.pls({ components: 2 })).fit(cal);
  for (const [limitMethod, t2Rule, qRule, words] of [["parametric", "F-prediction", "Jackson-Mudholkar", "Jackson-Mudholkar limit"], ["percentile", "calibration-percentile", "calibration-percentile", "The limits are calibration percentiles"]]) {
    const { files, manifest, report } = await pw.exportBundle(fitted, probes, { calibration: cal, limitMethod, confidence: 0.9 });
    const D = JSON.parse(files["manifest.json"]).Domain;
    const d = report.domain;
    check(`${limitMethod}: manifest and report name the method and the rules`, D.LimitMethod === limitMethod && D.T2LimitRule === t2Rule && D.QLimitRule === qRule && D.LeverageLimitRule === "calibration-percentile" && d.limitMethod === limitMethod && d.t2LimitRule === t2Rule && d.qLimitRule === qRule && d.leverageLimitRule === D.LeverageLimitRule && !("Method" in D) && !("method" in d) && manifest.Domain.T2Limit === d.t2Limit);
    const [name, note] = [files["Calibration.py"], `# Limits at confidence 0.9: T2 ${d.t2Limit} (${t2Rule}), Q ${d.qLimit} (${qRule}), leverage ${d.leverageLimit} (calibration-percentile).`];
    check(`${limitMethod}: the source holds the rule and the limits`, name.includes(`LIMIT_METHOD = '${limitMethod}'\nCONFIDENCE = 0.9\n`) && name.includes(`${note}\n`), note);
    check(`${limitMethod}: the README says which limits they are`, files["README.md"].includes(words));
    const other = limitMethod === "parametric" ? "percentile" : "parametric";
    for (const [what, from, to] of [["method", `LIMIT_METHOD = '${limitMethod}'`, `LIMIT_METHOD = '${other}'`], ["confidence", "CONFIDENCE = 0.9\n", "CONFIDENCE = 0.95\n"]]) {
      fails(`${limitMethod}, another ${what} in the source (PATworks' control)`, { ...files, "Calibration.py": name.replace(from, to) }, "Limit rule differs from the exported one");
    }
  }
  await refused("limitMethod without calibration", () => pw.exportModel(fitted, { limitMethod: "percentile" }), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  await refused("... in a bundle", () => pw.exportBundle(fitted, probes, { limitMethod: "percentile" }), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  check("... the default written out asks for nothing", (await pw.exportModel(fitted, { limitMethod: "parametric" })).report.domain === null);
  for (const limitMethod of ["F", "Parametric", null, 1]) await refused(`limitMethod ${JSON.stringify(limitMethod)}`, () => pw.exportModel(fitted, { calibration: cal, limitMethod }), "INVALID_OPTION");
}

console.log("The remaining steps: every selector and scaler on the beer spectra");
{
  const cal = beer.role("calibration");
  const probes = beer.role("test").take([0, 1, 2]);
  const base = await pw.pipeline(pw.pls({ components: 3 })).fit(cal);
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 4}`), groupName: "batch" });
  const pls = pw.pls({ components: 3 });
  const p = cal.cols;
  const chains = {
    IntervalPLSSelector: [pw.intervalPLSSelector({ width: 100, maxIntervals: 2, components: [1, 2, 3, 4] })],
    CARSSelector: [pw.carsSelector({ numIterations: 20 })],
    SPASelector: [pw.spaSelector({ numVariables: 8 })],
    SRSelector: [pw.srSelector(base, { threshold: 2 })],
    MCUVESelector: [pw.mcuveSelector({ topK: 40, numResamples: 50 })],
    FoldPLSSelector: [pw.foldPLSSelector({ supportModel: pw.pls({ components: 3 }) })],
    RecursivePLSSelector: [pw.recursivePLSSelector({ maxIterations: 4 })],
    CovSelSelector: [pw.covSelSelector({ topK: 10 })],
    VIPSelector: [pw.vipSelector(base)],
    MeanCenter: [pw.meanCenter(), pw.snv()],
    VastScaler: [pw.step("VastScaler")],
    BlockScaler: [pw.step("BlockScaler", { variableGroups: Array.from({ length: p }, (_, j) => Math.floor(j / 100)) })],
    GroupCenter: [pw.groupCenterStep({ mode: "centroid", pooledScale: true })],
    "an area in nm above its own line": [pw.bandNormalize({ start: 1400, end: 1500, aggregation: "area", baselineCorrection: true }), pw.standardScale()],
    "a peak, a range and MinMaxScaler": [pw.peakNormalize({ point: 1200 }), pw.rangeNormalize(), pw.minMaxScale({ clip: true })],
    "VectorNormalizer after a derivative": [pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.vectorNormalize()],
    "absorbance to transmittance and PQN": [pw.convertIntensity(), pw.pqn()],
    "RNV and SubsetSNV": [pw.rnv(), pw.subsetSNV({ variables: Array.from({ length: 200 }, (_, j) => 300 + j) })],
    "clipped after centring, unit length": [pw.meanCenter(), pw.nonNegative(), pw.centeredVectorNormalize()],
    "SNV after a derivative": [pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.snv()],
  };
  for (const [name, steps] of Object.entries(chains)) {
    let bundle;
    try {
      const data = name === "GroupCenter" ? grouped : cal;
      const fitted = await pw.pipeline(...steps, pls).fit(data);
      // CARS may keep as many variables as components: Q is then rounding alone and its flag unverifiable.
      bundle = await pw.exportBundle(fitted, probes, name === "CARSSelector" ? {} : { calibration: data });
      fitted.dispose();
    } catch (error) {
      check(name, false, `${error.code} ${error.message}`);
      continue;
    }
    passes(name, bundle.files, ["PASS reference.tsv (3 rows)"]);
  }
  for (const algorithm of ["ikpls2", "simpls", "dspls"]) {
    const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 3, algorithm })).fit(cal);
    passes(`pls ${algorithm}`, (await pw.exportBundle(fitted, probes)).files, ["PASS reference.tsv (3 rows)"]);
  }
}

/**
 * What a program does with rows that are no spectra: it refuses those that the
 * engine refuses, and gives what the engine gives of the others. `stricter`
 * names the rows that the program alone may refuse.
 */
async function asEngine(name, fitted, source, given, stricter = []) {
  const { axis, axisUnit } = fitted;
  const out = call(source, Object.values(given).map((r) => ["predict", list(r)]));
  for (const [k, [what, row]] of Object.entries(given).entries()) {
    const engine = await fitted.predict(dataset([row], null, axis, { axisUnit })).then((p) => p.values[0], (e) => e.code);
    const own = out[k].value?.[0] ?? out[k].error;
    const same = typeof engine === "number" ? worst([own], [engine]) <= 1 || (stricter.includes(what) && own === "ValueError") : own === "ValueError";
    check(`${name}, ${what}: ${typeof own === "number" ? "the engine's prediction" : "refused"}`, same, `${engine} ${own}`);
  }
}
/** No value of a row the model was fitted on, or of its references, stands in the texts of a bundle. */
function keepsRows(name, files, cal, probes) {
  const numbers = new Set(Object.values(files).join("\n").match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g));
  const shown = new Set(probes);
  // (the mean of a channel, which many programs hold, can be a number of another one)
  const mean = (j) => cal.ids.reduce((sum, _, i) => sum + cal.X[i * cal.cols + j], 0) / cal.rows;
  const means = Array.from({ length: cal.cols }, (_, j) => mean(j));
  const isMean = (v) => means.some((m) => Math.abs(m - v) <= 1e-15 * Math.abs(v));
  const leaked = cal.X.filter((v) => !Number.isInteger(v) && !shown.has(v) && numbers.has(String(v)) && !isMean(v));
  check(`${name}: no value of a calibration spectrum is in the bundle`, leaked.length === 0, Array.from(leaked.slice(0, 5)).join());
}

console.log("Steps whose numbers come from fitting them again");
{
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const spectra = Array.from({ length: test.rows }, (_, i) => test.X.subarray(i * test.cols, (i + 1) * test.cols));
  const p = cal.cols;
  const t = Array.from({ length: p }, (_, j) => (2 * j) / (p - 1) - 1);
  const odd = {
    "a flat scan": Array(p).fill(0.1),
    "all zeros": Array(p).fill(0),
    "a parabola": t.map((v) => 1 + 0.2 * v + 0.1 * v * v),
    "a band of zeros": Array.from(spectra[0], (v, j) => (j >= 400 && j < 500 ? 0 : v)),
    "a dead half": Array.from(spectra[0], (v, j) => (j >= 463 ? 0.05 : v)),
    "a spectrum 1000 times weaker": Array.from(spectra[1], (v) => v / 1000),
    "a negative spectrum": Array.from(spectra[2], (v) => -v),
  };
  for (const [name, stricter] of [["BeerEMSC"], ["BeerEMSCFull"], ["BeerDetrend", ["a flat scan", "a parabola"]], ["BeerOPLS"], ["BeerOSC"]]) {
    const { steps, ...expected } = reference.cases[name];
    const fitted = await pw.pipeline(...steps.map(make)).fit(cal);
    const { files, manifest } = await pw.exportBundle(fitted, test, { calibration: cal, alignment: "strict" });
    passes(name, files, ["PASS reference.tsv (20 rows)"]);
    check(`${name}: the manifest names the steps`, manifest.Steps.length === steps.length && manifest.Steps.slice(0, -1).every((s, k) => s === `patworks.preprocessing.${steps[k].op}`), manifest.Steps.join());
    const { source } = await pw.exportModel(fitted, { calibration: cal });
    independent(name, source, spectra, expected);
    keepsRows(name, files, cal, test.X);
    await asEngine(name, fitted, source, odd, stricter);
    // A step by another spelling is the same step.
    const { op, ...options } = steps[0];
    const lower = await pw.pipeline(pw.step(op.toLowerCase(), options), ...steps.slice(1).map(make)).fit(cal);
    check(`${name}: a step named in small letters`, (await pw.exportBundle(lower, test)).manifest.Steps[0] === `patworks.preprocessing.${op}`);
  }

  // The baselines, filters and normalisations of PATworks' catalogue, and others with their other options.
  const C = patworks.catalogue;
  // Where the engine gives a number that means nothing: RNV divides by a
  // spread of rounding, Kubelka-Munk of a negative reflectance.
  const STRICTER = { RNV: ["a flat scan"], KubelkaMunk: ["a negative spectrum"] };
  const listed = dataset(rows(C.X), C.y, C.axis);
  const small = pw.pls({ components: 2 });
  for (const [name, { xExternal, xReference, ...rest }] of Object.entries(C.steps)) {
    const step = { ...rest, ...(xExternal && { xExternal: C[xExternal] }), ...(xReference && { xReference: C[xReference] }), ...(rest.reference === "probe" && { reference: rows(C.probes)[0] }) };
    const shift = C.shifted.includes(name) ? C.shift : 0;
    const probes = rows(C.probes).map((r) => r.map((v) => v - shift));
    const fitted = await pw.pipeline(make(step), pw.pls({ components: C.components[name] ?? 2 })).fit(listed);
    const { files } = await pw.exportBundle(fitted, probes, { calibration: listed });
    passes(name, files, ["PASS reference.tsv (6 rows)"]);
    independent(name, files["Calibration.py"], probes, reference.cases[`Catalogue_${name}`]);
    keepsRows(name, files, step.reference ? listed.take(listed.ids.map((_, i) => i).slice(1)) : listed, probes.flat()); // (the reference spectrum is an option, here the first row)
    await asEngine(name, fitted, files["Calibration.py"], { "a flat scan": Array(65).fill(0.1), "all zeros": Array(65).fill(0), "a band of zeros": probes[0].map((v, j) => (j < 9 ? 0 : v)), "zeros where a band may be": probes[1].map((v, j) => (j > 9 && j < 40 ? 0 : v)), "a line": probes[2].map((_, j) => 1 + j / 8), "a negative spectrum": probes[3].map((v) => -v) }, STRICTER[name]);
  }
  // What a filter learned is in fitted.filters: the program has these numbers.
  for (const [name, step, sequential, restore] of [["OPLSFilter", pw.oplsFilter({ numComponents: 2 }), "True", "True"], ["EPO", pw.epo({ numComponents: 2, xExternal: C.external }), "False", "True"], ["GLSW", pw.glsw({ xExternal: C.external, numComponents: 4 }), "False", "False"]]) {
    const fitted = await pw.pipeline(step, small).fit(listed);
    const { source } = await pw.exportModel(fitted);
    const [{ weights, loadings, attenuations }] = fitted.filters;
    const constant = (letter) => JSON.parse(new RegExp(`^_S1_${letter} = (.*)$`, "m").exec(source)[1]);
    const taken = name === "GLSW" ? weights.map((w, k) => w.map((v) => v * (1 - attenuations[k]))) : loadings;
    check(`${name}: the numbers of fitted.filters, in PATworks' order of the components`, same(constant("B"), weights.flatMap((w) => [...w])) && same(constant("C"), taken.flatMap((w) => [...w])) && source.includes(`_filter(x, _S1_A, _S1_B, _S1_C, ${sequential}, ${restore})`));
  }
  // Before several responses: a program with an output for each.
  const pair = several(listed, Array.from(listed.y).flatMap((v, i) => [v, listed.X[65 * i + 45]]), ["a", "b"]);
  for (const [name, step] of [["EPO", [pw.epo({ xExternal: C.external })]], ["GLSW", [pw.glsw({ xExternal: C.external })]], ["RNV, PQN and MinMaxScaler", [pw.rnv(), pw.convertIntensity(), pw.pqn(), pw.minMaxScale()]]]) {
    const fitted = await pw.pipeline(...step, small).fit(pair);
    const { files } = await pw.exportBundle(fitted, rows(C.probes), { calibration: pair });
    passes(`${name} before two responses`, files, ["PASS reference.tsv (6 rows)"]);
    const { values } = await fitted.predict(dataset(rows(C.probes), null, C.axis));
    close(`${name} before two responses: the engine's predictions`, call(files["Calibration.py"], rows(C.probes).map((row) => ["predict", list(row)])).flatMap((o) => o.value), values);
  }
  for (const [name, step] of [["LinearBaseline", pw.linearBaseline()], ["ConstantBaseline", pw.constantBaseline()], ["detrend", pw.detrend({ order: 0 })]]) {
    const fitted = await pw.pipeline(step, pw.snv(), small).fit(listed);
    const { source } = await pw.exportModel(fitted);
    await asEngine(`${name} + SNV`, fitted, source, { "a flat scan": Array(65).fill(0.3), "all zeros": Array(65).fill(0), "a spectrum": rows(C.probes)[1] }, ["a flat scan"]);
  }
  // Normalisations of the beers, and rows that are no beers. RNV of a row
  // whose lowest quarter is one value: its spread is rounding, here 1e-18
  // beside an epsilon of 1e-10, and the engine's answer follows it.
  for (const [name, step, stricter] of [
    ["RNV", pw.rnv(), ["a flat scan", "a dead half"]],
    ["RNV, epsilon 0.01", pw.rnv({ epsilon: 0.01 }), []],
    ["SubsetSNV", pw.subsetSNV({ variables: Array.from({ length: 80 }, (_, j) => 410 + j) }), []],
    ["SubsetSNV, zeroScale zero", pw.subsetSNV({ variables: Array.from({ length: 80 }, (_, j) => 410 + j), zeroScale: "zero" }), []],
    ["CenteredVectorNormalizer", pw.centeredVectorNormalize(), []],
    ["PQN", pw.pqn(), []],
    ["BandNormalizer", pw.bandNormalize({ start: 410, end: 490, positionUnits: "index", baselineCorrection: true }), []],
    ["RangeNormalizer", pw.rangeNormalize(), []],
    ["VectorNormalizer", pw.vectorNormalize({ lNorm: 7 }), []],
    ["IntensityConverter", pw.convertIntensity({ inputUnit: "transmittance", outputUnit: "absorbance" }), []],
  ]) {
    const fitted = await pw.pipeline(step, pw.pls({ components: 3 })).fit(cal);
    const { source, report } = await pw.exportModel(fitted, { calibration: cal });
    await asEngine(name, fitted, source, odd, stricter);
    keepsRows(name, { source, report: JSON.stringify(report) }, cal, []);
  }

  // Filters and corrections of single spectra on the beers, SNV after them, and rows that are
  // no beers: a baseline sets what is only rounding to 0, so that SNV then refuses the row.
  for (const [name, steps, stricter = []] of [
    ["GaussianSmoother", [pw.gaussianSmoother()]],
    ["GaussianSmoother in nm", [pw.gaussianSmoother({ sigma: 5, positionUnits: "axis" })]],
    ["LOWESSSmoother", [pw.lowessSmoother({ span: 0.02 })]],
    ["ModifiedSincFilter", [pw.modifiedSincFilter({ window: 31 })]],
    ["SIMCADerivative", [pw.simcaDerivative()]],
    ["PSplineSmoother", [pw.psplineSmoother()]],
    ["SplineBaseline", [pw.splineBaseline({ indices: [0, 200, 480, 925] })], ["a flat scan", "a parabola"]],
    ["MedianFilter", [pw.medianFilter({ window: 7 })]],
    ["HampelFilter", [pw.hampel({ window: 7 })]],
    ["TopHatBaseline", [pw.topHatBaseline({ smoothBaseline: true })], ["a flat scan"]],
    ["SNIPBaseline", [pw.snipBaseline({ maxHalfWidth: 60 })]],
    ["SNIPBaseline by logarithms", [pw.snipBaseline({ maxHalfWidth: 60, transform: "lls", decreasing: true })]],
    ["RubberbandBaseline", [pw.rubberband()]],
    ["IModPolyBaseline", [pw.imodpolyBaseline({ order: 3 })], ["a flat scan", "a parabola"]],
    ["BackgroundFit", [pw.backgroundFit({ background: Array.from(cal.axis, (v) => Math.exp(-(((v - 1450) / 60) ** 2))) })]],
    ["BackgroundFit without a baseline", [pw.backgroundFit({ background: Array.from(cal.axis, (v) => Math.exp(-(((v - 1450) / 60) ** 2))), baseline: "none", asymmetry: 0.1 })]],
    // (the threshold of the second is one of the numbers it is compared with: only the engine's bits decide alike)
    ["WaveletDenoiser", [pw.waveletDenoiser()]],
    ["WaveletDenoiser with hard thresholds", [pw.waveletDenoiser({ thresholdRule: "hard", noiseEstimate: "level" })]],
    ["PoissonScaler", [pw.poissonScale({ dimension: "samples" })]],
    ["OPLEC", [pw.oplec({ numComponents: 1 })]],
    ["EISC", [pw.eisc({ order: 1 })]],
    ["VSN", [pw.vsn({ numCouples: 30, numIterations: 30 })]],
    ["SpectralBandFeatures", [pw.spectralBandFeatures({ bands: [[1200, 1300], [1400, 1500.5], [1850, 2003]], measures: ["height", "area"], bandNames: ["CH", "\"\nimport os", "OH"] })]],
  ]) {
    const fitted = await pw.pipeline(...steps, pw.snv(), pw.pls({ components: 3 })).fit(cal);
    const { files, manifest } = await pw.exportBundle(fitted, test, { calibration: cal, alignment: "strict" });
    passes(name, files, ["PASS reference.tsv (20 rows)"]);
    check(`${name}: the manifest names it`, manifest.Steps[0] === `patworks.preprocessing.${steps[0].op}`, manifest.Steps[0]);
    const { source } = await pw.exportModel(fitted, { calibration: cal });
    await asEngine(name, fitted, source, odd, stricter);
    keepsRows(name, files, cal, test.X);
    check(`${name}: the source is short enough to send (${Math.round(source.length / 1000)} kB)`, source.length < 2e6);
    check(`${name}: no name of a band is in it`, !/import os/.test(source));
    if (["OPLEC", "EISC"].includes(steps[0].op)) continue; // (they learn from one response)
    const both = await pw.pipeline(...steps, pw.snv(), small).fit(several(cal, Array.from(cal.y).flatMap((v, i) => [v, cal.X[p * i + 300]]), ["a", "b"]));
    passes(`${name} before two responses`, (await pw.exportBundle(both, test)).files, ["PASS reference.tsv (20 rows)"]);
  }

  // The rubber band is the spectrum itself at its corners, so that nothing is left at both ends:
  // no scaler divides rounding there.
  const corners = (await (await pw.fitSteps([pw.snv(), pw.rubberband()], cal)).transform(cal)).X.filter((_, k) => k % p === 0 || k % p === p - 1);
  check("SNV + RubberbandBaseline leaves exactly 0 at both ends", corners.length === 2 * cal.rows && corners.every((v) => v === 0), corners.filter((v) => v).join());
  for (const model of [pw.lssvm(), pw.svr({ kernel: "linear" })]) {
    const fitted = await pw.pipeline(pw.snv(), pw.rubberband(), model).fit(cal);
    const { files } = await pw.exportBundle(fitted, test, { allowTrainingData: true });
    passes(`SNV + RubberbandBaseline + ${model.op}`, files, ["PASS reference.tsv (20 rows)"]);
  }

  // A calibration row that is flat before a baseline, or wholly its own baseline, is named as the cause.
  const plain = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k < p ? 0.5 : v)) });
  const own = pw.referenceBaseline({ reference: Array.from(cal.X.subarray(0, p), (v) => 0.3 * v), scaleReference: true });
  for (const [name, data, steps] of [["a flat calibration row before asls()", plain, [pw.asls()]], ["one that is its own reference", cal, [own, pw.bandNormalize()]]]) {
    const { code, message } = await pw.exportModel(await pw.pipeline(...steps, pw.pls({ components: 2 })).fit(data)).then(() => ({}), (error) => error);
    check(`${name} is named as the cause`, code === "UNSUPPORTED_EXPORT" && message.startsWith("Step 1 leaves nothing of calibration row 0 (0-based) but rounding") && message.includes("Leave such rows out of the fit.") && !/ill-conditioned/.test(message), `${code} ${message}`);
  }

  // A flat scan after a baseline and a normalisation by a band, as the README has it: PATworks'
  // steps divide the rounding by itself, the program has zeros and leaves them. Both answer.
  const banded = await pw.pipeline(pw.arpls(), pw.bandNormalize(), pw.pcr({ components: 3 })).fit(cal);
  const level = Array(p).fill(0.7);
  const [there] = call((await pw.exportModel(banded)).source, [["predict", list(level)]])[0].value;
  const here = (await banded.predict(dataset([level], null, cal.axis, { axisUnit: cal.axisUnit }))).values[0];
  check("a flat scan, ArPLS and BandNormalizer: the two numbers of the README", here.toFixed(1) === "12.1" && there.toFixed(1) === "12.5", `${here} ${there}`);

  // Smooth curves (Whittaker, AsLS, AirPLS, ArPLS, P-splines): what is solved for them carries
  // lambda times the rounding of every number, so the program computes in the engine's
  // order. On a spectrum that no step has rounded yet it finds the engine's bits.
  const A = patworks.adaptive;
  const twelve = dataset(rows(A.X), A.y);
  /** What a smooth step makes of `probes`, which PATworks compares, and the predictions after it. */
  const fromTheDefinition = (name, source, probes, { corrected, predictions }) => {
    const own = call(source.replace(/^(def _prepare\(row\):[^]*?= _(?:baseline|smooth|inverse|bands|clipped|background|wavelet)\(.*\n)/m, "$1    return x\n"), probes.map((r) => ["_prepare", list(r)])).map((o) => o.value);
    close(`${name}: the spectra after it equal SciPy's`, own.flatMap((r) => r.filter((_, j) => j % Math.ceil(r.length / corrected[0].length) === 0)), corrected.flat());
    close(`${name}: the predictions equal NumPy's`, call(source, probes.map((r) => ["predict", list(r)])).map((o) => o.value?.[0]), predictions);
  };
  const shaped = dataset(rows(A.X), A.y, A.bands.axis);
  const inRounds = ["AsLS", "AirPLS", "ArPLS"];
  for (const [name, given] of Object.entries({ ...A.steps, ...A.bands.steps })) {
    // (the made-up band is given once in the fixture)
    const step = Object.fromEntries(Object.entries(given).map(([k, v]) => [k, v === "band" ? A.band : v]));
    const learned = name in A.steps ? twelve : shaped;
    const fitted = await pw.pipeline(make(step), small).fit(learned);
    const probes = rows(A.probes);
    const { files, manifest } = await pw.exportBundle(fitted, probes, { calibration: learned, alignment: name in A.steps ? "positional" : "reorder" });
    passes(name, files, name in A.steps ? ["PASS reference.tsv (7 rows)"] : ["PASS reference.tsv (7 rows)", "PASS invalid-header.tsv (1 rows) rejected with FeatureUnits", "PASS reversed.tsv (1 rows) max"]);
    const { source } = await pw.exportModel(fitted, { calibration: learned });
    fromTheDefinition(name, source, probes, reference.cases[`Adaptive_${name}`]);
    check(`${name}: the README says how its baseline ends`, /stops at the same round/.test(files["README.md"]) === inRounds.includes(step.op) && /The polynomial under each spectrum/.test(files["README.md"]) === (step.op === "IModPolyBaseline") && manifest.Steps[0] === `patworks.preprocessing.${step.op}`);
    keepsRows(name, files, twelve, probes.flat());
    await asEngine(name, fitted, source, { "all zeros": Array(71).fill(0), "a step": probes[3].map((v, j) => (j < 30 ? 0 : v)), "a negative spectrum": probes[4].map((v) => -v) });
  }
  for (const name of ["BeerAsLS", "BeerAirPLS", "BeerArPLS"]) {
    const { steps, ...expected } = reference.cases[name];
    const fitted = await pw.pipeline(...steps.map(make)).fit(cal);
    const { files } = await pw.exportBundle(fitted, test, { calibration: cal });
    passes(name, files, ["PASS reference.tsv (20 rows)"]);
    fromTheDefinition(name, files["Calibration.py"], spectra.slice(0, 5), expected);
    keepsRows(name, files, cal, test.X);
    await asEngine(name, fitted, files["Calibration.py"], odd, ["a flat scan"]);
  }
  // A straight line is its own baseline: the program leaves exactly 0 of it, the engine what
  // rounding leaves, and a line stays as it is when it is smoothed.
  for (const step of [pw.asls(), pw.airpls(), pw.arpls(), pw.whittaker()]) {
    const { op } = step;
    const lines = [Array(71).fill(0.1), A.X[0].map((_, j) => 1 + j / 8)];
    const fitted = await pw.pipeline(step, small).fit(twelve);
    const own = call((await pw.exportModel(fitted)).source, [...lines, Array(71).fill(0)].map((r) => ["predict", list(r)])).map((o) => o.value?.[0]);
    const engine = (await fitted.predict(dataset(lines))).values;
    if (op !== "WhittakerFilter") check(`${op}: nothing is left of a flat scan or a line`, own[0] === own[2] && own[1] === own[2], own.join());
    close(`${op}: the engine leaves rounding of them`, own.slice(0, 2), engine, 1e-7, 0);
  }
  const { X: eight, step: each } = A.perSpectrum;
  const chosen = await pw.pipeline(make(each), pw.pls({ components: 1 })).fit(dataset(eight, eight.map((r) => r[3])));
  await refused("a lambda for each spectrum (PATworks)", () => pw.exportModel(chosen), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  const said = await pw.exportModel(chosen).catch((error) => error.message);
  check("... the message names the way out", said.includes('Step 1 (WhittakerFilter) cannot be exported. It chooses a lambda for each spectrum; lambdaScope: "calibration" chooses one for all'), said);
  for (const [name, step] of [["AsLS", pw.asls], ["AirPLS", pw.airpls], ["ArPLS", pw.arpls]]) {
    const other = await pw.pipeline(step({ solver: "sparse" }), small).fit(twelve);
    const words = await pw.exportModel(other).catch((error) => `${error.code} ${error.message}`);
    check(`${name} with the solver that does not see a singular system is refused, as in PATworks`, words.startsWith(`UNSUPPORTED_EXPORT Step 1 (${name}) cannot be exported. Fit it with solver: "banded"`), words);
  }
  const smooth = {
    AsLS: (lambda) => pw.asls({ lambda }), AirPLS: (lambda) => pw.airpls({ lambda }), ArPLS: (lambda) => pw.arpls({ lambda }), WhittakerFilter: (lambda) => pw.whittaker({ lambda }), PSplineSmoother: (lambda) => pw.psplineSmoother({ lambda }),
  };
  for (const [name, step] of Object.entries(smooth)) {
    for (const lambda of [1e4, 1e6, 1e8]) {
      // Without a model that adds: the program's row before its last two stages against the engine's.
      const chain = await pw.fitSteps([step(lambda)], cal);
      const wanted = Array.from((await chain.transform(test)).X);
      const fitted = await pw.pipeline(step(lambda), pw.snv(), small).fit(cal);
      const { source } = await pw.exportModel(fitted, { calibration: cal });
      const own = call(source.replace("    x = _snv(x)\n", "    return x\n"), spectra.slice(0, 6).map((r) => ["_prepare", list(r)]));
      check(`${name}, lambda ${lambda}: the corrected beer spectra are the engine's bit for bit`, own.every((o, i) => o.value && same(o.value, wanted.slice(i * p, (i + 1) * p))), own.map((o, i) => o.message ?? worst(o.value, wanted.slice(i * p, (i + 1) * p), 1e-10, 0)).join(" "));
      close(`${name}, lambda ${lambda}, and SNV: the engine's predictions`, call(source, spectra.map((r) => ["predict", list(r)])).map((o) => o.value?.[0]), (await fitted.predict(test)).values);
      chain.dispose();
      fitted.dispose();
    }
  }
  // What chooses value by value, behind a step that rounds: the program would choose otherwise.
  const chosenLater = await pw.exportModel(await pw.pipeline(pw.snv(), pw.waveletDenoiser({ thresholdRule: "hard", noiseEstimate: "level" }), small).fit(cal)).catch((error) => error);
  check("a filter that decides at the limit of its rule, after SNV, is refused with the cause", chosenLater.code === "UNSUPPORTED_EXPORT" && chosenLater.message.includes("Step 2 decides value by value what it keeps") && chosenLater.message.includes("Put this step before those"), String(chosenLater.message));
  const twoGlasses = [Array.from(cal.axis, (v) => Math.exp(-(((v - 1450) / 60) ** 2))), Array.from(cal.axis, (v) => Math.exp(-(((v - 1900) / 60) ** 2)))];
  for (const [what, options, words] of [
    ["two backgrounds", { background: twoGlasses }, "one background"],
    ["a Whittaker curve beside a background", { background: twoGlasses[0], baseline: "whittaker" }, "one background"],
    ["an asymmetry of 0", { background: twoGlasses[0], asymmetry: 0 }, "above 0 and below 1"],
  ]) {
    const words2 = await pw.exportModel(await pw.pipeline(pw.backgroundFit(options), small).fit(cal)).catch((error) => `${error.code} ${error.message}`);
    check(`${what}: refused, as in PATworks`, String(words2).startsWith("UNSUPPORTED_EXPORT Step 1 (BackgroundFit) cannot be exported.") && words2.includes(words), String(words2));
  }
  const after = await pw.pipeline(pw.snv(), pw.asls({ lambda: 1e6 }), small).fit(cal);
  const rounded = await pw.exportModel(after).catch((error) => error);
  check("a stiff baseline after SNV, whose rounding it would carry on, is refused with the cause", rounded.code === "UNSUPPORTED_EXPORT" && rounded.message.includes("Step 2 finds a smooth curve in what the steps before it computed") && rounded.message.includes("Put this step before those"), String(rounded.message));
  const cut = pw.pipeline(pw.selectRange({ start: 1100, end: 1900 }), pw.arpls({ lambda: 1e6 }), pw.savgol({ window: 9, polyOrder: 2, derivative: 1 }), pw.snv(), small);
  const pairOfBeers = several(cal, Array.from(cal.y).flatMap((v, i) => [v, cal.X[p * i + 300]]), ["a", "b"]);
  const two = await cut.fit(pairOfBeers);
  const { files: both } = await pw.exportBundle(two, test, { calibration: pairOfBeers });
  passes("a selection, ArPLS, a derivative and SNV before two responses", both, ["PASS reference.tsv (20 rows)"]);
  // The program's own exponential, over all it is asked for: within one rounding of Python's.
  const { source: exponential } = await pw.exportModel(two);
  const [ratio] = call(`${exponential}\ndef apart(xs):\n    return max(abs(_exp(x)/math.exp(x)-1) for x in xs)\n`, [["apart", "[k/97 for k in range(-68773, 68774)] + [k*1e-11 for k in range(-999, 999)]"]]);
  check("the exponential of the program is math.exp to a rounding", ratio.value <= 2 ** -51, JSON.stringify(ratio));

  // A calibration row that the engine takes and the program would not.
  const mirrored = new pw.Dataset({ ...cal, X: cal.X.map((v, i) => (i === 5 * p + 7 ? -0.01 : v)) });
  const munk = await pw.pipeline(pw.convertIntensity({ inputUnit: "reflectance", outputUnit: "kubelka_munk" }), pw.pls({ components: 2 })).fit(mirrored);
  const why = await pw.exportModel(munk).catch((error) => error);
  check("a negative reflectance among the calibration rows is named", why.code === "UNSUPPORTED_EXPORT" && why.message.startsWith("The program would refuse calibration row 5 (0-based) at step 1: it has a value of 0 or less"), String(why.message));

  // Both ends of the line are 0 and not what rounding leaves, which a scaler would divide by itself.
  const line = await pw.pipeline(pw.linearBaseline(), pw.standardScale(), pw.pls({ components: 3 })).fit(cal);
  const { source: ends } = await pw.exportModel(line);
  const [stage] = call(ends.replace("_S3_OFFSET,_S3_SCALE)])", "_S3_OFFSET,_S3_SCALE)])\n    return [x[0], x[925], max(map(abs, x))]"), [["predict", list(spectra[0])]]);
  check("linearBaseline: both ends are exactly 0 before a scaler", ends.includes("_S2_ZERO = [0, 925]") && stage.value?.[0] === 0 && stage.value[1] === 0 && stage.value[2] > 0, JSON.stringify(stage));

  // The rows they are fitted on again: those of the fit, or, when these were edited since, the calibration given.
  const steps = () => [pw.emsc(), pw.standardScale(), pw.pls({ components: 3 })];
  const copy = (data) => new pw.Dataset({ ...data, X: data.X.slice() });
  const edited = copy(cal);
  const fitted = await pw.pipeline(...steps()).fit(edited);
  const before = [await pw.exportModel(fitted), await pw.exportModel(fitted, { calibration: cal })];
  edited.X[5] += 1;
  await refused("spectra edited after the fit", () => pw.exportModel(fitted), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  check("... the calibration given serves instead: the same program", (await pw.exportModel(fitted, { calibration: cal })).source === before[1].source);
  // exportModel() works on the data as they are when it is called.
  const later = copy(cal);
  const again = await pw.pipeline(...steps()).fit(later);
  const waiting = [pw.exportModel(again), pw.exportModel(again, { calibration: later })];
  later.X.fill(0);
  check("rows edited while the export runs change nothing", (await Promise.all(waiting)).every(({ source }, k) => source === before[k].source));
  // References that are missing: the steps learned from more rows than the model.
  const { y, responseName, responseUnit, ...rest } = cal;
  const Y = Float64Array.from({ length: 2 * cal.rows }, (_, k) => (k % 2 ? Math.sin(k) : y[k / 2]));
  Y[7] = NaN;
  const lacking = new pw.Dataset({ ...rest, X: cal.X.slice(), Y, responseNames: ["a", "b"], responseUnits: ["", ""] });
  const kept = copy(lacking.whereReferences());
  const omit = pw.pls({ components: 3, missingY: "omit" });
  const some = await pw.pipeline(pw.emsc(), omit).fit(lacking);
  const values = (await some.predict(test)).values;
  const { source } = await pw.exportModel(some, { calibration: kept });
  const without = (await pw.exportModel(some)).source;
  close("a model of fewer rows than its steps", call(source, spectra.map((r) => ["predict", list(r)])).flatMap((o) => o.value), values);
  lacking.X[3] += 1;
  check("... and the same program after the spectra were edited", (await pw.exportModel(some, { calibration: kept })).source === source && (await pw.exportModel(some)).source === without);
}

// ---------------------------------------------------- 3: the contract

console.log("Missing and infinite values (ExportMissingDataTest, PortableExportRuntimeTest)");
{
  const g = patworks.gapped;
  const cal = dataset(rows(g.gapped), g.y);
  const probes = rows(g.probes);
  const fitted = await pw.pipeline(pw.fittedImputerStep({ strategy: "median" }), pw.snv(), pw.pls({ components: 2 })).fit(cal);
  const { files, manifest } = await pw.exportBundle(fitted, probes, { calibration: cal });
  const source = files["Calibration.py"];
  check("MissingInputs, GAPS and the README say so", manifest.MissingInputs === true && files["verify.py"].includes("GAPS = True") && files["README.md"].includes("NaN for a missing channel") && files["reference.tsv"].includes("NaN"));
  check("the guard lets NaN pass and stops Inf", source.includes("if any(math.isinf(v) for v in x):") && !source.includes("x = _checked([float(v) for v in values])"));
  check("nonfinite.tsv holds the three rows", manifest.Checks.map((c) => c.File).join() === "reference.tsv,nonfinite.tsv" && /\nInfinity\t/.test(files["nonfinite.tsv"]) && /\t-Infinity\nInfinity\tNaN\t/.test(files["nonfinite.tsv"]));
  passes("gapped", files, ["PASS reference.tsv (4 rows)", "PASS nonfinite.tsv (3 rows) rejected with Nonfinite input or intermediate result"]);
  independent("gapped", source, probes, reference.cases.gapped);
  const open = source.replace("if any(math.isinf(v) for v in x):", "if False:").replace("if not all(math.isfinite(x) for x in values):", "if False:");
  fails("an unguarded model", { ...files, "Calibration.py": open }, "nonfinite.tsv row 1");
  const infinite = probes.map((r) => r.slice());
  infinite[1][3] = Infinity;
  await refused("an infinite probe", () => pw.exportBundle(fitted, infinite), "INVALID_PROBES", "patworks:io:ExportProbes");
  await refused("infinite calibration rows", () => pw.exportModel(fitted, { calibration: dataset(infinite.concat(rows(g.gapped).slice(4)), g.y) }), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  const whole = dataset(rows(g.X), g.y);
  const plain = await pw.pipeline(pw.pls({ components: 2 })).fit(whole);
  await refused("a probe with a gap and no imputer", () => pw.exportBundle(plain, probes), "INVALID_PROBES", "patworks:io:ExportProbes");
  await refused("gapped calibration rows and no imputer", () => pw.exportModel(plain, { calibration: cal }), "NOT_CALIBRATION", "patworks:io:ExportCalibrationMissing");
  const late = await pw.pipeline(pw.meanCenter(), pw.fittedImputerStep(), pw.pls({ components: 2 })).fit(whole);
  await refused("an imputer that is not first", () => pw.exportModel(late), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
}

console.log("Rows the generated Python refuses");
{
  const source = bundles.RawPLS.files["Calibration.py"];
  const good = raw.test[0];
  const NON = "Nonfinite input or intermediate result";
  const edit = (j, text) => `[${good.map((v, i) => (i === j ? text : v)).join(",")}]`;
  for (const [what, name, argument, error, message] of [
    ["one value too few", "predict", list(good.slice(1)), "ValueError", "Expected 71 input columns"],
    ["one value too many", "predict", list([...good, 1]), "ValueError", "Expected 71 input columns"],
    ["an empty row", "assess", "[]", "ValueError", "Expected 71 input columns"],
    ["text", "predict", edit(3, "'1.0'"), "TypeError", "Expected real numeric inputs"],
    ["None", "predict", edit(3, "None"), "TypeError", "Expected real numeric inputs"],
    ["a bool", "predict", edit(3, "True"), "TypeError", "Expected real numeric inputs"],
    ["a complex number", "predict", edit(3, "1j"), "TypeError", "Expected real numeric inputs"],
    ["NaN", "predict", edit(3, "nan"), "ValueError", NON],
    ["+Inf", "predict", edit(3, "inf"), "ValueError", NON],
    ["-Inf in assess", "assess", edit(70, "-inf"), "ValueError", NON],
    ["Inf in predict_many", "predict_many", `[${edit(3, "inf")}]`, "ValueError", NON],
    ["an integer beyond a double", "predict", edit(3, "10**400"), "ValueError", NON],
    ["a flat spectrum", "predict", list(good.map(() => 0.1)), "ValueError", "Scatter correction requires a nonconstant spectrum"],
  ]) {
    const [out] = call(source, [[name, argument]]);
    check(what, out.error === error && out.message === message, JSON.stringify(out));
  }
  const [exact, mixed] = call(source, [["predict", list(good)], ["predict", edit(3, `Fraction(${good[3]})`)]]);
  check("a Fraction is a real number", exact.value && mixed.value && exact.value[0] === mixed.value[0]);
  // A nearly flat row: the engine's rule, in both programs.
  const snv = bundles.SNV;
  const near = good.map((_, j) => 1e6 + (j % 2) * 1e-7);
  const [out] = call(snv.files["Calibration.py"], [["predict", list(near)]]);
  let engine = "accepted";
  await snv.fitted.predict(dataset([near], null, raw.axis)).catch((error) => (engine = error.code));
  check("a row flat to rounding is refused by both", out.error === "ValueError" && engine === "FLAT_SPECTRUM", `${JSON.stringify(out)} ${engine}`);
}

console.log("Refusals");
{
  const cal = dataset(rows(raw.cal), raw.y, raw.axis);
  const fit = (...steps) => pw.pipeline(...steps, pw.pls({ components: 2 })).fit(cal);
  for (const [name, step] of [
    ["FeatureModeScaler", pw.step("FeatureModeScaler", {})], ["BEADS", pw.beads({ solver: "pcg", cutoff: 0.05 })], ["LOWESSSmoother", pw.lowessSmoother({ robustIterations: 1, span: 0.2 })],
    ["PSplineSmoother", pw.psplineSmoother({ lambda: "gcv", numKnots: 9 })], ["ModifiedSincFilter", pw.modifiedSincFilter({ window: 11, dimension: 1 })],
     ["WhittakerFilter", pw.whittaker({ lambda: "gcv" })],
  ]) {
    let error;
    try {
      const fitted = await fit(pw.snv(), step);
      await pw.exportModel(fitted);
    } catch (e) {
      error = e;
    }
    if (name === "BEADS") check("... and BEADS says what to do instead", /asls\(\) or arpls\(\)/.test(error?.message) && !/pcg/.test(error?.message), error?.message);
    check(`${name} is refused by name and position`, error?.code === "UNSUPPORTED_EXPORT" && error.message.startsWith(`Step 2 (${name}) cannot be exported.`) && error.message.includes("No steps have been skipped."), `${error?.code} ${error?.message}`);
  }
  await refused("SavGol across samples", async () => pw.exportModel(await fit(pw.savgol({ window: 5, polyOrder: 2, dimension: 1 }))), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 5}`) });
  await refused("GroupCenter within groups", async () => pw.exportModel(await pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 2 })).fit(grouped)), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  await refused("an unfitted pipeline", () => pw.exportModel(pw.pipeline(pw.snv(), pw.pls({ components: 2 }))), "NOT_FITTED", "patworks:io:UnfittedExport");
  const rbf = await pw.pipeline(pw.lssvm({ kernel: "rbf" })).fit(cal);
  await refused("a nonlinear LS-SVM: its training spectra", () => pw.exportModel(rbf), "TRAINING_DATA_EXPORT", "patworks:io:TrainingDataExport");
  await refused("... also in a bundle", () => pw.exportBundle(rbf, raw.test), "TRAINING_DATA_EXPORT", "patworks:io:TrainingDataExport");
  // ExportCoverageTest, unsupportedModelsRaiseAnIOError: a model without a program, alone and behind a step.
  for (const steps of [[], [pw.snv()]]) {
    const huber = await pw.exportModel(await pw.pipeline(...steps, pw.huberPls({ components: 2 })).fit(cal)).catch((error) => error);
    check(`huberPls() ${steps.length ? "behind snv()" : "alone"} is refused by name`, huber.code === "UNSUPPORTED_EXPORT" && huber.details.id === "patworks:io:UnsupportedExport" && huber.message.includes("a HuberPLS pipeline cannot be exported"), String(huber.message));
  }
  // A rotated model: by its own name, and the model before it, which predicts the same, can be exported.
  for (const [kind, model] of [["pls", pw.pls({ components: 2 })], ["pcr", pw.pcr({ components: 2 })]]) {
    const { rotated } = await pw.orthomax(await pw.pipeline(pw.snv(), model).fit(cal));
    const turned = await pw.exportModel(rotated).catch((error) => error);
    check(`a rotated ${kind}() is refused with the way out`, turned.code === "UNSUPPORTED_EXPORT" && turned.message.includes(`a rotated ${kind}() cannot be exported. Give the model as it was before the rotation, model.base`) && typeof (await pw.exportModel(rotated.base)).source === "string", String(turned.message));
  }
  for (const value of [null, 3, {}, cal]) await refused(`${value === cal ? "a dataset" : JSON.stringify(value)}`, () => pw.exportModel(value), "UNSUPPORTED_EXPORT");
  const fitted = await fit(pw.snv());
  for (const [filename, id] of [["a-b.py", "ExportName"], ["class.py", "ExportName"], ["Math.py", "ExportName"], ["x.py\nimport os.py", "ExportName"], ["../x.py", "ExportName"], ["model.txt", "ExportExtension"], ["Model.java", "UnsupportedExport"]]) {
    await refused(`filename ${JSON.stringify(filename)}`, () => pw.exportModel(fitted, { filename }), id === "UnsupportedExport" ? "UNSUPPORTED_EXPORT" : "INVALID_OPTION", `patworks:io:${id}`);
  }
  await refused("language java", () => pw.exportModel(fitted, { language: "java" }), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  await refused("an unknown option", () => pw.exportModel(fitted, { calibrationX: cal }), "INVALID_OPTION");
  await refused("confidence without calibration", () => pw.exportModel(fitted, { confidence: 0.9 }), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  await refused("confidence 1", () => pw.exportModel(fitted, { confidence: 1, calibration: cal }), "INVALID_OPTION");
  await refused("a negative tolerance", () => pw.exportBundle(fitted, raw.test, { absTol: -1 }), "INVALID_OPTION");
  await refused("an empty model id", () => pw.exportBundle(fitted, raw.test, { modelID: "" }), "INVALID_OPTION");
  await refused("half a surrogate pair as model id", () => pw.exportBundle(fitted, raw.test, { modelID: "\ud800" }), "INVALID_OPTION");
  await refused("probes of another width", () => pw.exportBundle(fitted, [[1, 2, 3]]), "SHAPE_MISMATCH");
  await refused("no probes", () => pw.exportBundle(fitted, []), "SHAPE_MISMATCH");
  await refused("probes on another axis", () => pw.exportBundle(fitted, dataset(raw.test, null, raw.axis.map((v) => v + 1))), "AXIS_MISMATCH");
  await refused("a flat probe", () => pw.exportBundle(fitted, [raw.axis.map(() => 1)]), "FLAT_SPECTRUM");
  // PATworks' unresolvedComponentPathIsRejected, as a PLS with an unstable path.
  const line = dataset(Array.from({ length: 10 }, (_, i) => [i + 1, 0, 0]), Array.from({ length: 10 }, (_, i) => i));
  const unstable = await pw.pipeline(pw.pls({ components: 2 })).fit(line);
  await refused("limits of an unstable component path", () => pw.exportModel(unstable, { calibration: line }), "UNSUPPORTED_MODEL", "patworks:io:ExportDomain");
  await refused("a probe on a limit to rounding", () => pw.exportBundle(fitted, cal, { calibration: cal, confidence: 1 - 1e-15 }), "INVALID_PROBES", "patworks:io:ExportProbes");
  fitted.dispose();
  await refused("a disposed pipeline", () => pw.exportModel(fitted), "STALE_HANDLE");
}

console.log("Only what computes what the engine computes is exported");
{
  // Integer arithmetic (Lehmer's generator) and + - * / only: the same data everywhere.
  const generator = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  // Few channels, collinear after SNV or MSC up to rounding: where the rank
  // test keeps the rounding direction, MLR's coefficients reach 1e14.
  const chains = { "SNV + MLR": () => [pw.snv()], "MSC + MLR": () => [pw.msc()], "SNV + StandardScaler + MLR": () => [pw.snv(), pw.standardScale()] };
  for (const [name, steps] of Object.entries(chains)) {
    let [kept, refusals, other, largest] = [0, 0, "", 0];
    for (let seed = 1; seed <= 24; seed++) {
      const r = generator(seed * 7919);
      const p = seed % 2 ? 5 : 8;
      const X = Array.from({ length: 28 }, () => {
        const gain = 0.8 + 0.4 * r();
        return Array.from({ length: p }, (_, j) => gain * (1 + ((37 * j) % 11) / 22 + 0.3 * r()));
      });
      const y = X.map((x) => 1 + x[0] - 0.6 * x[1] + 0.3 * x[2] + 0.02 * r());
      const fitted = await pw.pipeline(...steps(), pw.mlr()).fit(dataset(X.slice(0, 22), y.slice(0, 22)));
      const engine = await fitted.predict(dataset(X.slice(22)));
      try {
        const { source } = await pw.exportModel(fitted);
        kept++;
        largest = Math.max(largest, worst(call(source, X.slice(22).map((x) => ["predict", list(x)])).map((o) => o.value?.[0]), engine.values));
      } catch (error) {
        if (error.code === "UNSUPPORTED_EXPORT" && error.message.includes("ill-conditioned") && error.details.id === "patworks:io:UnsupportedExport") refusals++;
        else other = `${error.code} ${error.message}`;
        const bundle = await pw.exportBundle(fitted, X.slice(22), { absTol: 10 }).then(() => "accepted", (e) => e.code);
        if (bundle !== "UNSUPPORTED_EXPORT") other = `bundle: ${bundle}`;
      }
      fitted.dispose();
    }
    check(`${name}: ill-conditioned fits are refused (${refusals} of 24), in a bundle too`, refusals > 0 && !other, other);
    check(`${name}: the ${kept} exported predict new rows as the engine (${largest.toExponential(1)} of the tolerance)`, largest <= 1);
  }
  // Six beer channels: collinear when SNV comes after the selection,
  // well-conditioned when it comes before.
  const cal = beer.role("calibration");
  const channels = pw.step("IndexSelector", { features: [100, 250, 400, 550, 700, 850] });
  const after = await pw.pipeline(channels, pw.snv(), pw.mlr()).fit(cal);
  await refused("six beer channels + SNV + MLR", () => pw.exportModel(after), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  const six = await pw.pipeline(pw.snv(), channels, pw.mlr()).fit(cal);
  passes("SNV + six beer channels + MLR", (await pw.exportBundle(six, beer.role("test"))).files, ["PASS reference.tsv (20 rows)"]);
  // A mirrored first derivative is exactly zero at both ends, in the engine
  // and in Python (_S1_ZERO), so a scaler finds no rounding there to divide by.
  const beers = beer.role("test");
  const spectra = Array.from({ length: beers.rows }, (_, i) => beers.X.subarray(i * beers.cols, (i + 1) * beers.cols));
  for (const paddingMode of ["mirror", "interp"]) {
    let [other, largest] = ["", 0];
    for (const window of [7, 11, 15]) {
      for (const first of [[], [pw.snv()]]) {
        for (const model of [pw.pls({ components: 4 }), pw.pcr({ components: 4 })]) {
          const fitted = await pw.pipeline(...first, pw.savgol({ window, polyOrder: 2, derivative: 1, paddingMode }), pw.standardScale(), model).fit(cal);
          try {
            const { source } = await pw.exportModel(fitted);
            const engine = await fitted.predict(beers);
            if (source.includes(`_S${first.length + 2}_ZERO = [0, 925]`) !== (paddingMode === "mirror")) other = "the zero ends in the source";
            largest = Math.max(largest, worst(call(source, spectra.map((x) => ["predict", list(x)])).map((o) => o.value?.[0]), engine.values));
          } catch (error) {
            other = `${error.code} ${error.message}`;
          }
          fitted.dispose();
        }
      }
    }
    check(`beer, ${paddingMode} derivative + StandardScaler + PLS or PCR: all exported, the test beers as the engine (${largest.toExponential(1)} of the tolerance)`, !other && largest <= 1, other);
  }
  // Where every spectrum is flat at a level of its own, the derivative is
  // rounding that differs from row to row: a scaler divides that by its own
  // size, and the plain call refuses with the variable and the step.
  {
    const clipped = cal.X.slice();
    for (let i = 0; i < cal.rows; i++) clipped.fill(1.1 + 0.137 * i, i * cal.cols + 400, i * cal.cols + 440);
    let [refusals, other] = [0, ""];
    for (const window of [7, 11, 15]) {
      for (const model of [pw.pls({ components: 4 }), pw.pcr({ components: 4 })]) {
        const fitted = await pw.pipeline(pw.savgol({ window, polyOrder: 2, derivative: 1 }), pw.standardScale(), model).fit(new pw.Dataset({ ...cal, X: clipped }));
        const error = await pw.exportModel(fitted).then(() => null, (e) => e);
        const cause = /The cause is variable 4[0-3]\d .* step 2 \(a scaler\) divides it by .*where every spectrum is flat/;
        if (error?.code === "UNSUPPORTED_EXPORT" && cause.test(error.message) && !error.message.includes("largest coefficient")) refusals++;
        else other = error ? `${error.code} ${error.message}` : "accepted";
        fitted.dispose();
      }
    }
    check(`beer with a flat stretch, derivative + StandardScaler + PLS or PCR: all refused with the cause (${refusals} of 6)`, refusals === 6, other);
  }
  // MSC reads only the channels whose weight is not 0, and refuses a spectrum
  // that is flat there: the engine and the exported program alike. The rule
  // for a flat spectrum has two halves; 20,000 values that alternate by 4e-12
  // meet only PATworks' range, 926 by 1e-12 only the deviation.
  {
    const used = (j) => j >= 200 && j < 500;
    const weights = Array.from({ length: cal.cols }, (_, j) => (used(j) ? 1 + (j % 3) : 0));
    const fitted = await pw.pipeline(pw.msc({ weights }), pw.pls({ components: 4 })).fit(cal);
    const { source } = await pw.exportModel(fitted);
    const row = Array.from(beers.X.subarray(0, cal.cols));
    const rows = [row, row.map((v, j) => (used(j) ? 0.7 : v)), row.map((v, j) => (used(j) ? v : 0.7))];
    const engine = [];
    for (const r of rows) engine.push(await fitted.predict(dataset([r], null, cal.axis, { axisName: cal.axisName, axisUnit: cal.axisUnit })).then((p) => p.values[0], (e) => `${e.code} ${/flat on the channels it uses/.test(e.message)}`));
    const own = call(source, rows.map((r) => ["predict", list(r)])).map((o) => o.value?.[0] ?? `${o.error} ${/nonconstant/.test(o.message)}`);
    check("MSC with weights: a spectrum flat on its channels is refused by the engine and by Python, one flat elsewhere is not", engine[1] === "FLAT_SPECTRUM true" && own[1] === "ValueError true" && worst([own[0], own[2]], [engine[0], engine[2]]) <= 1, JSON.stringify([engine, own]));
    fitted.dispose();
    const snv = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
    const alternating = (n, by) => `[1.0 + ${by}*(j % 2) for j in range(${n})]`;
    const [long, close926, contrast] = call((await pw.exportModel(snv)).source, [["_snv", alternating(20000, 4e-12)], ["_snv", alternating(cal.cols, 1e-12)], ["_snv", alternating(cal.cols, 3e-12)]]);
    check("the exported _snv refuses by either rule, and no more", [long, close926].every((o) => /nonconstant/.test(o.message)) && contrast.value?.length === cal.cols, JSON.stringify([long, close926, contrast]).slice(0, 300));
    snv.dispose();
  }
  // A flat scan has no derivative, whatever its level: the engine and the
  // exported program refuse it before SNV or MSC. Padding with zeros puts a
  // step at both ends instead: there both give the same prediction.
  {
    const levels = [0.1, 0.3, 1.1, 2.7, 1 / 3, 1000.1, 1234.567, 65535];
    const scans = dataset(levels.map((v) => Array(cal.cols).fill(v)), null, cal.axis, { axisName: cal.axisName, axisUnit: cal.axisUnit });
    const filters = [
      ...["nearest", "mirror", "wrap", "interp", "constant"].flatMap((paddingMode) => [1, 2].map((derivative) => [`savgol ${derivative}, ${paddingMode}`, paddingMode, pw.savgol({ window: 15, polyOrder: 2, derivative, paddingMode })])),
      ...["nearest", "mirror", "reflect", "constant"].map((paddingMode) => [`norrisWilliams, ${paddingMode}`, paddingMode, pw.norrisWilliams({ window: 5, gapSize: 5, paddingMode })]),
      ["savgol smoothing, interp", "interp", pw.savgol({ window: 15, polyOrder: 2, paddingMode: "interp" })],
      ["meanFilter, nearest", "nearest", pw.meanFilter({ window: 5 })],
    ];
    for (const [name, paddingMode, filter] of filters) {
      for (const [scatter, step] of [["SNV", pw.snv()], ["MSC", pw.msc()]]) {
        const fitted = await pw.pipeline(filter, step, pw.pls({ components: 4 })).fit(cal);
        const { source } = await pw.exportModel(fitted);
        const engine = [];
        for (let i = 0; i < levels.length; i++) engine.push(await fitted.predict(scans.take([i])).then((r) => r.values[0], (e) => e.code));
        const own = call(source, levels.map((v) => ["predict", list(Array(cal.cols).fill(v))])).map((o) => o.value?.[0] ?? o.error);
        if (paddingMode === "constant") check(`flat scans, ${name} + ${scatter}: both predict the same`, worst(own, engine) <= 1, JSON.stringify([engine, own]));
        else check(`flat scans, ${name} + ${scatter}: refused by the engine and by Python at all ${levels.length} levels`, engine.every((e) => e === "FLAT_SPECTRUM") && own.every((o) => o === "ValueError"), JSON.stringify([engine, own]));
        fitted.dispose();
      }
    }
  }
  // The same small signal on baselines of 10 and 1e6: what the first step
  // rounds, a later one or the coefficients amplify. New rows are compared
  // within 1e-10 + 1e-10 of the largest reference.
  const onBaseline = {
    "SNV + six channels + MLR": () => [pw.snv(), pw.step("IndexSelector", { features: [0, 2, 4, 6, 8, 10] }), pw.mlr()],
    "MeanFilter + SNV + six channels + MLR": () => [pw.meanFilter({ window: 3 }), pw.snv(), pw.step("IndexSelector", { features: [0, 2, 4, 6, 8, 10] }), pw.mlr()],
    "MSC + StandardScaler + PLS": () => [pw.msc(), pw.standardScale(), pw.pls({ components: 3 })],
    "MeanFilter + SNV + PCR": () => [pw.meanFilter({ window: 3 }), pw.snv(), pw.pcr({ components: 3 })],
    "SavGol + StandardScaler + PLS": () => [pw.savgol({ window: 5, polyOrder: 2, derivative: 1 }), pw.standardScale(), pw.pls({ components: 3 })],
  };
  for (const [name, steps] of Object.entries(onBaseline)) {
    const refusals = { 10: 0, 1e6: 0 };
    let [kept, other, largest] = [0, "", 0];
    for (const base of [10, 1e6]) {
      for (let seed = 1; seed <= 12; seed++) {
        const r = generator(seed * 7919 + 1);
        const p = 12;
        const X = Array.from({ length: 36 }, () => {
          const [a, b, gain] = [r(), r(), 0.8 + 0.4 * r()];
          return Array.from({ length: p }, (_, j) => base + gain * (0.3 + a / (1 + (j - 4) ** 2 / 9) + b / (1 + (j - 8) ** 2 / 9)) + 0.03 * r());
        });
        const y = X.map((x) => 1 + x[4] - x[8] + 0.01 * r());
        const fitted = await pw.pipeline(...steps()).fit(dataset(X.slice(0, 28), y.slice(0, 28)));
        const engine = await fitted.predict(dataset(X.slice(28)));
        try {
          const { source } = await pw.exportModel(fitted);
          kept++;
          const size = Math.max(...y.map(Math.abs));
          largest = Math.max(largest, worst(call(source, X.slice(28).map((x) => ["predict", list(x)])).map((o) => o.value?.[0]), engine.values, 1e-10 * (1 + size), 0));
        } catch (error) {
          if (error.code === "UNSUPPORTED_EXPORT" && error.message.includes("ill-conditioned") && /baseline|constant to rounding/.test(error.message)) refusals[base]++;
          else other = `${error.code} ${error.message}`;
        }
        fitted.dispose();
      }
    }
    check(`${name} on a baseline: refused at 10 ${refusals[10]} and at 1e6 ${refusals[1e6]} of 12, the ${kept} exported predict new rows as the engine (${largest.toExponential(1)} of the tolerance)`, !other && largest <= 1 && kept > 0 && refusals[1e6] > 0, other);
  }
  // The plain call runs the program on the rows of the fit: if they were
  // edited since, it says so; the rows given as calibration serve instead.
  const edited = dataset(rows(raw.cal), raw.y, raw.axis);
  const own = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(edited);
  const { source: before } = await pw.exportModel(own);
  edited.X[5] += 1;
  await refused("spectra edited after the fit", () => pw.exportModel(own), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  await refused("... in a bundle", () => pw.exportBundle(own, raw.test), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  check("... unless the original rows are given", (await pw.exportModel(own, { calibration: dataset(rows(raw.cal), raw.y, raw.axis) })).source.includes("def assess("));
  edited.X.set(rows(raw.cal).flat());
  check("... or restored", (await pw.exportModel(own)).source === before);

  // A prediction that agrees and a Q that does not: values near 1e8 of which
  // the residual is 1e-6. verify.py would reject the bundle.
  const r = generator(1236 * 7919);
  const X = Array.from({ length: 36 }, () => {
    const [a, b, gain] = [r(), r(), 0.7 + 0.6 * r()];
    return Array.from({ length: 12 }, (_, j) => 1e8 * (gain * (0.3 + a / (1 + (j - 3) ** 2) + b / (1 + (j - 8) ** 2)) + 1e-5 * r()));
  });
  const large = dataset(X.slice(0, 30), X.slice(0, 30).map((x) => 1 + x[3] / x[8]));
  const fitted = await pw.pipeline(pw.msc(), pw.pls({ components: 3 })).fit(large);
  const probes = X.slice(30);
  let error;
  const bundle = await pw.exportBundle(fitted, probes, { calibration: large }).catch((e) => (error = e));
  check("a bundle whose Q verify.py would reject is not returned", error?.code === "INVALID_PROBES" && /for the Q of probe row 1 /.test(error.message), error ? error.message : verify(bundle.files).stderr.trim().split("\n").pop());
  passes("the same probes without limits", (await pw.exportBundle(fitted, probes)).files, ["PASS reference.tsv (6 rows)"]);
  passes("the same probes with a looser relTol", (await pw.exportBundle(fitted, probes, { calibration: large, relTol: 1e-8 })).files, ["PASS reference.tsv (6 rows)"]);
  // n = 21: 0.95 (n - 1) is whole, so each limit is one calibration row's own value.
  const some = cal.take(Array.from({ length: 21 }, (_, i) => i));
  const small = await pw.pipeline(pw.pls({ components: 3 })).fit(some);
  await refused("21 calibration rows as their own probes: one lies on each limit", () => pw.exportBundle(small, some, { calibration: some }), "INVALID_PROBES", "patworks:io:ExportProbes");
}

console.log("What leaves: numbers of the fit only");
{
  const evil = "\"\"\"'''\n__import__('os').system('false')  # \u2028 \\ ${x} @OP@";
  const cal = dataset(rows(raw.cal), raw.y, raw.axis, {
    name: evil, axisName: evil, axisUnit: evil, responseName: evil, responseUnit: evil, groupName: evil,
    ids: raw.cal.map((_, i) => `${evil}${i}`), groups: raw.cal.map((_, i) => `${evil}${i % 3}`), source: { file: evil },
  });
  const steps = [pw.snv(), pw.pls({ components: 2 })];
  const [hostile, tame] = [await pw.pipeline(...steps).fit(cal), await pw.pipeline(...steps).fit(dataset(rows(raw.cal), raw.y, raw.axis))];
  const probes = new pw.Dataset({ ...cal, X: Float64Array.from(raw.test.slice(0, 2).flat()), y: new Float64Array(2), ids: ["a", evil], roles: ["test", "test"], sourceRows: [0, 1], groups: null });
  const a = await pw.exportBundle(hostile, probes, { calibration: cal, modelID: evil });
  const b = await pw.exportBundle(tame, raw.test.slice(0, 2), { calibration: dataset(rows(raw.cal), raw.y, raw.axis) });
  for (const file of ["Calibration.py", "verify.py", "README.md", "reference.tsv"]) check(`${file} is the same whatever the names, units and ids`, a.files[file] === b.files[file]);
  const manifest = JSON.parse(a.files["manifest.json"]);
  check("the manifest quotes the id and the unit as data", manifest.ModelID === evil && manifest.AxisUnit === evil && Object.keys(manifest).every((k) => !/response|ids|group/i.test(k)));
  passes("hostile names", a.files, ["PASS reference.tsv (2 rows)"]);
  // No calibration value, raw or preprocessed, is in any file.
  const all = Object.values(b.files).join("\n");
  const numbers = new Set(all.match(/-?\d+\.\d+(?:e[+-]?\d+)?/g));
  const leaked = [...raw.cal.flat(), ...tame.calibration.X, ...raw.y].filter((v) => !Number.isInteger(v) && numbers.has(String(v)));
  check("no value of a calibration row or reference is in the bundle", leaked.length === 0, leaked.slice(0, 5).join());
  check("only the probes given are", raw.test[0].every((v) => b.files["reference.tsv"].includes(String(v))));
  const code = b.files["Calibration.py"].split("\n").filter((line) => !/^(_[SD]\w+ = )?[[\]0-9., \-e]*$/.test(line) && !/^_S\d_COEF = \[$/.test(line));
  check("besides numbers the source is fixed ASCII text", /^[\x20-\x7e\n]*$/.test(code.join("\n")) && !/\b(eval|exec|open|__import__|os|sys|subprocess)\b/.test(code.join("\n")));
  check("no placeholder is left", !/@[A-Z]+@/.test(all.replaceAll(JSON.stringify(evil), "")));
}

console.log("Damaged bundles");
{
  const { files, manifest } = bundles.RawPLS;
  const damage = (change) => {
    const lines = files["reference.tsv"].trim().split("\n");
    const values = lines[4].split("\t");
    change(values);
    lines[4] = values.join("\t");
    return { ...files, "reference.tsv": `${lines.join("\n")}\n` };
  };
  const at = manifest.NumFeaturesIn;
  fails("a changed reference output (PATworks' control)", damage((v) => (v[at] = String(1.001 * Number(v[at]) + 1e-3))), "reference.tsv row 1 output 1");
  fails("a change just above the tolerance", damage((v) => (v[at] = String(Number(v[at]) + 2.1e-10 * (1 + Math.abs(Number(v[at])))))), "output 1");
  fails("a changed flag", damage((v) => (v[at + 7] = String(1 - Number(v[at + 7])))), "output 8");
  fails("a missing row", { ...files, "reference.tsv": files["reference.tsv"].trim().split("\n").slice(0, -1).join("\n") }, "expected 10 check rows");
  fails("a changed coefficient", { ...files, "Calibration.py": files["Calibration.py"].replace(/(_COEF = \[\n {4}\[)(-?[\d.e-]+)/, "$1$2+1e-3") }, "output 1");
  fails("editing the manifest relaxes nothing", { ...damage((v) => (v[at] = String(Number(v[at]) + 1))), "manifest.json": files["manifest.json"].replace(/"AbsTol": [^,]+/, '"AbsTol": 10') }, "output 1");
}

console.log("Several responses");
{
  // ExportBundleTest.m, portableRowsMatchTheNativePredictor, with its two responses
  const { X, y, probes, modelID, absTol } = patworks.bundle;
  const cal = several(dataset(X, y), X.flatMap((_, i) => [(i + 1) / 13, Math.sin((i + 1) / 5)]), ["private one", "private two"], ["g/L", ""]);
  const fitted = await pw.pipeline(pw.pls({ components: 2 })).fit(cal);
  const { files, manifest, report } = await pw.exportBundle(fitted, probes, { modelID });
  const values = files["reference.tsv"].trim().split("\n").slice(4).map((l) => l.split("\t").map(Number));
  check("two outputs in the report and the manifest", report.numOutputs === 2 && manifest.NumOutputs === 2 && files["README.md"].includes("with 4 finite inputs for 2 outputs.") && JSON.stringify(values.map((r) => r.slice(0, 4))) === JSON.stringify(probes));
  close("... which are the engine's", values.flatMap((r) => r.slice(4)), (await fitted.predict(dataset(probes))).values, absTol, 0);
  passes("two responses", files, ["PASS reference.tsv (2 rows)"]);
  check("their names are in the report alone", report.responseNames.join() === "private one,private two" && !Object.values(files).some((text) => /private|g\/L/.test(text)));
  const turned = await pw.exportModel(await pw.pipeline(pw.pls({ components: 2 })).fit(cal.response([1, 0])));
  close("the outputs are in the order of the model's responses", call(turned.source, probes.map((r) => ["predict", list(r)])).flatMap((o) => o.value.reverse()), values.flatMap((r) => r.slice(4)), 1e-12, 1e-12);

  // NumPy
  const n = JSON.parse(readFileSync(fixtures + "responses_reference.json", "utf8"));
  const q = n.responseNames.length;
  const inRows = (flat) => Array.from({ length: flat.length / n.channels }, (_, i) => flat.slice(i * n.channels, (i + 1) * n.channels));
  const three = several(dataset(inRows(n.X), null), n.Y, n.responseNames, n.responseUnits);
  const test = inRows(n.XTest);
  /** Each response against its own largest value. */
  const near = (what, got, expected, tolerance = n.tolerance) => {
    const by = Array.from({ length: q }, (_, j) => Math.max(...expected.filter((_, k) => k % q === j).map(Math.abs)));
    const far = Math.max(...expected.map((v, k) => Math.abs(got[k] - v) / by[k % q]));
    check(`${what} (${far.toExponential(1)} of each)`, got.length === expected.length && far <= tolerance);
  };
  for (const { name, scale, path, t2, q: residual } of n.cases) {
    const model = await pw.pipeline(...(name === "snv" ? [pw.snv()] : []), pw.pls({ components: n.components, scale })).fit(three);
    const bundle = await pw.exportBundle(model, test, { calibration: three });
    passes(`three responses, ${name}`, bundle.files, [`PASS reference.tsv (${test.length} rows)`]);
    const out = call(bundle.files["Calibration.py"], test.map((r) => ["assess", list(r)])).map((o) => o.value);
    near(`${name}: Python predictions equal NumPy's`, out.flatMap((o) => o.output), path.at(-1));
    close(`${name}: Python t2 equals NumPy's`, out.map((o) => o.t2), t2);
    close(`${name}: Python q equals NumPy's`, out.map((o) => o.q), residual);
    if (name !== "scaled") continue;
    const lines = bundle.files["reference.tsv"].split("\n");
    const row = lines[4].split("\t");
    [row[n.channels], row[n.channels + 1]] = [row[n.channels + 1], row[n.channels]];
    fails("two outputs exchanged", { ...bundle.files, "reference.tsv": lines.with(4, row.join("\t")).join("\n") }, "output 1");
    const again = await pw.exportModel(model, { calibration: three });
    check("exportModel and exportBundle give the same source", again.source === bundle.files["Calibration.py"]);
    await refused("the rows of another fit", () => pw.exportModel(model, { calibration: three.take([1, 0, ...Array.from(three.ids.keys()).slice(2)]) }), "NOT_CALIBRATION", "patworks:diagnostics:InfluenceCalibrationOnly");
  }
  // pcr(), mlr() and lssvm() learn each response by itself: one program of them all (exportPlan.m and exportSVM.m, NumResponses outputs).
  const asked = (source, name = "predict") => call(source, test.map((r) => [name, list(r)])).map((o) => o.value);
  for (const [k, c] of n.separate.pcr.entries()) {
    const model = await pw.pipeline(pw.pcr({ components: n.components, fitIntercept: c.fitIntercept, scale: c.scale })).fit(three);
    const { files: made, manifest: its, report: said } = await pw.exportBundle(model, test, c.fitIntercept ? { calibration: three } : { calibration: three, limitMethod: "percentile" });
    passes(`pcr() ${k} of three responses`, made, [`PASS reference.tsv (${test.length} rows)`]);
    const out = asked(made["Calibration.py"], "assess");
    near(`pcr() ${k}: Python predictions equal NumPy's`, out.flatMap((o) => o.output), c.path.at(-1));
    const { calibration: rows, ...alone } = await pw.exportModel(await pw.pipeline(pw.pcr({ components: n.components, fitIntercept: c.fitIntercept, scale: c.scale })).fit(three.response(1)), { calibration: three, limitMethod: c.fitIntercept ? "parametric" : "percentile" });
    const one = asked(alone.source, "assess");
    check(`pcr() ${k}: limits, T2, Q and leverage are those of a model of one response`, JSON.stringify(said.domain) === JSON.stringify(alone.report.domain) && out.every((o, i) => ["t2", "q", "leverage"].every((key) => o[key] === one[i][key])));
    check(`pcr() ${k}: its outputs in the report, no name in a file`, its.NumOutputs === 3 && said.responseNames.join() === n.responseNames.join() && !Object.values(made).some((text) => text.includes(n.responseNames[0])) && made["README.md"].includes("in the order of the responses of the model"));
  }
  await refused("a pcr() without intercept has no parametric limit, of several either", async () => pw.exportModel(await pw.pipeline(pw.pcr({ components: 2, fitIntercept: false })).fit(three), { calibration: three }), "UNSUPPORTED_MODEL", "patworks:io:ExportLimit");
  for (const [k, c] of n.separate.mlr.entries()) {
    const select = c.channels.length === n.channels ? [] : [pw.selectFeatures({ features: c.channels })];
    const model = await pw.pipeline(...select, pw.mlr({ fitIntercept: c.fitIntercept, scale: c.scale })).fit(three);
    const made = await pw.exportBundle(model, test);
    passes(`mlr() ${k} of three responses`, made.files, [`PASS reference.tsv (${test.length} rows)`]);
    near(`mlr() ${k}: Python predictions equal NumPy's`, asked(made.files["Calibration.py"]).flat(), c.predictions);
    if (!k) await refused("mlr() has no limits, of several either", () => pw.exportModel(model, { calibration: three }), "UNSUPPORTED_MODEL", "patworks:io:ExportDomain");
  }
  for (const [k, c] of n.separate.lssvm.entries()) {
    const machine = await pw.pipeline(pw.lssvm({ kernel: c.kernel, gamma: c.gamma, kernelScale: c.kernelScale, scale: c.scale, degree: c.degree })).fit(three);
    const linear = c.kernel === "linear";
    if (!linear) await refused(`lssvm() ${k} of three responses holds spectra`, () => pw.exportModel(machine), "TRAINING_DATA_EXPORT", "patworks:io:TrainingDataExport");
    const made = await pw.exportBundle(machine, test, linear ? {} : { allowTrainingData: true });
    passes(`lssvm() ${k} (${c.kernel}) of three responses`, made.files, [`PASS reference.tsv (${test.length} rows)`]);
    near(`lssvm() ${k}: Python predictions equal NumPy's`, asked(made.files["Calibration.py"]).flat(), c.predictions);
    check(`lssvm() ${k}: the report, and each spectrum once`, made.report.svm.containsFittedSpectra === !linear && made.report.numOutputs === 3 && made.report.responseNames.length === 3 && made.files["README.md"].includes("in the order of the responses of the model") && (linear || made.files["Calibration.py"].match(/_CENTERS = /g).length === 1));
    if (k) continue;
    const waits = pw.exportModel(machine, { allowTrainingData: true });
    const { each } = machine.model;
    machine.dispose();
    check("... disposed after the call it is exported, and its engine's objects are free", (await waits).source === made.files["Calibration.py"] && each.every((model) => model.__wbg_ptr === 0));
    await refused("... and refused by the next", () => pw.exportModel(machine, { allowTrainingData: true }), "STALE_HANDLE");
  }
  for (const [name, last] of [["pcr()", pw.pcr({ components: 3 })], ["mlr()", pw.mlr()], ["lssvm()", pw.lssvm({ kernel: "linear" })], ["svr()", pw.svr({ kernel: "linear" })]]) {
    // Steps that learn from all three responses, before it.
    const made = await pw.exportBundle(await pw.pipeline(pw.snv(), pw.osc({ numComponents: 1 }), pw.covSelSelector({ topK: 6 }), last).fit(three), test);
    passes(`snv(), osc() and covSelSelector() before ${name} of three`, made.files, [`PASS reference.tsv (${test.length} rows)`]);
  }
  // An svr() of three is one program of three machines: that of each response alone, in their order.
  for (const [name, last] of [["svr()", pw.svr()], ["svr() of the type nu", pw.svr({ type: "nu", kernel: "polynomial", degree: 2 })]]) {
    const template = pw.pipeline(pw.snv(), last);
    const machine = await template.fit(three);
    await refused(`${name} of three responses holds spectra`, () => pw.exportModel(machine), "TRAINING_DATA_EXPORT", "patworks:io:TrainingDataExport");
    const made = await pw.exportBundle(machine, test, { allowTrainingData: true });
    passes(`${name} of three responses`, made.files, [`PASS reference.tsv (${test.length ?? test.rows} rows)`]);
    const rows = test.rows ? Array.from({ length: test.rows }, (_, i) => Array.from(test.X.subarray(i * test.cols, (i + 1) * test.cols))) : test;
    const of = (source) => call(source, rows.map((r) => ["predict", list(r)])).flatMap((o) => o.value);
    const alone = [];
    for (const response of three.responseNames) alone.push(of((await pw.exportModel(await template.fit(three.response(response)), { allowTrainingData: true })).source));
    close(`... whose outputs are those of the program of each`, of(made.files["Calibration.py"]), alone[0].flatMap((_, i) => alone.map((values) => values[i])), 1e-12, 1e-12);
  }
  await refused("knnRegression() of several, as of one", async () => pw.exportModel(await pw.pipeline(pw.knnRegression()).fit(three)), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");

  const [kept] = n.steps.covSel;
  const chosen = await pw.pipeline(pw.covSelSelector({ topK: kept.topK }), pw.pls({ components: n.steps.components })).fit(three);
  const few = await pw.exportModel(chosen, { calibration: three });
  close("channels that serve all three responses, by covSelSelector(): NumPy", call(few.source, test.map((r) => ["predict", list(r)])).flatMap((o) => o.value), kept.predictions, 1e-10, 1e-10);
  // The steps that learn from all three, before one model of them: NumPy's predictions behind each, and the engine's where there are none.
  const written = async (...steps) => {
    const model = await pw.pipeline(...steps, pw.pls({ components: n.steps.components })).fit(three);
    const { source } = await pw.exportModel(model, { calibration: three });
    const values = call(source, test.map((r) => ["predict", list(r)])).flatMap((o) => o.value ?? [NaN]);
    return { values, own: (await model.predict(dataset(test))).values };
  };
  const sjoblom = { method: "sjoblom", tolerance: 1e-12, maxIterations: 20000 };
  const learned = [
    ...n.steps.filters.map((c) => [c.kind, { opls: pw.oplsFilter, do: pw.directOrthogonalization }[c.kind]?.({ numComponents: 2 }) ?? pw.osc({ numComponents: 2, method: c.kind, ...(c.kind === "sjoblom" ? sjoblom : {}) }), c]),
    ...n.moreSteps.eisc.map((c) => [`eisc() of order ${c.order}, ${c.method}`, pw.eisc({ order: c.order, method: c.method }), c]),
    ...n.moreSteps.foldPLS.map((c) => [`foldPLSSelector() by ${c.method}, ${c.components} components${c.scale ? ", scaled" : ""}`, pw.foldPLSSelector({ method: c.method, supportModel: pw.pls({ components: c.components, scale: c.scale }), ...(c.topK ? { topK: c.topK } : {}) }), c]),
  ];
  for (const [what, step, { kind, predictions }] of learned) near(`three responses behind ${what}: Python predictions equal NumPy's`, (await written(step)).values, predictions, kind === "sjoblom" ? 1e-9 : 1e-10);
  for (const [what, ...steps] of [
    ["snv(), osc(), eisc()", pw.snv(), pw.osc({ numComponents: 1 }), pw.eisc({ order: 1 })],
    ["standardScale(), oplsFilter(), covSelSelector()", pw.standardScale(), pw.oplsFilter(), pw.covSelSelector({ topK: 12 })],
    ["directOrthogonalization(), mcuveSelector()", pw.directOrthogonalization(), pw.mcuveSelector({ topK: 12, numResamples: 12 })],
  ]) {
    const { values, own } = await written(...steps);
    near(`three responses behind ${what}: Python predictions equal the engine's`, values, Array.from(own), 1e-10);
  }
  const direct = await pw.exportModel(await pw.pipeline(pw.pls({ components: 3, algorithm: "simpls" })).fit(three));
  close('three responses by "simpls": NumPy', call(direct.source, test.map((r) => ["predict", list(r)])).flatMap((o) => o.value), n.joint.simpls[0].path[2], 1e-10, 1e-10);
  const lacking = new pw.Dataset({ ...three, Y: three.Y.slice() });
  for (const [i, j] of n.missingReferences) lacking.Y[i * q + j] = NaN;
  const steps = pw.pipeline(pw.standardScale(), pw.pls({ components: n.omitted.length, missingY: "omit" }));
  const some = await steps.fit(lacking);
  const known = await pw.exportModel(some, { calibration: lacking.whereReferences() });
  near("a scaler of all rows, a model of those with every reference: NumPy", call(known.source, test.map((r) => ["predict", list(r)])).flatMap((o) => o.value), n.omitted.at(-1));
  check("... whose limits come from the rows of the model", known.report.domain.calibrationRows === some.trainIds.length - some.numOmittedRows && some.numOmittedRows > 0);
  const all = await pw.exportModel(some, { calibration: lacking }).catch((error) => error);
  check("... and it says so when it is given all", all.code === "NOT_CALIBRATION" && all.message === `The model left out ${some.numOmittedRows} of the ${lacking.rows} rows it was fitted on, for want of a reference value (fitted.omittedIds), and its limits come from the others: give those alone as calibration, data.whereReferences(). (patworks:io:ExportCalibration)`, String(all.message));

  const gaps = test.map((r, i) => r.map((v, j) => ((i + j) % 11 === 0 ? NaN : v)));
  const filled = await pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: 3 })).fit(three);
  const withGaps = await pw.exportBundle(filled, gaps, { calibration: three });
  passes("three responses, spectra with gaps", withGaps.files, [`PASS reference.tsv (${test.length} rows)`, "PASS nonfinite.tsv (3 rows)"]);
  const holed = new pw.Dataset({ ...three, X: three.X.map((v, k) => (k % 97 === 5 ? NaN : v)) });
  const em = await pw.pipeline(pw.pls({ components: 2, missingX: "em" })).fit(holed);
  const completed = await pw.exportModel(em, { calibration: holed });
  near('missingX: "em" is exported as the model it is', call(completed.source, test.map((r) => ["predict", list(r)])).flatMap((o) => o.value), Array.from((await em.predict(dataset(test))).values));
  check("... and says so", completed.report.em.length === 1 && completed.report.em[0].missingX === "em" && completed.report.numOutputs === 3);
  three.X[0] += 1;
  await refused("spectra edited since the fit", () => pw.exportModel(filled), "NOT_CALIBRATION", "patworks:io:ExportCalibration");
  three.X[0] -= 1;
  const waits = pw.exportModel(filled);
  filled.dispose();
  check("a pipeline disposed after the call is exported", (await waits).report.numOutputs === 3);
  await refused("... and refused by the next", () => pw.exportModel(filled), "STALE_HANDLE");
}

console.log("The calls");
{
  const { fitted, cal } = bundles.RawPLS;
  const { source, report } = await pw.exportModel(fitted, { calibration: cal, filename: "beer_model.py", language: "python", allowNonconvergedEM: true });
  check("the report", report.file === "beer_model.py" && report.language === "Python" && report.operation === "predict" && report.numFeaturesIn === 71 && report.numOutputs === 1 && report.alignment === "positional" && report.em.length === 0 && report.svm === null && report.domain.calibrationRows === 50 && report.domain.t2Limit > 0);
  check("exportModel and exportBundle give the same source", source === bundles.RawPLS.files["Calibration.py"]);
  check("the pipeline still predicts", (await fitted.predict(dataset(raw.test, null, raw.axis))).values.length === raw.test.length);
  // The beer example's model, on its 20 test beers.
  const beerFit = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(beer.role("calibration"));
  const test = beer.role("test");
  const bundle = await pw.exportBundle(beerFit, test, { calibration: beer.role("calibration") });
  passes("SNV + PLS(4) on beer", bundle.files, ["PASS reference.tsv (20 rows)"]);
  const out = call(bundle.files["Calibration.py"], [["predict_many", `[${Array.from({ length: 20 }, (_, i) => list(test.X.subarray(i * test.cols, (i + 1) * test.cols))).join(",")}]`]]);
  const rmsep = Math.sqrt(out[0].value.reduce((s, [v], i) => s + (v - test.y[i]) ** 2, 0) / 20);
  check(`RMSEP in Python is 0.7921665930 (${rmsep.toFixed(10)})`, rmsep.toFixed(10) === "0.7921665930");
}

console.log("The file of the exports");
{
  // A fitted pca() as the first export of a page: read at the call, whatever happens after it.
  const fresh = await import("../web/patworks.js?export=scores");
  const cal = fresh.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"))).role("calibration");
  const make = () => fresh.fitSteps([fresh.snv(), fresh.pca({ numComponents: 3 })], cal);
  const [first, second] = [await make(), await make()];
  const alone = await fresh.fitSteps([fresh.msc()], cal);
  const waits = fresh.exportModel(alone);
  const waiting = fresh.exportModel(first, { calibration: cal });
  alone.dispose();
  const X = cal.X.slice();
  first.dispose();
  cal.X.fill(1);
  const { source } = await waiting;
  cal.X.set(X);
  check("steps without a model, disposed and their spectra changed after the first call, give the source of a later one", (await waits).source === (await fresh.exportModel(await fresh.fitSteps([fresh.msc()], cal))).source);
  check("steps that end in pca(), disposed and their spectra changed after the first call, give the source of a later one", source.includes("def transform(") && (await fresh.exportModel(second, { calibration: cal })).source === source);
}
for (const [what, last] of [["lssvm()", (fresh) => fresh.lssvm({ gamma: 5 })], ["svr()", (fresh) => fresh.svr()], ["svmda()", (fresh) => fresh.svmda()]]) {
  // The same of a support vector machine, whose engine objects the export holds.
  const fresh = await import(`../web/patworks.js?export=machine${what}`);
  const cal = fresh.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"))).role("calibration");
  const labelled = new fresh.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v < 11 ? "low" : "high")), className: "extract" });
  const make = () => fresh.pipeline(fresh.snv(), last(fresh)).fit(labelled);
  const [first, second] = [await make(), await make()];
  const { model } = first;
  const waiting = [fresh.exportModel(first, { allowTrainingData: true }), fresh.exportBundle(first, cal.take([0]), { allowTrainingData: true })];
  const X = cal.X.slice();
  first.dispose();
  cal.X.fill(1);
  const [{ source }, { files }] = await Promise.all(waiting);
  cal.X.set(X);
  check(`a pipeline with ${what}, disposed and its spectra changed after the first call, gives the source of a later one`, source.includes(what === "svmda()" ? "def classify(" : "def predict(") && files["Calibration.py"] === source && (await fresh.exportModel(second, { allowTrainingData: true })).source === source);
  check("... and its engine object is free", model.__wbg_ptr === 0);
}
check("web/model-export.js is not among the files that patworks.js starts with", atStart().has("fit-core.js") && !atStart().has("model-export.js"), [...atStart()].join(", "));
{
  // A patworks.js of its own each time: its first export is the one that loads the file.
  let instances = 0;
  const first = async () => {
    const fresh = await import(`../web/patworks.js?export=${instances++}`);
    const cal = fresh.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"))).role("calibration");
    return { fresh, cal, fitted: await fresh.pipeline(fresh.snv(), fresh.pls({ components: 4 })).fit(cal) };
  };
  const text = (promise) => promise.then(JSON.stringify, (error) => `${error.code}: ${error.message}`);
  const { fresh, cal, fitted } = await first();
  const wanted = await text(fresh.exportModel(fitted));
  check("the first call exports", wanted.includes("def predict("), wanted.slice(0, 200));
  check("... the source of any later one", (await text(fresh.exportModel(fitted))) === wanted);
  const probes = cal.take([0, 1]);
  const bundled = await text(fresh.exportBundle(fitted, probes));
  /** The first call of a new patworks.js, with `after` done to what it was given before it goes on. */
  const held = async (call, after) => {
    const its = await first();
    its.probes = its.cal.take([0, 1]);
    const promises = [call(its)].flat().map(text);
    after(its);
    return { its, said: await Promise.all(promises) };
  };
  const model = (its) => its.fresh.exportModel(its.fitted);
  const bundle = (its) => its.fresh.exportBundle(its.fitted, its.probes);
  const spectra = (its) => its.cal.X.fill(1);
  check("spectra of the fit changed after the first call do not reach it", (await held(model, spectra)).said[0] === wanted);
  check("... nor a bundle", (await held(bundle, spectra)).said[0] === bundled);
  // A model without a step reads the spectra themselves; a bundle predicts its probes before it reads them.
  const bare = async (after) => {
    const rows = cal.take(cal.ids.map((_, i) => i));
    const own = await fresh.pipeline(fresh.pls({ components: 3 })).fit(rows);
    const promise = text(fresh.exportBundle(own, probes));
    after(rows);
    return promise;
  };
  const untouched = await bare(() => {});
  check("... nor a later bundle of a model without a step", untouched.includes("def predict(") && (await bare(({ X }) => X.fill(1))) === untouched);
  check("probes changed after the first call do not reach it", (await held(bundle, (its) => its.probes.X.fill(1))).said[0] === bundled);
  check("spectra changed before it are refused", /^NOT_CALIBRATION: The spectra this pipeline was fitted on were changed after the fit/.test((await held((its) => (spectra(its), model(its)), () => {})).said[0]));
  const { its, said } = await held((its) => [model(its), model(its)], (its) => its.fitted.dispose());
  check("a pipeline disposed after the first call is exported, twice too", said.every((words) => words === wanted), said.map((words) => words.slice(0, 100)).join(" | "));
  check("... and is disposed", (await text(its.fitted.predict(its.cal))).startsWith("STALE_HANDLE") && (await text(model(its))) === "STALE_HANDLE: This fitted pipeline was disposed.");
  // A bundle predicts its probes first and needs the model after that: disposed in the turn of the call it is refused, by the first call and by later ones.
  const later = text(fresh.exportBundle(fitted, probes));
  fitted.dispose();
  const words = [(await held(bundle, (its) => its.fitted.dispose())).said[0], await later];
  check("a bundle of a pipeline disposed meanwhile is refused, by the first call as by a later one", words.every((w) => w === "STALE_HANDLE: This fitted pipeline was disposed."), words.map((w) => w.slice(0, 100)).join(" | "));
  // Disposed later than that it is made, whether its file was here at the call or still on its way: as many microtasks after the call, the same answer.
  const imputing = async () => {
    const its = await first();
    return { ...its, fitted: await its.fresh.pipeline(its.fresh.fittedImputerStep(), its.fresh.pls({ components: 2 })).fit(its.cal) };
  };
  const together = (step) => async () => {
    const { fresh, cal } = await first();
    const two = several(cal, Array.from(cal.y).flatMap((v, i) => [v, Math.sin(i)]), ["a", "b"]);
    return { fresh, cal, fitted: await fresh.pipeline(fresh[step](), fresh.pls({ components: 2 })).fit(two) };
  };
  for (const [name, make] of [["SNV + PLS", first], ["a pipeline that starts with an imputer", imputing], ["two responses", together("snv")], ["two responses after an imputer", together("fittedImputerStep")]]) {
    const answers = { first: [], later: [] };
    const whole = [];
    for (const [when, before] of [["first", () => {}], ["later", (its) => its.fresh.exportModel(its.fitted)]]) {
      const waits = [...Array.from({ length: 11 }, (_, turns) => async () => { for (let i = 0; i < turns; i++) await null; }), (its) => its.fitted.predict(its.cal), () => new Promise((go) => setTimeout(go, 0))];
      for (const wait of waits) {
        const its = await make();
        await before(its);
        const said = text(its.fresh.exportBundle(its.fitted, its.cal.take([0, 1])));
        await wait(its);
        const { model } = its.fitted;
        its.fitted.dispose();
        const word = await said;
        answers[when].push(word === "STALE_HANDLE: This fitted pipeline was disposed." ? "refused" : word.includes("def predict(") ? "made" : word);
        if (word.includes("def predict(")) whole.push(word);
        if (model.__wbg_ptr !== 0) answers[when].push("the engine's model was not freed");
      }
    }
    check(`a bundle whose pipeline is disposed after a wait: the first call answers as a later one (${name})`, answers.first.join() === answers.later.join(), `first ${answers.first.join()}; later ${answers.later.join()}`);
    check("... made, the same each time, once the script waited for a timer", answers.first.at(-1) === "made" && answers.first[0] === "refused" && new Set(whole).size === 1, answers.first.join());
  }

  const lost = await without("model-export.js", async (away) => {
    const rows = away.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"))).role("calibration");
    const model = await away.pipeline(away.snv(), away.pls({ components: 2 })).fit(rows);
    const refused = [await saidBy(away.exportModel(model)), await saidBy(away.exportBundle(model, rows.take([0])))];
    const waiting = saidBy(away.exportModel(model));
    const predicts = await saidBy(model.predict(rows));
    model.dispose();
    return { refused: [...refused, await waiting], predicts };
  });
  check("where it does not load that is LOAD_FAILED, for both functions", lost.refused.every((w) => w.startsWith("LOAD_FAILED: The functions that export a model did not load; is the device offline?")), lost.refused.join(" | "));
  check("... and the fitted pipeline does not need it", lost.predicts === "done", lost.predicts);
}

console.log(`\n${failures ? `${failures} of ${count} checks FAILED` : `All ${count} export checks passed.`}`);
process.exit(failures ? 1 : 0);

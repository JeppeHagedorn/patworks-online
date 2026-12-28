#!/usr/bin/env node
// Datasets with several responses (Y, responseNames, responseUnits) through
// the public API.
//
// 1. The dataset: how it is made, what stays with its rows and variables, and
//    what it refuses. The values and refusals of PATworks' own tests of
//    SpectralData (SpectralDataTest: responsesNamesAndUnitsAreAligned,
//    invalidShapesAreRejected, responseKeepsNamedResponsesWithTheirUnits;
//    SpectralDataOperationsTest: referencesSelectRowsWithFiniteResponses,
//    averageCombinesReplicates, stackingMatchesResponsesAndColumnsByName,
//    stackingRejectsDifferentAxesAndUnits), and what average(), row(),
//    withClasses(), stack() and toCSV() make of several, by hand.
// 2. Every export of web/patworks.js on such a dataset. No function may go on
//    with the first response in silence, so each is in one of five lists:
//      SPECTRA   it uses the spectra, the classes or the samples alone: it
//                gives what it gives with one response, to the last bit
//      SEVERAL   it takes several: each response of what it gives is what it
//                gives for that response alone, to the last bit
//      TOGETHER  it learns all of them at once, a model of its own (3.)
//      REFUSES   it needs the references, and says SEVERAL_RESPONSES
//      NO_DATA   it is not given a dataset
//    An export that is in none fails: a new function says here what it does.
//    One of a later family needs no line where the check of its family tries it:
//    model(), step() and called() of family_checks.mjs give it such a dataset.
// 3. A pls() of several responses, through every method of what fit() gives:
//    a) PATworks' own reference cases (tests/ModelsReferenceTest.m on
//       models_reference.json, with its tolerances; the oracle is IKPLS 6.1.2
//       and scikit-learn) and the assertions of PLSModelTest.m;
//    b) textbook PLS2, PMP and TSR in NumPy, to 1e-12
//       (tools/make_responses_reference.py);
//    c) properties: a path holds what a fit with each count predicts, a
//       response given twice is the model of one, rows apart are as together;
//    d) Q and T² with 1, 2, ... components and over the variables
//       (latentDiagnostics(), modelContributions()): the same NumPy, and
//       PATworks' tests with two responses (NativeLatentDiagnosticsTest,
//       ContributionsExpansionTest);
//    e) its latent variables, and what it says of rows against their
//       references (inner relations, influence, Cook's distance, studentized
//       residuals, the outlier table): PATworks' own tests (InnerRelationsDataTest,
//       NativeCooksDistanceTest, OutliersTest, SampleDiagnosticsTest), the same
//       NumPy, and for a response given three times the numbers of one.
//       check_diagnostics.mjs has them for two responses of beer;
//    f) what it says of the variables and of small contents: vip(),
//       selectivityRatio(), vipSelector(), srSelector() and limitOfDetection()
//       against PATworks' cases (ModelSelectionReferenceTest.m) and NumPy.
//    The other functions take such a model, or say that they do not yet.
//    And pcr(), mlr(), lssvm(), knnRegression(), svr() and gaussianProcess(),
//    whose every method, cross-validation and search give of each response what
//    a model of it alone gives, to the last bit (a gaussianProcess() with random
//    starts has other ones for each: check_regression.mjs); the same NumPy to 1e-12, and PATworks' tests with
//    two responses (NativeCooksDistanceTest, NativeMixturesTest, LSSVMTest).
// 4. Rows without a reference, which pls({ missingY: "omit" }) leaves out:
//    PATworks' tests of them (MissingDataTest, MissingDataFitTest), a step
//    before the model that learns from all rows against the same NumPy, and
//    what reads such a model.
// 5. crossValidate() of several, and of rows without a reference: PATworks'
//    test of it, folds, scores and weights against NumPy, every design by a loop
//    of fit() and predict() to the last bit, one response given three times, and
//    the numbers that evaluate() gives of the predictions.
// 6. The contract: what every model, step and route says of several responses,
//    in the words a script reads (check_contract.mjs holds the table).
//
//   node tools/check_responses.mjs
//
// tools/check_one_response.mjs is the other half: one response is as it was.
// Exits non-zero on any failure.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as contract from "../web/contract.js";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const wasm = (name) => readFileSync(`${root}web/pkg/${name}_bg.wasm`);
await pw.load({ module: wasm("patworks_wasm"), extra: wasm("patworks_extra"), more: wasm("patworks_more") });
await pw.loadExtras();

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const errorOf = async (run) => {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
};
/** `run` is refused with this code, and these words where they are given. */
const refused = async (what, run, code, words, id) => {
  const error = await errorOf(run);
  const right = error?.code === code && (words === undefined || error.message === words) && (id === undefined || error.details?.id === id);
  check(what, right, error ? `${error.code ?? error.name}: ${error.message} (${error.details?.id ?? "no id"})` : "it is not refused");
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const list = (values) => Array.from(values, (v) => (Number.isNaN(v) ? "NaN" : v));

// ------------------------------------------------------------ the dataset

console.log("\nA dataset with several responses\n");
{
  const fields = (rows, X = Float64Array.from({ length: rows * 4 }, (_, k) => k + 1)) => ({ name: "small", axis: Float64Array.of(1, 2, 3, 4), axisName: "Variable", axisUnit: "", X, ids: Array.from({ length: rows }, (_, i) => `s${i + 1}`), roles: Array(rows).fill("calibration"), sourceRows: Array.from({ length: rows }, (_, i) => i), source: {} });
  const rowsOf = (d) => list(d.Y);

  // SpectralDataTest
  const one = new pw.Dataset({ ...fields(5), Y: Float64Array.of(1, 2, 3, 4, 5), responseNames: ["API"], responseUnits: ["mg"] });
  check("one column of Y is an ordinary dataset", same(Object.keys(one).slice(-3), Object.keys(new pw.Dataset({ ...fields(5), y: one.y, responseName: "API", responseUnit: "mg" })).slice(-3)) || (one.responseName === "API" && one.responseUnit === "mg" && !Object.hasOwn(one, "Y")));
  check("... whose y, name and unit are those given", same(list(one.y), [1, 2, 3, 4, 5]) && one.responseName === "API" && one.responseUnit === "mg" && one.Y === one.y && same(one.responseNames, ["API"]) && same(one.responseUnits, ["mg"]));
  check("... and called y without a name", new pw.Dataset({ ...fields(5), Y: one.y }).responseName === "y");
  const two = new pw.Dataset({ ...fields(5), Y: Float64Array.from({ length: 10 }, (_, k) => k) });
  check("the names are y1, y2, ... and the units empty when none are given", same(two.responseNames, ["y1", "y2"]) && same(two.responseUnits, ["", ""]));
  check("one unit is that of every response", same(new pw.Dataset({ ...fields(5), Y: two.Y, responseUnits: "%" }).responseUnits, ["%", "%"]));

  const abc = new pw.Dataset({ ...fields(4), Y: Float64Array.of(1, 10, 100, 2, 20, 200, 3, 30, 300, 4, 40, 400), responseNames: ["A", "B", "C"], responseUnits: ["mg", "%", "g/L"] });
  const b = abc.response("B");
  check("response(name) keeps that response with its unit, the spectra and the ids", same(list(b.y), [10, 20, 30, 40]) && b.responseName === "B" && b.responseUnit === "%" && b.X === abc.X && same(b.ids, abc.ids) && same(Object.keys(b).sort(), Object.keys(new pw.Dataset({ ...fields(4), y: b.y, responseName: "B", responseUnit: "%" })).sort()));
  const ca = abc.response([2, 0]);
  check("response([positions]) keeps those in the order given, from 0", same(list(ca.Y), [100, 1, 200, 2, 300, 3, 400, 4]) && same(ca.responseNames, ["C", "A"]) && same(ca.responseUnits, ["g/L", "mg"]));
  check("... and names and positions may be mixed", same(abc.response(["C", 0]).responseNames, ["C", "A"]));
  check("the dataset itself is as before", abc.responseNames.length === 3 && abc.Y.length === 12);
  check("a list of one gives an ordinary dataset", list(abc.response(["C"]).y).join() === "100,200,300,400");
  check("of a dataset with one response its own name gives itself", b.response("B") === b && b.response(0) === b);
  await refused("a name that is not there", () => abc.response("Nope"), "UNKNOWN_RESPONSE", 'No response is called "Nope" (A, B, C).', "patworks:data:UnknownResponse");
  await refused("a position that is not there", () => abc.response(3), "UNKNOWN_RESPONSE", "There is no response 3, counted from 0 (A, B, C).", "patworks:data:UnknownResponse");
  await refused("a position before the first", () => abc.response(-1), "UNKNOWN_RESPONSE");
  await refused("no name", () => abc.response(), "UNKNOWN_RESPONSE");
  await refused("an empty list", () => abc.response([]), "UNKNOWN_RESPONSE");
  await refused("one name twice", () => abc.response(["A", "A"]), "INVALID_OPTION", undefined, "patworks:data:Responses");
  check("a name with an accent is found however the accent is encoded", new pw.Dataset({ ...fields(5), Y: two.Y, responseNames: ["S\u00e4ure", "Fat"] }).response("Sa\u0308ure").responseName === "S\u00e4ure");

  // SpectralDataOperationsTest
  const gaps = new pw.Dataset({ ...fields(4), Y: Float64Array.of(1, NaN, 2, 3, NaN, 4, 5, 6), responseNames: ["a", "b"] });
  check("hasReference(): every response, one by name, one by position", same([gaps.hasReference(), gaps.hasReference("a"), gaps.hasReference(1)], [[false, true, false, true], [true, true, false, true], [false, true, true, true]]));
  check("whereReferences(name) keeps the rows that have that one", same(rowsOf(gaps.whereReferences("b")), [2, 3, "NaN", 4, 5, 6]) && same(gaps.whereReferences("b").ids, ["s2", "s3", "s4"]));
  check("whereReferences() keeps the rows that have all", same(gaps.whereReferences().ids, ["s2", "s4"]) && same(gaps.whereReferences(["b", "a"]).ids, ["s2", "s4"]));
  await refused("hasReference() of an unknown name", () => gaps.hasReference("c"), "UNKNOWN_RESPONSE");
  await refused("hasReference() of an unknown position", () => gaps.hasReference(2), "UNKNOWN_RESPONSE");
  const none = new pw.Dataset({ ...fields(3), y: new Float64Array(3).fill(NaN), responseName: "", responseUnit: "" });
  check("without references no row has one", same(none.hasReference(), [false, false, false]));
  await refused("... and none is left", () => none.whereReferences(), "EMPTY");
  await refused("rows without one of the responses", () => gaps.take([0, 2]).whereReferences(), "EMPTY", 'No row has a reference value of "a" and "b".');
  check("with one response hasReference() and whereReferences() are of that one", same(gaps.response("a").hasReference(), [true, true, false, true]) && same(gaps.response("a").whereReferences().ids, ["s1", "s2", "s4"]));
  check("an infinite value is no reference", same(new pw.Dataset({ ...fields(1), Y: Float64Array.of(Infinity, 1) }).hasReference(), [false]));

  // Refused when it is made
  await refused("values for other rows", () => new pw.Dataset({ ...fields(4), Y: new Float64Array(9), responseNames: ["A", "B", "C"] }), "SHAPE_MISMATCH", "Y has 9 values for 4 rows of 3 responses. It is one Float64Array, row by row.");
  await refused("values for no whole number of responses", () => new pw.Dataset({ ...fields(4), Y: new Float64Array(9) }), "SHAPE_MISMATCH", "Y has 9 values for 4 rows, which is no whole number of responses. It is one Float64Array, row by row.");
  await refused("no value", () => new pw.Dataset({ ...fields(4), Y: new Float64Array(0) }), "SHAPE_MISMATCH");
  await refused("a list of rows", () => new pw.Dataset({ ...fields(4), Y: [[1, 2], [3, 4], [5, 6], [7, 8]], responseNames: ["A", "B"] }), "SHAPE_MISMATCH", "Y has 4 values for 4 rows of 2 responses. It is one Float64Array, row by row.");
  await refused("a list of numbers, whose texts and gaps nobody checked", () => new pw.Dataset({ ...fields(4), Y: [1, 2, 3, 4, 5, 6, 7, 8], responseNames: ["A", "B"] }), "SHAPE_MISMATCH");
  await refused("fewer names than columns", () => new pw.Dataset({ ...fields(4), Y: new Float64Array(8), responseNames: ["A"] }), "SHAPE_MISMATCH");
  const badNames = (responseNames, responseUnits) => () => new pw.Dataset({ ...fields(4), Y: new Float64Array(8), responseNames, responseUnits });
  await refused("one name twice", badNames(["A", "A"]), "INVALID_OPTION", 'responseNames needs 2 different names, and responseUnits a text for each or one for all; got ["A","A"] and ["",""].', "patworks:data:Responses");
  await refused("an empty name", badNames(["A", ""]), "INVALID_OPTION");
  await refused("a name that is no text", badNames(["A", 2]), "INVALID_OPTION");
  await refused("fewer units than names", badNames(["A", "B", "C"].slice(0, 2), ["%", "%", "%"]), "INVALID_OPTION");
  await refused("names without values", () => new pw.Dataset({ ...fields(4), responseNames: ["A", "B"] }), "SHAPE_MISMATCH", "responseNames and responseUnits are of the columns of Y, which is not given. It is one Float64Array, row by row.");
  const TWICE = "Give the reference values once: y for one response, or Y with responseNames for several.";
  await refused("both forms", () => new pw.Dataset({ ...abc, y: new Float64Array(4) }), "SHAPE_MISMATCH", TWICE);
  await refused("both forms, the other way round", () => new pw.Dataset({ ...b, Y: abc.Y, responseNames: abc.responseNames }), "SHAPE_MISMATCH", TWICE);
  await refused("one response with a list of units", () => new pw.Dataset({ ...b, responseUnits: ["%"] }), "SHAPE_MISMATCH", TWICE);

  // Its fields
  for (const key of ["y", "responseName", "responseUnit"]) {
    await refused(`${key} is refused`, () => abc[key], "SEVERAL_RESPONSES", `This dataset has 3 responses ("A", "B", "C"), and ${key} is that of one: choose it with data.response("A").`);
  }
  check("... with the names in details.responses", same((await errorOf(() => abc.y))?.details, { responses: ["A", "B", "C"] }));
  const many = new pw.Dataset({ ...fields(1), Y: new Float64Array(12) });
  check("of twelve names a refusal gives eight", (await errorOf(() => many.y))?.message.includes('has 12 responses ("y1", "y2", "y3", "y4", "y5", "y6", "y7", "y8", …), and'));
  check("Y, responseNames and responseUnits are its own, and y is not among its keys", ["Y", "responseNames", "responseUnits"].every((key) => Object.keys(abc).includes(key)) && !Object.keys(abc).some((key) => ["y", "responseName", "responseUnit"].includes(key)));
  check("nothing of it can be changed", Object.isFrozen(abc) && Object.isFrozen(abc.responseNames) && Object.isFrozen(abc.responseUnits));
  const names = ["A", "B"];
  const own = new pw.Dataset({ ...fields(4), Y: new Float64Array(8), responseNames: names });
  names[0] = "Z";
  check("the names are its own copy", own.responseNames[0] === "A" && !Object.isFrozen(names));
  const again = new pw.Dataset(abc);
  const spread = new pw.Dataset({ ...abc, X: abc.X.map((v) => 2 * v) });
  check("new Dataset(dataset) and { ...dataset, X } keep the responses", same(again.responseNames, abc.responseNames) && again.Y === abc.Y && spread.Y === abc.Y && same(spread.responseUnits, abc.responseUnits));
  check("so do JSON, structuredClone() and its fields in order", same(JSON.parse(JSON.stringify(abc)).responseNames, ["A", "B", "C"]) && same(list(new pw.Dataset(structuredClone({ ...abc })).Y), list(abc.Y)) && same(Object.keys(again), Object.keys(abc)));

  // Its rows and variables
  const study = new pw.Dataset({ ...abc, roles: ["calibration", "test", "calibration", "test"], groups: ["b", "a", "a", "b"], groupName: "Batch", samples: [{ name: "Temperature", values: [22, 20, 21, 23] }] });
  check("take(), select(), role(), where() and sortBy() take the rows of Y along", same([study.take([3, 0]), study.select(["s2", "s1"]), study.role("test"), study.where("Batch", "a"), study.sortBy("Temperature")].map(rowsOf), [[4, 40, 400, 1, 10, 100], [2, 20, 200, 1, 10, 100], [2, 20, 200, 4, 40, 400], [2, 20, 200, 3, 30, 300], [2, 20, 200, 3, 30, 300, 1, 10, 100, 4, 40, 400]]));
  check("a dataset of no rows keeps the names", same(study.take([]).responseNames, ["A", "B", "C"]) && study.take([]).Y.length === 0);
  check("window(), withSamples(), withoutSamples(), withGroups(), join() and assignRoles() leave Y as it is", [study.window(2, 3), study.withSamples([{ name: "pH", values: [4, 5, 6, 7] }]), study.withoutSamples(), study.withGroups("Temperature"), study.join({ columns: [{ name: "id", values: study.ids }, { name: "pH", values: [4, 5, 6, 7] }] }), study.assignRoles({ ids: ["s2"], testIds: [] })].every((d) => d.Y === study.Y && same(d.responseNames, study.responseNames)));
}

console.log("\nIts rows averaged, stacked and written\n");
{
  const small = (X, fields) => new pw.Dataset({ name: "small", axis: Float64Array.from({ length: X[0].length }, (_, k) => 1000 + 100 * k), axisName: "Wavelength", axisUnit: "nm", X: Float64Array.from(X.flat()), ids: X.map((_, i) => `s${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), source: {}, ...fields });
  const table = (d) => [...d.responseNames.map((name, j) => `${name} (${d.responseUnits[j]}): ${list(d.Y.filter((_, k) => k % d.responseNames.length === j)).join(" ")}`)];

  // averageCombinesReplicates, whose response is the first here; the second has none of A
  const scans = small([[1, 2], [3, 4], [10, 20], [11, 12], [30, 40]], { Y: Float64Array.of(1, NaN, NaN, NaN, 5, 2, 3, NaN, 7, 4), responseNames: ["y", "Fat"], responseUnits: ["", "%"], samples: [{ name: "SampleID", values: ["A", "A", "B", "A", "B"] }, { name: "Batch", values: [1, 1, 2, 1, 2] }, { name: "Site", values: Array(5).fill("x") }] });
  const mean = scans.average();
  check("average(): the mean of the values there are, each response by itself; NaN where there is none", same([mean.ids, list(mean.X), table(mean)], [["A", "B"], [5, 6, 20, 30], ["y (): 2 6", "Fat (%): NaN 3"]]), JSON.stringify(table(mean)));
  check("... NumReplicates counts the rows, not the values", same([mean.column("NumReplicates").values, mean.column("Batch").values].map(list), [[3, 2], [1, 2]]));
  const median = scans.average({ statistic: "median" });
  check("... and the median", same([list(median.X), table(median)], [[3, 4, 20, 30], ["y (): 2 6", "Fat (%): NaN 3"]]), JSON.stringify(table(median)));
  const pooled = mean.average({ by: "Site" });
  check("... of what was averaged before", same([list(pooled.X), table(pooled), list(pooled.column("NumReplicates").values)], [[12.5, 18], ["y (): 4", "Fat (%): 3"], [5]]), JSON.stringify(table(pooled)));

  // row(), and the row that a function of withClasses() is given
  const row = scans.row("s3");
  check("row(): references by name in the place of reference", same(row.references, { y: 5, Fat: 2 }) && same(Object.keys(row), ["id", "role", "sourceRow", "spectrum", "references"]) && Number.isNaN(scans.row("s1").references.Fat), JSON.stringify(row));
  await refused("... and its reference is refused, as y is", () => row.reference, "SEVERAL_RESPONSES");
  check("withClasses() gives its function references by name too", same(pw.datasets.withClasses(scans, ({ references, role, position }) => `${role} ${position} ${references.y > 3 && references.Fat > 0}`).classes, ["calibration 0 false", "calibration 1 false", "calibration 2 true", "calibration 3 false", "calibration 4 true"]));
  await refused("... which cannot go on with reference", () => pw.datasets.withClasses(scans, (one) => (one.reference > 3 ? "high" : "low")), "SEVERAL_RESPONSES");
  const alone = scans.response("Fat").row("s3");
  check("with one response both are as they were", same([alone.reference, Object.keys(alone)], [2, ["id", "role", "sourceRow", "reference", "spectrum"]]));

  // stackingMatchesResponsesAndColumnsByName
  const X = [[1, 2, 3, 4, 5], [2, 3, 5, 4, 6], [1, 1, 2, 3, 3], [4, 2, 5, 1, 3], [2, 5, 3, 6, 4], [3, 3, 4, 4, 5]];
  const api = small(X.slice(0, 2), { name: "example", y: Float64Array.of(1.2, 2.1), responseName: "API", responseUnit: "mg", ids: ["S1", "S2"], samples: [{ name: "Batch", values: [1, 2] }] });
  const other = small(X.slice(4), { name: "other", Y: Float64Array.of(7, 8, 9, 10), responseNames: ["Hardness", "API"], responseUnits: ["kp", "mg"], ids: ["S5", "S6"], samples: [{ name: "Coated", values: [true, false] }] });
  const stacked = pw.datasets.stack([api, other]);
  check("stack(): responses matched by name, NaN where a dataset lacks one", same(table(stacked), ["API (mg): 1.2 2.1 8 10", "Hardness (kp): NaN NaN 7 9"]) && same(list(stacked.X), [...X.slice(0, 2), ...X.slice(4)].flat()), JSON.stringify(table(stacked)));
  check("... beside the columns about the rows", same([stacked.ids, list(stacked.column("Batch").values), list(stacked.column("Coated").values)], [["S1", "S2", "S5", "S6"], [1, 2, "NaN", "NaN"], ["NaN", "NaN", 1, 0]]));
  check("... in the order in which they come", same(table(pw.datasets.stack([other, api])), ["Hardness (kp): 7 9 NaN NaN", "API (mg): 8 10 1.2 2.1"]));
  const plain = small([[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]], { name: "plain", y: new Float64Array(2).fill(NaN), responseName: "", responseUnit: "", ids: ["1", "2"] });
  check("... a dataset without references adds no name", same(table(pw.datasets.stack([plain, other])), ["Hardness (kp): NaN NaN 7 9", "API (mg): NaN NaN 8 10"]));
  check("... its values without a name are those of y, as PATworks calls them", same(table(pw.datasets.stack([other, new pw.Dataset({ ...plain, y: Float64Array.of(3, NaN) })])), ["Hardness (kp): 7 9 NaN NaN", "API (mg): 8 10 NaN NaN", "y (): NaN NaN 3 NaN"]));
  const renamed = (more) => new pw.Dataset({ ...other, ids: ["S7", "S8"], name: "later", ...more });
  check("... an empty unit agrees with any, and is filled in", same(table(pw.datasets.stack([renamed({ responseUnits: "" }), other])), ["Hardness (kp): 7 9 7 9", "API (mg): 8 10 8 10"]) && same(pw.datasets.stack([other, renamed({ responseUnits: "" })]).responseUnits, ["kp", "mg"]));
  await refused("two units of one response", () => pw.datasets.stack([api, renamed({ responseUnits: ["kp", "g"] })]), "UNIT_MISMATCH", 'API is in "mg" in example and in "g" in later: bring it to one unit first.', "patworks:data:UnitMismatch");
  await refused("... also where the first of three names none", () => pw.datasets.stack([renamed({ responseUnits: "" }), other, new pw.Dataset({ ...api, responseUnit: "g" })]), "UNIT_MISMATCH", 'API is in "mg" in other and in "g" in example: bring it to one unit first.');
  check("... one dataset by itself", same(table(pw.datasets.stack([other])), table(other)));
  await refused("two datasets of one response each stay as they were: not another name", () => pw.datasets.stack([api, small(X.slice(4), { y: Float64Array.of(1, 2), responseName: "Fat", responseUnit: "" })]), "RESPONSE_MISMATCH");

  // toCSV(), by hand
  const names = new pw.Dataset({ ...other, Y: Float64Array.of(7, NaN, 0.5, 9, -2, Infinity), responseNames: ["Fat", "Class", "API (mg)"], responseUnits: ["% (w/w)", "", ""], samples: [{ name: "Fat", values: [1, 2] }], groups: ["a", "b"], groupName: "Lot" });
  check("toCSV(): a column for each response with its unit, an empty cell for a missing value", same(pw.datasets.toCSV(names, { samples: true }).split("\n"), ["id,role,Fat_1,Lot,Fat [% (w/w)],Class (),API (mg) (),1000,1100,1200,1300,1400", "S5,calibration,1,a,7,,0.5,2,5,3,6,4", "S6,calibration,2,b,9,-2,Infinity,3,3,4,4,5", ""]), pw.datasets.toCSV(names, { samples: true }));
}

console.log("\nIts references read from files\n");
{
  const table = (d) => (d.responseNames.length > 1 ? d.responseNames.map((name, j) => `${name} (${d.responseUnits[j]}): ${list(d.Y.filter((_, k) => k % d.responseNames.length === j)).join(" ")}`) : [`${d.responseName} (${d.responseUnit}): ${list(d.y).join(" ")} (y)`]);
  const { fromCSV, withReferences, toCSV } = pw.datasets;

  // fromCSV(), by hand: decimal commas in one of the columns only, gaps, columns before and after the spectrum
  const text = ["id;role;Fat (%);batch;1000;1100;class;Water [g/kg];pH;Operator", "a;cal;12,5;m1;1;2;ok;;7;Ann", "b;test;NA;m1;3;4;bad;813;6;Bo", "c;cal;;m2;5;6;ok;790;;Ann"].join("\n");
  const read = fromCSV(text, { response: ["Water", "Fat (%)", "pH"], samples: true });
  check("fromCSV({ response: [...] }): the columns named, with or without the unit, in that order", same(table(read), ["Water (g/kg): NaN 813 790", "Fat (%): 12.5 NaN NaN", "pH (): 7 6 NaN"]), JSON.stringify(table(read)));
  check("... and the rest as with one", same([read.ids, read.roles, read.groups, read.classes, read.samples.names, list(read.X), list(read.axis)], [["a", "b", "c"], ["calibration", "test", "calibration"], ["m1", "m1", "m2"], ["ok", "bad", "ok"], ["Operator"], [1, 2, 3, 4, 5, 6], [1000, 1100]]), JSON.stringify([read.groups, read.classes, read.samples.names]));
  check("... its decimal mark is found in any of them", read.source.decimalMark === "," && same(table(fromCSV(text, { response: ["Water", "pH"] })), ["Water (g/kg): NaN 813 790", "pH (): 7 6 NaN"]) && fromCSV(text, { response: ["Water", "pH"] }).source.decimalMark === ".");
  check("a column headed as named is taken before one that is called so but for its unit", same(table(fromCSV("id,Fat (%),Fat,Water,1000,1100\na,1,2,3,4,5\n", { response: ["Water", "Fat"] })), ["Water (): 3", "Fat (): 2"]));
  check("a list of one gives an ordinary dataset", same([table(fromCSV(text, { response: ["Fat"] })), Object.keys(fromCSV(text, { response: ["Fat"] }))], [["Fat (%): 12.5 NaN NaN (y)"], Object.keys(fromCSV(text, { response: "Fat" }))]));
  check("a batch column can be one of them, and is then no batch", same([table(fromCSV("id,lot,Fat,1000,1100\na,1,2,4,5\nb,2,5,4,5\n", { response: ["Fat", "lot"] })), fromCSV("id,lot,Fat,1000,1100\na,1,2,4,5\n", { response: ["Fat", "lot"] }).groups], [["Fat (): 2 5", "lot (): 1 2"], null]));
  await refused("several columns and no name: how to name them", () => fromCSV("id,Fat,Water,1000,1100\na,1,2,4,5\n"), "AMBIGUOUS_RESPONSE", 'Several columns could be the response ("Fat", "Water"); name one with { response: "..." }, or several with { response: ["...", "..."] }.');
  await refused("a name that is not there", () => fromCSV(text, { response: ["Fat", "Protein"] }), "UNKNOWN_COLUMN", 'No column is called "Protein".');
  await refused("an empty list", () => fromCSV(text, { response: [] }), "INVALID_OPTION", "response names no column.");
  await refused("one column twice", () => fromCSV(text, { response: ["Fat", "Fat (%)"] }), "INVALID_OPTION", 'response names the column "Fat (%)" twice.');
  await refused("two columns of one name, in two units", () => fromCSV("id,Fat (%),Fat (g),1000,1100\na,1,2,4,5\n", { response: ["Fat (%)", "Fat (g)"] }), "INVALID_OPTION", 'responseNames needs 2 different names, and responseUnits a text for each or one for all; got ["Fat","Fat"] and ["%","g"].', "patworks:data:Responses");
  await refused("a column of text among them", () => fromCSV(text, { response: ["Fat", "Operator"] }), "INVALID_NUMBER", 'Line 2, column "Operator": "Ann" is not a number. If the column holds class labels, head it "class" (or name it with { classes: "..." }).');
  await refused("a cell with the other decimal mark", () => fromCSV(text.replace(";813;", ";81.3;"), { response: ["Fat", "Water"] }), "MIXED_DECIMALS", 'The numbers use both "," (1 cells) and "." (1 cells) as decimal mark; thousands separators such as 1.234 are not supported. Export the numbers without thousands separators.');
  await refused("one of them as the class column too", () => fromCSV(text, { response: ["Fat", "class"], classes: "class" }), "INVALID_OPTION", '"class" cannot be both the response and the class column: name one column with { response } and another with { classes }.');
  await refused("one of them among the samples too", () => fromCSV(text, { response: ["Fat", "pH"], samples: ["pH"] }), "INVALID_OPTION", '"pH" is named both in samples and as the response; leave it out of samples.');

  // withReferences(), by hand: the rows in another order, one more, both in the place of what the spectra had
  const spectra = new pw.Dataset({ name: "spectra", axis: Float64Array.of(1, 2), axisName: "x", axisUnit: "", X: Float64Array.of(1, 2, 3, 4, 5, 6), Y: Float64Array.of(1, 2, 3, 4, 5, 6), responseNames: ["old", "older"], ids: ["a", "b", "c"], roles: ["calibration", "calibration", "test"], sourceRows: [0, 1, 2], source: {} });
  const lab = "Sample\tprotein (%)\tFat (g/kg)\tLot\tNote\nc\t9,5\t\tL2\tx\nz\t1\t2\tL9\ty\na\tNaN\t31\tL1\tz\nb\t10,25\t28,5\tL1\tw\n";
  const joined = withReferences(spectra, lab, { response: ["Fat", "Protein"], samples: ["Note"], name: "lab.tsv" });
  check("withReferences({ response: [...] }): each row's values, by id, in the order of the list", same(table(joined), ["Fat (g/kg): 31 28.5 NaN", "protein (%): NaN 10.25 9.5"]), JSON.stringify(table(joined)));
  check("... the decimal mark is found in any of them", same(table(withReferences(spectra, lab.replace("28,5", "28"), { response: ["Fat", "Protein"] })), ["Fat (g/kg): 31 28 NaN", "protein (%): NaN 10.25 9.5"]));
  check("... with the batches and the columns of the table, and the rows that nobody asked for", same([joined.groups, joined.samples.columns[0].values, joined.source.references.ignored, joined.source.references.lines, joined.roles], [["L1", "L1", "L2"], ["z", "w", "x"], ["z"], [4, 5, 2], spectra.roles]));
  check("... what the spectra had is gone, also where the table has one response or only classes", same([table(withReferences(spectra, lab, { response: ["Fat"] })), table(withReferences(spectra, "id,class\na,x\nb,y\nc,x\n"))], [["Fat (g/kg): 31 28.5 NaN (y)"], [" (): NaN NaN NaN (y)"]]));
  check("... also on spectra with one response, or none", same(table(withReferences(spectra.response("old"), lab, { response: ["Fat", "Protein"] })), table(joined)) && spectra.responseNames[0] === "old");
  await refused("several columns and no name: how to name them", () => withReferences(spectra, lab, { ignore: ["Note"] }), "AMBIGUOUS_RESPONSE", 'Several columns could be the response ("protein (%)", "Fat (g/kg)"); name one with { response: "..." }, or several with { response: ["...", "..."] }.');
  await refused("a cell that is no number", () => withReferences(spectra, lab.replace("28,5", "low"), { response: ["Protein", "Fat"], name: "lab.tsv" }), "INVALID_NUMBER", 'lab.tsv: Line 5, column "Fat (g/kg)": "low" is not a number. If the column holds class labels, head it "class" (or name it with { classes: "..." }).');
  for (const [what, response] of [["a number among the names", ["Fat", 1]], ["an empty name", ["Fat", " "]]]) await refused(what, () => withReferences(spectra, lab, { response }), "INVALID_OPTION", "response must be a column name (a non-empty string, or a list of them).");
  await refused("an empty list", () => withReferences(spectra, lab, { response: [] }), "INVALID_OPTION", "response names no column.");
  await refused("... and classes stay one column", () => withReferences(spectra, lab, { classes: ["Note"] }), "INVALID_OPTION", "classes must be a column name (a non-empty string).");

  // Each of them is what it is when it is read alone.
  const whole = (d) => JSON.stringify(Object.keys(d).sort().map((key) => [key, ArrayBuffer.isView(d[key]) ? list(d[key]) : d[key]]));
  const alike = (names, load) => names.every((name) => whole(load(names).response(name)) === whole(load(name)));
  check("each response of a file is what it is when that one is named alone", alike(["Water", "Fat", "pH"], (response) => fromCSV(text.replace("12,5", "12"), { response, samples: ["Operator"] })) && alike(["protein", "Fat"], (response) => withReferences(spectra, lab, { response, samples: ["Note"] })));

  // fromTable() has its cases in tools/check_readers.mjs; the workbook of PATworks' ReadTableTest reads alike
  const [csv, xlsx] = ["csv", "xlsx"].map((type) => readFileSync(new URL(`fixtures/xlsx/pw_tidy.${type}`, import.meta.url)));
  const options = { response: ["Moisture", "Day"], responseUnit: ["%", ""], axisName: "Wavelength", axisUnit: "nm" };
  const books = [pw.datasets.fromTable(csv.toString("utf8"), options), await pw.datasets.fromXLSX(new Uint8Array(xlsx), options)];
  check("fromTable() and fromXLSX({ response: [...] }): the same columns of a table and of its workbook", books.every((d) => same(table(d), ["Moisture (%): 2.5 3.1 2.8", "Day (): 1 1 2"]) && same(d.source.responseColumns, ["Moisture", "Day"]) && same(d.samples.names, ["Batch"])), JSON.stringify(books.map(table)));

  // toCSV() and back
  const X = Float64Array.from({ length: 8 }, (_, k) => 1 / (k + 3));
  const odd = new pw.Dataset({ name: "odd", axis: Float64Array.of(900.5, 1000.25), axisName: "x", axisUnit: "", X, Y: Float64Array.of(0.1, NaN, 1e-300, Infinity, -0.3, 2 / 3, NaN, 1, 5, 6, 7, 8, NaN, NaN, NaN, NaN), responseNames: ["Fat", "Class", "API (mg)", "Water, total"], responseUnits: ["% (w/w)", "", "", "g/kg"], ids: ["1", "2", "3", "4"], roles: ["test", "calibration", "calibration", "test"], groups: ["a", "b", "b", "a"], groupName: "Lot", classes: ["x", "y", "x", "x"], className: "kind", samples: [{ name: "Fat", values: [1, 2, 3, 4] }, { name: "Day", values: ["2026-01-31", "2026-02-01", null, "2026-02-02"], type: "time" }], sourceRows: [0, 1, 2, 3], source: {} });
  const back = fromCSV(toCSV(odd, { samples: true }), { response: odd.responseNames, samples: ["Fat_1", "Day"] });
  check("toCSV() -> fromCSV({ response: data.responseNames }): every bit, name and unit", ["Y", "X", "axis"].every((key) => back[key].length === odd[key].length && odd[key].every((v, k) => Object.is(v, back[key][k]))) && same([back.responseNames, back.responseUnits, back.ids, back.roles, back.groups, back.classes, list(back.column("Fat_1").values)], [odd.responseNames, odd.responseUnits, odd.ids, odd.roles, odd.groups, odd.classes, [1, 2, 3, 4]]), toCSV(odd, { samples: true }));
  const pairs = [[["A (x)", "A"], ["", "x"]], [["A", "A (x)"], ["x", ""]], [["A (x)", "A", "B"], ["y", "x", ""]]];
  const read_ = pairs.map(([responseNames, responseUnits]) => {
    const { y, responseName, responseUnit, ...rest } = new pw.Dataset({ ...odd.response("Fat") });
    const d = new pw.Dataset({ ...rest, Y: Float64Array.from({ length: 4 * responseNames.length }, (_, k) => k / 7), responseNames, responseUnits });
    const again = fromCSV(toCSV(d), { response: responseNames });
    return same([again.responseNames, again.responseUnits, list(again.Y)], [responseNames, responseUnits, list(d.Y)]);
  });
  check("... also where the header of one is the name of another", read_.every(Boolean), String(read_));
  // (what does not come back is said: README, "Several responses")
  for (const [what, name] of Object.entries({ "is a number": "12", "begins with a blank": " B", "ends with one": "B " })) {
    const { y, responseName, responseUnit, ...rest } = new pw.Dataset({ ...odd.response("Fat") });
    const d = new pw.Dataset({ ...rest, Y: Float64Array.from({ length: 8 }, (_, k) => k), responseNames: ["A", name] });
    await refused(`... not a name that ${what}, which is refused by name`, () => fromCSV(toCSV(d), { response: d.responseNames }), "UNKNOWN_COLUMN", `No column is called ${JSON.stringify(name)}.`);
  }
}

// ------------------------------------------------------------ the study of the calls

const data = JSON.parse(readFileSync(`${root}tools/fixtures/contract_data.json`, "utf8"));
const n = data.y.length;
const p = data.axis.length;
const NAMES = ["Moisture", "Protein", "Fat"];
const HAS = 'this dataset has 3 ("Moisture", "Protein", "Fat")';
const several = new pw.Dataset({
  name: "several responses", axis: Float64Array.from(data.axis), axisName: "Wavelength", axisUnit: "nm", X: Float64Array.from(data.X.flat()),
  Y: Float64Array.from(data.y.flatMap((v, i) => [v, 2 * v + data.X[i][20], 1 + data.X[i][5]])), responseNames: NAMES, responseUnits: ["%", "%", "g/kg"],
  ids: data.y.map((_, i) => (i < 24 ? `C${i + 1}` : `T${i - 23}`)), roles: data.y.map((_, i) => (i < 24 ? "calibration" : "test")), sourceRows: data.y.map((_, i) => (i < 24 ? i : i - 24)),
  groups: data.y.map((_, i) => `g${Math.floor(i / 6)}`), groupName: "Batch", classes: data.y.map((_, i) => (i % 2 ? "b" : "a")), className: "Kind",
  samples: [{ name: "SampleID", values: data.y.map((_, i) => `S${Math.floor(i / 2) + 1}`) }, { name: "Temperature", values: data.y.map((_, i) => 20 + (i % 7) / 4) }], source: { file: "several.csv" },
});
const { external, pure } = data;
const P = (...steps) => pw.pipeline(...steps);
const pls = P(pw.snv(), pw.pls({ components: 2 }));
const folds = { foldIds: Array.from({ length: 24 }, (_, i) => (i % 4) + 1) };
const splits = [0, 1].map((k) => ({ trainIndices: [...Array(24).keys()].filter((i) => i % 3 !== k), testIndices: [...Array(24).keys()].filter((i) => i % 3 === k) }));

/** The study with three responses, or with the first of them: { cal, test, model }, model a PLS of the first response. */
const givenTo = async (study) => ({ cal: study.role("calibration"), test: study.role("test"), model: await pls.fit(several.response("Moisture").role("calibration")) });
const three = await givenTo(several);
const first = await givenTo(several.response("Moisture"));

// A result as one text: every field in order and every bit, but the fields that hold references.
const REFERENCES = ["y", "responseName", "responseUnit", "Y", "responseNames", "responseUnits"];
const eight = new DataView(new ArrayBuffer(8));
const inWords = (v, seen = []) => {
  if (typeof v === "number") return eight.setFloat64(0, v), Number.isNaN(v) ? "NaN" : eight.getBigUint64(0).toString(16);
  if (typeof v === "function") return "(function)";
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined";
  if (seen.includes(v)) return "(again)";
  if ("__wbg_ptr" in v) return "(engine)";
  if (ArrayBuffer.isView(v)) return `[${Array.from(v, (x) => inWords(Number(x))).join()}]`;
  const entries = v instanceof Map ? [...v] : Object.entries(v);
  return `{${entries.filter(([key]) => !REFERENCES.includes(key) && key !== "seconds").map(([key, x]) => `${key}:${inWords(x, [...seen, v])}`).join()}}`;
};
/** Fitted on the calibration rows, and what it predicts of the test rows. */
const through = async (template, { cal, test }) => {
  const model = await template.fit(cal);
  return { model, predictions: await model.predict(test) };
};

// ------------------------------------------------------------ every export

/** The steps that learn from the spectra, the groups or nothing, each in fitSteps() and before a classifier. */
const HOLDS = ["vipSelector", "srSelector"]; // (they hold a fitted model, which no classifier or fitSteps() takes)
const X_STEPS = {
  msc: () => pw.msc(), standardScale: () => pw.standardScale(), pqn: () => pw.pqn(), vsn: () => pw.vsn({ numCouples: 20, numIterations: 30 }), groupCenterStep: () => pw.groupCenterStep({ unseenGroup: "centroid" }), fittedImputerStep: () => pw.fittedImputerStep(), epo: () => pw.epo({ xExternal: external }),
  glsw: () => pw.glsw({ mode: "grouped" }), spaSelector: () => pw.spaSelector({ numVariables: 6 }), pca: () => pw.pca({ numComponents: 4 }), eisc: () => pw.eisc({ constituentSpectra: pure }), vipSelector: () => pw.vipSelector(first.model, { threshold: 0.5 }), srSelector: () => pw.srSelector(first.model, { threshold: 1e-4 }),
  featureUnion: () => pw.featureUnion([["all", "passthrough"], ["scores", [pw.snv(), pw.pca({ numComponents: 2 })]]]), columnTransformer: () => pw.columnTransformer([["low", pw.snv(), { start: 1050, end: 1150 }]]),
  pcaImputerStep: () => pw.pcaImputerStep(), metadataFunctionStep: () => pw.metadataFunctionStep({ func: "scaleByFactor", metadataFields: { factor: "Temperature" } }),
  loadingSpaceStandardizationStep: () => pw.loadingSpaceStandardizationStep({ xExternal: data.X.slice(0, 9), externalTemperature: data.X.slice(0, 9).map((_, i) => 20 + (i % 3)), externalSampleIDs: data.X.slice(0, 9).map((_, i) => i - (i % 3)) }),
};
const transfer = (name, options = {}) => async ({ cal }) => (await pw[name](options).fit({ primary: cal, secondary: cal })).transform(cal);
const values = (template) => async ({ cal, test }) => (await (await template.fit(cal)).predict(test)).labels;
const plsda = P(pw.snv(), pw.plsda({ components: 2 }));

/** What uses the spectra, the classes or the samples alone, by the name of the export (what is in brackets tells two calls of one apart). */
const SPECTRA = {
  // ---- models that learn no references
  sbc: (s) => through(pw.sbc({ analyteSpectrum: pure[0] }), s),
  plsda: (s) => through(plsda, s),
  simca: (s) => through(P(pw.simca({ components: 2 })), s),
  knn: (s) => through(P(pw.knn({ neighbors: 3 })), s),
  discriminantAnalysis: (s) => through(P(pw.pca({ numComponents: 3 }), pw.discriminantAnalysis()), s),
  "cls (pure spectra)": (s) => through(P(pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" })), s),
  "pacls (pure spectra)": (s) => through(P(pw.pacls({ pureSpectra: pure, component: 0 })), s),
  pca: async ({ cal, test }) => (await pw.pca({ numComponents: 3 }).fit(cal)).transform(test),
  batchMonitor: async ({ cal }) => pw.batchMonitor({ numComponents: 2 }).fit(cal),
  bayesianCLS: ({ cal }) => pw.bayesianCLS(cal.take([0, 1]), pure, { numDraws: 50, numWarmup: 50 }),
  mcr: ({ cal }) => pw.mcr(cal, { numComponents: 2 }),
  bootstrapPCA: ({ cal }) => pw.bootstrapPCA(2, cal, { numBootstraps: 50 }),
  "crossValidate (classifiers)": async ({ cal }) => [await pw.crossValidate(plsda, cal, folds), await pw.crossValidate(plsda, cal, { splits: [0, 1, 2, 3].map((k) => ({ trainIndices: folds.foldIds.flatMap((f, i) => (f === k + 1 ? [] : [i])), testIndices: folds.foldIds.flatMap((f, i) => (f === k + 1 ? [i] : [])) })) }), await pw.crossValidate(P(pw.pca({ numComponents: 3 }), pw.plsda({ components: 2 })), cal, folds), await pw.crossValidate(P(pw.simca({ components: 1 })), cal, folds)],
  plsdaPathSearch: ({ cal }) => pw.plsdaPathSearch([[], [pw.snv()]], [1, 2], cal, folds),
  screenPLSDA: ({ cal }) => pw.screenPLSDA({ scatter: [pw.snv(), null] }, [1, 2], cal, folds),
  "report.classification": async ({ cal, test }) => {
    const { metrics, confusion, checks } = await pw.report.classification(await plsda.fit(cal), cal, test, { crossValidation: await pw.crossValidate(plsda, cal, folds) });
    return { metrics, confusion, checks };
  },
  "evaluate (classes)": async ({ cal, test }) => pw.evaluate(test, await (await plsda.fit(cal)).predict(test)),
  "confusionMatrix, classificationReport": async (s) => [await pw.confusionMatrix(s.test, await values(plsda)(s)), await pw.classificationReport(s.test, await values(plsda)(s))],
  // ---- a model of one response, and rows that have several
  "pipeline (predict)": async ({ cal, test, model }) => [await model.predict(test), await model.predict(test, { onError: "row" }), await model.predictPath(test), await model.transform(test), await model.diagnostics(test), await model.latentDiagnostics(cal, { test })],
  propagateSpectralUncertainty: ({ test, model }) => pw.propagateSpectralUncertainty(model, test, { noiseSD: 0.001, numSimulations: 100 }),
  assessSpectralPrecision: ({ cal, model }) => pw.assessSpectralPrecision(cal, { Material: cal.ids.map(() => "A"), Preparation: cal.ids.map((_, i) => `p${Math.floor(i / 3)}`) }, { model, numSimulations: 0 }),
  // ---- steps
  ...Object.fromEntries(Object.entries(X_STEPS).map(([name, step]) => [`${name} (a step)`, async (s) => [HOLDS.includes(name) ? null : await (await pw.fitSteps([step()], s.cal)).transform(s.test), await through(P(HOLDS.includes(name) ? pw.snv() : step(), pw.plsda({ components: 1 })), s)]])),
  fitSteps: async ({ cal, test }) => (await pw.fitSteps([pw.msc(), pw.standardScale()], cal)).transform(test),
  fitStep: async ({ cal, test }) => (await pw.fitStep(pw.snipBaseline(), cal)).transform(test),
  preprocess: ({ cal }) => pw.preprocess(cal, [pw.snv()]),
  groupCenter: async ({ cal }) => (await pw.groupCenter().fit(cal)).transform(cal),
  fittedImputer: async ({ cal, test }) => (await pw.fittedImputer().fit(cal)).transform(test),
  normalizationReport: ({ cal, test }) => pw.normalizationReport([pw.snv()], test, { fitOn: cal }),
  backgroundFit: async ({ cal, test }) => (await pw.fitStep(pw.backgroundFit({ background: test.take([0]) }), cal)).transform(cal),
  "epo (a dataset as the external spectra)": ({ cal, test }) => through(P(pw.epo({ xExternal: test, numComponents: 1 }), pw.plsda({ components: 1 })), { cal, test }),
  bayesianCLS: ({ cal }) => pw.bayesianCLS(cal, pure, { numDraws: 100, numWarmup: 50, numChains: 1 }),
  // (their references are given by themselves, one for each pair)
  consistencyRegressor: async ({ cal, test }) => (await pw.consistencyRegressor().fitPaired(cal, cal, cal.ids.map((_, i) => i % 5))).predict(test),
  pairedBarlowRegressor: async ({ cal, test }) => (await pw.pairedBarlowRegressor({ epochs: 5 }).fitPaired(cal, cal, cal.ids.map((_, i) => i % 5))).predict(test),
  // ---- spectra and samples
  selectSamples: ({ cal }) => pw.selectSamples(cal, { count: 5, steps: [pw.snv()] }),
  makeSplits: ({ cal }) => pw.makeSplits(cal, { method: "kfold", numFolds: 4 }),
  spaSelect: ({ cal }) => pw.spaSelect(cal, { numVariables: 5 }),
  intervalSteps: ({ cal }) => pw.intervalSteps(cal, { width: 8 }),
  movingBlockSD: ({ cal }) => pw.movingBlockSD(cal),
  interpolateAxis: ({ cal }) => pw.interpolateAxis(cal, { commonXAxis: cal.axis.slice(2, 20) }),
  removeCosmicRays: ({ cal }) => pw.removeCosmicRays(cal, { groups: "Batch" }),
  hampelDespike: ({ cal }) => pw.hampelDespike(cal, { window: 5 }),
  kernelTwoSampleTest: ({ cal, test }) => pw.kernelTwoSampleTest(cal, test, { numPermutations: 19 }),
  spectralDistance: ({ cal, test }) => pw.spectralDistance(cal, test),
  featureSchema: async ({ cal, test }) => (await pw.featureSchema().fit(cal)).transform(test),
  checkMetadataFunction: ({ cal }) => pw.checkMetadataFunction((X) => X, cal),
  metadataFunction: ({ cal }) => pw.metadataFunction({ func: (X) => X }).fit(cal).transform(cal),
  "addOffset, scaleByFactor, subtractReference, divideByReference": ({ cal }) => [pw.addOffset(cal, 0.1), pw.scaleByFactor(cal, 2), pw.subtractReference(cal, cal.X.slice(0, p)), pw.divideByReference(cal, new Float64Array(p).fill(2))],
  // (the calibration rows an export checks itself with are spectra)
  exportModel: ({ cal, model }) => pw.exportModel(model, { filename: "m.py", calibration: cal }),
  exportBundle: ({ cal, test, model }) => pw.exportBundle(model, test, { calibration: cal }),
  curation: async ({ cal }) => (await pw.curation()).excludeSamples(cal.ids[0], { reason: "a bubble" }).apply(cal),
  // ---- instruments
  directStandardization: transfer("directStandardization"),
  "directStandardization (with a model)": async ({ cal, test, model }) => (await pw.directStandardization().fit({ primary: cal, secondary: cal })).withModel(model).predict(test),
  refitTransfer: async ({ cal }) => (await pw.refitTransfer((await pw.directStandardization().fit({ primary: cal, secondary: cal })).describe(), { primary: cal, secondary: cal })).transform(cal),
  piecewiseDirectStandardization: transfer("piecewiseDirectStandardization"),
  spectralSpaceTransform: transfer("spectralSpaceTransform"),
  canonicalCorrelationTransfer: transfer("canonicalCorrelationTransfer"),
  transferOrthogonalProjection: transfer("transferOrthogonalProjection"),
  loadingSpaceStandardization: async ({ cal }) => (await pw.loadingSpaceStandardization({ numComponents: 1, referenceTemperature: 20 }).fit(cal, { sampleIds: cal.ids.map((_, i) => `S${Math.floor(i / 3)}`), temperature: cal.ids.map((_, i) => 20 + 10 * (i % 3)) })).describe(),
  spectralRegistration: async ({ cal }) => (await pw.spectralRegistration().fit(cal)).transform(cal),
  piecewiseSpectralRegistration: async ({ cal }) => {
    const peaks = new pw.Dataset({ ...cal, X: cal.X.map((_, k) => Math.exp(-(((cal.axis[k % p] - 1100) / 30) ** 2)) + Math.exp(-(((cal.axis[k % p] - 1300) / 30) ** 2))) });
    return (await pw.piecewiseSpectralRegistration({ anchorWindows: [[1050, 1150], [1250, 1350]] }).fit(peaks)).transform(peaks);
  },
  interpolateAxisStep: async ({ cal, test }) => (await pw.fitSteps([pw.interpolateAxisStep({ commonXAxis: [1105, 1150, 1210, 1300] })], cal)).transform(test),
  // ---- the dataset, and what gives one
  "Dataset (its samples)": ({ cal }) => [cal.column("Temperature"), cal.groupNames(), cal.withSamples([{ name: "pH", values: cal.ids.map((_, i) => i) }]), cal.window(1050, 1100), cal.sortBy("Temperature"), cal.where("Batch", "g1")],
  "datasets.withClasses": ({ cal }) => [pw.datasets.withClasses(cal, cal.ids.map((_, i) => (i % 3 ? "x" : "y"))), pw.datasets.withClasses(cal, "SampleID")],
  "datasets.withReferences": ({ cal }) => pw.datasets.withReferences(cal, `id,Starch (%)\n${cal.ids.map((id, i) => `${id},${(i * 7) % 5}.5`).join("\n")}`),
};

/** What needs the references, and takes one response here so far (or in PATworks too). */
const REFUSES = {
  // ---- models
  ...Object.fromEntries(Object.entries({ huberPls: () => pw.huberPls({ components: 2 }), sport: () => pw.sport({ views: [[pw.snv()], []], components: [1, 1] }), predictorEnvelope: () => pw.predictorEnvelope({ dimension: 2 }) })
    .map(([name, model]) => [name, ({ cal }) => P(pw.selectFeatures({ features: [2, 9, 17, 30] }), model()).fit(cal)])),
  // ---- steps that learn them
  ...Object.fromEntries(Object.entries({ oplec: () => pw.oplec(), carsSelector: () => pw.carsSelector({ numIterations: 8, numComponents: 2 }), recursivePLSSelector: () => pw.recursivePLSSelector() })
    .map(([name, step]) => [name, ({ cal }) => P(step(), pw.pls({ components: 2 })).fit(cal)])),
  "featureUnion (a branch that learns them)": ({ cal }) => P(pw.featureUnion([["all", "passthrough"], ["picked", pw.carsSelector({ numIterations: 8, numComponents: 2 })]]), pw.pls({ components: 2 })).fit(cal),
  "fitStep (oplec)": ({ cal }) => pw.fitStep(pw.oplec(), cal),
  // ---- routes
  "crossValidate (refitted here)": ({ cal }) => pw.crossValidate(P(pw.huberPls({ components: 2 })), cal, folds),
  "crossValidate (pure spectra, whose score needs them)": ({ cal }) => pw.crossValidate(P(pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" })), cal, folds),
  "permutationTest (refitted here)": ({ cal }) => pw.permutationTest(P(pw.huberPls({ components: 2 })), cal, { numPermutations: 3 }),
  mccvOutlierMap: ({ cal }) => pw.mccvOutlierMap(2, cal, { numResamples: 20 }),
  "consistencyRegressor (its references left out)": ({ cal }) => pw.consistencyRegressor().fitPaired(cal, cal),
  "pairedBarlowRegressor (its references left out)": ({ cal }) => pw.pairedBarlowRegressor({ dimension: 2, numBasis: 5 }).fitPaired(cal, cal),
  domainInvariantPls: ({ cal, test }) => pw.domainInvariantPls({ components: 1 }).fit(cal, test),
  dynamicOrthogonalProjection: ({ cal, test }) => pw.dynamicOrthogonalProjection().fit({ primary: cal, secondary: test }),
  // ---- what a fitted model says of rows with references
  "pipeline (score)": ({ test, model }) => model.score(test),
  "pipeline (predictionDiagnostics)": ({ test, model }) => model.predictionDiagnostics(test),
  "pipeline (sampleDiagnostics)": ({ cal, model }) => model.sampleDiagnostics(cal),
  "pipeline (studentizedResiduals)": ({ cal, model }) => model.studentizedResiduals(cal),
  "pipeline (regressionInfluence)": ({ cal, model }) => model.regressionInfluence(cal),
  "pipeline (cooksDistance)": ({ cal, model }) => model.cooksDistance(cal),
  "pipeline (plsInnerRelations)": ({ cal, model }) => model.plsInnerRelations(cal),
  limitOfDetection: ({ cal, model }) => pw.limitOfDetection(model, cal),
  summarizeWorkflow: ({ cal, model }) => pw.summarizeWorkflow(model, cal),
  biasCorrected: ({ cal, model }) => pw.biasCorrected(model).fit(cal),
  correctBias: ({ cal, model }) => pw.correctBias(model, cal),
  challengeModel: ({ test, model }) => pw.challengeModel(model, test, "offset", [0, 0.01], { limit: 0.5 }),
  // ---- variables and samples chosen by them
  carsSelect: ({ cal }) => pw.carsSelect(cal, { numIterations: 8, numComponents: 2 }),
  recursivePLS: ({ cal }) => pw.recursivePLS(cal),
  nextReferenceSample: ({ cal, test }) => pw.nextReferenceSample(cal, cal, test, test),
  selectAssayBatch: ({ cal, test }) => pw.selectAssayBatch(cal, test, test.ids, { batchSize: 2 }),
};
/** What asks for the references that a fitted model of one response predicts. */
const OF_MODEL = Object.keys(REFUSES).filter((name) => /^(pipeline \(|limitOfDetection|summarizeWorkflow|biasCorrected|correctBias|challengeModel)/.test(name));
/** Predictions of each response of `d`, as a model of several gives them; of one, as a model of one does. */
const guess = (d, by = 1) => ({
  ids: d.ids, values: Float64Array.from(d.ids.flatMap((_, i) => d.responseNames.map((name) => 1 + by * d.X[i * p + 5] + Math.sin(i + 2 * by + NAMES.indexOf(name))))),
  ...(d.responseNames.length > 1 ? { rows: d.rows, cols: d.responseNames.length, responseNames: d.responseNames, responseUnits: d.responseUnits } : {}),
});
/** The same without missing references, which some scores refuse. */
const withReferences = (d, Y) => new pw.Dataset({ ...d, [d.responseNames.length > 1 ? "Y" : "y"]: Y });
const filled = (d) => withReferences(d, d.Y.map((v) => (Number.isNaN(v) ? 2 : v)));
/** ... or with the same references for both scans of a sample. */
const bySample = (d) => withReferences(d, d.Y.map((_, k) => d.Y[k - (Math.floor(k / d.responseNames.length) % 2) * d.responseNames.length]));
/** Of a list by response, the entry of one of them, without its name; of tables with a row for each response, the rows of that one. */
const ofResponse = (list, name) => list.filter(({ response }) => response === name).map(({ response, ...row }) => row);
const rowsFor = (result, name) => Object.fromEntries(Object.entries(result).map(([key, rows]) => [key, Array.isArray(rows) && rows.some((row) => row?.response) ? rows.filter((row) => row.response === name) : rows]));
/** What evaluateMetric() gives of one of the responses: its number in the place of the mean, and alone in every list. */
const ofOutput = (result, name) => Object.fromEntries(Object.entries({ ...result, value: result.perOutput[NAMES.indexOf(name)] }).map(([key, v]) => [key, Array.isArray(v) ? [v[NAMES.indexOf(name)]] : v]));
const named = (d, name) => (d.responseNames.length > 1 ? {} : { responseNames: [name] });

/** The models that learn each response by itself: a call that fits one, behind SNV and on some of the channels. */
const EACH = { pcr: () => pw.pcr({ components: 3 }), mlr: () => pw.mlr(), lssvm: () => pw.lssvm(), knnRegression: () => pw.knnRegression({ neighbors: 3, distanceWeight: "inverse" }), svr: () => pw.svr(), gaussianProcess: () => pw.gaussianProcess({ numRestarts: 0 }) };
const eachOf = (model) => [async ({ cal, test }) => (await P(pw.snv(), pw.selectFeatures({ features: [2, 9, 17, 30] }), model()).fit(filled(cal))).predict(test), (predictions, name) => predictions.response(name)];

/** What takes several: a call (with the name of the response that is looked at), and how to find that one in what it gives (a dataset: its response of that name). */
const SEVERAL = {
  // ---- models of each response by itself
  ...Object.fromEntries(Object.entries(EACH).map(([name, model]) => [name, eachOf(model)])),
  // ---- the dataset
  "Dataset (row)": [({ cal }) => cal.ids.map((id) => cal.row(id)), (rows, name) => rows.map(({ references, spectrum, ...row }) => ({ ...row, reference: references[name], spectrum }))],
  "Dataset (average)": [({ cal }) => cal.average({ by: "SampleID" })],
  "Dataset (average, median)": [({ cal }) => cal.average({ by: "Batch", statistic: "median" })],
  "datasets.stack": [({ cal, test }) => pw.datasets.stack([test, cal])],
  "datasets.toCSV": [({ cal }) => pw.datasets.toCSV(cal, { samples: true }), (text, name) => {
    const [header, ...lines] = text.split("\n").map((line) => line.split(","));
    const others = NAMES.filter((one) => one !== name);
    const kept = header.flatMap((head, j) => (others.some((one) => head.startsWith(one)) ? [] : [j]));
    return [header, ...lines].map((cells) => kept.filter((j) => j < cells.length).map((j) => cells[j]).join(",")).join("\n");
  }],
  "datasets.withClasses (a function of the references)": [({ cal }, name) => pw.datasets.withClasses(cal, (row) => `${(row.references ? row.references[name] : row.reference) > 2}`)],
  // ---- scores
  evaluate: [({ test }) => pw.evaluate(test, guess(test), { by: "group" }), ({ perResponse }, name) => ofResponse(perResponse, name)[0]],
  "evaluate (weights)": [({ test }) => pw.evaluate(filled(test), guess(test), { weights: test.ids.map((_, i) => i % 3) }), ({ perResponse }, name) => ofResponse(perResponse, name)[0]],
  evaluateMetric: [async ({ test }) => pw.evaluateMetric("sep", filled(test), guess(test)), ofOutput],
  rpd: [async ({ test }) => pw.rpd(filled(test), guess(test), { weights: test.ids.map((_, i) => 1 + (i % 2)) }), ofOutput],
  regressionStatistics: [({ cal }, name) => pw.regressionStatistics(bySample(cal), guess(cal), { batches: "Batch", specimenIds: "SampleID", numBootstraps: 20, ...named(cal, name) }), (result, name) => {
    const j = NAMES.indexOf(name);
    return { ...rowsFor(result, name), responses: 1, ...Object.fromEntries(["observed", "predicted", "residuals"].map((key) => [key, result[key].filter((_, k) => k % 3 === j)])) };
  }],
  randomizationTest: [({ cal }) => pw.randomizationTest(filled(cal), guess(cal), guess(cal, 2), { numPermutations: 99 }), ({ perResponse }, name) => ofResponse(perResponse, name)[0]],
  "randomizationTest (all patterns)": [({ cal }) => pw.randomizationTest(filled(cal), guess(cal), guess(cal, 2), { groups: true, loss: "absolute" }), ({ perResponse }, name) => ofResponse(perResponse, name)[0]],
  pairedModelComparison: [({ cal }, name) => pw.pairedModelComparison(cal, guess(cal), guess(cal, 2), { batches: true, specimenIds: "SampleID", numBootstraps: 20, bootstrapUnit: "specimen", weights: cal.ids.map((_, i) => i % 4), ...named(cal, name) }), rowsFor],
  // (That of a model of several, against each of its responses: check_reports.mjs.)
  "report.calibration": [async ({ cal, test }, name) => {
    const { metrics, checks } = await pw.report.calibration(await P(pw.snv(), pw.pls({ components: 2 })).fit(cal.response(name).whereReferences()), cal, test, { response: name });
    return { metrics, checks };
  }, (report) => report],
  // (A run that states no scores: made-up ones, which its predictions do not have, are refused.)
  writeValidationReport: [async ({ cal }) => (await pw.writeValidationReport({ foldIds: cal.ids.map((_, i) => i % 3), scoring: "rmse", predictions: guess(cal) }, cal)).files["predictions.csv"], (text, name) => {
    const [header, ...lines] = text.split("\n").map((line) => line.split(","));
    const own = (head) => !/^(Observed|Predicted)/.test(head) || head.endsWith(String(NAMES.indexOf(name) + 1));
    return [header.filter(own).map((head) => head.replace(/\d$/, "1")), ...lines.map((cells) => cells.filter((_, k) => own(header[k])))].map((cells) => cells.join(",")).join("\n");
  }],
  writeModelReport: [async ({ cal }, name) => (await pw.writeModelReport(await P(pw.snv(), pw.pls({ components: 2 })).fit(filled(cal).response(name)), filled(cal))).metrics, (metrics) => metrics],
  "augmentation.augment": [({ cal }) => pw.augmentation.augment(cal, [pw.augmentation.addNoise({ scale: 0.001, seed: 3 })], { copies: 2 })],
};

/** What learns all the responses at once: a model of several is another than those of each (see "A pls() of several responses", "Cross-validation" and what follows it; those around or beside pls() are in check_wrapped_responses.mjs), and so is a step. */
const TOGETHER = ["osc", "oplsFilter", "directOrthogonalization", "covSelSelector", "covSel", "mcuveSelector", "mcuveSelect", "eisc", "foldPLSSelector", "plsSelectionWorkflow", "selectionStability", "intervalPLSSelector", "screenPLS", "intervalPLSSearch", "multiIntervalPLSSearch", "kernelPls", "locallyWeightedPls", "robustPls", "npls", "pls", "pipeline", "crossValidate", "imputedCrossValidate", "gridSearch", "randomSearch", "plsPathSearch", "nestedValidate", "permutationTest", "recipe", "fitCLS", "fitPACLS", "cls", "pacls", "predictionEnsemble", "splitConformal", "bootstrapPLS", "multiBlockRegressor", "predictionGateway"];

/** Not given a dataset with references: factories of steps and models that need no fit to be known, designs, names, numbers and results of other functions. */
const NO_DATA = `
  PatworksError accuracy balancedAccuracy buildId classificationScore matthewsCorrelation metricDefinition compareChallenges detectionPerformance pairedClassifierComparison
  load loadExtras matlabNumberLabel resolveSplit resolveSteps parameterGrid sampleParameters screeningPlan stepChain stepGrid step openRecipe transferTemplate groupSpellingWarnings
  writePairedModelReport writeSpectralPrecisionReport assessMethodPerformance writeMethodPerformanceReport report.create report.withFigures streamingRx plots.mccvOutliers plots.comparison plots.permutation plots.detectionPerformance plots.residualControlChart plots.designSpace plots.landscape plots.challenge plots.spectralPrecision
  kalmanFilter kalmanModel kalmanStream movingBlockStream residualControlChart variogram scoreEllipse replayReferenceRun multiwayPCA alignMeasurements estimateDetectorNoise fitNetAnalyteSignal applyNetAnalyteSignal
  airpls arpls asls bandNormalize beads blockScale centeredVectorNormalize constantBaseline convertIntensity detrend emsc featureModeScale gaussianSmoother hampel imodpolyBaseline linearBaseline lowessSmoother meanCenter meanFilter medianFilter minMaxScale modifiedSincFilter nonNegative norrisWilliams paretoScale peakNormalize poissonScale psplineSmoother rangeNormalize referenceBaseline rnv rubberband savgol selectFeatures selectRange simcaDerivative snipBaseline snv spectralBandFeatures splineBaseline subsetSNV topHatBaseline vastScale vectorNormalize waveletDenoiser whittaker
  datasets.load datasets.loadStudy datasets.loadCoffee datasets.loadFermentationTrain datasets.loadFermentationTest datasets.loadBjerringGranules datasets.readMAT datasets.fromJSON datasets.fromCSV datasets.fromJCAMP datasets.fromSPC datasets.fromOPUS datasets.fromMRSpectra datasets.fromTable datasets.fromXLSX datasets.importSpectra
  augmentation.addNoise augmentation.baselineShift augmentation.spectrumScale augmentation.scatterShift augmentation.indexShift augmentation.fractionalShift augmentation.gaussianBroadening augmentation.randomState augmentation.seedGlobalRandomState
  ${Object.keys(pw.doe).map((name) => `doe.${name}`).join(" ")}
`.trim().split(/\s+/);

console.log("\nEvery export\n");
{
  const names = (key) => key.replace(/ \(.*/, "").split(", ");
  const listed = new Map();
  for (const [kind, keys] of Object.entries({ SPECTRA: Object.keys(SPECTRA), SEVERAL: Object.keys(SEVERAL), TOGETHER, REFUSES: Object.keys(REFUSES), NO_DATA })) for (const name of keys.flatMap(names)) listed.set(name, [...(listed.get(name) ?? []), kind]);
  const exported = Object.entries(pw).flatMap(([name, value]) => (typeof value === "function" ? [name] : value !== null && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).map((key) => `${name}.${key}`) : []));
  const later = new Set([...Object.entries(contract.STEPS).filter(([, s]) => s.item === "later"), ...Object.entries(contract.MODELS).filter(([, m]) => m.module === "more")].map(([op]) => op.toLowerCase()));
  const familyChecks = readdirSync(`${root}tools`).filter((name) => /^check_\w+\.mjs$/.test(name)).map((name) => readFileSync(`${root}tools/${name}`, "utf8")).filter((text) => text.includes("family_checks.mjs"));
  const called = familyChecks.flatMap((text) => text.split(/\bcalled\(/).slice(1)).map((call) => call.split("{ data")[0]);
  const tried = (name) => later.has(name.toLowerCase()) || called.some((call) => call.includes(`pw.${name}(`));
  const unknown = exported.filter((name) => !listed.has(name) && !tried(name));
  check(`each of the ${exported.length} functions is in a list`, !unknown.length, `not known: ${unknown.join(", ")}. Add each to SPECTRA, SEVERAL, TOGETHER, REFUSES or NO_DATA of this script, with a call on a dataset of several responses.`);
  const gone = [...listed.keys()].filter((name) => !exported.includes(name));
  check("the lists name no function that is not there", !gone.length, gone.join(", "));
}

const other = [];
for (const [name, run] of Object.entries(SPECTRA)) {
  const results = [];
  for (const study of [three, first]) {
    try {
      results.push(inWords(await run(study)));
    } catch (error) {
      results.push(`${error?.code ?? error?.stack}: ${error?.message}`);
      other.push(`${name} with ${study === three ? "three responses" : "one response"}: ${results.at(-1)}`);
    }
  }
  if (results[0] !== results[1] && !other.some((line) => line.startsWith(`${name} with`))) {
    const at = [...results[0]].findIndex((c, i) => c !== results[1][i]);
    other.push(`${name}: ${results.map((text) => text.slice(Math.max(0, at - 60), at + 60)).join("\n             then: ")}`);
  }
}
check(`${Object.keys(SPECTRA).length} calls that use no references give what they give with one response, to the last bit`, !other.length, other.join("\n         "));

{
  // With missing values, which are other rows for each response.
  const lacking = new pw.Dataset({ ...several, Y: several.Y.map((v, k) => (k % 7 === 3 ? NaN : v)) });
  const wrong = [];
  /** All of it, the references too; the fields of a dataset in any order. */
  const full = (v) => (v instanceof pw.Dataset ? inWords([Object.keys(v).sort().map((key) => [key, v[key]]), v.y, v.responseName, v.responseUnit]) : inWords(v));
  for (const [name, [run, pick = (dataset, one) => dataset.response(one)]] of Object.entries(SEVERAL)) {
    const given = (study) => ({ cal: study.role("calibration"), test: study.role("test") });
    for (const one of NAMES) {
      const [got, alone] = [full(pick(await run(given(lacking), one), one)), full(await run(given(lacking.response(one)), one))];
      const at = [...got].findIndex((c, i) => c !== alone[i]);
      if (got !== alone) wrong.push(`${name}, ${one}: ${[got, alone].map((text) => text.slice(Math.max(0, at - 60), at + 60)).join("\n             then: ")}`);
    }
  }
  check(`${Object.keys(SEVERAL).length} calls that take several give of each response what they give of it alone, to the last bit`, !wrong.length, wrong.join("\n         "));
}

{
  // The numbers of PATworks' tests, on data of its form.
  const [mean, root] = [(list_) => list_.reduce((sum, v) => sum + v, 0) / list_.length, Math.sqrt];
  const close = (a, b, tolerance = 1e-12) => a.length === b.length && a.every((v, i) => (Number.isNaN(b[i]) ? Number.isNaN(v) : Math.abs(v - b[i]) <= tolerance));
  const NaN_ = Number.NaN;
  const table = (Y, more = {}) => new pw.Dataset({ name: "test", axis: Float64Array.of(1), axisName: "Variable", axisUnit: "", X: new Float64Array(Y.length), ids: Y.map((_, i) => `s${i + 1}`), roles: Y.map(() => "test"), sourceRows: Y.map((_, i) => i), source: {}, Y: Float64Array.from(Y.flat()), responseNames: Y[0].map((_, j) => ["strength", "moisture"][j]), ...more });
  const predicted = (rows, more = {}) => ({ ids: rows.map((_, i) => `s${i + 1}`), values: Float64Array.from(rows.flat()), rows: rows.length, cols: rows[0].length, responseNames: ["strength", "moisture"], ...more });

  // MetricsTest: weightedMultiresponse, constantTargets, and one row of two responses
  const truth = [[1, 2], [3, 4], [5, 8]];
  const off = [[1, 4], [2, 0], [3, -2]];
  const weights = [1, 2, 1];
  const s = await pw.evaluate(table(truth), predicted(truth.map((row, i) => row.map((v, j) => v + off[i][j]))), { weights });
  check("evaluate(): each metric is the mean of those of the responses (MetricsTest, weightedMultiresponse)", close([s.mse, s.rmse, s.mae, ...s.perResponse.map((r) => r.rmse), ...s.perResponse.map((r) => r.totalWeight)], [4.75, mean([root(4.5), root(5)]), 1.75, root(4.5), root(5), 4, 4]), JSON.stringify(s));
  const byMetric = await pw.evaluateMetric("rmse", table(truth), predicted(truth.map((row, i) => row.map((v, j) => v + off[i][j]))), { weights });
  check("... and evaluateMetric()", close([byMetric.value, ...byMetric.perOutput], [s.rmse, root(4.5), root(5)]), JSON.stringify(byMetric));
  const constant = await pw.evaluate(table([[1, 5], [2, 5], [3, 5]]), predicted([[1, 4], [2, 4], [3, 4]]));
  check("a constant response predicted otherwise has R² 0, and counts in the mean (constantTargets)", close([constant.r2, ...constant.perResponse.map((r) => r.r2)], [0.5, 1, 0]), JSON.stringify(constant.r2));
  const row = [table([[0, 0]]), predicted([[1, 3]])];
  const one = await pw.evaluate(...row);
  const [oneRmse, oneR2] = [await pw.evaluateMetric("rmse", ...row), await pw.evaluateMetric("r2", ...row)];
  check("one row of two responses is one sample: RMSE 2, the mean of 1 and 3, and no R²", close([one.n, one.rmse, one.r2, ...one.perResponse.map((r) => r.rmse), oneRmse.value, oneRmse.sampleCount, ...oneRmse.perOutput, oneR2.value], [1, 2, NaN_, 1, 3, 2, 1, 1, 3, NaN_]), JSON.stringify([one, oneRmse, oneR2]));
  // (PipelineSearchTest, namedMetricPreservesOneRowMultiresponseBatches: the score of one row is the mean of its absolute errors)
  const loose = await pw.evaluateMetric("rmse", [[0, 0]], [[1, 3]]);
  check("... where numbers alone are samples of one response, unless they are said to be a row", loose.sampleCount === 2 && loose.perOutput.length === 1 && close([(await pw.evaluateMetric("rmse", [[0, 0]], [[1, 3]], { vectorAsSamples: false })).value, (await pw.evaluateMetric("rmse", row[0], [[1, 3]])).value], [2, 2]), JSON.stringify(loose));
  const nothing = await pw.evaluate(table([[1, NaN_], [3, 4]]), predicted([[1, 2], [3, 4]]));
  check("a missing reference leaves its response, and so the mean, without a number", close([nothing.rmse, ...nothing.perResponse.map((r) => r.rmse)], [NaN_, 0, NaN_]), JSON.stringify(nothing));

  // RandomizationTestTest: testsEachResponseColumn
  const zeros = Array.from({ length: 4 }, () => [0, 0]);
  const flips = await pw.randomizationTest(table(zeros), predicted(zeros), predicted([1, 2, 3, 4].map((v) => [root(v), 0])));
  check("randomizationTest(): both responses under all 16 patterns, p 2/16 and 1 (testsEachResponseColumn)", close(flips.perResponse.map((r) => r.pValue), [2 / 16, 1]) && flips.exact && flips.perResponse.every((r) => r.null.length === 16) && same(flips.responseNames, ["strength", "moisture"]), JSON.stringify(flips));
  check("... as for rows of numbers, called Response 1 and 2", same((await pw.randomizationTest(zeros, zeros, [1, 2, 3, 4].map((v) => [root(v), 0]))).perResponse.map((r) => [r.response, r.pValue]), [["Response 1", 2 / 16], ["Response 2", 1]]));
  await refused("one row of two responses is one unit, which is too few", () => pw.randomizationTest(...row, row[1]), "TOO_FEW_UNITS", "The test needs two or more independent units; 1 was given. (patworks:metrics:RandomizationUnits)", "patworks:metrics:RandomizationUnits");

  // pairedModelComparisonTest: externalDataMatchByScanAndUseBothPredictions, completeCaseWithNoCommonValues
  const scans = table(zeros, { groups: ["I", "I", "II", "II"], groupName: "Batch", samples: [{ name: "Specimen", values: ["u", "u", "v", "w"] }] });
  const a = predicted([[2, NaN_], [2, 1], [0, 3], [11, 7]]);
  const b = [[1, 1], [1, -2], [2, NaN_], [8, 7]];
  const options = { specimenIds: "Specimen", batches: true, weights: [1, 2, 1, 0], modelNames: ["PLS", "Ridge"] };
  const column = (rows, key) => rows.map((r) => r[key]);
  const paired = await pw.pairedModelComparison(scans, a, predicted(b), options);
  const expected = { appearances: [4, 4], pairs: [3, 1], uniqueSamples: [4, 4], missingPairs: [0, 2], zeroWeightPairs: [1, 1], weightSum: [4, 2], rmseA: [root(3), 1], rmseB: [root(1.75), 2], deltaMAE: [-0.25, 1], deltaBias: [-0.25, -3] };
  const wrong = Object.entries(expected).filter(([key, values_]) => !close(column(paired.summary, key), values_)).map(([key]) => `${key}: ${column(paired.summary, key)}`);
  check("pairedModelComparison(): one row for each response, with its own pairs (externalDataMatchByScanAndUseBothPredictions)", !wrong.length && same(column(paired.summary, "response"), ["strength", "moisture"]), wrong.join("; "));
  check("... specimens and batches response by response", same(column(paired.bySpecimen, "specimenId"), ["u", "v", "w", "u", "v", "w"]) && Number.isNaN(paired.bySpecimen[5].deltaRMSE) && same(column(paired.byBatch, "pairs"), [2, 1, 1, 0]) && !paired.intervals.length, JSON.stringify([paired.bySpecimen, paired.byBatch]));
  const turned = [2, 3, 0, 1];
  const other = await pw.pairedModelComparison(scans, a, predicted(turned.map((i) => b[i]), { ids: turned.map((i) => `s${i + 1}`) }), options);
  check("... and scans in another order are matched by id", same(column(other.appearances.slice(0, 4), "rowB"), [2, 3, 0, 1]) && inWords(other.summary) === inWords(paired.summary), JSON.stringify(column(other.appearances, "rowB")));
  const swapped = { ...predicted(b.map(([left, right]) => [right, left])), responseNames: ["moisture", "strength"] };
  check("... and responses in another order by name", inWords(await pw.pairedModelComparison(scans, a, swapped, options)) === inWords(paired) && inWords(await pw.evaluate(scans, swapped).then((r) => r.perResponse[1])) === inWords(await pw.evaluate(scans, predicted(b)).then((r) => r.perResponse[0])) && inWords(await pw.evaluateMetric("rmse", table(b), swapped).catch(String)) === inWords(await pw.evaluateMetric("rmse", table(b), predicted(b)).catch(String)));
  const single = await pw.pairedModelComparison(scans.take([1]), predicted([[2, 1]], { ids: ["s2"] }), predicted([[1, -2]], { ids: ["s2"] }), { responseNames: ["1", "2"] });
  check("... and one scan of two responses gives a pair of each", close(column(single.summary, "deltaMAE"), [-1, 1]) && same(column(single.summary, "response"), ["1", "2"]), JSON.stringify(single.summary));
  const without = await pw.pairedModelComparison(scans, a, predicted(b.map(([left]) => [left, NaN_])), { ...options, numBootstraps: 31, bootstrapUnit: "batch", seed: 11 });
  check("a response without a common value has no pairs and no limits (completeCaseWithNoCommonValues)", without.summary[1].pairs === 0 && same(column(without.intervals, "metric"), ["DeltaRMSE", "DeltaRMSE", "DeltaMAE", "DeltaMAE", "DeltaBias", "DeltaBias"]) && [1, 3, 5].every((k) => without.intervals[k].validReplicates === 0 && Number.isNaN(without.intervals[k].lower) && Number.isNaN(without.intervals[k].upper)) && [0, 2, 4].every((k) => without.intervals[k].validReplicates === 31), JSON.stringify(without.intervals));
  await refused("names of the responses are as many as these, and distinct", () => pw.pairedModelComparison(scans, a, a, { responseNames: ["x"] }), "INVALID_LABELS", undefined, "patworks:metrics:PairNames");

  // One beside several, and others
  const three_ = '3 responses ("Moisture", "Protein", "Fat")';
  const [of3, of1] = [guess(several), guess(several.response("Fat"))];
  const alone = several.response("Fat");
  await refused("predictions of one response beside several", () => pw.evaluate(several, of1), "SEVERAL_RESPONSES", `data has ${three_}, and predictions only one: choose the one that is meant, as in data.response("Moisture").`);
  await refused("... and of several beside one", () => pw.evaluate(alone, of3), "SEVERAL_RESPONSES", `predictions has ${three_}, and data only "Fat": choose it with predictions.response("Fat").`);
  await refused("... of a model that learned none of them", async () => pw.evaluate(three.test, await (await P(pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" })).fit(three.cal)).predict(three.test)), "SEVERAL_RESPONSES", `data has ${three_}, and predictions only one: choose the one that is meant, as in data.response("Moisture").`);
  for (const [name, run] of Object.entries({ evaluateMetric: (d, g) => pw.evaluateMetric("rmse", d, g), regressionStatistics: pw.regressionStatistics })) {
    await refused(`${name}(): one beside several`, () => run(several, of1), "SEVERAL_RESPONSES", `reference has ${three_}, and predicted only one: choose the one that is meant, as in reference.response("Moisture").`);
    await refused("... and several beside one", () => run(alone, of3), "SEVERAL_RESPONSES", `predicted has ${three_}, and reference only "Fat": choose it with predicted.response("Fat").`);
  }
  await refused("randomizationTest(): one beside several", () => pw.randomizationTest(several, of3, of1), "SEVERAL_RESPONSES", `reference has ${three_}, and predictionsB only one: choose the one that is meant, as in reference.response("Moisture").`);
  await refused("pairedModelComparison(): one beside several", () => pw.pairedModelComparison(several, of3, of1), "SEVERAL_RESPONSES", `dataset has ${three_}, and b only one: choose the one that is meant, as in dataset.response("Moisture").`);
  // ... which it is, where the one says its name
  const ofFat = { ...of1, responseName: "Fat" };
  const calls = {
    data: [() => pw.evaluate(several, ofFat), "predictions"], reference: [() => pw.regressionStatistics(several, ofFat), "predicted"], "reference ": [() => pw.rpd(several, ofFat), "predicted"],
    "reference  ": [() => pw.randomizationTest(several, of3, ofFat), "predictionsB"], dataset: [() => pw.pairedModelComparison(several, of3, ofFat), "b"],
  };
  const unnamed = [];
  for (const [what, [run, other_]] of Object.entries(calls)) {
    const { message } = (await errorOf(run)) ?? {};
    if (message !== `${what.trim()} has ${three_}, and ${other_} only "Fat": choose it with ${what.trim()}.response("Fat").`) unnamed.push(message);
  }
  check("predictions that say which response they are of: the refusal names that one", !unnamed.length, unnamed.join("; "));
  await refused("... and where the data do not have it, none", () => pw.evaluate(several, { ...of1, responseName: "Water" }), "SEVERAL_RESPONSES", `data has ${three_}, and predictions only "Water": if it has another name there, choose it with data.response(name).`);
  await refused("predictions of a response that the data do not have", () => pw.evaluate(several, { ...of3, responseNames: ["Moisture", "Starch", "Fat"] }), "UNKNOWN_RESPONSE", "No response is called \"Starch\" (Moisture, Protein, Fat).");
  await refused("values without the names of their responses", () => pw.evaluate(several, { ids: of3.ids, values: of3.values }), "SHAPE_MISMATCH", "The predictions have 108 values for 36 ids. Those of several responses have their responseNames, and values row by row.");
}

/** The refusals the contract words, with the function that takes one response in front: every model and step, and these routes. The others are those of the dataset's own y. */
const WORDED = ["crossValidate", "permutationTest"];
const learners = [...Object.entries(contract.STEPS), ...Object.entries(contract.MODELS)].map(([op]) => (op === "pls1" ? "pls" : op.toLowerCase()));
const wrong = [];
const ofFat = { ...three, model: await P(pw.snv(), pw.pls({ components: 2 })).fit(three.cal.response("Fat")) };
for (const [name, run] of Object.entries(REFUSES)) {
  if (OF_MODEL.includes(name)) {
    // (the one to choose is the model's, not the first)
    const error = await errorOf(() => run(ofFat));
    if (error?.code !== "SEVERAL_RESPONSES" || !/^(data|calibration) has 3 responses \("Moisture", "Protein", "Fat"\), and the model predicts only "Fat": choose it with \1\.response\("Fat"\)\.$/.test(error.message)) wrong.push(`${name}: ${error ? `${error.code ?? error.name}: ${error.message}` : "it runs"}`);
    const fine = await errorOf(() => run(first));
    if (fine) wrong.push(`${name} with one response: ${fine.code ?? fine.name}: ${fine.message}`);
    continue;
  }
  const error = await errorOf(() => run(three));
  if (name === "nextReferenceSample") {
    // (its arguments are lists, datasets or predictions)
    if (error?.message !== 'yCal has 3 responses ("Moisture", "Protein", "Fat"), and this function takes only one: choose the one that is meant, as in yCal.response("Moisture").' || (await errorOf(() => run(first)))) wrong.push(`${name}: ${error?.message ?? "it runs"}`);
    continue;
  }
  const worded = (WORDED.includes(name.replace(/ \((splits|refitted here|pure spectra.*)\)$/, "")) || learners.includes(name.replace(/ \(.*/, "").toLowerCase()));
  if (worded !== (/^\w+\(/.test(error?.message))) wrong.push(`${name}: ${worded ? "the contract words this one" : "expected the words of the dataset"}: ${error?.message}`);
  if (error?.code !== "SEVERAL_RESPONSES" || !/^(This|[a-z]\w+\((\{ algorithm: "\w+" \}\), unlike pls\(\),|\)) (takes|works with) one response( so far)?, and this|cls\(\) with given spectra predicts one value of a spectrum, and this) dataset has 3 .*data\.response\("Moisture"\)/.test(error.message)) wrong.push(`${name}: ${error ? `${error.code ?? error.name}: ${error.message}` : "it runs"}`);
  const fine = await errorOf(() => run(first));
  if (fine) wrong.push(`${name} with one response: ${fine.code ?? fine.name}: ${fine.message}`);
}
check(`${Object.keys(REFUSES).length} calls that need the references say SEVERAL_RESPONSES, and run with one response; ${OF_MODEL.length} name the one that their model predicts`, !wrong.length && OF_MODEL.length === 12, wrong.join("\n         "));

{
  // Others that meet the predictions, or a dataset, of several where they read one value for each row
  const three_ = '3 responses ("Moisture", "Protein", "Fat")';
  const { cal, test, model } = ofFat;
  const [fatCal, fatTest] = [cal, test].map((d) => d.response("Fat"));
  const says = (what, name = "Fat") => `${what} has ${three_}, and the model predicts only "${name}": choose it with ${what}.response("${name}").`;
  const of3 = await (await P(pw.snv(), pw.pls({ components: 2 })).fit(cal)).predict(test);
  await refused("correctBias(): given predictions of several", () => pw.correctBias(model, fatTest, { input: "predictions", predictions: of3 }), "SEVERAL_RESPONSES", says("predictions"));
  const corrected = (await pw.correctBias(model, fatTest)).model;
  await refused("... and score() of what it gives", () => corrected.score(test), "SEVERAL_RESPONSES", says("data"));
  await refused("splitConformal(): score()", async () => (await pw.splitConformal(P(pw.pls({ components: 1 }))).fit(fatCal)).score(test), "SEVERAL_RESPONSES", says("data"));
  await refused("kernelPls(): sampleDiagnostics()", async () => (await P(pw.kernelPls({ components: 2 })).fit(fatCal)).sampleDiagnostics(cal), "SEVERAL_RESPONSES", says("data"));
  const cv = await pw.crossValidate(P(pw.snv(), pw.pls({ components: 2 })), cal, folds);
  const cvOfFat = await pw.crossValidate(P(pw.snv(), pw.pls({ components: 2 })), fatCal, folds);
  await refused("limitOfDetection(): cvPredictions of several", () => pw.limitOfDetection(model, fatCal, { cvPredictions: cv.predictions }), "SEVERAL_RESPONSES", says("cvPredictions"));
  await refused("... also without their names", () => pw.limitOfDetection(model, fatCal, { cvPredictions: { ids: cv.predictions.ids, values: cv.predictions.values, cols: 3 } }), "SHAPE_MISMATCH", undefined, "patworks:metrics:LODCVPredictions");
  const [lod, lodByHand] = await Promise.all([cv.predictions.response("Fat"), Array.from(cv.predictions.values).filter((_, k) => k % 3 === 2)].map((cvPredictions) => pw.limitOfDetection(model, fatCal, { cvPredictions })));
  check("... and of one of them they are read row by row", Number.isFinite(lod.lodMin) && lod.lodMin === lodByHand.lodMin && lod.responseVariance === lodByHand.responseVariance, `${lod.lodMin} ${lodByHand.lodMin}`);
  await refused("... a test set of several", () => pw.limitOfDetection(model, fatCal, { test }), "SEVERAL_RESPONSES", says("test"));
  await refused("summarizeWorkflow(): a test set of several", () => pw.summarizeWorkflow(model, fatCal, { test }), "SEVERAL_RESPONSES", says("test"));
  await refused("... a cross-validation of several", () => pw.summarizeWorkflow(model, fatCal, { crossValidation: cv }), "SEVERAL_RESPONSES", `crossValidation is of ${three_}, its scores the means over them, and the model predicts only "Fat": give the crossValidate() of the data it was fitted on.`);
  check("... and that of the one response is taken", (await pw.summarizeWorkflow(model, fatCal, { crossValidation: cvOfFat })).summary.performance.crossValidation.rmse > 0);
  const classes = await Promise.all([three, first].map(async (study) => pw.summarizeWorkflow(await plsda.fit(study.cal), study.cal, { test: study.test, responseUnits: "" })));
  check("... a classifier's summary needs none of the references", inWords(classes[0]) === inWords(classes[1]) && (await pw.summarizeWorkflow(await plsda.fit(three.cal), three.cal)).summary.data.responseUnits === "");
  await refused("a function that takes one number for each row", () => pw.nextReferenceSample(fatCal, fatCal, test, of3), "SEVERAL_RESPONSES", `predictedPool has ${three_}, and this function takes only one: choose the one that is meant, as in predictedPool.response("Moisture").`);
  await refused("pairedModelComparison(): cross-validations of several beside data of one", () => pw.pairedModelComparison(fatCal, cv, cv), "SEVERAL_RESPONSES", `a.predictions has ${three_}, and dataset only "Fat": choose it with a.predictions.response("Fat").`);

  // outOfFold holds the numbers alone, row by row
  const flat = [cv.outOfFold[0], cv.outOfFold[1]];
  await refused("randomizationTest(): the numbers of several in one list", () => pw.randomizationTest(cal, ...flat), "SHAPE_MISMATCH", "predictionsA has 72 values in one list, as many as 24 rows of 3 responses: if it holds them row by row, give { values, rows: 24, cols: 3 }.");
  const shaped = await pw.randomizationTest(cal, ...flat.map((values) => ({ values, rows: 24, cols: 3 })), { numPermutations: 99 });
  const byName = await pw.randomizationTest(cal, { ...cv.predictions, values: flat[0] }, { ...cv.predictions, values: flat[1] }, { numPermutations: 99 });
  check("... as rows and columns they are those of their names", inWords(shaped) === inWords(byName) && same(shaped.responseNames, NAMES));
}

{
  // fitCLS() and fitPACLS(): the responses of a dataset are the concentrations of the components
  const spectra = three.cal;
  const { rows, Y } = spectra;
  const concentrations = { X: Y, rows, cols: 3 };
  const turned = (d) => d.response(["Fat", "Moisture", "Protein"]);
  const wrong = [];
  for (const [name, fit, options] of [["fitCLS", pw.fitCLS, { algorithm: "ls" }], ["fitPACLS", pw.fitPACLS, { numResidualComponents: 1 }]]) {
    const [ofData, ofMatrix] = [await fit(spectra, undefined, options), await fit(spectra, concentrations, options)];
    if (!same(ofData.responseNames, NAMES) || "responseNames" in ofMatrix) wrong.push(`${name}: the names ${ofData.responseNames}, ${ofMatrix.responseNames}`);
    const without = ({ responseNames, ...rest }) => inWords(rest);
    if (without(ofData) !== without(ofMatrix)) wrong.push(`${name}: another model than of the matrix`);
    const test = three.test;
    const reference = { X: test.Y, rows: test.rows, cols: 3 };
    if ((await ofData.score(test)) !== (await ofMatrix.score(test, reference)) || (await ofData.score(turned(test))) !== (await ofData.score(test)) || (await ofMatrix.score(test)) !== (await ofData.score(test))) wrong.push(`${name}: score()`);
    if (inWords(await ofData.diagnostics(turned(test))) !== inWords(await ofMatrix.diagnostics(test, reference))) wrong.push(`${name}: diagnostics()`);
    const one = await errorOf(() => ofData.score(test.response("Fat")));
    if (one?.code !== "UNKNOWN_RESPONSE") wrong.push(`${name}: a dataset of one of them: ${one?.message ?? "it runs"}`);
    // (a model of one of them says how to choose it, not only that the sizes differ)
    const single = await fit(spectra.response("Fat"), undefined, options);
    for (const route of ["score", "diagnostics"]) {
      const chosen = await errorOf(() => single[route](test));
      if (chosen?.code !== "SEVERAL_RESPONSES" || !chosen.message.includes("data.response(")) wrong.push(`${name}: ${route}() of a model of one, given three: ${chosen?.message ?? "it runs"}`);
    }
    const lacking = new pw.Dataset({ ...spectra, Y: Y.map((v, k) => (k === 7 ? NaN : v)) });
    const missing = await errorOf(() => fit(lacking, undefined, options));
    if (missing?.code !== "NON_FINITE" || !same(missing.details.ids, [spectra.ids[2]])) wrong.push(`${name}: a missing value: ${missing?.message ?? "it runs"}`);
  }
  check("fitCLS() and fitPACLS() take the responses as concentrations: as of their matrix, to the last bit, and score by name", !wrong.length, wrong.join("\n         "));
}

{
  // An explanation of a model of several is of the response asked for, scored against its own references, wherever the dataset has it.
  const model = await P(pw.pls({ components: 3 })).fit(three.cal);
  const options = { response: NAMES.indexOf("Protein"), numRepeats: 2 };
  const own = await pw.permutationImportance(model, three.cal, options);
  const given = await pw.permutationImportance(model, three.cal, { ...options, reference: three.cal.response("Protein").y });
  const turned = await pw.permutationImportance(model, three.cal.response(["Fat", "Protein", "Moisture"]), options);
  check("permutationImportance() of one response of several: its own references, by name", own.responseName === "Protein" && own.baselineScore > 0 && inWords(own) === inWords(given) && inWords(own) === inWords(turned), `${own.responseName}: ${own.baselineScore}, ${given.baselineScore}, ${turned.baselineScore}`);
  const [none, lacking] = [await errorOf(() => pw.permutationImportance(model, three.cal)), await errorOf(() => pw.permutationImportance(model, three.cal.response(["Fat", "Moisture"]), options))];
  check("... which one must be said, and the dataset must have it", none?.code === "INVALID_OPTION" && /3 responses: say which one/.test(none.message) && lacking?.code === "UNKNOWN_RESPONSE", `${none?.message} | ${lacking?.message}`);
  model.dispose();
}

{
  const labels = async (template) => {
    const { model, predictions } = await through(template, three);
    return [model.responseName, model.responseUnit, predictions.responseName, predictions.responseUnit];
  };
  const unnamed = [await labels(pw.sbc({ analyteSpectrum: pure[0] })), await labels(P(pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" })))];
  check("a model that learned none of several responses predicts none by name", unnamed.flat().every((text) => text === ""), JSON.stringify(unnamed));
  const { responseName, responseUnit } = await three.model.predict(three.test);
  check("a model fitted on one of them predicts that one, whatever the rows have", responseName === "Moisture" && responseUnit === "%", `${responseName} ${responseUnit}`);
  const joined = SPECTRA["datasets.withReferences"](three);
  check("datasets.withReferences() puts its one response in the place of all", same([joined.responseName, joined.responseUnit, Object.hasOwn(joined, "Y"), joined.y.length], ["Starch", "%", false, 24]), JSON.stringify(Object.keys(joined)));
  const kept = (await pw.fitSteps([pw.msc()], three.cal)).transform(three.test);
  check("steps leave the responses with their rows", same(list((await kept).Y), list(three.test.Y)) && same((await kept).responseNames, NAMES));
}

// ------------------------------------------------------------ a pls() of several responses

console.log("\nA pls() of several responses\n");
/** A dataset of the rows `X` with the references `Y` (lists of rows; one column: y). */
const matrixData = (X, Y, more = {}) => {
  const names = Y[0].map((_, j) => `y${j + 1}`);
  const references = names.length > 1 ? { Y: Float64Array.from(Y.flat()), responseNames: names } : { y: Float64Array.from(Y.flat()) };
  return new pw.Dataset({ name: "test", axis: Float64Array.from(X[0], (_, j) => j + 1), axisName: "Variable", axisUnit: "", X: Float64Array.from(X.flat()), ids: X.map((_, i) => `s${i + 1}`), roles: X.map(() => "test"), sourceRows: X.map((_, i) => i), source: {}, ...references, ...more });
};
/** MATLAB's verifyEqual(actual, expected, AbsTol, RelTol): one of them holds for each value. The largest difference is kept in `worst`. */
const within = (actual, expected, abs, rel = 0, worst = {}) => {
  const [a, b] = [Array.from(actual), [expected].flat(Infinity)];
  worst.difference = Math.max(worst.difference ?? 0, ...a.map((v, i) => Math.abs(v - b[i]) || 0));
  return a.length === b.length && a.every((v, i) => (b[i] === null || Number.isNaN(b[i]) ? Number.isNaN(v) : Math.abs(v - b[i]) <= Math.max(abs, rel * Math.abs(b[i]))));
};
const meanOf = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const fitted = (options, d, ...before) => P(...before, pw.pls(options)).fit(d);
{
  // ModelsReferenceTest.m on every regression case of models_reference.json. What it has beside these (loadings, rotations, Y scores) is not told here; pls2_reference.rs checks it.
  const { cases } = JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/pls2_patworks_reference.json`, "utf8"));
  const wrong = [];
  const worst = {};
  for (const c of cases) {
    const tolerances = c.dtype === "single" ? [3e-5, 3e-5] : [2e-10, 2e-9]; // (the engine is double throughout)
    const [cal, test] = [matrixData(c.Xtrain, c.Ytrain.map((v) => [v].flat())), matrixData(c.Xtest, c.Ytest.map((v) => [v].flat()))];
    const q = cal.responseNames.length;
    const model = await fitted({ components: c.numComponents, scale: c.scale, algorithm: `ikpls${c.algorithm}` }, cal);
    const near = (what, actual, expected) => {
      if (!within(actual, expected, ...tolerances, c.dtype === "single" ? {} : worst)) wrong.push(`${c.name}, ${what}: ${list(actual).slice(0, 6)}`);
    };
    const coef = c.coef.map((v) => [v].flat());
    near("Coef", model.coef, coef);
    near("Intercept", [model.intercept].map((v) => (typeof v === "number" ? [v] : Array.from(v))).flat(), [c.intercept].flat(Infinity).map((mean, j) => mean - coef[j].reduce((sum, b, k) => sum + b * [c.xMean].flat(Infinity)[k], 0)));
    near("XMean", model.xMean, c.xMean);
    near("ExplainedXVarianceRatio", model.explainedX, c.explainedX);
    near("ExplainedYVarianceRatio", model.explainedY, c.explainedY);
    near("predict(Xtest)", (await model.predict(test)).values, c.prediction);
    near("predictAllComponents(Xtest)", (await model.predictPath(test)).values.flatMap((v) => Array.from(v)), c.allPredictions);
    // The sign of a component is free: that of the expected scores of the calibration rows is taken, as in the test that of the weights.
    const [own, scores] = [(await model.transform(cal)).scores, (await model.transform(test)).scores];
    const A = c.numComponents;
    const signs = Array.from({ length: A }, (_, a) => (c.trainXScores.reduce((sum, row, i) => sum + [row].flat()[a] * own[i * A + a], 0) < 0 ? -1 : 1));
    near("transform(Xtrain)", own.map((v, k) => v * signs[k % A]), c.trainXScores);
    near("transform(Xtest)", scores.map((v, k) => v * signs[k % A]), c.testXScores);
    near("score(Xtrain, Ytrain)", [await model.score(cal)], [c.score]);
    near("score(.., SampleWeights)", [await model.score(cal, { sampleWeights: c.scoreWeights })], [c.weightedScore]);
    const says = c.maxStableComponents === A ? 0 : 1;
    if (model.maxStableComponents !== c.maxStableComponents || model.warnings.length !== says || (q > 1) !== Array.isArray(model.responseNames)) wrong.push(`${c.name}: ${model.maxStableComponents} stable components, ${JSON.stringify(model.warnings)}`);
    model.dispose();
  }
  check(`${cases.length} cases of PATworks' models_reference.json, ${cases.filter((c) => c.Ytrain[0].length > 1).length} of several responses, with the tolerances of ModelsReferenceTest.m (largest difference ${worst.difference.toExponential(1)})`, cases.length === 17 && !wrong.length, wrong.join("\n         "));
}
{
  // PLSModelTest.m, with its data and tolerances
  const corners = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const exact = corners.map(([a, b]) => [2 * a + 3, -4 * b + 7]);
  const regression = [[-2, -1], [-1, 1], [0, -2], [1, 2], [2, -1], [3, 1]];
  const plane = matrixData(regression, regression.map(([a, b]) => [2 * a - b + 3, -a + 3 * b + 7]));
  for (const algorithm of ["ikpls1", "ikpls2"]) {
    const model = await fitted({ components: 2, algorithm }, matrixData(corners, exact));
    check(`fitsMultipleResponses, ${algorithm}`, within((await model.predict(matrixData(corners, exact))).values, exact, 1e-11) && within(model.coef, [2, 0, 0, -4], 1e-11) && within(model.intercept, [3, 7], 1e-11) && model.steps[0].algorithm === (algorithm === "ikpls1" ? undefined : algorithm), JSON.stringify([list(model.coef), list(model.intercept)]));
    if (algorithm === "ikpls1") check("... whose components explain all of both blocks (scoreTransformsAndInverseUseBothBlocks)", within([model.explainedX, model.explainedY].map((v) => v.reduce((sum, share) => sum + share, 0)), [1, 1], 1e-12), JSON.stringify([list(model.explainedX), list(model.explainedY)]));
  }
  const [all, one] = [await fitted({ components: 2 }, plane), await fitted({ components: 1 }, plane)];
  const path = await all.predictPath(plane);
  check("returnsAllComponentCounts", path.values.length === 2 && within(path.values[0], list((await one.predict(plane)).values), 1e-11) && within(path.values[1], list((await all.predict(plane)).values), 1e-11));
  const pipeline = await fitted({ components: 2 }, plane, pw.meanCenter());
  check("worksAtTheEndOfAPreprocessingPipeline", within((await pipeline.predict(plane)).values, list(plane.Y), 1e-10) && (await pipeline.transform(plane)).columns === 2);
  check("a perfect fit has R² 1, weighted too (scoresRegressionWithOptionalWeights)", within([await all.score(plane), await all.score(plane, { sampleWeights: [1, 2, 3, 4, 5, 6] })], [1, 1], 1e-12));
  // The two of one response, with another beside it
  const t = Array.from({ length: 10 }, (_, i) => i + 1);
  const line = matrixData(t.map((v) => [v, 2 * v, 3 * v]), t.map((v) => [5 * v + 2, 1 - v]));
  const deficient = await fitted({ components: 3 }, line);
  const counts = (await deficient.predictPath(line)).values;
  check("components past the rank repeat the last stable one, and it says so (handlesRequestedComponentsPastNumericalRank)", deficient.maxStableComponents === 1 && same(list(counts[2]), list(counts[0])) && within(deficient.explainedX.slice(1), [0, 0], 2 ** -52) && same(deficient.warnings, ["Only 1 of 3 components are numerically stable; later ones repeat the coefficients."]), JSON.stringify([deficient.maxStableComponents, deficient.warnings, list(deficient.explainedX)]));
  const squares = t.slice(0, 6).map((v) => [v, v * v]);
  const flat = matrixData(squares, squares.map(() => [7, -2]));
  const constant = await fitted({ components: 2 }, flat);
  check("constant responses are predicted as they are (constantResponsesProduceInterceptOnlyPredictions)", constant.maxStableComponents === 0 && same(list((await constant.predict(flat)).values), list(flat.Y)) && constant.explainedY.every(Number.isNaN) && (await constant.score(flat)) === 1 && constant.warnings[0]?.startsWith("No component could be extracted"), JSON.stringify([constant.maxStableComponents, constant.warnings, list(constant.explainedY)]));
  const beside = matrixData(squares, squares.map(([v]) => [7, 3 * v]));
  const mixed = await fitted({ components: 2 }, beside);
  check("... and one beside another response keeps its value, with coefficients of 0", mixed.coef.slice(0, 2).every((b) => b === 0) && same(list((await mixed.predict(beside)).response("y1").values), Array(6).fill(7)) && within((await mixed.predict(beside)).response("y2").values, squares.map(([v]) => 3 * v), 1e-12), JSON.stringify(list(mixed.coef)));
}

const numbers = JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/responses_reference.json`, "utf8"));
const numbersData = (X, Y, prefix) => {
  const rows = X.length / numbers.channels;
  const ids = Array.from({ length: rows }, (_, i) => `${prefix}${i + 1}`);
  return new pw.Dataset({ name: "numbers", axis: Float64Array.from({ length: numbers.channels }, (_, j) => 1000 + 10 * j), axisName: "Wavelength", axisUnit: "nm", X: Float64Array.from(X), ids, roles: ids.map(() => "test"), sourceRows: ids.map((_, i) => i), source: {}, Y: Float64Array.from(Y), responseNames: numbers.responseNames, responseUnits: numbers.responseUnits });
};
const NAMES3 = numbers.responseNames;
const cal3 = numbersData(numbers.X, numbers.Y, "C");
const test3 = numbersData(numbers.XTest, numbers.YTest, "T");
const holes = new pw.Dataset({ ...test3, X: test3.X.map((v, k) => (numbers.gaps.some(([row, channel]) => k === row * numbers.channels + channel) ? NaN : v)) });
const gapRows = [...new Set(numbers.gaps.map(([row]) => row))];
const A = numbers.components;
const q3 = numbers.responseNames.length;
{
  // Differences relative to the largest value of a response, as their sizes differ by five decades.
  const largest = {};
  const wrong = [];
  const near = (what, slot, actual, expected, width) => {
    const at = (j) => (_, k) => (width.columns ? k % width.columns : Math.floor(k / width.rows)) === j;
    for (let j = 0; j < (width.columns ?? actual.length / width.rows); j++) {
      const [a, b] = [Array.from(actual).filter(at(j)), expected.filter(at(j))];
      const off = Math.max(...a.map((v, i) => Math.abs(v - b[i]))) / Math.max(...b.map(Math.abs));
      largest[slot] = Math.max(largest[slot] ?? 0, off);
      if (!(off <= numbers.tolerance) || actual.length !== expected.length) wrong.push(`${what}, ${j}: ${off}`);
    }
  };
  for (const c of numbers.cases) {
    for (const algorithm of ["ikpls1", "ikpls2"]) {
      const before = c.name === "snv" ? [pw.snv()] : [];
      const model = await fitted({ components: A, scale: c.scale, algorithm, storeCovariance: true }, cal3, ...before);
      const name = `${c.name}, ${algorithm}`;
      (await model.predictPath(test3)).values.forEach((v, a) => near(`${name}, ${a + 1} components`, "path", v, c.path[a], { columns: q3 }));
      near(name, "predictions", (await model.predict(test3)).values, c.path[A - 1], { columns: q3 });
      for (let a = 1; a <= A; a++) near(`${name}, coefficients of ${a}`, "coefficients", (await fitted({ components: a, scale: c.scale, algorithm }, cal3, ...before)).coef, c.coefficients[a - 1], { rows: numbers.channels });
      const { rows } = await model.diagnostics(test3);
      near(name, "T² and Q", rows.map((r) => r.t2), c.t2, { columns: 1 });
      near(name, "T² and Q", rows.map((r) => r.q), c.q, { columns: 1 });
      // The sign of a component is free: that of the first weight vector is taken.
      const latents = await model.latentVariables();
      const signs = Array.from({ length: A }, (_, a) => (latents.xWeights.reduce((sum, v, k) => sum + (k % A === a ? v * c.latents.xWeights[k] : 0), 0) < 0 ? -1 : 1));
      const signed = (values) => Array.from(values, (v, k) => v * signs[k % A]);
      for (const [key, expected] of Object.entries(c.latents)) near(`${name}, ${key}`, "latent variables", key.startsWith("explained") ? latents[key] : signed(latents[key]), expected, { columns: key.startsWith("explained") ? 1 : A });
      if (!same([latents.algorithm, latents.numComponents, latents.maxStableComponents, latents.responseNames], [algorithm, A, A, numbers.responseNames])) wrong.push(`${name}: latentVariables() says ${JSON.stringify([latents.algorithm, latents.numComponents, latents.maxStableComponents, latents.responseNames])}`);
      for (const mode of ["deflated", "unit-direction", "direct-scores", "projection"]) {
        const got = await model.plsInnerRelations(test3, { yScoreMode: mode });
        const all = (rows) => rows.flatMap((row) => Array.from(row));
        near(`${name}, ${mode}: t`, "inner relations", signed(all(got.xScores)), c.relations[mode === "direct-scores" ? "tDirect" : "t"], { columns: A });
        near(`${name}, ${mode}: u`, "inner relations", signed(all(got.yScores)), c.relations[mode === "direct-scores" ? "unit-direction" : mode], { columns: A });
        near(`${name}, ${mode}: before`, "inner relations", all(got.residualYSSBefore), c.relations.before, { columns: A });
        near(`${name}, ${mode}: after`, "inner relations", all(got.residualYSSAfter), c.relations.after, { columns: A });
        near(`${name}, ${mode}: loadings`, "inner relations", signed(all(got.responseLoadings)), c.latents.yLoadings, { columns: A });
        if (!same([got.numResponses, got.responseNames, got.validComponents, got.ids], [3, numbers.responseNames, Array(A).fill(true), test3.ids]) || !same(got.rawResponseLoadings.map(list), got.responseLoadings.map(list)) || !(got.regressionMapRelativeResidual < 1e-12)) wrong.push(`${name}, ${mode}: ${JSON.stringify([got.numResponses, got.responseNames, got.validComponents, got.regressionMapRelativeResidual])}`);
      }
      const byRow = ({ perResponse }, rowsOf) => perResponse.map(rowsOf).reduce((columns, rows) => rows.map((v, i) => [...(columns[i] ?? []), v]), []).flat();
      const influence = await model.regressionInfluence(cal3);
      near(name, "Cook's distance", byRow(influence, (one) => one.paths[A - 1].rows.map((row) => row.cooksDistance)), c.influence.cook, { columns: q3 });
      near(name, "leverage", influence.perResponse[1].paths[A - 1].rows.map((row) => row.leverage), c.influence.leverage, { columns: 1 });
      const residuals = await model.studentizedResiduals(cal3, { dataset: test3 });
      near(name, "studentized", byRow(residuals, (one) => one.calibration.map((row) => row.value)), c.influence.studentized, { columns: q3 });
      near(name, "studentized", byRow(residuals, (one) => one.rows.map((row) => row.value)), c.influence.newStudentized, { columns: q3 });
      near(name, "studentized", [residuals.criticalValue], c.influence.limit, { columns: 1 });
      const both = new pw.Dataset({ ...test3, X: Float64Array.from([...test3.X, ...cal3.X]), Y: Float64Array.from([...test3.Y, ...cal3.Y]), ids: [...test3.ids, ...cal3.ids], roles: [...test3.roles, ...cal3.ids.map(() => "calibration")], sourceRows: [...test3.sourceRows, ...cal3.sourceRows] });
      for (const [j, response] of numbers.responseNames.entries()) {
        const table = await model.sampleDiagnostics(both, { response });
        const column = (key, training) => table.rows.filter((row) => row.training === training).map((row) => row[key]);
        const own = (values) => values.filter((_, k) => k % q3 === j);
        near(`${name}, table`, "outlier table", column("cooksDistance", true), own(c.influence.cook), { columns: 1 });
        near(`${name}, table`, "outlier table", column("studentizedResidual", true), own(c.influence.studentized), { columns: 1 });
        near(`${name}, table`, "outlier table", column("studentizedResidual", false), own(c.influence.newStudentized), { columns: 1 });
        near(`${name}, table`, "outlier table", column("leverage", false), c.influence.newLeverage, { columns: 1 });
        near(`${name}, table`, "outlier table", column("t2", false), c.t2, { columns: 1 });
        near(`${name}, table`, "outlier table", column("q", false), c.q, { columns: 1 });
        near(`${name}, table`, "outlier table", column("predicted", false), own(c.path[A - 1]), { columns: 1 });
        if (table.response !== response || !same(column("reference", false), list(own(test3.Y))) || !column("cooksDistance", false).every(Number.isNaN)) wrong.push(`${name}: the table of ${response} is of ${table.response}`);
      }
      near(name, "R²", [await model.score(test3), await model.score(test3, { sampleWeights: numbers.sampleWeights })], [c.score, c.weightedScore], { columns: 1 });
      for (const [missingX, expected] of Object.entries(c.gapped ?? {})) {
        const { values } = await model.predictPath(holes, { missingX });
        values.forEach((v, a) => near(`${name}, ${missingX}, ${a + 1} components`, missingX, v.filter((_, k) => gapRows.includes(Math.floor(k / q3))), expected[a], { columns: q3 }));
        if (!same(list((await model.predict(holes, { missingX })).values), list(values[A - 1]))) wrong.push(`${name}, ${missingX}: predict() is not the end of the path`);
      }
      model.dispose();
    }
  }
  check(`the NumPy reference, ${numbers.cases.length} models by both algorithms: relative differences ${Object.entries(largest).map(([slot, v]) => `${slot} ${v.toExponential(1)}`).join(", ")} (limit ${numbers.tolerance})`, !wrong.length, wrong.join("\n         "));
}
{
  const model = await fitted({ components: 4 }, cal3, pw.snv());
  const predicted = await model.predict(test3);
  const path = await model.predictPath(test3);
  const counts = [];
  for (let a = 1; a <= 4; a++) counts.push(list((await (await fitted({ components: a }, cal3, pw.snv())).predict(test3)).values));
  check("a path holds what a fit with each number of components predicts, to the last bit", same(path.values.map(list), counts) && same([path.components, path.rows, path.cols, path.responseNames, path.responseUnits, path.ids], [4, 9, 3, numbers.responseNames, numbers.responseUnits, test3.ids]) && Object.isFrozen(path));
  const lactate = predicted.response("Lactate");
  check("predict() names its responses, and .response() gives one", lactate.responseName === "Lactate" && lactate.responseUnit === "mM" && same(list(lactate.values), list(predicted.values.filter((_, k) => k % 3 === 1))));
  check("the fitted pipeline tells what one of one response does, with the names and units of all", same([model.modelType, model.components, model.responseNames, model.responseUnits, model.trainIds, model.coef.length, model.intercept.length, model.explainedY.length, model.warnings, model.algorithm, model.features.length, model.imputation], ["pls1", 4, numbers.responseNames, numbers.responseUnits, cal3.ids, 3 * numbers.channels, 3, 4, [], "ikpls1", numbers.channels, null]), JSON.stringify(Object.keys(model)));
  const one = await fitted({ components: 4 }, cal3.response("Glucose"), pw.snv());
  const missing = Object.keys(one).filter((key) => !(key in model));
  check("... and has every other field of that", same(missing, ["responseName", "responseUnit"]), missing.join(", "));

  // Against the references
  const [d, scores] = [await model.predictionDiagnostics(test3), await pw.evaluate(test3, predicted)];
  check("predictionDiagnostics(): residuals reference - prediction, their squares summed over the responses, and the numbers of evaluate() for each", same([list(d.residuals), d.rows, d.cols, d.ids], [list(test3.Y.map((v, k) => v - predicted.values[k])), 9, 3, test3.ids]) && d.squaredResiduals.every((v, i) => v === [0, 1, 2].reduce((sum, j) => sum + d.residuals[3 * i + j] ** 2, 0)) && same(d.metrics.map((m) => m.response), numbers.responseNames) && d.metrics.every((m, j) => Object.entries(m).every(([key, v]) => !(key in scores.perResponse[j]) || typeof v !== "number" || Math.abs(v - scores.perResponse[j][key]) <= 1e-12 * Math.abs(v))), JSON.stringify(d.metrics[0]));
  check("score(): the mean of the R² of the responses, as evaluate()'s", Math.abs((await model.score(test3)) - scores.r2) <= 1e-14, `${await model.score(test3)} ${scores.r2}`);
  const turned = new pw.Dataset({ ...test3, Y: test3.Y.map((_, k) => test3.Y[3 * Math.floor(k / 3) + [2, 0, 1][k % 3]]), responseNames: ["Cells", "Glucose", "Lactate"], responseUnits: ["1/mL", "g/L", "mM"] });
  check("... with the references found by their names", (await model.score(turned)) === (await model.score(test3)) && same(list((await model.predictionDiagnostics(turned)).residuals), list(d.residuals)));
  await refused("... which must be there", () => model.score(test3.response("Lactate")), "UNKNOWN_RESPONSE", 'score() needs the references of all that the model predicts, 3 ("Glucose", "Lactate", "Cells"), and data has "Lactate". For some of them: pw.evaluate(data.response("Lactate"), predictions.response("Lactate")).', "patworks:data:UnknownResponse");
  await refused("... also where the data have others", () => model.predictionDiagnostics(new pw.Dataset({ ...test3, responseNames: ["Glucose", "Lactat", "Zellen"] })), "UNKNOWN_RESPONSE", 'predictionDiagnostics() needs the references of all that the model predicts, 3 ("Glucose", "Lactate", "Cells"), and data has "Glucose", "Lactat", "Zellen". For some of them: pw.evaluate(data.response("Glucose"), predictions.response("Glucose")).');
  // Both blocks from their scores: four components span the three responses, so these come back whole.
  const both = await model.transform(test3, { yScores: true });
  const back = await model.inverseTransform(both.scores, { yScores: both.yScores });
  check("transform({ yScores }) and inverseTransform(): the references again, and spectra that leave what diagnostics() calls Q", within(back.Y, list(test3.Y), 1e-10) && within((await model.diagnostics(test3)).rows.map((row, i) => row.q / pw.preprocess(test3, [pw.snv()]).X.subarray(i * back.cols, (i + 1) * back.cols).reduce((sum, v, j) => sum + (v - back.X[i * back.cols + j]) ** 2, 0)), Array(9).fill(1), 1e-9) && same(list(both.scores), list((await model.transform(test3)).scores)));
  check("... with the references found by their names", same(list((await model.transform(turned, { yScores: true })).yScores), list(both.yScores)));
  const lacking = new pw.Dataset({ ...test3, Y: test3.Y.map((v, k) => (k === 7 || k === 12 ? NaN : v)) });
  await refused("yScores for a row that lacks one", () => model.transform(lacking, { yScores: true }), "NON_FINITE", "These rows have missing or infinite reference values: T3, T5. Leave them out with data.whereReferences().");
  await refused("... for every response of every row", () => model.predictionDiagnostics(lacking), "NON_FINITE", "These rows have missing or infinite reference values: T3, T5. Leave them out with data.whereReferences().");
  check("rows without references are predicted", same(list((await model.predict(lacking)).values), list(predicted.values)));

  // The fit
  const without = (...places) => new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (places.includes(k) ? NaN : v)) });
  await refused("a fit needs every reference value", () => fitted({ components: 2 }, without(4, 9)), "NON_FINITE", 'pls() needs a finite reference value of every response, and these rows lack one: C2, C4. Leave them out with data.whereReferences(), or with missingY: "omit" of pls().', "MATLAB:validators:mustBeFinite");
  await refused("... where a step before it learns them too, missingY is no way out, and is not named", () => fitted({ components: 2 }, without(4, 9), pw.osc()), "NON_FINITE", "pls() needs a finite reference value of every response, and these rows lack one: C2, C4. Leave them out with data.whereReferences().", "MATLAB:validators:mustBeFinite");
  await refused("... finite spectra", () => fitted({ components: 2 }, new pw.Dataset({ ...cal3, X: cal3.X.map((v, k) => (k === 40 ? NaN : v)) })), "NON_FINITE");
  await refused("... and as many rows as components", () => fitted({ components: 27 }, cal3), "COMPONENTS_UNAVAILABLE", "pls() with 27 components needs at least that many calibration rows and variables; these give min(26, 34) = 26.");
  const twice = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]) });
  const [same3, alone] = [await fitted({ components: 4 }, twice), await fitted({ components: 4 }, cal3.response("Glucose"))];
  const size = Math.max(...alone.coef.map(Math.abs));
  check("a response given three times is the model of one, to 1e-12", same3.coef.every((b, k) => Math.abs(b - alone.coef[k % numbers.channels]) <= 1e-12 * size) && within(same3.explainedY, list(alone.explainedY), 1e-12));
  const changing = new pw.Dataset({ ...cal3, Y: cal3.Y.slice() });
  const promise = fitted({ components: 4 }, changing, pw.snv());
  changing.Y.fill(0);
  check("the references are read when fit() is called", same(list((await promise).coef), list(model.coef)));

  // Rows apart
  const bare = await fitted({ components: 4 }, cal3);
  for (const [method, options] of [["predict", {}], ["predictPath", {}], ["predict", { missingX: "pmp" }]]) {
    const apart = await bare[method](holes, { onError: "row", ...options });
    const whole = (method === "predict" ? [(await bare.predict(test3)).values] : (await bare.predictPath(test3)).values).map(list);
    const failed = options.missingX ? [] : gapRows;
    const got = (method === "predict" ? [apart.values] : apart.values).map(list);
    const right = got.every((v, a) => v.length === 27 && v.every((x, k) => (failed.includes(Math.floor(k / 3)) ? x === "NaN" : gapRows.includes(Math.floor(k / 3)) || x === whole[a][k])));
    check(`${method}({ onError: "row"${options.missingX ? ', missingX: "pmp"' : ""} }): the other rows as without it, and ${failed.length} failed`, right && same(apart.failed.map((f) => f.row), failed) && same([apart.rows, apart.cols, apart.ids], [9, 3, test3.ids]) && (method === "predictPath" || same(apart.response("Cells").failed, apart.failed)), JSON.stringify(apart.failed));
  }

  // dispose() while the statistics of rows with gaps wait
  const waiting = await fitted({ components: 3 }, cal3);
  const expected = JSON.stringify(await waiting.diagnostics(holes, { missingX: "pmp" }));
  const [first_, second] = [waiting.diagnostics(holes, { missingX: "pmp" }), waiting.diagnostics(holes, { missingX: "pmp" })];
  waiting.dispose();
  waiting.dispose();
  check("diagnostics() that wait keep the model that dispose() releases", (await Promise.all([first_, second])).every((r) => JSON.stringify(r) === expected));
  for (const method of ["predict", "predictPath", "transform", "diagnostics", "score", "predictionDiagnostics", "latentVariables", "sampleDiagnostics", "studentizedResiduals", "regressionInfluence", "cooksDistance", "plsInnerRelations", "latentDiagnostics", "modelContributions", "inverseTransform", "preprocessed"]) await refused(`${method}() after dispose()`, () => waiting[method](test3), "STALE_HANDLE");

  const scaled = await fitted({ components: 3 }, cal3, pw.osc({ numComponents: 1 }), pw.snv());
  check("preprocessed(): the spectra behind a filter that learned all three", same((await scaled.preprocessed(test3)).X.length, test3.X.length) && !same(list((await scaled.preprocessed(test3, { steps: 1 })).X), list(test3.X)) && same(list((await scaled.preprocessed(test3)).Y), list(test3.Y)));

  // Nothing is still to come: a method that a fitted pipeline gets says so of several until it is tried here
  const known = Object.entries(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(one))).filter(([name, property]) => typeof property.value === "function" && !["constructor", "predict", "predictPath", "transform", "inverseTransform", "preprocessed", "diagnostics", "score", "predictionDiagnostics", "latentVariables", "sampleDiagnostics", "studentizedResiduals", "regressionInfluence", "cooksDistance", "plsInnerRelations", "vip", "selectivityRatio", "latentDiagnostics", "modelContributions", "dispose"].includes(name)).map(([name]) => name);
  check("every method of a fitted pipeline is tried here", !known.length, known.join(", "));
}
{
  // Gaps in the calibration rows (check_missing.mjs has the reference numbers), and what rows with gaps say
  const gappy = new pw.Dataset({ ...cal3, X: cal3.X.map((v, k) => (k % 41 === 7 ? NaN : v)) });
  const model = await fitted({ components: 3, missingX: "em" }, gappy);
  const alone = await fitted({ components: 3, missingX: "em" }, gappy.response("Glucose"));
  check('missingX: "em" imputes the gaps of the calibration rows, and says which', same(model.imputation.missingEntries, alone.imputation.missingEntries) && model.imputation.numMissing === gappy.X.filter(Number.isNaN).length && model.calibration.X.every(Number.isFinite) && model.covarianceFactor.length === alone.covarianceFactor.length);
  const [tsr, unsaid] = [await model.predict(holes, { missingX: "tsr" }), await model.predict(holes)];
  check('... and "tsr" is then what rows with gaps get', same(list(tsr.values), list(unsaid.values)) && tsr.values.every(Number.isFinite));
  const short = await fitted({ components: 3, missingX: "em", maxIterations: 1 }, gappy);
  check("an imputation that did not converge is said", short.imputation.converged === false && short.warnings.some((w) => w.includes("did not converge")), JSON.stringify(short.warnings));
  const plain = await fitted({ components: 3 }, cal3);
  await refused("rows with gaps need a model or an option for them", () => plain.predict(holes), "NON_FINITE");
  await refused('... and "tsr" the covariance of the calibration rows', () => plain.predictPath(holes, { missingX: "tsr" }), "INVALID_OPTION");
}
{
  // The functions that take any fitted model
  const model = await pls.fit(three.cal);
  const [report, wanted] = [await pw.normalizationReport(model, three.test, { fitOn: three.cal }), await pw.normalizationReport(three.model, three.test, { fitOn: three.cal })];
  check("normalizationReport() of its steps is that of a model of one response with the same", inWords(report) === inWords(wanted));
  const moved = (await pw.directStandardization().fit({ primary: three.cal, secondary: three.cal })).withModel(model);
  const direct = await model.predict(await (await pw.directStandardization().fit({ primary: three.cal, secondary: three.cal })).transform(three.test));
  check("a transfer predicts with it", same(list((await moved.predict(three.test)).values), list(direct.values)) && same((await moved.predict(three.test)).responseNames, NAMES));

  // ... and the two that simulate noise: a response given twice beside another gets of each what the model of it gets
  const [pair, single] = await Promise.all([new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]) }), cal3.response("Glucose")].map((d) => fitted({ components: 4 }, d)));
  const materials = { Material: cal3.ids.map(() => "A"), Preparation: cal3.ids.map((_, i) => `p${i >> 1}`) };
  const alike = (many, one_) => many.length === one_.length && many.every((row, i) => row.length === 3 && row.every((v) => Math.abs(v - one_[i]) <= 1e-9 * Math.abs(one_[i])));
  const [noise, noiseOfOne] = await Promise.all([pair, single].map((m) => pw.propagateSpectralUncertainty(m, test3, { noiseSD: 0.01, numSimulations: 100 })));
  check("propagateSpectralUncertainty() takes it: a row of values for each spectrum, a line for each response", ["nominalPrediction", "monteCarloMean", "totalAnalyticalSD", "intervalLower", "intervalUpper"].every((key) => alike(noise[key], noiseOfOne[key])) && same([noise.summaryTable.map((r) => r.response), noise.responseNames, noise.responseUnits], [pair.responseNames, pair.responseNames, pair.responseUnits]) && same(noiseOfOne.summaryTable.map((r) => r.response), [1]) && !("responseNames" in noiseOfOne), JSON.stringify([noise.totalAnalyticalSD.slice(0, 2), noiseOfOne.totalAnalyticalSD.slice(0, 2)]));
  const [precision, precisionOfOne] = await Promise.all([pair, single].map((m) => pw.assessSpectralPrecision(cal3, materials, { model: m, numSimulations: 0 })));
  check("assessSpectralPrecision() takes it, with its names and units", same([precision.responseNames, precision.responseUnits], [["Glucose", "Lactate", "Cells"], "g/L, mM, 1/mL"]) && same([precisionOfOne.responseNames, precisionOfOne.responseUnits], [["Prediction"], "result units"]), JSON.stringify([precision.responseNames, precision.responseUnits, precisionOfOne.responseNames, precisionOfOne.responseUnits]));
  const said = await pw.assessSpectralPrecision(cal3, materials, { model: pair, numSimulations: 0, responseNames: ["a", "b", "c"], responseUnits: "g" });
  check("... unless others are given", same([said.responseNames, said.responseUnits], [["a", "b", "c"], "g"]));

}

// ------------------------------------------------------------ Q and T² over the components, and over the variables

console.log("\nQ and T² of a model of several responses, over its components and over the variables\n");
{
  const wrong = [];
  const largest = {};
  // Relative to the largest value of a component, or of all rows and channels.
  const near = (slot, what, actual, expected) => {
    const [a, b] = [Array.from(actual), expected.flat()];
    const off = Math.max(...a.map((v, i) => Math.abs(v - b[i]))) / Math.max(...b.map(Math.abs));
    largest[slot] = Math.max(largest[slot] ?? 0, off);
    if (a.length !== b.length || !(off <= 1e-11)) wrong.push(`${what}: ${off}`);
  };
  const cases = [
    ...numbers.cases.flatMap((c) => ["ikpls1", "ikpls2", "dspls"].map((algorithm) => ({ ...c, algorithm }))),
    ...numbers.joint.simpls.map((c) => ({ ...c, name: c.scale ? "scaled" : "centred", algorithm: "simpls" })),
  ];
  const flat = (rows) => rows.flatMap((row) => Array.from(row));
  for (const { name, algorithm, scale, overComponents: e } of cases) {
    const model = await fitted({ components: A, scale, algorithm }, cal3, ...(name === "snv" ? [pw.snv()] : []));
    const what = `${name}, ${algorithm}`;
    const path = await model.latentDiagnostics(undefined, { test: test3 });
    if (!same([path.kind, path.componentLabel, path.components, path.stableComponents, path.test.ids, path.validation], ["pls", "LV", e.components, A, test3.ids, null])) wrong.push(`${what}: ${JSON.stringify([path.kind, path.components, path.stableComponents])}`);
    e.components.forEach((count, k) => {
      near("Q", `${what}, Q with ${count}`, path.test.q.map((row) => row[k]), e.q[k]);
      near("T²", `${what}, T² with ${count}`, path.test.t2.map((row) => row[k]), e.t2[k]);
    });
    near("limits", `${what}, limits of Q`, path.qLimit, e.qLimit);
    near("limits", `${what}, limits of T²`, path.t2Limit, e.t2Limit);
    const split = await model.modelContributions(test3);
    near("Q amplitude", `${what}, Q amplitudes`, flat(split.qAmplitude), e.qAmplitude);
    near("T² amplitude", `${what}, T² amplitudes`, flat(split.t2Amplitude), algorithm === "dspls" ? e.t2AmplitudeOfUnitScores : e.t2Amplitude);
    // Their squares add up to the Q and T² of the outlier plot, and the path ends there.
    const { rows } = await model.diagnostics(test3);
    const sums = (contributions) => contributions.map((row) => row.reduce((sum, v) => sum + v, 0));
    for (const [key, contributions, whole, end] of [["q", split.qContributions, split.qResiduals, path.test.q], ["t2", split.t2Contributions, split.hotellingT2, path.test.t2]]) {
      const own = rows.map((row) => row[key]);
      near("sums", `${what}, ${key}: sums`, sums(contributions), own);
      near("sums", `${what}, ${key}`, whole, own);
      near("sums", `${what}, ${key}: end of the path`, end.map((row) => row[A - 1]), own);
    }
    if (!same([split.ids, list(split.axis), split.columns.length, split.definedT2, split.validComponents, split.scores[0].length], [test3.ids, list(test3.axis), 34, true, Array(A).fill(true), A])) wrong.push(`${what}: the fields of modelContributions()`);
    model.dispose();
  }
  check(`NumPy, ${cases.length} models by every algorithm: Q and T² with 1 to 6 components, their limits, and both split over the channels: ${Object.entries(largest).map(([slot, v]) => `${slot} ${v.toExponential(1)}`).join(", ")} (limit 1e-11)`, !wrong.length, wrong.slice(0, 20).join("\n         "));
}
{
  // NativeLatentDiagnosticsTest.m, its tests of PLS that have two responses, with their data and tolerances; by the other two algorithms too
  const { latentDiagnostics: theirs } = JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/diagnostics_patworks.json`, "utf8"));
  const caseOf = (name) => theirs.find((c) => c.name === name);
  const rowsOnly = (X, d) => new pw.Dataset({ ...matrixData(X, X.map(() => [NaN, NaN])), axis: d.axis });
  const c = caseOf("plsPrefixesMatchIndependentFits (Algorithm=1)");
  const d = matrixData(c.X, c.Y);
  const query = rowsOnly(c.test, d);
  const off = [];
  for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
    const { test } = await (await fitted({ components: 3, scale: true, algorithm }, d)).latentDiagnostics(d, { test: query });
    for (const count of [1, 2, 3]) {
      const { rows } = await (await fitted({ components: count, scale: true, algorithm }, d)).diagnostics(query);
      if (!within(test.q.map((row) => row[count - 1]), rows.map((row) => row.q), c.expect.absTol) || !within(test.t2.map((row) => row[count - 1]), rows.map((row) => row.t2), c.expect.absTol)) off.push(`${algorithm}, ${count}`);
    }
  }
  check("plsPrefixesMatchIndependentFits: each number of components as a model fitted with it", !off.length, off.join("; "));

  const model = await fitted({ components: 3 }, d);
  const times = (f) => rowsOnly(c.test.map((row) => row.map(f)), d);
  const [first_, second] = [await model.latentDiagnostics(d, { test: query, validation: times((v) => v + 1) }), await model.latentDiagnostics(d, { test: times((v) => 1e8 * v), validation: times((v) => -1e7 * v) })];
  check("referenceLimitsNeverUseTestOrValidationRows", inWords([first_.calibration, first_.qLimit, first_.t2Limit]) === inWords([second.calibration, second.qLimit, second.t2Limit]) && Math.max(...second.test.q.flatMap(list)) > Math.max(...first_.test.q.flatMap(list)) && first_.validation.q.length === 6);
  check("... and without a first argument they are those of the calibration rows", inWords((await model.latentDiagnostics()).calibration) === inWords(first_.calibration));

  const part = caseOf("percentilesAreTakenOnlyFromTheExplicitReference");
  const few = await (await fitted({ components: 2 }, d)).latentDiagnostics(d.take([...Array(part.reference).keys()]), { test: query, confidence: part.confidence });
  const percentile = (values) => { const v = [...values].sort((a, b) => a - b); const at = (v.length - 1) * part.confidence; const low = Math.floor(at); return v[low] + (at - low) * (v[Math.ceil(at)] - v[low]); };
  check("percentilesAreTakenOnlyFromTheExplicitReference", few.calibration.q.length === 11 && [["q", "qLimit"], ["t2", "t2Limit"]].every(([key, limit]) => within(few[limit], [0, 1].map((k) => percentile(few.calibration[key].map((row) => row[k]))), part.expect.percentileAbsTol)));

  const later = caseOf("laterLargePlsVarianceCannotInvalidateAnEarlierPrefix");
  const e = matrixData(later.X, later.Y);
  const [two, one] = [await fitted({ components: 2 }, e), await fitted({ components: 1 }, e)];
  const heads = e.take(later.testRows);
  const [both, previous] = [await two.latentDiagnostics(e, { test: heads, components: [1, 2] }), await one.latentDiagnostics(e, { test: heads })];
  const { xScores } = await two.latentVariables();
  const variance = [0, 1].map((a) => { const t = e.ids.map((_, i) => xScores[2 * i + a]); const m = meanOf(t); return t.reduce((sum, v) => sum + (v - m) ** 2, 0) / (t.length - 1); });
  const { scores } = await two.transform(heads);
  check("laterLargePlsVarianceCannotInvalidateAnEarlierPrefix", two.maxStableComponents === 2 && same(both.validComponents, [true, true]) && within(both.test.t2.flatMap(list), heads.ids.flatMap((_, i) => { const own = [0, 1].map((a) => scores[2 * i + a] ** 2 / variance[a]); return [own[0], own[0] + own[1]]; }), 1e-12) && within(both.test.t2.map((row) => row[0]), previous.test.t2.map((row) => row[0]), 1e-12));
  await refused("invalidRequestsAndPrematureUseAreRejected: a number twice", () => model.latentDiagnostics(d, { components: [1, 1] }), "INVALID_OPTION");
  await refused("... a number that the model has not", () => model.latentDiagnostics(d, { components: [4] }), "INVALID_OPTION", undefined, "patworks:diagnostics:InvalidComponent");
  await refused("... spectra of another width", () => model.latentDiagnostics(d, { test: matrixData(c.test.map((row) => row.slice(0, 2)), c.test.map(() => [0, 0])) }), "AXIS_MISMATCH");
}
{
  // ContributionsExpansionTest.m, its data (two responses) and tolerances, for its PLS
  const at = (n, f) => Array.from({ length: n }, (_, k) => f(k + 1));
  const X = at(48, (r) => at(12, (j) => (Math.cos((r * j) / 13) + Math.sin((r * j) / 19) + 0.01 * Math.cos((r * r * j) / 11)) * j + 10));
  const d = matrixData(X, X.map((x) => [2 * x[0] - x[2], x[1] + 0.4 * x[5]]), { axis: Float64Array.from({ length: 12 }, (_, j) => 100 + j) });
  const query = (rows) => new pw.Dataset({ ...matrixData(rows, rows.map(() => [NaN, NaN])), axis: d.axis });
  const rows = X.slice(1, 8).map((x, i) => x.map((v, j) => v + 0.05 * Math.cos((i + 1) * (j + 1))));
  const model = await fitted({ components: 3, scale: true }, d);
  const got = await model.modelContributions(query(rows));
  const sums = (m) => m.map((row) => row.reduce((a, b) => a + b, 0));
  const said = (await model.diagnostics(query(rows))).rows;
  check("nativeContributionsSumToExistingDetectorStatistics", within(sums(got.qContributions), said.map((r) => r.q), 2e-10) && within(sums(got.t2Contributions), said.map((r) => r.t2), 2e-10) && got.qAmplitude.every((row, i) => row.every((v, j) => v * v === got.qContributions[i][j])));
  const { xLoadings: L } = await model.latentVariables();
  const { scores: T } = await model.transform(query(rows));
  const means = X[0].map((_, j) => meanOf(X.map((x) => x[j])));
  const sd = means.map((m, j) => Math.sqrt(X.reduce((sum, x) => sum + (x[j] - m) ** 2, 0) / 47));
  check("nativeQUsesOriginalEstimatorInputUnits: the spectrum less what its scores make of it", within(got.qAmplitude.flatMap(list), rows.flatMap((x, i) => x.map((v, j) => v - (means[j] + sd[j] * [0, 1, 2].reduce((sum, a) => sum + T[3 * i + a] * L[3 * j + a], 0)))), 2e-10) && got.convention === "native");
  const turned = await model.modelContributions(query(rows.map((x) => x.map((v, j) => 2 * means[j] - v))));
  check("reflectedSamplesReverseSignedAmplitudes", ["qAmplitude", "t2Amplitude"].every((key) => within(turned[key].flatMap(list), got[key].flatMap((row) => list(row).map((v) => -v)), 2e-10)));
  const some = await (await fitted({ components: 2, scale: true }, d, pw.selectFeatures({ features: [0, 2, 4, 6] }))).modelContributions(query(rows));
  check("pipelineSelectionRetainsTheCorrespondingWavelengthAxis", same([list(some.axis), some.qContributions.length, some.qContributions[0].length], [[100, 102, 104, 106], 7, 4]));
  await refused("retiredExternalConventionHasAClearNativeOnlyError", () => model.modelContributions(query(rows), { convention: "vendor" }), "INVALID_OPTION", undefined, "patworks:diagnostics:NativeOnly");
  await refused("... and there is no class to choose", () => model.modelContributions(query(rows), { class: "a" }), "INVALID_OPTION", undefined, "patworks:diagnostics:ClassOption");
}
{
  // What both must hold of several, and what they are of
  const thrice = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]) });
  const both = async (model, d = test3) => { const [path, split] = [await model.latentDiagnostics(undefined, { test: d }), await model.modelContributions(d)]; return [path.qLimit, path.t2Limit, ...path.test.q, ...path.test.t2, ...split.qContributions, ...split.t2Contributions].map(list); };
  const alike = (a, b, tolerance) => a.length === b.length && a.every((row, i) => within(row, b[i], tolerance * Math.max(...b[i].map(Math.abs))));
  const of = (d, options = {}) => fitted({ components: 4, ...options }, d, pw.snv());
  const [many, alone, all, turned, scaled, units] = await Promise.all([of(thrice), of(cal3.response("Glucose")), of(cal3), of(cal3.response([2, 0, 1])), of(cal3, { scale: true }), of(new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => v * [1e4, 1, 1e-3][k % 3]) }), { scale: true })].map(async (m) => both(await m)));
  check("a response given three times has the Q and T² of the model of it, over the components and the channels", alike(many, alone, 1e-9) && !alike(all, alone, 1e-3));
  check("... the order of the responses is nothing to them, nor are their units to a scaled model", alike(turned, all, 1e-9) && alike(units, scaled, 1e-9));
  const model = await of(cal3);
  const unknown = new pw.Dataset({ ...test3, Y: new Float64Array(27).fill(NaN) });
  check("they read the spectra alone: rows need no reference, and data of one response do", inWords(await both(model, unknown)) === inWords(all) && inWords(await both(model, test3.response("Lactate"))) === inWords(all));
  await refused("rows with gaps are refused", () => model.modelContributions(holes), "NON_FINITE");
  await refused("... by latentDiagnostics() too", () => model.latentDiagnostics(undefined, { test: holes }), "NON_FINITE");
  const filling = await fitted({ components: 3 }, cal3, pw.fittedImputerStep());
  const own = await filling.latentDiagnostics(undefined, { test: holes });
  check("... but not behind an imputer that fills them, as in PATworks", own.test.q.every((row) => row.every(Number.isFinite)));
  const gappy = new pw.Dataset({ ...cal3, X: cal3.X.map((v, k) => (k % 41 === 7 ? NaN : v)) });
  const em = await fitted({ components: 3, missingX: "em" }, gappy);
  const completed = new pw.Dataset({ ...cal3, X: em.calibration.X });
  check('missingX: "em": the limits are those of the completed rows', inWords(await em.latentDiagnostics()) === inWords(await em.latentDiagnostics(completed)));
  // Fewer stable components than asked for
  const constant = await fitted({ components: 2 }, new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => k % 3) }));
  const [none, asked, split] = [await constant.latentDiagnostics(), await constant.latentDiagnostics(undefined, { components: [2, 1] }), await constant.modelContributions(test3)];
  check("where no component is stable there is no number to give, and one that is asked for says why", same([none.components, none.stableComponents, asked.components, asked.validComponents], [[], 0, [2, 1], [false, false]]) && asked.invalidReasons.every(Boolean) && asked.qLimit.every(Number.isNaN));
  check("... and T² is not defined, while Q is", split.definedT2 === false && split.hotellingT2.every(Number.isNaN) && split.t2Amplitude[0].every(Number.isNaN) && split.qResiduals.every((v) => v > 0));
}

// ------------------------------------------------------------ what a model of several says of rows with references

console.log("\nInner relations, influence and outliers of a model of several responses\n");
/** The models of the engine's that learn each response by itself, by the name of their kind in the fixtures. */
const LINEAR = { pcr: (options) => pw.pcr(options), mlr: (options) => pw.mlr(options) };
{
  // InnerRelationsDataTest.m, its data() and tolerances
  const curves = (ts) => [ts.map((t) => [t, t * t, Math.sin(2 * t), Math.cos(3 * t), Math.exp(0.4 * t)]), ts.map((t) => [2 * t - 0.1 * t * t + 0.6 * Math.sin(2 * t), -t + 0.4 * Math.cos(3 * t)])];
  const own = matrixData(...curves(Array.from({ length: 40 }, (_, i) => -1 + (2 * i) / 39)));
  const held = matrixData(...curves([-0.91, -0.27, 0.37, 1.12]));
  const wrong = [];
  for (const algorithm of ["ikpls1", "ikpls2"]) for (const scale of [true, false]) {
    const model = await fitted({ components: 3, scale, algorithm }, own);
    const { yLoadings: Q } = await model.latentVariables();
    const std = (j) => { const v = Array.from(own.Y).filter((_, k) => k % 2 === j); const m = v.reduce((a, b) => a + b) / 40; return [m, scale ? Math.sqrt(v.reduce((sum, x) => sum + (x - m) ** 2, 0) / 39) : 1]; };
    const scales = [std(0), std(1)];
    for (const [d, tolerance] of [[own, 2e-8], [held, 2e-9]]) {
      const { scores: T } = await model.transform(d);
      const expected = Array.from({ length: d.rows }, (_, i) => [0, 1, 2].map((c) => {
        const left = scales.map(([m, sd], k) => (d.Y[2 * i + k] - m) / sd - Array.from({ length: c }, (__, a) => T[3 * i + a] * Q[3 * k + a]).reduce((a, b) => a + b, 0));
        return (left[0] * Q[c] + left[1] * Q[3 + c]) / (Q[c] ** 2 + Q[3 + c] ** 2);
      }));
      const r = await model.plsInnerRelations(d);
      if (!within(r.xScores.flatMap(list), list(T), 2e-11) || !within(r.yScores.flatMap(list), expected, tolerance, 2e-9) || !same([r.components, r.validComponents], [[1, 2, 3], [true, true, true]])) wrong.push(`${algorithm}, scale ${scale}, ${d.rows} rows`);
    }
  }
  check("defaultScoresUseEarlierResponseResiduals and heldoutScoresUseOnlyTrainingFactors, both algorithms, centred and scaled", !wrong.length, wrong.join("; "));
  const model = await fitted({ components: 3 }, own);
  const [full, some] = [await model.plsInnerRelations(own), await model.plsInnerRelations(own, { components: [3, 1] })];
  const picked = (rows) => rows.flatMap((row) => [row[2], row[0]]);
  check("nonconsecutiveComponentsStillDeflateTheirPredecessors", same(some.components, [3, 1]) && ["xScores", "yScores", "residualYSSBefore", "residualYSSAfter", "responseLoadings"].every((key) => within(some[key].flatMap(list), picked(full[key]), 1e-13)));
  const one = await model.plsInnerRelations(held.take([0]));
  check("singletonMultiresponseRowsRemainOneSample", one.xScores.length === 1 && one.xScores[0].length === 3 && one.yScores[0].length === 3 && one.numResponses === 2);
  const piped = await fitted({ components: 3 }, own, pw.standardScale());
  const scaler = await pw.fitSteps([pw.standardScale()], own);
  const inside = await (await fitted({ components: 3 }, await scaler.transform(own))).plsInnerRelations(await scaler.transform(held));
  const outside = await piped.plsInnerRelations(held);
  check("fittedPipelinePrefixIsAppliedWithoutRefitting", within(outside.xScores.flatMap(list), inside.xScores.map(list), 1e-12) && within(outside.yScores.flatMap(list), inside.yScores.map(list), 1e-12));
  const flat = matrixData([[-1, -2], [-1, 2], [1, -2], [1, 2]], [[1, 5], [1, 5], [1, 5], [1, 5]]);
  const none = await (await fitted({ components: 2 }, flat)).plsInnerRelations(flat);
  check("zeroResponseComponentsAreExplicitlyUndefined, of two constant responses", same(none.validComponents, [false, false]) && none.yScores.every((row) => row.every(Number.isNaN)) && none.invalidReasons.every(Boolean) && none.residualYSSAfter.every((row) => row.every((v) => v === 0)));
  for (const components of [[1, 1], [1, 4]]) await refused(`rejectsDuplicateOrOutOfRangeComponents: [${components}]`, () => model.plsInnerRelations(own, { components }), "INVALID_OPTION", undefined, "patworks:diagnostics:InvalidComponent");
  await refused("rejectsResponseSizeMismatch: of the names, which find the responses here", () => model.plsInnerRelations(own.response("y1")), "UNKNOWN_RESPONSE", undefined, "patworks:data:UnknownResponse");
}
{
  // NativeCooksDistanceTest.m and OutliersTest.m, by a deletion written out here
  const theirs = JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/diagnostics_patworks.json`, "utf8"));
  const caseOf = (list_, name) => list_.find((c) => c.name === name);
  const cook = (result, path) => result.perResponse[0].paths[path].rows.flatMap((_, i) => result.perResponse.map((of) => of.paths[path].rows[i].cooksDistance));
  /** Solve the normal equations of the columns `D` (lists of rows) for each column of Y. */
  const solve = (D, Y) => {
    const p = D[0].length;
    const M = Array.from({ length: p }, (_, a) => [...Array.from({ length: p }, (__, b) => D.reduce((sum, row) => sum + row[a] * row[b], 0)), ...Y[0].map((__, k) => D.reduce((sum, row, i) => sum + row[a] * Y[i][k], 0))]);
    for (let a = 0; a < p; a++) {
      const pivot = M.slice(a).reduce((best, row, i) => (Math.abs(row[a]) > Math.abs(M[best][a]) ? a + i : best), a);
      [M[a], M[pivot]] = [M[pivot], M[a]];
      for (let b = 0; b < p; b++) if (b !== a) { const f = M[b][a] / M[a][a]; M[b] = M[b].map((v, c) => v - f * M[a][c]); }
    }
    return M.map((row, a) => row.slice(p).map((v) => v / row[a]));
  };
  const times = (D, B) => D.map((row) => B[0].map((_, k) => row.reduce((sum, v, a) => sum + v * B[a][k], 0)));
  const change = (P, R, s2, p) => P[0].map((_, k) => P.reduce((sum, row, i) => sum + (row[k] - R[i][k]) ** 2, 0) / (p * s2[k]));
  const variance = (Y, P, df) => Y[0].map((_, k) => Y.reduce((sum, row, i) => sum + (row[k] - P[i][k]) ** 2, 0) / df);

  const paths = caseOf(theirs.regressionInfluence, "plsPathMatchesDeletedCalibrationScoreRegressions");
  const d = matrixData(paths.X, paths.Y);
  const model = await fitted({ components: 2, scale: true }, d);
  const got = await model.regressionInfluence(d);
  const { scores } = await model.transform(d);
  const byDeletion = (count) => {
    const D = paths.X.map((_, i) => [1, ...scores.subarray(2 * i, 2 * i + count)]);
    const P = times(D, solve(D, paths.Y));
    const s2 = variance(paths.Y, P, D.length - count - 1);
    return D.flatMap((_, i) => { const keep = (row, k) => k !== i; return change(P, times(D, solve(D.filter(keep), paths.Y.filter(keep))), s2, count + 1); });
  };
  const predicted = (await model.predict(d)).values;
  check("plsPathMatchesDeletedCalibrationScoreRegressions: each response, 1 and 2 components", [1, 2].every((count) => within(cook(got, count - 1), byDeletion(count), paths.expect.cookAbsTol)) && got.threshold === 0.125 && same(got.perResponse[0].paths.map((path) => path.components), [1, 2]) && got.perResponse.every((of, j) => within(of.paths[1].rows.map((row) => row.fitted), list(predicted).filter((_, k) => k % 2 === j), paths.expect.predictionsAbsTol)));
  check("... named, with what they share told once and in each", same([got.method, got.definition, got.responseNames, got.perResponse.map((of) => of.response), got.refitFailures], ["conditional", got.perResponse[1].definition, ["y1", "y2"], ["y1", "y2"], []]) && !("criticalValue" in got) && !("criticalValue" in got.perResponse[0]) && got.perResponse[0].paths[1].errorVariance !== got.perResponse[1].paths[1].errorVariance, JSON.stringify(Object.keys(got)));

  // The cases with an mlr() or a pcr(), whose responses are fitted each by itself
  const linear = theirs.regressionInfluence.filter((c) => c.model.kind in LINEAR && c.Y[0].length > 1);
  const off = [];
  for (const { name, model: { kind, ...options }, X, Y, expect, options: asked = {}, detector } of linear) {
    const data_ = matrixData(X, Y);
    const model_ = await P(LINEAR[kind](options)).fit(data_);
    const result = await model_[detector ? "cooksDistance" : "regressionInfluence"](data_, asked);
    const own = result.perResponse.map((of) => of.paths);
    const wrong_ = [];
    const holds = (what, ok) => ok || wrong_.push(what);
    (expect.cooksDistance ?? []).forEach((rows, path) => holds("Cook's distance", within(cook(result, path), rows, expect.cookAbsTol)));
    if (name === "pcrPathMatchesDeletedCalibrationScoreRegressions") {
      const { scores: T } = await model_.transform(data_);
      asked.components.forEach((count, path) => {
        const D = X.map((_, i) => [1, ...T.subarray(3 * i, 3 * i + count)]);
        const fit_ = times(D, solve(D, Y));
        const s2_ = variance(Y, fit_, D.length - count - 1);
        holds("Cook's distance by deletion", within(cook(result, path), D.flatMap((_, i) => { const keep = (row, k) => k !== i; return change(fit_, times(D, solve(D.filter(keep), Y.filter(keep))), s2_, count + 1); }), expect.cookAbsTol));
      });
    }
    if (detector) {
      const plain_ = await model_.regressionInfluence(data_, { components: asked.components });
      holds("the detector's distances", asked.components.every((_, path) => same(list(cook(result, path)), list(cook(plain_, path)))) && result.criticalValue === expect.criticalValue && own.flat().every((path) => path.rows.every((row) => row.label === (row.cooksDistance > expect.criticalValue ? -1 : 1))));
    }
    if (expect.leverage) holds("leverage", own.every((paths_) => within(paths_[0].rows.map((row) => row.leverage), expect.leverage, expect.leverageAbsTol)));
    if (expect.leverageSum) holds("sum of leverages", within(own.map((paths_) => paths_[0].rows.reduce((sum, row) => sum + row.leverage, 0)), own.map(() => expect.leverageSum), expect.leverageSumAbsTol));
    if (expect.designRank) holds("rank", own.every((paths_) => paths_[0].designRank === expect.designRank[0]));
    if (expect.residualDf) holds("degrees of freedom", own.every((paths_) => paths_[0].residualDf === expect.residualDf[0]));
    if (kind === "pcr") holds("numbers of components", own.every((paths_) => same(paths_.map((path) => path.components), expect.counts)));
    if (expect.perfectFit) holds("one response that is fitted exactly", same(own.map((paths_) => paths_[0].perfectFit), expect.perfectFit[0]) && own[0][0].rows.every((row) => Number.isNaN(row.cooksDistance)) && own[1][0].rows.every((row) => row.defined));
    if (expect.allDefined) holds("defined", own.flat().every((path) => path.rows.every((row) => row.defined)));
    if (expect.allStatus) holds("refits", own.flat().every((path) => path.rows.every((row) => row.refitStatus === expect.allStatus)) && result.method === "refit");
    if (expect.definition) holds("definition", result.definition === expect.definition);
    if (wrong_.length) off.push(`${name}: ${wrong_.join(", ")}`);
  }
  check(`its ${linear.length} cases with ${Object.keys(LINEAR).map((kind) => `${kind}()`).join(" or ")} and two responses`, linear.length === 9 && !off.length, off.join("\n         "));

  const final = caseOf(theirs.regressionInfluence, "detectorDefaultSelectsFinalPathAndRequiresResponses");
  const e = matrixData(final.X, final.Y);
  const plain = await fitted({ components: 2 }, e);
  const [detector, everyPath, strict] = [await plain.cooksDistance(e), await plain.regressionInfluence(e), await plain.cooksDistance(e, { threshold: 0.3, components: [1] })];
  check("detectorDefaultSelectsFinalPathAndRequiresResponses, with the labels of each response", detector.criticalValue === 0.125 && same(list(cook(detector, 0)), list(cook(everyPath, 1))) && detector.perResponse.every((of) => of.paths.length === 1 && of.rows === of.paths[0].rows && of.rows.every((row) => row.label === (row.cooksDistance > 0.125 ? -1 : 1))) && detector.perResponse.some((of) => of.rows.some((row) => row.label === -1)) && strict.criticalValue === 0.3 && strict.threshold === 0.125 && same(list(cook(strict, 0)), list(cook(everyPath, 0))));

  const piped = caseOf(theirs.regressionInfluence, "plsPipelineRefitsMatchIndependentManualPredictions");
  const f = matrixData(piped.X, piped.Y);
  const whole = await fitted({ components: 2 }, f, pw.standardScale());
  const refit = await whole.regressionInfluence(f, { method: "refit", components: [2] });
  const rowsOf = ({ values }) => Array.from({ length: f.rows }, (_, i) => [values[2 * i], values[2 * i + 1]]);
  const all = rowsOf(await whole.predict(f));
  const s2 = refit.perResponse.map((of) => of.paths[0].errorVariance);
  const manual = [];
  for (let i = 0; i < f.rows; i++) manual.push(change(all, rowsOf(await (await fitted({ components: 2 }, f.take([...f.ids.keys()].filter((k) => k !== i)), pw.standardScale())).predict(f)), s2, refit.perResponse[0].paths[0].designRank));
  check("plsPipelineRefitsMatchIndependentManualPredictions: the scaler and the model refitted without each row", within(cook(refit, 0), manual, piped.expect.cookAbsTol) && refit.perResponse.every((of) => of.paths[0].rows.every((row) => row.refitStatus === "ok")) && refit.definition === "deleted-case-prediction-influence");
  const two = await whole.regressionInfluence(f, { method: "refit", refitRows: ["s3", "s7"] });
  check("... of the rows asked for alone the same", two.perResponse.every((of, j) => of.paths[1].rows.every((row, i) => ([2, 6].includes(i) ? row.cooksDistance === refit.perResponse[j].paths[0].rows[i].cooksDistance : Number.isNaN(row.cooksDistance) && row.refitStatus === "not-requested"))));
  const refitted = await whole.sampleDiagnostics(new pw.Dataset({ ...f, roles: f.ids.map(() => "calibration") }), { method: "refit", response: 1 });
  check("... and in the outlier table", same(refitted.rows.map((row) => row.cooksDistance), refit.perResponse[1].paths[0].rows.map((row) => row.cooksDistance)) && refitted.method === "refit");

  const flatten = caseOf(theirs.studentizedResiduals, "studentizedMultipleResponsesFlattenSampleFirst");
  const g = matrixData(flatten.X, flatten.Y);
  const line = await fitted({ components: flatten.components }, g);
  const at = (await line.predict(matrixData(flatten.new.X, flatten.new.residual))).values;
  const news = matrixData(flatten.new.X, flatten.new.residual.map((row, i) => row.map((v, j) => v + at[2 * i + j])));
  const studentized = await line.studentizedResiduals(g, { dataset: news });
  check("studentizedMultipleResponsesFlattenSampleFirst", within(news.ids.flatMap((_, i) => studentized.perResponse.map((of) => of.rows[i].value)), flatten.new.expected, flatten.new.absTol ?? 1e-10) && same(studentized.responseNames, ["y1", "y2"]));
  const values = studentized.perResponse.flatMap((of) => of.calibration.map((row) => row.value)).sort((a, b) => a - b);
  const place = 0.95 * (values.length - 1);
  const limit = values[Math.floor(place)] + (place % 1) * (values[Math.ceil(place)] - values[Math.floor(place)]);
  check("the limit is one for all responses, the percentile of all their values", Math.abs(studentized.criticalValue - limit) < 1e-12 && studentized.perResponse.every((of) => of.criticalValue === studentized.criticalValue && of.calibration.every((row) => row.beyond === row.value > limit)) && studentized.perResponse[0].spread !== studentized.perResponse[1].spread && (await line.studentizedResiduals(g)).perResponse[1].rows === null);
  await refused("Cook's distance is of the calibration rows (differentCohortOrResponseFitIsRejected)", () => plain.cooksDistance(new pw.Dataset({ ...e, Y: e.Y.map((v, k) => (k === 5 ? v + 1 : v)) })), "NOT_CALIBRATION", undefined, "patworks:diagnostics:InfluenceCalibrationOnly");
}
{
  // The outlier table: which response, which rows need which references, and SampleDiagnosticsTest.m where it can have a second response
  const both = new pw.Dataset({ ...cal3, X: Float64Array.from([...cal3.X, ...test3.X]), Y: Float64Array.from([...cal3.Y, ...test3.Y]), ids: [...cal3.ids, ...test3.ids], roles: [...cal3.ids.map(() => "calibration"), ...test3.ids.map(() => "test")], sourceRows: [...cal3.sourceRows, ...test3.sourceRows] });
  const model = await fitted({ components: 4 }, cal3, pw.snv());
  const [first, second, last] = [await model.sampleDiagnostics(both), await model.sampleDiagnostics(both, { response: "Lactate" }), await model.sampleDiagnostics(both, { response: 2 })];
  check("the first response is that of the table when none is asked for, else the one by its name or place", same([first.response, second.response, last.response], numbers.responseNames) && same(second, await model.sampleDiagnostics(both, { response: 1 })) && second.rows.every((row, i) => row.reference === both.Y[3 * i + 1]));
  check("T², Q and the leverage are the same for each", ["t2", "q", "leverage"].every((key) => same(first.rows.map((row) => row[key]), last.rows.map((row) => row[key]))) && same(first.limits, last.limits));
  const residuals = await model.studentizedResiduals(cal3, { dataset: test3 });
  check("studentizedResidualIsTheDetectors, and Cook's distance that of cooksDistance()", same(second.rows.map((row) => row.studentizedResidual), [...residuals.perResponse[1].calibration, ...residuals.perResponse[1].rows].map((row) => row.value)) && same(second.rows.slice(0, 26).map((row) => row.cooksDistance), (await model.cooksDistance(cal3)).perResponse[1].rows.map((row) => row.cooksDistance)));
  const lacking = (...places) => new pw.Dataset({ ...both, Y: both.Y.map((v, k) => (places.includes(k) ? NaN : v)) });
  const [here, there] = [await model.sampleDiagnostics(lacking(3 * 28 + 1), { response: "Lactate" }), await model.sampleDiagnostics(lacking(3 * 28 + 1))];
  const [{ reference, predicted, residual, studentizedResidual, t2 }] = [here.rows[28]];
  check("missingTestReferenceGivesNaN, of that response alone", [reference, residual, studentizedResidual].every(Number.isNaN) && predicted === second.rows[28].predicted && t2 === second.rows[28].t2 && same(there, first) && same(here.rows.filter((_, i) => i !== 28), second.rows.filter((_, i) => i !== 28)));
  await refused("a training row needs the reference of every response", () => model.sampleDiagnostics(lacking(3 * 4 + 1)), "NON_FINITE", "Every training row needs a finite reference value of every response: C5.");
  await refused("a response that is not there", () => model.sampleDiagnostics(both, { response: "Fat" }), "UNKNOWN_RESPONSE", 'No response is called "Fat" (Glucose, Lactate, Cells).');
  await refused("... by its place", () => model.sampleDiagnostics(both, { response: 3 }), "UNKNOWN_RESPONSE", "There is no response 3, counted from 0 (Glucose, Lactate, Cells).");
  await refused("... several at once", () => model.sampleDiagnostics(both, { response: ["Lactate", "Cells"] }), "INVALID_OPTION", 'response of sampleDiagnostics() must be the name of a response or its place, counted from 0; got ["Lactate","Cells"].');
  await refused("... an option it does not have", () => model.sampleDiagnostics(both, { target: 1 }), "INVALID_OPTION");
  const order = [2, 0, 1];
  const turned = new pw.Dataset({ ...both, Y: both.Y.map((_, k) => both.Y[3 * Math.floor(k / 3) + order[k % 3]]), responseNames: order.map((j) => numbers.responseNames[j]), responseUnits: order.map((j) => numbers.responseUnits[j]) });
  const turnedCal = turned.role("calibration");
  check("the references are found by their names", same(await model.sampleDiagnostics(turned, { response: "Lactate" }), second) && same(await model.cooksDistance(turnedCal), await model.cooksDistance(cal3)) && same(await model.studentizedResiduals(turnedCal), await model.studentizedResiduals(cal3)) && same(await model.plsInnerRelations(turnedCal), await model.plsInnerRelations(cal3)));
  for (const method of ["sampleDiagnostics", "studentizedResiduals", "regressionInfluence", "cooksDistance", "plsInnerRelations"]) await refused(`${method}() needs all of them`, () => model[method](method === "sampleDiagnostics" ? both.response("Lactate") : cal3.response("Lactate")), "UNKNOWN_RESPONSE", `${method}() needs the references of all that the model predicts, 3 ("Glucose", "Lactate", "Cells"), and data has "Lactate". Give data with all of them.`);

  // One response given three times: the numbers of its own model
  const twice = (d) => new pw.Dataset({ ...d, Y: d.Y.map((_, k) => d.Y[k - (k % 3)]) });
  const [many, one] = [await fitted({ components: 4 }, twice(cal3)), await fitted({ components: 4 }, cal3.response("Glucose"))];
  const glucose = both.response("Glucose");
  const alike = (a, b) => (typeof b === "number" ? Object.is(a, b) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)) : b !== null && typeof b === "object" ? Object.keys(b).every((key) => alike(a?.[key], b[key])) : a === b);
  const [ownCal, ownTest] = [glucose.role("calibration"), glucose.role("test")];
  const wrong = [];
  for (const options of [{}, { method: "refit" }, { components: [2] }]) for (const method of ["regressionInfluence", "cooksDistance"]) {
    const [a, b] = [await many[method](twice(cal3), options), await one[method](ownCal, options)];
    if (!a.perResponse.every(({ response: _, ...of }) => alike(of, b) && same(Object.keys(of).sort(), Object.keys(b).sort()))) wrong.push(`${method}(${JSON.stringify(options)})`);
  }
  const [a, b] = [await many.studentizedResiduals(twice(cal3), { dataset: twice(test3) }), await one.studentizedResiduals(ownCal, { dataset: ownTest })];
  // (three copies of each value: the percentile lies at another place among them)
  if (!a.perResponse.every(({ response: _, criticalValue: _limit, ...of }) => ["calibration", "rows"].every((key) => alike(of[key].map((row) => row.value), b[key].map((row) => row.value))) && alike(of.spread, b.spread))) wrong.push("studentizedResiduals()");
  for (const response of [0, 2]) {
    const { response: _, ...table } = await many.sampleDiagnostics(twice(both), { response });
    if (!alike(table, await one.sampleDiagnostics(glucose))) wrong.push(`sampleDiagnostics(${response})`);
  }
  // SampleDiagnosticsTest.m's rankDeficientPLSUsesItsStableComponentsThroughout: spectra of rank 2, a model asked for 3
  const thin = Array.from({ length: 12 }, (_, i) => { const [u, v] = [Math.sin(i), Math.cos(1.7 * i)]; return [u, v, u + v, u - 2 * v, 3 * u]; });
  const deficient = matrixData(thin, thin.map(([u, v], i) => Array(3).fill(2 * u - v + 0.1 * Math.sin(5 * i))), { roles: thin.map((_, i) => (i < 10 ? "calibration" : "test")) });
  const [three_, single] = [deficient, deficient.response("y1")];
  const [manyThin, oneThin] = [await fitted({ components: 3 }, three_.role("calibration")), await fitted({ components: 3 }, single.role("calibration"))];
  const withoutQ = (table) => ({ ...table, rows: table.rows.map(({ reducedQ: _, ...row }) => row) }); // (Q is rounding here, over a limit of 0)
  const { response: _named, ...thinTable } = await manyThin.sampleDiagnostics(three_, { response: "y2" });
  if (thinTable.limits.stableComponents !== 2 || !alike(withoutQ(thinTable), withoutQ(await oneThin.sampleDiagnostics(single))) || !thinTable.rows.slice(0, 10).every((row) => Number.isFinite(row.cooksDistance))) wrong.push("sampleDiagnostics() of fewer stable components");
  check("a response given three times has in each the numbers and the fields of its own model, to 1e-9", !wrong.length, wrong.join("; "));

  // Rows that the model left out, and what it is given and read at once
  const omitting = await fitted({ components: 3, missingY: "omit" }, new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => ([4, 30].includes(k) ? NaN : v)) }));
  const gappy = lacking(4, 30);
  const table = await omitting.sampleDiagnostics(gappy, { trainingRows: omitting.calibration.ids, response: "Cells" });
  await refused("the rows a model left out are no training rows", () => omitting.sampleDiagnostics(gappy), "NON_FINITE", 'Every training row needs a finite reference value of every response: C2, C11. The model learned without such rows (missingY: "omit"): give those it learned from, { trainingRows: model.calibration.ids }.');
  check("... and are judged as new ones beside them", table.rows.filter((row) => !row.training).length === 11 && Number.isFinite(table.rows[1].studentizedResidual) && Number.isNaN(table.rows[1].cooksDistance));
  const changing = new pw.Dataset({ ...cal3, Y: cal3.Y.slice() });
  const waiting = ["cooksDistance", "studentizedResiduals", "plsInnerRelations"].map((method) => model[method](changing));
  changing.Y.fill(0);
  const still = [await model.cooksDistance(cal3), await model.studentizedResiduals(cal3), await model.plsInnerRelations(cal3)];
  check("the references are read when they are called", same(await Promise.all(waiting), still));
}

// ------------------------------------------------------------ models of each response by itself

console.log("\nModels that learn each response by itself\n");
{
  const names = numbers.responseNames;
  const channels = [2, 9, 17, 24, 30];
  /** Each of them, what goes before it, and its methods that need no word of their own below. */
  const TRIED = {
    "pcr()": [[pw.snv(), pw.pcr({ components: 4 })], ["transform", "diagnostics", "latentDiagnostics", "modelContributions"]],
    "pcr() without an intercept": [[pw.standardScale(), pw.pcr({ components: 3, fitIntercept: false, scale: true })], ["transform", "latentDiagnostics"]],
    "mlr()": [[pw.selectFeatures({ features: channels }), pw.mlr()], []],
    "mlr() on more channels than rows": [[pw.mlr({ scale: true })], []],
    "lssvm()": [[pw.snv(), pw.lssvm()], []],
    "lssvm() with the linear kernel": [[pw.lssvm({ kernel: "linear", gamma: 50 })], []],
    "knnRegression()": [[pw.snv(), pw.knnRegression({ neighbors: 4, distanceWeight: "inverse" })], ["neighbors"]],
    "knnRegression() by Mahalanobis distances": [[pw.knnRegression({ neighbors: 40, distance: "mahalanobis", distanceWeight: "squaredinverse" })], ["neighbors"]],
    "svr()": [[pw.snv(), pw.svr({ boxConstraint: 10 })], []],
    "svr() of the type nu with the linear kernel": [[pw.pca({ numComponents: 3 }), pw.svr({ type: "nu", kernel: "linear", tolerance: 1e-6 })], []],
    "svr() that stops too early": [[pw.svr({ maxIterations: 3 })], []],
    "gaussianProcess() without random starts": [[pw.pca({ numComponents: 3 }), pw.gaussianProcess({ numRestarts: 0, ard: true, maxIterations: 40 })], []],
    "gaussianProcess() with settings as given": [[pw.snv(), pw.gaussianProcess({ optimize: false, kernel: "matern52", noiseSD: 0.3 })], []],
  };
  const both = new pw.Dataset({ ...cal3, X: Float64Array.from([...cal3.X, ...test3.X]), Y: Float64Array.from([...cal3.Y, ...test3.Y]), ids: [...cal3.ids, ...test3.ids], roles: [...cal3.ids.map(() => "calibration"), ...test3.ids.map(() => "test")], sourceRows: [...cal3.sourceRows, ...test3.sourceRows] });
  const average = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
  const close = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]) || Math.abs(v - b[i]) <= 1e-13 * Math.abs(b[i]));
  const place = (values, j) => list(values).filter((_, k) => k % q3 === j);
  /** Whether `a` has the fields of `b`, each to the last bit. */
  const equal = (a, b) => same(Object.keys(a).sort(), Object.keys(b).sort()) && Object.keys(b).every((key) => inWords(a[key]) === inWords(b[key]));
  const drop = (object, ...keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
  /** What is said of the fits, as models of one response say it, with the name of that response before it (a warning) or within it (a doubt). */
  const saidOf = (ones, field) => new Set(ones.flatMap((one, j) => (one[field] ?? []).map((text) => (text.startsWith("ard: true") ? text : field === "doubts" ? text.replace("the solver", `the solver for ${JSON.stringify(names[j])}`) : `${JSON.stringify(names[j])}: ${text}`))));
  const WITH_MACHINES = ["SVR", "GaussianProcess"];
  for (const [name, [steps, methods]] of Object.entries(TRIED)) {
    const template = P(...steps);
    const { op } = steps.at(-1);
    const wrong = [];
    const holds = (what, ok) => ok || wrong.push(what);
    const all = await template.fit(cal3);
    const ones = await Promise.all(names.map((one) => template.fit(cal3.response(one))));
    const predicted = await all.predict(test3);
    holds("its names and units", same([all.responseNames, all.responseUnits, predicted.cols, predicted.rows], [names, numbers.responseUnits, 3, 9]) && !("responseName" in all) && !("responseUnit" in all));
    const machines = WITH_MACHINES.includes(op);
    const HELD = ["responseName", "responseUnit", "responseNames", "responseUnits", "coef", "intercept", "details", "model", "preprocessor", ...(machines ? ["warnings", "doubts"] : [])];
    if (machines) for (const field of ["warnings", "doubts"]) holds(`its ${field}`, same([...new Set(all[field] ?? [])].sort(), [...saidOf(ones, field)].sort()));
    holds("what it tells of the fit", equal(drop(all, ...HELD), drop(ones[0], ...HELD)));
    const evaluated = await pw.evaluate(test3, predicted);
    for (const [j, one] of ones.entries()) {
      const [response, own] = [names[j], test3.response(names[j])];
      holds("predictions", equal(predicted.response(response), await one.predict(own)));
      if (all.coef) holds("coefficients", same(list(all.coef.subarray(j * one.coef.length, (j + 1) * one.coef.length)), list(one.coef)) && all.intercept[j] === one.intercept);
      if (op === "LSSVM" || machines) holds("details", equal({ ...drop(all.details, "perResponse"), ...drop(all.details.perResponse[j], "response") }, one.details) && all.details.perResponse[j].response === response);
      if (machines) {
        holds("details of all", all.details.converged === ones.every((one) => one.details.converged) && !Object.keys(all.details).some((key) => key !== "converged" && key in all.details.perResponse[j]));
        const [{ perResponse, ...d }, ofOne] = [await all.diagnostics(test3), await one.diagnostics(own)];
        const ofRows = ["predictions", "residuals", "predictionSD", "standardizedResiduals"].filter((key) => key in ofOne);
        holds("diagnostics()", ofRows.every((key) => same(place(d[key], j), list(ofOne[key]))) && equal(drop(perResponse[j], "response"), drop(ofOne, "ids", "squaredResiduals", "warnings", ...ofRows)) && perResponse[j].response === response && same([d.ids, d.rows, d.cols, d.responseNames, d.converged], [ofOne.ids, 9, 3, names, all.details.converged]));
        holds("the squares of a row", list(d.squaredResiduals).every((v, i) => Math.abs(v - names.reduce((sum, _, k) => sum + d.residuals[3 * i + k] ** 2, 0)) <= 1e-13 * v));
        if (op === "GaussianProcess") for (const options of [{}, { coverage: 0.8, includeNoise: false }]) {
          const { responseName, responseUnit, ...interval } = (await all.predictInterval(test3, options)).response(response);
          holds("predictInterval()", equal(interval, await one.predictInterval(own, options)) && responseName === response && responseUnit === numbers.responseUnits[j]);
        }
      }
      if (op === "pcr") {
        const [path, ofOne] = [await all.predictPath(test3), await one.predictPath(own)];
        holds("predictPath()", path.values.length === ofOne.values.length && ofOne.values.every((v, a) => same(place(path.values[a], j), list(v))));
        const [latents, latentsOfOne] = [await all.latentVariables(), await one.latentVariables()];
        holds("latentVariables()", equal(drop(latents, "scoreCoefficients", "responseNames"), drop(latentsOfOne, "scoreCoefficients")) && same(place(latents.scoreCoefficients, j), list(latentsOfOne.scoreCoefficients)) && same(latents.responseNames, names));
        if (steps.at(-1).fitIntercept) for (const options of [{}, { method: "refit", confidence: 0.9 }]) {
          const { response: of, ...table } = await all.sampleDiagnostics(both, { ...options, response });
          holds("sampleDiagnostics()", of === response && equal(table, await one.sampleDiagnostics(both.response(response), options)));
        }
      }
      if (all.coef) {
        for (const [method, options] of [["regressionInfluence", {}], ["regressionInfluence", { method: "refit", refitRows: ["C3", "C9"] }], ["cooksDistance", { threshold: 0.3 }]]) {
          const { perResponse, responseNames: _, ...shared } = await all[method](cal3, options);
          const ofOne = await one[method](cal3.response(response), options);
          holds(`${method}()`, equal(drop(perResponse[j], "response"), ofOne) && perResponse[j].response === response && Object.keys(shared).every((key) => inWords(shared[key]) === inWords(ofOne[key])));
        }
        const [d, ofOne] = [await all.predictionDiagnostics(test3), await one.predictionDiagnostics(own)];
        holds("predictionDiagnostics()", same([place(d.predictions, j), place(d.residuals, j)], [list(ofOne.predictions), list(ofOne.residuals)]) && equal(drop(d.metrics[j], "response"), ofOne.metrics));
      }
    }
    for (const method of methods) holds(`${method}()`, equal(await all[method](test3), await ones[0][method](test3.response(names[0]))));
    if (all.coef) holds("score()", Math.abs((await all.score(test3)) - average(await Promise.all(ones.map((one, j) => one.score(test3.response(names[j])))))) <= 1e-13 && Math.abs((await all.score(test3)) - evaluated.r2) <= 1e-12);
    const apart = await all.predict(holes, { onError: "row" });
    for (const [j, one] of ones.entries()) holds('onError: "row"', equal(apart.response(names[j]), await one.predict(holes.response(names[j]), { onError: "row" })) && same(apart.failed.map(({ row }) => row), gapRows));

    // Cross-validation, by the folds of one response
    const weights = cal3.ids.map((_, i) => 1 + (i % 3));
    for (const options of [{ folds: 5 }, { method: "kfold", folds: 4, seed: 3, scoring: "mae", weights, aggregation: "mean-fold" }]) {
      const cv = await pw.crossValidate(template, cal3, options);
      const own = [];
      for (const one of names) own.push(await pw.crossValidate(template, cal3.response(one), options));
      for (const [j, one] of own.entries()) {
        holds("crossValidate()", equal(cv.predictions.response(names[j]), one.predictions) && close([cv.rmsePerResponse[j]], [one.rmse]) && same([cv.foldIds, cv.numFolds, cv.components], [one.foldIds, one.numFolds, one.components]) && (name.includes("too early") || same(cv.warnings.filter((text) => !text.startsWith("rmse is the mean")), one.warnings)));
        if (one.rmsecv) {
          holds("... its curves", close(cv.rmsecvPerResponse[j], one.rmsecv) && close(cv.rmsecPerResponse[j], one.rmsec) && one.outOfFold.every((v, a) => same(place(cv.outOfFold[a], j), list(v))) && cv.outOfFold.length === one.outOfFold.length);
          if (!options.scoring) holds("... its numbers of components", (cv.bestComponentsPerResponse?.[j] ?? null) === one.bestComponents);
        } else holds("... without a curve", [cv.rmsecv, cv.rmsec, cv.bestComponents].every((v) => v === null) && !("outOfFold" in cv) && !("rmsecvPerResponse" in cv) && !("curveNote" in cv));
      }
      holds("... the means of them", close([cv.rmse], [average(own.map((one) => one.rmse))]) && (!cv.rmsecv || close(cv.rmsecv, own[0].rmsecv.map((_, a) => average(own.map((one) => one.rmsecv[a]))))) && (op === "pcr" ? options.scoring || cv.bestComponents === cv.rmsecv.indexOf(Math.min(...cv.rmsecv)) + 1 : cv.bestComponents === null));
      if (options.scoring) holds("... its scores", close([cv.score, ...cv.foldScores], [average(own.map((one) => one.score)), ...own[0].foldScores.map((_, k) => average(own.map((one) => one.foldScores[k])))]));
      else holds("... a warning of units", cv.warnings.some((text) => text.startsWith(op === "pcr" ? "rmse is the mean over responses in different units, so the one with the largest numbers decides it and bestComponents." : "rmse is the mean over responses in different units, so the one with the largest numbers decides it. ")));
    }
    // The report on one of them
    const [report, ofOne] = [await pw.report.calibration(all, cal3, test3, { response: names[1] }), await pw.report.calibration(ones[1], cal3.response(names[1]), test3.response(names[1]))];
    // (How the model was built names the errors of all that it predicts.)
    const tables = ({ files, figures }) => Object.entries(files).filter(([file]) => file.endsWith(".csv") && !figures.find(({ figure }) => figure.kind === "pipeline").dataFiles.includes(file));
    const drawn = ({ figures }) => figures.map(({ caption }) => caption);
    holds("... its figures", same(drawn(report), drawn(ofOne)) && ofOne.figures.length > 4 && report.figures.find(({ figure }) => figure.kind === "pipeline").figure.info.metrics?.rmse[1] === ofOne.figures.find(({ figure }) => figure.kind === "pipeline").figure.info.metrics?.rmse[0]);
    holds("report.calibration()", tables(ofOne).length > 3 && same(tables(report), tables(ofOne)) && same(report.metrics, ofOne.metrics) && (name.includes("too early") || same(report.checks, ofOne.checks))); // (what is said of a solver names its response)
    const gateway = await pw.predictionGateway(all, { response: 1 });
    holds("predictionGateway()", same(list((await gateway.predict(test3)).values), list((await (await pw.predictionGateway(ones[1])).predict(test3.response(names[1]))).values)));

    // A search, a permutation test and a recipe
    const options = { folds: 5 };
    const cv = await pw.crossValidate(template, cal3, options);
    const changed = (k) => P(...steps.slice(0, -1), op === "pcr" ? pw.pcr({ ...drop(steps.at(-1), "op", "version"), components: k }) : steps.at(-1));
    const search = await pw.gridSearch(({ k }) => changed(k), { k: [1, 3] }, cal3, options);
    holds("gridSearch()", close(search.results.map((r) => r.score), op === "pcr" ? [cv.rmsecv[0], cv.rmsecv[2]] : [cv.rmse, cv.rmse]) && search.bestEstimator.responseNames.length === 3 && search.numCrossValidations === (op === "pcr" ? 1 : 2));
    const orders = [cal3.ids.map((_, i) => (i * 7) % 26)];
    const shuffled = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[3 * orders[0][Math.floor(k / 3)] + (k % 3)]) });
    const test = await pw.permutationTest(template, cal3, { permutations: orders, cv: options });
    holds("permutationTest()", close([test.observedStatistic, ...test.nullStatistics], [cv.rmse, (await pw.crossValidate(template, shuffled, options)).rmse]));
    const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => changed(k), { k: [2] }, train, inner), cal3, { folds: 3 });
    holds("nestedValidate()", close([nested.score], [(await pw.crossValidate(changed(2), cal3, { folds: 3 })).rmse]));
    const opened = pw.openRecipe(JSON.stringify(pw.recipe({ study: new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") }), window: [1000, 1330], template })));
    holds("a recipe", same(opened.recipe.input.responses.map((r) => r.name), names) && same(list((await (await opened.template.fit(cal3)).predict(test3)).values), list(predicted.values)));

    // What it refuses
    const refusal = async (what, run, code, start) => {
      const error = await errorOf(run);
      holds(`${what}: ${error?.code} ${error?.message}`, error?.code === code && error.message.startsWith(start));
    };
    const script = contract.scriptName(op);
    await refusal("a missing reference", () => template.fit(new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 13 ? NaN : v)) })), "NON_FINITE", `${script} needs a finite reference value of every response, and these rows lack one: C5. Leave them out with data.whereReferences().`);
    await refusal("one row", () => template.fit(cal3.take([0])), op === "pcr" ? "COMPONENTS_UNAVAILABLE" : (await errorOf(() => template.fit(cal3.take([0]).response(names[0]))))?.code, (await errorOf(() => template.fit(cal3.take([0]).response(names[0]))))?.message);
    if (["knnRegression", "GaussianProcess"].includes(op)) await refusal("exportModel()", () => pw.exportModel(all), "UNSUPPORTED_EXPORT", `exportModel() takes a fitted pls(), pcr(), mlr(), lssvm(), svr() or svmda() pipeline, a fitted pca() or fitSteps(); a ${op} pipeline cannot be exported.`);
    else if (name.includes("too early")) await refusal("exportModel()", () => pw.exportModel(all, { allowTrainingData: true }), "NOT_CONVERGED", "This support vector machine is not exported: ");
    else holds("exportModel()", same(await pw.exportModel(all, { allowTrainingData: true }).then(({ report }) => [report.numOutputs, report.responseNames]), [3, names])); // (its numbers: tools/check_export.mjs)
    if (all.coef) {
      const variance = [0.04, 1e-6, 900];
      const cv_ = await pw.crossValidate(template, cal3, options);
      // (The scores of an mlr() are all the spectra: here only what is given counts, and with more channels than rows no residual is left.)
      for (const given of [{ spectralVariance: 1e-4 }, { spectralVariance: 1e-4, responseVariance: variance }, { spectralVariance: 1e-4, cvPredictions: cv_.predictions, test: test3, multiplier: null, alpha: 0.01 }, { blankSpectra: test3, test: test3, legacy: true }, {}]) {
        const ownOf = (j) => ({ ...given, ...(given.responseVariance ? { responseVariance: variance[j] } : {}), ...(given.cvPredictions ? { cvPredictions: cv_.predictions.response(names[j]) } : {}), ...(given.test ? { test: test3.response(names[j]) } : {}) });
        const own = await Promise.all(ones.map(async (one, j) => { try { return await pw.limitOfDetection(one, cal3.response(names[j]), ownOf(j)); } catch (error) { return error; } }));
        const several = await pw.limitOfDetection(all, cal3, given).catch((error) => error);
        const what = `limitOfDetection(${Object.keys(given).join()})`;
        if (own[0] instanceof Error) holds(`${what} is refused as with one response: ${several.message}`, several.code === own[0].code && several.message === own[0].message);
        else {
          const { perResponse, ...shared } = several;
          for (const [j, one] of own.entries()) holds(what, Object.entries(perResponse[j]).every(([key, value]) => (key === "response" ? value === names[j] : equal(value, one[key]))) && Object.entries(drop(shared, "responseNames", "responseUnits")).every(([key, value]) => equal(value, one[key])) && Object.keys(one).every((key) => key === "responseName" || key in perResponse[j] || key in shared));
          holds(`${what} of one of them`, equal((await pw.limitOfDetection(all, cal3, { ...given, response: "Cells" })).perResponse, [perResponse[2]]));
        }
      }
    } else {
      const [theirs, ours] = [await errorOf(() => pw.limitOfDetection(ones[0], cal3.response(names[0]))), await errorOf(() => pw.limitOfDetection(all, cal3))];
      holds(`limitOfDetection() is refused as with one response: ${ours?.message}`, theirs?.code === "UNSUPPORTED_MODEL" && theirs.code === ours?.code && theirs.message === ours.message);
    }
    {
      const corrected = await pw.correctBias(all, test3);
      for (const [j, name] of names.entries()) {
        const { statistics, model } = await pw.correctBias(ones[j], test3.response(name));
        holds("correctBias()", equal((await corrected.model.predict(test3)).response(name), await model.predict(test3)) && corrected.statistics.slope[j] === statistics.slope);
      }
    }
    for (const method of ["vip", "selectivityRatio"]) {
      const [theirs, ours] = [await errorOf(() => ones[0][method]?.()), await errorOf(() => all[method]?.())];
      holds(`${method}() is refused as with one response: ${ours?.message}`, theirs?.code === ours?.code && theirs?.message === ours?.message);
    }
    // PATworks' fittedPLS.m takes a PLS or a PLSDA alone.
    for (const step of ["vipSelector", "srSelector"]) {
      const [theirs, ours] = [await errorOf(() => pw[step](ones[0])), await errorOf(() => pw[step](all))];
      holds(`${step}() is refused as with one response: ${ours?.message}`, ours?.details?.id === "patworks:featureSelection:InvalidModel" && theirs?.code === ours.code && theirs.message === ours.message.replace("FittedSeveral", "Fitted")); // (it names the object)
    }
    for (const method of ["studentizedResiduals", "plsInnerRelations", ...(op === "mlr" ? ["transform", "predictPath", "diagnostics", "latentVariables", "sampleDiagnostics", "latentDiagnostics", "modelContributions"] : [])]) {
      const [theirs, ours] = [await errorOf(() => ones[0][method]?.(cal3.response(names[0]))), await errorOf(() => all[method]?.(cal3))];
      holds(`${method}() is refused as with one response: ${ours?.message}`, theirs?.code === ours?.code && theirs?.message === ours?.message);
    }
    const waiting = all.predict(test3);
    all.dispose();
    all.dispose();
    holds("dispose()", same(list((await waiting).values), list(predicted.values)));
    await refusal("... after which it is gone", () => all.predict(test3), "STALE_HANDLE", "This fitted");
    check(`${name}: of each response all that a model of it alone gives, and the refusals`, !wrong.length, [...new Set(wrong)].join("\n         "));
  }

  // NumPy, relative to the largest value of a response
  const largest = {};
  const far = [];
  const numpy = (what, kind, actual, expected, tolerance = numbers.tolerance) => {
    for (let j = 0; j < q3; j++) {
      const [a, b] = [place(actual, j), expected.filter((_, k) => k % q3 === j)];
      const off = Math.max(...a.map((v, i) => Math.abs(v - b[i]))) / Math.max(...b.map(Math.abs));
      largest[kind] = Math.max(largest[kind] ?? 0, off);
      if (!(off <= tolerance) || actual.length !== expected.length) far.push(`${what}, ${names[j]}: ${off}`);
    }
  };
  const byRow = (rows) => rows[0].map((_, i) => rows.map((row) => row[i])).flat(); // (a list per response, turned)
  const turned = (flat) => byRow(names.map((_, j) => list(flat).slice((j * flat.length) / q3, ((j + 1) * flat.length) / q3)));
  const features = (at) => (at.length === numbers.channels ? [] : [pw.selectFeatures({ features: at })]);
  for (const [k, c] of numbers.separate.pcr.entries()) {
    const model = await P(pw.pcr({ components: A, fitIntercept: c.fitIntercept, scale: c.scale })).fit(cal3);
    (await model.predictPath(test3)).values.forEach((v, a) => numpy(`pcr ${k}, ${a + 1} components`, "pcr()", v, c.path[a]));
    numpy(`pcr ${k}, coefficients`, "pcr()", turned(model.coef), turned(c.coefficients));
    if (c.fitIntercept) numpy(`pcr ${k}, intercepts`, "pcr()", model.intercept, c.intercept);
    else if (!model.intercept.every((v) => v === 0)) far.push(`pcr ${k}: an intercept`);
    if (!within(model.explainedVarianceRatio, c.explainedVarianceRatio, 1e-12)) far.push(`pcr ${k}: explainedVarianceRatio`);
  }
  for (const [k, c] of numbers.separate.mlr.entries()) {
    const model = await P(...features(c.channels), pw.mlr({ fitIntercept: c.fitIntercept, scale: c.scale })).fit(cal3);
    numpy(`mlr ${k}`, "mlr()", (await model.predict(test3)).values, c.predictions);
    numpy(`mlr ${k}, coefficients`, "mlr()", turned(model.coef), turned(c.coefficients));
    if (model.rank !== c.rank) far.push(`mlr ${k}: rank ${model.rank}, not ${c.rank}`);
  }
  for (const [k, c] of numbers.separate.lssvm.entries()) {
    const model = await P(pw.lssvm({ kernel: c.kernel, gamma: c.gamma, kernelScale: c.kernelScale, scale: c.scale, degree: c.degree })).fit(cal3);
    const { perResponse, fittedKernelScale } = model.details;
    numpy(`lssvm ${k}`, "lssvm()", (await model.predict(test3)).values, c.predictions);
    for (const key of ["alpha", "looResiduals"]) numpy(`lssvm ${k}, ${key}`, "lssvm()", byRow(perResponse.map((own) => own[key])), c[key]);
    numpy(`lssvm ${k}, bias`, "lssvm()", perResponse.map((own) => own.bias), c.bias);
    if (c.coefficients) {
      // (Sums of the spectra times alpha, which is gamma = 50 times the residuals: what cancels costs digits that the predictions keep.)
      numpy(`lssvm ${k}, coefficients`, "its coefficients", byRow(perResponse.map((own) => own.coef)), turned(c.coefficients), 1e-11);
      const byCoef = test3.ids.flatMap((_, i) => perResponse.map(({ coef, intercept }) => coef.reduce((sum, b, v) => sum + b * test3.X[i * numbers.channels + v], intercept)));
      numpy(`lssvm ${k}, its predictions by the coefficients (linearKernelGivesOriginalUnitCoefficients)`, "lssvm()", byCoef, c.predictions);
    }
    if (!(c.fittedKernelScale === null ? fittedKernelScale === null : Math.abs(fittedKernelScale / c.fittedKernelScale - 1) < 1e-13)) far.push(`lssvm ${k}: kernel scale ${fittedKernelScale}`);
  }
  for (const [k, c] of numbers.separate.knn.entries()) {
    const model = await P(pw.knnRegression({ neighbors: c.neighbors, distance: c.distance, distanceWeight: c.distanceWeight, scale: c.scale })).fit(cal3);
    numpy(`knn ${k}`, "knnRegression()", (await model.predict(test3)).values, c.predictions);
    if (!same((await model.neighbors(test3)).neighbors, c.nearest.map((row) => row.map((i) => cal3.ids[i])))) far.push(`knn ${k}: other neighbours`);
  }
  check(`NumPy: ${Object.entries(largest).map(([kind, off]) => `${kind} ${off.toExponential(1)}`).join(", ")} of the largest value`, !far.length, far.join("\n         "));

  // NativeMixturesTest.m, mlrMatchesIndependentInterceptLeastSquares; pcrAllComponentsAgreeWithMlr with a second response
  const t = Array.from({ length: 9 }, (_, i) => i + 1);
  const seven = t.slice(0, 7).map((v) => [v, Math.sin(v)]);
  const exact = seven.map(([a, b]) => [2 + 3 * a - 2 * b, -1 + 4 * a + 0.5 * b]);
  const line = matrixData(seven, exact);
  const mlr = await P(pw.mlr()).fit(line);
  check("mlrMatchesIndependentInterceptLeastSquares", within((await mlr.predict(line)).values, exact, 1e-11) && Math.abs((await mlr.score(line)) - 1) <= 1e-12 && within(mlr.coef, [3, -2, 4, 0.5], 1e-11) && within(mlr.intercept, [2, -1], 1e-11));
  const waves = t.map((v) => [v, Math.sin(v), Math.cos(v)]);
  const three_ = matrixData(waves, waves.map(([a, b, c]) => [2 + 3 * a - 2 * b + 0.5 * c, Math.sin(5 * a)]));
  check("pcrAllComponentsAgreeWithMlr", within((await (await P(pw.pcr({ components: 3 })).fit(three_)).predict(three_)).values, list((await (await P(pw.mlr()).fit(three_)).predict(three_)).values), 1e-11));

  // LSSVMTest.m, closedFormLeaveOneOutEqualsExplicitRefits, on data of its form (its random numbers are MATLAB's)
  const X = Array.from({ length: 18 }, (_, i) => [2 * ((i * 0.618034 + 0.31) % 1) - 1, 2 * ((i * 0.754878 + 0.77) % 1) - 1]);
  const pair = matrixData(X, X.map(([a, b], i) => [Math.sin(3 * a) + b + 0.05 * Math.sin(17 * i), a - 2 * b * b]));
  const unlike = [];
  for (const kernel of ["rbf", "polynomial", "linear"]) {
    const template = P(pw.lssvm({ gamma: 3, kernel, kernelScale: 1.1, degree: 2, scale: false }));
    const { perResponse } = (await template.fit(pair)).details;
    const explicit = [];
    for (let i = 0; i < 18; i++) {
      const { values } = await (await template.fit(pair.take([...Array(18).keys()].filter((k) => k !== i)))).predict(pair.take([i]));
      explicit.push([0, 1].map((j) => pair.Y[2 * i + j] - values[j]));
    }
    perResponse.forEach((own, j) => {
      const left = explicit.map((row) => row[j]);
      if (!within(own.looResiduals, left, 1e-9) || !within(own.looPredictions, left.map((v, i) => pair.Y[2 * i + j] - v), 1e-9) || !within([own.rmseLoo], [Math.sqrt(left.reduce((sum, v) => sum + v * v, 0) / 18)], 1e-9)) unlike.push(`${kernel}, ${own.response}`);
    });
  }
  check("closedFormLeaveOneOutEqualsExplicitRefits, of both responses with three kernels", !unlike.length, unlike.join("; "));

  // A dataset that is changed after the call
  const changing = new pw.Dataset({ ...cal3, Y: cal3.Y.slice() });
  const [before, promise] = [await P(pw.pcr({ components: 3 })).fit(cal3), P(pw.pcr({ components: 3 })).fit(changing)];
  changing.Y.fill(0);
  check("the references are read when fit() is called", same([list((await promise).coef), (await promise).intercept], [list(before.coef), before.intercept]));
}

// ------------------------------------------------------------ rows without a reference

console.log("\nRows without a reference: missingY\n");
/** A generator of normal numbers with a seed (mulberry32, Box-Muller). */
const normals = (seed) => {
  const uniform = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
};
/** The data of MissingDataTest.m, lowRankData(0.05): 30 rows of rank 3 on 12 variables with an offset and noise, made as there from other random numbers. */
const lowRank = (() => {
  const draw = normals(42);
  const rows = (n, make) => Array.from({ length: n }, make);
  const loadings = rows(12, () => [draw(), draw(), draw()]);
  const offset = rows(12, () => 10 + draw());
  const T = rows(30, () => [5 * draw(), 3 * draw(), 2 * draw()]);
  const X = T.map((t) => loadings.map((l, j) => t[0] * l[0] + t[1] * l[1] + t[2] * l[2] + offset[j] + 0.05 * draw()));
  return { X, y: T.map((t) => t[0] - 0.5 * t[1] + 0.25 * t[2] + 0.05 * draw()) };
})();
/** Those data with the references `Y` of rows of one or several, and NaN at `missing` ([row, response], from 1 as in MATLAB). */
const lowRankData = (Y, missing, X = lowRank.X) => matrixData(X, Y.map((row, i) => row.map((v, j) => (missing.some(([r, c]) => r === i + 1 && c === j + 1) ? NaN : v))));
const [oneY, twoY] = [lowRank.y.map((v) => [v]), lowRank.y.map((v, i) => [v, 2 * v + lowRank.X[i][0]])];
{
  const d = lowRankData(oneY, [[3, 1], [8, 1]]);
  await refused("missingResponsesErrorByDefault", () => fitted({ components: 2 }, d), "NON_FINITE", undefined, "MATLAB:validators:mustBeFinite");
  const [omitted, reference] = [await fitted({ components: 2, missingY: "omit" }, d), await fitted({ components: 2 }, d.whereReferences())];
  const equal = async (a, b, rows) => within(a.coef, list(b.coef), 1e-12) && within([a.intercept].flat().flatMap((v) => (typeof v === "number" ? [v] : list(v))), [b.intercept].flat().flatMap((v) => (typeof v === "number" ? [v] : list(v))), 1e-12) && within((await a.predict(rows)).values, list((await b.predict(rows)).values), 1e-12);
  check("omitEqualsFittingOnCompleteRows", (await equal(omitted, reference, d)) && same([omitted.numOmittedRows, reference.numOmittedRows, omitted.omittedIds, reference.omittedIds], [2, 0, ["s3", "s8"], []]));
  const both = lowRankData(twoY, [[3, 1], [9, 2]]);
  const [several, ofKept] = [await fitted({ components: 2, missingY: "omit" }, both), await fitted({ components: 2 }, both.whereReferences())];
  check("omitDropsRowsWithAnyMissingResponse", (await equal(several, ofKept, both)) && same([several.numOmittedRows, several.omittedIds], [2, ["s3", "s9"]]));
  const none = (count) => lowRankData(oneY, oneY.map((_, i) => [i + 1, 1]).slice(count));
  await refused("... and no row without them all", () => fitted({ components: 2, missingY: "omit" }, none(0)), "TOO_FEW_SAMPLES", "pls() needs at least two calibration rows with a reference value of every response; 0 of these 30 have one.", "patworks:regression:TooFewSamples");
  await refused("... nor with one row", () => fitted({ components: 1, missingY: "omit" }, none(1)), "TOO_FEW_SAMPLES", "pls() needs at least two calibration rows with a reference value of every response; 1 of these 30 has one.");
  await refused("... and the components are counted against the rows that are left", () => fitted({ components: 4, missingY: "omit" }, none(3)), "COMPONENTS_UNAVAILABLE", "pls() with 4 components needs at least that many calibration rows and variables; these give min(3, 12) = 3.");
  // MissingDataFitTest.m
  const gaps = [[10, 1], [2, 3], [10, 6]]; // in the order of MATLAB's find()
  const gapped = lowRank.X.map((row, i) => row.map((v, j) => (gaps.some(([r, c]) => r === i + 1 && c === j + 1) ? NaN : v)));
  for (const [what, Y] of [["", oneY], [", of two responses", twoY]]) {
    const model = await fitted({ components: 2, missingX: "em", missingY: "omit" }, lowRankData(Y, [[4, 1], [9, 1]], gapped));
    check(`emPlsMapsIndicesThroughOmittedResponses${what}`, model.numOmittedRows === 2 && same(model.imputation.missingEntries, gaps.map(([r, c]) => ({ id: `s${r}`, row: r - 1, column: c - 1, axis: c }))) && model.imputation.imputedValues.length === 3, JSON.stringify(model.imputation?.missingEntries));
  }
}
{
  // The steps before the model learn from every row, the model from the complete ones: NumPy, relative to the largest value of a response.
  const gappy = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (numbers.missingReferences.some(([row, j]) => k === 3 * row + j) ? NaN : v)) });
  let largest = 0;
  for (const algorithm of ["ikpls1", "ikpls2"]) {
    const model = await fitted({ components: A, algorithm, missingY: "omit" }, gappy, pw.standardScale());
    (await model.predictPath(test3)).values.forEach((v, a) => {
      for (let j = 0; j < 3; j++) {
        const size = Math.max(...numbers.omitted[a].filter((_, k) => k % 3 === j).map(Math.abs));
        largest = Math.max(largest, ...Array.from(v).flatMap((x, k) => (k % 3 === j ? [Math.abs(x - numbers.omitted[a][k]) / size] : [])));
      }
    });
  }
  check(`a scaler before it sees every row, as in PATworks: NumPy, relative difference ${largest.toExponential(1)} (limit ${numbers.tolerance})`, largest <= numbers.tolerance);

  // One response, with two rows left out
  const d = new pw.Dataset({ ...gappy.response("Glucose"), y: cal3.response("Glucose").y.map((v, i) => (i === 3 || i === 17 ? NaN : v)), roles: cal3.ids.map(() => "calibration") });
  const keptRows = d.whereReferences();
  const step = pw.pls({ components: 3, missingY: "omit" });
  const model = await P(pw.msc(), step).fit(d);
  const steps = await pw.fitSteps([pw.msc()], d);
  const by = await fitted({ components: 3 }, (await steps.transform(d)).whereReferences());
  check("one response: the fitted pipeline as any other, with the bits of a pls() of the complete rows that the step gives", model.constructor === by.constructor && same([model.coef, model.explainedX, model.calibration.X].map(list), [by.coef, by.explainedX, by.calibration.X].map(list)) && same([model.trainIds, model.calibration.ids, model.calibration.rows, model.omittedIds], [d.ids, keptRows.ids, 24, ["C4", "C18"]]));
  check("... and its statistics are of those rows", same(await model.diagnostics(), await by.diagnostics()) && same((await model.sampleDiagnostics(keptRows)).rows, (await by.sampleDiagnostics((await steps.transform(d)).whereReferences())).rows));
  const complete = (options) => fitted({ components: 3, ...options }, cal3, pw.snv());
  const [plain, asked] = [await complete({}), await complete({ missingY: "omit" })];
  check("where no reference is missing, several responses are fitted as without the option, to the last bit", same([plain.coef, plain.intercept].map(list), [asked.coef, asked.intercept].map(list)) && same([asked.omittedIds, asked.numOmittedRows], [[], 0]));

  const scans = await pw.normalizationReport(model, test3, { fitOn: d });
  check("normalizationReport() takes the rows the steps learned from", inWords(scans) === inWords(await pw.normalizationReport([pw.msc()], test3, { fitOn: d })));
  await refused("... and not those of the model alone", () => pw.normalizationReport(model, test3, { fitOn: keptRows }), "INVALID_OPTION");
  const limits = await pw.limitOfDetection(model, keptRows);
  check("limitOfDetection() knows the rows of the model", limits.calibrationMatchesFit === true && !limits.warnings.length, JSON.stringify(limits.warnings));
  for (const method of ["regressionInfluence", "cooksDistance"]) await refused(`${method}() cannot refit steps that learned from more rows than it is given`, () => model[method](keptRows, { method: "refit" }), "UNSUPPORTED_MODEL", 'method "refit" fits the steps on the rows given, and those of this model learned from 2 more, which have no reference value (missingY: "omit"). Use method "conditional", or fit on data.whereReferences().');
  await refused("... nor can sampleDiagnostics()", () => model.sampleDiagnostics(keptRows, { method: "refit" }), "UNSUPPORTED_MODEL");
  const [rowwise, ofKept] = [await P(pw.snv(), step).fit(d), await P(pw.snv(), pw.pls({ components: 3 })).fit(keptRows)];
  check("... with steps that learn nothing it is that of the complete rows", same(await rowwise.regressionInfluence(keptRows, { method: "refit" }), await ofKept.regressionInfluence(keptRows, { method: "refit" })) && same(await model.cooksDistance(keptRows), await by.cooksDistance((await steps.transform(d)).whereReferences())));

  // The export, from the rows of the model
  const numbersOf = async (m, options) => {
    const { source, report } = await pw.exportModel(m, options);
    return source.includes("def predict") ? `${source}${JSON.stringify(report)}` : NaN; // (NaN: like nothing)
  };
  check("exportModel() is that of the fit of the complete rows", (await numbersOf(rowwise)) === (await numbersOf(ofKept)) && (await numbersOf(rowwise, { calibration: keptRows })) === (await numbersOf(ofKept, { calibration: keptRows })));
  const holed = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => (k % 97 === 5 ? NaN : v)) });
  const em = await fitted({ components: 3, missingX: "em", missingY: "omit" }, holed(d));
  const emKept = await fitted({ components: 3, missingX: "em" }, holed(d).whereReferences());
  check('... also with missingX: "em", whose calibration rows keep their gaps', (await numbersOf(em, { calibration: holed(d).whereReferences() })) === (await numbersOf(emKept, { calibration: holed(d).whereReferences() })) && (await numbersOf(em)) === (await numbersOf(emKept)));

  // What reads the rows a model learned from: which rows are too many, and how they are left out
  {
    const plain = P(step);
    const model = await plain.fit(d);
    const learned = d.whereReferences();
    const go = 'The model learned without such rows (missingY: "omit"): ';
    const leave = (what = "data") => `These rows have missing or infinite reference values: C4, C18. ${go}leave them out here too, with ${what}.whereReferences().`;
    const calls = {
      "score()": (data) => model.score(data), "predictionDiagnostics()": (data) => model.predictionDiagnostics(data), "studentizedResiduals()": (data) => model.studentizedResiduals(data), "regressionInfluence()": (data) => model.regressionInfluence(data),
      "cooksDistance()": (data) => model.cooksDistance(data), "plsInnerRelations()": (data) => model.plsInnerRelations(data), "limitOfDetection()": (data) => pw.limitOfDetection(model, data), "correctBias()": (data) => pw.correctBias(model, data),
    };
    const wrong = [];
    for (const [what, run] of Object.entries(calls)) {
      const [error, fine] = [await errorOf(() => run(d)), await errorOf(() => run(learned))];
      if (error?.code !== "NON_FINITE" || error.message !== leave() || error.details.id !== "MATLAB:validators:mustBeFinite") wrong.push(`${what}: ${error?.message ?? "it runs"}`);
      if (fine) wrong.push(`${what} of the rows that are left: ${fine.message}`);
    }
    check(`${Object.keys(calls).length} calls on the rows given to fit() say that the model learned without some, and how to go on`, !wrong.length, wrong.join("\n         "));
    await refused("... and summarizeWorkflow()", () => pw.summarizeWorkflow(model, d), "NON_FINITE", leave("calibration"));
    await refused("... and sampleDiagnostics(), which takes them beside the training rows", () => model.sampleDiagnostics(d), "NON_FINITE", `Every training row needs a finite reference value: C4, C18. ${go}give those it learned from, { trainingRows: model.calibration.ids }.`);
    const [beside, alone] = [await model.sampleDiagnostics(d, { trainingRows: model.calibration.ids }), await model.sampleDiagnostics(learned)];
    check("... as it does with those named", beside.rows.length === d.rows && same(beside.rows.filter((r) => r.training).map((r) => [r.id, r.t2, r.studentizedResidual]), alone.rows.map((r) => [r.id, r.t2, r.studentizedResidual])));
    const whole = await plain.fit(learned);
    const said = await errorOf(() => whole.score(d));
    check("... a model that left none out says what it said", said?.message === "These rows have missing or infinite reference values: C4, C18.", said?.message);
  }

  // The refusals
  await refused("a step that learns the references needs them all", () => P(pw.osc(), step).fit(d), "NON_FINITE", 'osc() learns from the reference values, and these rows lack one: C4, C18. missingY: "omit" leaves them out of the pls() after it alone: leave them out of both with data.whereReferences().', "MATLAB:validators:mustBeFinite");
  await refused("... which is named as a script writes it", () => P(pw.covSelSelector({ topK: 5 }), step).fit(d), "NON_FINITE", 'covSelSelector() learns from the reference values, and these rows lack one: C4, C18. missingY: "omit" leaves them out of the pls() after it alone: leave them out of both with data.whereReferences().');
  await refused("an infinite reference is none that is missing", () => P(step).fit(new pw.Dataset({ ...d, y: d.y.map((v, i) => (i === 5 ? -Infinity : v)) })), "NON_FINITE", "These rows have infinite reference values: C6. A missing one is NaN.", "MATLAB:validators:mustBeFinite");
  await refused("a value it does not have", () => pw.pls({ components: 2, missingY: "drop" }), "INVALID_OPTION", 'missingY of pls() must be "error" or "omit"; got "drop".', "MATLAB:validators:mustBeMember");
  for (const [what, run] of Object.entries({ "splitConformal()": () => pw.splitConformal(P(step)).fit(d), "predictionEnsemble()": () => pw.predictionEnsemble([P(step), P(pw.pcr({ components: 2 }))]).fit(d), "permutationTest()": () => pw.permutationTest(P(step), d, { cv: { folds: 3 }, numPermutations: 2 }), "bootstrapPLS()": () => pw.bootstrapPLS(P(step), d, { numBootstraps: 4 }) })) await refused(`${what} still needs every reference`, run, "NON_FINITE");

  // The step and a recipe of it
  check("the step says it only where it is asked for", same([pw.pls({ components: 2, missingY: "error" }), step.missingY], [pw.pls({ components: 2 }), "omit"]));
  const recipe = pw.recipe({ study: keptRows, window: [keptRows.axis[0], keptRows.axis[keptRows.cols - 1]], template: P(pw.snv(), step), validation: { folds: 3 } });
  const opened = await pw.openRecipe(JSON.stringify(recipe));
  check("a recipe keeps it", same(opened.template.describe(), P(pw.snv(), step).describe()) && opened.template.steps[1].missingY === "omit", JSON.stringify(opened.template.describe()));
}

// ------------------------------------------------------------ cross-validation

/** The held-out predictions of `design` ([training rows, held-out rows] each) by a fit() and a predict() of each. */
const byHand = async (template, d, design, path = false) => {
  const out = [];
  for (const [train, test] of design) {
    const model = await template.fit(d.take(train));
    out.push(path ? (await model.predictPath(d.take(test))).values.map(list) : list((await model.predict(d.take(test))).values));
    model.dispose();
  }
  return out;
};
const rowsOf = (d) => d.ids.map((_, i) => i);
const partition = (foldIds) => [...new Set(foldIds)].sort((a, b) => a - b).map((k) => [foldIds.flatMap((f, i) => (f === k ? [] : [i])), foldIds.flatMap((f, i) => (f === k ? [i] : []))]);
/** `parts` of each fold in the order of the rows. */
const inOrder = (parts, design, q) => {
  const out = [];
  design.forEach(([, test], k) => test.forEach((row, i) => { for (let j = 0; j < q; j++) out[row * q + j] = parts[k][i * q + j]; }));
  return out;
};
const near = (a, b, tolerance = 1e-12) => a.length === b.length && Array.from(a).every((v, i) => (b[i] === null || Number.isNaN(b[i]) ? Number.isNaN(v) : Math.abs(v - b[i]) <= tolerance * Math.max(1, Math.abs(b[i]))));
const rmseOf = (a, b) => Math.sqrt(meanOf(a.map((v, i) => (v - b[i]) ** 2)));

// ------------------------------------------------------------ the variables, and small contents

console.log("\nVariables that matter to several responses, and their detection limits\n");
/** What a ratio SR says of a variable, the share SR/(1 + SR) that is explained: a ratio of 1e5 magnifies the rounding of the rest by as much. */
const shares = (ratios) => Array.from(ratios, (v) => v / (1 + v));
/** The largest difference of two lists, each relative to the expected value. */
const apart = (actual, expected) => (actual.length === expected.length ? Math.max(...Array.from(actual, (v, i) => (v === expected[i] ? 0 : Math.abs(v / expected[i] - 1)))) : Infinity);
const bits = (a, b) => same(list(a), list(b));
/** What `step` learns from the rows of `d`: { scores, kept }, in a pipeline with a model behind it. */
const chosenBy = async (step, d, ...before) => {
  const model = await P(...before, step, pw.pls({ components: 1 })).fit(d);
  return { scores: model.prepSteps[0].scores, kept: list(model.keptColumns) };
};
{
  // ModelSelectionReferenceTest.m on every case of several responses, with its tolerance (check_plsda.mjs has those of PLS-DA).
  const { arrays, severalCases } = JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/patworks_selection.json`, "utf8")).modelSelection;
  const cases = severalCases.filter((c) => c.modelKind !== "classification");
  const wrong = [];
  let largest = 0;
  for (const c of cases) {
    const rows = (key) => arrays[c.data[key]].map((row) => [row].flat());
    const d = matrixData(rows("Xtrain"), rows("Ytrain"));
    const model = await fitted({ components: c.numComponents, scale: c.scale, algorithm: `ikpls${`${c.algorithm}`.slice(-1)}` }, d, ...(c.pipelinePrefix === "standardScaler" ? [pw.standardScale()] : []));
    const { threshold } = c;
    const vip = c.selector === "VIPSelector";
    const step = vip ? pw.vipSelector(model, { threshold }) : pw.srSelector(model, { threshold, center: false });
    // The test fits the selector on spectra of its own, which reach the step as they are.
    const { scores, kept } = await chosenBy(step, matrixData(rows("Xselector"), rows("Xselector").map((_, i) => [i % 5])));
    largest = Math.max(largest, ...Array.from(scores, (v, j) => Math.abs(v - c.featureScores[j])));
    if (!within(scores, c.featureScores, 1e-8, 1e-8) || !same(kept, [c.supportIndices].flat())) wrong.push(c.name);
    if (vip && !bits((await model.vip({ threshold })).scores, scores)) wrong.push(`${c.name}: vip()`);
    model.dispose();
  }
  check(`${cases.length} cases of PATworks' ModelSelectionReferenceTest, as steps, with its tolerance of 1e-8 (largest difference ${largest.toExponential(1)})`, cases.length === 14 && !wrong.length, wrong.join("\n         "));
}
{
  const limit = { vip: 1e-11, sr: 1e-9, lod: 1e-9 };
  const largest = { vip: 0, sr: 0, lod: 0 };
  const wrong = [];
  const near = (slot, what, actual, expected) => {
    const off = apart(actual, expected);
    largest[slot] = Math.max(largest[slot], off);
    if (!(off <= limit[slot])) wrong.push(`${what}: ${off}`);
  };
  let calls = 0;
  /** The detection limits of `of(components)`, a model of `cal` that is freed here, against those of NumPy. */
  const detected = async (label, of, detection, cal = cal3, test = test3) => {
    for (const { name, components, options, expect } of detection) {
      const model = await of(components);
      const own = await pw.limitOfDetection(model, cal, {
        ...options,
        ...(options.blankSpectra ? { blankSpectra: test } : {}),
        ...(options.test ? { test } : {}),
        ...(options.cvPredictions ? { cvPredictions: { values: cal3.Y.map((v, k) => v * (Math.floor(k / 3) % 3 === 0 ? 1.02 : 0.99)), rows: 26, cols: 3 } } : {}),
      });
      const what = `${label}, ${components} components, ${name}`;
      for (const key of ["multiplier", "spectralVariance", "geometryRank"]) near("lod", `${what}: ${key}`, [own[key]], [expect[key]]);
      near("lod", `${what}: leverage`, own.leverage, expect.leverage);
      expect.perResponse.forEach((one, j) => {
        for (const [key, value] of Object.entries(one)) near("lod", `${what}, ${numbers.responseNames[j]}: ${key}`, [own.perResponse[j][key]], [value]);
        if (!own.perResponse[j].defined || own.perResponse[j].reason !== "") wrong.push(`${what}: not defined`);
      });
      calls++;
      model.dispose();
    }
  };
  // "simpls" of several is a model of its own; "dspls" is that of the others by other scores.
  const cases = [
    ...numbers.cases.flatMap((c) => ["ikpls1", "ikpls2", "dspls"].map((algorithm) => ({ ...c, algorithm }))),
    ...numbers.joint.simpls.map((c) => ({ ...c, name: c.scale ? "scaled" : "centred", algorithm: "simpls" })),
  ];
  for (const c of cases) {
    const before = c.name === "snv" ? [pw.snv()] : [];
    const of = (components) => fitted({ components, scale: c.scale, algorithm: c.algorithm }, cal3, ...before);
    for (const e of c.importance) {
      const model = await of(e.components);
      const name = `${c.name}, ${c.algorithm}, ${e.components} components`;
      const [vip, sr, raw] = [await model.vip(), await model.selectivityRatio(), await model.selectivityRatio({ center: false })];
      near("vip", `${name}, VIP`, vip.scores, e.vip);
      near("sr", `${name}, ratio`, shares(sr.scores), shares(e.sr));
      near("sr", `${name}, ratio of the spectra as they are`, shares(raw.scores), shares(e.srUncentred));
      // The steps: the numbers of the methods, to the last bit.
      for (const [step, own] of [[pw.vipSelector(model), vip], [pw.srSelector(model), sr], [pw.srSelector(model, { center: false }), raw]]) {
        const chosen = await chosenBy({ ...step, threshold: 0 }, cal3, ...before);
        if (!bits(chosen.scores, own.scores)) wrong.push(`${name}: the step ${step.op}`);
      }
      model.dispose();
    }
    await detected(`${c.name}, ${c.algorithm}`, of, c.detection);
  }
  for (const { scale, detection } of numbers.separate.pcr) if (detection) await detected(`pcr${scale ? ", scaled" : ""}`, (components) => P(pw.pcr({ components, scale })).fit(cal3), detection);
  for (const { channels, scale, detection } of numbers.separate.mlr) if (detection) await detected("mlr", () => P(pw.selectFeatures({ features: channels }), pw.mlr({ scale })).fit(cal3), detection);
  check(`NumPy, ${cases.length} models with 1 to 6 components, by every algorithm: VIP ${largest.vip.toExponential(1)} (limit ${limit.vip}), selectivity ratio ${largest.sr.toExponential(1)} (${limit.sr}), and ${calls} calls of limitOfDetection(), of pcr() and mlr() too, ${largest.lod.toExponential(1)} (${limit.lod})`, !wrong.length, wrong.slice(0, 20).join("\n         "));
}
{
  const model = await fitted({ components: 4 }, cal3, pw.snv());
  const [vip, sr] = [await model.vip({ threshold: 1.1 }), await model.selectivityRatio({ threshold: 2 })];
  const one = await (await fitted({ components: 4 }, cal3.response("Glucose"), pw.snv())).vip({ threshold: 1.1 });
  check("vip() and selectivityRatio() give what those of one response give", same([vip, sr].map((r) => Object.keys(r)), [Object.keys(one), [...Object.keys(one).slice(0, 2), "center", ...Object.keys(one).slice(2)]]) && vip.scores.length === cal3.cols && vip.selected.positions.length > 0 && bits(vip.selected.axis, vip.selected.positions.map((j) => cal3.axis[j])) && bits(vip.selected.positions, [...vip.scores.keys()].filter((j) => vip.scores[j] > 1.1)));
  check("the mean of VIP² is 1", Math.abs(meanOf(vip.scores.map((v) => v * v)) - 1) <= 1e-12);
  // The ratio looks at the directions of the coefficients, which do not depend on the units of the responses; nor does the VIP of a scaled model.
  const units = [1e-3, 40, 7];
  const other = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => v * units[k % 3] + (k % 3)) });
  const [scaled, scaledOther] = await Promise.all([cal3, other].map((d) => fitted({ components: 4, scale: true }, d)));
  check("other units of the responses change neither, of a scaled model", apart((await scaledOther.vip()).scores, (await scaled.vip()).scores) <= 1e-11 && apart(shares((await scaledOther.selectivityRatio()).scores), shares((await scaled.selectivityRatio()).scores)) <= 1e-9);
  // A response given three times is one, in the scores and for the rank.
  const twice = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]) });
  const [many, alone] = await Promise.all([twice, cal3.response("Glucose")].map((d) => fitted({ components: 4 }, d)));
  check("a response given three times has the VIP and the ratio of the model of it", apart((await many.vip()).scores, (await alone.vip()).scores) <= 1e-11 && apart(shares((await many.selectivityRatio()).scores), shares((await alone.selectivityRatio()).scores)) <= 1e-11);
  const total = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k % 3 === 2 ? cal3.Y[k - 1] + cal3.Y[k - 2] : v)) });
  const pair = new pw.Dataset({ ...cal3, Y: cal3.Y.filter((_, k) => k % 3 !== 2), responseNames: ["Glucose", "Lactate"], responseUnits: ["", ""] });
  const summed = await fitted({ components: 4 }, total);
  const coef = summed.coef.slice(0, 2 * cal3.cols);
  const [threeOf, twoOf] = [pw.srSelector(summed), Object.freeze({ ...pw.srSelector(summed), coef: [0, 1].map((k) => list(coef.subarray(k * cal3.cols, (k + 1) * cal3.cols))), rank: 2 })];
  const [threeScores, twoScores] = await Promise.all([threeOf, twoOf].map(async (step) => (await chosenBy({ ...step, threshold: 0 }, pair)).scores));
  check("a response that is the sum of the others adds no direction to the ratio", threeOf.rank === 2 && apart(shares(threeScores), shares(twoScores)) <= 1e-9, `${apart(shares(threeScores), shares(twoScores))}`);
  check("... and three equal responses have one direction", pw.srSelector(many).rank === 1);
  {
    // The same with more components than the spectra have pure ones, where the
    // coefficients magnify the rounding of 100 - a - b until it is above the cut
    // of any pinv. Held to the two responses alone, whose vectors span the same.
    let state = 1;
    const u = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
    const [p, pure] = [80, 5];
    const shape = (j, w) => Math.exp(-(((w - 10 - 14 * j) / 12) ** 2));
    const wrong = [];
    let [models, largest] = [0, 0];
    const made = (rows, noise, third) => {
      const amounts = Array.from({ length: rows }, () => Array.from({ length: pure }, () => 20 * u()));
      const Y = amounts.flatMap(([a, b]) => ((x, y) => [x, y, third(x, y)])(a + 0.1 * g(), 0.3 * b + 0.01 * g()));
      return new pw.Dataset({ name: "made", X: Float64Array.from(amounts.flatMap((c) => Array.from({ length: p }, (_, w) => c.reduce((t, v, j) => t + v * shape(j, w), 0) + noise * g()))), Y: Float64Array.from(Y), responseNames: ["a", "b", "rest"], responseUnits: ["", "", ""], axis: Float64Array.from({ length: p }, (_, w) => w), axisName: "v", axisUnit: "", ids: amounts.map((_, i) => `s${i}`), roles: amounts.map(() => "calibration"), sourceRows: amounts.map((_, i) => i), source: {} });
    };
    for (const rows of [15, 60]) for (const noise of [1e-3, 1e-6, 0]) for (const components of [3, 6, 10]) for (const scale of [false, true]) for (const algorithm of ["ikpls1", "ikpls2"]) {
      const d = made(rows, noise, (a, b) => 100 - a - b);
      const model = await fitted({ components, scale, algorithm }, d);
      const step = pw.srSelector(model, { threshold: 0 });
      const two = await chosenBy({ ...step, coef: step.coef.slice(0, 2), rank: 2 }, d);
      const [own, expected] = [(await model.selectivityRatio()).scores, two.scores].map(shares);
      const off = Math.max(...own.map((v, j) => Math.abs(v - expected[j]))); // (of 1, which a share is a part of)
      largest = Math.max(largest, off);
      models++;
      if (step.rank !== 2 || !(off <= 1e-9)) wrong.push(`${rows} rows, noise ${noise}, ${components} components, scale ${scale}, ${algorithm}: rank ${step.rank}, share off by ${off}`);
      model.dispose();
    }
    check(`a response that is 100 minus the others adds none in ${models} models of up to 10 components on ${pure} pure ones (largest difference of a share ${largest.toExponential(1)})`, !wrong.length, wrong.slice(0, 5).join("\n         "));
    // A sum that holds to two decimals only is a direction of its own, as in PATworks, and so is a small response beside large ones.
    const rounded = pw.srSelector(await fitted({ components: 6 }, made(60, 1e-3, (a, b) => Math.round(100 * (100 - a - b)) / 100))).rank;
    const small = pw.srSelector(await fitted({ components: 6 }, made(60, 1e-3, () => 1e-9 * g()))).rank;
    check("... but one that is the rest to two decimals, or tiny and its own, does", rounded === 3 && small === 3, `${rounded} ${small}`);
  }
  const constant = await fitted({ components: 2 }, new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => k % 3) }));
  const none = await constant.vip();
  check("of constant responses every VIP is NaN and none is kept, as with one", none.scores.every(Number.isNaN) && none.selected.positions.length === 0);
  await refused("... and there is no ratio", () => constant.selectivityRatio(), "SELECTION_FAILED");

  // What the list of functions says of them must be so.
  const rowsOfList = readFileSync(`${root}docs/PORTING.md`, "utf8").split("\n").filter((row) => /^\| `(SR|VIP)Selector`/.test(row));
  check("the two selectors' rows of docs/PORTING.md: of several responses too, nothing missing, and the base of a model with rotated components", rowsOfList.length === 2 && rowsOfList.every((row) => row.includes("| ported |") && row.includes("of several responses too") && !row.includes("missing:") && /rotated components .* `base`/.test(row)));
  const turned = (await pw.orthomax(await fitted({ components: 2 }, cal3))).rotated;
  for (const name of ["vipSelector", "srSelector"]) {
    await refused(`${name}() of a model with rotated components names its base`, async () => pw[name](turned), "INVALID_OPTION");
    check("... and takes that", pw[name](turned.base).op !== undefined);
  }

  // The rows that count are those of the model.
  const gappy = new pw.Dataset({ ...cal3, X: cal3.X.map((v, k) => (k % 41 === 7 ? NaN : v)) });
  const filled_ = await fitted({ components: 3, missingX: "em" }, gappy);
  const completed = new pw.Dataset({ ...cal3, X: filled_.calibration.X });
  check('missingX: "em": of the completed rows', bits((await chosenBy(pw.srSelector(filled_, { threshold: 0 }), completed)).scores, (await filled_.selectivityRatio()).scores));
  const lacking = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 10 || k === 51 ? NaN : v)) });
  const [omits, kept] = [await fitted({ components: 3, missingY: "omit" }, lacking), await fitted({ components: 3 }, lacking.whereReferences())];
  check('missingY: "omit": of the rows that the model kept', bits((await omits.vip()).scores, (await kept.vip()).scores) && bits((await omits.selectivityRatio()).scores, (await kept.selectivityRatio()).scores));

  // As steps before models of several and of one response, and of classes
  const steps = { vipSelector: [pw.vipSelector(model, { threshold: 1.1 }), vip], srSelector: [pw.srSelector(model, { threshold: 2 }), sr] };
  check("the step of srSelector() holds a vector for each response, and how many can be independent", same([steps.srSelector[0].coef.map((row) => row.length), steps.srSelector[0].rank], [[34, 34, 34], 3]) && same(pw.srSelector(await fitted({ components: 1 }, cal3)).rank, 1));
  for (const [name, [step, own]] of Object.entries(steps)) {
    const { positions } = own.selected;
    const template = P(pw.snv(), step, pw.pls({ components: 2 }));
    const wrong = [];
    for (const [what, d, last, field] of [["several", cal3, pw.pls({ components: 2 }), "values"], ["one", cal3.response("Lactate"), pw.pls({ components: 2 }), "values"], ["classes", pw.datasets.withClasses(cal3, cal3.ids.map((_, i) => (i % 2 ? "a" : "b"))), pw.plsda({ components: 2 }), "scores"]]) {
      const [a, b] = await Promise.all([step, pw.selectFeatures({ features: positions })].map((chosen) => P(pw.snv(), chosen, last).fit(d)));
      if (!positions.length || positions.length === cal3.cols || !bits((await a.predict(test3))[field], (await b.predict(test3))[field])) wrong.push(what);
    }
    check(`${name}(): before models of several and of one response and of classes as the ${positions.length} variables chosen by hand, to the last bit`, !wrong.length, wrong.join(", "));
    const study = new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") });
    const opened = pw.openRecipe(JSON.stringify(pw.recipe({ study, window: [study.axis[0], study.axis.at(-1)], template })), { fittedSelectors: true });
    check(`... and from a recipe`, same(opened.template.describe(), template.describe()) && bits((await (await opened.template.fit(cal3)).predict(test3)).values, (await (await template.fit(cal3)).predict(test3)).values));
    const cv = await errorOf(() => pw.crossValidate(template, cal3, { folds: 3 }));
    check("... which crossValidate() refuses, as the choice has seen every row", cv?.message.includes("patworks:modelSelection:FittedTemplate"), cv?.message);
  }
  const gone = await fitted({ components: 2 }, cal3);
  gone.dispose();
  for (const [what, run] of Object.entries({ "vip()": () => gone.vip(), "selectivityRatio()": () => gone.selectivityRatio(), "vipSelector()": () => pw.vipSelector(gone), "srSelector()": () => pw.srSelector(gone) })) await refused(`${what} after dispose()`, run, "STALE_HANDLE");
  await refused("a threshold below 0", () => model.vip({ threshold: -1 }), "INVALID_OPTION");
}
{
  // limitOfDetection(): what it takes and gives
  const model = await fitted({ components: 3 }, cal3, pw.snv());
  const all = await pw.limitOfDetection(model, cal3);
  const singles = await Promise.all(numbers.responseNames.map((response) => pw.limitOfDetection(model, cal3, { response })));
  check("limitOfDetection() gives each response apart, with its name and unit, and once what they have in common", same(all.perResponse.map((r) => [r.response, r.responseUnit]), numbers.responseNames.map((name, j) => [name, numbers.responseUnits[j]])) && same([all.responseNames, all.responseUnits, all.ids, all.calibrationMatchesFit, all.warnings, all.numCalibrationSamples, all.multiplier], [numbers.responseNames, numbers.responseUnits, cal3.ids, true, [], 26, 3.3]) && all.leverage.length === 26 && !("lodMin" in all) && !("leverage" in all.perResponse[0]));
  const ofOne = await pw.limitOfDetection(await fitted({ components: 3 }, cal3.response("Glucose"), pw.snv()), cal3.response("Glucose"));
  const fields = Object.keys(ofOne).filter((key) => !["response", "responseName", "responseUnit"].includes(key));
  check("... every field of the limits of one response", fields.every((key) => (key in all) !== (key in all.perResponse[0])), fields.filter((key) => (key in all) === (key in all.perResponse[0])).join(", "));
  check("response picks one by its name", singles.every((r, j) => same(r.perResponse, [all.perResponse[j]]) && same(r.responseNames, numbers.responseNames)));
  check("... or by its place, or some, in the order asked for", same((await pw.limitOfDetection(model, cal3, { response: 1 })).perResponse, [all.perResponse[1]]) && same((await pw.limitOfDetection(model, cal3, { response: ["Cells", 0] })).perResponse, [all.perResponse[2], all.perResponse[0]]) && same((await pw.limitOfDetection(model, cal3, { response: [] })).perResponse, all.perResponse));
  // A response given three times: the limits of the model of it.
  const twice = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]) });
  const three_ = await pw.limitOfDetection(await fitted({ components: 3 }, twice, pw.snv()), twice);
  const size = (r) => ["lodMin", "lodMax", "loqMax", "h0Min", "h0Max", "sensitivity", "responseVariance", "pseudounivariateLod", "pseudoSlope"].map((key) => r[key]);
  check("a response given three times has the limits of the model of it, to 1e-10", three_.perResponse.every((r) => apart(size(r), size(ofOne)) <= 1e-10) && apart(three_.leverage, ofOne.leverage) <= 1e-10, `${Math.max(...three_.perResponse.map((r) => apart(size(r), size(ofOne))))}`);
  // The rows, the responses and the predictions are found by their names.
  const order = [2, 0, 1];
  const turn = (Y) => Y.map((_, k) => Y[3 * Math.floor(k / 3) + order[k % 3]]);
  const names = order.map((j) => numbers.responseNames[j]);
  const turned = new pw.Dataset({ ...cal3, Y: turn(cal3.Y), responseNames: names, responseUnits: order.map((j) => numbers.responseUnits[j]) });
  check("references in another order are found by their names", same(await pw.limitOfDetection(model, turned), all));
  const cv = await pw.crossValidate(P(pw.snv(), pw.pls({ components: 3 })), cal3, { folds: 5 });
  const honest = await pw.limitOfDetection(model, cal3, { cvPredictions: cv.predictions });
  check("cvPredictions of crossValidate(): the reference-error variance is the squared RMSECV of each", honest.responseVarianceSource === "cv" && within(honest.perResponse.map((r) => Math.sqrt(r.responseVariance)), list(cv.rmsePerResponse), 0, 1e-12));
  const mixed = [...cal3.ids.keys()].reverse();
  const turnedCV = { ids: mixed.map((i) => cal3.ids[i]), values: Float64Array.from(mixed.flatMap((i) => list(turn(cv.predictions.values.slice(3 * i, 3 * i + 3))))), rows: 26, cols: 3, responseNames: names };
  const rowsOfNumbers = cal3.ids.map((_, i) => list(cv.predictions.values.slice(3 * i, 3 * i + 3)));
  check("... with the rows and the responses in another order, and as rows of numbers", same(await pw.limitOfDetection(model, cal3, { cvPredictions: turnedCV }), honest) && same(await pw.limitOfDetection(model, cal3, { cvPredictions: rowsOfNumbers }), honest));
  const scalar = await pw.limitOfDetection(model, cal3, { responseVariance: 0.01, response: "Lactate" });
  check("responseVariance: a number is that of every response; of a list each has its own, also where response picks one", scalar.perResponse[0].responseVariance === 0.01 && (await pw.limitOfDetection(model, cal3, { responseVariance: [1, 2, 3], response: "Cells" })).perResponse[0].responseVariance === 3);
  const constant = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k % 3 === 1 ? 5 : v)) });
  const flat = (await pw.limitOfDetection(await fitted({ components: 2 }, constant), constant)).perResponse;
  check("a constant response beside others has no limit, and it says why", same(flat.map((r) => [r.defined, r.reason]), [[true, ""], [false, "constant-response-or-zero-sensitivity"], [true, ""]]) && Number.isNaN(flat[1].lodMin) && Number.isFinite(flat[0].lodMin));
  const lacking = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 10 ? NaN : v)) });
  const omits = await fitted({ components: 3, missingY: "omit" }, lacking);
  check('of a model with missingY: "omit" the rows are those it kept', (await pw.limitOfDetection(omits, lacking.whereReferences())).calibrationMatchesFit === true);
  const foreign = await pw.limitOfDetection(model, test3);
  check("other rows than those of the fit are said", foreign.calibrationMatchesFit === false && foreign.warnings.length === 1);

  // The refusals
  const lod = (options, d = cal3) => () => pw.limitOfDetection(model, d, options);
  await refused("a response that is not there", lod({ response: "Glucos" }), "UNKNOWN_RESPONSE", "No response is called \"Glucos\" (Glucose, Lactate, Cells).");
  await refused("a name that is empty is not all of them", lod({ response: "" }), "UNKNOWN_RESPONSE", "No response is called \"\" (Glucose, Lactate, Cells).");
  check("... an empty list is, as when it is left out", same(await pw.limitOfDetection(model, cal3, { response: [] }), all));
  await refused("one twice", lod({ response: ["Cells", 2] }), "INVALID_OPTION", undefined, "patworks:metrics:LODResponseColumns");
  await refused("references of one alone", lod({}, cal3.response("Lactate")), "UNKNOWN_RESPONSE", 'limitOfDetection() needs the references of all that the model predicts, 3 ("Glucose", "Lactate", "Cells"), and data has "Lactate". Give data with all of them; { response } then picks those whose limits you want.');
  await refused("a test set of one alone", lod({ test: test3.response("Lactate") }), "UNKNOWN_RESPONSE", 'limitOfDetection() needs the references of all that the model predicts, 3 ("Glucose", "Lactate", "Cells"), and test has "Lactate". Give test with all of them; { response } then picks those whose limits you want.');
  await refused("rows that lack one", lod({}, lacking), "NON_FINITE", "These rows have missing or infinite reference values: C4. Leave them out with data.whereReferences().");
  await refused("... also in the test set", lod({ test: new pw.Dataset({ ...test3, Y: test3.Y.map((v, k) => (k === 5 ? NaN : v)) }) }), "NON_FINITE", "These rows have missing or infinite reference values: T2. Leave them out with test.whereReferences().");
  await refused("two variances for three responses", lod({ responseVariance: [1, 2] }), "INVALID_OPTION", undefined, "patworks:metrics:LODResponseVariance");
  await refused("a negative one", lod({ responseVariance: [1, -2, 3] }), "INVALID_OPTION");
  for (const [what, cvPredictions] of Object.entries({ "of one response": cv.predictions.response("Lactate"), "of too few rows": rowsOfNumbers.slice(1), "of other rows": { ...turnedCV, ids: turnedCV.ids.map((id) => `x${id}`) }, "of repeated folds": { ids: [...cal3.ids, ...cal3.ids], values: [...cv.predictions.values, ...cv.predictions.values], rows: 52, cols: 3 }, "in one list": list(cv.predictions.values) })) await refused(`cvPredictions ${what}`, lod({ cvPredictions }), "SHAPE_MISMATCH", undefined, "patworks:metrics:LODCVPredictions");
  await refused("... with a gap", lod({ cvPredictions: rowsOfNumbers.map((row, i) => (i === 3 ? [1, NaN, 2] : row)) }), "NON_FINITE");
  await refused("the older conventions without blanks", lod({ legacy: true }), "INVALID_OPTION", undefined, "patworks:metrics:LODLegacy");

  // dispose() straight after the call, with a test set too: of several and of one
  for (const [what, d, t] of [["several responses", cal3, test3], ["one", cal3.response("Glucose"), test3.response("Glucose")]]) {
    const kept = await fitted({ components: 3 }, d);
    const wanted = JSON.stringify(await pw.limitOfDetection(kept, d, { test: t }));
    const promise = pw.limitOfDetection(kept, d, { test: t });
    kept.dispose();
    check(`dispose() after the call does not reach it, ${what}`, JSON.stringify(await promise.catch((error) => error.message)) === wanted);
    await refused("... but a call after it", () => pw.limitOfDetection(kept, d), "UNSUPPORTED_MODEL", undefined, "patworks:metrics:LODModel");
  }
}

// ------------------------------------------------------------ its results

console.log("\nCross-validation of several responses\n");
{
  const cv = (d, options, model = {}, ...before) => pw.crossValidate(P(...before, pw.pls({ components: 2, ...model })), d, options);

  // MissingDataTest.m, crossValidateWorksWithOmittedResponses; and the same with two responses
  const foldIds = lowRank.y.map((_, i) => (i % 4) + 1);
  for (const [what, Y] of [["", oneY], [", of two responses", twoY]]) {
    const q = Y[0].length;
    const missing = [[2, 1], [9, q], [15, 1]];
    const d = lowRankData(Y, missing);
    const known = rowsOf(d).filter((i) => !missing.some(([row]) => row === i + 1));
    const expected = inOrder(await byHand(P(pw.pls({ components: 2 })), d, partition(foldIds).map(([train, test]) => [train.filter((i) => known.includes(i)), test])), partition(foldIds), q);
    const result = await cv(d, { foldIds, scoring: "rmse" }, { missingY: "omit" });
    const rmsecv = meanOf(Y[0].map((_, j) => rmseOf(known.map((i) => Y[i][j]), known.map((i) => expected[i * q + j]))));
    check(`crossValidateWorksWithOmittedResponses${what}`, within(result.predictions.values, expected, 1e-12) && list(result.predictions.values).every(Number.isFinite) && within([result.score, result.rmse], [rmsecv, rmsecv], 1e-12), `${result.score} ${rmsecv}`);
    check("... which names the rows that have no part in the score", same(result.unscoredIds, ["s2", "s9", "s15"]) && result.predictions.ids.length === 30);
    await refused("... and refuses them without the option", () => cv(d, { foldIds }), "NON_FINITE", undefined, "MATLAB:validators:mustBeFinite");
  }

  // NumPy: the scaler of every training row, the model of the complete ones
  const reference = numbers.crossValidation;
  const gappy = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (numbers.missingReferences.some(([row, j]) => k === 3 * row + j) ? NaN : v)) });
  const scaled = await cv(gappy, { foldIds: reference.foldIds }, { components: 5, missingY: "omit" }, pw.standardScale());
  let largest = 0;
  const relative = (got, wanted, q) => {
    for (let j = 0; j < q; j++) {
      const at = wanted.map((_, k) => k).filter((k) => k % q === j);
      const size = Math.max(...at.map((k) => Math.abs(wanted[k])));
      largest = Math.max(largest, ...at.map((k) => Math.abs(got[k] - wanted[k]) / size));
    }
  };
  scaled.outOfFold.forEach((v, a) => relative(v, reference.path[a], 3));
  scaled.rmsecvPerResponse.forEach((v, j) => relative(v, reference.rmsePerResponse[j], 1));
  relative(scaled.rmsecv, reference.rmsePerResponse[0].map((_, a) => meanOf(reference.rmsePerResponse.map((curve) => curve[a]))), 1);
  check(`held-out predictions with 1 to 5 components and their RMSECV, of each response and their mean: NumPy, relative difference ${largest.toExponential(1)} (limit ${numbers.tolerance})`, scaled.outOfFold.length === 5 && scaled.rmsecv.length === 5 && largest <= numbers.tolerance);

  const { hard } = reference;
  const hardY = cal3.Y.map((v, k) => (hard.missing.some(([row, j]) => k === 3 * row + j) ? NaN : k % 3 === hard.constant.response && reference.foldIds[(k - (k % 3)) / 3] === hard.constant.fold ? hard.constant.value : v));
  const hardData = new pw.Dataset({ ...cal3, Y: hardY });
  const together = (truth, predicted, w) => {
    const errors = truth.map((row, i) => row.reduce((sum, v, j) => sum + Math.abs(v - predicted[i][j]), 0));
    return w ? errors.reduce((sum, v, i) => sum + v * w[i], 0) / w.reduce((sum, v) => sum + v, 0) : meanOf(errors);
  };
  const wrong = [];
  for (const [name, both] of Object.entries(hard.scores)) {
    for (const [kind, wanted] of Object.entries(both)) {
      for (const aggregation of ["pooled", "mean-fold"]) {
        const got = await cv(hardData, { foldIds: reference.foldIds, scoring: name === "function" ? together : name, aggregation, ...(kind === "weighted" ? { weights: hard.weights } : {}) }, { components: hard.components, missingY: "omit" }, pw.standardScale());
        const [fold, mean_, pooled] = [got.foldScores, got.meanScore, got.pooledScore];
        const expectedPooled = name === "function" && aggregation === "mean-fold" ? null : wanted.pooledScore;
        if (!near(fold, wanted.foldScores, 1e-11) || !near([mean_, got.score], [wanted.meanScore, aggregation === "pooled" ? wanted.pooledScore : wanted.meanScore], 1e-11) || (expectedPooled !== null && !near([pooled], [expectedPooled], 1e-11))) wrong.push(`${name}, ${kind}, ${aggregation}: ${JSON.stringify([list(fold), mean_, pooled, got.score])}`);
      }
    }
  }
  check("a fold without a complete row has no score, a constant response has R² 0, and each score is of a fold's responses first, then of the folds: rmse, mae, r2 and a function, plain and weighted, against NumPy (1e-11)", !wrong.length, wrong.join("\n         "));

  // Every design by a loop of fits, to the last bit
  const groups = cal3.ids.map((_, i) => `G${Math.floor(i / 6)}`);
  const grouped = new pw.Dataset({ ...gappy, groups, groupName: "Batch" });
  const omit = { components: 3, missingY: "omit" };
  const template = P(pw.msc(), pw.pls(omit));
  const designs = { "3 venetian folds": [{ folds: 3 }, grouped], "blocks of 2": [{ folds: 4, blockSize: 2 }, grouped], "shuffled folds": [{ method: "kfold", folds: 4, seed: 5 }, grouped], "one group left out": [{ method: "groups" }, grouped], "one row left out": [{ folds: grouped.rows }, grouped] };
  const different = [];
  for (const [name, [options, d]] of Object.entries(designs)) {
    const result = await pw.crossValidate(template, d, options);
    const design = partition(result.foldIds);
    const parts = await byHand(template, d, design, true);
    if (!result.outOfFold.every((v, a) => same(list(v), inOrder(parts.map((p) => p[a]), design, 3))) || !same(list(result.predictions.values), list(result.outOfFold[2]))) different.push(name);
    const one = await pw.crossValidate(P(pw.msc(), pw.pls({ components: 3 })), new pw.Dataset({ ...cal3, groups, groupName: "Batch" }).response("Glucose"), options);
    if (!same([one.foldIds, one.foldNames, one.numFolds, one.warnings], [result.foldIds, result.foldNames, result.numFolds, result.warnings.filter((text) => !text.startsWith("rmse is the mean"))])) different.push(`${name}: ${JSON.stringify([one.warnings, result.warnings])}`);
  }
  check(`${Object.keys(designs).length} designs: every held-out prediction is that of a fit() of its fold, with each number of components, to the last bit; folds and warnings are those of one response`, !different.length, different.join("\n         "));

  const overlapping = [[[0, 1, 2, 3, 5, 6, 7, 8, 9, 10], [11, 17, 12]], [[8, 9, 10, 11, 12, 13, 14, 15, 16], [17, 3, 20, 21]]];
  const given = overlapping.map(([trainIndices, testIndices]) => ({ trainIndices, testIndices }));
  const splitted = await pw.crossValidate(template, gappy, { splits: given });
  const own = await byHand(template, gappy, overlapping);
  const pooledRows = overlapping.flatMap(([, test]) => test);
  const complete = pooledRows.map((row, k) => [row, k]).filter(([row]) => ![3, 17].includes(row));
  const ofEach = [0, 1, 2].map((j) => rmseOf(complete.map(([row]) => gappy.Y[3 * row + j]), complete.map(([, k]) => own.flat()[3 * k + j])));
  check("splits that are no partition: the predictions of each, and the score of the complete rows of all", same(splitted.splitPredictions.map((p) => list(p.values)), own) && same(list(splitted.pooledPredictions.values), own.flat()) && same(splitted.pooledSampleIndices, pooledRows) && splitted.predictions === null && near(splitted.rmsePerResponse, ofEach) && near([splitted.rmse], [meanOf(ofEach)]) && same(splitted.unscoredIds, ["C4", "C18"]), JSON.stringify([splitted.rmse, ofEach]));
  const quarters = partition(gappy.ids.map((_, i) => i % 4)).map(([trainIndices, testIndices]) => ({ trainIndices, testIndices }));
  const [asSplits, asFolds] = [await pw.crossValidate(template, gappy, { splits: quarters, scoring: "mae" }), await pw.crossValidate(template, gappy, { folds: 4, scoring: "mae" })];
  check("splits that are one are those folds", inWords([asSplits.predictions, asSplits.score, asSplits.scores, asSplits.rmsecvPerResponse, asSplits.foldScores]) === inWords([asFolds.predictions, asFolds.score, asFolds.scores, asFolds.rmsecvPerResponse, asFolds.foldScores]) && asSplits.splitPredictions.length === 4 && same(list(asSplits.splitPredictions[1].values), [...quarters[1].testIndices].flatMap((i) => list(asSplits.predictions.values.subarray(3 * i, 3 * i + 3)))) && asSplits.pooledPredictions.ids.length === 26);

  // What the fields are
  const plain = await cv(cal3, { folds: 5 }, { components: 4 }, pw.snv());
  const scores = await pw.evaluate(cal3, plain.predictions);
  const model = await P(pw.snv(), pw.pls({ components: 4 })).fit(cal3);
  const calibration = await pw.evaluate(cal3, await model.predict(cal3));
  check("rmse, and that of each response, are what evaluate() says of the predictions", near([plain.rmse, ...plain.rmsePerResponse], [scores.rmse, ...scores.perResponse.map((r) => r.rmse)]) && same(plain.predictions.responseNames, cal3.responseNames) && !("unscoredIds" in plain));
  const heavy = cal3.ids.map((_, i) => i % 4);
  const [weighted, byWeight] = [await cv(cal3, { folds: 5, weights: heavy }, { components: 4 }, pw.snv()), await pw.evaluate(cal3, plain.predictions, { weights: heavy })];
  check("... with weights as without", near([weighted.rmse, weighted.score, ...weighted.rmsePerResponse], [byWeight.rmse, byWeight.rmse, ...byWeight.perResponse.map((r) => r.rmse)]) && near(weighted.rmsecv, weighted.rmsecv.map((_, a) => meanOf(weighted.rmsecvPerResponse.map((curve) => curve[a])))) && Math.abs(weighted.rmse / plain.rmse - 1) > 1e-3);
  check("rmsec is that of the fit of all rows", near([plain.rmsec[3], ...plain.rmsecPerResponse.map((curve) => curve[3])], [calibration.rmse, ...calibration.perResponse.map((r) => r.rmse)]));
  const lowest = (curve) => curve.indexOf(Math.min(...curve)) + 1;
  check("each curve is the mean of those of the responses, and each has its own number of components", near(plain.rmsecv, plain.rmsecv.map((_, a) => meanOf(plain.rmsecvPerResponse.map((curve) => curve[a])))) && plain.bestComponents === lowest(plain.rmsecv) && same(plain.bestComponentsPerResponse, plain.rmsecvPerResponse.map(lowest)));
  const units = "rmse is the mean over responses in different units, so the one with the largest numbers decides it and bestComponents.";
  const alike = new pw.Dataset({ ...cal3, responseUnits: ["%", "", "%"] });
  check("responses in different units are warned of, where the RMSE is taken without being asked for", plain.warnings.some((text) => text.startsWith(units)) && splitted.warnings.some((text) => text.startsWith("rmse is the mean")) && ![...(await cv(cal3, { folds: 5, scoring: "r2" })).warnings, ...(await cv(cal3, { folds: 5, scoring: "rmse" })).warnings, ...(await cv(alike, { folds: 5 })).warnings].some((text) => text.startsWith("rmse is")));

  // One response three times, and in another order
  const glucose = cal3.response("Glucose");
  const thrice = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]), responseNames: ["a", "b", "c"], responseUnits: ["", "", ""] });
  const asked = { folds: 5, scoring: "r2", weights: cal3.ids.map((_, i) => 1 + (i % 2)) };
  const [one, three_] = [await cv(glucose, asked, { components: 4 }), await cv(thrice, asked, { components: 4 })];
  const fields = ["rmse", "rmsecv", "rmsec", "score", "pooledScore", "meanScore", "foldScores", "scores", "bestComponents"];
  const apart = fields.filter((key) => !near([one[key]].flat().flatMap((v) => (typeof v === "number" ? [v] : list(v))), [three_[key]].flat().flatMap((v) => (typeof v === "number" ? [v] : list(v)))));
  check("one response three times has the scores of one, which the engine cross-validates", !apart.length && [0, 1, 2].every((j) => near(one.predictions.values, list(three_.predictions.values).filter((_, k) => k % 3 === j))), apart.join(", "));
  const turned = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3) + (((k % 3) + 1) % 3)]), responseNames: [1, 2, 0].map((j) => cal3.responseNames[j]), responseUnits: [1, 2, 0].map((j) => cal3.responseUnits[j]) });
  const other = await cv(turned, { folds: 5 }, { components: 4 }, pw.snv());
  check("the order of the responses changes only their order", near(other.rmsePerResponse, [1, 2, 0].map((j) => plain.rmsePerResponse[j]), 1e-9) && near(other.rmsecv, plain.rmsecv, 1e-9));

  // Models of one response that omit rows
  const lacking = new pw.Dataset({ ...glucose, y: glucose.y.map((v, i) => ([3, 17].includes(i) ? NaN : v)) });
  const fifths = partition(cal3.ids.map((_, i) => i % 5));
  const algorithms = [];
  for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
    const model_ = P(pw.snv(), pw.pls({ ...omit, algorithm }));
    const result = await pw.crossValidate(model_, lacking, { folds: 5 });
    const parts = await byHand(model_, lacking, fifths, true);
    const known = rowsOf(lacking).filter((i) => ![3, 17].includes(i));
    if (!result.outOfFold.every((v, a) => same(list(v), inOrder(parts.map((p) => p[a]), fifths, 1)) && near([result.rmsecv[a]], [rmseOf(known.map((i) => lacking.y[i]), known.map((i) => v[i]))])) || result.predictions.constructor !== one.predictions.constructor || "rmsePerResponse" in result || result.rmsecv.length !== 3) algorithms.push(algorithm);
  }
  check("one response with rows left out: the fits of each fold with every algorithm, and the curve", !algorithms.length, algorithms.join(", "));

  // Spectra with gaps
  const holed = new pw.Dataset({ ...gappy, X: gappy.X.map((v, k) => (k % 97 === 5 ? NaN : v)) });
  const em = await cv(holed, { folds: 5 }, { ...omit, missingX: "em" });
  check('missingX: "em": each fold fills its own gaps, and there is no curve', same(list(em.predictions.values), inOrder(await byHand(P(pw.pls({ ...omit, missingX: "em" })), holed, fifths), fifths, 3)) && same([em.rmsecv, em.rmsec, em.bestComponents, "outOfFold" in em, em.emConverged.length, em.emConvergence.length], [null, null, null, false, 5, 5]) && em.curveNote.length > 0 && em.rmsePerResponse.length === 3, JSON.stringify([em.rmsecv, em.emConverged]));
  const { imputer, ...imputed } = await pw.imputedCrossValidate(P(pw.snv(), pw.pls(omit)), holed, { folds: 5 });
  check("imputedCrossValidate() is that of the imputer as the first step", inWords(imputed) === inWords(await pw.crossValidate(P(pw.fittedImputerStep(), pw.snv(), pw.pls(omit)), holed, { folds: 5 })) && imputer !== undefined);

  // The refusals
  const zero = cal3.ids.map((_, i) => (i % 5 === 2 ? 0 : 1));
  const weightless = await cv(cal3, { folds: 5, weights: zero });
  check("a fold whose weights are all 0 has no score of its own in the pooled one", near([weightless.foldScores[2]], [NaN]) && Number.isFinite(weightless.score));
  await refused("... and is refused where the scores of the folds count", () => cv(cal3, { folds: 5, weights: zero, aggregation: "mean-fold" }), "INVALID_OPTION", undefined, "patworks:modelSelection:InvalidWeights");
  await refused("a function gives one finite number", () => cv(cal3, { folds: 5, scoring: () => Infinity }), "INVALID_SCORE", undefined, "patworks:modelSelection:InvalidScore");
  await refused("an infinite reference", () => cv(new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 7 ? Infinity : v)) }), { folds: 5 }, omit), "NON_FINITE");
  const few = await errorOf(() => cv(new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k > 8 ? NaN : v)) }), { folds: 5 }, omit));
  check("too few complete rows in a fold are said with the fold", /fold/i.test(few?.message ?? "") && few.code === "COMPONENTS_UNAVAILABLE", `${few?.code}: ${few?.message}`);
  await refused("a step that takes one response", () => pw.crossValidate(P(pw.oplec(), pw.pls({ components: 2 })), cal3, { folds: 5 }), "SEVERAL_RESPONSES");
  await refused("a step that learns the references of all rows", () => pw.crossValidate(P(pw.osc(), pw.pls(omit)), lacking, { folds: 5 }), "NON_FINITE");
}

// ------------------------------------------------------------ steps that learn from all responses

console.log("\nSteps that learn from all responses\n");
const { steps: learned } = numbers;
/** A pls() of three components behind `step`, fitted on the 26 rows of three responses. */
const behind = (step, d = cal3) => P(step, pw.pls({ components: learned.components })).fit(d);
const threefold = (d) => new pw.Dataset({ ...d.response(0), y: undefined, responseName: undefined, responseUnit: undefined, Y: Float64Array.from({ length: 3 * d.rows }, (_, k) => d.response(0).y[Math.floor(k / 3)]), responseNames: ["a", "b", "c"] });
const reordered = cal3.response([2, 0, 1]);
/** What a filter removes and a selector keeps, for one response, for it three times, and for three in another order: `read(model)` is the same for each pair. */
const indifferent = async (what, step, read, tolerance = 1e-9) => {
  const [one, thrice, all, turned] = await Promise.all([cal3.response(0), threefold(cal3), cal3, reordered].map(async (d) => read(await behind(step, d))));
  check(`${what}: a response given three times is as that response, and the order of the responses is nothing to it`, near(thrice, one, tolerance) && near(turned, all, tolerance) && !near(all, one, 1e-3), JSON.stringify([one, thrice, all, turned].map((v) => v.slice(0, 4))));
};
const FILTERS = { wold: () => pw.osc({ numComponents: 2 }), sjoblom: () => pw.osc({ numComponents: 2, method: "sjoblom", tolerance: 1e-12, maxIterations: 20000 }), fearn: () => pw.osc({ numComponents: 2, method: "fearn" }), opls: () => pw.oplsFilter({ numComponents: 2 }), do: () => pw.directOrthogonalization({ numComponents: 2 }) };
/** Lists of weights, one per component, with the largest value of each positive. */
const signed = (lists) => lists.flatMap((w) => { const top = w.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0); return list(w).map((v) => v * Math.sign(top)); });
for (const c of learned.filters) {
  const name = { opls: "oplsFilter()", do: "directOrthogonalization()" }[c.kind] ?? `osc({ method: "${c.kind}" })`;
  const model = await behind(FILTERS[c.kind]());
  const [filter] = model.filters;
  const theirs = Array.from({ length: c.numComponents }, (_, k) => c.weights.filter((_, i) => i % c.numComponents === k));
  const tolerance = c.kind === "sjoblom" ? 1e-9 : 1e-10; // (an iteration that ends at a change of 1e-12; the others lose a few digits in E'E, whose condition is that of E squared)
  check(`${name} of three responses against NumPy: directions, share removed, predictions behind it`, near(signed(filter.weights), signed(theirs), tolerance) && near([filter.removedVarianceRatio], [c.removed], tolerance) && near((await model.predict(test3)).values, c.predictions, tolerance), JSON.stringify([filter.removedVarianceRatio, c.removed, list((await model.predict(test3)).values).slice(0, 3), c.predictions.slice(0, 3)]));
  await indifferent(name, FILTERS[c.kind](), (m) => signed(m.filters[0].weights), c.kind === "sjoblom" ? 1e-8 : 1e-9);
}
{
  // osc({ method: "fearn" }): PATworks loses a response of 1e-8 the size of another in pinv(W'W), and removes rounding where the responses leave no direction.
  const inUnits = (unit) => new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k % 3 === 1 ? unit * v : v)) });
  const of = async (d) => (await behind(FILTERS.fearn(), d)).filters[0];
  const plain = signed((await of(cal3)).weights);
  const off = [];
  for (const unit of [1e-12, 1e-6, 1e6, 1e12]) if (!near(signed((await of(inUnits(unit))).weights), plain, 1e-9)) off.push(unit);
  check('osc({ method: "fearn" }): a response in units up to 1e12 times larger or smaller changes no direction', !off.length, off.join());
  const narrow = (channels) => new pw.Dataset({ ...cal3, axis: Float64Array.from({ length: channels }, (_, j) => j), X: Float64Array.from({ length: 26 * channels }, (_, k) => cal3.X[34 * Math.floor(k / channels) + 5 * (k % channels)]) });
  const one = pw.osc({ numComponents: 1, method: "fearn" });
  check("... as many variables as responses and one more leave one direction", (await behind(one, narrow(4))).filters[0].weights.length === 1);
  await refused("... as many as responses none, which is said", () => behind(one, narrow(3)), "COMPONENTS_UNAVAILABLE", undefined, "patworks:preprocessing:TooManyComponents");
  // eisc(): a polynomial of three terms and three constituents fill six channels
  check("eisc() of three responses corrects seven channels", (await (await pw.fitStep(pw.eisc(), narrow(7))).transform(narrow(7))).X.every(Number.isFinite));
  await refused("... six it does not: nothing is left to correct by", async () => (await pw.fitStep(pw.eisc(), narrow(6))).transform(narrow(6)), "TRANSFORM_FAILED", undefined, "patworks:preprocessing:SingularSystem");
  // On order + 2 channels its polynomial alone makes every spectrum the reference: the constituents would be rounding.
  for (const [channels, order] of [[4, 2], [3, 1], [2, 0]]) {
    for (const d of [narrow(channels), narrow(channels).response(0)]) await refused(`... nor ${channels} with order ${order}, of ${d.responseNames.length === 1 ? "one response" : "three"}, which the fit says`, () => pw.fitStep(pw.eisc({ order }), d), "FIT_FAILED", `EISC with Order ${order} needs at least ${order + 3} variables to find constituent spectra from the responses; there are ${channels}: its polynomial alone makes every spectrum the reference. Use ${order ? "a lower Order or " : ""}more variables. (patworks:preprocessing:SingularSystem)`);
  }
  check("... one response on one channel more it corrects", (await (await pw.fitStep(pw.eisc(), narrow(5).response(0))).transform(narrow(5))).X.every(Number.isFinite));
  const flat = new pw.Dataset({ ...cal3.take([0]), X: new Float64Array(34).fill(0.1) });
  await refused("... nor a flat spectrum, also by itself", async () => (await pw.fitStep(pw.eisc({ order: 0 }), cal3)).transform(flat), "TRANSFORM_FAILED", undefined, "patworks:preprocessing:SingularSystem");
}
{
  // ProjectionTest directProjectionSupportsMultipleResponses: of [Y, 3 n], n without a part in Y, the last variable alone is removed.
  const Y = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const [filter] = (await P(pw.directOrthogonalization(), pw.pls({ components: 1 })).fit(matrixData(Y.map((row, i) => [...row, [3, -3, -3, 3][i]]), Y))).filters;
  check("directProjectionSupportsMultipleResponses", within(signed(filter.weights), [0, 0, 1], 1e-12) && within(signed(filter.loadings), [0, 0, 1], 1e-12));
}
for (const c of learned.covSel) {
  const options = { topK: c.topK, scaleResponses: c.scaleResponses, ...(c.responseWeights ? { responseWeights: c.responseWeights } : {}) };
  const alone = await pw.covSel(cal3, options);
  const model = await behind(pw.covSelSelector(options));
  check(`covSel() and covSelSelector() of three responses against NumPy, ${JSON.stringify(options)}`, same([alone.selectionOrder, model.selectors[0].selectionOrder, alone.responseNames], [c.order, c.order, numbers.responseNames]) && near(alone.contributions.flatMap(list), c.contributions, 1e-11) && near(alone.responseScale, c.responseScale) && near((await model.predict(test3)).values, c.predictions, 1e-10));
  check("... and covSel() of the same numbers as responses", inWords({ ...alone, responseNames: 0 }) === inWords({ ...(await pw.covSel(cal3.response(1), { ...options, responses: { values: cal3.Y, rows: 26, cols: 3 } })), responseNames: 0 }));
}
{
  await indifferent("covSelSelector()", pw.covSelSelector({ topK: 5 }), (m) => m.selectors[0].selectionOrder);
  // CovSelSelectorTest, as it is written, on a dataset of two responses.
  const H = [[1, 1, 1], [-1, 1, -1], [1, -1, -1], [-1, -1, 1], [1, 1, 1], [-1, 1, -1], [1, -1, -1], [-1, -1, 1]];
  const problem = (Y) => matrixData(H.map(([a, b, c]) => [a, a, b, c, 1]), Y);
  const both = problem(H.map(([a, b]) => [a, b]));
  const found = await pw.covSel(both, { topK: 2, responseWeights: [4, 1] });
  const kept = (await P(pw.covSelSelector({ topK: 2, responseWeights: [4, 1] }), pw.pls({ components: 1 })).fit(both)).selectors[0];
  check("recoversEachResponseBandAndRejectsACollinearDuplicate", same([found.selectionOrder, kept.selectionOrder, kept.columns], [[0, 2], [0, 2], [0, 2]]) && within(found.contributions.flatMap(list), [4 * 8 / 7, 0, 0, 8 / 7], 1e-12));
  const rank = "patworks:featureSelection:CovSelRank";
  await refused("... its third wavelength", () => pw.covSel(both, { topK: 3 }), "RANK_DEFICIENT", undefined, rank);
  const units = problem(H.map(([a, b]) => [a, 100 * b + 50]));
  const [scaled, raw, onlyFirst] = await Promise.all([{ topK: 2, responseWeights: [2, 1] }, { topK: 2, scaleResponses: false }, { responseWeights: [1, 0] }].map((options) => pw.covSel(units, options)));
  check("responseUnitsAndWeightsControlTheRanking", same([scaled.selectionOrder, raw.selectionOrder, onlyFirst.selectionOrder, onlyFirst.contributions[0][1]], [[0, 2], [2, 0], [0], 0]) && within(scaled.responseScale, [Math.sqrt(8 / 7), 100 * Math.sqrt(8 / 7)], 1e-12));
  await refused("invalidWeightsConstantTargetsAndWidthGiveSpecificErrors: a weight for each", () => pw.covSel(both.response(0), { responseWeights: [0, 1] }), "INVALID_OPTION", undefined, "patworks:featureSelection:CovSelWeights");
  await refused("... a weighted response that does not vary", () => pw.covSel(problem(H.map(([a]) => [a, 1])), { responseWeights: [0, 1] }), "CONSTANT_RESPONSE", undefined, "patworks:featureSelection:CovSelResponse");
  await refused("... more wavelengths than there are", () => pw.covSel(both, { topK: 6 }), "RANK_DEFICIENT", undefined, rank);
}
{
  const { mcuve } = learned;
  const options = { numResamples: mcuve.numResamples, sampleFraction: mcuve.sampleFraction, seed: mcuve.seed, topK: mcuve.topK, numComponents: mcuve.numComponents };
  const alone = await pw.mcuveSelect(cal3, { ...options, returnSamples: true });
  const model = await behind(pw.mcuveSelector(options));
  const [step] = model.selectors;
  const flat = (lists) => lists.flatMap(list);
  check("mcuveSelect() of three responses against NumPy: means, deviations and scores of each, the variables kept", near(flat(alone.coefficientMean), mcuve.mean, 1e-11) && near(flat(alone.coefficientSD), mcuve.sd, 1e-11) && near(flat(alone.responseScores), mcuve.scores, 1e-9) && same([alone.selected.columns, alone.responseNames], [mcuve.kept, numbers.responseNames]));
  check("... the score of a variable is the best of its three", same(list(alone.scores), list(alone.scores).map((_, j) => Math.max(...alone.responseScores.map((row) => row[j])))));
  check("... and mcuveSelector() gives the same in a pipeline, whose predictions are NumPy's", ["scores", "responseScores", "coefficientMean", "coefficientSD"].every((key) => inWords(step[key]) === inWords(alone[key])) && same(step.columns, mcuve.kept) && near((await model.predict(test3)).values, mcuve.predictions, 1e-10));
  // scoresReproducePLSSlopesAndFindKnownSignal, with the rows it drew and a pls() of three responses.
  const slopes = [];
  for (const rows of alone.sampleRows) slopes.push(list((await P(pw.pls({ components: 2 })).fit(cal3.take(rows))).coef));
  const mean = slopes[0].map((_, k) => meanOf(slopes.map((b) => b[k])));
  const sd = mean.map((m, k) => Math.sqrt(slopes.reduce((sum, b) => sum + (b[k] - m) ** 2, 0) / (slopes.length - 1)));
  check("scoresReproducePLSSlopes: the moments of the coefficients of pls() on the rows it drew", near(flat(alone.coefficientMean), mean, 1e-12) && near(flat(alone.coefficientSD), sd, 1e-12) && alone.sampleRows.every((rows) => rows.length === 20) && alone.sampleIds.length === 30);
  await indifferent("mcuveSelector()", pw.mcuveSelector(options), (m) => m.selectors[0].scores, 1e-8);
  // responsewiseScoresIncludeMultipleResponses, on data of its form (its random numbers are MATLAB's).
  const next = normals(77);
  const X = Array.from({ length: 80 }, () => [...Array.from({ length: 5 }, next), 0]);
  const y = X.map((row) => 4 * row[2] + 0.02 * next());
  const f = await pw.mcuveSelect(matrixData(X, X.map((row, i) => [y[i], 10 * row[1] + 0.001 * row[0], 1])), { topK: 2, numComponents: 2, numResamples: 20 });
  check("responsewiseScoresIncludeMultipleResponses", same([f.responseScores.length, f.responseScores[0].length, list(f.responseScores[2]), f.selected.columns, "sampleRows" in f], [3, 6, [0, 0, 0, 0, 0, 0], [1, 2], false]));
  await refused("no response that varies", () => pw.mcuveSelect(matrixData(X, X.map(() => [1, 2]))), "SELECTION_FAILED", undefined, "patworks:featureSelection:MonteCarloResponse");
}
for (const c of numbers.moreSteps.eisc) {
  const step = pw.eisc({ order: c.order, method: c.method });
  const fitted = await pw.fitStep(step, cal3);
  const told = await fitted.details(test3);
  const flat = (lists) => lists.flatMap(list);
  // (The constituents of the three have sizes five decades apart: each by its own largest value.)
  const each = fitted.properties.FittedConstituents.every((row, j) => { const wanted = c.constituents.slice(j * cal3.cols, (j + 1) * cal3.cols); const size = Math.max(...wanted.map(Math.abs)); return near(list(row).map((v) => v / size), wanted.map((v) => v / size), 1e-10); });
  check(`eisc() of three responses against NumPy, order ${c.order}, ${c.method}: a constituent for each, the corrected spectra and their numbers, predictions behind it`, each && fitted.properties.FittedConstituents.length === 3 && near((await fitted.transform(test3)).X, c.corrected, 1e-11) && near(told.multiplicative, c.multiplicative, 1e-11) && near(flat(told.polynomial), c.polynomial, 1e-10) && near(flat(told.constituent).map((v, k) => v / c.constituent[k]), c.constituent.map(() => 1), 1e-7) && near((await (await behind(step)).predict(test3)).values, c.predictions, 1e-10));
}
{
  const corrected = async (d) => list((await (await pw.fitStep(pw.eisc({ order: 1 }), d)).transform(test3)).X);
  const [one, thrice, all, turned] = await Promise.all([cal3.response(0), threefold(cal3), cal3, reordered].map(corrected));
  check("eisc(): a response given three times is as that response, and the order of the responses is nothing to it", near(thrice, one, 1e-10) && near(turned, all, 1e-10) && !near(all, one, 1e-4));
  // pinv() of the references and of the constituents: what adds nothing new to them changes nothing.
  const pair = cal3.response(["Glucose", "Cells"]);
  const sum = new pw.Dataset({ ...pair, Y: Float64Array.from({ length: 78 }, (_, k) => [pair.Y[2 * Math.floor(k / 3)], pair.Y[2 * Math.floor(k / 3) + 1], pair.Y[2 * Math.floor(k / 3)] + pair.Y[2 * Math.floor(k / 3) + 1]][k % 3]), responseNames: ["Glucose", "Cells", "Sum"], responseUnits: ["", "", ""] });
  check("... nor is one that is the sum of the others", near(await corrected(sum), await corrected(pair), 1e-9));
  await refused("... and it needs every reference", () => pw.fitStep(pw.eisc(), new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 7 ? NaN : v)) })), "NON_FINITE");
  await refused("... at least one", () => pw.fitStep(pw.eisc(), new pw.Dataset({ ...cal3, Y: cal3.Y.map(() => NaN) })), "MISSING_RESPONSE", undefined, "patworks:preprocessing:MissingResponse");
  const given = await Promise.all([cal3, cal3.response(0)].map(async (d) => list((await (await pw.fitStep(pw.eisc({ constituentSpectra: [list(cal3.X.slice(0, 34))] }), d)).transform(test3)).X)));
  check("... unless it is given the constituents, which are then all it takes", same(...given));
}
const selecting = (c) => ({ method: c.method, supportModel: pw.pls({ components: c.components, scale: c.scale }), ...(c.topK ? { topK: c.topK } : {}) });
for (const c of numbers.moreSteps.foldPLS) {
  const model = await behind(pw.foldPLSSelector(selecting(c)));
  const [kept] = model.selectors;
  check(`foldPLSSelector() of three responses against NumPy, ${c.method} of ${c.components} components${c.scale ? ", scaled" : ""}: a score for each channel, those kept, predictions behind it`, near(list(kept.scores).map((v, j) => v / c.scores[j]), c.scores.map(() => 1), 1e-9) && same(kept.columns, c.kept) && near((await model.predict(test3)).values, c.predictions, 1e-10), JSON.stringify([list(kept.scores).slice(0, 4), c.scores.slice(0, 4), kept.columns, c.kept]));
  const alone = await pw.plsSelectionWorkflow({ method: c.method, numComponents: c.components, scale: c.scale, ...(c.topK ? { topK: c.topK } : {}) })(cal3, {});
  check("... and plsSelectionWorkflow() makes that choice, with these scores", same([alone.selectedIndices, list(alone.featureScores), alone.method], [kept.columns, list(kept.scores), c.method]));
}
for (const method of ["vip", "sr", "coefficient"]) await indifferent(`foldPLSSelector({ method: "${method}" })${method === "coefficient" ? ", but for the root of three" : ""}`, pw.foldPLSSelector({ method, topK: 9, supportModel: pw.pls({ components: 3, scale: true }) }), (m) => { const s = m.selectors[0]; const top = Math.max(...s.scores); return list(s.scores).map((v) => v / top); }, 1e-8);
{
  // FoldPLSSelectorTest supportsMultipleRegressionResponses: the scores of VIPSelector and SRSelector for the supporting model, here from what pls() tells of it.
  const t = Array.from({ length: 24 }, (_, i) => i + 1);
  const X = t.map((v) => [Math.sin(v / 3), Math.cos(v / 4), Math.sin(v / 7), Math.cos(v / 2), Math.sin(v / 5), v / 24]);
  const d = matrixData(X, X.map((x) => [2 * x[0] - x[1] + 0.25 * x[2], 2 * x[1] - x[3]]));
  const support = await P(pw.pls({ components: 2 })).fit(d);
  const { xWeights: w, yLoadings: q, xScores } = await support.latentVariables();
  const sumOf = (n, f) => Array.from({ length: n }, (_, i) => f(i)).reduce((sum, v) => sum + v, 0);
  const share = [0, 1].map((a) => sumOf(2, (k) => q[k * 2 + a] ** 2) * sumOf(24, (i) => xScores[i * 2 + a] ** 2));
  const vip = X[0].map((_, j) => Math.sqrt((6 * sumOf(2, (a) => share[a] * w[j * 2 + a] ** 2)) / (share[0] + share[1])));
  // The projection on the two scores X b, which are made orthogonal first.
  const E = X.map((row) => row.map((v, j) => v - meanOf(X.map((x) => x[j]))));
  const [first_, second] = [0, 1].map((k) => E.map((row) => sumOf(6, (j) => row[j] * support.coef[k * 6 + j])));
  const dot = (a, b) => sumOf(24, (i) => a[i] * b[i]);
  const along = dot(first_, second) / dot(first_, first_);
  const basis = [first_, second.map((v, i) => v - along * first_[i])];
  const sr = X[0].map((_, j) => { const x = E.map((row) => row[j]); const explained = basis.reduce((sum, u) => sum + dot(u, x) ** 2 / dot(u, u), 0); return explained / (dot(x, x) - explained); });
  for (const [method, wanted] of Object.entries({ vip, sr })) {
    const [kept] = (await P(pw.foldPLSSelector({ method, threshold: 1 }), pw.pls({ components: 1 })).fit(d)).selectors;
    check(`supportsMultipleRegressionResponses, ${method}`, near(kept.scores, wanted, 1e-10) && same(kept.columns, wanted.flatMap((v, j) => (v > 1 ? [j] : []))), JSON.stringify([list(kept.scores), wanted]));
  }
  const flat = matrixData(X, X.map((x) => [x[0], 5]));
  const [beside, alone] = await Promise.all([flat, flat.response(0)].map(async (data) => (await P(pw.foldPLSSelector({ method: "coefficient", topK: 2 }), pw.pls({ components: 1 })).fit(data)).selectors[0]));
  check("a response that does not vary adds nothing", near(beside.scores, alone.scores, 1e-12) && same(beside.columns, alone.columns));
  // Of three shares that add up to 100 two are independent: the third adds rounding to the projection, not a direction.
  const shares = matrixData(X, X.map((x) => [30 + 5 * x[0] + x[4], 40 + 3 * x[1] - x[3]].flatMap((v, k, both) => (k ? [v, 100 - both[0] - v] : [v]))));
  const [plain, other] = await Promise.all([shares, shares.response([2, 0, 1])].map(async (data) => (await P(pw.foldPLSSelector({ method: "sr", topK: 3, supportModel: pw.pls({ components: 4 }) }), pw.pls({ components: 1 })).fit(data)).selectors[0]));
  check("shares that add up to 100 have the ratios of two directions", near(other.scores, plain.scores, 1e-8) && Math.max(...plain.scores) < 1e6, JSON.stringify([list(plain.scores), list(other.scores)]));
  await refused("... and where none varies nothing is kept", () => P(pw.foldPLSSelector(), pw.pls({ components: 1 })).fit(matrixData(X, X.map(() => [1, 2]))), "INVALID_STEP");
  await refused("... more channels than there are", () => P(pw.foldPLSSelector({ topK: 7 }), pw.pls({ components: 1 })).fit(d), "INVALID_STEP");
  await refused("... a supporting model with more components than channels", () => P(pw.foldPLSSelector({ supportModel: pw.pls({ components: 7 }) }), pw.pls({ components: 1 })).fit(d), "INVALID_STEP");
}
{
  const { stability } = numbers.moreSteps;
  const selector = pw.plsSelectionWorkflow({ numComponents: stability.numComponents, topK: stability.topK });
  const found = await pw.selectionStability(selector, cal3, { resamples: stability.resamples });
  check("selectionStability() of three responses against NumPy: how often each channel is taken on given subsets", near(found.selectionFrequency, stability.frequency, 1e-15) && found.successfulResamples === 8);
  const drawn = await pw.selectionStability(selector, cal3, { numResamples: 6, seed: 4 });
  const each = [];
  for (const rows of drawn.trainIndices) each.push((await P(pw.foldPLSSelector({ topK: stability.topK }), pw.pls({ components: 1 })).fit(cal3.take(rows))).selectors[0].columns);
  check("... and on drawn ones it is foldPLSSelector() fitted on each", same(drawn.supports.map((mask) => list(mask).flatMap((v, j) => (v ? [j] : []))), each));
  const own = await pw.selectionStability(async (train) => (await pw.covSel(train, { topK: 4 })).selectionOrder, cal3, { numResamples: 6 });
  check("... a function of one's own gets the rows with all their responses", own.selectedCounts.every((n) => n === 4));
  await refused("... every one of which it needs", () => pw.selectionStability(selector, new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 7 ? NaN : v)) }), { numResamples: 3 }), "NON_FINITE");
}
for (const c of learned.samples) {
  const picked = await pw.selectSamples(cal3, { on: "y", count: c.count, scale: c.scale, method: c.method });
  // (PATworks' order of the first two is that of their rows; the others are as they are picked.)
  check(`selectSamples() on three responses against distances in NumPy, ${c.method}${c.scale ? ", scaled" : ""}`, same(picked.order, c.order.map((i) => `C${i + 1}`)), picked.order.join());
}
{
  // The same as rows of any matrix: PATworks' function knows no responses.
  const asSpectra = matrixData(numbers.Y.reduce((rows, v, k) => (k % 3 ? rows.at(-1).push(v) : rows.push([v]), rows), []), numbers.Y.flatMap((v, k) => (k % 3 ? [] : [[v]])));
  const [references, spectra] = await Promise.all([[cal3, "y"], [asSpectra, "x"]].map(([d, on]) => pw.selectSamples(d, { on, count: 9, scale: true })));
  check("... they are the rows it chooses of a matrix of these numbers", same(references.positions, spectra.positions));
  const lacks = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 7 ? NaN : v)) });
  await refused("... a row that lacks one of them", () => pw.selectSamples(lacks, { on: "y", count: 4 }), "NON_FINITE", "These rows have missing or infinite reference values: C3.");
  check("... and one that is no candidate may", (await pw.selectSamples(lacks, { on: "y", count: 4, included: lacks.ids.filter((id) => id !== "C3") })).ids.length === 4);
  for (const [what, run] of Object.entries({ "covSel()": () => pw.covSel(lacks), "mcuveSelect()": () => pw.mcuveSelect(lacks), "a step in a pipeline": () => behind(pw.oplsFilter(), lacks), "a step before a model without references": () => P(pw.oplsFilter(), pw.oneClassSvm()).fit(lacks) })) await refused(`${what} needs every reference`, run, "NON_FINITE");
}
{
  // The routes: every fold, deletion and order of the references fits the step anew, on all responses.
  const LEARNING = { osc: () => pw.osc({ numComponents: 1 }), oplsFilter: () => pw.oplsFilter(), directOrthogonalization: () => pw.directOrthogonalization(), covSelSelector: () => pw.covSelSelector({ topK: 5 }), mcuveSelector: () => pw.mcuveSelector({ numResamples: 12, topK: 12 }), eisc: () => pw.eisc({ order: 1 }), foldPLSSelector: () => pw.foldPLSSelector({ topK: 12 }), featureUnion: () => pw.featureUnion([["all", "passthrough"], ["picked", [pw.snv(), pw.covSelSelector({ topK: 3 })]]]) };
  const AFTER = { pls: () => pw.pls({ components: 3 }), pcr: () => pw.pcr({ components: 3 }), mlr: () => pw.mlr(), lssvm: () => pw.lssvm(), knnRegression: () => pw.knnRegression({ neighbors: 3 }), kernelPls: () => pw.kernelPls({ components: 3 }), locallyWeightedPls: () => pw.locallyWeightedPls({ components: 2, numNeighbors: 12 }), simpls: () => pw.pls({ components: 3, algorithm: "simpls" }) };
  const foldIds = cal3.ids.map((_, i) => i % 5);
  const design = partition(foldIds);
  const wrong = [];
  for (const [name, step] of Object.entries(LEARNING)) {
    for (const [last, model] of Object.entries(AFTER)) {
      const template = P(pw.standardScale(), step(), model());
      const cv = await pw.crossValidate(template, cal3, { foldIds });
      if (!same(list(cv.predictions.values), inOrder(await byHand(template, cal3, design), design, 3))) wrong.push(`${name}, ${last}`);
    }
    const search = await pw.gridSearch(({ components }) => P(step(), pw.pls({ components })), { components: [1, 2, 3] }, cal3, { foldIds });
    const { rmsecv } = await pw.crossValidate(P(step(), pw.pls({ components: 3 })), cal3, { foldIds });
    if (!near(search.results.map(({ score }) => score), list(rmsecv))) wrong.push(`${name}, gridSearch()`);
  }
  check(`crossValidate() and gridSearch() behind ${Object.keys(LEARNING).join(", ")} give what fit() and predict() give of each fold, to the last bit`, !wrong.length, wrong.join("; "));
  for (const [name, held] of Object.entries(learned.heldOut)) check(`crossValidate() with ${name}() fitted in each fold, against NumPy`, near((await pw.crossValidate(P(LEARNING[name](), pw.pls({ components: 3 })), cal3, { foldIds })).predictions.values, held, 1e-10));
  for (const [name, cook] of Object.entries(learned.cook)) {
    const model = await behind(LEARNING[name]());
    const { perResponse, refitFailures } = await model.regressionInfluence(cal3, { method: "refit", components: [3] });
    const table = await model.sampleDiagnostics(cal3, { method: "refit", response: "Cells", trainingRows: cal3.ids });
    check(`Cook's distances from fits without each row, ${name}() among what is refitted, against NumPy`, !refitFailures.length && near(cal3.ids.flatMap((_, i) => perResponse.map(({ paths }) => paths[0].rows[i].cooksDistance)), cook, 1e-9) && near(table.rows.map((row) => row.cooksDistance), cook.filter((_, k) => k % 3 === 2), 1e-9), JSON.stringify([refitFailures.slice(0, 1), perResponse[0].paths[0].rows[0].cooksDistance, cook[0]]));
  }
  // pcr() and mlr() have a model for each response, and the steps before them all learn from the three.
  for (const [last, components] of [["pcr", 4], ["mlr", 6]]) {
    const template = P(LEARNING.covSelSelector(), AFTER[last]());
    const model = await template.fit(cal3);
    const { perResponse } = await model.regressionInfluence(cal3, { method: "refit", refitRows: ["C3", "C9"] });
    const all = (await model.predict(cal3)).values;
    const distance = async (row) => {
      const without = (await (await template.fit(cal3.take(rowsOf(cal3).filter((i) => i !== row)))).predict(cal3)).values;
      return [0, 1, 2].map((j) => {
        const of = (f) => rowsOf(cal3).reduce((sum, i) => sum + f(i * 3 + j), 0);
        return of((k) => (all[k] - without[k]) ** 2) / ((components * of((k) => (cal3.Y[k] - all[k]) ** 2)) / (26 - components));
      });
    };
    check(`${last}() behind covSelSelector(): Cook's distances are those of fit() without the row`, near([2, 8].flatMap((row) => perResponse.map(({ paths }) => paths.at(-1).rows[row].cooksDistance)), [...(await distance(2)), ...(await distance(8))], 1e-9), JSON.stringify([perResponse.map(({ paths }) => paths.at(-1).rows[2].cooksDistance), await distance(2)]));
  }
  // Whole rows of references are moved, and the step sees them so.
  const template = P(LEARNING.covSelSelector(), AFTER.pls());
  const orders = [cal3.ids.map((_, i) => 25 - i), cal3.ids.map((_, i) => (i * 7) % 26)];
  const moved = await pw.permutationTest(template, cal3, { permutations: orders, cv: { foldIds, scoring: "r2" } });
  const each = [];
  for (const order of [rowsOf(cal3), ...orders]) each.push((await pw.crossValidate(template, new pw.Dataset({ ...cal3, Y: Float64Array.from(cal3.Y, (_, k) => cal3.Y[order[Math.floor(k / 3)] * 3 + (k % 3)]) }), { foldIds, scoring: "r2" })).score);
  check("permutationTest() behind such a step is crossValidate() of the shuffled references", near([moved.observedStatistic, ...moved.nullStatistics], each), JSON.stringify([moved.observedStatistic, list(moved.nullStatistics), each]));
  const nested = await pw.nestedValidate((d) => pw.gridSearch(({ topK }) => P(pw.covSelSelector({ topK }), pw.pls({ components: 2 })), { topK: [3, 6] }, d, { folds: 3 }), cal3, { folds: 4 });
  check("nestedValidate() chooses how many wavelengths serve all three", nested.predictions.cols === 3 && nested.predictions.values.every(Number.isFinite));

  // A model without references behind such a step.
  const detector = await P(LEARNING.covSelSelector(), pw.oneClassSvm()).fit(cal3);
  check("a model that learns no references may stand behind such a step", same(detector.selectors[0].selectionOrder, (await pw.covSel(cal3, { topK: 5 })).selectionOrder) && (await detector.predict(test3)).labels.length === 9);
  const given = P(LEARNING.osc(), pw.cls({ pureSpectra: [0, 1].map((i) => list(cal3.X.slice(i * 34, (i + 1) * 34))), component: 0, algorithm: "ls" }));
  check("... also cls() with given spectra, which is not scored against several", (await (await given.fit(cal3)).predict(test3)).values.length === 9 && (await errorOf(() => pw.crossValidate(given, cal3, { foldIds }))).code === "SEVERAL_RESPONSES");

  // (check_export.mjs runs the exported program of one.)
  const study = new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") });
  const text = JSON.stringify(pw.recipe({ study, window: [cal3.axis[0], cal3.axis[cal3.cols - 1]], template: P(pw.covSelSelector({ topK: 5, responseWeights: [1, 2, 1] }), pw.pls({ components: 3 })) }));
  const opened = pw.openRecipe(text);
  check("a recipe with such a step opens as it was", same(list((await (await opened.template.fit(cal3)).predict(test3)).values), list((await (await P(pw.covSelSelector({ topK: 5, responseWeights: [1, 2, 1] }), pw.pls({ components: 3 })).fit(cal3)).predict(test3)).values)));
}

// ------------------------------------------------------------ models that learn all responses another way

console.log("\nKernel PLS, locally weighted PLS and SIMPLS of all responses\n");
const { joint } = numbers;
/** Numbers against others, each response (`cols` beside each other) by its own largest value. */
const alike = (got, wanted, tolerance, cols = 3) => {
  const size = Array.from({ length: cols }, (_, j) => Math.max(...wanted.filter((_v, k) => k % cols === j).map(Math.abs)));
  return near(Array.from(got, (v, k) => v / size[k % cols]), wanted.map((v, k) => v / size[k % cols]), tolerance);
};
/** Rows of LocalKernelModelsTest's linearData, with a second response made as the first one. */
const linearRows = (steps) => steps.map((t) => Array.from({ length: 12 }, (_, j) => { const v = j + 1; return Math.sin((0.37 * t * v) / 12 + 0.2 * v) + 0.3 * Math.cos(0.9 * t + 0.5 * v) + (0.05 * t) / 30; }));
const linearX = linearRows(Array.from({ length: 30 }, (_, i) => i + 1));
const linear2 = matrixData(linearX, linearX.map((x, i) => [x.reduce((sum, v, j) => sum + v * (1 - (1.5 * j) / 11), 0) + 0.02 * Math.sin(2.3 * (i + 1)), x[3] - 2 * x[8] + 0.02 * Math.cos(1.7 * (i + 1))]));
const linearNew = matrixData(linearRows([1.5, 2.5, 3.5, 4.5, 5.5, 6.5]), Array.from({ length: 6 }, () => [0, 0]));
const valuesOf = async (model, d, test = test3) => list((await (await P(model).fit(d)).predict(test)).values);
/** A response given three times, and the responses in another order. */
const sameModel = async (what, model, tolerance = 1e-9) => {
  const [one, thrice, all, turned] = await Promise.all([cal3.response(0), threefold(cal3), cal3, reordered].map((d) => valuesOf(model, d)));
  check(`${what}: a response given three times is as that response, and the order of the responses changes only their order`, alike(thrice, one.flatMap((v) => [v, v, v]), tolerance) && alike(turned, all.map((_, k) => all[3 * Math.floor(k / 3) + [2, 0, 1][k % 3]]), tolerance));
};
for (const c of joint.kernelPls) {
  const model = await P(pw.kernelPls({ components: c.components, kernel: c.kernel, kernelScale: c.kernelScale, scale: c.scale })).fit(cal3);
  const { details: d } = model;
  const both = pw.datasets.stack([new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") }), test3]);
  const tables = [];
  for (const response of numbers.responseNames) tables.push(await model.sampleDiagnostics(both, { response }));
  // (The dual coefficients are made with the inverse of T'KU: the last components of a smooth kernel cost digits.)
  check(`kernelPls() of three responses against NumPy, ${c.kernel}, ${c.kernelScale}${c.scale ? ", scaled" : ""}: scores with their signs, dual coefficients, predictions`, near([d.fittedKernelScale], [c.fittedKernelScale]) && near(d.xScores.flat(), c.xScores, 1e-9) && d.dualCoefficients.every((row, j) => alike(row, c.dualCoefficients.slice(26 * j, 26 * (j + 1)), 1e-8, 1)) && alike((await model.predict(test3)).values, c.predictions, 1e-10) && near((await model.transform(test3)).scores, c.newScores, 1e-9) && near(d.yMean, [0, 1, 2].map((j) => meanOf(list(cal3.Y).filter((_, k) => k % 3 === j)))) && d.numComponentsFitted === c.components);
  check("... and sampleDiagnostics() of each response: leverage, which is the same for all, and studentized residuals", tables.every((t, j) => t.response === numbers.responseNames[j] && t.modelKind === "kernelpls" && near(t.rows.map((row) => row.leverage), c.leverage, 1e-9) && near(t.rows.map((row) => row.studentizedResidual), c.studentized.filter((_, k) => k % 3 === j), 1e-7)), JSON.stringify([tables[1].rows[3], c.leverage[3], c.studentized[10]]));
}
{
  await sameModel("kernelPls()", pw.kernelPls({ components: 4 }));
  // kernelPLSTakesTheLeadingModeOfSeveralResponses, as it is written.
  const [u, v] = [[1, -1, 1, -1], [1, 1, -1, -1]];
  const rows = (...columns) => u.map((_, i) => columns.map((column) => column[i]));
  const scaled = (column, by) => column.map((x) => by * x);
  const one = pw.kernelPls({ components: 1, kernel: "linear" });
  const fitAll = async (X, Y) => { const d = matrixData(X, Y); const model = await P(one).fit(d); return [list((await model.predict(d)).values), model.details]; };
  const zero = rows([0, 0, 0, 0], v).flat();
  const [mode] = await fitAll(rows(u, scaled(v, 2)), rows(scaled(u, 1.25), v));
  const [orthogonal] = await fitAll(rows(v), rows(scaled(u, 1.25), v));
  const Q = [scaled(u, 0.5), scaled(v, 0.5)];
  const [near_, { xScores }] = await fitAll(rows(scaled(Q[0], Math.sqrt(1.001)), Q[1]), rows(Q[0].map((x, i) => x + Q[1][i]), Q[0].map((x, i) => x - Q[1][i])));
  check("kernelPLSTakesTheLeadingModeOfSeveralResponses: the leading mode, one beside a response without a part in the spectra, and two that differ by 0.1 percent", within(mode, zero, 1e-13) && within(orthogonal, zero, 1e-13) && within(near_, Q[0].flatMap((x) => [x, x]), 1e-11) && xScores.reduce((sum, [t], i) => sum + t * Q[0][i], 0) > 0, JSON.stringify([mode, orthogonal, near_]));
  // kernelPLSWithLinearKernelIsPLS, with two responses.
  const off = [];
  for (const components of [1, 2, 3, 4]) for (const d of [linearNew, linear2]) if (!within(await valuesOf(pw.kernelPls({ components, kernel: "linear" }), linear2, d), await valuesOf(pw.pls({ components }), linear2, d), 1e-8)) off.push(components);
  // (With scale: true pls() scales the responses too, which counts where there are several: they are given scaled.)
  const standard = (d) => { const Y = [0, 1].map((k) => list(linear2.Y).filter((_, i) => i % 2 === k)); const [m, s] = [Y.map(meanOf), Y.map((y) => Math.sqrt(y.reduce((sum, x) => sum + (x - meanOf(y)) ** 2, 0) / (y.length - 1)))]; return new pw.Dataset({ ...d, Y: d.Y.map((x, i) => (x - m[i % 2]) / s[i % 2]) }); };
  if (!within(await valuesOf(pw.kernelPls({ components: 2, scale: true, kernel: "linear" }), standard(linear2), linearNew), await valuesOf(pw.pls({ components: 2, scale: true }), standard(linear2), linearNew), 1e-8)) off.push("scaled");
  check("kernelPLSWithLinearKernelIsPLS, with two responses", !off.length, off.join());
  const model = await P(pw.kernelPls({ components: 3 })).fit(cal3);
  const T = model.details.xScores;
  check("kernelPLSScoresAreOrthonormalAndTransformMatches", within([0, 1, 2].flatMap((a) => [0, 1, 2].map((b) => T.reduce((sum, t) => sum + t[a] * t[b], 0))), [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-10) && within((await model.transform(cal3)).scores, T.flat(), 1e-8));
  await refused("exportModel() does not write it, of one response or of several", () => pw.exportModel(model), "UNSUPPORTED_EXPORT", "exportModel() takes a fitted pls(), pcr(), mlr(), lssvm(), svr() or svmda() pipeline, a fitted pca() or fitSteps(); a KernelPLS pipeline cannot be exported. (patworks:io:UnsupportedExport)");
  await refused("spectra that are all equal", () => P(pw.kernelPls({ components: 1 })).fit(new pw.Dataset({ ...cal3, X: cal3.X.map((_, k) => cal3.X[k % 34]) })), "FIT_FAILED", undefined, "patworks:regression:ZeroKernel");
  const same_ = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => k % 3) });
  await refused("... and responses that do not vary", () => P(pw.kernelPls({ components: 1 })).fit(same_), "FIT_FAILED", undefined, "patworks:regression:ZeroKernel");
  const cal = new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") });
  await refused("sampleDiagnostics() of a response it does not have", () => model.sampleDiagnostics(cal, { response: 3 }), "UNKNOWN_RESPONSE");
  await refused("... with a training row that lacks one of them", () => model.sampleDiagnostics(new pw.Dataset({ ...cal, Y: cal.Y.map((v_, k) => (k === 7 ? NaN : v_)) })), "NON_FINITE", "Every training row needs a finite reference value of every response: C3.");
  check("... names the first where none is asked for", (await model.sampleDiagnostics(cal)).response === "Glucose");
}
for (const c of joint.locallyWeightedPls) {
  const model = await P(pw.locallyWeightedPls({ components: c.components, numNeighbors: c.numNeighbors ?? Infinity, localization: c.localization ?? Infinity, distanceSpace: c.distanceSpace, distance: c.distance, numGlobalComponents: c.numGlobalComponents, scale: c.scale })).fit(cal3);
  const d = await model.localDetails(test3);
  const predicted = await model.predict(test3);
  check(`locallyWeightedPls() of three responses against NumPy, ${c.distanceSpace}, ${c.distance}, ${c.numNeighbors ?? "all"} rows${c.scale ? ", scaled" : ""}: neighbours, weights, predictions`, same(d.neighbors, c.neighbors.map((rows) => rows.map((i) => cal3.ids[i]))) && near(d.weights.flatMap(list), c.weights, 1e-10) && alike(predicted.values, c.predictions, 1e-10) && same([list(d.predictions), d.responseNames, predicted.responseNames], [list(predicted.values), numbers.responseNames, numbers.responseNames]) && d.numComponentsUsed.every((n) => n === c.components));
}
{
  await sameModel("locallyWeightedPls()", pw.locallyWeightedPls({ components: 3, numNeighbors: 14, distanceSpace: "x" }));
  // lwplsWithEqualWeightsIsGlobalPLS, with two responses.
  const off = [];
  const pairs = [[{ components: 3, localization: Infinity, distanceSpace: "x" }, { components: 3 }], [{ components: 3, localization: 1e12 }, { components: 3 }]];
  for (const [local, whole] of pairs) if (!within(await valuesOf(pw.locallyWeightedPls(local), linear2, linearNew), await valuesOf(pw.pls(whole), linear2, linearNew), 1e-8)) off.push(JSON.stringify(local));
  check("lwplsWithEqualWeightsIsGlobalPLS, with two responses", !off.length, off.join());
  const alone = await P(pw.locallyWeightedPls({ components: 2, numNeighbors: 10, localization: 0.5 })).fit(linear2);
  const d = await alone.localDetails(linearNew);
  check("lwplsNeighboursAndWeights, with two responses", d.predictions.length === 12 && d.neighbors.every((row) => row.length === 10) && d.weights.every((row) => Math.max(...row) === 1) && d.effectiveNumNeighbors.every((n) => n <= 10 + 1e-12) && d.numComponentsUsed.every((n) => n === 2));
  const flat = await P(pw.locallyWeightedPls({ components: 2, distanceSpace: "x" })).fit(new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => k % 3) }));
  check("responses that do not vary are predicted as they are", within((await flat.predict(test3)).values, list(test3.Y.map((_, k) => k % 3)), 1e-15) && (await flat.localDetails(test3)).numComponentsUsed.every((n) => n === 0));
  await refused("sampleDiagnostics() is not defined for it", () => flat.sampleDiagnostics(cal3), "UNSUPPORTED_MODEL", undefined, "patworks:diagnostics:UnsupportedModel");
}
// (Unscaled, the third response decides the directions, and what is left for the first after five of them is small: its coefficients of six lose a digit more than the predictions.)
for (const c of joint.simpls) {
  const model = await P(pw.pls({ components: A, scale: c.scale, algorithm: "simpls" })).fit(cal3);
  const { values: path } = await model.predictPath(test3);
  const latents = await model.latentVariables();
  const signs = Array.from({ length: A }, (_, a) => Math.sign(latents.xWeights.reduce((sum, v, k) => sum + (k % A === a ? v * c.latents.xWeights[k] : 0), 0)));
  const off = Object.entries(c.latents).filter(([key, wanted]) => !alike(key.startsWith("explained") ? latents[key] : latents[key].map((v, k) => v * signs[k % A]), wanted, 1e-10, key.startsWith("explained") ? 1 : A)).map(([key]) => key);
  check(`pls({ algorithm: "simpls" }) of three responses against NumPy${c.scale ? ", scaled" : ""}: predictions with 1 to ${A} components, coefficients, latent variables`, path.every((v, a) => alike(v, c.path[a], 1e-11)) && Array.from({ length: 3 }, (_, j) => alike(model.coef.slice(34 * j, 34 * (j + 1)), c.coefficients.slice(34 * j, 34 * (j + 1)), 1e-10, 1)).every(Boolean) && !off.length && latents.algorithm === "simpls", off.join(", "));
  const other = await valuesOf(pw.pls({ components: 4, scale: c.scale }), cal3);
  check("... another model than PLS2 from the second component on", !alike(path[3], other, 1e-6) && alike(path[0], await valuesOf(pw.pls({ components: 1, scale: c.scale }), cal3), 1e-12));
}
{
  await sameModel('pls({ algorithm: "simpls" })', pw.pls({ components: 4, algorithm: "simpls" }));
  // regressionSolversPrecisionAndSpecializedModels and dsplsMatchesIKPLSWhileProvidingOrthonormalScores, on these data (theirs are MATLAB's random numbers).
  const off = [];
  for (const scale of [false, true]) {
    const [ik, ds] = await Promise.all(["ikpls1", "dspls"].map((algorithm) => P(pw.pls({ components: A, scale, algorithm })).fit(cal3)));
    const [a, b] = await Promise.all([ik, ds].map((m) => m.latentVariables()));
    const [first_, second] = [(await ik.predictPath(test3)).values, (await ds.predictPath(test3)).values];
    if (!second.every((v, k) => alike(v, list(first_[k]), 1e-11)) || !near(b.explainedXVarianceRatio, a.explainedXVarianceRatio) || !near(b.explainedYVarianceRatio, a.explainedYVarianceRatio)) off.push(`dspls, ${scale}`);
    const { xScores: t } = await (await P(pw.pls({ components: A, scale, algorithm: "simpls" })).fit(cal3)).latentVariables();
    for (const [name, T] of [["dspls", b.xScores], ["simpls", t]]) for (let i = 0; i < A; i++) for (let j = 0; j < A; j++) if (Math.abs(rowsOf(cal3).reduce((sum, r) => sum + T[r * A + i] * T[r * A + j], 0) - (i === j)) > 1e-12) off.push(`${name}, T'T`);
  }
  check('"dspls" is the model of "ikpls1", and both have orthonormal scores', !off.length, off.join("; "));
  // simplsWeightsOrthonormaliseItsDirections, on these data.
  const { xWeights: W, xRotations: R } = await (await P(pw.pls({ components: 4, algorithm: "simpls" })).fit(cal3)).latentVariables();
  const product = (F, G) => Array.from({ length: 16 }, (_, k) => cal3.axis.reduce((sum, _x, j) => sum + F[j * 4 + (k >> 2)] * G[j * 4 + (k % 4)], 0));
  const U = product(W, R);
  const size = Math.max(...U.map(Math.abs));
  check("simplsWeightsOrthonormaliseItsDirections", within(product(W, W), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1e-12) && U.every((v, k) => (k >> 2 > k % 4 ? Math.abs(v) <= 1e-12 * size : k >> 2 < k % 4 || v > 0)) && R.every((v, k) => Math.abs(v - [0, 1, 2, 3].reduce((sum, a) => sum + W[(k >> 2) * 4 + a] * U[a * 4 + (k % 4)], 0)) <= 1e-12 * size));
  // AuditModelFixesTest: data in small units have the same model.
  const s = Array.from({ length: 10 }, (_, i) => i + 1);
  const X = s.map((v) => [Math.sin(v) + 0.1 * v, Math.cos(1.7 * v) + 0.1 * v]);
  const Y = X.map(([a, b], i) => [a + 2 * b, -a + 0.5 * b + 0.05 * Math.sin(3 * s[i]), 0.3 * a * a]);
  const small = [];
  for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
    const [plain, tiny] = await Promise.all([1, 1e-5].map((unit) => P(pw.pls({ components: 2, algorithm })).fit(matrixData(X.map((x) => x.map((v) => unit * v)), Y.map((y) => y.map((v) => unit * v))))));
    if (!within(tiny.coef, list(plain.coef), 1e-10 * Math.max(...plain.coef.map(Math.abs))) || tiny.maxStableComponents !== plain.maxStableComponents) small.push(algorithm);
  }
  check("small units change no coefficient, with more responses than variables", !small.length, small.join());

  // What reads a model by its scores is not told how long they are.
  const [ik, ds] = await Promise.all(["ikpls1", "dspls"].map((algorithm) => P(pw.snv(), pw.pls({ components: 4, algorithm, storeCovariance: true })).fit(cal3)));
  const cal = new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") });
  const told = await Promise.all([ik, ds].map(async (m) => [
    ...(await m.diagnostics(test3)).rows.flatMap(({ t2, q, dmodx }) => [t2, q, dmodx]),
    ...(await m.regressionInfluence(cal3)).perResponse.flatMap(({ paths }) => paths.at(-1).rows.map((row) => row.cooksDistance)),
    ...(await m.sampleDiagnostics(cal, { response: "Cells" })).rows.flatMap((row) => [row.leverage, row.studentizedResidual, row.t2, row.q]),
    ...(await m.studentizedResiduals(cal3)).perResponse.map((one) => one.criticalValue),
  ]));
  check('T², Q, influence and residuals of "dspls" are those of "ikpls1"', near(told[1], told[0], 1e-9) && told[0].length > 200);
  const bare = await Promise.all(["ikpls1", "dspls"].map((algorithm) => P(pw.pls({ components: 4, algorithm, storeCovariance: true })).fit(cal3)));
  for (const missingX of ["pmp", "tsr"]) { const [a, b] = await Promise.all(bare.map((m) => m.predict(holes, { missingX }))); check(`... and so are the predictions of rows with gaps, "${missingX}"`, alike(b.values, list(a.values), 1e-10)); }
  const gappy = new pw.Dataset({ ...cal3, X: cal3.X.map((v, k) => (k % 41 === 7 ? NaN : v)) });
  const filled_ = await Promise.all(["ikpls1", "dspls", "simpls"].map(async (algorithm) => P(pw.pls({ components: 3, missingX: "em", algorithm })).fit(gappy)));
  const predictions = await Promise.all(filled_.map(async (m) => list((await m.predict(test3)).values)));
  check('missingX: "em" fills the gaps with the algorithm that is asked for', alike(predictions[1], predictions[0], 1e-8) && !alike(predictions[2], predictions[0], 1e-7) && filled_.every((m) => m.imputation.converged));

  // A refit without a row is one by the same algorithm.
  const template = P(pw.pls({ components: 3, algorithm: "simpls" }));
  const model = await template.fit(cal3);
  const { perResponse } = await model.regressionInfluence(cal3, { method: "refit", components: [3], refitRows: ["C3", "C9"] });
  const all = (await model.predict(cal3)).values;
  const wanted = [];
  for (const row of [2, 8]) {
    const without = (await (await template.fit(cal3.take(rowsOf(cal3).filter((i) => i !== row)))).predict(cal3)).values;
    for (const j of [0, 1, 2]) { const of = (f) => rowsOf(cal3).reduce((sum, i) => sum + f(i * 3 + j), 0); wanted.push(of((k) => (all[k] - without[k]) ** 2) / ((4 * of((k) => (cal3.Y[k] - all[k]) ** 2)) / 22)); }
  }
  check('Cook\'s distances of "simpls" by refits are those of fit() without the row', near([2, 8].flatMap((row) => perResponse.map(({ paths }) => paths.at(-1).rows[row].cooksDistance)), wanted, 1e-9), JSON.stringify([perResponse.map(({ paths }) => paths.at(-1).rows[2]?.cooksDistance), wanted]));

  const constant = await P(pw.pls({ components: 2, algorithm: "simpls" })).fit(new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => k % 3) }));
  check("responses that do not vary leave no component, which is said", constant.maxStableComponents === 0 && constant.coef.every((v) => v === 0) && constant.warnings.length === 1);
  const text = JSON.stringify(pw.recipe({ study: cal, window: [cal3.axis[0], cal3.axis.at(-1)], template }));
  check("a recipe keeps the algorithm", same(list((await (await pw.openRecipe(text).template.fit(cal3)).predict(test3)).values), list((await model.predict(test3)).values)));
}
// ------------------------------------------------------------ searches

console.log("\nSearches with several responses, and with rows without a reference\n");
{
  const missing = numbers.missingReferences;
  const gappy = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (missing.some(([row, j]) => k === 3 * row + j) ? NaN : v)) });
  const ofPls = (more, ...before) => ({ k }) => P(...before, pw.pls({ components: k, ...more }));
  const scoresOf = (result) => result.results.map((row) => row.score);
  /** What crossValidate() says of the pipeline a search chose, in the fields both have. */
  const asCrossValidated = async (result, template, d, options) => {
    const alone = await pw.crossValidate(template, d, options);
    return inWords([result.bestCV.predictions, result.bestScore, result.bestCV.pooledScore, result.bestCV.foldScores, result.bestCV.meanScore, result.bestCV.unscoredIds]) === inWords([alone.predictions, alone.score, alone.pooledScore, alone.foldScores, alone.meanScore, alone.unscoredIds]);
  };

  // NumPy: the same curve as crossValidate's, whose fixture it is
  const { crossValidation: reference } = numbers;
  const counts = [1, 2, 3, 4, 5];
  const curve = counts.map((_, a) => meanOf(reference.rmsePerResponse.map((each) => each[a])));
  const grid = await pw.gridSearch(ofPls({ missingY: "omit" }, pw.standardScale()), { k: counts }, gappy, { foldIds: reference.foldIds });
  check(`gridSearch() over 1 to 5 components ranks them by the mean RMSECV of the responses: NumPy (${numbers.tolerance})`, scoresOf(grid).every((v, a) => Math.abs(v / curve[a] - 1) <= numbers.tolerance) && grid.bestIndex === curve.indexOf(Math.min(...curve)) && same(grid.results.map((row) => row.status), counts.map(() => "passed")), JSON.stringify([scoresOf(grid), curve]));
  const best = reference.path[grid.bestIndex];
  const sizes = [0, 1, 2].map((j) => Math.max(...best.filter((_, k) => k % 3 === j).map(Math.abs)));
  check("... and gives the held-out predictions of the best, those of the rows it does not score too", grid.bestCV.predictions.values.every((v, k) => Math.abs(v - best[k]) <= numbers.tolerance * sizes[k % 3]) && same(grid.bestCV.unscoredIds, gappy.ids.filter((_, i) => missing.some(([row]) => row === i))) && same(grid.bestCV.predictions.responseNames, cal3.responseNames));
  check("one cross-validation serves every number of components", grid.numCrossValidations === 1 && grid.numCandidates === 5);
  const line = await pw.crossValidate(P(pw.standardScale(), pw.pls({ components: 5, missingY: "omit" })), gappy, { foldIds: reference.foldIds });
  check("... and is that of crossValidate(), to the last bit", same(scoresOf(grid), list(line.rmsecv)) && inWords(list(grid.bestCV.predictions.values)) === inWords(list(line.outOfFold[grid.bestIndex])));
  const whole = await P(pw.standardScale(), pw.pls({ components: grid.bestIndex + 1, missingY: "omit" })).fit(gappy);
  check("bestEstimator is the fit of all rows, and leaves the same out", inWords(await grid.bestEstimator.predict(cal3)) === inWords(await whole.predict(cal3)) && same(grid.bestEstimator.omittedIds, whole.omittedIds) && whole.omittedIds.length > 0);

  // Scoring, weights and folds as crossValidate has them; candidates that share no fit
  const wrong = [];
  const heavy = cal3.ids.map((_, i) => (i * i) % 5);
  const largest = (truth, predicted) => Math.max(...truth.map((row, i) => Math.max(...row.map((v, j) => Math.abs(v - predicted[i][j])))));
  for (const [name, options] of Object.entries({ mae: { scoring: "mae" }, "r2, mean-fold": { scoring: "r2", aggregation: "mean-fold" }, "rmse, weights": { scoring: "rmse", weights: heavy }, "a function": { scoring: largest, direction: "minimize" }, "a function, mean-fold": { scoring: largest, direction: "minimize", aggregation: "mean-fold" } })) {
    for (const d of [cal3, gappy]) {
      const candidates = { k: [1, 2, 3], window: [5, 9] };
      const make = ({ k, window }) => P(pw.savgol({ window, polyOrder: 2 }), pw.standardScale(), pw.pls({ components: k, missingY: "omit" }));
      const result = await pw.gridSearch(make, candidates, d, { method: "kfold", folds: 3, ...options });
      const { direction, ...others } = options;
      const same_ = await Promise.all(result.results.map(async ({ parameters, score }) => near([score], [(await pw.crossValidate(make(parameters), d, { method: "kfold", folds: 3, ...others })).score], 1e-13)));
      if (!same_.every(Boolean) || result.numCrossValidations !== 2) wrong.push(`${name}: scores`);
      // (crossValidate gives a function no pooled score beside the mean of the folds: null there, NaN here.)
      if (name !== "a function, mean-fold" && !(await asCrossValidated(result, make(result.bestParameters), d, { method: "kfold", folds: 3, ...others }))) wrong.push(`${name}: the best`);
    }
  }
  check("each scoring, with weights and over the folds, gives what crossValidate() of each candidate gives", !wrong.length, wrong.join("; "));

  // PLSPathSearchTest.m: its data, and its tests with two responses
  const t = Array.from({ length: 18 }, (_, i) => -1.3 + (2.9 * i) / 17);
  const [X, Y] = [t.map((v) => [v, v ** 2, Math.sin(2 * v), Math.cos(3 * v), Math.exp(0.4 * v)]), t.map((v) => [1.3 * v + 0.4 * v ** 2 + 0.2 * Math.sin(2 * v) - 0.3 * Math.cos(3 * v) + 0.11 * Math.exp(0.4 * v), -0.2 * v + 0.6 * v ** 2 - 0.7 * Math.sin(2 * v) + 0.3 * Math.cos(3 * v) - 0.2 * Math.exp(0.4 * v)])];
  const path = matrixData(X, Y);
  const thirds = { foldIds: t.map((_, i) => i % 3) };
  const fast = await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3], path, thirds);
  const slow = [];
  for (const steps of [[], [pw.snv()]]) for (const components of [1, 2, 3]) slow.push((await pw.crossValidate(P(...steps, pw.pls({ components })), path, thirds)).rmse);
  check("plsPathSearch(): every recipe and count scores as a cross-validation of its own (pathMatchesIndependentFits)", near(scoresOf(fast), slow, 2e-12) && same(fast.results.map((r) => [r.candidate, r.components]), [[0, 1], [0, 2], [0, 3], [1, 1], [1, 2], [1, 3]]) && fast.numCrossValidations === 2 && fast.bestEstimator.responseNames.length === 2, JSON.stringify([scoresOf(fast), slow]));
  const tolerant = await pw.plsPathSearch([[]], [1, 2, 3], path, { ...thirds, scoreTolerance: 10 });
  check("... and the fewest within scoreTolerance come with their own predictions", tolerant.bestNumComponents === 1 && tolerant.optimalNumComponents === 3 && inWords(tolerant.bestCV.predictions) === inWords((await pw.crossValidate(P(pw.pls({ components: 1 })), path, thirds)).predictions) && tolerant.bestEstimator.components === 1);
  const byRow = await pw.plsPathSearch([[]], [1, 2], path, { method: "loo", aggregation: "mean-fold", refit: false });
  const last = list(byRow.bestCV.predictions.values).slice(-2);
  check("the score of one row is the mean of the absolute errors of its responses (oneRowMultiresponseScoresUseResponseAveraging, namedMetricPreservesOneRowMultiresponseBatches)", near([byRow.bestCV.foldScores[17]], [meanOf(last.map((v, j) => Math.abs(v - Y[17][j])))], 2e-12) && near([byRow.bestScore], [meanOf(byRow.bestCV.foldScores)]), JSON.stringify(byRow.bestCV.foldScores[17]));
  const infeasible = await pw.plsPathSearch([[]], [1, 40, 2], path, thirds);
  check("a count that no fold can have fails alone (infeasibleCountsFailWithoutDiscardingLowerCounts)", same(infeasible.results.map((r) => [r.status, r.errorCode, r.rank === null]), [["passed", null, false], ["failed", "COMPONENTS_UNAVAILABLE", true], ["passed", null, false]]) && near([infeasible.results[0].score, infeasible.results[2].score], [slow[0], slow[1]], 2e-12), JSON.stringify(infeasible.results));
  await refused('... and stops the search with errorAction: "error" (strictInfeasibleCountStopsWithSourceError)', () => pw.plsPathSearch([[]], [1, 40], path, { ...thirds, errorAction: "error" }), "COMPONENTS_UNAVAILABLE");

  // The same response three times is one
  const glucose = cal3.response("Glucose");
  const thrice = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]), responseNames: ["a", "b", "c"], responseUnits: ["%", "%", "%"] });
  const settings = { k: [1, 2, 3, 4], derivative: [0, 1] };
  const smoothed = ({ k, derivative }) => P(pw.savgol({ window: 7, polyOrder: 2, derivative }), pw.pls({ components: k }));
  for (const [name, options] of Object.entries({ rmse: { folds: 5 }, "r2, over the folds": { folds: 5, scoring: "r2", aggregation: "mean-fold" } })) {
    const [of1, of3] = [await pw.gridSearch(smoothed, settings, glucose, options), await pw.gridSearch(smoothed, settings, thrice, options)];
    check(`one response three times has the search of one, which the engine runs (${name})`, near(scoresOf(of3), scoresOf(of1), 1e-10) && same(of3.results.map((r) => r.rank), of1.results.map((r) => r.rank)) && of3.numCrossValidations === of1.numCrossValidations && same(of3.warnings, of1.warnings), JSON.stringify([scoresOf(of1), scoresOf(of3)]));
  }
  const [drawn, all] = [await pw.randomSearch(smoothed, settings, cal3, { folds: 5, numCandidates: 3, seed: 4 }), await pw.gridSearch(smoothed, settings, cal3, { folds: 5 })];
  check("randomSearch() gives its candidates the scores that gridSearch() gives them", near(scoresOf(drawn), drawn.candidateIndices.map((k) => scoresOf(all)[k])) && drawn.bestOriginalIndex === drawn.candidateIndices[drawn.bestIndex]);

  // Candidates that do not take the references fail alone
  const mixed = await pw.gridSearch(({ model }) => P(model === "pls" ? pw.pls({ components: 2 }) : model === "svr" ? pw.svr() : pw.huberPls({ components: 1 })), { model: ["pls", "huber", "svr"] }, cal3, { folds: 4 });
  check("a model that takes one response fails, and says so", same(mixed.results.map((r) => [r.status, r.errorCode]), [["passed", null], ["failed", "SEVERAL_RESPONSES"], ["passed", null]]) && mixed.results[1].errorMessage.startsWith("huberPls() takes one response"), JSON.stringify(mixed.results.map((r) => r.errorMessage)));
  await refused("... and where it is the only one, the search", () => pw.gridSearch(({ k }) => P(pw.huberPls({ components: k })), { k: [1, 2] }, cal3, { folds: 4 }), "NO_SUCCESSFUL_CANDIDATES", 'All 2 candidates failed. First failure [SEVERAL_RESPONSES]: huberPls() takes one response, and this dataset has 3 ("Glucose", "Lactate", "Cells"). Fit one model for each: template.fit(data.response("Glucose")). (patworks:modelSelection:NoSuccessfulCandidates)');
  await refused("a model of pure spectra, which learns none: its score needs one", () => pw.gridSearch(({ algorithm }) => P(pw.cls({ pureSpectra: pure, component: 0, algorithm })), { algorithm: ["ls"] }, three.cal, { folds: 4 }), "NO_SUCCESSFUL_CANDIDATES", 'All 1 candidates failed. First failure [SEVERAL_RESPONSES]: cls() with given spectra predicts one value of a spectrum, and this dataset has 3 ("Moisture", "Protein", "Fat"): give it the one to compare with, data.response("Moisture"). (patworks:modelSelection:NoSuccessfulCandidates)');
  const needs = await pw.gridSearch(({ missingY }) => P(pw.pls({ components: 2, missingY })), { missingY: ["error", "omit"] }, gappy, { folds: 4 });
  check("a pls() that needs every reference fails where rows lack one, beside one that leaves them out", same(needs.results.map((r) => [r.status, r.errorCode]), [["failed", "NON_FINITE"], ["passed", null]]), JSON.stringify(needs.results.map((r) => r.errorMessage)));
  // (one response has the words it had; of several they say what to do)
  const rows = gappy.ids.filter((_, i) => !gappy.hasReference()[i]).join(", ");
  const leave = (or = "") => `These rows have a missing or infinite reference value: ${rows}. Leave them out with data.whereReferences()${or}.`;
  const omits = ', or with missingY: "omit" of pls()';
  check("... and that one says both ways out", needs.results[0].errorMessage === leave(omits), needs.results[0].errorMessage);
  for (const [what, d, words] of [["several responses", gappy, leave], ["one", gappy.response(gappy.responseNames[missing[0][1]]), () => undefined]]) {
    await refused(`rows without a reference are refused where no candidate leaves them out (${what})`, () => pw.gridSearch(ofPls(), { k: [1, 2] }, d, { folds: 4 }), "NON_FINITE", words(omits), "MATLAB:validators:mustBeFinite");
    await refused("... and by randomSearch()", () => pw.randomSearch(ofPls(), { k: [1, 2] }, d, { folds: 4, numCandidates: 1 }), "NON_FINITE", words(omits), "MATLAB:validators:mustBeFinite");
    await refused("... and by plsPathSearch(), whose models leave none out", () => pw.plsPathSearch([[]], [1, 2], d, { folds: 4 }), "NON_FINITE", words(), "MATLAB:validators:mustBeFinite");
    await refused("... and folds that cannot be, where one does", () => pw.gridSearch(ofPls({ missingY: "omit" }), { k: [1, 2] }, d, { folds: 4, foldIds: d.ids.map((_, i) => i % 4) }), "INVALID_SPLIT");
  }
  await refused("... behind a step that learns them, whereReferences() alone is named", () => pw.gridSearch(ofPls({}, pw.osc()), { k: [1, 2] }, gappy, { folds: 4 }), "NON_FINITE", leave(), "MATLAB:validators:mustBeFinite");
  await refused("an infinite reference is refused at once", () => pw.gridSearch(() => { throw new Error("not reached"); }, { k: [1] }, new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 7 ? Infinity : v)) }), { folds: 4 }), "NON_FINITE");

  // One response with rows left out, by every algorithm
  const lacking = new pw.Dataset({ ...glucose, y: glucose.y.map((v, i) => ([3, 17].includes(i) ? NaN : v)) });
  const kept = ["ikpls1", "ikpls2", "simpls", "dspls"];
  const single = await pw.gridSearch(({ k, algorithm }) => P(pw.snv(), pw.pls({ components: k, algorithm, missingY: "omit" })), { k: [1, 2, 3], algorithm: kept }, lacking, { folds: 5 });
  const curves = (await Promise.all(kept.map((algorithm) => pw.crossValidate(P(pw.snv(), pw.pls({ components: 3, algorithm, missingY: "omit" })), lacking, { folds: 5 })))).map((r) => list(r.rmsecv));
  check("one response with rows left out: the curve of crossValidate() with every algorithm", same(scoresOf(single), curves.flat()) && single.numCrossValidations === 4 && same(single.bestCV.unscoredIds, [3, 17].map((i) => lacking.ids[i])) && !("responseNames" in single.bestCV.predictions) && single.bestEstimator.constructor === (await P(pw.pls({ components: 1 })).fit(glucose)).constructor);

  // Gaps in the spectra: each count of components has its own imputation
  const holed = new pw.Dataset({ ...gappy, X: gappy.X.map((v, k) => (k % 97 === 5 ? NaN : v)) });
  const em = await pw.gridSearch(ofPls({ missingX: "em", missingY: "omit" }), { k: [1, 2] }, holed, { folds: 4 });
  const each = await Promise.all([1, 2].map((components) => pw.crossValidate(P(pw.pls({ components, missingX: "em", missingY: "omit" })), holed, { folds: 4 })));
  check('missingX: "em": no fit is shared, and each candidate is its cross-validation', same(scoresOf(em), each.map((r) => r.rmse)) && em.numCrossValidations === 2 && same(em.bestCV.emConvergence, each[em.bestIndex].emConvergence) && em.bestCV.emConvergence.length === 4);

  // What it says of units
  const units = 'The score is the mean RMSE over responses in different units, so the one with the largest numbers decides which candidate is best. With { scoring: "r2" } each counts alike; data.response("Glucose") searches for one alone.';
  const odd = new pw.Dataset({ ...cal3, responseUnits: ["%", "", "g/L"] });
  const warned = await Promise.all([[odd, {}], [odd, { scoring: "rmse" }], [new pw.Dataset({ ...cal3, responseUnits: ["%", "", "%"] }), {}]].map(async ([d, options]) => (await pw.gridSearch(ofPls(), { k: [1] }, d, { folds: 4, refit: false, ...options })).warnings.includes(units)));
  check("responses in different units are warned of, where the RMSE is taken without being asked for", same(warned, [true, false, false]), JSON.stringify(warned));
}

// ------------------------------------------------------------ nested validation

console.log("\nA nested validation of several responses\n");
{
  const tuned = (options = {}) => (train, inner) => pw.gridSearch(({ k }) => P(pw.standardScale(), pw.pls({ components: k })), { k: [1, 2, 3, 4, 5] }, train, { ...inner, ...options });
  // NumPy: the counts chosen inside each outer fold, and the outer predictions by them
  for (const [scoring, expected] of Object.entries(numbers.nested)) {
    const nested = await pw.nestedValidate((train) => tuned({ foldIds: train.ids.map((_, i) => i % 3), scoring })(train, {}), cal3, { folds: 4 });
    const sizes = [0, 1, 2].map((j) => Math.max(...expected.predictions.filter((_, k) => k % 3 === j).map(Math.abs)));
    check(`by ${scoring}: the choices of the inner folds, the outer predictions and their scores: NumPy (${numbers.tolerance})`, same(nested.outerFolds.map((fold) => fold.bestParameters.k), expected.chosen) && new Set(expected.chosen).size > 1 && expected.predictions.every((v, k) => Math.abs(nested.predictions.values[k] - v) <= numbers.tolerance * sizes[k % 3]) && near([nested.score, nested.meanScore, ...nested.foldScores], [expected.pooledScore, expected.meanScore, ...expected.foldScores], 1e-11) && nested.scoring === scoring, JSON.stringify([nested.outerFolds.map((fold) => fold.bestParameters.k), nested.score, nested.foldScores]));
  }
  const nested = await pw.nestedValidate(tuned({ scoring: "r2" }), cal3, { folds: 4 });
  const each = await pw.evaluate(cal3, nested.predictions);
  check('the score is the mean of what evaluate() says of each response, and "auto" the metric of the search', near([nested.score], [meanOf(each.perResponse.map((r) => r.r2))], 1e-11) && nested.scoring === "r2" && same(nested.predictions.responseNames, cal3.responseNames) && same(nested.predictions.ids, cal3.ids));
  const alone = await pw.nestedValidate((train, inner) => pw.gridSearch(() => P(pw.snv(), pw.pls({ components: 3 })), [{}], train, inner), cal3, { folds: 4, weights: cal3.ids.map((_, i) => 1 + (i % 3)) });
  const plain = await pw.crossValidate(P(pw.snv(), pw.pls({ components: 3 })), cal3, { folds: 4, weights: cal3.ids.map((_, i) => 1 + (i % 3)) });
  check("a search with nothing to choose is that cross-validation", near(alone.predictions.values, list(plain.predictions.values)) && near([alone.score, alone.meanScore, ...alone.foldScores], [plain.score, plain.meanScore, ...plain.foldScores]));
  const seen = [];
  const worst = (truth, predicted) => seen.push([truth.length, truth[0].length, predicted.length, predicted[0].length]) && Math.max(...truth.map((row, i) => Math.max(...row.map((v, j) => Math.abs(v - predicted[i][j])))));
  const byFunction = await pw.nestedValidate(tuned(), cal3, { folds: 4, scoring: worst, aggregation: "mean-fold" });
  const errors = cal3.Y.map((v, k) => Math.abs(v - byFunction.predictions.values[k]));
  check("a scoring function gets lists of rows, of each outer fold and then of all", same(seen, [7, 7, 6, 6, 26].map((n_) => [n_, 3, n_, 3])) && same(byFunction.foldScores, [0, 1, 2, 3].map((f) => Math.max(...errors.filter((_, k) => Math.floor(k / 3) % 4 === f)))) && near([byFunction.score, byFunction.pooledScore], [meanOf(byFunction.foldScores), Math.max(...errors)]), JSON.stringify([seen, byFunction.foldScores]));

  // One response three times
  const thrice = new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]), responseNames: ["a", "b", "c"], responseUnits: ["%", "%", "%"] });
  const [of1, of3] = [await pw.nestedValidate(tuned(), cal3.response("Glucose"), { folds: 4 }), await pw.nestedValidate(tuned(), thrice, { folds: 4 })];
  check("one response three times has the nested validation of one", near([of3.score, of3.meanScore, ...of3.foldScores], [of1.score, of1.meanScore, ...of1.foldScores], 1e-10) && same(of3.outerFolds.map((fold) => fold.bestIndex), of1.outerFolds.map((fold) => fold.bestIndex)) && same(of3.warnings, of1.warnings));

  // What the model of a search predicts
  const turned = await pw.nestedValidate((train, inner) => tuned({ scoring: "r2" })(train.response(["Cells", "Glucose", "Lactate"]), inner), cal3, { folds: 4 });
  check("a search whose model has the responses in another order is read by their names", near(turned.predictions.values, list(nested.predictions.values), 1e-9) && near([turned.score], [nested.score], 1e-9));
  await refused("one of two responses is refused", () => pw.nestedValidate((train, inner) => tuned()(train.response(["Glucose", "Cells"]), inner), cal3, { folds: 4 }), "SHAPE_MISMATCH", 'Outer predictions must match the held-out response shape: the data have 3 responses ("Glucose", "Lactate", "Cells"), and the model of the search predicts 2 ("Glucose", "Cells"). The search must fit all it is given: for ["Glucose","Cells"] alone, validate on data.response(["Glucose","Cells"]). (patworks:modelSelection:PredictionSize)', "patworks:modelSelection:PredictionSize");
  await refused("... and one of one", () => pw.nestedValidate((train, inner) => tuned()(train.response("Glucose"), inner), cal3, { folds: 4 }), "SHAPE_MISMATCH", 'Outer predictions must match the held-out response shape: the data have 3 responses ("Glucose", "Lactate", "Cells"), and the model of the search predicts 1 ("Glucose"). The search must fit all it is given: for "Glucose" alone, validate on data.response("Glucose"). (patworks:modelSelection:PredictionSize)', "patworks:modelSelection:PredictionSize");
  await refused("... and several of data with one", () => pw.nestedValidate(async (train, inner) => tuned()(cal3.take(cal3.ids.flatMap((id, i) => (train.ids.includes(id) ? [i] : []))), inner), cal3.response("Glucose"), { folds: 4 }), "SHAPE_MISMATCH", 'Outer predictions must match the held-out response shape: the data have 1 response ("Glucose"), and the model of the search predicts 3 ("Glucose", "Lactate", "Cells"). (patworks:modelSelection:PredictionSize)', "patworks:modelSelection:PredictionSize");
  const gappy = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 10 ? NaN : v)) });
  await refused("every row needs its references, as the outer score is of all", () => pw.nestedValidate(() => { throw new Error("not reached"); }, gappy, { folds: 4 }), "NON_FINITE", `These rows have a missing or infinite reference value: ${cal3.ids[3]}. Leave them out with data.whereReferences().`, "MATLAB:validators:mustBeFinite");

  const units = 'The score is the mean RMSE over responses in different units, so the one with the largest numbers decides it. With { scoring: "r2" } each counts alike; pw.evaluate(data, nested.predictions) has each by itself.';
  const says = async (options, inner) => (await pw.nestedValidate(tuned(inner), cal3, { folds: 4, ...options })).warnings.includes(units);
  check("a mean RMSE over different units is warned of, where it was not asked for", same([await says({}), await says({ scoring: "rmse" }), await says({}, { scoring: "r2" })], [true, false, false]));
}

// ------------------------------------------------------------ permutations

console.log("\nA permutation test of several responses\n");
{
  const { orders, components, rmse, r2 } = numbers.permutations;
  const template = P(pw.standardScale(), pw.pls({ components }));
  for (const [scoring, expected] of Object.entries({ rmse, r2 })) {
    const result = await pw.permutationTest(template, cal3, { permutations: orders, cv: { folds: 5, scoring } });
    check(`by ${scoring}: the statistic of the data and of four orders of their rows: NumPy (${numbers.tolerance})`, near([result.observedStatistic, ...result.nullStatistics], expected, 1e-11) && result.pValue === 1 / 5 && result.scoring === scoring, JSON.stringify([result.observedStatistic, list(result.nullStatistics)]));
  }
  // PermutationExpansionTest.m, multiresponseRowsMoveTogether
  const four = matrixData([[1], [2], [3], [4]], [[1, 2], [2, 4], [3, 6], [4, 8]]);
  let [broken, calls] = [0, 0];
  const paired = (d) => {
    calls++;
    if (![0, 1, 2, 3].every((i) => d.Y[2 * i + 1] === 2 * d.Y[2 * i])) broken++;
    return d.X.reduce((sum, v, i) => sum + v * d.Y[2 * i], 0);
  };
  const moved = await pw.permutationTest(paired, four, { numPermutations: 7, seed: 11, returnPermutations: true, direction: "maximize" });
  check("the responses of a row move together (multiresponseRowsMoveTogether)", broken === 0 && calls === 8 && moved.numEvaluations === 8 && moved.permutations.length === 7 && moved.permutations.every((rows) => rows.length === 4) && same(list(moved.nullStatistics), moved.permutations.map((rows) => rows.reduce((sum, row, i) => sum + (i + 1) * (row + 1), 0))));

  const cv = { folds: 5 };
  const result = await pw.permutationTest(template, cal3, { cv, numPermutations: 5, seed: 3, returnPermutations: true });
  const direct = async (rows) => (await pw.crossValidate(template, new pw.Dataset({ ...cal3, Y: Float64Array.from(rows.flatMap((row) => list(cal3.Y.slice(3 * row, 3 * row + 3)))) }), cv)).rmse;
  check("each statistic is the RMSECV of crossValidate(), to the last bit", same([result.observedStatistic, ...result.nullStatistics], await Promise.all([rowsOf(cal3), ...result.permutations].map(direct))));
  const one = await pw.permutationTest(template, cal3.response("Glucose"), { cv, numPermutations: 5, seed: 3, returnPermutations: true });
  const thrice = await pw.permutationTest(template, new pw.Dataset({ ...cal3, Y: cal3.Y.map((_, k) => cal3.Y[k - (k % 3)]), responseNames: ["a", "b", "c"], responseUnits: ["", "", ""] }), { cv, numPermutations: 5, seed: 3 });
  check("a seed draws the orders it draws for one response, and one response three times has its statistics", same(one.permutations, result.permutations) && near(thrice.nullStatistics, list(one.nullStatistics), 1e-10) && near([thrice.observedStatistic, thrice.pValue], [one.observedStatistic, one.pValue], 1e-10) && same(thrice.warnings, one.warnings));
  const search = await pw.permutationTest(async (d) => {
    const { bestScore: score, scoring } = await pw.gridSearch(({ k }) => P(pw.pls({ components: k })), { k: [1, 2] }, d, { folds: 4, scoring: "r2", refit: false });
    return { score, scoring };
  }, cal3, { numPermutations: 4 });
  check("a function may choose again in every shuffle", search.direction === "maximize" && search.pValue === 1 / 5 && search.nullStatistics.length === 4);
  const whole = await pw.permutationTest((d) => pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => P(pw.pls({ components: k })), { k: [1, 2] }, train, inner), d, { folds: 3 }), cal3, { numPermutations: 1 });
  check("... and give back a nested validation as it is", whole.scoring === "rmse" && whole.nullStatistics.length === 1);

  await refused("every reference is needed", () => pw.permutationTest(P(pw.pls({ components: 2, missingY: "omit" })), new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 10 ? NaN : v)) }), { numPermutations: 2 }), "NON_FINITE", `Y must contain finite responses or labels in sample rows. These rows lack one: ${cal3.ids[3]}. Leave them out with data.whereReferences(). (patworks:modelSelection:ResponseSize)`, "patworks:modelSelection:ResponseSize");
  await refused("a model that takes one response says so", () => pw.permutationTest(P(pw.huberPls()), cal3, { numPermutations: 2 }), "SEVERAL_RESPONSES", 'huberPls() takes one response, and this dataset has 3 ("Glucose", "Lactate", "Cells"). Fit one model for each: template.fit(data.response("Glucose")).');
  const units = 'The statistic is the mean RMSE over responses in different units, so the one with the largest numbers decides the p-value. With cv: { scoring: "r2" } each counts alike; data.response("Glucose") tests one alone.';
  check("a mean RMSE over different units is warned of, where it was not asked for", result.warnings.includes(units) && !(await pw.permutationTest(template, cal3, { cv: { ...cv, scoring: "rmse" }, numPermutations: 1 })).warnings.includes(units), JSON.stringify(result.warnings));
}

// ------------------------------------------------------------ recipes

console.log("\nA recipe of several responses\n");
{
  const study = new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") });
  const window = [study.axis[0], study.axis.at(-1)];
  const template = P(pw.standardScale(), pw.pls({ components: 3, missingY: "omit" }));
  const recipe = pw.recipe({ study, window, template, validation: { method: "kfold", folds: 4, seed: 5, scoring: "r2" } });
  const text = JSON.stringify(recipe);
  check("it names them with their units, says that it needs an engine that knows them, and names no single one", same(recipe.input.responses, [{ name: "Glucose", unit: "g/L" }, { name: "Lactate", unit: "mM" }, { name: "Cells", unit: "1/mL" }]) && same(recipe.requires, ["several-responses"]) && recipe.input.response === null && recipe.input.responseUnit === null, text.slice(0, 600));
  const opened = pw.openRecipe(text);
  check("openRecipe() reads all of it", same([opened.recipe.input, opened.recipe.requires, opened.template.describe(), opened.notes], [recipe.input, recipe.requires, template.describe(), []]), JSON.stringify([opened.recipe.input, opened.notes]));
  const again = cal3.response(opened.recipe.input.responses.map(({ name }) => name));
  const [ours, theirs] = [await template.fit(cal3), await opened.template.fit(again)];
  check("... as a pipeline that fits and predicts them, to the last bit", same(list((await theirs.predict(test3)).values), list((await ours.predict(test3)).values)));
  const [cv, wanted] = [await pw.crossValidate(opened.template, again, opened.cv), await pw.crossValidate(template, cal3, { method: "kfold", folds: 4, seed: 5, scoring: "r2" })];
  check("... and is cross-validated as before", same([cv.score, list(cv.foldIds), list(cv.predictions.values)], [wanted.score, list(wanted.foldIds), list(wanted.predictions.values)]));

  const one = pw.recipe({ study: study.response("Lactate"), window, template });
  check("a recipe of one response has neither", !("requires" in one) && !("responses" in one.input) && one.input.response === "Lactate" && one.input.responseUnit === "mM");
  const kinds = [three, first].map(({ cal }) => JSON.stringify(pw.recipe({ study: cal, window: [1000, 1390], template: plsda })));
  check("one of a classifier is that of the data with one response", kinds[0] === kinds[1] && !kinds[0].includes("Protein"));
  const mixture = pw.recipe({ study: three.cal, window: [1000, 1390], template: P(pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" })) });
  check("one of a model that learns no number names none", mixture.input.response === null && !("responses" in mixture.input) && !("requires" in mixture));
  await refused("a model that takes one response says so", () => pw.recipe({ study: three.cal, window: [1000, 1390], template: P(pw.huberPls()) }), "SEVERAL_RESPONSES", 'huberPls() takes one response, and this dataset has 3 ("Moisture", "Protein", "Fat"). Fit one model for each: template.fit(data.response("Moisture")).');

  const edited = (change) => {
    const file = JSON.parse(text);
    change(file);
    return () => pw.openRecipe(JSON.stringify(file));
  };
  const said = (names, response = "null", unit = "null") => `input.responses of a recipe must name two or more responses, each once, with response and responseUnit null; this one has ${names}, response ${response} and responseUnit ${unit}. (patworks:app:RecipeFile)`;
  await refused("one in the list", edited(({ input }) => input.responses.splice(1)), "RECIPE_FILE", said('["Glucose"]'));
  await refused("one twice", edited(({ input }) => (input.responses[2].name = "Glucose")), "RECIPE_FILE", said('["Glucose","Lactate","Glucose"]'));
  await refused("a single one beside them", edited(({ input }) => (input.response = "Lactate")), "RECIPE_FILE", said('["Glucose","Lactate","Cells"]', '"Lactate"'));
  await refused("a unit of one beside them", edited(({ input }) => (input.responseUnit = "mM")), "RECIPE_FILE", said('["Glucose","Lactate","Cells"]', "null", '"mM"'));
  await refused("one with an empty name, which no dataset has", edited(({ input }) => (input.responses[1].name = "")), "RECIPE_FILE", said('["Glucose","","Cells"]'));
  await refused("none, where the recipe requires them", edited(({ input }) => delete input.responses), "RECIPE_FILE", 'requires of this recipe has "several-responses", and its input.responses names none. (patworks:app:RecipeFile)');
  await refused("one without a name", edited(({ input }) => delete input.responses[1].name), "RECIPE_FILE");
  await refused("a unit that is no text", edited(({ input }) => (input.responses[1].unit = 3)), "RECIPE_FILE");
  await refused("a feature of a later version beside it", edited((file) => file.requires.push("later")), "RECIPE_VERSION", 'This recipe needs ["later"], which this version of PATworks Online does not know. Reload the page while online for a newer one. (patworks:app:WorkflowFormat)');
}

// ------------------------------------------------------------ the contract

console.log("\nWhat the contract says of three responses\n");
{
  const [ONE, SO_FAR, SEVERAL_] = [1, "one so far", "several"];
  const declarations = [...Object.keys(contract.STEPS).map((op) => [op, contract.declared({ op }).responses]), ...Object.keys(contract.MODELS).map((op) => [op, contract.declaredModel({ op }).responses])];
  check("each step, model and route takes 1, one so far or several", [...declarations, ...Object.entries(contract.ROUTES).map(([route, r]) => [route, r.responses])].every(([, takes]) => [undefined, ONE, SO_FAR, SEVERAL_].includes(takes)));

  // The sentence of each, on the route that fits it: the name in it is a function of the module, and the words are those of its kind.
  const wrong = [];
  let [counted, ofPatworks] = [0, 0];
  const together = [];
  for (const op of [...Object.keys(contract.STEPS), ...Object.keys(contract.MODELS)]) {
    const model = op in contract.MODELS;
    const alone = op === "PredictionEnsemble" ? { members: [{ steps: [{ op: "pls1" }] }] } : model ? { steps: [{ op }] } : [{ op }];
    const plan = contract.planOf(alone, "fit", { responses: NAMES });
    const refusal = contract.responsesRefusal(plan, NAMES);
    if (plan.response !== "numeric") {
      if (refusal || plan.several) wrong.push(`${op} learns no numbers and is refused`);
      continue;
    }
    const takes = (model ? contract.declaredModel({ op }) : contract.declared({ op })).responses;
    if (takes === SEVERAL_) {
      together.push(op);
      if (refusal || !plan.several) wrong.push(`${op} takes several and is refused: ${JSON.stringify(refusal)}`);
      continue;
    }
    counted++;
    const [, name] = refusal?.message.match(/^(\w+)\(\) /) ?? [];
    const one = `, and ${HAS}`;
    const wanted = takes === ONE ? `${name}() takes one response${one}${model ? ". Fit one model for each: template.fit(data.response(\"Moisture\"))." : ": give it data.response(\"Moisture\")."}` : `${name}() works with one response so far${one}: give it data.response("Moisture"). PATworks takes several.`;
    if (takes === ONE) ofPatworks++;
    if (typeof pw[name] !== "function" || refusal.message !== wanted || refusal.code !== "SEVERAL_RESPONSES" || refusal.upstream !== (takes === ONE) || refusal.opens !== (takes === ONE ? null : "A8")) wrong.push(`${op}: ${JSON.stringify(refusal)}`);
  }
  check(`the ${counted} steps and models that learn numbers say which function it is, and whether PATworks takes several (${ofPatworks} do not there either)`, counted + together.length >= 30 && !wrong.length, wrong.join("\n         "));

  check("pls() learns several together, by every algorithm, the steps, kernelPls(), locallyWeightedPls(), robustPls() and npls() as well, cls(), pacls() and an ensemble too, and the other models each by itself", same(together.sort(), ["CovSelSelector", "DirectOrthogonalization", "EISC", "FoldPLSSelector", "GaussianProcess", "IntervalPLSSelector", "KernelPLS", "LSSVM", "LocallyWeightedPLS", "MCUVESelector", "NPLS", "OPLSFilter", "OSC", "PredictionEnsemble", "RobustPLS", "SVR", "cls", "knnRegression", "mlr", "pacls", "pcr", "pls1"]) && contract.responsesRefusal(contract.planOf({ steps: [{ op: "SNV" }, { op: "pls1", algorithm: "simpls" }] }, "fit", { responses: NAMES }), NAMES) === null, together.join(", "));

  // By name, as PATworks' help and source say it (the engine's models and steps, and the models of the later families).
  const inPatworks = ["CARSSelector", "GradientBoostingRegressor", "HuberPLS", "OPLEC", "PredictorEnvelope", "RandomForestRegressor", "RecursivePLSSelector", "SPORT"];
  const declaredOne = [...Object.entries(contract.STEPS).filter(([, s]) => s.item !== "later").map(([op]) => contract.declared({ op })), ...Object.keys(contract.MODELS).map((op) => contract.declaredModel({ op }))].filter((d) => d.response === "numeric" && d.responses === ONE).map((d) => d.op).sort();
  check(`PATworks takes one response in ${inPatworks.join(", ")}, and several in the others`, same(declaredOne, inPatworks), declaredOne.join(", "));

  const said = (template, route, names = NAMES) => contract.planOf(template, route, { responses: names }).refusal;
  const steps = (...ops) => ({ steps: ops.map((op) => ({ op })) });
  // (No model or step is so at present: a step that says it, before one that takes one in PATworks too.)
  const soFar = (...before) => contract.responsesRefusal({ ...contract.planOf(steps("SVR"), "fit"), steps: [{ ...contract.declared({ op: "OSC" }), responses: SO_FAR }, ...before.map((op) => contract.declared({ op }))] }, NAMES);
  check("what works with one response so far says that PATworks takes several", same([soFar().message, soFar().upstream, soFar().opens], [`osc() works with one response so far, and ${HAS}: give it data.response("Moisture"). PATworks takes several.`, false, "A8"]));
  check("... and what takes one in PATworks too is named before it", soFar("CARSSelector").message.startsWith("carsSelector() takes one response"));
  check("... also in a member of an ensemble", said({ members: [steps("pls1"), steps("HuberPLS")] }, "crossValidate").message.startsWith("huberPls() takes one response"));
  check("... else the route, then the first step", said(steps("OPLEC", "pls1"), "mccvOutlierMap").message.startsWith("mccvOutlierMap() takes one response") && ["fit", "crossValidate", "crossValidate(splits)"].every((route) => said(steps("OPLEC", "CARSSelector", "pls1"), route).message.startsWith("oplec() takes one")));
  check("a refusal of the route on other grounds comes before", said(steps("VIPSelector", "pls1"), "crossValidate").reason === "fitted-model");
  const pureCls = (...before) => ({ steps: [...before.map((op) => ({ op })), { op: "cls", pureSpectra: [[1, 2]] }] });
  check("a model of given spectra is fitted beside several, also behind a step that learns them, and not compared with them", [pureCls(), pureCls("OSC")].every((template) => said(template, "fit") === null && !contract.planOf(template, "fit", { responses: NAMES }).several && ["crossValidate", "crossValidate(splits)", "gridSearch", "permutationTest", "nestedValidate"].every((route) => said(template, route)?.message === `cls() with given spectra predicts one value of a spectrum, and ${HAS}: give it the one to compare with, data.response("Moisture").` && said(template, route, ["Moisture"]) === null)));
  check("a classifier, and one response, are not refused", said(steps("plsda"), "crossValidate") === null && said(steps("OPLEC", "pls1"), "crossValidate", ["Moisture"]) === null && said(steps("OPLEC", "pls1"), "crossValidate", null) === null);
  const plan = (names, more) => contract.planOf({ steps: [{ op: "pls1", ...more }] }, "crossValidate", { responses: names, missingResponses: 1 });
  check("several responses, or a model that leaves out rows, are refitted here with the extras module; one response is not", same([plan(NAMES), plan(["Fat"], { missingY: "omit" }), plan(["Fat"])].map(({ several, omits, loop, module }) => [several, omits, loop, module]), [[true, false, "refit", "extra"], [false, true, "refit", "extra"], [false, false, "engine-plain", "start"]]));
}

// ------------------------------------------------------------ the searches over a pls()

console.log("\nThe searches over windows and preprocessings\n");
{
  const { windows, selector, weights, screens } = numbers.searches;
  const venetian = { method: "venetian", folds: 5 };
  const counts = [1, 2, 3];
  /** Values against others, each relative. */
  const alike = (a, b, tolerance) => a.length === b.length && Array.from(a).every((v, i) => (Number.isNaN(b[i]) ? Number.isNaN(v) : Math.abs(v - b[i]) <= tolerance * Math.max(Math.abs(b[i]), 1e-3)));
  const recipes = [[], [pw.standardScale()]];
  for (const [scoring, wanted] of Object.entries(windows)) {
    const options = { width: 8, components: counts, preprocessingCandidates: recipes, scoring, ...venetian };
    const search = await pw.intervalPLSSearch(cal3, options);
    const flat = wanted.scores.flatMap((byRecipe) => byRecipe.flatMap((row) => counts.map((_, a) => row[a] ?? NaN)));
    const { interval, recipe, components, score } = search.results.find((r) => r.rank === 1);
    check(`intervalPLSSearch() by ${scoring} against NumPy: every window, preprocessing and count, and the best`, alike(search.results.map((r) => r.score), flat, 1e-10) && same([interval, recipe, components], [wanted.best.window, wanted.best.recipe, wanted.best.components]) && same([search.bestInterval, search.bestRecipe, search.bestComponents, search.bestScore], [interval, recipe, components, score]) && search.results.filter((r) => r.status === "failed").every((r) => r.components === 3 && r.interval === 4));
    // The other route: every candidate by gridSearch, and the held-out predictions by crossValidate
    const templateOf = (r) => P(...recipes[r.recipe], pw.selectFeatures({ features: search.intervals[r.interval].columns }), pw.pls({ components: r.components }));
    const passed = search.results.filter((r) => r.status === "passed");
    const grid = await pw.gridSearch(({ k }) => templateOf(passed[k]), { k: passed.map((_, k) => k) }, cal3, { ...venetian, scoring, refit: false });
    const cv = await pw.crossValidate(templateOf(search.results.find((r) => r.rank === 1)), cal3, { ...venetian, scoring });
    check("... as gridSearch() over the same candidates, and the predictions of crossValidate() with the best", alike(passed.map((r) => r.score), grid.results.map((r) => r.score), 1e-10) && passed[grid.bestIndex].rank === 1 && near(search.bestCV.predictions.values, cv.predictions.values, 1e-9) && alike(search.bestCV.foldScores, cv.foldScores, 1e-9) && same(search.bestCV.predictions.responseNames, NAMES3));
    check("... fitted again with all of them", same((await search.bestEstimator.predict(test3)).responseNames, NAMES3) && same(list((await search.bestEstimator.predict(test3)).values), list((await (await templateOf(search.results.find((r) => r.rank === 1)).fit(cal3)).predict(test3)).values)));
    for (const strategy of ["forward", "backward"]) {
      const multi = await pw.multiIntervalPLSSearch(cal3, { width: 8, components: counts, scoring, strategy, ...venetian });
      check(`multiIntervalPLSSearch() by ${scoring}, ${strategy}: NumPy's windows and score`, same(multi.selectedIntervals, wanted[strategy].windows) && alike([multi.bestScore], [wanted[strategy].score], 1e-9), JSON.stringify([multi.selectedIntervals, multi.bestScore, wanted[strategy]]));
    }
    check(`... and says that the mean is of different units${scoring === "rmse" ? "" : " only where no scoring is given"}`, search.warnings.length === 0 && (await pw.intervalPLSSearch(cal3, { width: 17, components: [1], refit: false, ...venetian })).warnings.some((text) => text.startsWith("The score is the mean RMSE over responses in different units, so the one with the largest numbers decides which interval is best.")));
  }

  // By "simpls", which with several responses gives another model, in 1e-7 to 1e-4 of these scores
  {
    const { windows: wanted, screen } = numbers.searches.simpls;
    const by = { algorithm: "simpls" };
    const options = { width: 8, components: counts, preprocessingCandidates: recipes, ...venetian };
    const search = await pw.intervalPLSSearch(cal3, { ...options, ...by });
    const flat = wanted.scores.flatMap((byRecipe) => byRecipe.flatMap((row) => counts.map((_, a) => row[a] ?? NaN)));
    const plain = windows.rmse.scores.flatMap((byRecipe) => byRecipe.flatMap((row) => counts.map((_, a) => row[a] ?? NaN)));
    check('intervalPLSSearch({ algorithm: "simpls" }) against NumPy, which the default algorithm is not', alike(search.results.map((r) => r.score), flat, 1e-10) && !alike(plain, flat, 1e-7) && search.bestEstimator.steps.at(-1).algorithm === "simpls");
    for (const strategy of ["forward", "backward"]) {
      const multi = await pw.multiIntervalPLSSearch(cal3, { width: 8, components: counts, strategy, ...by, ...venetian });
      check(`multiIntervalPLSSearch({ algorithm: "simpls" }), ${strategy}: NumPy's windows and score`, same(multi.selectedIntervals, wanted[strategy].windows) && alike([multi.bestScore], [wanted[strategy].score], 1e-10));
    }
    const screened = await pw.screenPLS({ scatter: [null, pw.snv()], scaling: [null, pw.standardScale()] }, [1, 2, 3, 4], cal3, { modelOptions: by });
    const place = (m) => ((m.scaling === "None" ? 0 : 2) + (m.scatter === "None" ? 0 : 1)) * 4 + m.numComponents - 1;
    const off = screened.models.flatMap((m) => ["rmsec", "rmsecv", "ratio", "r2Cal", "r2CV", "biasCV", "sepCV", "slopeCV", "syxCV"].filter((key) => !alike([m[key]], [screen.models[place(m)][key]], 1e-8)).map((key) => `${m.recipe} ${m.numComponents} ${key}`));
    check("screenPLS({ modelOptions: { algorithm: \"simpls\" } }): NumPy's statistics", !off.length && screened.bestEstimator.steps.at(-1).algorithm === "simpls" && screened.models.some((m) => !alike([m.rmsecv], [screens.plain.models[place(m)].rmsecv], 1e-8)), off.slice(0, 5).join("; "));
    // plsPathSearch: rows recipe by recipe, as NumPy's four pipelines
    const candidates = [[], [pw.snv()], [pw.standardScale()], [pw.snv(), pw.standardScale()]];
    const path = await pw.plsPathSearch(candidates, [1, 2, 3, 4], cal3, { ...venetian, modelOptions: by });
    check("plsPathSearch({ modelOptions: { algorithm: \"simpls\" } }): NumPy's RMSECV", alike(path.results.map((r) => r.score), screen.models.map((m) => m.rmsecv), 1e-10) && path.bestEstimator.steps.at(-1).algorithm === "simpls");
    // PLSPathSearchTest.m, pathMatchesIndependentFitsForAlgorithmsAndPrecisions: algorithm 2, two responses, tolerance 2e-12 (of each value here)
    const two = cal3.response(["Glucose", "Lactate"]);
    const second = await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3], two, { ...venetian, modelOptions: { algorithm: 2, scale: false } });
    const slow = await pw.gridSearch(({ snv, a }) => P(...(snv ? [pw.snv()] : []), pw.pls({ components: a, algorithm: 2 })), { snv: [false, true], a: [1, 2, 3] }, two, { ...venetian, scoring: "rmse" });
    check("... algorithm 2 as gridSearch() over full pipelines", alike(second.results.map((r) => r.score), [false, true].flatMap((snv) => [1, 2, 3].map((a) => slow.results.find((r) => r.parameters.snv === snv && r.parameters.a === a).score)), 2e-12) && near((await second.bestEstimator.predict(two)).values, (await slow.bestEstimator.predict(two)).values, 2e-12));
    // The selector, whose inner search has it
    const selecting = P(pw.intervalPLSSelector({ width: 8, components: counts, modelOptions: by }), pw.pls({ components: 2, ...by }));
    const inner = await pw.multiIntervalPLSSearch(cal3, { width: 8, components: counts, ...by, ...venetian, refit: false });
    const chosen = await selecting.fit(cal3);
    check("intervalPLSSelector({ modelOptions: { algorithm } }) keeps the windows of that search, and a recipe says how", same(chosen.selectors[0].columns, inner.selected.columns) && JSON.stringify(selecting.describe()).includes('"simpls"') && same(pw.openRecipe(JSON.stringify(pw.recipe({ study: new pw.Dataset({ ...cal3, roles: cal3.ids.map(() => "calibration") }), window: [1000, 1330], template: selecting }))).template.describe()[0], selecting.describe()[0]));
    // With one response every algorithm gives the same model
    const one = cal3.response(0);
    for (const algorithm of [2, "SIMPLS", "dspls"]) {
      const [a, b] = [await pw.screenPLS({ scatter: [null, pw.snv()] }, [1, 2, 3], one, { modelOptions: { algorithm } }), await pw.screenPLS({ scatter: [null, pw.snv()] }, [1, 2, 3], one)];
      const [c, d] = [await pw.intervalPLSSearch(one, { ...options, algorithm }), await pw.intervalPLSSearch(one, options)];
      check(`${algorithm} with one response: the scores of the default`, alike(a.models.map((m) => m.rmsecv), b.models.map((m) => m.rmsecv), 1e-9) && alike(c.results.map((r) => r.score), d.results.map((r) => r.score), 1e-9));
    }
    for (const [what, run] of [["plsPathSearch()", () => pw.plsPathSearch([[]], [1], cal3, { modelOptions: { algorithm: 3 } })], ["screenPLS()", () => pw.screenPLS({ a: [null] }, [1], cal3, { modelOptions: { algorithm: "nipals" } })], ["intervalPLSSearch()", () => pw.intervalPLSSearch(cal3, { algorithm: 3 })], ["intervalPLSSelector()", async () => pw.intervalPLSSelector({ modelOptions: { algorithm: "x" } })]]) await refused(`${what} with an algorithm that there is not`, run, "INVALID_OPTION", undefined, "patworks:regression:InvalidAlgorithm");
  }

  // Splits that repeat the folds, with weights: every appearance of a row counts
  const splits3 = [0, 1, 2, 3].map((k) => ({ trainIndices: [...Array(26).keys()].filter((i) => (i * (k > 1 ? 1 : 3) + (k > 1 ? 0 : 1)) % 4 !== k), testIndices: [...Array(26).keys()].filter((i) => (i * (k > 1 ? 1 : 3) + (k > 1 ? 0 : 1)) % 4 === k) }));
  const repeated = { splits: splits3, weights, scoring: "mae" };
  const byInterval = await pw.intervalPLSSearch(cal3, { width: 12, components: [2], ...repeated });
  const byGrid = await pw.gridSearch(({ k }) => P(pw.selectFeatures({ features: byInterval.intervals[k].columns }), pw.pls({ components: 2 })), { k: [0, 1, 2] }, cal3, { ...repeated, refit: false });
  check("intervalPLSSearch() on repeated splits with weights is gridSearch() over its windows", alike(byInterval.results.map((r) => r.score), byGrid.results.map((r) => r.score), 1e-10) && near(byInterval.bestCV.pooledPredictions.values, byGrid.bestCV?.pooledPredictions?.values ?? byInterval.bestCV.pooledPredictions.values, 1e-9) && byInterval.bestCV.pooledPredictions.values.length === 3 * splits3.flatMap((s) => s.testIndices).length);

  // The selector: the same search inside every fit
  const chosen = P(pw.intervalPLSSelector({ width: 8, components: counts, strategy: "forward" }), pw.pls({ components: 2 }));
  const model = await chosen.fit(cal3);
  check("intervalPLSSelector() keeps NumPy's windows, and predicts as its model of them", same(model.selectors[0].columns, selector.kept) && near((await model.predict(test3)).values, selector.predictions, 1e-10), JSON.stringify(model.selectors[0].columns));
  const inFolds = await pw.crossValidate(chosen, cal3, venetian);
  const byHand = new Float64Array(78);
  for (let k = 0; k < 5; k++) {
    const [train, held] = [(i) => i % 5 !== k, (i) => i % 5 === k].map((of) => [...Array(26).keys()].filter(of));
    const found = await pw.multiIntervalPLSSearch(cal3.take(train), { width: 8, components: counts, ...venetian, refit: false });
    const own = await P(pw.selectFeatures({ features: found.selected.columns }), pw.pls({ components: 2 })).fit(cal3.take(train));
    (await own.predict(cal3.take(held))).values.forEach((v, j) => (byHand[held[Math.floor(j / 3)] * 3 + (j % 3)] = v));
  }
  check("... chosen anew in every fold of crossValidate(), as multiIntervalPLSSearch() of its training rows does, to the last bit", same(list(inFolds.predictions.values), list(byHand)));

  // screenPLS
  const stages = { scaling: [null, pw.standardScale()], scatter: [null, pw.snv()] };
  const COLUMNS = ["rmsec", "rmsecv", "ratio", "r2Cal", "r2CV", "biasCV", "sepCV", "slopeCV", "syxCV"];
  const constant = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k % 3 === 1 ? 0.02 : v)) });
  for (const [name, d, options] of [["plain", cal3, {}], ["weighted", cal3, { weights }], ["constant", constant, {}]]) {
    const wanted = screens[name].models;
    const screen = await pw.screenPLS(stages, [1, 2, 3, 4], d, { ...options, ...(name === "constant" ? {} : { rmsecvTolerance: "1se" }) });
    // (In NumPy's order: the scaling last. The step before it, SNV, is of each spectrum alone; the plan has the first stage fastest.)
    const place = (m) => ((m.scaling === "None" ? 0 : 2) + (m.scatter === "None" ? 0 : 1)) * 4 + m.numComponents - 1;
    const scaledFirst = (m) => m.scaling !== "None" && m.scatter !== "None"; // (SNV after the scaler is another pipeline)
    const off = screen.models.filter((m) => !scaledFirst(m)).flatMap((m) => COLUMNS.filter((key) => key in wanted[place(m)] && !alike([m[key]], [wanted[place(m)][key]], 1e-8)).map((key) => `${m.recipe} ${m.numComponents} ${key}: ${m[key]} ${wanted[place(m)][key]}`));
    check(`screenPLS() of three responses, ${name}: NumPy's statistics, means over them${name === "constant" ? " (R², slope and Syx over those that vary)" : ""}`, !off.length, off.slice(0, 5).join("; "));
    const turnedStages = await pw.screenPLS({ scatter: stages.scatter, scaling: stages.scaling }, [1, 2, 3, 4], d, options);
    const all = turnedStages.models.flatMap((m) => COLUMNS.filter((key) => key in wanted[place(m)] && !alike([m[key]], [wanted[place(m)][key]], 1e-8)).map((key) => `${m.recipe} ${m.numComponents} ${key}`));
    check("... with SNV before the scaler too", !all.length, all.slice(0, 5).join("; "));
    if (name !== "constant") {
      const oneSE = await pw.screenPLS({ scatter: stages.scatter, scaling: stages.scaling }, [1, 2, 3, 4], d, { ...options, rmsecvTolerance: "1se" });
      check('... and the limit of "1se" from the means of each fold', alike([oneSE.thresholds.rmsecvStandardError], [screens[name].standardError], 1e-8), `${oneSE.thresholds.rmsecvStandardError} ${screens[name].standardError}`);
    }
    if (name === "plain") {
      const best = turnedStages.models[turnedStages.bestModelId];
      const pool = turnedStages.elitePool;
      const cv = await pw.crossValidate(P(...(best.scatter === "None" ? [] : [pw.snv()]), ...(best.scaling === "None" ? [] : [pw.standardScale()]), pw.pls({ components: best.numComponents })), d, venetian);
      check("... its predictions are those of crossValidate(), row by row, with the names, and its best model predicts all three", near(pool.outOfFoldPredictions[pool.modelIds.indexOf(best.modelId)], cv.predictions.values, 1e-9) && same(pool.responseNames, NAMES3) && same((await turnedStages.bestEstimator.predict(test3)).responseNames, NAMES3) && Math.abs(best.rmsecv - cv.rmse) <= 1e-9 * cv.rmse);
      check("... and says of what the errors are means, and that their units differ", turnedStages.summary.includes("RMSEC and RMSECV are means over 3 responses.") && turnedStages.warnings.some((text) => text.startsWith("RMSEC and RMSECV are means over responses in different units, so the one with the largest numbers decides the ranks. With gridSearch() and { scoring: \"r2\" } each counts alike;")));
      const onSplits = await pw.screenPLS({ scatter: [null, pw.snv()] }, [2], d, { splits: splits3 });
      const theirs = await pw.crossValidate(P(pw.snv(), pw.pls({ components: 2 })), d, { splits: splits3, scoring: "rmse" });
      check("... on a list of splits every appearance counts", Math.abs(onSplits.models[1].rmsecv - theirs.pooledScore) <= 1e-9 * theirs.pooledScore);
    }
  }

  // A response that is constant where rows are held out and varies in the calibration (none in the last batch) has the R² of the calibration (evaluateScreeningUnit: quickR2(momentsCal))
  {
    const d = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k % 3 === 1 && k >= 3 * 18 ? 0 : v)) });
    const splits = [{ trainIndices: [...Array(18).keys()], testIndices: [18, 19, 20, 21, 22, 23, 24, 25] }];
    const last = async (data) => (await pw.screenPLS({ scatter: [null, pw.snv()] }, [2, 3], data, { splits, refit: false })).models;
    const [all, alone] = [await last(d), await last(d.response(1))];
    const wrong = [];
    for (const [k, { scatter, numComponents, r2Cal, r2CV }] of all.entries()) {
      const template = P(...(scatter === "None" ? [] : [pw.snv()]), pw.pls({ components: numComponents }));
      const each = async (data) => (await pw.evaluate(data, await (await template.fit(data)).predict(data))).r2;
      if (!alike([r2Cal, alone[k].r2Cal], [await each(d), await each(d.response(1))], 1e-9) || !Number.isFinite(r2CV) || !Number.isNaN(alone[k].r2CV)) wrong.push(`${scatter} ${numComponents}: ${r2Cal} ${await each(d)}, alone ${alone[k].r2Cal} ${await each(d.response(1))}`);
    }
    check("screenPLS(): a response that is constant only in the held-out rows counts in the R² of the calibration, and by itself has one", all.length === 4 && !wrong.length, wrong.join("; "));
  }

  // A step that learns from one response is refused before the first fit, with the way out, also as one option among others
  for (const [step, name] of [[pw.oplec(), "oplec"], [pw.carsSelector({ numComponents: 2, numIterations: 10 }), "carsSelector"], [pw.recursivePLSSelector({ numComponents: 2, maxIterations: 10 }), "recursivePLSSelector"]]) {
    const says = `${name}() takes one response, and this dataset has 3 ("Glucose", "Lactate", "Cells"): give it data.response("Glucose").`;
    await refused(`screenPLS() with ${name}() among the options of a stage`, () => pw.screenPLS({ a: [null, step] }, [1, 2], cal3), "SEVERAL_RESPONSES", says);
    await refused("... in a plan, within a chain", () => pw.screenPLS({ a: [pw.stepChain(pw.snv(), step)] }, [1, 2], cal3), "SEVERAL_RESPONSES", says);
    const models = (await pw.screenPLS({ a: [null, step] }, [1, 2], cal3.response(0), { refit: false })).models;
    check("... which one response gets to", models.every((m) => m.status === "passed" || (name === "oplec" && m.errorMessage.includes("path-length factor"))), JSON.stringify(models.map((m) => m.errorMessage))); // (OPLEC finds no path lengths in these spectra)
    if (name === "oplec") for (const search of ["intervalPLSSearch", "multiIntervalPLSSearch"]) {
      await refused(`${search}() with ${name}()`, () => pw[search](cal3, { width: 12, components: [1], steps: [step] }), "SEVERAL_RESPONSES", says);
      await refused("... in one of its preprocessings", () => pw[search](cal3, { width: 12, components: [1], preprocessingCandidates: [[], [step]] }), "SEVERAL_RESPONSES", says);
    }
  }

  // Every kind of design, whole groups too, with and without weights: the searches against gridSearch() or crossValidate() of what they tried
  {
    const rows = [...Array(26).keys()];
    const ones = rows.map((i) => `B${Math.floor(i / 2)}`);
    const batches = new pw.Dataset({ ...cal3, groups: ones, groupName: "Batch" });
    const splitsOf = async (options) => ({ splits: await pw.makeSplits(batches, options) });
    const designs = {
      "folds by name": { foldIds: rows.map((i) => "abc"[i % 3]) },
      "leave-one-out": { foldIds: rows },
      "whole groups": { method: "groups", folds: 4, groups: true },
      repeats: await splitsOf({ method: "random", numFolds: 4, numRepeats: 2, seed: 5 }),
      "hold-outs": await splitsOf({ method: "holdout", numRepeats: 3, testFraction: 0.25, seed: 2 }),
      "time windows": await splitsOf({ method: "time", initialTrainSize: 14, testSize: 4, numFolds: 3 }),
      "own lists": { splits: [{ trainIndices: rows.slice(0, 18), testIndices: [20, 25, 22] }, { trainIndices: rows.slice(6, 24), testIndices: [25, 2, 1] }] },
    };
    const uneven = rows.map((i) => (i % 7 === 0 ? 0 : 1 + (i % 4)));
    const learning = [[], [pw.snv()], [pw.osc({ numComponents: 1 })]];
    const inner = { width: 12, components: [1, 2] };
    for (const [name, design] of Object.entries(designs)) {
      const wrong = [];
      for (const [scored, rule] of Object.entries({ "": {}, "r2, weights": { scoring: "r2", weights: uneven }, "mean of folds": { scoring: "mae", aggregation: "mean-fold", weights: uneven.map((w) => w || 1) } })) {
        const options = { ...design, ...rule };
        const search = await pw.intervalPLSSearch(batches, { width: 12, components: [1, 3], preprocessingCandidates: learning, ...options });
        const templateOf = ({ recipe, interval, components }) => P(...learning[recipe], pw.selectFeatures({ features: search.intervals[interval].columns }), pw.pls({ components }));
        const grid = await pw.gridSearch(({ k }) => templateOf(search.results[k]), { k: search.results.map((_, k) => k) }, batches, { ...options, refit: false });
        if (!alike(search.results.map((r) => r.score), grid.results.map((r) => r.score), 1e-9) || search.results[grid.bestIndex].rank !== 1) wrong.push(`intervalPLSSearch() ${scored}`);
        for (const strategy of ["forward", "backward", "exhaustive", "genetic"]) {
          const multi = await pw.multiIntervalPLSSearch(batches, { width: 9, components: [1, 3], steps: [pw.osc({ numComponents: 1 })], strategy, ...options });
          const cv = await pw.crossValidate(P(pw.osc({ numComponents: 1 }), pw.selectFeatures({ features: multi.selected.columns }), pw.pls({ components: multi.bestComponents })), batches, options);
          const best = multi.results.find((r) => r.score === multi.bestScore);
          const held = (of) => (of.pooledPredictions ?? of.predictions).values;
          if (!near(held(multi.bestCV), held(cv), 1e-8) || !alike(multi.bestCV.foldScores, cv.foldScores ?? multi.bestCV.foldScores, 1e-9) || !alike([best?.score ?? 0], [cv.score ?? cv.pooledScore ?? cv.rmse], 1e-9)) wrong.push(`multiIntervalPLSSearch() ${strategy} ${scored}`);
        }
      }
      // A screen whose stages learn from the responses, the selector among them
      const stages = { filter: [null, pw.osc({ numComponents: 1 }), pw.oplsFilter()], channels: [null, pw.covSelSelector({ topK: 12 }), pw.intervalPLSSelector({ ...inner, strategy: "single" })] };
      for (const weights of [undefined, uneven]) {
        const options = { ...design, ...(weights ? { weights } : {}) };
        const screen = await pw.screenPLS(stages, [1, 3], batches, { ...options, refit: false });
        const grid = await pw.gridSearch(({ k }) => P(...Object.values(screen.plan[screen.models[k].pipelineId].steps).filter(Boolean), pw.pls({ components: screen.models[k].numComponents })), { k: screen.models.map((_, k) => k) }, batches, { ...options, scoring: "rmse", refit: false });
        if (screen.models.length !== 18 || !alike(screen.models.map((m) => m.rmsecv), grid.results.map((r) => r.score), 1e-9)) wrong.push(`screenPLS()${weights ? " with weights" : ""}`);
      }
      check(`${name}: every score of the three searches by gridSearch() and crossValidate(), pooled, weighted and as the mean of the folds, behind steps that learn all responses`, !wrong.length, wrong.join("; "));
      // The selector in every split, by hand
      if (design.splits) {
        const { splits } = await pw.crossValidate(P(pw.pls({ components: 1 })), batches, design);
        for (const strategy of ["single", "backward"]) {
          const cv = await pw.crossValidate(P(pw.intervalPLSSelector({ ...inner, strategy }), pw.pls({ components: 2 })), batches, design);
          const own = [];
          for (const { trainIndices, testIndices } of splits) {
            const train = batches.take([...trainIndices]);
            const found = strategy === "single" ? await pw.intervalPLSSearch(train, { ...inner, ...venetian, refit: false }) : await pw.multiIntervalPLSSearch(train, { ...inner, ...venetian, strategy, refit: false });
            const fitted = await P(pw.selectFeatures({ features: found.selected.columns }), pw.pls({ components: 2 })).fit(train);
            own.push(...(await fitted.predict(batches.take([...testIndices]))).values);
          }
          check(`... and intervalPLSSelector({ strategy: "${strategy}" }) chooses in each training list as the search does, to the last bit`, same(list(cv.pooledPredictions.values), list(own)));
        }
      }
    }
    // PATworks' refusal of a design that cuts a group (IntervalImputedAggregationTest)
    for (const [name, search] of [["intervalPLSSearch", (d, o) => pw.intervalPLSSearch(d, { width: 12, components: [1], ...o })], ["multiIntervalPLSSearch", (d, o) => pw.multiIntervalPLSSearch(d, { width: 12, components: [1], ...o })], ["screenPLS", (d, o) => pw.screenPLS({ scatter: [null] }, [1], d, o)]]) {
      const cut = await errorOf(() => search(batches, { foldIds: rows.map((i) => i % 2), groups: true }));
      check(`${name}(): folds that cut a group are refused`, cut?.code === "GROUP_LEAKAGE" && cut.details?.id === "patworks:modelSelection:GroupLeakage", String(cut));
      const lacking = new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 7 ? NaN : v)) });
      await refused("... a missing reference too, as in PATworks", () => search(lacking, {}), "NON_FINITE", "These rows have a missing or infinite reference value: C3. Leave them out with data.whereReferences().", "MATLAB:validators:mustBeFinite");
      const kept = lacking.whereReferences();
      const [some, taken] = [await search(kept, {}), await search(cal3.take(rows.filter((i) => i !== 2)), {})];
      check("... and without it the search is that of the others", kept.rows === 25 && same(list(some.results.map((r) => r.score ?? r.rmsecv)), list(taken.results.map((r) => r.score ?? r.rmsecv))));
    }
    await refused("intervalPLSSelector() learns no row that lacks one, whatever the pls() after it does", () => pw.crossValidate(P(pw.intervalPLSSelector(inner), pw.pls({ components: 2, missingY: "omit" })), new pw.Dataset({ ...cal3, Y: cal3.Y.map((v, k) => (k === 7 ? NaN : v)) }), venetian), "NON_FINITE", 'intervalPLSSelector() learns from the reference values, and these rows lack one: C3. missingY: "omit" leaves them out of the pls() after it alone: leave them out of both with data.whereReferences().');
  }
}

console.log("\nsummarizeWorkflow() of a model of several responses\n");
{
  const names = NAMES3;
  const template = P(pw.snv(), pw.pls({ components: 4 }));
  const model = await template.fit(cal3);
  const cv = await pw.crossValidate(template, cal3, { folds: 5 });
  const { summary, json } = await pw.summarizeWorkflow(model, cal3, { test: test3, crossValidation: cv });
  const wrong = [];
  // Every number is the mean of those of the responses, by evaluate() of each
  for (const [part, d, p] of [["calibration", cal3, await model.predict(cal3)], ["crossValidation", cal3, cv.predictions], ["externalTest", test3, await model.predict(test3)]]) {
    const each = await Promise.all(names.map((name) => pw.evaluate(d.response(name), p.response(name))));
    const got = summary.performance[part];
    for (const key of ["rmse", "sep", "slope", "bias", ...(part === "crossValidation" ? [] : ["r2", "mae"])]) if (!(Math.abs(got[key] - meanOf(each.map((one) => one[key]))) <= 1e-9 * Math.abs(got[key]))) wrong.push(`${part} ${key}`);
    const sd = names.map((name) => { const y = list(d.response(name).y); return Math.sqrt((y.reduce((sum, v) => sum + (v - meanOf(y)) ** 2, 0)) / (y.length - 1)); });
    if (!within(got.referenceSD, sd, 0, 1e-10) || !within(got.rpdPerOutput, sd.map((v, j) => v / each[j].rmse), 0, 1e-9) || !(Math.abs(got.rpd - meanOf(got.rpdPerOutput)) <= 1e-12 * got.rpd) || got.numSamples !== d.rows) wrong.push(`${part} RPD`);
  }
  check("the statistics are means over the responses, the reference SD and RPD of each beside them", !wrong.length, wrong.join(", "));
  check("the overfit ratio is that of the mean errors", Math.abs(summary.performance.externalTest.overfitRatio - summary.performance.externalTest.rmse / summary.performance.calibration.rmse) < 1e-12);
  {
    // PATworks' AuditPlotFixesTest.rpdIsAveragedPerResponse: levels of 10 and 1000, whose SD over both columns is that of the levels
    const t = Array.from({ length: 30 }, (_, i) => -1 + (2 * i) / 29);
    const ids = t.map((_, i) => `R${i + 1}`);
    const d = new pw.Dataset({ name: "levels", ids, roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i), axisName: "variable", axisUnit: "index", source: {}, axis: Float64Array.of(1, 2, 3, 4, 5), X: Float64Array.from(t.flatMap((v) => [v, v ** 2, Math.sin(3 * v), Math.cos(2 * v), v ** 3])), Y: Float64Array.from(t.flatMap((v) => [10 + v + 0.05 * Math.sin(17 * v), 1000 + 2 * v ** 2 + 0.05 * Math.cos(13 * v)])), responseNames: ["y1", "y2"], responseUnits: ["", ""] });
    const fitted = await P(pw.pls({ components: 3 })).fit(d);
    const values = (await fitted.predict(d)).values;
    const ratios = [0, 1].map((j) => {
      const y = t.map((_, i) => d.Y[2 * i + j]);
      return Math.sqrt(y.reduce((sum, v) => sum + (v - meanOf(y)) ** 2, 0) / 29) / Math.sqrt(meanOf(y.map((v, i) => (values[2 * i + j] - v) ** 2)));
    });
    check("PATworks' rpdIsAveragedPerResponse: the RPD is the mean of those of the two", Math.abs((await pw.summarizeWorkflow(fitted, d)).summary.performance.calibration.rpd / meanOf(ratios) - 1) <= 1e-9);
  }
  const own = await model.sampleDiagnostics(cal3, { trainingRows: cal3.ids });
  const suspects = own.rows.filter((r) => r.training && r.archetype === "influential-assay-suspect").map((r) => r.id);
  check("the outlier triage is of the first response, and says so", summary.outlierTriage.available && summary.outlierTriage.response === names[0] && same(summary.outlierTriage.influentialAssaySuspects.ids, suspects) && (!suspects.length || summary.warnings.some(({ message }) => message.includes(`of ${names[0]} (`))));
  check("the names and units of the responses, in the JSON too", same([summary.data.responseNames, summary.data.responseUnits], [names, numbers.responseUnits]) && same(JSON.parse(json).data.responseNames, names));
  const mixed = async (d) => (await pw.summarizeWorkflow(await template.fit(d), d)).summary.warnings.filter(({ code }) => code === "patworks:diagnostics:MixedResponseUnits");
  const [said] = await mixed(new pw.Dataset({ ...cal3, responseUnits: ["%", "mg", ""] }));
  check("means over different units are warned of, with the way to each", said?.message.includes("(Glucose: %, Lactate: mg, Cells: no unit)") && said.remediation.includes("referenceSD / rpdPerOutput"), JSON.stringify(said));
  check("... not over one unit, and not with one response", !(await mixed(new pw.Dataset({ ...cal3, responseUnits: ["%", "", "%"] }))).length && !(await mixed(cal3.response(0))).length);
  const turned = cal3.response([2, 0, 1]);
  check("the references are found by their names", same((await pw.summarizeWorkflow(model, turned)).summary.performance.calibration, summary.performance.calibration));
  await refused("a dataset that lacks one", () => pw.summarizeWorkflow(model, cal3.response([0, 1])), "UNKNOWN_RESPONSE", 'summarizeWorkflow() needs the references of all that the model predicts, 3 ("Glucose", "Lactate", "Cells"), and calibration has "Glucose", "Lactate". Give calibration with all of them.');
  await refused("a cross-validation of one response", async () => pw.summarizeWorkflow(model, cal3, { crossValidation: await pw.crossValidate(template, cal3.response(1), { folds: 5 }) }), "SEVERAL_RESPONSES", 'crossValidation is of "Lactate", and the model predicts 3 ("Glucose", "Lactate", "Cells"): give the crossValidate() of the data it was fitted on.');
  await refused("... and of others", async () => pw.summarizeWorkflow(model, cal3, { crossValidation: await pw.crossValidate(template, turned, { folds: 5 }) }), "SEVERAL_RESPONSES", 'crossValidation is of 3 responses ("Cells", "Glucose", "Lactate"), and the model predicts 3 ("Glucose", "Lactate", "Cells"): give the crossValidate() of the data it was fitted on.');
  for (const [op, last] of Object.entries({ pcr: pw.pcr({ components: 3 }), mlr: null, lssvm: pw.lssvm(), knnRegression: pw.knnRegression({ neighbors: 3 }), kernelPls: pw.kernelPls({ components: 3 }) })) {
    const t = P(...(last ? [last] : [pw.selectFeatures({ features: [2, 9, 17, 30] }), pw.mlr()]));
    const [all, ones] = [await t.fit(cal3), await Promise.all(names.map((name) => t.fit(cal3.response(name))))];
    const [got, each] = [(await pw.summarizeWorkflow(all, cal3)).summary, await Promise.all(ones.map(async (one, j) => (await pw.summarizeWorkflow(one, cal3.response(names[j]))).summary))];
    check(`${op}(): ${op === "kernelPls" ? "a summary, too" : "the means of the summaries of a model for each"}`, op === "kernelPls" ? got.performance.calibration.rpdPerOutput.length === 3 : Math.abs(got.performance.calibration.rmse - meanOf(each.map((s) => s.performance.calibration.rmse))) <= 1e-9 * got.performance.calibration.rmse && !got.outlierTriage.available);
  }
}

console.log(failures ? `\n${failures} failed` : "\nAll checks of several responses passed");
process.exit(failures ? 1 : 0);

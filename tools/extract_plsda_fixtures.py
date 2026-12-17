#!/usr/bin/env python3
"""Copy PATworks' PLS-DA and classification-metric test cases into one JSON.

    python3 -I tools/extract_plsda_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/plsda_patworks.json (NaN as
null), read by crates/patworks-core/tests/plsda_patworks.rs and
tools/check_plsda.mjs. Three kinds of source, all in PATworks' tests/:

  fixtures/models_reference.json   the five PLS-DA cases of
        ModelsReferenceTest.m (oracle: chemotools/IKPLS 6.1.2, generated
        by PATworks' tools/reference_models.py): training and test X, the
        labels, classes, centroids, scores, X weights (for the column
        signs), predicted labels, probabilities, decisions, the indicator
        predictions of every component count, scores; tolerances AbsTol
        2e-10, RelTol 2e-9, as that test. Unpacked as it unpacks them
        (column-major data, 1-based NaN/Inf indices, [d] is d-by-1).
  fixtures/classification_metrics_reference.json   the MCC cases of
        ClassificationMetricsTest.mccMatchesScikitLearn (oracle:
        sklearn.metrics.matthews_corrcoef; AbsTol 1e-12).
  the MATLAB tests themselves   cases written into MetricsTest.m,
        ClassificationMetricsTest.m, ClassificationReportTest.m,
        PLSModelTest.m, PLSDAPathSearchTest.m and CrossValidationTest.m:
        inputs, options, expected values (the tests' expressions evaluated
        here) and error identifiers. Every case quotes MATLAB lines that must
        occur verbatim in its test (line numbers recorded), so an upstream
        change stops this script instead of leaving a stale fixture.

Label conventions: string, cell-string and categorical labels are text;
numeric and logical labels are numbers (logical as 0/1). A missing string
prediction (`missing`) is written as "", which classificationReport treats
the same ("not assigned"); NaN as null.

Not transcribed: cases on label types the port has no counterpart for
(uint64 and int32 classes, the logical class order of
logicalLabelsWithAClassOrder, cell arrays of numbers), DType="single"
paths, stratified splits (not ported; the path-search checks use fold ids
instead), SIMCA membership through a model, McNemar's test
(pairedClassifierComparison is not ported), plots.
"""
import json
import math
import pathlib
import subprocess
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from extract_metrics_fixtures import Source  # noqa: E402

sqrt = math.sqrt


def anywhere(source, snippet):
    """A line that must occur somewhere in the file (a test parameter)."""
    hits = [k + 1 for k, line in enumerate(source.lines) if snippet in line]
    if not hits:
        sys.exit(f"{source.name}: line not found: {snippet}")
    return {"line": hits[0], "matlab": snippet}


def helper(source, name, *snippets):
    """Source.pin for a helper function with outputs (function [..] = name(...))."""
    start = next((k for k, line in enumerate(source.lines)
                  if line.strip().startswith("function") and f"= {name}(" in line), None)
    if start is None:
        sys.exit(f"{source.name}: helper {name} not found")
    found = []
    for snippet in snippets:
        hits = [k for k in range(start, len(source.lines)) if snippet in source.lines[k]]
        if not hits:
            sys.exit(f"{source.name}:{name}: line not found: {snippet}")
        found.append(hits[0] + 1)
    return {"file": source.name, "test": name, "lines": found, "matlab": list(snippets)}


def unpack(packed):
    """ModelsReferenceTest.unpack: [] -> 1x1, [d] -> dx1, column-major."""
    shape = list(packed["shape"]) or [1, 1]
    if len(shape) == 1:
        shape = [shape[0], 1]
    if packed["text"]:
        return np.array([str(v) for v in np.asarray(packed["data"]).ravel()], dtype=object).reshape(shape, order="F")
    values = np.array(packed["data"], dtype=float)
    for key, special in (("nanIndices", np.nan), ("positiveInfIndices", np.inf), ("negativeInfIndices", -np.inf)):
        index = np.array(packed[key], dtype=int).ravel()
        if index.size:
            values[index - 1] = special
    return values.reshape(shape, order="F")


def plain(value):
    if isinstance(value, np.ndarray):
        return plain(value.tolist())
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, float) and math.isnan(value):
        return None
    return value


def labels_of(array):
    flat = array.ravel(order="F").tolist()
    return [v if isinstance(v, str) else float(v) for v in flat]


def model_cases(root):
    models = json.loads((root / "tests/fixtures/models_reference.json").read_text())
    pin = Source(root, "ModelsReferenceTest.m").pin(
        "verifyModelCase", "settings.Scale = true; % fixtures were generated with autoscaling",
        "absoluteTolerance = 2e-10;", "relativeTolerance = 2e-9;",
        "testCase.compare(model.Centroids.*signs,entry.centroids, ...",
        "testCase.compare(model.predictProba(Xtest),entry.probabilities, ...",
        "testCase.compare(model.decisionFunction(Xtest),entry.decision, ...")
    out = []
    for case in models["cases"]:
        if case["kind"] != "classification":
            continue
        settings = json.loads(case["optionsJson"])
        entry = {
            "name": case["name"], "source": pin, "options": settings,
            "numComponents": settings["NumComponents"], "scale": settings.get("Scale", True),
            "algorithm": settings.get("Algorithm", 1),
            "maxStableComponents": case["maxStableComponents"],
            "score": case["score"], "weightedScore": case["weightedScore"],
            "scoreWeights": plain(unpack(case["scoreWeights"]).ravel()),
            "featureNames": [str(v) for v in np.asarray(case["featureNames"]["data"]).ravel()],
            "labels": labels_of(unpack(case["Ytrain"])),
            "classes": labels_of(unpack(case["classes"])),
            "prediction": labels_of(unpack(case["prediction"])),
            "absTol": 2e-10, "relTol": 2e-9,
        }
        for field in ["Xtrain", "Xtest", "trainXScores", "testXScores", "xWeights", "centroids",
                      "probabilities", "decision", "coef", "intercept", "xMean", "xStd", "yMean"]:
            entry[field] = plain(unpack(case[field]))
        # allPredictions is A-by-n-by-q: one n-by-q matrix per count.
        allp = unpack(case["allPredictions"])
        entry["allPredictions"] = plain([allp[a] for a in range(allp.shape[0])])
        out.append(entry)
    assert [c["name"] for c in out] == ["multiclass_strings_alg1", "multiclass_strings_alg2",
                                        "binary_numeric", "multiclass_centered", "one_class"], out
    return out


def mcc_cases(root):
    ref = json.loads((root / "tests/fixtures/classification_metrics_reference.json").read_text())
    pin = Source(root, "ClassificationMetricsTest.m").pin(
        "mccMatchesScikitLearn", "testCase.verifyEqual(actual, c.MCC, 'AbsTol', 1e-12, sprintf('Case %d', k));")
    return [{"source": pin, "truth": [float(v) for v in c["Truth"]],
             "predicted": [float(v) for v in c["Predicted"]],
             "weights": c["Weights"] or None, "mcc": c["MCC"], "absTol": 1e-12} for c in ref["MCC"]]


def metric_cases(root):
    m = Source(root, "MetricsTest.m")
    c = Source(root, "ClassificationMetricsTest.m")
    cases = []

    def add(source, call, truth, predicted, expect=None, error=None, **options):
        cases.append({"source": source, "call": call, "truth": truth, "predicted": predicted,
                      "weights": options.get("weights"), "classOrder": options.get("order"),
                      "metric": options.get("metric", "accuracy"), "expect": expect or {},
                      "error": error, "absTol": options.get("tol", 1e-14)})

    for text in (["A", "B", "A"],):
        pin = m.pin("acceptsAllSupportedTextLabelFamilies",
                    "value = patworks.metrics.accuracy(textLabels,[\"A\";\"A\";\"A\"]);",
                    "testCase.verifyEqual(value,2/3,AbsTol=1e-14);")
        pin["parameter"] = anywhere(m, "textLabels = struct('strings',[\"A\";\"B\";\"A\"], ...")
        add(pin, "evaluate", text, ["A", "A", "A"], {"value": 2 / 3})
    truth, prediction = ["A", "A", "B", "B"], ["A", "B", "B", "A"]
    add(m.pin("weightedConfusionRespectsExplicitOrder", "truth,prediction,SampleWeights=[1;3;2;0], ...",
              "ClassOrder=[\"B\";\"A\";\"C\"]);", "testCase.verifyEqual(counts,[2 0 0;3 1 0;0 0 0],AbsTol=1e-14);"),
        "confusionMatrix", truth, prediction,
        {"counts": [[2, 0, 0], [3, 1, 0], [0, 0, 0]], "classOrder": ["B", "A", "C"]},
        weights=[1, 3, 2, 0], order=["B", "A", "C"])
    pin = m.pin("weightedClassificationScoresDifferWhenClassesImbalanced", "weights = [1;3;2;0];",
                "truth,prediction,SampleWeights=weights),.5,AbsTol=1e-14);",
                "ClassOrder=[\"B\";\"A\";\"unused\"]);", "testCase.verifyEqual(value,.625,AbsTol=1e-14);",
                "testCase.verifyEqual(details.ClassRecall(1:2),[1;.25],AbsTol=1e-14);",
                "testCase.verifyEqual(details.PositiveWeightCount,3);")
    add(pin, "evaluate", truth, prediction, {"value": 0.5}, weights=[1, 3, 2, 0])
    add(pin, "evaluate", truth, prediction,
        {"value": 0.625, "classRecall": [1, 0.25, None], "positiveWeightCount": 3},
        weights=[1, 3, 2, 0], order=["B", "A", "unused"], metric="balancedAccuracy")
    add(m.pin("predictedOnlyClassesDoNotAddBalancedAccuracyDenominator", "[\"A\";\"B\"],[\"A\";\"C\"]);",
              "testCase.verifyEqual(value,.5,AbsTol=1e-14);",
              "testCase.verifyEqual(details.ClassOrder,[\"A\";\"B\";\"C\"]);"),
        "evaluate", ["A", "B"], ["A", "C"], {"value": 0.5, "classOrder": ["A", "B", "C"]},
        metric="balancedAccuracy")
    pin = m.pin("numericLogicalLabelsRetainTheirClassInConfusionOutput", "uint64([2;7;7]),uint64([2;2;7]));",
                "testCase.verifyEqual(counts,[1 0;1 1],AbsTol=1e-14);", "[true;false],[true;true]),.5,AbsTol=1e-14);")
    add(pin, "confusionMatrix", [2.0, 7.0, 7.0], [2.0, 2.0, 7.0], {"counts": [[1, 0], [1, 1]], "classOrder": [2.0, 7.0]})
    add(pin, "evaluate", [1.0, 0.0], [1.0, 1.0], {"value": 0.5})
    pin = m.pin("explicitClassOrderRejectsUnknownOrDuplicateLabels", "[\"A\";\"B\"],[\"A\";\"C\"],ClassOrder=[\"A\";\"B\"]), ...",
                "'patworks:metrics:UnknownClass');", "[\"A\";\"B\"],[\"A\";\"B\"],ClassOrder=[\"A\";\"B\";\"A\"]), ...",
                "'patworks:metrics:ClassOrder');")
    add(pin, "confusionMatrix", ["A", "B"], ["A", "C"], error="patworks:metrics:UnknownClass", order=["A", "B"])
    add(pin, "confusionMatrix", ["A", "B"], ["A", "B"], error="patworks:metrics:ClassOrder", order=["A", "B", "A"])
    pin = m.pin("rejectsInvalidLabelsAndRegressionClassOrder", "[1;NaN],[1;2]),'patworks:metrics:InvalidLabels');",
                "[1;2],[\"1\";\"2\"]),'patworks:metrics:InvalidLabels');",
                "[1;2],[1;2],ClassOrder=[1;2]),'patworks:metrics:ClassOrder');")
    add(pin, "evaluate", [1.0, None], [1.0, 2.0], error="patworks:metrics:InvalidLabels")
    add(pin, "evaluate", [1.0, 2.0], ["1", "2"], error="patworks:metrics:InvalidLabels")
    add(pin, "evaluate", [1.0, 2.0], [1.0, 2.0], error="patworks:metrics:ClassOrder", order=[1.0, 2.0], metric="rmse")

    pin = c.pin("perfectAndInversePredictions", "truth = [\"a\" \"a\" \"b\" \"b\" \"b\"];",
                "inverse = [\"b\" \"b\" \"a\" \"a\" \"a\"];", "three = [1 1 2 2 3 3 3];",
                "rotated = [2 2 3 3 1 1 1];", "testCase.verifyLessThan(value, 0);",
                "testCase.verifyGreaterThan(value, -1);")
    t5 = ["a", "a", "b", "b", "b"]
    add(pin, "evaluate", t5, t5, {"value": 1.0}, metric="mcc", tol=1e-15)
    add(pin, "evaluate", t5, ["b", "b", "a", "a", "a"], {"value": -1.0}, metric="mcc", tol=1e-15)
    three = [1.0, 1, 2, 2, 3, 3, 3]
    add(pin, "evaluate", three, three, {"value": 1.0}, metric="mcc", tol=1e-15)
    add(pin, "evaluate", three, [2.0, 2, 3, 3, 1, 1, 1], {"between": [-1, 0]}, metric="mcc")
    truth = ["p"] * 8 + ["n"] * 9
    predicted = ["p"] * 5 + ["n"] * 3 + ["p"] * 2 + ["n"] * 7
    expected = (5 * 7 - 2 * 3) / sqrt((5 + 2) * (5 + 3) * (7 + 2) * (7 + 3))
    add(c.pin("binaryFormulaEqualsGorodkin", "expected = (5*7 - 2*3) / sqrt((5+2) * (5+3) * (7+2) * (7+3));",
              "testCase.verifyEqual(details.ClassMCC, [expected; expected], AbsTol=1e-15);"),
        "evaluate", truth, predicted, {"value": expected, "classMcc": [expected, expected]}, metric="mcc", tol=1e-15)
    truth, predicted = ["A", "A", "A", "A", "B", "B", "C", "C"], ["A", "A", "A", "B", "B", "B", "C", "A"]
    expected = (6 * 8 - (4 * 4 + 3 * 2 + 1 * 2)) / sqrt((64 - (16 + 9 + 1)) * (64 - (16 + 4 + 4)))
    per_class = [(3 * 3 - 1 * 1) / sqrt(4 * 4 * 4 * 4), (2 * 5 - 1 * 0) / sqrt(3 * 2 * 6 * 5),
                 (1 * 6 - 0 * 1) / sqrt(1 * 2 * 6 * 7)]
    add(c.pin("multiclassClosedFormAndPerClassRows",
              "expected = (6*8 - (4*4 + 3*2 + 1*2)) / sqrt((64 - (16+9+1)) * (64 - (16+4+4)));",
              "perClass = [(3*3 - 1*1) / sqrt(4*4*4*4); (2*5 - 1*0) / sqrt(3*2*6*5); ...",
              "(1*6 - 0*1) / sqrt(1*2*6*7)];"),
        "evaluate", truth, predicted, {"value": expected, "classMcc": per_class}, metric="mcc", tol=1e-15)
    pin = c.pin("undefinedMccIsNaN", "allA = [\"a\" \"a\" \"a\" \"a\"];",
                "testCase.verifyTrue(all(isnan(details.ClassMCC)));",
                "[~, d] = patworks.metrics.matthewsCorrelation([1 1 2 2 3 3], [1 1 2 2 2 2]);",
                "testCase.verifyTrue(isnan(d.ClassMCC(3)));")
    add(pin, "evaluate", ["a", "a", "b", "b"], ["a"] * 4, {"value": None, "classMcc": [None, None]}, metric="mcc")
    add(pin, "evaluate", ["a"] * 4, ["a", "a", "b", "b"], {"value": None}, metric="mcc")
    add(pin, "evaluate", [1.0, 1, 2, 2, 3, 3], [1.0, 1, 2, 2, 2, 2], {"classMccFinite": [True, True, False]}, metric="mcc")
    return cases


def report_cases(root):
    r = Source(root, "ClassificationReportTest.m")
    c = Source(root, "ClassificationMetricsTest.m")
    cases = []

    def add(source, truth, predicted, expect=None, error=None, classes=None, membership=None):
        cases.append({"source": source, "truth": truth, "predicted": predicted, "membership": membership,
                      "classes": classes, "expect": expect or {}, "error": error, "absTol": 1e-15})

    truth, predicted = ["A", "A", "A", "A", "B", "B", "C", "C"], ["A", "A", "A", "B", "B", "B", "C", "A"]
    sens, prec = [3 / 4, 1, 1 / 2], [3 / 4, 2 / 3, 1]
    f1 = [2 * p * s / (p + s) for p, s in zip(prec, sens)]
    add(r.pin("labelsGiveSensitivitySpecificityPrecisionAndF1", "testCase.verifyEqual(t.Support, [4; 2; 2]);",
              "testCase.verifyEqual(t.Assigned, [4; 3; 1]);",
              "testCase.verifyEqual([t.TP t.FN t.FP t.TN], [3 1 1 3; 2 0 1 5; 1 1 0 6]);",
              "testCase.verifyEqual(t.Specificity, [3/4; 5/6; 1], AbsTol=1e-15);",
              "testCase.verifyEqual(r.Counts, [3 1 0 0; 0 2 0 0; 1 0 1 0]);"),
        truth, predicted, {
            "mode": "labels", "classes": ["A", "B", "C"], "support": [4, 2, 2], "assigned": [4, 3, 1],
            "tp": [3, 2, 1], "fn": [1, 0, 1], "fp": [1, 1, 0], "tn": [3, 5, 6], "sensitivity": sens,
            "specificity": [3 / 4, 5 / 6, 1], "precision": prec, "f1": f1, "macroF1": sum(f1) / 3,
            "accuracy": 6 / 8, "balancedAccuracy": sum(sens) / 3,
            "counts": [[3, 1, 0, 0], [0, 2, 0, 0], [1, 0, 1, 0]], "rowClasses": ["A", "B", "C"],
            "numbers": [8, 0, 0, 0]})
    add(r.pin("unassignedSamplesCountAgainstTheirClass", "truth = categorical([\"A\"; \"A\"; \"B\"; \"B\"; \"B\"]);",
              "predicted = [\"A\"; \"\"; \"B\"; missing; \"A\"];", "testCase.verifyEqual(t.NotAssigned, [1; 1]);",
              "testCase.verifyEqual(t.Sensitivity, [1/2; 1/3], AbsTol=1e-15);",
              "testCase.verifyEqual(t.Specificity, [2/3; 1], AbsTol=1e-15);",
              "testCase.verifyEqual(r.Accuracy, 2/5, AbsTol=1e-15);"),
        ["A", "A", "B", "B", "B"], ["A", "", "B", "", "A"],
        {"notAssigned": [1, 1], "sensitivity": [1 / 2, 1 / 3], "specificity": [2 / 3, 1], "accuracy": 2 / 5,
         "notAssignedColumn": [1, 1], "numbers": [5, 2, 0, 0]})
    pin = r.pin("numericLabelsAndClassOrder", "truth = [2; 2; 10; 10];", "predicted = [2; 10; 10; NaN];",
                "testCase.verifyEqual(r.Classes, [\"2\"; \"10\"], 'Numbers sort as numbers.');",
                "ordered = patworks.metrics.classificationReport(truth, predicted, Classes=[10 2 5]);",
                "testCase.verifyEqual(ordered.BalancedAccuracy, mean([1/2 1/2]), AbsTol=1e-15);",
                "text = patworks.metrics.classificationReport(truth, [\"2\"; \"\"; \"10\"; \"10\"]);",
                "testCase.verifyEqual(text.PerClass.TP, [2; 1]);", "testCase.verifyEqual(wrong.PerClass.F1, [0; 0]);")
    add(pin, [2.0, 2, 10, 10], [2.0, 10, 10, None], {"classes": ["2", "10"], "numbers": [4, 1, 0, 0]})
    add(pin, [2.0, 2, 10, 10], [2.0, 10, 10, None],
        {"classes": ["10", "2", "5"], "sensitivity": [0.5, 0.5, None], "precisionNaN": [False, False, True],
         "balancedAccuracy": 0.5}, classes=[10.0, 2, 5])
    add(pin, [2.0, 2, 10, 10], ["2", "", "10", "10"], {"classes": ["10", "2"], "tp": [2, 1]})
    add(pin, ["A", "B"], ["B", "A"], {"f1": [0, 0]})
    pin = r.pin("neverAssignedClassHasZeroF1", "predicted = [\"A\"; \"A\"; \"A\"; \"C\"; \"C\"; \"C\"];",
                "testCase.verifyEqual(t.F1, [2*2/(2*2+1+0); 0; 2*2/(2*2+1+0)], AbsTol=1e-15);",
                "testCase.verifyEqual(r.MacroF1, mean([0.8 0 0.8]), AbsTol=1e-15);",
                "testCase.verifyTrue(isnan(extra.PerClass.F1(4)));")
    t6, p6 = ["A", "A", "B", "B", "C", "C"], ["A", "A", "A", "C", "C", "C"]
    add(pin, t6, p6, {"f1": [2 * 2 / (2 * 2 + 1 + 0), 0, 2 * 2 / (2 * 2 + 1 + 0)], "macroF1": (0.8 + 0 + 0.8) / 3,
                      "precisionNaN": [False, True, False]})
    add(pin, t6, p6, {"f1": [0.8, 0, 0.8, None], "macroF1": (0.8 + 0 + 0.8) / 3}, classes=["A", "B", "C", "D"])
    add(r.pin("membershipJudgesEveryClassModelOnItsOwn", "truth = [\"A\"; \"A\"; \"A\"; \"B\"; \"B\"; \"X\"];",
              "accepted = logical([1 0; 1 1; 0 0; 0 1; 1 1; 0 0]);",
              "testCase.verifyEqual(t.Specificity, [2/3; 3/4], 'Specificity counts the unknown class X among the non-members.', AbsTol=1e-15);",
              "testCase.verifyEqual(r.Counts, [2 1 1; 1 2 0; 0 0 1]);"),
        ["A", "A", "A", "B", "B", "X"], None,
        {"mode": "membership", "support": [3, 2], "assigned": [3, 3], "sensitivity": [2 / 3, 1],
         "specificity": [2 / 3, 3 / 4], "precision": [2 / 3, 2 / 3], "notAssigned": [1, 0], "multiple": [1, 1],
         "numbers": [6, 2, 2, 1], "accuracy": 2 / 6, "balancedAccuracy": (2 / 3 + 1) / 2,
         "rowClasses": ["A", "B", "X"], "counts": [[2, 1, 1], [1, 2, 0], [0, 0, 1]], "mcc": None},
        classes=["A", "B"], membership=[[1, 0], [1, 1], [0, 0], [0, 1], [1, 1], [0, 0]])
    pin = r.pin("invalidInputsHaveIdentifiers", "testCase.verifyError(@() f([\"A\"; \"\"], [\"A\"; \"A\"]), 'patworks:metrics:InvalidLabels');",
                "testCase.verifyError(@() f([\"A\"; \"B\"], \"A\"), 'patworks:metrics:InvalidLabels');",
                "testCase.verifyError(@() f([1; Inf], [1; 1]), 'patworks:metrics:InvalidLabels');",
                "testCase.verifyError(@() f([\"A\"; \"B\"], true(2, 3), Classes=[\"A\" \"B\"]), ...",
                "testCase.verifyError(@() f([\"A\"; \"B\"], [\"A\"; \"C\"], Classes=[\"A\" \"B\"]), ...",
                "testCase.verifyError(@() f([\"A\"; \"B\"], [\"A\"; \"B\"], Classes=[\"A\" \"B\" \"A\"]), ...",
                "testCase.verifyError(@() f([], []), 'patworks:metrics:InvalidLabels');")
    add(pin, ["A", ""], ["A", "A"], error="patworks:metrics:InvalidLabels")
    add(pin, ["A", "B"], ["A"], error="patworks:metrics:InvalidLabels")
    add(pin, [1.0, None], [1.0, 1.0], error="patworks:metrics:InvalidLabels")
    cases[-1]["truthInfinite"] = [1]  # JSON has no Inf: truth is [1; Inf]
    add(pin, ["A", "B"], None, error="patworks:metrics:InvalidLabels", classes=["A", "B"],
        membership=[[1, 1, 1], [1, 1, 1]])
    add(pin, ["A", "B"], ["A", "C"], error="patworks:metrics:UnknownClass", classes=["A", "B"])
    add(pin, ["A", "B"], ["A", "B"], error="patworks:metrics:ClassOrder", classes=["A", "B", "A"])
    add(pin, [], [], error="patworks:metrics:InvalidLabels")
    # ClassificationMetricsTest's report checks.
    truth = ["p"] * 8 + ["n"] * 9
    predicted = ["p"] * 5 + ["n"] * 3 + ["p"] * 2 + ["n"] * 7
    expected = (5 * 7 - 2 * 3) / sqrt((5 + 2) * (5 + 3) * (7 + 2) * (7 + 3))
    add(c.pin("binaryFormulaEqualsGorodkin", "testCase.verifyEqual(report.MCC, expected, AbsTol=1e-15);",
              "testCase.verifyEqual(report.PerClass.MCC, [expected; expected], AbsTol=1e-15);"),
        truth, predicted, {"mcc": expected, "classMcc": [expected, expected]})
    p, t, cc, s = [3, 2, 1], [3, 3, 0], 4, 6
    expected = (cc * s - sum(a * b for a, b in zip(p, t))) / sqrt((s ** 2 - sum(a * a for a in p)) * (s ** 2 - sum(b * b for b in t)))
    add(c.pin("notAssignedIsAClassWithoutMembers", "predicted = [\"A\" \"A\" \"\"  \"B\" \"B\" \"A\"];",
              "p = [3 2 1]; t = [3 3 0]; c = 4; s = 6;",
              "expected = (c*s - sum(p.*t)) / sqrt((s^2 - sum(p.^2)) * (s^2 - sum(t.^2)));"),
        ["A", "A", "A", "B", "B", "B"], ["A", "A", "", "B", "B", "A"], {"mcc": expected})
    add(c.pin("undefinedMccIsNaN", "report = patworks.metrics.classificationReport(truth, allA);",
              "testCase.verifyTrue(isnan(report.MCC));", "testCase.verifyTrue(all(isnan(report.PerClass.MCC)));"),
        ["a", "a", "b", "b"], ["a"] * 4, {"mcc": None, "classMcc": [None, None]})
    return cases


def plsda_cases(root):
    p = Source(root, "PLSModelTest.m")
    d = Source(root, "PLSDAPathSearchTest.m")
    v = Source(root, "CrossValidationTest.m")
    data = helper(p, "classificationData", "X = [-3 -1; -2.5 -0.5; -2.8 -1.2; ...", "0 3; 0.5 2.8; -0.5 3.2; ...",
                 "3 -1; 2.5 -1.3; 3.2 -0.5];")
    strings = p.pin("classifiesStringsUsingScoreCentroids", "testCase.verifyEqual(model.Classes,[\"amber\";\"blue\";\"crimson\"]);",
                    "testCase.verifyEqual(model.predict(X),labels);",
                    "testCase.verifyEqual(sum(probabilities,2),ones(size(X,1),1),AbsTol=1e-12);",
                    "testCase.verifyEqual(model.score(X,labels),1,AbsTol=eps);")
    binary = p.pin("binaryDecisionSignsMatchPredictedLabels", "X = [-3 0; -2 1; -1 0; 1 0; 2 1; 3 0];",
                   "labels = [10;10;10;20;20;20];", "testCase.verifyTrue(all(decision(predicted == 10) < 0));",
                   "testCase.verifyTrue(all(decision(predicted == 20) > 0));")
    rejects = p.pin("classificationRejectsContinuousAndMultilabelTargets",
                    "testCase.verifyError(@() template.fit(X,(1:size(X,1))'/10), ...",
                    "'patworks:classification:InvalidLabels');")
    class_data = helper(d, "classData", "t = (1:24).';", "X = [sin(t/3),cos(t/4),sin(t/5),cos(t/7),sin(t),t/24];",
                       "y = repmat((1:3).',8,1);")
    infeasible = d.pin("infeasibleHighCountsLeaveLowerCandidatesAvailable", "[1 40 2],X,y,Splits=splits);",
                       "testCase.verifyEqual(path.Results.Status,[\"passed\";\"failed\";\"passed\"]);",
                       "\"patworks:regression:TooManyComponents\");")
    wrong = d.pin("wrongScoringAndInvalidLabelsHaveExplicitErrors", "@(~) [],struct(),[1 2],X,y,Splits=splits,Scoring=\"rmse\"), ...",
                  "'patworks:modelSelection:PathScoring');", "@(~) [],struct(),[1 2],X,y+.1,Splits=splits), ...",
                  "'patworks:modelSelection:InvalidLabels');")
    single = d.pin("singleClassDegeneratePathsRetainLabelAndProbabilityMeaning", "y = repmat(\"only\",size(X,1),1);",
                   "testCase.verifyEqual(labels,repmat(\"only\",4,3));",
                   "testCase.verifyEqual(probabilities,ones(4,1,3),AbsTol=0);",
                   "testCase.verifyEqual(decisions,zeros(4,1,3),AbsTol=0);")
    example = helper(v, "example", "ids = [30;10;20;10;30;20;20;30;10;20;10;20];")
    cv_class = helper(v, "classificationExample", "sample = (1:12).';", "classes = mod(sample-1,3)+1;",
                     "X = [classes double(classes == 2) 0.01*sin(sample) 0.01*cos(sample)];",
                     "names = [\"amber\";\"blue\";\"crimson\"];")
    t = np.arange(1, 25, dtype=float)
    X24 = np.column_stack([np.sin(t / 3), np.cos(t / 4), np.sin(t / 5), np.cos(t / 7), np.sin(t), t / 24])
    sample = np.arange(1, 13, dtype=float)
    classes = (sample - 1) % 3 + 1
    X12 = np.column_stack([classes, (classes == 2).astype(float), 0.01 * np.sin(sample), 0.01 * np.cos(sample)])
    return {
        "threeClasses": {"sources": [data, strings], "X": [[-3, -1], [-2.5, -0.5], [-2.8, -1.2], [0, 3], [0.5, 2.8],
                                                          [-0.5, 3.2], [3, -1], [2.5, -1.3], [3.2, -0.5]],
                         "labels": ["amber"] * 3 + ["blue"] * 3 + ["crimson"] * 3,
                         "classes": ["amber", "blue", "crimson"], "rejectSource": rejects,
                         "rejectLabels": [i / 10 for i in range(1, 10)]},
        "binary": {"source": binary, "X": [[-3, 0], [-2, 1], [-1, 0], [1, 0], [2, 1], [3, 0]],
                   "labels": [10.0, 10, 10, 20, 20, 20], "numComponents": 1},
        "pathSearch": {"sources": [class_data, infeasible, wrong, single], "X": X24.tolist(),
                       "labels": [float(k) for k in np.tile([1, 2, 3], 8)],
                       "infeasible": {"components": [1, 40, 2], "status": ["passed", "failed", "passed"],
                                      "errorId": "patworks:regression:TooManyComponents"},
                       "wrongScoring": "patworks:modelSelection:PathScoring",
                       "invalidLabels": "patworks:modelSelection:InvalidLabels",
                       "single": {"label": "only", "rows": 4, "components": 3}},
        "crossValidation": {"sources": [example, cv_class], "X": X12.tolist(),
                            "labels": [["amber", "blue", "crimson"][int(k) - 1] for k in classes],
                            "numericLabels": (10 * classes).tolist(),
                            "foldValues": [30, 10, 20, 10, 30, 20, 20, 30, 10, 20, 10, 20]},
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "models": model_cases(root),
        "mcc": mcc_cases(root),
        "metrics": metric_cases(root),
        "reports": report_cases(root),
        "plsda": plsda_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/plsda_patworks.json"
    target.write_text(json.dumps(plain(out), separators=(",", ":"), allow_nan=False))
    print(f"wrote {target} ({target.stat().st_size} bytes), PATworks {commit[:7]}: "
          f"{len(out['models'])} models, {len(out['mcc'])} MCC, {len(out['metrics'])} metric and "
          f"{len(out['reports'])} report cases")


if __name__ == "__main__":
    main()

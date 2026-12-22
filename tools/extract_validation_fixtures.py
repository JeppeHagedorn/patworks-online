#!/usr/bin/env python3
"""Copy PATworks' reference cases of the validation group into one JSON.

    python3 -I tools/extract_validation_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/validation_patworks.json, read by
crates/patworks-core/tests/validation_reference.rs and
tools/check_validation.mjs.

PATworks (commit 432f9a3) ships no numeric fixture for these functions
except tests/fixtures/classification_metrics_reference.json (McNemar
p-values, held to RelTol 1e-10 by ClassificationMetricsTest). Everything
else is the hand cases written into its tests:

- tests/SpectralDistanceTest.m (spectralDistance),
- tests/DetectionPerformanceTest.m (detectionPerformance),
- tests/ClassificationMetricsTest.m (pairedClassifierComparison),
- tests/ModelChallengeTest.m (challengeModel, compareChallenges),
- tests/InnerRelationsDataTest.m (plsInnerRelations),
- tests/AuditNumericsFixesTest.m and MonteCarloSuiteTest.m (mccvOutlierMap).

Each case quotes MATLAB lines that must occur verbatim in its test
function (line numbers recorded); if one is gone the script stops, so a
changed upstream test cannot leave a stale fixture. Expected values are the
tests' own numbers, or their expressions evaluated with NumPy. The test
predictors of ModelChallengeTest (testSupport.FunctionPredictor with an
anonymous function) are recorded by name and their MATLAB text; the check
implements each as a JavaScript model with the same formula. Cases that
draw MATLAB's mrg32k3a randn (noise, the combined disturbance's noise, the
detector noise) are recorded as relations only: their numbers cannot be
reproduced without MATLAB (the port draws from mt19937ar; see README).

Fixture arrays are row-major nested lists; NaN is written as null,
infinities as the strings "Infinity" and "-Infinity".
"""
import json
import math
import pathlib
import re
import subprocess
import sys

import numpy as np

REALMAX = float(np.finfo(float).max)


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines)
                      if re.search(rf"^\s*function\b.*\b{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def enc(value):
    """JSON-safe: arrays as nested lists, NaN as null, infinities as text."""
    if isinstance(value, dict):
        return {k: enc(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [enc(v) for v in value]
    if isinstance(value, np.ndarray):
        return enc(value.tolist())
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        v = float(value)
        if math.isnan(v):
            return None
        if math.isinf(v):
            return "Infinity" if v > 0 else "-Infinity"
        return v
    return value


def spectral_distance(root):
    src = Source(root, "SpectralDistanceTest.m")
    cases = []
    X = [[0, 0], [3, 4], [-3, 4]]
    Y = [[0, 0], [3, 0]]
    pin = src.pin("pairsUseRowsAndPreserveAmplitude", "X = [0 0; 3 4; -3 4];", "Y = [0 0; 3 0];",
                  "[0 3;5 4;5 sqrt(52)],AbsTol=1e-13", "[0 3;7 4;7 10]",
                  "spectralDistance([3 4]*1e200,[0 0]),5e200,RelTol=2e-15",
                  "spectralDistance(realmax,-realmax),Inf")
    cases.append({"name": "euclidean", "pin": pin, "X": X, "Y": Y, "options": {},
                  "expected": [[0, 3], [5, 4], [5, math.sqrt(52)]], "absTol": 1e-13})
    cases.append({"name": "manhattan", "pin": pin, "X": X, "Y": Y, "options": {"method": "manhattan"},
                  "expected": [[0, 3], [7, 4], [7, 10]], "absTol": 0})
    cases.append({"name": "large amplitude", "pin": pin, "X": [[3e200, 4e200]], "Y": [[0, 0]], "options": {},
                  "expected": [[5e200]], "absTol": 0, "relTol": 2e-15})
    cases.append({"name": "overflow", "pin": pin, "X": [[REALMAX]], "Y": [[-REALMAX]], "options": {},
                  "expected": [[math.inf]], "absTol": 0})

    pin = src.pin("cosineAndAnglesRespectDirectionAndUndefinedRows", "X = [6 0;0 1;-1 0;0 0];",
                  "Y = [2 0; 0 0];", "[0 NaN;1 NaN;2 NaN;NaN NaN],AbsTol=1e-15",
                  "[false;false;false;true]", "[false;true]",
                  "[0 NaN;pi/2 NaN;pi NaN;NaN NaN],AbsTol=1e-15",
                  "spectralDistance([1 1e-14],[1 0],Method=\"spectral-angle\"),1e-14,RelTol=1e-14")
    X = [[6, 0], [0, 1], [-1, 0], [0, 0]]
    Y = [[2, 0], [0, 0]]
    nan = math.nan
    cases.append({"name": "cosine", "pin": pin, "X": X, "Y": Y, "options": {"method": "cosine"},
                  "expected": [[0, nan], [1, nan], [2, nan], [nan, nan]], "absTol": 1e-15,
                  "undefinedSamples": [False, False, False, True], "undefinedReferences": [False, True]})
    cases.append({"name": "spectral angle", "pin": pin, "X": X, "Y": Y, "options": {"method": "spectral-angle"},
                  "expected": [[0, nan], [math.pi / 2, nan], [math.pi, nan], [nan, nan]], "absTol": 1e-15})
    cases.append({"name": "small angle", "pin": pin, "X": [[1, 1e-14]], "Y": [[1, 0]],
                  "options": {"method": "spectral-angle"}, "expected": [[1e-14]], "absTol": 0, "relTol": 1e-14})

    pin = src.pin("correlationCentersEachSpectrumAndMarksConstants", "X = [2 5 8; 5 5 5; 8 5 2];",
                  "Y = [0 3 6;1 -2 1];", "[0 1;NaN NaN;2 1],AbsTol=1e-14", "[false;true;false]",
                  "1e280*X+4e280,Y,Method=\"correlation\"), ...", "D,AbsTol=1e-13")
    X = np.array([[2, 5, 8], [5, 5, 5], [8, 5, 2]], dtype=float)
    Y = [[0, 3, 6], [1, -2, 1]]
    expected = [[0, 1], [nan, nan], [2, 1]]
    cases.append({"name": "correlation", "pin": pin, "X": X, "Y": Y, "options": {"method": "correlation"},
                  "expected": expected, "absTol": 1e-14, "undefinedSamples": [False, True, False]})
    cases.append({"name": "correlation at 1e280", "pin": pin, "X": 1e280 * X + 4e280, "Y": Y,
                  "options": {"method": "correlation"}, "expected": expected, "absTol": 1e-13})

    pin = src.pin("mahalanobisAgreesWithExplicitSampleCovariance", "calibration = [2 1;0 4;3 2;6 1;4 9];",
                  "X = [1 1; 2 -4;3 0];", "Y = [4 1; 0 2];", "for ridge = [0 0.3]",
                  "covariance = C+ridge*max(eig(C))*eye(2);", "want(:,j) = sqrt(sum((dx/covariance).*dx,2));",
                  "t.verifyEqual(actual,want,AbsTol=1e-13);", "t.verifyEqual(info.CalibrationRank,2);",
                  "t.verifyEqual(alone,actual(2,:),AbsTol=1e-14);")
    calibration = np.array([[2, 1], [0, 4], [3, 2], [6, 1], [4, 9]], dtype=float)
    X = np.array([[1, 1], [2, -4], [3, 0]], dtype=float)
    Y = np.array([[4, 1], [0, 2]], dtype=float)
    C = np.cov(calibration.T)
    for ridge in [0.0, 0.3]:
        covariance = C + ridge * max(np.linalg.eigvalsh(C)) * np.eye(2)
        want = np.zeros((3, 2))
        for j in range(2):
            dx = X - Y[j]
            want[:, j] = np.sqrt(np.sum(np.linalg.solve(covariance.T, dx.T).T * dx, axis=1))
        cases.append({"name": f"mahalanobis ridge {ridge}", "pin": pin, "X": X, "Y": Y,
                      "options": {"method": "mahalanobis", "calibration": calibration, "regularization": ridge},
                      "expected": want, "absTol": 1e-13, "calibrationRank": 2, "calibrationRows": 5,
                      "alone": {"row": 1, "absTol": 1e-14}})

    pin = src.pin("rankDeficientRidgeRetainsUnobservedBands", "C = [-1 0 0;0 0 0;1 0 0];",
                  "Calibration=C),'patworks:metrics:DistanceCovariance');",
                  "Calibration=C,Regularization=.25);", "[1/sqrt(1.25);2;2],AbsTol=1e-14",
                  "t.verifyEqual(info.CalibrationRank,1);",
                  "Calibration=ones(4,3),Regularization=.25),'patworks:metrics:DistanceCovariance');")
    C = [[-1, 0, 0], [0, 0, 0], [1, 0, 0]]
    eye3 = np.eye(3)
    cases.append({"name": "rank deficient without ridge", "pin": pin, "X": eye3, "Y": [[0, 0, 0]],
                  "options": {"method": "mahalanobis", "calibration": C}, "error": "patworks:metrics:DistanceCovariance"})
    cases.append({"name": "rank deficient with ridge", "pin": pin, "X": eye3, "Y": [[0, 0, 0]],
                  "options": {"method": "mahalanobis", "calibration": C, "regularization": 0.25},
                  "expected": [[1 / math.sqrt(1.25)], [2], [2]], "absTol": 1e-14, "calibrationRank": 1})
    cases.append({"name": "constant calibration", "pin": pin, "X": eye3, "Y": [[0, 0, 0]],
                  "options": {"method": "mahalanobis", "calibration": np.ones((4, 3)), "regularization": 0.25},
                  "error": "patworks:metrics:DistanceCovariance"})

    pin = src.pin("finiteScaleRemainsMeaningfulAcrossMagnitudeRanges", "for a = [1e-250,realmax]",
                  "Calibration=[-a;0;a]),2,AbsTol=1e-14);", "calibration = [1e300 -1e-100;1e300 0;1e300 1e-100];",
                  "t.verifyEqual(d,1/sqrt(1.25),AbsTol=1e-14);")
    for a in [1e-250, REALMAX]:
        cases.append({"name": f"magnitude {a:g}", "pin": pin, "X": [[a]], "Y": [[-a]],
                      "options": {"method": "mahalanobis", "calibration": [[-a], [0], [a]]},
                      "expected": [[2]], "absTol": 1e-14})
    cases.append({"name": "offset 1e300", "pin": pin, "X": [[1e300, 1e-100]], "Y": [[1e300, 0]],
                  "options": {"method": "mahalanobis", "calibration": [[1e300, -1e-100], [1e300, 0], [1e300, 1e-100]],
                              "regularization": 0.25},
                  "expected": [[1 / math.sqrt(1.25)]], "absTol": 1e-14})

    pin = src.pin("rejectWrongWidthAndUndefinedCalibration", "spectralDistance([1 2],1),'patworks:metrics:DistanceWidth'",
                  "'patworks:metrics:DistanceCalibration'", "Method=\"cosine\",Calibration=[0;1]), ...")
    cases.append({"name": "width", "pin": pin, "X": [[1, 2]], "Y": [[1]], "options": {}, "error": "patworks:metrics:DistanceWidth"})
    cases.append({"name": "no calibration", "pin": pin, "X": [[1]], "Y": [[2]], "options": {"method": "mahalanobis"},
                  "error": "patworks:metrics:DistanceCalibration"})
    cases.append({"name": "calibration for cosine", "pin": pin, "X": [[1]], "Y": [[2]],
                  "options": {"method": "cosine", "calibration": [[0], [1]]}, "error": "patworks:metrics:DistanceOptions"})
    return cases


def detection(root):
    src = Source(root, "DetectionPerformanceTest.m")
    cases = []
    cases.append({"name": "tie groups", "pin": src.pin(
        "tieGroupsHaveCorrectCurvesAndAreas", "truth = [1;0;1;0];", "detectionPerformance(truth,[.9;.7;.7;.2]);",
        "[Inf;.9;.7;.2]", "[0;1;2;2]", "[0;0;1;2]", "curve.ROCArea,7/8,AbsTol=1e-14", "5/6,AbsTol=1e-14",
        "t.verifyEqual(result.Threshold,.9);", "[\"TP\";\"TN\";\"FN\";\"TN\"]"),
        "truth": [1, 0, 1, 0], "scores": [.9, .7, .7, .2], "options": {},
        "expect": {"threshold": .9, "outcomes": ["TP", "TN", "FN", "TN"],
                   "curve": {"index": 0, "threshold": [math.inf, .9, .7, .2], "truePositive": [0, 1, 2, 2],
                             "falsePositive": [0, 0, 1, 2], "rocArea": 7 / 8, "averagePrecision": 5 / 6}}})
    pin = src.pin("capAndConstantClassifierChooseConservativeBoundary", "[.9;.8;.8;.2], ...", "MaxFalsePositiveRate=.5);",
                  "detectionPerformance([1;0],[.5;.5]);", "t.verifyEqual(r.Threshold,.8);",
                  "\"max-sensitivity-at-fpr\"", "t.verifyEqual(tied.Threshold,Inf);", "t.verifyEqual(tied.Curves.ROCArea,.5);")
    cases.append({"name": "false-positive cap", "pin": pin, "truth": [1, 0, 1, 0], "scores": [.9, .8, .8, .2],
                  "options": {"maxFalsePositiveRate": .5},
                  "expect": {"threshold": .8, "selectionMethod": "max-sensitivity-at-fpr"}})
    cases.append({"name": "constant classifier", "pin": pin, "truth": [1, 0], "scores": [.5, .5], "options": {},
                  "expect": {"threshold": math.inf, "curve": {"index": 0, "rocArea": .5}}})
    pin = src.pin("changingHeldOutLabelsLeavesRuleAndCalibrationUnchanged", "scores = [1;2;3;4;2;3];",
                  "groups = [\"calibration\";\"calibration\";\"calibration\";\"calibration\";\"test\";\"test\"];",
                  "t.verifyEqual(a.Threshold,3);", "[\"FN\";\"FP\"]", "[\"TN\";\"TP\"]")
    groups = ["calibration"] * 4 + ["test"] * 2
    cases.append({"name": "held-out labels a", "pin": pin, "truth": [0, 0, 1, 1, 1, 0], "scores": [1, 2, 3, 4, 2, 3],
                  "options": {"cohort": groups}, "expect": {"threshold": 3, "outcomesAt": {"4": "FN", "5": "FP"}}})
    cases.append({"name": "held-out labels b", "pin": pin, "truth": [0, 0, 1, 1, 0, 1], "scores": [1, 2, 3, 4, 2, 3],
                  "options": {"cohort": groups}, "expect": {"threshold": 3, "outcomesAt": {"4": "TN", "5": "TP"},
                                                            "sameCurveAs": "held-out labels a"}})
    pin = src.pin("fixedRulePreservesNocallDenominators", "truth = [0;0;0;1;1;1]; scores = [.8;.1;NaN;.7;.1;9];",
                  "Cohort=\"test\",NoCall=[0;0;1;0;0;1]);", "ones(1,6)", "[.5 .5 .5]", "[2/3 1/3 1/3]",
                  "r.Curves.Points.TruePositive(end),2", "\"fixed\"")
    cases.append({"name": "fixed rule with no-calls", "pin": pin, "truth": [0, 0, 0, 1, 1, 1],
                  "scores": [.8, .1, math.nan, .7, .1, 9],
                  "options": {"threshold": .5, "cohort": "test", "noCall": [0, 0, 1, 0, 0, 1]},
                  "expect": {"selectionMethod": "fixed", "summary": [{"index": 0, "tp": 1, "fp": 1, "tn": 1, "fn": 1,
                             "positiveNoCalls": 1, "negativeNoCalls": 1, "sensitivity": .5, "specificity": .5,
                             "precision": .5, "coverage": 2 / 3, "detectedPerPositive": 1 / 3,
                             "falseAlarmsPerBlank": 1 / 3}], "curveLastTruePositive": 2}})
    pin = src.pin("missingClassesAndEntirelyAbstainedCohortRemainVisible",
                  "group = [\"negative\";\"negative\";\"positive\";\"none\"];",
                  "detectionPerformance([0;0;1;1],[0;1;4;NaN], ...", "Cohort=group,Threshold=.5,NoCall=[0;0;0;1]);",
                  "all(isnan(r.Summary.ROCArea))", "r.Summary.AveragePrecision(2),1", "r.Summary.Coverage(3),0",
                  "r.Curves(3).Points.Threshold,Inf", "isnan(r.Summary.Sensitivity(3))", "r.Summary.DetectedPerPositive(3),0")
    cases.append({"name": "missing classes", "pin": pin, "truth": [0, 0, 1, 1], "scores": [0, 1, 4, math.nan],
                  "options": {"cohort": ["negative", "negative", "positive", "none"], "threshold": .5, "noCall": [0, 0, 0, 1]},
                  "expect": {"summary": [{"index": 0, "rocArea": math.nan, "averagePrecision": math.nan},
                                         {"index": 1, "rocArea": math.nan, "averagePrecision": 1},
                                         {"index": 2, "rocArea": math.nan, "coverage": 0, "sensitivity": math.nan,
                                          "detectedPerPositive": 0}],
                             "curve": {"index": 2, "threshold": [math.inf]}}})
    pin = src.pin("specimensAggregateMixedTruthAndPartialNoCalls", "truth = [0;1;0;0;1;0];",
                  "[.1;.8;.7;NaN;NaN;.2], ...", "SpecimenIDs=[\"A\";\"A\";\"B\";\"B\";\"C\";\"D\"],Threshold=.5,NoCall=[0;0;0;1;1;0]);",
                  "[\"TP\";\"FP\";\"no-call\";\"TN\"]", "[0;1;1;0]", "logical([1;0;1;0])", "r.Summary.Total,[6;4]",
                  "r.Summary.FalseAlarmsPerBlank(2),.5")
    cases.append({"name": "specimens", "pin": pin, "truth": [0, 1, 0, 0, 1, 0], "scores": [.1, .8, .7, math.nan, math.nan, .2],
                  "options": {"specimenIds": ["A", "A", "B", "B", "C", "D"], "threshold": .5, "noCall": [0, 0, 0, 1, 1, 0]},
                  "expect": {"specimens": {"specimenId": ["A", "B", "C", "D"], "outcome": ["TP", "FP", "no-call", "TN"],
                                           "noCallRows": [0, 1, 1, 0], "score": [.8, .7, math.nan, .2],
                                           "truth": [True, False, True, False]},
                             "summary": [{"index": 0, "total": 6}, {"index": 1, "total": 4, "falseAlarmsPerBlank": .5}]}})
    pin = src.pin("chooseThresholdAtSpecimenLevel", "scores = [.9;.2;.8;.1;.95;.3];", "ids = ['a';'a';'b';'b';'c';'d'];",
                  "t.verifyEqual(r.Threshold,.9);", "t.verifyEqual(row.Threshold,.95);")
    cases.append({"name": "specimen calibration", "pin": pin, "truth": [0, 1, 0, 0, 1, 0], "scores": [.9, .2, .8, .1, .95, .3],
                  "options": {"specimenIds": list("aabbcd"), "calibrationUnit": "specimen"}, "expect": {"threshold": .9}})
    cases.append({"name": "row calibration", "pin": pin, "truth": [0, 1, 0, 0, 1, 0], "scores": [.9, .2, .8, .1, .95, .3],
                  "options": {}, "expect": {"threshold": .95}})
    pin = src.pin("leakingSpecimenAndAmbiguousIdentitiesFail", "'patworks:metrics:DetectionLeakage'",
                  "OriginalRows=[2;2]),'patworks:metrics:DetectionIdentity'", "SpecimenIDs=[\"a\";\"b\";\"c\"]),'patworks:metrics:DetectionIdentity'")
    cases.append({"name": "leaking specimen", "pin": pin, "truth": [1, 0], "scores": [2, 1],
                  "options": {"cohort": ["calibration", "test"], "specimenIds": [1, 1], "threshold": 2},
                  "error": "patworks:metrics:DetectionLeakage"})
    cases.append({"name": "repeated original rows", "pin": pin, "truth": [1, 0], "scores": [2, 1],
                  "options": {"originalRows": [2, 2]}, "error": "patworks:metrics:DetectionIdentity"})
    cases.append({"name": "specimen count", "pin": pin, "truth": [1, 0], "scores": [2, 1],
                  "options": {"specimenIds": ["a", "b", "c"]}, "error": "patworks:metrics:DetectionIdentity"})
    pin = src.pin("invalidThresholdSelectionAndMissingScoresFail", "'patworks:metrics:DetectionCalibration'",
                  "Threshold=2),'patworks:metrics:DetectionScores'", "MaxFalsePositiveRate=.1,Threshold=.8),'patworks:metrics:DetectionThreshold'")
    cases.append({"name": "one class", "pin": pin, "truth": [0, 0], "scores": [2, 1], "options": {},
                  "error": "patworks:metrics:DetectionCalibration"})
    cases.append({"name": "NaN score", "pin": pin, "truth": [1, 0], "scores": [2, math.nan], "options": {"threshold": 2},
                  "error": "patworks:metrics:DetectionScores"})
    cases.append({"name": "cap and threshold", "pin": pin, "truth": [1, 0], "scores": [2, 1],
                  "options": {"maxFalsePositiveRate": .1, "threshold": .8}, "error": "patworks:metrics:DetectionThreshold"})
    return cases


def paired(root):
    src = Source(root, "ClassificationMetricsTest.m")
    reference = json.loads((root / "tests/fixtures/classification_metrics_reference.json").read_text())
    pin = src.pin("mcnemarMatchesScipy",
                  "r = patworks.metrics.pairedClassifierComparison(a, b);",
                  "testCase.verifyEqual(s.PValueExact, c.PValueExact, 'RelTol', 1e-10, label);",
                  "testCase.verifyEqual(s.PValueMidP, c.PValueMidP, 'RelTol', 1e-10, label);",
                  "testCase.verifyEqual(s.ChiSquareCC, c.ChiSquareCC, 'RelTol', 1e-12, 'AbsTol', 1e-15, label);",
                  "testCase.verifyEqual(s.PValueChiSquareCC, c.PValueChiSquareCC, 'RelTol', 1e-10, label);",
                  "testCase.verifyEqual(s.DeltaAccuracy, (c.c - c.b) / n, 'AbsTol', 1e-14, label);")
    table_pin = src.pin("discordantTables", "predA = [repmat(\"x\", onlyA, 1); repmat(\"y\", onlyB, 1); repmat(\"x\", both, 1); repmat(\"y\", neither, 1)];",
                        "predB = [repmat(\"y\", onlyA, 1); repmat(\"x\", onlyB, 1); repmat(\"x\", both, 1); repmat(\"y\", neither, 1)];")
    mcnemar = [{**{k: c[k] for k in ("b", "c", "PValueExact", "PValueMidP", "ChiSquareCC", "PValueChiSquareCC")},
                "both": 3, "neither": 2} for c in reference["McNemar"]]
    specimens = {"pin": src.pin("specimensAreTheIndependentUnit", "specimen = repelem([\"s1\"; \"s2\"; \"s3\"], 3);",
                                "observed = repelem([\"x\"; \"y\"; \"x\"], 3);",
                                "predA = [\"x\" \"x\" \"y\"  \"y\" \"y\" \"y\"  \"y\" \"y\" \"x\"].';",
                                "predB = [\"x\" \"y\" \"y\"  \"y\" \"x\" \"\" \"x\" \"x\" \"x\"].';",
                                "[\"x\"; \"y\"; \"y\"]", "[\"y\"; \"\"; \"x\"]", "[2 1 3]", "r.Summary.PValueExact, 1",
                                "2/3, AbsTol=1e-15", "height(r.Appearances), 9", "'patworks:metrics:PairIdentity'"),
                 "sampleIds": [str(i) for i in range(1, 10)],
                 "specimenIds": ["s1"] * 3 + ["s2"] * 3 + ["s3"] * 3,
                 "observed": ["x"] * 3 + ["y"] * 3 + ["x"] * 3,
                 "predictionA": ["x", "x", "y", "y", "y", "y", "y", "y", "x"],
                 "predictionB": ["x", "y", "y", "y", "x", "", "x", "x", "x"],
                 "expect": {"unitIds": ["s1", "s2", "s3"], "scans": [3, 3, 3], "unitPredictionA": ["x", "y", "y"],
                            "unitPredictionB": ["y", "", "x"], "onlyA": 2, "onlyB": 1, "units": 3, "pValueExact": 1,
                            "accuracyA": 2 / 3, "appearances": 9}}
    return {"source": "tests/fixtures/classification_metrics_reference.json", "pin": pin, "tablePin": table_pin,
            "mcnemar": mcnemar, "specimens": specimens}


def challenge(root):
    src = Source(root, "ModelChallengeTest.m")
    cases = []
    pin = src.pin("gainResponseOfALinearPredictorIsAnalytic", "X = [1 2 3; 2 0 1; 0 1 1];",
                  "model = testSupport.FunctionPredictor(@(Z) Z * [1; 0; -1] + 5);", "y = [3; 6; 4.5];",
                  "[0.25 -0.5], ...", "Limit=0.6, Y=y);", "[4 3 2.5; 5.5 6 6.25; 4.5 4 3.75], AbsTol=1e-12",
                  "[1 0 -0.5; -0.5 0 0.25; 0.5 0 -0.25], AbsTol=1e-12", "[1/6; -1/6; -1/3], AbsTol=1e-12",
                  "sqrt([1.25; 0.25; 0.875] / 3), AbsTol=1e-12", "[1; 0; 0.5], AbsTol=1e-12",
                  "s.WorstSample, [1; 1; 1]", "[\"fail\"; \"pass\"; \"pass\"]", "[\"criterion\"; \"\"; \"\"]",
                  "s.NumFailedSamples, [1; 0; 0]", "[\"not assessed\"; \"\"; \"\"]")
    cases.append({"name": "gain of a linear predictor", "pin": pin,
                  "model": {"kind": "linear", "b": [1, 0, -1], "b0": 5, "matlab": "@(Z) Z * [1; 0; -1] + 5"},
                  "X": [[1, 2, 3], [2, 0, 1], [0, 1, 1]], "disturbance": "gain", "severity": [0.25, -0.5],
                  "options": {"limit": 0.6, "y": [3, 6, 4.5]}, "absTol": 1e-12,
                  "expect": {"severity": [-0.5, 0, 0.25], "originalPrediction": [3, 6, 4],
                             "challengedPrediction": [[4, 3, 2.5], [5.5, 6, 6.25], [4.5, 4, 3.75]],
                             "change": [[1, 0, -0.5], [-0.5, 0, 0.25], [0.5, 0, -0.25]],
                             "summary": {"bias": [1 / 6, -1 / 6, -1 / 3], "rmsep": list(np.sqrt(np.array([1.25, 0.25, 0.875]) / 3)),
                                         "maxAbsChange": [1, 0, 0.5], "worstSample": [1, 1, 1], "numWithReference": [3, 3, 3],
                                         "status": ["fail", "pass", "pass"], "failureReason": ["criterion", "", ""],
                                         "numFailedSamples": [1, 0, 0], "detection": ["not assessed", "", ""],
                                         "numAlarms": [math.nan] * 3},
                             "passingRange": [0, 0.25], "diagnosticsAvailable": False}})
    pin = src.pin("offsetAndTiltOfALinearPredictorAreAnalytic", "X = [1 0 2 1 0; 0 1 1 2 1];", "b = [1; 2; 0; -1; 3];",
                  "\"offset\", 0.5, Limit=10);", "r.Change(:, 2), [2.5; 2.5], AbsTol=1e-12", "Axis=[10 20 30 40 50]);",
                  "r.Change(:, 2), [0.1; 0.1], AbsTol=1e-12", "Axis=[50 40 30 20 10]);", "r.Change(:, 2), [-0.1; -0.1], AbsTol=1e-12")
    X = [[1, 0, 2, 1, 0], [0, 1, 1, 2, 1]]
    b5 = {"kind": "linear", "b": [1, 2, 0, -1, 3], "b0": -1, "matlab": "@(Z) Z * b - 1"}
    cases.append({"name": "offset", "pin": pin, "model": b5, "X": X, "disturbance": "offset", "severity": [0.5],
                  "options": {"limit": 10}, "absTol": 1e-12, "expect": {"changeAt": {"1": [2.5, 2.5]}}})
    cases.append({"name": "tilt", "pin": pin, "model": b5, "X": X, "disturbance": "tilt", "severity": [0.2],
                  "options": {"limit": 10, "axis": [10, 20, 30, 40, 50]}, "absTol": 1e-12, "expect": {"changeAt": {"1": [0.1, 0.1]}}})
    cases.append({"name": "tilt on a decreasing axis", "pin": pin, "model": b5, "X": X, "disturbance": "tilt", "severity": [0.2],
                  "options": {"limit": 10, "axis": [50, 40, 30, 20, 10]}, "absTol": 1e-12, "expect": {"changeAt": {"1": [-0.1, -0.1]}}})
    pin = src.pin("shiftInterpolatesOnTheAxisWithoutExtrapolation", "X = [1 4 2 8 5 7 3 6; 2 2 9 1 4 4 0 3];",
                  "w = [0; 1; -2; 0.5; 3; 1; -1; 0];", "Limit=100, RequiredChannels=2:P-1);",
                  "up(:, 2:P) = (X(:, 1:P-1) + X(:, 2:P)) / 2;", "down(:, 1:P-1) = (X(:, 1:P-1) + X(:, 2:P)) / 2;",
                  "r.LostChannelIndex, {P, zeros(1, 0), 1}", "r.Summary.LostChannels, [1; 0; 1]",
                  "Limit=100, RequiredChannels=2:P-1, Axis=P:-1:1);", "r.LostChannelIndex{2}, P")
    X = np.array([[1, 4, 2, 8, 5, 7, 3, 6], [2, 2, 9, 1, 4, 4, 0, 3]], dtype=float)
    w = np.array([0, 1, -2, 0.5, 3, 1, -1, 0])
    up = X.copy()
    up[:, 1:] = (X[:, :-1] + X[:, 1:]) / 2
    down = X.copy()
    down[:, :-1] = (X[:, :-1] + X[:, 1:]) / 2
    lin8 = {"kind": "linear", "b": w, "b0": 0, "matlab": "@(Z) Z * w"}
    cases.append({"name": "half-channel shift", "pin": pin, "model": lin8, "X": X, "disturbance": "shift", "severity": [-0.5, 0.5],
                  "options": {"limit": 100, "requiredChannels": list(range(1, 7))}, "absTol": 1e-12,
                  "expect": {"predictionAt": {"2": up @ w, "0": down @ w}, "lostChannelIndex": [[7], [], [0]],
                             "summary": {"lostChannels": [1, 0, 1], "lostRequiredChannels": [0, 0, 0]}}})
    cases.append({"name": "half-channel shift on a decreasing axis", "pin": pin, "model": lin8, "X": X, "disturbance": "shift",
                  "severity": [0.5], "options": {"limit": 100, "requiredChannels": list(range(1, 7)), "axis": list(range(8, 0, -1))},
                  "absTol": 1e-12, "expect": {"predictionAt": {"1": down @ w}, "lostChannelIndexAt": {"1": [7]}}})
    pin = src.pin("symmetricBandGivesANonmonotoneShiftResponse", "g = exp(-(channels - 11).^2 / (2 * 2^2));",
                  "b(3:19) = g(3:19);", "Limit=1, RequiredChannels=3:19);", "expected(k + 3) = sum(b(3:19).' .* g((3:19) - k));")
    ch = np.arange(1, 22)
    g = np.exp(-(ch - 11) ** 2 / (2 * 2 ** 2))
    bb = np.zeros(21)
    bb[2:19] = g[2:19]
    expected = [float(np.sum(bb[2:19] * g[np.arange(2, 19) - k])) for k in range(-2, 3)]
    cases.append({"name": "symmetric band", "pin": pin, "model": {"kind": "linear", "b": bb, "b0": 0, "matlab": "@(Z) Z * b"},
                  "X": [g], "disturbance": "shift", "severity": list(range(-2, 3)),
                  "options": {"limit": 1, "requiredChannels": list(range(2, 19))}, "absTol": 1e-12,
                  "expect": {"challengedPrediction": [expected]}})
    pin = src.pin("silentShiftFailureMatchesIndependentPort", "Limit=0.1, RequiredChannels=4:28, CalibrationX=Xcal, AxisUnits=\"channel\");",
                  "Original = [0.903541777705185; 0.99977497769412; 1.09623960519821];",
                  "Change = [-0.183793077182247 0.192697827493022; -0.190175291864477 0.190913972293429; -0.192697827493022 0.184536147608424];",
                  "T2 = [1.41112479169316 1.0178176995436; 0.749949108567236 0.756794379504533; 1.00789994298929 1.40627616870654];",
                  "Q = [5.70180808212155e-05 8.10900618982804e-05; 0.000137656542509633 0.000138603945385097; 8.00433801928103e-05 5.60301584377454e-05];",
                  "NominalT2 = [1.00789994298929; 1.21584590050328; 1.0178176995436];",
                  "NominalQ = [8.00433801928103e-05; 2.3057346482624e-05; 8.10900618982804e-05];",
                  "QLimit = 0.000383456583020702;", "r.Limits.T2, 9.08245623367651, RelTol=1e-5",
                  "testCase.verifyEqual(r.OriginalPrediction, Original, AbsTol=1e-9);",
                  "testCase.verifyEqual(r.T2(:, [1 3]), T2, AbsTol=1e-8);",
                  "testCase.verifyEqual(r.Q(:, [1 3]), Q, RelTol=1e-7);")
    shift_case = src.pin("shiftConfoundedCase", "band = @(c, d) c * exp(-(channels - 16 - d).^2 / (2 * 4^2));",
                         "concentrations = [0.6 0.8 1.0 1.2 1.4];", "positions = -2:0.5:2;",
                         "Xcal(i, :) = band(c, d) + 0.002 * sin(7 * i + 3 * channels);", "y(i) = c + 0.2 * d;",
                         "Xtest = [band(1, -0.5); band(1, 0); band(1, 0.5)];",
                         "model = fit(patworks.Pipeline({patworks.preprocessing.IndexSelector(Features=4:28), ...",
                         "patworks.regression.PLS(NumComponents=3)}), Xcal, y);")
    channels = np.arange(1, 32)

    def band(c, d):
        return c * np.exp(-(channels - 16 - d) ** 2 / (2 * 4 ** 2))
    Xcal, ycal = [], []
    i = 0
    for c in [0.6, 0.8, 1.0, 1.2, 1.4]:
        for d in np.arange(-2, 2.5, 0.5):
            i += 1
            Xcal.append(band(c, d) + 0.002 * np.sin(7 * i + 3 * channels))
            ycal.append(c + 0.2 * d)
    Xtest = np.array([band(1, -0.5), band(1, 0), band(1, 0.5)])
    shift_data = {"pin": shift_case, "Xcal": np.array(Xcal), "ycal": ycal, "Xtest": Xtest, "features": list(range(3, 28)), "components": 3}
    cases.append({"name": "silent shift failure", "pin": pin, "model": {"kind": "shiftConfoundedPLS"}, "X": Xtest,
                  "disturbance": "shift", "severity": [-1, 1],
                  "options": {"limit": 0.1, "requiredChannels": list(range(3, 28)), "calibration": True, "axisUnits": "channel"},
                  "expect": {
                      "originalPrediction": {"value": [0.903541777705185, 0.99977497769412, 1.09623960519821], "absTol": 1e-9},
                      "changeColumns": {"columns": [0, 2], "value": [[-0.183793077182247, 0.192697827493022], [-0.190175291864477, 0.190913972293429], [-0.192697827493022, 0.184536147608424]], "absTol": 1e-9},
                      "t2Columns": {"columns": [0, 2], "value": [[1.41112479169316, 1.0178176995436], [0.749949108567236, 0.756794379504533], [1.00789994298929, 1.40627616870654]], "absTol": 1e-8},
                      "qColumns": {"columns": [0, 2], "value": [[5.70180808212155e-05, 8.10900618982804e-05], [0.000137656542509633, 0.000138603945385097], [8.00433801928103e-05, 5.60301584377454e-05]], "relTol": 1e-7},
                      "nominalT2": {"value": [1.00789994298929, 1.21584590050328, 1.0178176995436], "absTol": 1e-8},
                      "nominalQ": {"value": [8.00433801928103e-05, 2.3057346482624e-05, 8.10900618982804e-05], "relTol": 1e-7},
                      "qLimit": {"value": 0.000383456583020702, "relTol": 1e-7},
                      "t2Limit": {"value": 9.08245623367651, "relTol": 1e-5},
                      "summary": {"status": ["fail", "pass", "fail"], "numFailedSamples": [3, 0, 3], "numAlarms": [0, 0, 0],
                                  "numSilentFailures": [3, 0, 3], "detection": ["silent", "", "silent"], "lostChannels": [1, 0, 1]},
                      "severityUnits": "channel", "passingRange": [0, 0], "firstFailing": [-1, 1], "qualified": False}})
    pin = src.pin("lostRequiredChannelsAreAbstentions", "X = (1:5).' + (1:21) / 10;", "b = [0; (1:19).' / 19; 0];",
                  "Limit=100, RequiredChannels=2:20);", "s.NumPredicted, [0; 0; 5; 5; 5; 0; 0]",
                  "s.NumAbstained, [5; 5; 0; 0; 0; 5; 5]", "s.LostChannels, [3; 2; 1; 0; 1; 2; 3]",
                  "s.LostRequiredChannels, [2; 1; 0; 0; 0; 1; 2]", "[\"fail\"; \"fail\"; \"pass\"; \"pass\"; \"pass\"; \"fail\"; \"fail\"]",
                  "repmat(\"coverage\", 4, 1)", "r.PassingRange, [-1 1]", "r.Boundaries.FirstFailingSeverity, [-2; 2]",
                  "repmat(\"unevaluated\", 4, 1)", "r.Summary.LostChannels, [21; 0; 21]", "\"patworks:validation:UnsupportedAxis\"")
    X = np.arange(1, 6)[:, None] + np.arange(1, 22)[None, :] / 10
    b = np.concatenate([[0], np.arange(1, 20) / 19, [0]])
    lin21 = {"kind": "linear", "b": b, "b0": 0, "matlab": "@(Z) Z * b"}
    req = list(range(1, 20))
    cases.append({"name": "abstentions", "pin": pin, "model": lin21, "X": X, "disturbance": "shift", "severity": list(range(-3, 4)),
                  "options": {"limit": 100, "requiredChannels": req}, "absTol": 1e-12,
                  "expect": {"summary": {"numSamples": [5] * 7, "numPredicted": [0, 0, 5, 5, 5, 0, 0], "numAbstained": [5, 5, 0, 0, 0, 5, 5],
                                         "coverage": [0, 0, 1, 1, 1, 0, 0], "lostChannels": [3, 2, 1, 0, 1, 2, 3],
                                         "lostRequiredChannels": [2, 1, 0, 0, 0, 1, 2],
                                         "status": ["fail", "fail", "pass", "pass", "pass", "fail", "fail"],
                                         "failureReason": ["coverage", "coverage", "", "", "", "coverage", "coverage"]},
                             "abstained": [True, True, False, False, False, True, True],
                             "predictionAt": {"4": X[:, :19] @ b[1:20]}, "passingRange": [-1, 1], "firstFailing": [-2, 2]}})
    cases.append({"name": "abstentions unevaluated", "pin": pin, "model": lin21, "X": X, "disturbance": "shift", "severity": list(range(-3, 4)),
                  "options": {"limit": 100, "requiredChannels": req, "minCoverage": 0},
                  "expect": {"summary": {"status": ["unevaluated", "unevaluated", "pass", "pass", "pass", "unevaluated", "unevaluated"]},
                             "passingRange": [-1, 1]}})
    cases.append({"name": "shift beyond the axis", "pin": pin, "model": lin21, "X": X, "disturbance": "shift", "severity": [-30, 30],
                  "options": {"limit": 100, "requiredChannels": req},
                  "expect": {"summary": {"lostChannels": [21, 0, 21], "coverage": [0, 1, 0]}}})
    cases.append({"name": "edge policy error", "pin": pin, "model": lin21, "X": X, "disturbance": "shift", "severity": list(range(-3, 4)),
                  "options": {"limit": 100, "requiredChannels": req, "edgePolicy": "error"}, "error": "patworks:validation:UnsupportedAxis"})
    pin = src.pin("nonFinitePredictionsFailAndAreNotCovered", "X = [0.5 1; 1 1; 2 1];",
                  "model = testSupport.FunctionPredictor(@(Z) Z(:, 1) + 0 ./ (Z(:, 1) > 0));",
                  "\"offset\", [-3 -0.75 0.25], Limit=1);", "s.NumNonFinite, [3; 1; 0; 0]", "s.NumPredicted, [0; 2; 3; 3]",
                  "s.Coverage, [0; 2/3; 1; 1], AbsTol=1e-15", "[\"fail\"; \"fail\"; \"pass\"; \"pass\"]",
                  "\"coverage, non-finite prediction\"; \"\"; \"\"]", "s.NumFailedSamples, [3; 1; 0; 0]",
                  "r.FailedSample(:, 2), [true; false; false]", "isnan(s.CriterionValue(1))",
                  "s.MaxAbsChange(2), 0.75, AbsTol=1e-12", "s.WorstSample(2), 2", "r.PassingRange, [0 0.25]",
                  "r.Boundaries.FirstFailingSeverity(1), -0.75", "[\"non-finite prediction\"; \"non-finite prediction\"]",
                  "[\"not assessed\"; \"not assessed\"]", "\"fails at -0.75\"")
    ratio = {"kind": "firstOverPositive", "matlab": "@(Z) Z(:, 1) + 0 ./ (Z(:, 1) > 0)"}
    Xn = [[0.5, 1], [1, 1], [2, 1]]
    cases.append({"name": "non-finite predictions", "pin": pin, "model": ratio, "X": Xn, "disturbance": "offset",
                  "severity": [-3, -0.75, 0.25], "options": {"limit": 1}, "absTol": 1e-12,
                  "expect": {"summary": {"numNonFinite": [3, 1, 0, 0], "numPredicted": [0, 2, 3, 3], "numAbstained": [0, 0, 0, 0],
                                         "coverage": [0, 2 / 3, 1, 1], "status": ["fail", "fail", "pass", "pass"],
                                         "failureReason": ["coverage, non-finite prediction", "coverage, non-finite prediction", "", ""],
                                         "numFailedSamples": [3, 1, 0, 0], "criterionValue": [math.nan, 0.75, 0, 0.25]},
                             "failedSampleAt": {"1": [True, False, False]}, "maxAbsChangeAt": {"1": 0.75}, "worstSampleAt": {"1": 2},
                             "passingRange": [0, 0.25], "firstFailing": [-0.75, math.nan]}})
    cases.append({"name": "non-finite predictions without coverage rule", "pin": pin, "model": ratio, "X": Xn, "disturbance": "offset",
                  "severity": [-3, -0.75, 0.25], "options": {"limit": 1, "minCoverage": 0},
                  "expect": {"summary": {"status": ["fail", "fail", "pass", "pass"],
                                         "failureReason": ["non-finite prediction", "non-finite prediction", "", ""],
                                         "detection": ["not assessed", "not assessed", "", ""]},
                             "interpretationContains": {"0": "fails at -0.75"}}})
    pin = src.pin("broadeningOfAGaussianBandMatchesTheClosedForm", "band = exp(-(a - 101).^2 / (2 * 6^2));",
                  "probes = [ones(201, 1), ((a - 101).^2).', double(a == 101).', double(a == 90).'];",
                  "area = 15.039769647786002;", "variance = 54.03368801111205;",
                  "expected = [area, variance * area, 0.8162420134948184, 0.2664106819788313];",
                  "r.ChallengedPrediction(2), expected(response), RelTol=1e-12", "r.Summary.EdgeChannels, [0; 28]",
                  "r.EdgeChannelIndex{2}, [1:14 188:201]", "\"FWHM in axis units\"")
    a = np.arange(1, 202)
    bandg = np.exp(-(a - 101) ** 2 / (2 * 6 ** 2))
    probes = np.stack([np.ones(201), (a - 101.0) ** 2, (a == 101).astype(float), (a == 90).astype(float)], axis=1)
    area, variance = 15.039769647786002, 54.03368801111205
    expected = [area, variance * area, 0.8162420134948184, 0.2664106819788313]
    for k in range(4):
        cases.append({"name": f"broadening probe {k + 1}", "pin": pin, "model": {"kind": "linear", "b": probes[:, k], "b0": 0,
                      "matlab": f"@(Z) Z * probes (column {k + 1})"}, "X": [bandg], "disturbance": "broadening", "severity": [10],
                      "options": {"limit": 100}, "relTol": 1e-12,
                      "expect": {"predictionAt": {"1": [expected[k]]}, "nominalIdentity": True,
                                 "summary": {"edgeChannels": [0, 28], "lostChannels": [0, 0]},
                                 "edgeChannelIndexAt": {"1": list(range(0, 14)) + list(range(187, 201))},
                                 "severityUnits": "FWHM in axis units"}})
    pin = src.pin("combinedDisturbanceFollowsThePhysicalOrder", "Combination=struct('offset', 0.2, 'gain', 0.5));",
                  "testCase.verifyEqual(r.Change, [-1 0 1; -2.5 0 2.5], AbsTol=1e-12);",
                  "\"broadening -> shift -> gain -> offset -> tilt -> noise\"")
    cases.append({"name": "combined gain then offset", "pin": pin, "model": b5, "X": [[1, 0, 2, 1, 0], [0, 1, 1, 2, 1]],
                  "disturbance": "combined", "severity": [-1, 1], "options": {"limit": 100, "combination": {"offset": 0.2, "gain": 0.5}},
                  "absTol": 1e-12, "expect": {"change": [[-1, 0, 1], [-2.5, 0, 2.5]],
                                              "order": "broadening -> shift -> gain -> offset -> tilt -> noise"}})
    cases.append({"name": "combined swapped", "pin": pin, "model": b5, "X": [[1, 0, 2, 1, 0], [0, 1, 1, 2, 1]],
                  "disturbance": "combined", "severity": [-1, 1], "options": {"limit": 100, "combination": {"gain": 0.5, "offset": 0.2}},
                  "absTol": 1e-12, "expect": {"change": [[-1, 0, 1], [-2.5, 0, 2.5]]}})
    pin = src.pin("invalidCombinationsAndSeveritiesAreRejected", "X = magic(4);", "id + \"InvalidCombination\"",
                  "challenge(\"broadening\", -1, struct()), id + \"InvalidSeverity\"", "challenge(\"noise\", -0.1, struct()), id + \"InvalidSeverity\"",
                  "challenge(\"combined\", 2, struct('gain', -0.5)), id + \"InvalidSeverity\"", "'Axis', [1 3 2 4]), id + \"UnsupportedAxis\"")
    magic4 = [[16, 2, 3, 13], [5, 11, 10, 8], [9, 7, 6, 12], [4, 14, 15, 1]]
    total = {"kind": "rowSum", "matlab": "@(Z) sum(Z, 2)"}
    for name, kind, grid, comb, opts, err in [
            ("combined without combination", "combined", [1], {}, {}, "InvalidCombination"),
            ("combination for gain", "gain", [0.1], {"gain": 1}, {}, "InvalidCombination"),
            ("unknown component", "combined", [1], {"blur": 1}, {}, "InvalidCombination"),
            ("negative broadening", "broadening", [-1], {}, {}, "InvalidSeverity"),
            ("negative noise", "noise", [-0.1], {}, {}, "InvalidSeverity"),
            ("two-signed broadening", "combined", [-1, 1], {"broadening": 1}, {}, "InvalidSeverity"),
            ("gain below -1", "combined", [2], {"gain": -0.5}, {}, "InvalidSeverity"),
            ("unordered axis", "broadening", [1], {}, {"axis": [1, 3, 2, 4]}, "UnsupportedAxis")]:
        options = {"limit": 1, **opts}
        if comb:
            options["combination"] = comb
        cases.append({"name": name, "pin": pin, "model": total, "X": magic4, "disturbance": kind, "severity": grid,
                      "options": options, "error": "patworks:validation:" + err})
    pin = src.pin("isolatedLaterPassDoesNotBridgeAFailure",
                  "step = testSupport.FunctionPredictor(@(Z) double(ismember(round(100 * (Z(:, 1) - 1)), [2 4 -3])));",
                  "grid = [-0.04 -0.03 -0.02 -0.01 0 0.01 0.02 0.03 0.04];",
                  "[\"pass\" \"fail\" \"pass\" \"pass\" \"pass\" \"pass\" \"fail\" \"pass\" \"fail\"]",
                  "bounds.LastPassingSeverity, [-0.02; 0.01]", "bounds.FirstFailingSeverity, [-0.03; 0.02]",
                  "bounds.PassesBeyondFailure, [1; 1]", "bounds.TestedExtreme, [-0.04; 0.04]", "r.PassingRange, [-0.02 0.01]",
                  "r.Boundaries.Resolved, [false; false]", "contains(r.Boundaries.Interpretation, \"unresolved\")",
                  "r.Boundaries.Tested, [false; true]", "r.PassingRange, [0 0.01]",
                  "Criterion=\"MaxRMSEP\", Y=[10; 10; 10]);", "r.Boundaries.FirstFailingSeverity, [0; 0]")
    stepm = {"kind": "step", "matlab": "@(Z) double(ismember(round(100 * (Z(:, 1) - 1)), [2 4 -3]))"}
    ones32 = [[1, 1]] * 3
    cases.append({"name": "isolated later pass", "pin": pin, "model": stepm, "X": ones32, "disturbance": "gain",
                  "severity": [-0.04, -0.03, -0.02, -0.01, 0, 0.01, 0.02, 0.03, 0.04], "options": {"limit": 0.5},
                  "expect": {"summary": {"status": ["pass", "fail", "pass", "pass", "pass", "pass", "fail", "pass", "fail"]},
                             "boundaries": {"lastPassingSeverity": [-0.02, 0.01], "firstFailingSeverity": [-0.03, 0.02],
                                            "passesBeyondFailure": [1, 1], "resolved": [True, True], "testedExtreme": [-0.04, 0.04]},
                             "passingRange": [-0.02, 0.01]}})
    cases.append({"name": "no failure on the grid", "pin": pin, "model": stepm, "X": ones32, "disturbance": "gain",
                  "severity": [-0.01, 0.01], "options": {"limit": 0.5},
                  "expect": {"boundaries": {"resolved": [False, False], "firstFailingSeverity": [math.nan, math.nan]},
                             "passingRange": [-0.01, 0.01], "interpretationContains": {"0": "unresolved", "1": "unresolved"}}})
    cases.append({"name": "one side only", "pin": pin, "model": stepm, "X": ones32, "disturbance": "gain",
                  "severity": [0.01, 0.02], "options": {"limit": 0.5},
                  "expect": {"boundaries": {"tested": [False, True]}, "passingRange": [0, 0.01]}})
    cases.append({"name": "nominal fails", "pin": pin, "model": stepm, "X": ones32, "disturbance": "gain",
                  "severity": [-0.01, 0.01], "options": {"limit": 0.5, "criterion": "MaxRMSEP", "y": [10, 10, 10]},
                  "expect": {"passingRange": [math.nan, math.nan], "boundaries": {"firstFailingSeverity": [0, 0]}}})
    pin = src.pin("invalidInputsRaiseValidationErrors", "id + \"InvalidLimit\"", "\"gain\", -1, 'Limit', 1), ...", "id + \"InvalidSeverity\"",
                  "'Criterion', \"MaxRMSEP\"), id + \"MissingReferences\"", "'Y', [1 2]), id + \"ResponseMismatch\"",
                  "'MandatoryRange', [0.1 0.2]), id + \"InvalidMandatoryRange\"", "'Response', 2), id + \"InvalidResponse\"")
    for name, kind, grid, opts, err in [
            ("no limit", "gain", [0.1], {}, "InvalidLimit"),
            ("gain of -1", "gain", [-1], {"limit": 1}, "InvalidSeverity"),
            ("RMSEP without references", "gain", [0.1], {"limit": 1, "criterion": "MaxRMSEP", "y": None}, "MissingReferences"),
            ("references of the wrong length", "gain", [0.1], {"limit": 1, "y": [1, 2]}, "ResponseMismatch"),
            ("mandatory range without nominal", "gain", [0.1], {"limit": 1, "mandatoryRange": [0.1, 0.2]}, "InvalidMandatoryRange"),
            ("response 2", "gain", [0.1], {"limit": 1, "response": 2}, "InvalidResponse")]:
        cases.append({"name": name, "pin": pin, "model": total, "X": magic4, "disturbance": kind, "severity": grid,
                      "options": opts, "error": "patworks:validation:" + err})
    pin = src.pin("unsupportedAxisIsAnError", "X = magic(6);", "challenge(\"shift\", [1 2 3 5 4 6]), \"patworks:validation:UnsupportedAxis\"",
                  "challenge(\"shift\", [1 1 2 3 4 5]), \"patworks:validation:UnsupportedAxis\"",
                  "challenge(\"tilt\", [1 2 3 5 4 6]), \"patworks:validation:UnsupportedAxis\"",
                  "challenge(\"shift\", 1:5), \"patworks:validation:AxisMismatch\"", "r.Severity, [0 0.5]")
    magic6 = [[35, 1, 6, 26, 19, 24], [3, 32, 7, 21, 23, 25], [31, 9, 2, 22, 27, 20],
              [8, 28, 33, 17, 10, 15], [30, 5, 34, 12, 14, 16], [4, 36, 29, 13, 18, 11]]
    for name, kind, ax, err in [("unordered axis for shift", "shift", [1, 2, 3, 5, 4, 6], "UnsupportedAxis"),
                                ("repeated axis value", "shift", [1, 1, 2, 3, 4, 5], "UnsupportedAxis"),
                                ("unordered axis for tilt", "tilt", [1, 2, 3, 5, 4, 6], "UnsupportedAxis"),
                                ("axis of the wrong length", "shift", [1, 2, 3, 4, 5], "AxisMismatch")]:
        cases.append({"name": name, "pin": pin, "model": total, "X": magic6, "disturbance": kind, "severity": [0.5],
                      "options": {"limit": 1, "axis": ax}, "error": "patworks:validation:" + err})
    cases.append({"name": "gain ignores the axis", "pin": pin, "model": total, "X": magic6, "disturbance": "gain", "severity": [0.5],
                  "options": {"limit": 1, "axis": [1, 2, 3, 5, 4, 6]}, "expect": {"severity": [0, 0.5]}})
    pin = src.pin("requiredChannelsMustNotInfluence", "X = magic(5);", "Z * [1; 1; 0; 0; 0]",
                  "'RequiredChannels', 2:4), \"patworks:validation:RequiredChannelsInfluence\"",
                  "'RequiredChannels', 0:2), \"patworks:validation:InvalidRequiredChannels\"")
    magic5 = [[17, 24, 1, 8, 15], [23, 5, 7, 14, 16], [4, 6, 13, 20, 22], [10, 12, 19, 21, 3], [11, 18, 25, 2, 9]]
    two = {"kind": "linear", "b": [1, 1, 0, 0, 0], "b0": 0, "matlab": "@(Z) Z * [1; 1; 0; 0; 0]"}
    cases.append({"name": "required channels influence", "pin": pin, "model": two, "X": magic5, "disturbance": "shift",
                  "severity": [1], "options": {"limit": 1, "requiredChannels": [1, 2, 3]}, "error": "patworks:validation:RequiredChannelsInfluence"})
    cases.append({"name": "required channel out of range", "pin": pin, "model": two, "X": magic5, "disturbance": "shift",
                  "severity": [1], "options": {"limit": 1, "requiredChannels": [-1, 0, 1]}, "error": "patworks:validation:InvalidRequiredChannels"})

    pin = src.pin("lowerNominalRMSEPDoesNotOutrankAMandatoryFailure", "y = [2; 4; 6; 8];", "X = [y, ones(4, 1)];",
                  "10 * (Z(:, 2) - 1 > 0.05 & Z(:, 2) - 1 < 0.15));", "10 * (abs(Z(:, 2) - 1) > 0.15));",
                  "grid = [-0.3 -0.2 -0.1 0 0.1 0.2 0.3];", "'Limit', limit, 'Y', y, 'MandatoryRange', [-0.1 0.1]);",
                  "nnz(ra.Summary.Status == \"pass\"), 6", "nnz(rb.Summary.Status == \"pass\"), 3",
                  "p.Qualified, [false; true]", "p.NominalRMSEP, [0; 0.1], AbsTol=1e-12", "p.MandatoryTested, [3; 3]",
                  "p.MandatoryPassed, [2; 3]", "p.FirstMandatoryFailure(1), 0.1", "c.Recommended, \"robust\"",
                  "contains(c.Decision, \"disqualified\")", "c.BySeverity.StatusA(5), \"fail\"", "ra.MandatoryFailures, 0.1",
                  "\"patworks:validation:ChallengeMismatch\"")
    compare = {"pin": pin, "X": [[2, 1], [4, 1], [6, 1], [8, 1]], "y": [2, 4, 6, 8],
               "grid": [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3], "mandatoryRange": [-0.1, 0.1], "limit": 0.3,
               "models": {"a": {"kind": "ratioBumpA", "matlab": "@(Z) Z(:, 1) ./ Z(:, 2) + 10 * (Z(:, 2) - 1 > 0.05 & Z(:, 2) - 1 < 0.15)"},
                          "b": {"kind": "ratioBumpB", "matlab": "@(Z) Z(:, 1) ./ Z(:, 2) + 0.1 + 10 * (abs(Z(:, 2) - 1) > 0.15)"}},
               "names": ["accurate", "robust"],
               "expect": {"passesA": 6, "passesB": 3, "qualified": [False, True], "nominalRMSEP": [0, 0.1],
                          "mandatoryTested": [3, 3], "mandatoryPassed": [2, 3], "firstMandatoryFailure": [0.1, math.nan],
                          "rank": [math.nan, 1], "recommended": "robust", "decisionContains": "disqualified",
                          "statusA5": "fail", "mandatoryFailuresA": [0.1], "qualifiedB": True,
                          "mismatchLimit": 0.2, "mismatchError": "patworks:validation:ChallengeMismatch"}}
    nominal = {"pin": src.pin("nominalPredictionsAreReproducedExactly", "kinds = [\"shift\" \"gain\" \"offset\" \"tilt\"];",
                              "Limit=0.1, RequiredChannels=4:28);", "testCase.verifyEqual(r.Severity, [-0.5 0 0.5], kind);",
                              "testCase.verifyEqual(r.NominalIdentityError, 0, kind);"),
               "kinds": ["shift", "gain", "offset", "tilt"], "severity": [-0.5, 0.5], "limit": 0.1}
    pls_gain = {"pin": src.pin("gainResponseOfALinearPredictorIsAnalytic", "r = patworks.validation.challengeModel(pipe, Xt, \"gain\", [-0.1 0.05], Limit=1);",
                               "signal = Xt(:, 4:28) * pls.Coef.';", "expected = (1 + r.Severity) .* signal + pls.Intercept;",
                               "testCase.verifyEqual(r.ChallengedPrediction, expected, AbsTol=1e-12);"),
                "severity": [-0.1, 0.05], "absTol": 1e-12}
    return {"cases": cases, "shiftConfounded": shift_data, "compare": compare, "nominal": nominal, "plsGain": pls_gain}


def inner_relations(root):
    src = Source(root, "InnerRelationsDataTest.m")
    pin = src.pin("firstComponentMatchesHandCalculatedScores", "X = [-1 -2;-1 2;1 -2;1 2]+[9 -3];",
                  "y = 2*(X(:,1)-9)+(X(:,2)+3)+7;", "NumComponents=2,Scale=false),X,y);",
                  "expectedT = ((X(:,1)-9)+2*(X(:,2)+3))/sqrt(5);", "expectedQ = 10*sqrt(5)/17;",
                  "actual.XScores(:,1),expectedT,AbsTol=2e-13", "actual.YScores(:,1),(y-7)/expectedQ,AbsTol=2e-13",
                  "actual.ResponseLoadings(1,1),expectedQ,AbsTol=2e-13")
    X = np.array([[-1, -2], [-1, 2], [1, -2], [1, 2]], dtype=float) + np.array([9, -3])
    y = 2 * (X[:, 0] - 9) + (X[:, 1] + 3) + 7
    t = ((X[:, 0] - 9) + 2 * (X[:, 1] + 3)) / math.sqrt(5)
    q = 10 * math.sqrt(5) / 17
    zero = src.pin("zeroResponseComponentsAreExplicitlyUndefined", "X = [-1 -2;-1 2;1 -2;1 2];",
                   "NumComponents=2,Scale=false),X,ones(4,1));", "actual.ValidComponents,[false false]",
                   "all(isnan(actual.YScores),'all')", "actual.ResidualYSSAfter,zeros(4,2)")
    data = src.pin("defaultScoresUseEarlierResponseResiduals", "expected = independentDeflatedScores(model,X,Y);",
                   "actual.YScores,expected,AbsTol=2e-8,RelTol=2e-9")
    return {"hand": {"pin": pin, "X": X, "y": y, "components": 2, "expectT1": t, "expectU1": (y - 7) / q, "expectQ1": q, "absTol": 2e-13},
            "zero": {"pin": zero, "X": [[-1, -2], [-1, 2], [1, -2], [1, 2]], "y": [1, 1, 1, 1], "components": 2,
                     "expectValid": [False, False], "expectAfter": np.zeros((4, 2))},
            "deflatedPin": data}


def mccv(root):
    audit = Source(root, "AuditNumericsFixesTest.m")
    pin = audit.pin("mccvOutlierMapRejectsTooFewSamplesForTheModel", "X = reshape(sin(1:12*30), 12, 30);",
                    "y = cos((1:12).');", "mccvOutlierMap(10, X, y, ...", "NumResamples=20, NJobs=1), 'patworks:outliers:TooFewSamples');",
                    "mccvOutlierMap(10, X(1:11, :), y(1:11), ...")
    X = np.sin(np.arange(1, 12 * 30 + 1)).reshape((12, 30), order="F")
    y = np.cos(np.arange(1, 13))
    spike = Source(root, "MonteCarloSuiteTest.m").pin(
        "mccvOutlierMapSeparatesYAssaySpikeFromInliers", "X = randn(stream, 45, 50);",
        "y = X(:, 1:3) * [1.8; -1.2; 0.9] + 0.05 * randn(stream, 45, 1);", "y(2) = y(2) + 6.0;",
        "mccv = patworks.outliers.mccvOutlierMap(3, X, y, NumResamples=120, Seed=55, NJobs=1);",
        "testCase.verifyTrue(ismember(2, mccv.FlaggedIndices));",
        "testCase.verifyTrue(ismember(mccv.Category(2), [\"y-error-suspect\",\"joint-outlier\"]));")
    return {"tooFew": [{"pin": pin, "X": X, "y": y, "components": 10, "numResamples": 20, "error": "patworks:outliers:TooFewSamples"},
                       {"pin": pin, "X": X[:11], "y": y[:11], "components": 10, "numResamples": 20, "error": "patworks:outliers:TooFewSamples"}],
            "spike": {"pin": spike, "note": "randn of MATLAB's mt19937ar (Ziggurat) is not reproduced: the check draws the same design "
                      "from NumPy's RandomState(3105).standard_normal and requires the same outcome (row 2 flagged as "
                      "y-error-suspect or joint-outlier).", "seed": 55, "numResamples": 120, "components": 3}}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    out = {
        "_source": f"PATworks {commit}: tools/extract_validation_fixtures.py",
        "spectralDistance": spectral_distance(root),
        "detection": detection(root),
        "paired": paired(root),
        "challenge": challenge(root),
        "innerRelations": inner_relations(root),
        "mccv": mccv(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/validation_patworks.json"
    target.write_text(json.dumps(enc(out), indent=1) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

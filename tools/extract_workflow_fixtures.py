#!/usr/bin/env python3
"""Copy the cases of PATworks' MATLAB tests of the model-selection workflows
into one JSON fixture.

    python3 -I tools/extract_workflow_fixtures.py /path/to/patworks

PATworks has no JSON oracle for parameterGrid, stepGrid, gridSearch,
nestedValidate, permutationTest or randomizationTest: their expectations are
written into the MATLAB tests. This script transcribes the cases the port can
run (inputs, options, expected values, tolerances, error identifiers) and
pins each to its source: every case lists MATLAB lines that must occur
verbatim in the test file after the test's `function` line (the line numbers
are recorded), so an upstream change to a case stops the script instead of
leaving a stale fixture. Expected values are the tests' own expressions
evaluated here (`2/16`, `sqrt(2.5)`, `repelem(-10:2:10, ...)/4`, ...).
Row positions are 0-based in the fixture (PATworks' are 1-based).

Callbacks of the tests become named statistics that the runners implement
from the MATLAB lines quoted with them: "dot" is `X(:,1).'*y(:,1)`, "sse"
is `sum((X-y).^2)`, "meanAbs" is `mean(abs(truth-prediction))`,
"weightedRmse" is `sqrt(sum(w.*(truth-prediction).^2)/sum(w))`.

Sources in the PATworks repository (tests/):
  RandomizationTestTest.m        randomizationTest: enumeration, tails,
                                 absolute loss, groups, columns, random
                                 patterns, errors
  PermutationExpansionTest.m     permutationTest: supplied row orders, ties,
                                 blocks, groups, direction, crossValidate
                                 statistic, errors
  PipelineSearchTest.m           gridSearch and parameterGrid on regressionData
  ChemometricCVTest.m            pooled leave-one-out R2 in gridSearch
  PipelineScreeningTest.m        stepGrid: pruning, filter, equivalent
                                 Savitzky-Golay filters
  NestedSelectionExpansionTest.m nestedValidate: outer predictions, no
                                 leakage, inner rows, groups, search result
Not transcribed: cases that need parallel pools, MATLAB's randn, class
labels (classifiers, stratified inner designs), Metadata, multiresponse Y,
plots and inspectors.

Writes crates/patworks-core/tests/fixtures/workflows_patworks.json, read by
crates/patworks-core/tests/workflows_reference.rs and tools/check_workflows.mjs.
"""
import json
import math
import pathlib
import subprocess
import sys

import numpy as np


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if f"function {test}(" in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}

    def helper(self, *snippets):
        """Lines of the file's local functions (data builders, callbacks)."""
        found = []
        for snippet in snippets:
            hits = [k for k, line in enumerate(self.lines) if snippet in line]
            if not hits:
                sys.exit(f"{self.name}: helper line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "lines": found, "matlab": list(snippets)}


def clean(value):
    if isinstance(value, float) and math.isnan(value):
        return None
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (np.floating, np.integer)):
        return clean(value.item())
    return value


def randomization_cases(root):
    src = Source(root, "RandomizationTestTest.m")
    cases = []
    four = {"y": [0, 0, 0, 0], "a": [0, 0, 0, 0], "b": np.sqrt([1, 2, 3, 4]).tolist()}
    cases.append({
        "name": "enumeratesEverySignPatternForFewUnits",
        "source": src.pin("enumeratesEverySignPatternForFewUnits",
                          "predictionB = sqrt([1; 2; 3; 4]);",
                          "testCase.verifyTrue(R.Exact);",
                          "testCase.verifyEqual(R.NumUnits, 4);",
                          "testCase.verifyEqual(R.NumPermutations, 16);",
                          "testCase.verifyEqual(R.Difference, 2.5, AbsTol=1e-12);",
                          "testCase.verifyEqual(R.ScoreB, sqrt(2.5), AbsTol=1e-12);",
                          "testCase.verifyEqual(R.PValue, 2/16, AbsTol=1e-12);",
                          "expectedNull = repelem(-10:2:10, [1 1 1 2 2 2 2 2 1 1 1]).' / 4;"),
        **four, "options": {},
        "expect": {"exact": True, "numUnits": 4, "numSamples": 4, "numPermutations": 16,
                   "difference": 2.5, "scoreA": 0.0, "scoreB": math.sqrt(2.5), "pValue": 2 / 16,
                   "sortedNull": (np.repeat(np.arange(-10, 11, 2), [1, 1, 1, 2, 2, 2, 2, 2, 1, 1, 1]) / 4).tolist()},
        "absTol": 1e-12,
    })
    tails = src.pin("tailsCountOneSideOnly",
                    'worse = patworks.metrics.randomizationTest(y, predictionA, predictionB, Tail="right");',
                    'better = patworks.metrics.randomizationTest(y, predictionA, predictionB, Tail="left");',
                    'swapped = patworks.metrics.randomizationTest(y, predictionB, predictionA, Tail="left");',
                    "testCase.verifyEqual(worse.PValue, 1/16, AbsTol=1e-12);",
                    "testCase.verifyEqual(better.PValue, 1, AbsTol=1e-12);",
                    "testCase.verifyEqual(swapped.PValue, 1/16, AbsTol=1e-12);",
                    "testCase.verifyEqual(swapped.Difference, -2.5, AbsTol=1e-12);")
    cases.append({"name": "tailsRight", "source": tails, **four, "options": {"tail": "right"}, "expect": {"pValue": 1 / 16}, "absTol": 1e-12})
    cases.append({"name": "tailsLeft", "source": tails, **four, "options": {"tail": "left"}, "expect": {"pValue": 1.0}, "absTol": 1e-12})
    cases.append({"name": "tailsSwapped", "source": tails, "y": four["y"], "a": four["b"], "b": four["a"],
                  "options": {"tail": "left"}, "expect": {"pValue": 1 / 16, "difference": -2.5}, "absTol": 1e-12})
    cases.append({
        "name": "absoluteLossComparesMeanAbsoluteErrors",
        "source": src.pin("absoluteLossComparesMeanAbsoluteErrors",
                          'R = patworks.metrics.randomizationTest(y, zeros(4, 1), [1; -2; 3; -4], Loss="absolute");',
                          "testCase.verifyEqual(R.ScoreB, 2.5, AbsTol=1e-12);",
                          "testCase.verifyEqual(R.Difference, 2.5, AbsTol=1e-12);",
                          "testCase.verifyEqual(R.PValue, 2/16, AbsTol=1e-12);"),
        "y": [0, 0, 0, 0], "a": [0, 0, 0, 0], "b": [1, -2, 3, -4], "options": {"loss": "absolute"},
        "expect": {"scoreB": 2.5, "difference": 2.5, "pValue": 2 / 16}, "absTol": 1e-12,
    })
    groups = src.pin("groupsFlipReplicatesTogether",
                     "predictionB = sqrt([1; 1; 2; 2; 3; 3]);",
                     'specimen = ["a"; "a"; "b"; "b"; "c"; "c"];',
                     "numeric = patworks.metrics.randomizationTest(y, predictionA, predictionB, Groups=[7 7 2 2 5 5]);",
                     "testCase.verifyEqual(independent.PValue, 2/64, AbsTol=1e-12);",
                     "testCase.verifyEqual(grouped.NumUnits, 3);",
                     "testCase.verifyEqual(grouped.PValue, 2/8, AbsTol=1e-12);",
                     "testCase.verifyEqual(grouped.Difference, 2, AbsTol=1e-12);",
                     "testCase.verifyEqual(numeric.PValue, 2/8, AbsTol=1e-12);")
    six = {"y": [0] * 6, "a": [0] * 6, "b": np.sqrt([1, 1, 2, 2, 3, 3]).tolist()}
    cases.append({"name": "groupsIndependent", "source": groups, **six, "options": {}, "expect": {"pValue": 2 / 64}, "absTol": 1e-12})
    cases.append({"name": "groupsSpecimens", "source": groups, **six, "options": {"groups": ["a", "a", "b", "b", "c", "c"]},
                  "expect": {"numUnits": 3, "pValue": 2 / 8, "difference": 2.0}, "absTol": 1e-12})
    cases.append({"name": "groupsNumeric", "source": groups, **six, "options": {"groups": [7, 7, 2, 2, 5, 5]},
                  "expect": {"pValue": 2 / 8}, "absTol": 1e-12})
    same = src.pin("identicalPredictionsGiveNoEvidence",
                   "prediction = y + [0.1; -0.2; 0.3; 0; -0.1];",
                   'for tail = ["both", "left", "right"]',
                   "testCase.verifyEqual(R.PValue, 1);",
                   "testCase.verifyEqual(R.Difference, 0);")
    y5 = [1.0, 2.0, 3.0, 4.0, 5.0]
    p5 = (np.array(y5) + [0.1, -0.2, 0.3, 0, -0.1]).tolist()
    for tail in ["both", "left", "right"]:
        cases.append({"name": f"identicalPredictions_{tail}", "source": same, "y": y5, "a": p5, "b": p5,
                      "options": {"tail": tail}, "expect": {"pValue": 1.0, "difference": 0.0}, "absTol": 0.0})
    columns = src.pin("testsEachResponseColumn",
                      "predictionB = [sqrt([1; 2; 3; 4]), zeros(4, 1)];",
                      "asRows = patworks.metrics.randomizationTest(zeros(1, 4), zeros(1, 4), sqrt(1:4));",
                      "testCase.verifyEqual(R.PValue, [2/16, 1], AbsTol=1e-12);",
                      "testCase.verifySize(R.Null, [16 2]);",
                      "testCase.verifyEqual(asRows.PValue, 2/16, AbsTol=1e-12);",
                      "testCase.verifyEqual(asRows.NumSamples, 4);")
    b2 = np.column_stack([np.sqrt([1, 2, 3, 4]), np.zeros(4)])
    cases.append({"name": "testsEachResponseColumn", "source": columns, "y": np.zeros((4, 2)).tolist(),
                  "a": np.zeros((4, 2)).tolist(), "b": b2.tolist(), "options": {},
                  "expect": {"pValue": [2 / 16, 1.0], "nullSize": [16, 2]}, "absTol": 1e-12})
    cases.append({"name": "rowVectorsAreColumns", "source": columns, "y": [[0, 0, 0, 0]], "a": [[0, 0, 0, 0]],
                  "b": [np.sqrt([1, 2, 3, 4]).tolist()], "options": {},
                  "expect": {"pValue": 2 / 16, "numSamples": 4}, "absTol": 1e-12})
    rand = src.pin("randomPatternsForManyUnits",
                   "R = patworks.metrics.randomizationTest(y, zeros(30, 1), ones(30, 1));",
                   "Seed=7, NumPermutations=499);",
                   "testCase.verifyFalse(R.Exact);",
                   "testCase.verifyEqual(R.NumPermutations, 1999);",
                   "testCase.verifySize(R.Null, [1999 1]);",
                   "testCase.verifyEqual(R.PValue, 1/2000, AbsTol=1e-15);",
                   "testCase.verifyEqual(again.Null, R.Null);",
                   "testCase.verifyEqual(other.PValue, 1/500, AbsTol=1e-15);",
                   "testCase.verifyEqual(mean(R.Null), 0, AbsTol=0.02);",
                   "testCase.verifyEqual(var(R.Null), 1/30, RelTol=0.15);")
    cases.append({"name": "randomPatternsForManyUnits", "source": rand, "y": [0] * 30, "a": [0] * 30, "b": [1] * 30,
                  "options": {}, "expect": {"exact": False, "numPermutations": 1999, "nullSize": [1999, 1],
                                            "pValue": 1 / 2000, "nullMean": [0.0, 0.02], "nullVarRel": [1 / 30, 0.15],
                                            "repeatable": True}, "absTol": 1e-15})
    cases.append({"name": "randomPatternsSeed7", "source": rand, "y": [0] * 30, "a": [0] * 30, "b": [1] * 30,
                  "options": {"seed": 7, "numPermutations": 499}, "expect": {"pValue": 1 / 500}, "absTol": 1e-15})
    rejects = src.pin("rejectsInconsistentInputs",
                      "testCase.verifyError(@() patworks.metrics.randomizationTest(y, zeros(4, 1), zeros(3, 1)), ...",
                      "testCase.verifyError(@() patworks.metrics.randomizationTest(y, y, y, Groups=[1 2 3]), ...",
                      "testCase.verifyError(@() patworks.metrics.randomizationTest(y, y, y, Groups=[1 NaN 2 2]), ...",
                      "testCase.verifyError(@() patworks.metrics.randomizationTest(y, y, y, Groups=ones(4, 1)), ...",
                      "'patworks:metrics:RandomizationSize');",
                      "'patworks:metrics:RandomizationGroups');",
                      "'patworks:metrics:RandomizationUnits');")
    z = [0, 0, 0, 0]
    cases += [
        {"name": "rejectsSize", "source": rejects, "y": z, "a": z, "b": [0, 0, 0], "options": {}, "error": "patworks:metrics:RandomizationSize"},
        {"name": "rejectsGroupCount", "source": rejects, "y": z, "a": z, "b": z, "options": {"groups": [1, 2, 3]}, "error": "patworks:metrics:RandomizationGroups"},
        {"name": "rejectsMissingGroup", "source": rejects, "y": z, "a": z, "b": z, "options": {"groups": [1, None, 2, 2]}, "error": "patworks:metrics:RandomizationGroups"},
        {"name": "rejectsOneUnit", "source": rejects, "y": z, "a": z, "b": z, "options": {"groups": [1, 1, 1, 1]}, "error": "patworks:metrics:RandomizationUnits"},
    ]
    return cases


def permutation_cases(root):
    src = Source(root, "PermutationExpansionTest.m")
    dot = src.helper("value = X(:,1).'*y(:,1);")
    cases = []

    def case(name, source, statistic, x, permutations, expect=None, error=None, **options):
        out = {"name": name, "source": source, "helper": dot, "statistic": statistic, "x": x, "y": x,
               "permutations": None if permutations is None else (np.array(permutations).T - 1).tolist(),
               "options": options}
        if error:
            out["error"] = error
        else:
            out["expect"] = expect
        cases.append(out)

    case("empiricalPValueIncludesObservedStatistic",
         src.pin("empiricalPValueIncludesObservedStatistic",
                 "Permutations=[2 3;1 2;3 1],Direction=\"maximize\");",
                 "testCase.verifyEqual(result.ObservedStatistic,14);",
                 "testCase.verifyEqual(result.NullStatistics,[13;10]);",
                 "testCase.verifyEqual(result.PValue,1/3,AbsTol=1e-15);"),
         "dot", [1, 2, 3], [[2, 3], [1, 2], [3, 1]],
         {"observed": 14.0, "null": [13.0, 10.0], "pValue": 1 / 3}, direction="maximize")
    case("tiesCountAsAtLeastAsExtreme",
         src.pin("tiesCountAsAtLeastAsExtreme",
                 "Permutations=[1 2 3;2 1 2;3 3 1],Direction=\"maximize\");",
                 "testCase.verifyEqual(result.PValue,.5,AbsTol=1e-15);"),
         "dot", [1, 2, 3], [[1, 2, 3], [2, 1, 2], [3, 3, 1]], {"pValue": 0.5}, direction="maximize")
    case("smallerLossIsTheCorrectTail",
         src.pin("smallerLossIsTheCorrectTail",
                 "@(X,y) sum((X-y).^2),(1:3).',(1:3).', ...",
                 "Permutations=[2 3;1 2;3 1],Direction=\"minimize\");",
                 "testCase.verifyEqual(result.PValue,1/3,AbsTol=1e-15);"),
         "sse", [1, 2, 3], [[2, 3], [1, 2], [3, 1]], {"pValue": 1 / 3}, direction="minimize")
    blocks = src.pin("blockedPermutationsCannotCrossExchangeabilitySets",
                     "blocks = [1;1;2;2];",
                     "ExchangeabilityBlocks=blocks,Permutations=[2;1;4;3],ReturnPermutations=true, ...",
                     "testCase.verifyEqual(blocks(result.Permutations),blocks);",
                     "@dotScore,(1:4).',(1:4).',ExchangeabilityBlocks=blocks, ...",
                     "Permutations=[3;2;1;4]),'patworks:modelSelection:PermutationExchangeability');")
    case("blocksKeepRowsInTheirSet", blocks, "dot", [1, 2, 3, 4], [[2], [1], [4], [3]],
         {"permutations": [[1, 0, 3, 2]]}, direction="maximize", exchangeabilityBlocks=[1, 1, 2, 2], returnPermutations=True)
    case("blocksRefuseACrossingOrder", blocks, "dot", [1, 2, 3, 4], [[3], [2], [1], [4]],
         error="patworks:modelSelection:PermutationExchangeability", direction="maximize", exchangeabilityBlocks=[1, 1, 2, 2])
    whole = src.pin("wholeGroupsMoveWithoutBreakingTheirRowOrder",
                    "Groups=[1;1;2;2],Permutations=[3;4;1;2],ReturnPermutations=true, ...",
                    "testCase.verifyEqual(result.Permutations,[3;4;1;2]);",
                    "Permutations=[3;2;1;4]),'patworks:modelSelection:PermutationExchangeability');")
    case("groupsMoveWhole", whole, "dot", [1, 2, 3, 4], [[3], [4], [1], [2]],
         {"permutations": [[2, 3, 0, 1]]}, direction="maximize", groups=[1, 1, 2, 2], returnPermutations=True)
    case("groupsRefuseABrokenGroup", whole, "dot", [1, 2, 3, 4], [[3], [2], [1], [4]],
         error="patworks:modelSelection:PermutationExchangeability", direction="maximize", groups=[1, 1, 2, 2])
    case("rerunsTheCompleteWorkflowForEveryPermutation",
         src.pin("rerunsTheCompleteWorkflowForEveryPermutation",
                 "NumPermutations=4,Seed=17,NJobs=1,Direction=\"maximize\");",
                 "testCase.verifyEqual(calls(),5);",
                 "testCase.verifyEqual(result.NumEvaluations,5);"),
         "dot", [1, 2, 3, 4, 5], None, {"numEvaluations": 5, "calls": 5},
         direction="maximize", numPermutations=4, seed=17)
    case("repeatedSeedGivesTheSameNull",
         src.pin("repeatedSeedAndCallerStreamArePreserved",
                 "(1:7).',(1:7).',NumPermutations=5,Seed=19,Direction=\"maximize\");",
                 "testCase.verifyEqual(second.NullStatistics,first.NullStatistics);"),
         "dot", [1, 2, 3, 4, 5, 6, 7], None, {"repeatable": True}, direction="maximize", numPermutations=5, seed=19)
    auto = src.pin("autoDirectionFollowsTheReturnedScoring",
                   "loss = @(X,y) struct('Score',sum((X-y).^2),'Scoring',\"rmse\");",
                   "gain = @(X,y) struct('Score',dotScore(X,y),'Scoring',\"r2\");",
                   "low = patworks.modelSelection.permutationTest(loss,X,X,Permutations=[2;1;4;3]);",
                   "testCase.verifyEqual(low.Direction,\"minimize\");",
                   "testCase.verifyEqual(low.Scoring,\"rmse\");",
                   "testCase.verifyEqual(low.ObservedStatistic,0);",
                   "testCase.verifyEqual(low.PValue,.5,AbsTol=1e-15);",
                   "testCase.verifyEqual(high.Direction,\"maximize\");",
                   "testCase.verifyEqual(high.PValue,.5,AbsTol=1e-15);")
    case("autoDirectionFromRmse", auto, "sseAsRmse", [1, 2, 3, 4], [[2], [1], [4], [3]],
         {"direction": "minimize", "scoring": "rmse", "observed": 0.0, "pValue": 0.5})
    case("autoDirectionFromR2", auto, "dotAsR2", [1, 2, 3, 4], [[2], [1], [4], [3]],
         {"direction": "maximize", "pValue": 0.5})
    named = src.pin("autoDirectionNeedsANamedMetric",
                    "@dotScore,(1:3).',(1:3).',Permutations=[2;1;3]), ...",
                    "'patworks:modelSelection:MissingDirection');",
                    "testCase.verifyEqual(explicit.Scoring,\"\");")
    case("autoDirectionNeedsANamedMetric", named, "dot", [1, 2, 3], [[2], [1], [3]],
         error="patworks:modelSelection:MissingDirection")
    case("explicitDirectionReportsNoScoring", named, "dot", [1, 2, 3], [[2, 3], [1, 2], [3, 1]],
         {"scoring": ""}, direction="maximize")
    malformed = src.pin("rejectsMalformedPermutationsAndUnequalGroups",
                        "@dotScore,(1:3).',(1:3).',Permutations=[1;1;3]), ...",
                        "'patworks:modelSelection:PermutationIndices');",
                        "@dotScore,(1:3).',(1:3).',Groups=[1;1;2],NumPermutations=2), ...",
                        "'patworks:modelSelection:PermutationExchangeability');")
    case("rejectsARepeatedRow", malformed, "dot", [1, 2, 3], [[1], [1], [3]],
         error="patworks:modelSelection:PermutationIndices", direction="maximize")
    case("rejectsUnequalGroups", malformed, "dot", [1, 2, 3], None,
         error="patworks:modelSelection:PermutationExchangeability", direction="maximize", groups=[1, 1, 2], numPermutations=2)

    # crossValidate of PLS(1) as the statistic: the test checks the p-value
    # formula and the direction; the null values themselves are in the
    # independent reference (tools/make_workflow_reference.py).
    t = np.arange(1, 13)
    X = np.column_stack([t, np.sin(t)])
    cases.append({
        "name": "crossValidateResultGivesRmsecvDirection",
        "source": src.pin("crossValidateResultGivesRmsecvDirection",
                          "X = [(1:12).',sin(1:12).'];",
                          "y = X(:,1)+0.1*cos(1:12).';",
                          "folds = mod((0:11).',3)+1;",
                          "patworks.regression.PLS(NumComponents=1),X,y,FoldIDs=folds,NJobs=1);",
                          "NumPermutations=4,Seed=3,NJobs=1);",
                          "testCase.verifyEqual(result.Direction,\"minimize\");",
                          "testCase.verifyEqual(result.Scoring,\"rmse\");"),
        "statistic": "crossValidatePls", "X": X.tolist(), "y": (t + 0.1 * np.cos(t)).tolist(),
        "foldIds": (np.arange(12) % 3).tolist(), "components": 1, "permutations": None,
        "options": {"numPermutations": 4, "seed": 3},
        "expect": {"direction": "minimize", "scoring": "rmse", "pValueFormula": True},
    })
    return cases


def grid_search_cases(root):
    src = Source(root, "PipelineSearchTest.m")
    cv = Source(root, "ChemometricCVTest.m")
    data = src.helper("x = (-5.5:5.5).';", "X = [x sin((1:12).')];", "y = 2*X(:,1)+4*X(:,2)+3;", "folds = repmat((1:3).',4,1);",
                      "patworks.preprocessing.StandardScaler(WithStd=false), ...",
                      "NumComponents=settings.Components,Scale=false)});")
    x = np.arange(-5.5, 6, 1.0)
    X = np.column_stack([x, np.sin(np.arange(1, 13))])
    y = 2 * X[:, 0] + 4 * X[:, 1] + 3
    cases = [
        {"name": "gridFindsRecoverableModelAndRefitsOnAllCalibrationRows",
         "source": src.pin("gridFindsRecoverableModelAndRefitsOnAllCalibrationRows",
                           "candidates = struct('Components',{1,2});",
                           "testCase.verifyEqual(result.BestIndex,2);",
                           "testCase.verifyLessThan(result.BestScore,1e-10);",
                           "testCase.verifyEqual(result.Direction,\"minimize\");",
                           "testCase.verifyGreaterThan(result.Results.MeanScore(1), ...",
                           "testCase.verifyEqual(result.BestEstimator.predict(X),y,AbsTol=1e-10);"),
         "components": [1, 2], "options": {},
         "expect": {"bestIndex": 1, "bestScoreBelow": 1e-10, "direction": "minimize", "meanScoreDecreases": True,
                    "refitPredictsWithin": 1e-10}},
        {"name": "tiedCandidatesKeepInputOrder",
         "source": src.pin("tiedCandidatesKeepInputOrderAndConstructFreshValues",
                           "candidates = struct('Components',{2,2});",
                           "testCase.verifyEqual(result.BestIndex,1);",
                           "testCase.verifyEqual(result.Results.Rank,[1;2]);",
                           "result.Results.MeanScore(2),AbsTol=0);"),
         "components": [2, 2], "options": {}, "expect": {"bestIndex": 0, "ranks": [1, 2], "equalMeanScores": True}},
        {"name": "noRefitLeavesBestEstimatorEmpty",
         "source": src.pin("noRefitLeavesBestEstimatorEmpty",
                           "factory,struct('Components',2),X,y,FoldIDs=folds,Refit=false,NJobs=1);",
                           "testCase.verifyEmpty(result.BestEstimator);"),
         "components": [2], "options": {"refit": False}, "expect": {"noEstimator": True}},
        {"name": "recordsCandidateErrorsWithoutHidingSuccessfulResults",
         "source": src.pin("recordsCandidateErrorsWithoutHidingSuccessfulResults",
                           "candidates = struct('Components',{-1,2});",
                           "testCase.verifyEqual(result.BestIndex,2);",
                           "testCase.verifyEqual(result.Results.Status,[\"failed\";\"passed\"]);",
                           "testCase.verifyTrue(isnan(result.Results.MeanScore(1)));",
                           "testCase.verifyTrue(isinf(result.Results.Rank(1)));",
                           "testCase.verifyEqual(result.Results.Rank(2),1);"),
         "components": [-1, 2], "options": {},
         "expect": {"bestIndex": 1, "status": ["failed", "passed"], "failedMeanScoreNaN": True, "ranks": [None, 1]}},
        {"name": "strictCandidateErrorsStopImmediately",
         "source": src.pin("strictCandidateErrorsStopImmediately",
                           "FoldIDs=folds,ErrorAction='error'), ...",
                           "'patworks:test:CandidateFailure');",
                           "'patworks:modelSelection:NoSuccessfulCandidates');"),
         "components": [-1], "options": {"errorAction": "error"}, "error": "candidateFailure",
         "errorRecorded": "patworks:modelSelection:NoSuccessfulCandidates"},
        {"name": "callbacksRequireExplicitDirectionBeforeConstruction",
         "source": src.pin("callbacksRequireExplicitDirectionBeforeConstruction",
                           "Scoring=@(truth,prediction) sum(abs(truth-prediction))), ...",
                           "'patworks:modelSelection:MissingDirection');",
                           "testCase.verifyEqual(countCalls(),0);"),
         "components": [2], "options": {"scoring": "sumAbs"}, "error": "patworks:modelSelection:MissingDirection",
         "factoryCalls": 0},
        {"name": "customCallbackRanksByMeanAbsoluteError",
         "source": src.pin("customCallbackAndNamedR2UseSpecifiedRanking",
                           "Scoring=@(truth,prediction) mean(abs(truth-prediction)), ...",
                           "Direction='minimize',Refit=false);",
                           "testCase.verifyEqual(callback.BestIndex,2);"),
         "components": [1, 2], "options": {"scoring": "meanAbs", "direction": "minimize", "refit": False},
         "expect": {"bestIndex": 1}},
        {"name": "namedR2Maximizes",
         "source": src.pin("customCallbackAndNamedR2UseSpecifiedRanking",
                           "Scoring='r2',Refit=false);",
                           "testCase.verifyEqual(r2.BestIndex,2);",
                           "testCase.verifyEqual(r2.Direction,\"maximize\");",
                           "testCase.verifyEqual(r2.BestScore,1,AbsTol=1e-12);"),
         "components": [1, 2], "options": {"scoring": "r2", "refit": False},
         "expect": {"bestIndex": 1, "direction": "maximize", "bestScore": [1.0, 1e-12]}},
        {"name": "weightedFoldScoresMatchTheCallback",
         "source": src.pin("namedWeightsAndThreeArgumentCallbackMatchExplicitSplits",
                           "weights = (1:size(X,1)).';",
                           "scorer = @(truth,prediction,w) sqrt(sum(w.*(truth-prediction).^2)/sum(w));",
                           "testCase.verifyEqual(named.FoldScores,callback.FoldScores,AbsTol=1e-12);",
                           "testCase.verifyEqual(named.FoldScores(1),manual,AbsTol=1e-12);"),
         "components": [1], "options": {"scoring": "rmse", "weights": list(range(1, 13))},
         "expect": {"foldScoresEqualCallback": "weightedRmse", "absTol": 1e-12}},
    ]
    loo = {"name": "pooledLOOR2AndGridSearchUseAllPredictions",
           "source": cv.pin("pooledLOOR2AndGridSearchUseAllPredictions",
                            "x = (1:8)'; y = 3*x+2;",
                            "s = patworks.modelSelection.makeSplits(8,Method=\"loo\");",
                            "Scoring=\"r2\",Aggregation=\"pooled\",NJobs=1);",
                            "tc.verifyTrue(all(isnan(cv.FoldScores)));",
                            "tc.verifyEqual(cv.Score,1,AbsTol=1e-12);",
                            "tc.verifyTrue(isnan(grid.Results.MeanScore));",
                            "tc.verifyEqual(grid.BestScore,cv.Score);"),
           "X": [[v] for v in range(1, 9)], "y": [3 * v + 2 for v in range(1, 9)], "foldIds": list(range(8)),
           "components": 1, "options": {"scoring": "r2", "aggregation": "pooled"},
           "expect": {"foldScoresNaN": True, "score": [1.0, 1e-12], "meanScoreNaN": True}}
    grid = Source(root, "PipelineSearchTest.m").pin(
        "parameterGridEnumeratesMixedValueCombinations",
        "struct('Components',[1 2],'Method',[\"SNV\" \"EMSC\"]));",
        "testCase.verifyEqual([candidates.Components],[1 2 1 2]);",
        "testCase.verifyEqual([candidates.Method],[\"SNV\" \"SNV\" \"EMSC\" \"EMSC\"]);",
        "testCase.verifyEqual(patworks.modelSelection.parameterGrid(struct()),struct());",
        "struct('Components',[])),'patworks:modelSelection:InvalidGrid');")
    parameter_grid = [
        {"name": "mixedValues", "source": grid, "grid": {"Components": [1, 2], "Method": ["SNV", "EMSC"]},
         "expect": [{"Components": 1, "Method": "SNV"}, {"Components": 2, "Method": "SNV"},
                    {"Components": 1, "Method": "EMSC"}, {"Components": 2, "Method": "EMSC"}]},
        {"name": "emptyGridIsOneCandidate", "source": grid, "grid": {}, "expect": [{}]},
        {"name": "emptyFieldIsRefused", "source": grid, "grid": {"Components": []}, "error": "patworks:modelSelection:InvalidGrid"},
    ]
    return {"regressionData": {"source": data, "X": X.tolist(), "y": y.tolist(), "foldIds": (np.arange(12) % 3).tolist(),
                               "pipeline": "StandardScaler(WithStd=false), PLS(Scale=false)"},
            "cases": cases, "leaveOneOut": loo, "parameterGrid": parameter_grid}


def step_grid_cases(root):
    src = Source(root, "PipelineScreeningTest.m")
    prune = src.pin("stepGridPrunesInvalidSavGolCombosAndSupportsFilter",
                    "Window=1:2:9, PolyOrder=1:3, Derivative=0:3);",
                    "testCase.verifyEqual(numel(steps), 22);",
                    "Window=[5, 7], PolyOrder=[2, 3], Derivative=[1, 2], ...",
                    "Filter=@(p) p.Window > 5);",
                    "testCase.verifyEqual(numel(filtered), 3);   % (P=3,D=2) duplicates (P=2,D=2)",
                    "testCase.verifyTrue(all(cellfun(@(s) s.Window == 7, filtered)));")
    twins = src.pin("stepGridDropsOnlyIdenticalSavGolFilters",
                    "lowerOrder = max(d, 1) + mod(max(d, 1) - d, 2);   % smallest P >= max(d,1) with P - d even",
                    "Window=9, PolyOrder=[lowerOrder, lowerOrder + 1], Derivative=d);",
                    "testCase.verifyEqual(numel(pair), 1);",
                    "testCase.verifyEqual(pair{1}.PolyOrder, lowerOrder);",
                    "Window=9, PolyOrder=[2, 3], Derivative=1);",
                    "testCase.verifyEqual(numel(kept), 2);",
                    "Window=9, PolyOrder=3, Derivative=2);",
                    "testCase.verifyEqual(numel(alone), 1);",
                    "Window=9, PolyOrder=[2, 3], Derivative=2, PaddingMode=\"interp\");",
                    "testCase.verifyEqual(numel(interp), 2);")
    cases = [
        {"name": "prunesInvalidCombinations", "source": prune,
         "grid": {"Window": [1, 3, 5, 7, 9], "PolyOrder": [1, 2, 3], "Derivative": [0, 1, 2, 3]}, "expect": {"count": 22}},
        {"name": "filterKeepsWindowAbove5", "source": prune, "filter": "windowAbove5",
         "grid": {"Window": [5, 7], "PolyOrder": [2, 3], "Derivative": [1, 2]}, "expect": {"count": 3, "windows": [7]}},
    ]
    for d in range(3):
        lower = max(d, 1) + (max(d, 1) - d) % 2
        cases.append({"name": f"identicalPair_d{d}", "source": twins,
                      "grid": {"Window": 9, "PolyOrder": [lower, lower + 1], "Derivative": d},
                      "expect": {"count": 1, "polyOrders": [lower]}})
    cases += [
        {"name": "differentFiltersKept", "source": twins, "grid": {"Window": 9, "PolyOrder": [2, 3], "Derivative": 1}, "expect": {"count": 2}},
        {"name": "higherDegreeAlone", "source": twins, "grid": {"Window": 9, "PolyOrder": 3, "Derivative": 2}, "expect": {"count": 1}},
        {"name": "interpKeepsBoth", "source": twins, "grid": {"Window": 9, "PolyOrder": [2, 3], "Derivative": 2, "PaddingMode": "interp"}, "expect": {"count": 2}},
    ]
    return cases


def nested_cases(root):
    src = Source(root, "NestedSelectionExpansionTest.m")
    data = src.helper("t = (1:36).';", "X = cos(pi*(t-.5)*(1:6)/36);", "y = 1.5*X(:,1)-.3*X(:,2)+.01*X(:,6);",
                      "fold = mod(t-1,3)+1;",
                      "patworks.preprocessing.StandardScaler(WithStd=false), ...",
                      "result = patworks.modelSelection.gridSearch(factory,struct('K',{1,2,3}),X,y, ...",
                      "Splits=splits,Scoring=\"rmse\");")
    t = np.arange(1, 37)
    X = np.cos(np.pi * np.outer(t - 0.5, np.arange(1, 7)) / 36)
    y = 1.5 * X[:, 0] - 0.3 * X[:, 1] + 0.01 * X[:, 5]
    return {
        "data": {"source": data, "X": X.tolist(), "y": y.tolist(), "outerFoldIds": ((t - 1) % 3).tolist(),
                 "components": [1, 2, 3], "scoring": "rmse"},
        "cases": [
            {"name": "outerPredictionsComeFromTheirOwnSelectedFoldModels",
             "source": src.pin("outerPredictionsComeFromTheirOwnSelectedFoldModels",
                               "Splits=outer,NumInnerFolds=3);",
                               "testCase.verifyEqual(actual.SplitPredictions{1},expected,AbsTol=1e-12);",
                               "testCase.verifyEqual(actual.TestCounts,ones(size(X,1),1));",
                               "y,actual.OutOfFoldPredictions),AbsTol=1e-12);"),
             "expect": {"ownModels": 1e-12, "pooledIsRmse": 1e-12}},
            {"name": "perturbingOnlyOuterTestResponsesCannotChangeInnerChoice",
             "source": src.pin("perturbingOnlyOuterTestResponsesCannotChangeInnerChoice",
                               "altered(holdout.TestIndices) = 1e7+altered(holdout.TestIndices);",
                               "testCase.verifyEqual(second.Searches{1}.BestParameters,first.Searches{1}.BestParameters);",
                               "testCase.verifyEqual(second.SplitPredictions{1},first.SplitPredictions{1},AbsTol=1e-12);",
                               "testCase.verifyNotEqual(second.PooledScore,first.PooledScore);"),
             "expect": {"perturbBy": 1e7, "absTol": 1e-12}},
            {"name": "mapsInnerRowsBackToOriginalSamples",
             "source": src.pin("mapsInnerRowsBackToOriginalSamples",
                               "testCase.verifyEmpty(intersect(inner(1).TrainIndices,outer(1).TestIndices));",
                               "sort(outer(1).TrainIndices));"),
             "expect": {"innerWithinTraining": True}},
            {"name": "groupedOuterLeakageIsRejected",
             "source": src.pin("groupedOuterLeakageIsRejected",
                               "groups = repelem((1:12).',3);",
                               "'patworks:modelSelection:NestedGroupLeakage');"),
             "groups": np.repeat(np.arange(1, 13), 3).tolist(), "error": "patworks:modelSelection:NestedGroupLeakage"},
            {"name": "defaultInnerFoldsRespectGroups",
             "source": src.pin("defaultInnerFoldsRespectGroups",
                               "outer = patworks.modelSelection.makeSplits(36,Method=\"group\",Groups=groups,NumFolds=3);",
                               "testCase.verifyEmpty(intersect(groups(inner(1).TrainIndices),groups(inner(1).TestIndices)));"),
             "groups": np.repeat(np.arange(1, 13), 3).tolist(), "expect": {"innerKeepsGroups": True}},
            {"name": "requiresRefittedSearchResults",
             "source": src.pin("requiresRefittedSearchResults",
                               "@unrefittedSearch,X,y,Splits=outer(1)), ...",
                               "'patworks:modelSelection:NestedSearchResult');"),
             "error": "patworks:modelSelection:NestedSearchResult"},
            {"name": "contextContainsOnlyOuterTrainingRows",
             "source": src.pin("contextContainsOnlyOuterTrainingMetadata",
                               "testCase.verifyEqual(actual.Searches{1}.SeenIDs,(100+outer(1).TrainIndices));"),
             "expect": {"contextTrainRows": True}},
        ],
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    grid = grid_search_cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; NaN is null; row positions 0-based.",
        "randomizationTest": randomization_cases(root),
        "permutationTest": permutation_cases(root),
        "gridSearch": grid,
        "stepGrid": step_grid_cases(root),
        "nestedValidate": nested_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/workflows_patworks.json"
    target.write_text(json.dumps(clean(out), indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['randomizationTest'])} randomizationTest, "
          f"{len(out['permutationTest'])} permutationTest, {len(grid['cases']) + 1} gridSearch, "
          f"{len(grid['parameterGrid'])} parameterGrid, {len(out['stepGrid'])} stepGrid and "
          f"{len(out['nestedValidate']['cases'])} nestedValidate cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

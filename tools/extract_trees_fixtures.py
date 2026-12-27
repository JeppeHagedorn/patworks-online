#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of its random forests and its gradient boosting into one fixture.

    python3 -I tools/extract_trees_fixtures.py /path/to/patworks

PATworks has no table of numbers for its forests and its boosting of a response:
its tests (tests/TreeModelsTest.m, and one of the bins and two of boosting in
tests/AuditModelFixesTest.m) state data by formula or by a seed, the numbers
that follow from them, and properties. This script transcribes them. The
boosting of classes (tests/GradientBoostingClassifierTest.m) has numbers of its
own: PATworks made them with an independent program in NumPy, and they are read
from the test. Every case quotes MATLAB lines that must occur verbatim in the
test (their line numbers are recorded), so an upstream change stops the script
instead of leaving a stale fixture.

The data of treeData() start from rand() of mt19937ar with seed 7, which NumPy
gives bit for bit. Its noise, and all of classData(), come from MATLAB's randn,
which nothing here can draw: they are drawn with NumPy instead. What the tests
state of these data (which variable matters, limits of an error, what an
out-of-bag prediction is) does not hang on the draw.

Not transcribed: what only a MATLAB session has (value semantics, the state of
its random stream, workers) and several responses (a dataset here has one).

Writes crates/patworks-core/tests/fixtures/trees_patworks.json, read by
crates/patworks-core/tests/trees.rs and tools/check_trees.mjs.
"""
import json
import pathlib
import re
import subprocess
import sys

import numpy as np


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if test in line and "function" in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        end = next((k for k in range(start + 1, len(self.lines)) if self.lines[k].lstrip().startswith("function")), len(self.lines))
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, end) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}

    def matrix(self, test, name):
        """The numbers of `name = [...];` in a test, as rows."""
        text = "\n".join(self.lines)
        text = text[text.index(test):]
        body = re.search(rf"\b{name} = \[(.*?)\](?:\.')?;", text, re.S)[1]
        return [[float(v) for v in row.split()] for row in re.sub(r"\.\.\.|,", " ", body).split(";")]


def cases(root):
    src = Source(root, "TreeModelsTest.m")
    audit = Source(root, "AuditModelFixesTest.m")

    x = np.linspace(0, 1, 40)
    step_x = np.column_stack([x, np.arange(1, 41) % 2])
    step_y = 1.0 * (x < 0.3) + 5 * ((x >= 0.3) & (x < 0.7)) - 2 * (x >= 0.7)
    tree_data = src.pin("[X, y] = treeData()", 'stream = RandStream("mt19937ar", "Seed", 7);', "X = rand(stream, 80, 5);",
                        "y = 3 * (X(:, 2) > 0.5) + X(:, 4) + 0.05 * randn(stream, 80, 1);")
    stream = np.random.RandomState(7)
    X = stream.random_sample((5, 80)).T  # MATLAB fills the columns first
    y = 3 * (X[:, 1] > 0.5) + X[:, 3] + 0.05 * np.random.default_rng(7).standard_normal(80)
    class_data = src.pin("[X, labels] = classData()", "centres = [0 0 0; 3 0 1; 0 3 -1];", "X = [centres(1, :) + 0.4 * randn(stream, 20, 3); centres(2, :) + 0.4 * randn(stream, 20, 3); ...",
                         'labels = [repmat("a", 20, 1); repmat("b", 20, 1); repmat("c", 20, 1)];')
    noise = np.random.default_rng(8).standard_normal((60, 3))
    Xc = np.repeat(np.array([[0, 0, 0], [3, 0, 1], [0, 3, -1.0]]), 20, axis=0) + 0.4 * noise
    labels = ["a"] * 20 + ["b"] * 20 + ["c"] * 20
    quantiles = audit.pin("binPredictorsCutsAtQuantileRanks", "x = (1:100).';", "testCase.verifyEqual(cuts, 50.5);",
                          "testCase.verifyEqual(codes, uint16([ones(50, 1); 2*ones(50, 1)]));", "testCase.verifyEqual(quartiles, [25.5; 50.5; 75.5]);")
    return {
        "steps": {
            "name": "one tree finds the steps of a function",
            "source": src.pin("singleTreeFitsStepFunctionExactly", "x = linspace(0, 1, 40).';", "X = [x, mod((1:40).', 2)];",
                              "y = 1 * (x < 0.3) + 5 * (x >= 0.3 & x < 0.7) - 2 * (x >= 0.7);",
                              "model = fit(patworks.regression.RandomForest(NumTrees=1, Bootstrap=false, ...", 'NumPredictorsToSample="all", MinLeafSize=1, NJobs=1), X, y);',
                              "testCase.verifyEqual(model.predict(X), y);", "testCase.verifyEqual(nnz(tree.Variable), 2);", "testCase.verifyEqual(unique(tree.Variable(tree.Variable > 0)), 1);",
                              "testCase.verifyEqual(model.predict([0.1 0; 0.5 0; 0.9 0]), [1; 5; -2]);", "NumBins=Inf, NJobs=1), X, y);", "testCase.verifyEqual(exact.predict(X), y);"),
            "X": step_x.tolist(), "y": step_y.tolist(), "options": {"numTrees": 1, "bootstrap": False, "numPredictorsToSample": "all", "minLeafSize": 1},
            "alsoWith": {"numBins": None}, "new": [[0.1, 0], [0.5, 0], [0.9, 0]], "expect": {"new": [1, 5, -2], "splits": 2, "variable": 0},
        },
        "bins": {
            "name": "cuts stand at the ranks of the values", "source": quantiles, "X": [[v] for v in range(1, 101)],
            "expect": {"2": [50.5], "4": [25.5, 50.5, 75.5]},
        },
        "response": {
            "name": "drawn data with one step and one slope", "source": tree_data, "noise": "NumPy's, not MATLAB's randn", "X": X.tolist(), "y": y.tolist(),
            "outOfBag": src.pin("forestOutOfBagUsesOnlyTreesThatLeftTheRowOut", "model = fit(patworks.regression.RandomForest(NumTrees=25, NJobs=1, Seed=11), X, y);",
                                "testCase.verifyEqual(sum(double(model.InBag), 1), size(X, 1) * ones(1, 25));", "expected = sum(treeValues .* outOfBag, 2) ./ sum(outOfBag, 2);",
                                "testCase.verifyEqual(model.OOBPredictions, expected, AbsTol=1e-12);", "testCase.verifyEqual(model.OOBError, sqrt(mean((y(valid) - expected(valid)).^2)), AbsTol=1e-12);",
                                "testCase.verifyGreaterThan(model.OOBError, sqrt(mean((y - model.predict(X)).^2)));") | {"options": {"numTrees": 25, "seed": 11}, "tolerance": 1e-12},
            "seeds": src.pin("forestDependsOnSeedOnly", "RandomForest(NumTrees=10, NJobs=1, Seed=5), X, y);", "RandomForest(NumTrees=10, NJobs=1, Seed=6), X, y);",
                             "testCase.verifyEqual(second.predict(X), first.predict(X));", "testCase.verifyNotEqual(other.InBag, first.InBag);") | {"options": [{"numTrees": 10, "seed": 5}, {"numTrees": 10, "seed": 6}]},
            "importance": src.pin("forestImportanceFindsInformativeVariable", "model = fit(patworks.regression.RandomForest(NumTrees=40, NJobs=1, ...", "PermutationImportance=true), X, y);",
                                  "testCase.verifyEqual(impurityTop, 2);", "testCase.verifyEqual(permutationTop, 2);") | {"options": {"numTrees": 40, "permutationImportance": True}, "top": 1},
            "edges": src.pin("binnedThresholdsAreBinEdges", "model = fit(patworks.regression.RandomForest(NumTrees=5, NumBins=4, NJobs=1), X, y);", "testCase.verifySize(model.BinEdges, [3 size(X, 2)]);",
                             "testCase.verifyTrue(any(model.BinEdges(:, tree.Variable(s)) == tree.Threshold(s)));") | {"options": {"numTrees": 5, "numBins": 4}},
        },
        "classes": {
            "name": "three clouds", "source": class_data, "noise": "NumPy's, not MATLAB's randn", "X": Xc.tolist(), "labels": labels,
            "outOfBag": src.pin("classificationForestProbabilitiesAndOOB", "model = fit(patworks.classification.RandomForest(NumTrees=30, NJobs=1), X, labels);",
                                'testCase.verifyEqual(model.Classes, ["a"; "b"; "c"]);', "testCase.verifyEqual(sum(P, 2), ones(size(X, 1), 1), AbsTol=1e-12);", "testCase.verifyEqual(model.predict(X), labels);",
                                "testCase.verifyEqual(model.OOBProbabilities(valid, :), treeValues(valid, :) ./ counts(valid), AbsTol=1e-12);", "testCase.verifyLessThan(model.OOBError, 0.2);",
                                "entropy = fit(patworks.classification.RandomForest(NumTrees=10, ...", 'SplitCriterion="entropy", NJobs=1), X, labels);', "testCase.verifyEqual(entropy.predict(X), labels);")
            | {"options": [{"numTrees": 30}, {"numTrees": 10, "splitCriterion": "entropy"}], "tolerance": 1e-12, "errorBelow": 0.2},
        },
        "boosting": boosting(src, audit, X, y),
        "boostedClasses": boosted_classes(Source(root, "GradientBoostingClassifierTest.m")),
        "refused": [
            {"source": src.pin("valueSemanticsSpectralDataAndErrors", 'testCase.verifyError(@() patworks.regression.RandomForest(NumPredictorsToSample="half"), ...', "'patworks:regression:NumPredictorsToSample');"),
             "options": {"numPredictorsToSample": "half"}, "error": "patworks:regression:NumPredictorsToSample"},
        ],
    }


def stump(X, y):
    """bruteForceStump() of the test: the best single split over midpoints, the first of equals."""
    best, variable, threshold = np.inf, None, None
    sse = lambda v: float(np.sum((v - v.mean()) ** 2))
    for j in range(X.shape[1]):
        values = np.unique(X[:, j])
        for low, high in zip(values, values[1:]):
            cut = (low + high) / 2
            left = X[:, j] <= cut
            if sse(y[left]) + sse(y[~left]) < best - 1e-12:
                best, variable, threshold = sse(y[left]) + sse(y[~left]), j, cut
    left = X[:, variable] <= threshold
    return np.where(left, y[left].mean(), y[~left].mean()), variable, threshold


def boosting(src, audit, X, y):
    """Of a response, on the data of "response" where none are given."""
    said, variable, threshold = stump(X, y)
    pairs = np.tile([1.0, -1.0], 10)
    return {
        "stump": src.pin("gradientBoostingStumpIsBestSingleSplit", "model = fit(patworks.regression.GradientBoosting(NumTrees=1, LearningRate=1, ...", "MaxDepth=1, MinLeafSize=1), X, y);",
                         "[expected, variable, threshold] = bruteForceStump(X, y);", "testCase.verifyEqual(model.predict(X), expected, AbsTol=1e-12);", "testCase.verifyEqual(model.InitialPrediction, mean(y), AbsTol=1e-12);")
        | {"rule": src.pin("bruteForceStump(X, y)", "cut = (values(k) + values(k + 1)) / 2;", "sse = sum((y(left) - mean(y(left))).^2) + sum((y(~left) - mean(y(~left))).^2);", "if sse < best - 1e-12"),
           "options": {"numTrees": 1, "learningRate": 1, "maxDepth": 1, "minLeafSize": 1}, "tolerance": 1e-12,
           "expect": {"predicted": said.tolist(), "variable": variable, "threshold": threshold, "initialPrediction": float(y.mean())}},
        "stages": src.pin("gradientBoostingReducesLossAndStopsEarly", "model = fit(patworks.regression.GradientBoosting(NumTrees=60, LearningRate=0.2, ...", "MaxDepth=2, Subsample=0.8, Seed=4), X, y);",
                          "testCase.verifyEqual(model.NumTreesFitted, 60);", "testCase.verifyLessThan(model.TrainLoss(end), model.TrainLoss(1));", "testCase.verifyEqual(stages(:, end), model.predict(X), AbsTol=1e-12);",
                          "testCase.verifyEqual(again.predict(X), model.predict(X));") | {"options": {"numTrees": 60, "learningRate": 0.2, "maxDepth": 2, "subsample": 0.8, "seed": 4}, "tolerance": 1e-12},
        "stopped": src.pin("gradientBoostingReducesLossAndStopsEarly", "stopped = fit(patworks.regression.GradientBoosting(NumTrees=500, LearningRate=0.5, ...", "MaxDepth=3, ValidationFraction=0.25, NumIterationsNoChange=5), X, y);",
                           "testCase.verifyLessThan(stopped.NumTreesFitted, 500);", "testCase.verifyEqual(stopped.NumTreesFitted, best);", "testCase.verifyEqual(nnz(stopped.ValidationRows), round(0.25 * size(X, 1)));")
        | {"options": {"numTrees": 500, "learningRate": 0.5, "maxDepth": 3, "validationFraction": 0.25, "numIterationsNoChange": 5}, "held": 20},
        "keptTrees": audit.pin("boostingImportanceCountsOnlyTheKeptTrees", "x = repelem((1:10).', 2);", "y = repmat([1; -1], 10, 1);", "template = patworks.regression.GradientBoosting(NumTrees=10, LearningRate=0.5, ...",
                               "MaxDepth=32, ValidationFraction=0.25, NumIterationsNoChange=1, Seed=7);", "testCase.assertEqual(fitted.NumTreesFitted, 1);", "testCase.verifyNumElements(fitted.TrainLoss, 2);",
                               "between = sum((levelMean(xFit) - mean(yFit)).^2);", "testCase.verifyEqual(fitted.ImpurityImportance, between, AbsTol=1e-10);")
        | {"X": [[float(v)] for v in np.repeat(np.arange(1, 11), 2)], "y": pairs.tolist(), "tolerance": 1e-10,
           "options": {"numTrees": 10, "learningRate": 0.5, "maxDepth": 32, "validationFraction": 0.25, "numIterationsNoChange": 1, "seed": 7}},
        "score": audit.pin("scoreAcceptsARowOfResponses", "x = (1:4).';", "y = [0; 2; 4; 10];", "stump = fit(patworks.regression.GradientBoosting(NumTrees=1, LearningRate=1, ...", "testCase.verifyEqual(score(stump, x, y), 6/7, AbsTol=1e-12);")
        | {"X": [[1], [2], [3], [4]], "y": [0, 2, 4, 10], "options": {"numTrees": 1, "learningRate": 1, "maxDepth": 1}, "r2": 6 / 7, "tolerance": 1e-12},
    }


def boosted_classes(src):
    log, exp = np.log, np.exp
    softmax = lambda scores: exp(scores) / exp(scores).sum(axis=1, keepdims=True)
    # Four rows of "a", two of "b": the stump parts them.
    a, b, n, nu = 4, 2, 6, 0.5
    left, right = log(b / a) - nu * n / a, log(b / a) + nu * n / b
    two = np.array([[-left / 2, left / 2]] * a + [[-right / 2, right / 2]] * b)
    # Classes of 3, 4 and 5 rows: trees of depth 2 part them.
    prior = np.array([3, 4, 5]) / 12
    initial = log(prior) - log(prior).mean()
    own = np.repeat([0, 1, 2], [3, 4, 5])
    three = np.array([[initial[k] + nu * ((2 / 3) / prior[k] if i == k else -(2 / 3) / (1 - prior[k])) for k in range(3)] for i in own])
    t = np.arange(1, 61)
    codes = (t - 1) % 3 + 1
    overlapping = np.column_stack([(codes - 1) + 0.9 * np.sin(7 * t), np.cos(3 * t) + 0.5 * (codes == 3), np.sin(11 * t + 1)])
    names = np.array(["a", "b", "c"])
    few = codes[:30].copy()  # class "c" has two rows
    few[few == 3] = 2
    few[[4, 17]] = 3
    u = np.linspace(-0.25, 0.25, 12)
    separable = np.vstack([np.column_stack([-3 + u, 0.1 * u]), np.column_stack([3 + u, -0.1 * u]), np.column_stack([u, 3 + 0.1 * u])])
    pinned = {}
    for key, test, data, classes, options in [
        ("threeClasses", "pinnedThreeClassCaseMatchesIndependentPort", "threeClassCase()", ["a", "b", "c"], {"numTrees": 3, "learningRate": 0.5, "maxDepth": 2}),
        ("twoClasses", "pinnedTwoClassCaseUsesOneTreePerStage", "twoClassCase()", ["no", "yes"], {"numTrees": 3, "learningRate": 0.6, "maxDepth": 2}),
    ]:
        read = lambda name: src.matrix(f"function {test}", name)
        given = lambda name: src.matrix(f" = {data}\n", name)
        three_ = key == "threeClasses"
        pinned[key] = src.pin(test, f"model = fit(patworks.classification.GradientBoosting(NumTrees=3, LearningRate={options['learningRate']}, ...", "MaxDepth=2), X, labels);", "testCase.verifyEqual(P, expected, AbsTol=1e-10);",
                              "testCase.verifyEqual(model.predictProba(Xnew), expectedNew, AbsTol=1e-10);", "testCase.verifyEqual(model.TrainLoss, expectedLoss, AbsTol=1e-10);", "testCase.verifyEqual(model.ImpurityImportance, expectedImportance, AbsTol=1e-10);",
                              "testCase.verifySize(model.Trees, [3 3]);" if three_ else "testCase.verifySize(model.Trees, [3 1]);") | {
            "X": given("X"), "labels": [classes[int(k) - 1] for k in given("codes")[0]], "new": given("Xnew"), "classes": classes, "options": options, "tolerance": 1e-10,
            "expect": {"initialScores": read("expectedInitial")[0] if three_ else [0.42364893019360184, -0.42364893019360184], "probabilities": read("expected"), "new": read("expectedNew"), "trainLoss": read("expectedLoss")[0],
                       "impurityImportance": read("expectedImportance")[0], "treesAStage": 3 if three_ else 1} | ({"newScores": read("expectedScores")} if three_ else {}),
        }
    src.pin("pinnedTwoClassCaseUsesOneTreePerStage", "[0.42364893019360184, -0.42364893019360184], AbsTol=1e-10);")
    data_60 = src.pin("[X, labels, codes] = overlappingClasses(n)", "codes = mod(t - 1, 3) + 1;", "X = [(codes - 1) + 0.9 * sin(7 * t), cos(3 * t) + 0.5 * (codes == 3), sin(11 * t + 1)];")
    return {
        "closedForms": [
            src.pin("binaryStumpMatchesClosedForm", "a = 4;", "b = 2;", "nu = 0.5;", "X = (1:n).';", "logOddsLeft = log(b / a) - nu * n / a;", "logOddsRight = log(b / a) + nu * n / b;",
                    "testCase.verifyEqual(tree.Threshold(1), 4.5);", "testCase.verifyEqual(tree.Value(2:3), nu * [-n / a; n / b], AbsTol=1e-12);")
            | {"X": [[float(v)] for v in range(1, 7)], "labels": ["a"] * 4 + ["b"] * 2, "options": {"numTrees": 1, "learningRate": nu, "maxDepth": 1}, "tolerance": 1e-12,
               "expect": {"classes": ["a", "b"], "initialScores": [-log(b / a) / 2, log(b / a) / 2], "decision": two.tolist(), "probabilities": softmax(two).tolist(), "tree": {"variable": [0, -1, -1], "threshold": 4.5, "leaves": [-nu * n / a, nu * n / b]}}},
            src.pin("threeSeparableClassesMatchClosedForm", "sizes = [3 4 5];", "X = (1:12).';", "labels = 10 * classIndex;", "leafValue = (2 / 3) / prior(k);", "leafValue = -(2 / 3) / (1 - prior(k));", "scores(own, k) = initial(k) + nu * leafValue;",
                    "testCase.verifyEqual(model.decisionFunction(X), scores(classIndex, :), AbsTol=1e-12);", "testCase.verifySize(model.Trees, [1 3]);")
            | {"X": [[float(v)] for v in range(1, 13)], "labels": (10 * (own + 1)).tolist(), "options": {"numTrees": 1, "learningRate": nu, "maxDepth": 2}, "tolerance": 1e-12,
               "expect": {"classes": [10, 20, 30], "initialScores": initial.tolist(), "decision": three.tolist(), "probabilities": softmax(three).tolist()}},
        ],
        **pinned,
        "overlapping": data_60 | {"X": overlapping.tolist(), "labels": names[codes - 1].tolist()},
        "seeds": src.pin("sameSeedGivesSameModelAndGlobalStreamIsUntouched", "newModel = @(seed) patworks.classification.GradientBoosting(NumTrees=15, LearningRate=0.3, ...", "MaxDepth=2, Subsample=0.6, NumPredictorsToSample=2, Seed=seed);",
                         "testCase.verifyEqual(second.predictProba(X), first.predictProba(X));", "testCase.verifyNotEqual(other.predictProba(X), first.predictProba(X));")
        | {"options": {"numTrees": 15, "learningRate": 0.3, "maxDepth": 2, "subsample": 0.6, "numPredictorsToSample": 2}, "seeds": [4, 4, 5]},
        "missingClass": src.pin("classMissingFromSubsamplesIsHandled", "codes(codes == 3) = 2;", "codes([5 18]) = 3;", "model = fit(patworks.classification.GradientBoosting(NumTrees=30, LearningRate=0.5, ...", "MaxDepth=2, Subsample=0.5, Seed=11), X, labels);", "[10 18 2] / 30, AbsTol=1e-12);")
        | {"X": overlapping[:30].tolist(), "labels": names[few - 1].tolist(), "options": {"numTrees": 30, "learningRate": 0.5, "maxDepth": 2, "subsample": 0.5, "seed": 11}, "shares": [10 / 30, 18 / 30, 2 / 30], "tolerance": 1e-12},
        "stopped": src.pin("earlyStoppingKeepsTheBestStageAndItsTreesOnly", "patience = 5;", "LearningRate=0.5, MaxDepth=2, ValidationFraction=0.3, ...", "NumIterationsNoChange=patience, Seed=21);", "testCase.verifyLessThan(kept, 200 - patience);",
                           "testCase.verifyEqual(numel(model.ValidationLoss), kept + patience);", "testCase.verifyEqual(accumarray(codes(held), 1, [3 1]), [6; 6; 6]);", "short = fit(newModel(kept), X, labels);",
                           "testCase.verifyEqual(short.predictProba(X), model.predictProba(X), AbsTol=1e-12);")
        | {"options": {"numTrees": 200, "learningRate": 0.5, "maxDepth": 2, "validationFraction": 0.3, "numIterationsNoChange": 5, "seed": 21}, "heldOfAClass": 6, "tolerance": 1e-12},
        "limits": src.pin("valueSemanticsAndSpectralData", "configured = patworks.classification.GradientBoosting(NumTrees=4, ...", "NumPredictorsToSample=2, NumBins=Inf, MaxNumSplits=3, MinLeafSize=2);", "testCase.verifyLessThanOrEqual(nnz(tree.Variable), 3);",
                          "testCase.verifyGreaterThanOrEqual(min(tree.NumSamples), 2);") | {"rows": 30, "options": {"numTrees": 4, "numPredictorsToSample": 2, "numBins": None, "maxNumSplits": 3, "minLeafSize": 2}},
        "separable": src.pin("worksInPipelineAndCrossValidate", "pipeline = patworks.Pipeline({patworks.preprocessing.StandardScaler(), ...", "patworks.classification.GradientBoosting(NumTrees=5)});", "FoldIDs=repmat((1:3).', 12, 1), NJobs=1);",
                             "testCase.verifyEqual(result.OutOfFoldPredictions, y);", "testCase.verifyEqual(result.MeanScore, 1, AbsTol=1e-14);")
        | {"data": src.pin("[X, y] = separableClasses()", "t = linspace(-0.25, 0.25, 12).';", "X = [[-3 + t, 0.1 * t]; [3 + t, -0.1 * t]; [t, 3 + 0.1 * t]];"), "X": separable.tolist(), "labels": [-3] * 12 + [7] * 12 + [21] * 12, "options": {"numTrees": 5}, "foldIds": [1, 2, 3] * 12},
        "refused": [
            src.pin("errorsHaveIdentifiers", "testCase.verifyError(@() template.fit(X, repmat(\"a\", 30, 1)), ...", "'patworks:classification:TooFewClasses');") | {"rows": 30, "labels": ["a"] * 30, "options": {"numTrees": 3}, "error": "patworks:classification:TooFewClasses"},
            src.pin("errorsHaveIdentifiers", "tiny = patworks.classification.GradientBoosting(NumTrees=3, ValidationFraction=0.1);", "'patworks:classification:ValidationFraction');") | {"rows": 6, "options": {"numTrees": 3, "validationFraction": 0.1}, "error": "patworks:classification:ValidationFraction"},
        ],
        "refusedOptions": [
            src.pin("errorsHaveIdentifiers", 'patworks.classification.GradientBoosting(NumPredictorsToSample="half"), ...', "'patworks:classification:NumPredictorsToSample');") | {"options": {"numPredictorsToSample": "half"}},
            src.pin("errorsHaveIdentifiers", "patworks.classification.GradientBoosting(MaxDepth=1.5), ...", "'patworks:classification:NotInteger');") | {"options": {"maxDepth": 1.5}},
        ],
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "cases": cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/trees_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['cases'])} groups of cases; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

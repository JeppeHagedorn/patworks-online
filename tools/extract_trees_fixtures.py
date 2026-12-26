#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of its random forests and its gradient boosting into one fixture.

    python3 -I tools/extract_trees_fixtures.py /path/to/patworks

PATworks has no table of numbers for its forests and its boosting of a response:
its tests (tests/TreeModelsTest.m, and one of the bins and two of boosting in
tests/AuditModelFixesTest.m) state data by formula or by a seed, the numbers that
follow from them, and properties. This script transcribes them. Every case quotes MATLAB lines that
must occur verbatim in the test (their line numbers are recorded), so an
upstream change stops the script instead of leaving a stale fixture.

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

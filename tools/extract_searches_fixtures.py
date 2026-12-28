#!/usr/bin/env python3
"""Copy the cases of PATworks' MATLAB tests in which a search or a
cross-validation runs on a list of splits into one JSON fixture.

    python3 -I tools/extract_searches_fixtures.py /path/to/patworks

Each case names the MATLAB lines it was written from, which must occur
verbatim in the test file (their numbers are recorded): an upstream change to
one stops the script. Rows are 0-based in the fixture (PATworks' are 1-based).

Sources in the PATworks repository (tests/):
  PipelineSearchTest.m   a hold-out and overlapping test rows. The tests call
                         crossValidate, which gridSearch runs for each
                         candidate (evaluateCandidate.m): two components
                         recover the response, so the held-out predictions are
                         the references.
  PLSPathSearchTest.m    overlapping and partial splits of two responses,
                         given to plsPathSearch and to gridSearch: how often
                         each row is tested, and which rows each split tests.
                         One held-out row of two responses, whose score is the
                         mean of two absolute errors; a split without weight.
  ChemometricCVTest.m    leave-one-out by pooled R2, whose mean over the folds
                         is not defined; and groups cut by a design.
  ParallelSearchTest.m   PLS-DA with 1 to 3 components by the balanced
                         accuracy. Every third row is of the class and in the
                         fold of the same number, so no fold has learned the
                         class it is to predict: every score is 0.
  ClassificationMetricsTest.m  PLS-DA on iris by MCC, which is maximized.
  SVMFamilyTest.m        SVMDA over nu and the kernel scale, accuracy. (Its
                         data come from MATLAB's mrg32k3a: not transcribed.)
  CoreReviewFixesTest.m  a direction against the metric that "auto" chose;
                         nestedValidate scored by the metric of its search.
  NestedSelectionExpansionTest.m, ParallelNestedValidationTest.m
                         nestedValidate on one outer split, on the same split
                         twice, and on three with test rows of their own order,
                         some of them held out twice and others never; text
                         classes. (The second test's search returns an
                         estimator of the test suite: its rows and counts are
                         used here, not its numbers.)
  ChemometricCVTest.m, Release013SelectionTest.m  nestedValidate with inner
                         windows in time, of rows and of whole groups, where
                         the outer design lists its training rows in another
                         order than theirs.
  IntervalImputedAggregationTest.m  the interval searches on leave-one-out,
                         by pooled R2, and on folds given by name, which may
                         not cut a specimen.
  MultiIntervalSearchTest.m  the genetic search: the same twice, and within its
                         limits.
  AuditModelFixesTest.m  screenPLS on two repeats of three folds: least squares
                         on each training set, every held-out row counted.
  ParallelPathSearchTest.m  splits that overlap and leave rows out. (The test
                         gives them to plsPathSearch: its counts are used.)
  PairedModelComparisonTest.m  a nested validation and a cross-validation on
                         the same four splits, compared.

Writes crates/patworks-core/tests/fixtures/searches_patworks.json, read by
tools/check_searches.mjs.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np


def pin(root, name, start, *snippets):
    """The lines of tests/`name` that hold `snippets`, from the line with `start` on."""
    lines = (root / "tests" / name).read_text().splitlines()
    first = next((k for k, line in enumerate(lines) if start in line), None)
    if first is None:
        sys.exit(f"{name}: {start} not found")
    found = []
    for snippet in snippets:
        at = next((k for k in range(first, len(lines)) if snippet in lines[k]), None)
        if at is None:
            sys.exit(f"{name}, {start}: line not found: {snippet}")
        found.append(at + 1)
    return {"file": f"tests/{name}", "lines": found, "matlab": list(snippets)}


def splits(*pairs):
    """TrainIndices and TestIndices given as MATLAB's a:b, both ends counted from 1."""
    rows = lambda ends: list(range(ends[0] - 1, ends[1]))
    return [{"trainIndices": rows(train), "testIndices": rows(test)} for train, test in pairs]


def nested(root):
    """The tests of nestedValidate with a list of outer splits."""
    own, parallel, paired = "NestedSelectionExpansionTest.m", "ParallelNestedValidationTest.m", "PairedModelComparisonTest.m"
    t, r, x = np.arange(1, 37), np.arange(1, 25), np.arange(1, 17)
    X = np.cos(np.pi * np.outer(t - 0.5, np.arange(1, 7)) / 36)
    Xr = np.column_stack([r, np.sin(r / 3), np.cos(r / 4)])
    return {
        "data": {
            "source": pin(root, own, "function [X,y,outer] = data()", "t = (1:36).';", "X = cos(pi*(t-.5)*(1:6)/36);", "y = 1.5*X(:,1)-.3*X(:,2)+.01*X(:,6);", "fold = mod(t-1,3)+1;"),
            "X": X.tolist(), "y": (1.5 * X[:, 0] - 0.3 * X[:, 1] + 0.01 * X[:, 5]).tolist(), "folds": ((t - 1) % 3).tolist(), "components": [1, 2, 3],
        },
        "oneSplit": {
            "source": pin(root, own, "function perturbingOnlyOuterTestResponsesCannotChangeInnerChoice", "holdout = outer(1);", "altered(holdout.TestIndices) = 1e7+altered(holdout.TestIndices);",
                          "testCase.verifyEqual(second.Searches{1}.BestParameters,first.Searches{1}.BestParameters);", "testCase.verifyEqual(second.SplitPredictions{1},first.SplitPredictions{1},AbsTol=1e-12);"),
            "perturbBy": 1e7, "within": 1e-12,
        },
        "twice": {
            "source": pin(root, own, "function repeatedOuterCoverageIsExplicitRatherThanAveraged", "Splits=[outer(1) outer(1)]);", "testCase.verifyFalse(actual.IsPartition);", "testCase.verifyEmpty(actual.OutOfFoldPredictions);",
                          "[outer(1).TestIndices;outer(1).TestIndices]);"),
        },
        "partial": {
            "source": [
                pin(root, parallel, "function partialRepeatedCoverageKeepsOriginalInputOrder", "outer = struct('TrainIndices',{(9:24).',(13:24).',[1;3;4;6;7;(9:24).']}, ...", "'TestIndices',{(1:8).',(5:12).',[2;5;8]});", "weights = (1:24).';",
                    "testCase.verifyEqual(actual.PooledSampleIndices,[(1:8).';(5:12).';2;5;8]);", "testCase.verifyEmpty(actual.OutOfFoldPredictions);", "testCase.verifyFalse(actual.IsPartition);"),
                pin(root, parallel, "function [X,y,outer] = data()", "rows = (1:24).';", "X = [rows,sin(rows/3),cos(rows/4)];", "y = 2*X(:,2)-X(:,3);", "folds = repmat((1:3).',8,1);"),
            ],
            "X": Xr.tolist(), "y": (2 * Xr[:, 1] - Xr[:, 2]).tolist(), "weights": r.tolist(),
            "splits": [*splits(((9, 24), (1, 8)), ((13, 24), (5, 12))), {"trainIndices": [0, 2, 3, 5, 6, *range(8, 24)], "testIndices": [1, 4, 7]}],
            "pooledRows": [*range(8), *range(4, 12), 1, 4, 7],
        },
        "textClasses": {
            "source": pin(root, parallel, "function stringClassLabelsRemainStrings", 'labels = repmat(["a";"b"],12,1);', 'Splits=outer,NJobs=1,Scoring="accuracy");', "testCase.verifyClass(actual.PooledPredictions,'string');"),
            "classes": ["a", "b"] * 12, "folds": [0, 1, 2] * 8, "scoring": "accuracy",
        },
        "innerMetric": {
            "source": pin(root, "CoreReviewFixesTest.m", "function nestedOuterScoreFollowsTheInnerMetric", 'Scoring="mae", NJobs=1);', 'testCase.verifyEqual(string(nested.Scoring), "mae");', "mean(abs(nested.PooledTruth - nested.PooledPredictions)), AbsTol=1e-12);"),
            "scoring": "mae", "within": 1e-12,
        },
        "innerTime": {
            "source": pin(root, "ChemometricCVTest.m", "function innerTimePreservesChronologyWithReorderedOuterRowsAndGroups", "x=(1:20)'; groups=repelem((1:10)',2);",
                          "outer=struct('TrainIndices',[9:16 1:8]','TestIndices',(17:20)');", "inner=struct('Method',\"time\",'InitialTrainSize',6,'TestSize',4,'Gap',2,'NumFolds',2);",
                          "tc.verifyEqual(first.TrainIndices,(1:6)');", "tc.verifyEqual(first.TestIndices,(9:12)');"),
            "groups": np.repeat(np.arange(1, 11), 2).tolist(), "trainIndices": [*range(8, 16), *range(8)], "testIndices": [*range(16, 20)],
            "inner": {"method": "time", "initialTrainSize": 6, "testSize": 4, "gap": 2, "folds": 2}, "first": {"trainIndices": [*range(6)], "testIndices": [*range(8, 12)]},
        },
        "innerGroupsInTime": {
            "source": pin(root, "Release013SelectionTest.m", "function nestedBatchGapUsesOriginalCoordinates", "x=(1:19)'; groups=repelem((1:9)',[2;1;3;2;3;1;3;2;2]);", "outer=struct('TrainIndices',[9:15 1:8]','TestIndices',(16:19)');",
                          "d=struct('Method',\"group-time\",'InitialTrainSize',2,'Gap',1,'TestSize',2,'NumFolds',2);", "t.verifyEqual(first.TrainIndices,(1:3)');", "t.verifyEqual(first.GapIndices,(4:6)');", "t.verifyEqual(first.TestIndices,(7:11)');"),
            "groups": np.repeat(np.arange(1, 10), [2, 1, 3, 2, 3, 1, 3, 2, 2]).tolist(), "trainIndices": [*range(8, 15), *range(8)], "testIndices": [*range(15, 19)],
            "inner": {"method": "group-time", "initialTrainSize": 2, "gap": 1, "testSize": 2, "folds": 2}, "first": {"trainIndices": [0, 1, 2], "gapIndices": [3, 4, 5], "testIndices": [*range(6, 11)]},
        },
        "paired": {
            "source": pin(root, paired, "function currentCVAndNestedRunHaveTheSameOuterAppearances", "x=(1:16)'; X=[x cos(x) sin(x/2)]; y=x+cos(x);", 'splits=patworks.modelSelection.makeSplits(16,Method="venetian",NumFolds=4);',
                          "t.verifyEqual(comparison.Summary.DeltaRMSE,0,AbsTol=1e-12);"),
            "X": np.column_stack([x, np.cos(x), np.sin(x / 2)]).tolist(), "y": (x + np.cos(x)).tolist(), "design": {"method": "venetian", "numFolds": 4}, "within": 1e-12,
        },
    }


def screen(root):
    """screenPLS on two repeats of three folds."""
    name, t = "AuditModelFixesTest.m", np.arange(1, 13)
    X = np.column_stack([np.sin(0.9 * t), np.cos(1.7 * t), np.sin(2.3 * t + 1)])
    blocks = [[*range(4)], [*range(4, 8)], [*range(8, 12)], [*range(0, 12, 3)], [*range(1, 12, 3)], [*range(2, 12, 3)]]
    return {
        "source": [
            pin(root, name, "function screenPLSPoolsEveryRepeatOfARepeatedDesign", "Y = [X*[1; -2; 0.5] + 0.3*sin(5.1*t), 10*(X*[0.2; 1; -1]) + 2*cos(3.3*t)];", "blocks = {1:4, 5:8, 9:12, 1:3:12, 2:3:12, 3:3:12};",
                "splits(k).TrainIndices = setdiff((1:n).', blocks{k}.');", "stages = {{[]}, {[], patworks.preprocessing.MeanCenter()}};", "result = patworks.modelSelection.screenPLS(stages, [1 3], X, Y, ...",
                "testCase.verifyEqual(raw.RMSECV, expectedRMSECV, RelTol=1e-9);", "testCase.verifyEqual(centred.RMSECV, expectedRMSECV, RelTol=1e-9);", "testCase.verifyEqual(raw.RMSEC, expectedRMSEC, RelTol=1e-9);",
                "testCase.verifyEqual(outOfFold, lastRepeat, AbsTol=1e-9);"),
            pin(root, name, "function X = wavePredictors(n)", "X = [sin(0.9*t), cos(1.7*t), sin(2.3*t + 1)];"),
            pin(root, name, "function [prediction, truth] = olsHeldOut(X, Y, splits)", "coefficients = [ones(numel(trainRows), 1), X(trainRows, :)] \\ Y(trainRows, :);"),
        ],
        "note": "Of both responses together, as there, and of each by itself.",
        "X": X.tolist(), "Y": np.column_stack([X @ [1, -2, 0.5] + 0.3 * np.sin(5.1 * t), 10 * (X @ [0.2, 1, -1]) + 2 * np.cos(3.3 * t)]).T.tolist(),
        "splits": [{"trainIndices": [i for i in range(12) if i not in block], "testIndices": block} for block in blocks], "components": [1, 3], "relativeWithin": 1e-9,
    }


def interval_searches(root):
    """The tests of the interval searches on leave-one-out and on folds by name."""
    name, t = "IntervalImputedAggregationTest.m", np.arange(1, 13)
    other, several = "ParallelPathSearchTest.m", "MultiIntervalSearchTest.m"
    rows = np.arange(1, 43)
    wave = np.cos(np.pi * (rows[:, None] - 0.5) * np.arange(1, 13) / 42)
    return {
        "data": {
            "source": pin(root, name, "function [X,y] = data()", "t = (1:12).';", "X = [t,cos(2*t),sin(t),mod(t,3)];", "y = t+2*sin(t);"),
            "X": np.column_stack([t, np.cos(2 * t), np.sin(t), t % 3]).tolist(), "y": (t + 2 * np.sin(t)).tolist(),
        },
        "leaveOneOut": {
            "source": pin(root, name, "function looRanksSingleAndMultipleIntervalsByPooledR2", "ids = (1:numel(y)).';", "intervalPLSSearch(X,y,Width=1,Components=1, ...", 'FoldIDs=ids,Groups=ids,Scoring="r2",Aggregation="pooled",NJobs=1);',
                          "multiIntervalPLSSearch(X,y,Width=1,Components=1:2, ...", 'Strategy="exhaustive",MaxIntervals=2,NJobs=1);', "testCase.verifyTrue(all(isnan(single.Results.MeanScore)));",
                          "testCase.verifyEqual(multi.SelectedIndices,[1;3]);", "testCase.verifyEqual(multi.BestScore,1,AbsTol=1e-12);"),
            "foldIds": t.tolist(), "single": {"width": 1, "components": [1]}, "multi": {"width": 1, "components": [1, 2], "strategy": "exhaustive", "maxIntervals": 2},
            "selected": [0, 2], "bestScore": 1, "within": 1e-12,
        },
        "specimens": {
            "source": pin(root, name, "function allEntryPointsRejectSpecimenLeakageAndAcceptTextFolds", 'groups = repelem(["A";"B";"C"],4);', 'bad = repmat(["one";"two"],6,1);', "intervalPLSSearch(X,y,Width=2, ...", "Components=1,FoldIDs=folds,Groups=groups,NJobs=1), ...",
                          "testCase.verifyError(@() evaluate(bad),'patworks:modelSelection:GroupLeakage');", 'testCase.verifyEqual(result.Aggregation,"pooled");', "testCase.verifyEqual(cv.Score,sqrt(mean(residual.^2)),AbsTol=1e-12);"),
            "groups": np.repeat(["A", "B", "C"], 4).tolist(), "bad": ["one", "two"] * 6, "width": 2, "components": [1], "error": "patworks:modelSelection:GroupLeakage", "within": 1e-12,
        },
        "genetic": {
            "source": [
                pin(root, several, "function geneticSearchIsBoundedAndReproducible", "Components=1:2,FoldIDs=folds,Strategy='genetic',MaxIntervals=2, ...", "MaxCandidates=6,PopulationSize=4,NumGenerations=3,Seed=91);",
                    "testCase.verifyEqual(first.SelectedIndices,second.SelectedIndices);", "testCase.verifyEqual(first.BestScore,second.BestScore);", "testCase.verifyLessThanOrEqual(first.EvaluatedCandidates,6);",
                    "testCase.verifyLessThanOrEqual(numel(first.SelectedIntervalIndices),2);"),
                pin(root, several, "function [X,y,folds]=fixture()", "rows=(1:42).'; X=cos(pi*(rows-.5)*(1:12)/42);", "y=4*X(:,1)-3*X(:,9)+.002*sin(rows);", "folds=mod((1:42).',3)+1;"),
            ],
            "X": wave.tolist(), "y": (4 * wave[:, 0] - 3 * wave[:, 8] + 0.002 * np.sin(rows)).tolist(), "foldIds": (rows % 3 + 1).tolist(),
            "options": {"width": 4, "components": [1, 2], "strategy": "genetic", "maxIntervals": 2, "maxCandidates": 6, "populationSize": 4, "numGenerations": 3, "searchSeed": 91},
            "atMost": {"evaluated": 6, "windows": 2},
        },
        "partial": {
            "source": pin(root, other, "function repeatedPartialFoldsKeepPredictionCoverage", "splits=struct('TrainIndices',{(1:24).',(1:30).'},'TestIndices',{(25:36).',(31:42).'});", "testCase.verifyEmpty(actual.BestCV.OutOfFoldPredictions);"),
            "rows": 42, "splits": splits(((1, 24), (25, 36)), ((1, 30), (31, 42))), "testCounts": [0] * 24 + [1] * 6 + [2] * 6 + [1] * 6,
        },
    }


def main():
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    x = np.arange(-5.5, 6)
    X = np.column_stack([x, np.sin(np.arange(1, 13))])
    y = 2 * X[:, 0] + 4 * X[:, 1] + 3
    t = np.linspace(-1.3, 1.6, 18)
    X2 = np.column_stack([t, t**2, np.sin(2 * t), np.cos(3 * t), np.exp(0.4 * t)])
    Y2 = np.column_stack([
        1.3 * t + 0.4 * t**2 + 0.2 * np.sin(2 * t) - 0.3 * np.cos(3 * t) + 0.11 * np.exp(0.4 * t),
        -0.2 * t + 0.6 * t**2 - 0.7 * np.sin(2 * t) + 0.3 * np.cos(3 * t) - 0.2 * np.exp(0.4 * t),
    ])
    search, path = "PipelineSearchTest.m", "PLSPathSearchTest.m"
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named with each case; row positions 0-based.",
        "regressionData": {
            "source": pin(root, search, "function [X,y,folds] = regressionData()", "x = (-5.5:5.5).';", "X = [x sin((1:12).')];", "y = 2*X(:,1)+4*X(:,2)+3;"),
            "X": X.tolist(), "y": y.tolist(),
        },
        "twoResponses": {
            "source": pin(root, path, "function [X,y,folds] = regressionData()", "t = linspace(-1.3,1.6,18).';", "X = [t t.^2 sin(2*t) cos(3*t) exp(.4*t)];",
                          "y = [1.3*t+.4*t.^2+.2*sin(2*t)-.3*cos(3*t)+.11*exp(.4*t), ...", "-.2*t+.6*t.^2-.7*sin(2*t)+.3*cos(3*t)-.2*exp(.4*t)];"),
            "X": X2.tolist(), "Y": Y2.tolist(),
        },
        "holdout": {
            "source": pin(root, search, "function holdoutFitsScalerOnTrainingRowsOnly", "split = struct('TrainIndices',(1:8).','TestIndices',(9:12).');", "testCase.verifyEqual(result.TestCounts,[zeros(8,1);ones(4,1)]);",
                          "testCase.verifyEqual(result.SplitPredictions{1},y(9:12),AbsTol=1e-10);"),
            "splits": splits(((1, 8), (9, 12))), "components": 2, "testCounts": [0] * 8 + [1] * 4, "recoversWithin": 1e-10,
        },
        "repeatedRows": {
            "source": pin(root, search, "function repeatedTestRowsRetainPredictionsWithoutOverwritingOOF", "splits = struct('TrainIndices',{(1:8).',(1:6).'}, ...", "'TestIndices',{(9:12).',(7:12).'});",
                          "testCase.verifyEmpty(result.OutOfFoldPredictions);", "testCase.verifyEqual(result.TestCounts,[zeros(6,1);ones(2,1);2*ones(4,1)]);"),
            "splits": splits(((1, 8), (9, 12)), ((1, 6), (7, 12))), "components": 2, "testCounts": [0] * 6 + [1] * 2 + [2] * 4, "recoversWithin": 1e-10,
        },
        "partialRows": {
            "source": pin(root, path, "function repeatedAndPartialSplitsRetainCoverageAndPredictions", "splits = struct('TrainIndices',{(1:10).',(1:12).'}, ...", "'TestIndices',{(11:18).',(13:18).'});",
                          "testCase.verifyEqual(fast.BestCV.TestCounts,[zeros(10,1);ones(2,1);2*ones(6,1)]);"),
            "splits": splits(((1, 10), (11, 18)), ((1, 12), (13, 18))), "components": [1, 2, 3], "testCounts": [0] * 10 + [1] * 2 + [2] * 6,
        },
        "oneRow": {
            "source": pin(root, path, "function oneRowMultiresponseScoresUseResponseAveraging", "splits = struct('TrainIndices',(1:17).','TestIndices',18);", "struct(),[1 2],X,y,Splits=splits,Refit=false);",
                          "expected = mean(abs(result.BestCV.SplitPredictions{1}-y(18,:)));", "testCase.verifyEqual(result.BestScore,expected,AbsTol=2e-12);"),
            "splits": splits(((1, 17), (18, 18))), "components": [1, 2], "within": 2e-12,
        },
        "withoutWeight": {
            "source": pin(root, path, "function callbacksCannotScoreValidationSetsWithZeroTotalWeight", "split = struct('TrainIndices',(1:12).','TestIndices',(13:18).');", "weights = [ones(12,1);zeros(6,1)];",
                          "Aggregation=\"mean-fold\",ErrorAction='error'),'patworks:modelSelection:InvalidWeights');"),
            "splits": splits(((1, 12), (13, 18))), "components": [1, 2], "weights": [1] * 12 + [0] * 6, "error": "patworks:modelSelection:InvalidWeights",
        },
        "leaveOneOut": {
            "source": pin(root, "ChemometricCVTest.m", "function pooledComponentPathAgreesWithIndividualFits", "x=(1:12)'; X=[x sin(x)]; y=x+sin(x)/2;", "tc.verifyTrue(all(isnan(path.Results.MeanScore)));",
                          "tc.verifyEqual(path.BestScore,1,AbsTol=1e-11);", "tc.verifyEqual(path.BestNumComponents,2);"),
            "X": np.column_stack([np.arange(1, 13), np.sin(np.arange(1, 13))]).tolist(), "y": (np.arange(1, 13) + np.sin(np.arange(1, 13)) / 2).tolist(),
            "components": [1, 2], "bestScore": 1, "within": 1e-11, "bestNumComponents": 2,
        },
        "groups": {
            "source": pin(root, "ChemometricCVTest.m", "function groupLeakageRejectedEvenForExplicitPlans", "x=(1:8)'; g=repelem((1:4)',2);", "s=patworks.modelSelection.makeSplits(8,Method=\"venetian\",NumFolds=2);",
                          "Splits=s,Groups=g,Scoring=\"rmse\"),'patworks:modelSelection:GroupLeakage');"),
            "X": [[v] for v in range(1, 9)], "y": list(range(1, 9)), "groups": [1, 1, 2, 2, 3, 3, 4, 4], "design": {"method": "venetian", "numFolds": 2}, "error": "patworks:modelSelection:GroupLeakage",
        },
        "classesByFold": {
            "source": [
                pin(root, "ParallelSearchTest.m", "function classificationScoresAndPredictionsMatchSerial", 'y = repmat(["a";"b";"c"],6,1);', "candidates = struct('Components',{1,2,3});", 'FoldIDs=folds,Scoring="balancedAccuracy",NJobs=1);'),
                pin(root, "ParallelSearchTest.m", "function [X,y,folds] = data()", "t = (1:18).';", "X = [sin(t/3),cos(t/4),sin(t/5),cos(t/7)];", "folds = repmat((1:3).',6,1);"),
            ],
            "X": np.column_stack([np.sin(np.arange(1, 19) / 3), np.cos(np.arange(1, 19) / 4), np.sin(np.arange(1, 19) / 5), np.cos(np.arange(1, 19) / 7)]).tolist(),
            "classes": ["a", "b", "c"] * 6, "foldIds": [1, 2, 3] * 6, "components": [1, 2, 3], "scoring": "balancedAccuracy", "score": 0,
        },
        "irisByMcc": {
            "source": pin(root, "ClassificationMetricsTest.m", "function mccIsAScoringAndTuningMetric", "grid = patworks.modelSelection.parameterGrid(struct('NumComponents', [1 2 3]));", 'FoldIDs=folds, Scoring="mcc", NJobs=1);',
                          'testCase.verifyEqual(string(search.Direction), "maximize");', "testCase.verifyEqual(search.BestScore, max(search.Results.SelectionScore));", "folds = mod((0:numel(y)-1).', 5) + 1;"),
            "components": [1, 2, 3], "numFolds": 5, "scoring": "mcc", "direction": "maximize",
        },
        "svmda": {
            "source": pin(root, "SVMFamilyTest.m", "function svmdaNewOptionsTuneInGridSearch", "grid = patworks.modelSelection.parameterGrid(struct('Nu', [0.2 0.5], 'KernelScale', [0.5 2]));", 'factory = @(p) patworks.classification.SVMDA(Type="nu", Nu=p.Nu, Kernel="rbf", ...',
                          'FoldIDs=repmat((1:3).\', 10, 1), Scoring="accuracy", NJobs=1, ErrorAction="error");', "testCase.verifyEqual(height(result.Results), 4);"),
            "grid": {"nu": [0.2, 0.5], "kernelScale": [0.5, 2]}, "options": {"type": "nu", "kernel": "rbf"}, "numFolds": 3, "scoring": "accuracy", "candidates": 4,
        },
        "direction": {
            "source": pin(root, "CoreReviewFixesTest.m", "function directionMustAgreeWithTheAutoMetric", "splits = patworks.modelSelection.makeSplits(d.NumSamples, NumFolds=4);", "Direction=\"maximize\", NJobs=1), 'patworks:modelSelection:DirectionConflict');",
                          "testCase.verifyEqual(string(ok.Direction), \"minimize\");"),
            "numFolds": 4, "components": [1, 2], "maximize": "patworks:modelSelection:DirectionConflict", "minimize": "minimize",
        },
        "nested": nested(root),
        "intervals": interval_searches(root),
        "screen": screen(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/searches_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

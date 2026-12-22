#!/usr/bin/env python3
"""Copy the cases of PATworks' MATLAB tests of cross-validation scoring and
of searches on spectra with gaps into one JSON fixture.

    python3 -I tools/extract_cv_fixtures.py /path/to/patworks

The expectations are written into the MATLAB tests. This script transcribes
the cases the port can run (inputs, options, what is asserted, the test's
tolerance, error identifiers) and pins each to its source: every case lists
MATLAB lines that must occur verbatim in the test file after the test's
`function` line (their line numbers are recorded), so an upstream change
stops the script instead of leaving a stale fixture. Rows are 0-based here,
option names the port's camelCase.

Sources in the PATworks repository (tests/):
  IntervalImputedAggregationTest.m  weighted pooled R2 of imputed
                         leave-one-out, a weighted callback on repeated
                         coverage, folds of zero weight
  CrossValidationTest.m  the defaults (pooled RMSECV, pooled accuracy),
                         mean-fold
  ChemometricCVTest.m    pooled leave-one-out R2 in crossValidate and gridSearch
  ModelSelectionCompatibilityTest.m  undefined R2, overflowing weights
  PipelineSearchTest.m   weights by name and through a callback, NaN callback
  MissingDataFitTest.m   candidates that cannot fit gaps in gridSearch and
                         randomSearch
  RPDStagesTest.m        an infinite RPD cannot be ranked
Not transcribed: MissingX="em" candidates (no EM imputation in the port's
pipelines), Scoring="model", Metadata, several responses, Groups. The gapped
fixture of MissingDataFitTest is drawn with MATLAB's randn; the runner uses a
matrix of its own (tools/make_cv_reference.py), since those tests assert
statuses and identifiers only.

Writes crates/patworks-core/tests/fixtures/cv_patworks.json, read by
tools/check_cv.mjs.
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


def rows(*columns):
    return np.column_stack([np.asarray(c, dtype=float) for c in columns]).tolist()


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1]).resolve()
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    interval = Source(root, "IntervalImputedAggregationTest.m")
    cross = Source(root, "CrossValidationTest.m")
    chemo = Source(root, "ChemometricCVTest.m")
    compat = Source(root, "ModelSelectionCompatibilityTest.m")
    search = Source(root, "PipelineSearchTest.m")
    missing = Source(root, "MissingDataFitTest.m")
    rpd = Source(root, "RPDStagesTest.m")

    t = np.arange(1, 13)
    X = rows(t, np.cos(2 * t), np.sin(t), t % 3)
    y = (t + 2 * np.sin(t)).tolist()
    data_pin = ["X = [t,cos(2*t),sin(t),mod(t,3)];", "y = t+2*sin(t);"]
    gapped = [r[:] for r in X]
    gapped[1][1] = gapped[7][1] = None
    one_gap = [r[:] for r in X]
    one_gap[1][0] = None

    ex_x = rows(t, np.sin(t / 2), np.cos(t / 3), t**2 / 20)
    ex_y = (2 * np.sin(t / 2) - 0.1 * t + 0.03 * np.cos(t)).tolist()
    ex_ids = [30, 10, 20, 10, 30, 20, 20, 30, 10, 20, 10, 20]
    ex_pin = ["X = [sample sin(sample/2) cos(sample/3) sample.^2/20];", "ids = [30;10;20;10;30;20;20;30;10;20;10;20];"]
    classes = (t - 1) % 3 + 1

    r = np.arange(-5.5, 6)
    reg_x = rows(r, np.sin(t))
    reg_y = (2 * r + 4 * np.sin(t) + 3).tolist()
    reg_folds = [0, 1, 2] * 4
    reg_pin = ["x = (-5.5:5.5).';", "y = 2*X(:,1)+4*X(:,2)+3;", "folds = repmat((1:3).',4,1);"]
    scorer = "sqrt(sum(w.*(pred-truth).^2)/sum(w))"

    cases = [
        {"kind": "imputedLoo", "name": "imputed leave-one-out, weighted pooled R2", "X": gapped, "y": y, "components": 1, "foldIds": [f"sample-{k}" for k in t],
         "options": {"scoring": "r2", "aggregation": "pooled", "weights": list(range(12))}, "absTol": 1e-12,
         "pin": interval.pin("imputedLooMatchesManualWeightedPredictions", "weights = (0:n-1).';", "testCase.verifyEqual(result.Score,expected,AbsTol=1e-12);", "testCase.verifyTrue(isnan(result.MeanScore) && all(isnan(result.FoldScores)));", *data_pin)},
        {"kind": "repeatedCallback", "name": "a weighted callback counts every appearance", "X": one_gap, "y": y, "components": 1, "callback": scorer,
         "splits": [{"trainIndices": list(range(5, 12)), "testIndices": [0, 2, 3]}, {"trainIndices": list(range(6, 12)), "testIndices": [2, 3, 4, 5]}],
         "options": {"weights": list(range(1, 13)), "aggregation": "pooled"}, "appearances": [0, 2, 3, 2, 3, 4, 5], "absTol": 1e-12,
         "pin": interval.pin("repeatedCoverageCountsEachAppearanceInPooledCallback", "appearances = [1;3;4;3;4;5;6];", "testCase.verifyEqual(result.PooledSampleIndices,appearances);", "testCase.verifyEmpty(result.OutOfFoldPredictions);")},
        {"kind": "zeroWeightFold", "name": "a fold of zero weight", "X": X, "y": y, "components": 1, "foldIds": [0] * 4 + [1] * 4 + [2] * 4,
         "options": {"scoring": "rmse", "weights": [0] * 4 + [1] * 8}, "id": "patworks:modelSelection:InvalidWeights", "absTol": 1e-12,
         "pin": interval.pin("plainAndImputedFoldScorersShareZeroWeightSemantics", "weights = double(ids~=1);", "testCase.verifyEqual(result.Score,expected,AbsTol=1e-12);", "testCase.verifyTrue(isnan(result.FoldScores(1)));", "SampleWeights=weights,Aggregation=\"mean-fold\",NJobs=1),'patworks:modelSelection:InvalidWeights');")},
        {"kind": "defaults", "name": "the default score is the pooled RMSECV", "X": ex_x, "y": ex_y, "components": 2, "foldIds": ex_ids, "options": {"scoring": "auto", "aggregation": "auto"}, "absTol": 1e-12,
         "pin": cross.pin("defaultScoreIsPooledRmsecvForRegressors", "testCase.verifyEqual(result.Score,sqrt(mean(residual.^2)),AbsTol=1e-12);", "testCase.verifyEqual(result.MeanScore,mean(perFold),AbsTol=1e-12);", *ex_pin)},
        {"kind": "meanFold", "name": "mean-fold: the score is the mean of the fold RMSEs", "X": ex_x, "y": ex_y, "components": 2, "foldIds": ex_ids, "options": {"aggregation": "mean-fold"}, "absTol": 1e-12,
         "pin": cross.pin("explicitModelScoringKeepsMeanFoldAggregation", "testCase.verifyEqual(meanFold.Scoring,\"rmse\");", "testCase.verifyEqual(meanFold.Score,meanFold.MeanScore);")},
        {"kind": "classDefault", "name": "the default score of a classifier is the pooled accuracy", "X": rows(classes, classes == 2, 0.01 * np.sin(t), 0.01 * np.cos(t)), "classes": (10 * classes).tolist(), "components": 2, "foldIds": ex_ids, "absTol": 1e-12,
         "pin": cross.pin("defaultScoreIsPooledAccuracyForClassifiers", "testCase.verifyEqual(result.Scoring,\"accuracy\");", "testCase.verifyEqual(result.Score,mean(result.OutOfFoldPredictions == labels), ...")},
        {"kind": "looR2", "name": "pooled leave-one-out R2 of an exact line", "X": rows(range(1, 9)), "y": [3 * v + 2 for v in range(1, 9)], "components": 1, "foldIds": list(range(8)), "options": {"scoring": "r2", "aggregation": "pooled"}, "score": 1, "absTol": 1e-12, "predictionAbsTol": 1e-10,
         "pin": chemo.pin("pooledLOOR2AndGridSearchUseAllPredictions", "tc.verifyTrue(all(isnan(cv.FoldScores)));", "tc.verifyEqual(cv.Score,1,AbsTol=1e-12);", "tc.verifyEqual(cv.PooledPredictions,y,AbsTol=1e-10);", "tc.verifyEqual(grid.BestScore,cv.Score);")},
        {"kind": "error", "name": "R2 of one-row folds, mean-fold", "X": rows(range(1, 6)), "y": [2 * v + 3 for v in range(1, 6)], "components": 1, "foldIds": list(range(5)), "options": {"scoring": "r2", "aggregation": "mean-fold"}, "id": "patworks:modelSelection:InvalidScore",
         "pin": compat.pin("undefinedNamedR2RemainsAnExplicitEvaluationError", "template,X,2*X+3,FoldIDs=(1:5).',Scoring='r2',Aggregation=\"mean-fold\"), ...")},
        {"kind": "error", "name": "weights whose sum overflows", "X": rows(range(1, 7)), "y": [2 * v for v in range(1, 7)], "components": 1, "foldIds": [0, 1, 0, 1, 0, 1], "options": {"weights": [sys.float_info.max] * 6}, "id": "patworks:modelSelection:InvalidWeights",
         "pin": compat.pin("validationRejectsOverflowingTotalWeightsBeforeModelScoring", "SampleWeights=repmat(realmax,6,1)), ...", "'patworks:modelSelection:InvalidWeights');")},
        {"kind": "namedAndCallback", "name": "weights by name and through a callback", "X": reg_x, "y": reg_y, "components": 1, "foldIds": reg_folds, "options": {"weights": list(range(1, 13))}, "callback": scorer, "absTol": 1e-12,
         "pin": search.pin("namedWeightsAndThreeArgumentCallbackMatchExplicitSplits", "testCase.verifyEqual(named.FoldScores,callback.FoldScores,AbsTol=1e-12);", "testCase.verifyEqual(named.FoldScores(1),manual,AbsTol=1e-12);", *reg_pin)},
        {"kind": "nanCallback", "name": "a callback returning NaN", "X": reg_x, "y": reg_y, "components": 1, "foldIds": reg_folds, "id": "patworks:modelSelection:InvalidScore",
         "pin": search.pin("scoringRejectsNonfiniteCallbackResults", "FoldIDs=folds,Scoring=@(~,~) NaN), ...", "'patworks:modelSelection:InvalidScore');")},
        {"kind": "gappedGrid", "name": "gridSearch on gaps checks every candidate on its own", "imputation": ["plain", "mean"], "components": 3, "numFolds": 4, "status": ["failed", "passed"], "failureId": "MATLAB:validators:mustBeFinite", "allFailedId": "patworks:modelSelection:NoSuccessfulCandidates", "seeds": [1, 7, 2300],
         "without": "the test's middle candidate, MissingX=\"em\"",
         "pin": missing.pin("gappedSearchChecksEveryCandidateOnItsOwn", "candidates = struct('Imputation', {\"plain\", \"em\", \"mean\"});", "[\"MATLAB:validators:mustBeFinite\"; \"patworks:modelSelection:EMNotConverged\"; \"\"]);", "testCase.verifyEqual(problem.identifier, 'patworks:modelSelection:NoSuccessfulCandidates');", "testCase.verifySubstring(string(problem.message), \"MATLAB:validators:mustBeFinite\");", "for seed = [1 7 2300]", "folds = mod((1:size(X, 1)).' - 1, 4) + 1;")},
        {"kind": "gappedMix", "name": "gridSearch on gaps: no path shared with candidates that fail", "candidates": [["plain", 2], ["plain", 3], ["mean", 2], ["mean", 3]], "numFolds": 4, "status": ["failed", "failed", "passed", "passed"], "failureId": "MATLAB:validators:mustBeFinite", "absTol": 1e-12,
         "without": "the test's two MissingX=\"em\" candidates",
         "pin": missing.pin("gappedGridMixingSharedPathAndEmCandidates", "candidates = struct('Imputation', {\"plain\", \"plain\", \"em\", \"mean\", \"mean\", \"em\"}, ...", "testCase.verifyEqual(rows.SelectionScore(k), reference.Score, AbsTol=1e-12);", "testCase.verifyEqual(complete.Results.Status, repmat(\"passed\", 6, 1));")},
        {"kind": "rpdInfinite", "name": "an exact out-of-fold fit cannot be ranked by RPD", "X": rows([1, 2, 3, 4] * 2), "y": [10, 20, 30, 40] * 2, "foldIds": [1, 1, 2, 2, 3, 3, 3, 3], "id": "patworks:modelSelection:InvalidScore", "message": "zero error", "rmse": 0,
         "pin": rpd.pin("exactOutOfFoldFitCannotBeRankedByRPD", "folds = [1;1;2;2;3;3;3;3];", "testCase.verifySubstring(string(problem.message),\"zero error\");", "testCase.verifyEqual(cv.Score,0);")},
    ]
    path = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/cv_patworks.json"
    path.write_text(json.dumps({"source": f"PATworks {commit}", "cases": cases}, indent=1) + "\n")
    print(f"wrote {path.name}: {len(cases)} cases")


if __name__ == "__main__":
    main()

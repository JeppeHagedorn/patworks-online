#!/usr/bin/env python3
"""Copy the cases of PATworks' MATLAB tests of the selection workflows into
one JSON fixture.

    python3 -I tools/extract_selection_workflow_fixtures.py /path/to/patworks

PATworks has no JSON oracle for CovSelSelector, RecursivePLSSelector,
nextReferenceSample, selectAssayBatch, sampleParameters, randomSearch,
selectionStability, plsSelectionWorkflow, screeningPlan or screenPLS: their
expectations are written into the MATLAB tests. This script transcribes the
cases the port can run (inputs, options, expected values, tolerances, error
identifiers) and pins each to its source: every case lists MATLAB lines
that must occur verbatim in the test file after the test's `function` line
(the line numbers are recorded), so an upstream change to a case stops the
script instead of leaving a stale fixture. Expected values are the tests'
own expressions evaluated here (`diag([4 1])*(8/7)`, `std(Y,0,1)`, the
weighted one-component PLS updates of Calibration016Test). Rows, columns and
stages are 0-based in the fixture (PATworks' are 1-based); stage names keep
PATworks' spelling (the port takes any).

Test callbacks become named selectors that the runner implements from the
MATLAB lines quoted with them ("fixedSelection", "largestVariance", ...).

Sources in the PATworks repository (tests/):
  CovSelSelectorTest.m         order, contributions, response scale and
                               weights, ranks and weight errors
  Calibration016Test.m         RecursivePLSSelector weight path, response
                               errors; selectAssayBatch grouping
  ReferenceAcquisitionTest.m   nextReferenceSample: every case
  ParameterSamplingTest.m      sampleParameters: replay, ranges, categories,
                               a search over sampled settings, errors
  PipelineSearchTest.m         randomSearch: reproducible distinct draws
  SelectionStabilityTest.m     explicit and grouped subsamples, failures,
                               empty selections, malformed supports
  PLSSelectionWorkflowTest.m   option errors, TopK on beer
  ScreeningPlanTest.m          plans (labels, order, exclude, duplicates,
                               errors, random draws); screens re-run on beer
                               (the tests' synthetic spectra are MATLAB randn)
Not transcribed: cases that need MATLAB's randn or mrg32k3a data (CovSel's
stochastic tests, PLSSelectionWorkflowTest's synthetic data, the screens'
syntheticSpectra: their checks are re-run on beer), parallel pools, global
random-state checks, SampleMetadata and Metadata tensors, plots, inspectors,
VSN, and options that are a Pipeline of several steps.

Writes crates/patworks-core/tests/fixtures/selection_workflows_patworks.json,
read by crates/patworks-core/tests/selection_workflows_reference.rs and
tools/check_selection_workflows.mjs.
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
        found = []
        for snippet in snippets:
            hits = [k for k, line in enumerate(self.lines) if snippet in line]
            if not hits:
                sys.exit(f"{self.name}: helper line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "lines": found, "matlab": list(snippets)}


def clean(value):
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (np.floating, np.integer)):
        return clean(value.item())
    if isinstance(value, np.bool_):
        return bool(value)
    return value


def hadamard8():
    h = np.array([[1.0]])
    for _ in range(3):
        h = np.block([[h, h], [h, -h]])
    return h


# ------------------------------------------------------------------ CovSel

def covsel_cases(root):
    src = Source(root, "CovSelSelectorTest.m")
    data = src.helper("H = hadamard(8);", "X = [H(:,2),H(:,2),H(:,3),H(:,4),ones(8,1)];", "Y = H(:,[2 3]);")
    H = hadamard8()
    X = np.column_stack([H[:, 1], H[:, 1], H[:, 2], H[:, 3], np.ones(8)])
    Y = H[:, [1, 2]]
    Y2 = Y.copy()
    Y2[:, 1] = 100 * Y2[:, 1] + 50
    cases = [
        {"name": "recoversEachResponseBand",
         "source": src.pin("recoversEachResponseBandAndRejectsACollinearDuplicate",
                           "f = fit(patworks.featureSelection.CovSelSelector(TopK=2,ResponseWeights=[4 1]),X,Y);",
                           "test.verifyEqual(f.SelectionOrder,[1 3]);",
                           "test.verifyEqual(f.Contributions,diag([4 1])*(8/7),AbsTol=1e-12);",
                           "test.verifyEqual(f.transform(X),X(:,[1 3]));",
                           "test.verifyEqual(metadata.XAxis,[710 810]);"),
         "X": X, "Y": Y, "axis": [710, 711, 810, 850, 890], "options": {"topK": 2, "responseWeights": [4, 1]},
         "expect": {"order": [0, 2], "contributions": (np.diag([4.0, 1.0]) * (8 / 7)).tolist(), "tolerance": 1e-12,
                    "axisKept": [710, 810]}},
        {"name": "collinearDuplicateHasNoRank",
         "source": src.pin("recoversEachResponseBandAndRejectsACollinearDuplicate",
                           "tooMany = patworks.featureSelection.CovSelSelector(TopK=3);",
                           "test.verifyError(@()fit(tooMany,X,Y),'patworks:featureSelection:CovSelRank');"),
         "X": X, "Y": Y, "options": {"topK": 3}, "error": "patworks:featureSelection:CovSelRank"},
        {"name": "scaledResponsesAndWeights",
         "source": src.pin("responseUnitsAndWeightsControlTheRanking",
                           "Y(:,2) = 100*Y(:,2)+50;",
                           "scaled = fit(patworks.featureSelection.CovSelSelector(TopK=2,ResponseWeights=[2 1]),X,Y);",
                           "test.verifyEqual(scaled.SelectionOrder,[1 3]);",
                           "test.verifyEqual(scaled.ResponseScale,std(Y,0,1),AbsTol=1e-12);"),
         "X": X, "Y": Y2, "options": {"topK": 2, "responseWeights": [2, 1]},
         "expect": {"order": [0, 2], "responseScale": Y2.std(axis=0, ddof=1).tolist(), "tolerance": 1e-12}},
        {"name": "rawUnitsDecide",
         "source": src.pin("responseUnitsAndWeightsControlTheRanking",
                           "raw = fit(patworks.featureSelection.CovSelSelector(TopK=2,ScaleResponses=false),X,Y);",
                           "test.verifyEqual(raw.SelectionOrder,[3 1]);"),
         "X": X, "Y": Y2, "options": {"topK": 2, "scaleResponses": False}, "expect": {"order": [2, 0]}},
        {"name": "zeroWeightLeavesAResponseOut",
         "source": src.pin("responseUnitsAndWeightsControlTheRanking",
                           "onlyFirst = fit(patworks.featureSelection.CovSelSelector(ResponseWeights=[1 0]),X,Y);",
                           "test.verifyEqual(onlyFirst.Contributions(2),0);",
                           "test.verifyEqual(onlyFirst.SelectionOrder,1);"),
         "X": X, "Y": Y2, "options": {"responseWeights": [1, 0]},
         "expect": {"order": [0], "contributionZero": [0, 1]}},
        {"name": "allZeroWeights",
         "source": src.pin("invalidWeightsConstantTargetsAndWidthGiveSpecificErrors",
                           "test.verifyError(@()patworks.featureSelection.CovSelSelector(ResponseWeights=[0 0]), ...",
                           "'patworks:featureSelection:CovSelWeights');"),
         "X": X, "Y": Y, "options": {"responseWeights": [0, 0]}, "error": "patworks:featureSelection:CovSelWeights"},
        {"name": "oneWeightPerTarget",
         "source": src.pin("invalidWeightsConstantTargetsAndWidthGiveSpecificErrors",
                           "m = patworks.featureSelection.CovSelSelector(ResponseWeights=[0 1]);",
                           "test.verifyError(@()fit(m,X,Y(:,1)),'patworks:featureSelection:CovSelWeights');"),
         "X": X, "Y": Y[:, [0]], "options": {"responseWeights": [0, 1]}, "error": "patworks:featureSelection:CovSelWeights"},
        {"name": "weightedResponseMustVary",
         "source": src.pin("invalidWeightsConstantTargetsAndWidthGiveSpecificErrors",
                           "test.verifyError(@()fit(m,X,[Y(:,1) ones(8,1)]),'patworks:featureSelection:CovSelResponse');"),
         "X": X, "Y": np.column_stack([Y[:, 0], np.ones(8)]), "options": {"responseWeights": [0, 1]},
         "error": "patworks:featureSelection:CovSelResponse"},
        {"name": "topKAboveTheWidth",
         "source": src.pin("invalidWeightsConstantTargetsAndWidthGiveSpecificErrors",
                           "bad = patworks.featureSelection.CovSelSelector(TopK=6);",
                           "test.verifyError(@()fit(bad,X,Y),'patworks:featureSelection:CovSelRank');"),
         "X": X, "Y": Y, "options": {"topK": 6}, "error": "patworks:featureSelection:CovSelRank"},
    ]
    for c in cases:
        c["data"] = data
    return cases


# ------------------------------------------------------------------ rPLS

def pls1_coef(X, y):
    """One-component PLS (Scale=false) coefficients in X units: w q."""
    Xc = X - X.mean(axis=0)
    yc = y - y.mean()
    w = Xc.T @ yc
    w = w / np.linalg.norm(w)
    t = Xc @ w
    return w * (t @ yc) / (t @ t)


def recursive_cases(root):
    src = Source(root, "Calibration016Test.m")
    data = src.helper("a=(1:32)'; x=[sin(a),cos(2*a),mod(a,5)]; y=x*[2;-.4;1]+.1*cos(a);")
    a = np.arange(1, 33, dtype=float)
    x = np.column_stack([np.sin(a), np.cos(2 * a), np.mod(a, 5)])
    y = x @ np.array([2, -0.4, 1]) + 0.1 * np.cos(a)
    first = pls1_coef(x, y)
    w = np.abs(first) / np.max(np.abs(first))
    w2 = w * np.abs(pls1_coef(x * w, y))
    path = np.vstack([np.ones(3), w, w2 / w2.max()])
    return [
        {"name": "recursiveUpdateMatchesWeightedPLS",
         "source": src.pin("recursiveUpdateMatchesWeightedPLS",
                           "w = abs(first.Coef)/max(abs(first.Coef));",
                           "next = first.fit(x.*w,y);",
                           "w2 = w.*abs(next.Coef);",
                           "s = patworks.featureSelection.RecursivePLSSelector(NumComponents=1,MaxIterations=2,Threshold=.1);",
                           "t.verifyEqual(s.WeightPath,[ones(1,3);w;w2/max(w2)],AbsTol=1e-9);",
                           "t.verifyEqual(s.getSupport(),s.WeightPath(end,:)>=.1);"),
         "data": data, "X": x, "y": y, "options": {"numComponents": 1, "maxIterations": 2, "threshold": 0.1},
         "expect": {"weightPath": path, "tolerance": 1e-9, "support": (path[-1] >= 0.1).tolist()}},
        {"name": "constantResponse",
         "source": src.pin("responseAndRankValidated",
                           "t.verifyError(@()s.fit(x,ones(size(y))),'patworks:featureSelection:Response');"),
         "data": data, "X": x, "y": np.ones(32), "options": {}, "error": "patworks:featureSelection:Response"},
    ]


def assay_cases(root):
    src = Source(root, "Calibration016Test.m")
    data = src.helper("a=(1:32)'; x=[sin(a),cos(2*a),mod(a,5)]; y=x*[2;-.4;1]+.1*cos(a);")
    a = np.arange(1, 33, dtype=float)
    x = np.column_stack([np.sin(a), np.cos(2 * a), np.mod(a, 5)])
    y = x @ np.array([2, -0.4, 1]) + 0.1 * np.cos(a)
    pool = np.vstack([x[0], x[0], x[-1], x[4]])
    return [
        {"name": "knownInputsAndGroupingForBatchSelection",
         "source": src.pin("knownInputsAndGroupingForBatchSelection",
                           "[x,y] = example(); pool=[x(1,:);x(1,:);x(end,:);x(5,:)];",
                           "[ids,info]=patworks.modelSelection.selectAssayBatch(x,y,pool,[\"A\";\"A\";\"B\";\"C\"],BatchSize=2);",
                           "t.verifySize(unique(ids),[2 1]);",
                           "t.verifyEqual(height(info),3);",
                           "t.verifyTrue(all(ismember(ids,info.ID)));"),
         "data": data, "X": x, "y": y, "pool": pool, "ids": ["A", "A", "B", "C"], "options": {"batchSize": 2},
         "expect": {"distinct": 2, "rankingRows": 3}},
    ]


# ------------------------------------------------------- nextReferenceSample

def reference_cases(root):
    src = Source(root, "ReferenceAcquisitionTest.m")
    return [
        {"name": "reproducesPairedDistanceProducts",
         "source": src.pin("reproducesPairedDistanceProducts",
                           "[0;10],[0;10],[1;5;8;0],[9;1;4;5]);",
                           "test.verifyEqual(rows,3);",
                           "test.verifyEqual(r.Ranking.PoolUnit,[3;1;2;4]);",
                           "test.verifyEqual(r.Ranking.Score,[12;9;5;0]);",
                           "test.verifyEqual(r.Ranking.LimitingCalibrationID,[2;1;1;1]);"),
         "args": [[0, 10], [0, 10], [1, 5, 8, 0], [9, 1, 4, 5]], "options": {},
         "expect": {"rows": [2], "poolUnit": [2, 0, 1, 3], "score": [12, 9, 5, 0], "limiting": [1, 0, 0, 0],
                    "productIsScore": True}},
        {"name": "gsxChoosesByPredictors",
         "source": src.pin("oneSpaceComparatorsChooseDifferentSamples",
                           "args={[0;10],[0;10],[1;5;8;0],[9;1;4;5]};",
                           "test.verifyEqual(patworks.modelSelection.nextReferenceSample(args{:},Method=\"gsx\"),2);"),
         "args": [[0, 10], [0, 10], [1, 5, 8, 0], [9, 1, 4, 5]], "options": {"method": "gsx"}, "expect": {"rows": [1]}},
        {"name": "gsyChoosesByPredictions",
         "source": src.pin("oneSpaceComparatorsChooseDifferentSamples",
                           "test.verifyEqual(patworks.modelSelection.nextReferenceSample(args{:},Method=\"gsy\"),4);"),
         "args": [[0, 10], [0, 10], [1, 5, 8, 0], [9, 1, 4, 5]], "options": {"method": "gsy"}, "expect": {"rows": [3]}},
        {"name": "selectionUsesAllScansOfASpecimen",
         "source": src.pin("selectionUsesAllScansOfASpecimen",
                           "[0;10;10],[0;10;10],[7;5;9],[3;1;5], ...",
                           "CalibrationGroups=[\"low\",\"high\",\"high\"],PoolGroups=categorical([\"B\",\"A\",\"B\"]));",
                           "test.verifyEqual(rows,[1;3]);",
                           "test.verifyEqual(r.SelectedID,\"B\");",
                           "test.verifyEqual(r.Ranking.ScanCount,[2;1]);",
                           "test.verifyEqual(r.Ranking.Predicted,[4;1]);",
                           "test.verifyEqual(r.Ranking.Score,[12;5]);",
                           "test.verifyEqual(r.Ranking.LimitingCalibrationID,[\"high\";\"low\"]);"),
         "args": [[0, 10, 10], [0, 10, 10], [7, 5, 9], [3, 1, 5]],
         "options": {"calibrationGroups": ["low", "high", "high"], "poolGroups": ["B", "A", "B"]},
         "expect": {"rows": [0, 2], "selectedId": "B", "scanCount": [2, 1], "predicted": [4, 1], "score": [12, 5],
                    "limitingId": ["high", "low"]}},
        {"name": "equalScoresUseFirstPoolAppearance",
         "source": src.pin("equalScoresUseFirstPoolAppearance",
                           "[rows,r]=patworks.modelSelection.nextReferenceSample(2,10, ...",
                           "[3;3;3],[10;10;10],CalibrationGroups=1,PoolGroups=[4;2;4]);",
                           "test.verifyEqual(rows,[1;3]);",
                           "test.verifyEqual(r.Ranking.SpecimenID,[4;2]);",
                           "test.verifyEqual(r.TopTieCount,2);"),
         "args": [[2], [10], [3, 3, 3], [10, 10, 10]], "options": {"calibrationGroups": [1], "poolGroups": [4, 2, 4]},
         "expect": {"rows": [0, 2], "specimenId": [4, 2], "topTieCount": 2}},
        {"name": "replicatesMustShareTheirReference",
         "source": src.pin("enforcesIdentityAndMeasuredReference",
                           "[0;1],[2;3],8,7,CalibrationGroups=[1;1],PoolGroups=2), ...",
                           "'patworks:modelSelection:ReferenceConflict');"),
         "args": [[0, 1], [2, 3], [8], [7]], "options": {"calibrationGroups": [1, 1], "poolGroups": [2]},
         "error": "patworks:modelSelection:ReferenceConflict"},
        {"name": "specimenInBothPools",
         "source": src.pin("enforcesIdentityAndMeasuredReference",
                           "[0;1],[2;3],8,7,CalibrationGroups=[1;2],PoolGroups=2), ...",
                           "'patworks:modelSelection:ReferenceOverlap');"),
         "args": [[0, 1], [2, 3], [8], [7]], "options": {"calibrationGroups": [1, 2], "poolGroups": [2]},
         "error": "patworks:modelSelection:ReferenceOverlap"},
        {"name": "groupsForBothPopulations",
         "source": src.pin("enforcesIdentityAndMeasuredReference",
                           "0,2,8,7,PoolGroups=2),'patworks:modelSelection:ReferenceGroups');"),
         "args": [[0], [2], [8], [7]], "options": {"poolGroups": [2]}, "error": "patworks:modelSelection:ReferenceGroups"},
        {"name": "sameIdTypeForBothPopulations",
         "source": src.pin("enforcesIdentityAndMeasuredReference",
                           "0,2,8,7,CalibrationGroups=\"1\",PoolGroups=2),'patworks:modelSelection:ReferenceGroups');"),
         "args": [[0], [2], [8], [7]], "options": {"calibrationGroups": ["1"], "poolGroups": [2]},
         "error": "patworks:modelSelection:ReferenceGroups"},
        {"name": "widthsMustAgree",
         "source": src.pin("rejectsIncompatibleArrays",
                           "test.verifyError(@()patworks.modelSelection.nextReferenceSample([0 1],2,8,7), ...",
                           "'patworks:modelSelection:ReferenceWidth');"),
         "args": [[[0, 1]], [2], [8], [7]], "options": {}, "error": "patworks:modelSelection:ReferenceWidth"},
        {"name": "onePredictionPerCandidate",
         "source": src.pin("rejectsIncompatibleArrays",
                           "test.verifyError(@()patworks.modelSelection.nextReferenceSample(0,2,[3;8],7), ...",
                           "'patworks:modelSelection:ReferenceResponse');"),
         "args": [[0], [2], [3, 8], [7]], "options": {}, "error": "patworks:modelSelection:ReferenceResponse"},
        {"name": "finitePredictions",
         "source": src.pin("rejectsIncompatibleArrays",
                           "test.verifyError(@()patworks.modelSelection.nextReferenceSample(0,2,3,NaN), ...",
                           "'patworks:modelSelection:ReferenceResponse');"),
         "args": [[0], [2], [3], [None]], "options": {}, "error": "patworks:modelSelection:ReferenceResponse"},
        {"name": "calibratedPLSPredictionsSupportSuccessiveQueries",
         "source": src.pin("calibratedPLSPredictionsSupportSuccessiveQueries",
                           "X=[0;1;2]; y=3*X+7; pool=[.25;4;6];",
                           "model=patworks.regression.PLS(NumComponents=1,Scale=false);",
                           "test.verifyEqual(first,3);",
                           "X=[X;pool(first)]; y=[y;25]; pool(first)=[];",
                           "test.verifyEqual(pool(next),4);"),
         "plsQueries": {"X": [0, 1, 2], "y": [7, 10, 13], "pool": [0.25, 4, 6], "assayed": 25},
         "expect": {"first": 2, "nextValue": 4}},
    ]


# --------------------------------------------------------- sampleParameters

def sampling_cases(root):
    src = Source(root, "ParameterSamplingTest.m")
    desc = src.helper("result = struct('Components',struct('Type',\"integer\",'Lower',1,'Upper',4), ...",
                      "'Lambda',struct('Type',\"loguniform\",'Lower',1e-3,'Upper',1e3), ...",
                      "'Shift',struct('Type',\"uniform\",'Lower',-2,'Upper',3), ...",
                      "'Scheme',struct('Type',\"categorical\",'Values',[\"a\",\"b\"]));")
    descriptors = {"Components": {"Type": "integer", "Lower": 1, "Upper": 4},
                   "Lambda": {"Type": "loguniform", "Lower": 1e-3, "Upper": 1e3},
                   "Shift": {"Type": "uniform", "Lower": -2, "Upper": 3},
                   "Scheme": {"Type": "categorical", "Values": ["a", "b"]}}
    t = np.arange(1, 19, dtype=float)
    X = np.column_stack([np.sin(t), np.cos(t / 3), np.sin(t / 5)])
    y = X[:, 0] - 2 * X[:, 1]
    cases = [
        {"name": "localSeedReplaysDraws",
         "source": src.pin("localSeedPreservesGlobalStateAndReplaysDraws",
                           "first = patworks.modelSelection.sampleParameters(spec,NumCandidates=24,Seed=53);",
                           "again = patworks.modelSelection.sampleParameters(spec,NumCandidates=24,Seed=53);",
                           "different = patworks.modelSelection.sampleParameters(spec,NumCandidates=24,Seed=54);",
                           "testCase.verifyEqual(first,again);",
                           "testCase.verifyNotEqual(first,different);",
                           "testCase.verifySize(first,[1 24]);"),
         "descriptors": descriptors, "descriptorSource": desc, "kind": "replay", "numCandidates": 24, "seed": 53, "otherSeed": 54},
        {"name": "numericRangesAndCategoriesRespectDescriptors",
         "source": src.pin("numericRangesAndCategoriesRespectDescriptors",
                           "actual = patworks.modelSelection.sampleParameters(descriptors(),NumCandidates=500,Seed=12);",
                           "testCase.verifyTrue(all(components>=1 & components<=4 & fix(components)==components));",
                           "testCase.verifyEqual(unique(components),1:4);",
                           "testCase.verifyTrue(all(lambda>=1e-3 & lambda<=1e3));",
                           "testCase.verifyTrue(all(shift>=-2 & shift<=3));",
                           "testCase.verifyTrue(all(ismember(string({actual.Scheme}),[\"a\",\"b\"])));",
                           "testCase.verifyLessThan(abs(mean(log10(lambda))),.3);"),
         "descriptors": descriptors, "descriptorSource": desc, "kind": "ranges", "numCandidates": 500, "seed": 12},
        {"name": "arbitraryCategoricalSettingsRemainValues",
         "source": src.pin("arbitraryCategoricalSettingsRemainValues",
                           "'Values',{{struct('Window',7),struct('Window',11)}}));",
                           "candidates = patworks.modelSelection.sampleParameters(spec,NumCandidates=30,Seed=41);",
                           "testCase.verifyEqual(unique([values.Window]),[7 11]);"),
         "descriptors": {"Settings": {"Type": "categorical", "Values": [{"Window": 7}, {"Window": 11}]}},
         "kind": "objects", "numCandidates": 30, "seed": 41},
        {"name": "sampledSettingsRunThroughNormalSearch",
         "source": src.pin("sampledSettingsRunThroughNormalSearch",
                           "t = (1:18).'; X = [sin(t),cos(t/3),sin(t/5)]; y = X(:,1)-2*X(:,2);",
                           "spec = struct('Components',struct('Type',\"integer\",'Lower',1,'Upper',3));",
                           "candidates = patworks.modelSelection.sampleParameters(spec,NumCandidates=6,Seed=19);",
                           "candidates,X,y,FoldIDs=repmat((1:3).',6,1));",
                           "testCase.verifyEqual(result.Results.Status,repmat(\"passed\",6,1));",
                           "testCase.verifyLessThan(result.BestScore,1e-10);"),
         "descriptors": {"Components": {"Type": "integer", "Lower": 1, "Upper": 3}}, "kind": "search",
         "numCandidates": 6, "seed": 19, "X": X, "y": y, "folds": 3, "expect": {"bestScoreBelow": 1e-10}},
    ]
    errors = [("loguniform lower 0", {"A": {"Type": "loguniform", "Lower": 0, "Upper": 1}},
               "struct('A',struct('Type',\"loguniform\",'Lower',0,'Upper',1))), ..."),
              ("integer bound 1.5", {"A": {"Type": "integer", "Lower": 1.5, "Upper": 4}},
               "struct('A',struct('Type',\"integer\",'Lower',1.5,'Upper',4))), ..."),
              ("lower above upper", {"A": {"Type": "uniform", "Lower": 2, "Upper": 1}},
               "struct('A',struct('Type',\"uniform\",'Lower',2,'Upper',1))), ..."),
              ("unknown type", {"A": {"Type": "normal", "Lower": 0, "Upper": 1}},
               "struct('A',struct('Type',\"normal\",'Lower',0,'Upper',1))), ..."),
              ("empty values", {"A": {"Type": "categorical", "Values": []}},
               "struct('A',struct('Type',\"categorical\",'Values',[]))), ..."),
              ("extra field", {"A": {"Type": "uniform", "Lower": 0, "Upper": 1, "Typo": 2}},
               "struct('A',struct('Type',\"uniform\",'Lower',0,'Upper',1,'Typo',2))), ...")]
    for name, d, line in errors:
        cases.append({"name": f"rejects {name}",
                      "source": src.pin("rejectsInvalidBoundsTypesAndExtraFields", line,
                                        "'patworks:modelSelection:InvalidDistribution');"),
                      "descriptors": d, "kind": "error", "error": "patworks:modelSelection:InvalidDistribution"})
    return cases


def random_search_cases(root):
    src = Source(root, "PipelineSearchTest.m")
    data = src.helper("x = (-5.5:5.5).';", "X = [x sin((1:12).')];", "y = 2*X(:,1)+4*X(:,2)+3;",
                      "folds = repmat((1:3).',4,1);", "patworks.preprocessing.StandardScaler(WithStd=false), ...")
    x = np.arange(-5.5, 6, 1.0)
    X = np.column_stack([x, np.sin(np.arange(1, 13))])
    y = 2 * X[:, 0] + 4 * X[:, 1] + 3
    return [{"name": "finiteRandomSearchIsReproducible",
             "source": src.pin("finiteRandomSearchIsReproducibleAndPreservesGlobalStream",
                               "candidates = struct('Components',{1,2,1,2,1,2});",
                               "NumCandidates=3,Seed=17,Refit=false);",
                               "testCase.verifyEqual(first.CandidateIndices,second.CandidateIndices);",
                               "testCase.verifyEqual(numel(unique(first.CandidateIndices)),3);",
                               "first.CandidateIndices(first.BestIndex));",
                               "testCase.verifyEqual(first.Results.MeanScore,second.Results.MeanScore,AbsTol=0);"),
             "data": data, "X": X, "y": y, "folds": 3, "components": [1, 2, 1, 2, 1, 2],
             "options": {"numCandidates": 3, "seed": 17, "refit": False}},
            {"name": "moreCandidatesThanTheList",
             "source": {"file": "+patworks/+modelSelection/randomSearch.m",
                        "matlab": ["error('patworks:modelSelection:InvalidCandidateCount', ..."]},
             "data": data, "X": X, "y": y, "folds": 3, "components": [1, 2], "options": {"numCandidates": 3},
             "error": "patworks:modelSelection:InvalidCandidateCount"}]


# ------------------------------------------------------- selectionStability

def stability_cases(root):
    src = Source(root, "SelectionStabilityTest.m")
    callbacks = {
        "fixedSelection": src.helper("selected=logical([ismember(1,context.TrainIndices),ismember(4,context.TrainIndices),true]);"),
        "inspectContext": src.helper("assert(isequal(context.SampleWeights,context.TrainIndices));",
                                     "assert(isequal(y,100+context.TrainIndices));", "selected=2;"),
        "largestVariance": src.helper("[~,selected]=max(var(X,0,1));"),
        "allFeatures": src.helper("selected=true(1,size(X,2));"),
        "noFeatures": src.helper("selected=false(1,size(X,2));"),
        "badSupport": src.helper("selected=logical([1 0 1]);"),
        "sometimesFails": src.helper("if any(context.TrainIndices==4)",
                                     "error('patworks:test:RejectedResample','Controlled resample failure.');", "selected=1;"),
        "randomError": src.helper("error('patworks:test:RandomError','Controlled random callback failure.');"),
    }
    def cb(name):
        return {"name": name, **callbacks[name]}
    return [
        {"name": "explicitResamplesHaveAnalyticalFrequenciesAndJaccard",
         "source": src.pin("explicitResamplesHaveAnalyticalFrequenciesAndJaccard",
                           "reshape(1:12,4,3),(1:4).',Resamples={[1 2],[2 3],[3 4]});",
                           "testCase.verifyEqual(result.Supports,logical([1 0 1;0 0 1;0 1 1]));",
                           "testCase.verifyEqual(result.SelectionFrequency,[1/3 1/3 1],AbsTol=1e-14);",
                           "testCase.verifyEqual(result.MeanPairwiseJaccard,4/9,AbsTol=1e-14);",
                           "testCase.verifyEqual(result.StableIndices,3);",
                           "testCase.verifyEqual(result.SuccessfulResamples,3);"),
         "selector": cb("fixedSelection"), "X": np.arange(1, 13, dtype=float).reshape(3, 4).T, "y": [1, 2, 3, 4],
         "options": {"resamples": [[0, 1], [1, 2], [2, 3]]},
         "expect": {"supports": [[1, 0, 1], [0, 0, 1], [0, 1, 1]], "frequency": [1 / 3, 1 / 3, 1], "meanJaccard": 4 / 9,
                    "tolerance": 1e-14, "stable": [2], "successful": 3}},
        {"name": "contextContainsOnlySelectedRowsAndWeights",
         "source": src.pin("contextContainsOnlySelectedRowsAndWeights",
                           "X=reshape(1:18,6,3); rows=[2 4 6].';",
                           "(101:106).',Resamples={rows},Metadata=struct('XAxis',[10 20 30]), ...",
                           "testCase.verifyEqual(result.TrainIndices{1},rows);",
                           "testCase.verifyEqual(result.SelectionFrequency,[0 1 0]);"),
         "selector": cb("inspectContext"), "X": np.arange(1, 19, dtype=float).reshape(3, 6).T, "y": list(range(101, 107)),
         "weights": [1, 2, 3, 4, 5, 6], "axis": [10, 20, 30], "options": {"resamples": [[1, 3, 5]]},
         "expect": {"trainIndices": [[1, 3, 5]], "frequency": [0, 1, 0]}},
        {"name": "unseenRowsCannotChangeExplicitTrainingSelection",
         "source": src.pin("unseenRowsCannotChangeExplicitTrainingSelection",
                           "X=[1 1;2 1;3 1;4 1000];",
                           "zeros(4,1),Resamples={[1 2 3]});",
                           "X(4,:)=[-1e9 1e9];",
                           "testCase.verifyEqual(first.Supports,second.Supports);",
                           "testCase.verifyEqual(first.StableIndices,1);"),
         "selector": cb("largestVariance"), "X": [[1, 1], [2, 1], [3, 1], [4, 1000]], "X2": [[1, 1], [2, 1], [3, 1], [-1e9, 1e9]],
         "y": [0, 0, 0, 0], "options": {"resamples": [[0, 1, 2]]}, "expect": {"stable": [0], "sameSupports": True}},
        {"name": "groupsStayIntactAndSamplingIsReproducible",
         "source": src.pin("groupsStayIntactAndSamplingIsReproducible",
                           "groups=repelem((1:8).',3);",
                           "NumResamples=12,SampleFraction=.5,Seed=20);",
                           "testCase.verifyTrue(wholeGroups(first.TrainIndices,groups));",
                           "testCase.verifyEqual(first.TrainIndices,second.TrainIndices);",
                           "testCase.verifyEqual(first.SelectionFrequency,ones(1,3));",
                           "testCase.verifyEqual(first.MeanPairwiseJaccard,1);"),
         "wholeGroups": src.helper("result=result && numel(selected)==4 && ..."),
         "selector": cb("allFeatures"), "X": np.arange(1, 73, dtype=float).reshape(3, 24).T, "y": list(range(1, 25)),
         "groups": np.repeat(np.arange(8), 3).tolist(), "options": {"numResamples": 12, "sampleFraction": 0.5, "seed": 20},
         "expect": {"groupsPerResample": 4, "frequency": [1, 1, 1], "meanJaccard": 1}},
        {"name": "partialGroupsAreRejected",
         "source": src.pin("partialGroupsAndDuplicateRowsAreRejected",
                           "@allFeatures,ones(4,2),ones(4,1),Groups=[1;1;2;2],Resamples={[1 3 4]}), ...",
                           "'patworks:modelSelection:StabilityGroups');"),
         "selector": cb("allFeatures"), "X": np.ones((4, 2)), "y": [1, 1, 1, 1], "groups": [1, 1, 2, 2],
         "options": {"resamples": [[0, 2, 3]]}, "error": "patworks:modelSelection:StabilityGroups"},
        {"name": "duplicateRowsAreRejected",
         "source": src.pin("partialGroupsAndDuplicateRowsAreRejected",
                           "@allFeatures,ones(4,2),ones(4,1),Resamples={[1 1 2]}), ...",
                           "'patworks:modelSelection:StabilityRows');"),
         "selector": cb("allFeatures"), "X": np.ones((4, 2)), "y": [1, 1, 1, 1], "options": {"resamples": [[0, 0, 1]]},
         "error": "patworks:modelSelection:StabilityRows"},
        {"name": "failuresAreRecordedWithoutCountingAsUnselectedFeatures",
         "source": src.pin("failuresAreRecordedWithoutCountingAsUnselectedFeatures",
                           "ones(4,2),ones(4,1),Resamples={[1 2],[3 4]},ErrorAction='record');",
                           "testCase.verifyEqual(result.SuccessfulResamples,1);",
                           "testCase.verifyEqual(result.SelectionFrequency,[1 0]);",
                           "testCase.verifyEqual(result.ValidResamples,[true;false]);",
                           "testCase.verifyEqual(result.Failures(2).Identifier,\"patworks:test:RejectedResample\");"),
         "selector": cb("sometimesFails"), "X": np.ones((4, 2)), "y": [1, 1, 1, 1],
         "options": {"resamples": [[0, 1], [2, 3]], "errorAction": "record"},
         "expect": {"successful": 1, "frequency": [1, 0], "valid": [True, False], "failure1": "patworks:test:RejectedResample"}},
        {"name": "emptySelectionsRemainDefined",
         "source": src.pin("emptySelectionsRemainDefinedAndMalformedSupportsFail",
                           "ones(4,2),ones(4,1),Resamples={[1 2],[3 4]});",
                           "testCase.verifyEqual(result.SelectionFrequency,[0 0]);",
                           "testCase.verifyEqual(result.MeanPairwiseJaccard,1);"),
         "selector": cb("noFeatures"), "X": np.ones((4, 2)), "y": [1, 1, 1, 1], "options": {"resamples": [[0, 1], [2, 3]]},
         "expect": {"frequency": [0, 0], "meanJaccard": 1}},
        {"name": "malformedSupportsFail",
         "source": src.pin("emptySelectionsRemainDefinedAndMalformedSupportsFail",
                           "@badSupport,ones(4,2),ones(4,1),Resamples={[1 2]}), ...",
                           "'patworks:modelSelection:StabilitySupport');"),
         "selector": cb("badSupport"), "X": np.ones((4, 2)), "y": [1, 1, 1, 1], "options": {"resamples": [[0, 1]]},
         "error": "patworks:modelSelection:StabilitySupport"},
        {"name": "allFailed",
         "source": src.pin("allFailedAndMetadataOverlapAreExplicit",
                           "@randomError,ones(6,3),ones(6,1),NumResamples=2,ErrorAction='record'), ...",
                           "'patworks:modelSelection:StabilityNoSuccess');"),
         "selector": cb("randomError"), "X": np.ones((6, 3)), "y": [1] * 6, "options": {"numResamples": 2, "errorAction": "record"},
         "error": "patworks:modelSelection:StabilityNoSuccess"},
    ]


def workflow_cases(root):
    src = Source(root, "PLSSelectionWorkflowTest.m")
    errors = [({"method": "sr"}, "testCase.verifyError(@() make(Method=\"sr\"), 'patworks:featureSelection:ThresholdRequired');",
               "patworks:featureSelection:ThresholdRequired"),
              ({"method": "coefficient"}, "testCase.verifyError(@() make(Method=\"coefficient\"), 'patworks:featureSelection:ThresholdRequired');",
               "patworks:featureSelection:ThresholdRequired"),
              ({"threshold": 1, "topK": 5}, "testCase.verifyError(@() make(Threshold=1, TopK=5), 'patworks:featureSelection:InvalidTopK');",
               "patworks:featureSelection:InvalidTopK")]
    cases = [{"name": f"rejects {json.dumps(o)}", "source": src.pin("invalidOptionsAreRejected", line), "options": o, "error": e}
             for o, line, e in errors]
    cases.append({"name": "topKAboveTheVariables",
                  "source": src.pin("invalidOptionsAreRejected", "selector = make(TopK=30);",
                                    "testCase.verifyError(@() selector(X, y), 'patworks:featureSelection:InvalidTopK');"),
                  "options": {"topK": 30}, "columns": 10, "error": "patworks:featureSelection:InvalidTopK"})
    cases.append({"name": "spectralDataIsAccepted",
                  "source": src.pin("spectralDataIsAccepted",
                                    "selector = patworks.modelSelection.plsSelectionWorkflow(NumComponents=3, TopK=40);",
                                    "testCase.verifyEqual(nnz(fromMatrix.SupportMask), 40);"),
                  "options": {"numComponents": 3, "topK": 40}, "beer": True, "expect": {"selected": 40}})
    cases.append({"name": "vipMeanSquareIsOne",
                  "source": src.pin("thresholdAndDefaults",
                                    "selector = patworks.modelSelection.plsSelectionWorkflow();    % VIP > 1, 2 LVs",
                                    "testCase.verifyEqual(result.SupportMask, expected > 1);",
                                    "testCase.verifyEqual(mean(result.FeatureScores.^2), 1, AbsTol=1e-10);"),
                  "options": {}, "beer": True, "expect": {"meanSquare": 1, "tolerance": 1e-10, "aboveOne": True}})
    return cases


# ------------------------------------------------------------------ plans

def plan_cases(root):
    src = Source(root, "ScreeningPlanTest.m")
    return {
        "named": {"source": src.pin("namedStagesExpandToALabelledPlan",
                                    "stages.Smoothing = {[], patworks.modelSelection.stepGrid(@patworks.preprocessing.SavGol, ...",
                                    "Window=[7 11], PolyOrder=2, Derivative=1)};",
                                    "stages.Scatter = {[], patworks.preprocessing.SNV(), patworks.preprocessing.MSC()};",
                                    "testCase.verifyEqual(height(plan), 9);",
                                    "testCase.verifyEqual(string(categories(plan.Scatter)).', [\"None\", \"SNV\", \"MSC\"]);",
                                    "[\"None\", \"SavGol(W=7,P=2,D=1)\", \"SavGol(W=11,P=2,D=1)\"]);",
                                    "testCase.verifyEqual(plan.Recipe(1), \"Raw\");",
                                    "testCase.verifyEqual(plan.Recipe(5), \"SavGol(W=7,P=2,D=1) -> SNV\");",
                                    "testCase.verifyEqual(row.Smoothing.Window, 11);",
                                    "testCase.verifyEqual(height(cellPlan), 2);"),
                  "rows": 9, "scatterLabels": ["None", "SNV", "MSC"],
                  "smoothingFirst3": ["None", "SavGol(W=7,P=2,D=1)", "SavGol(W=11,P=2,D=1)"],
                  "recipe0": "Raw", "recipe4": "SavGol(W=7,P=2,D=1) -> SNV", "row5Window": 11, "cellRows": 2},
        "exclude": {"source": src.pin("excludeLabelsAndDuplicatesShapeThePlan",
                                      "testCase.verifyEqual(height(full), 12);",
                                      "Exclude=@(c) c.Scatter == \"None\" && c.Scaling == \"AutoScale\");",
                                      "testCase.verifyEqual(height(byLabel), 9);",
                                      "Exclude=@(c, s) ~isempty(s.Smoothing) && s.Smoothing.Derivative == 2);",
                                      "testCase.verifyEqual(height(bySetting), 8);",
                                      "Labels=struct('Smoothing', [\"none\", \"d1\", \"d2\"]));",
                                      "named.Scaling == \"MeanCenter\"), \"d2 -> SNV -> MeanCenter\");",
                                      "testCase.verifyEqual(string(categories(suffixed.Stage1)).', [\"VIP(>1)\", \"VIP(>1) #2\"]);"),
                    "full": 12, "byLabel": 9, "bySetting": 8, "namedRecipe": "d2 -> SNV -> MeanCenter",
                    "suffixed": ["VIP(>1)", "VIP(>1) #2"]},
        "errors": [
            {"case": "reserved", "source": src.pin("planInputsAreChecked", "struct('RMSECV', {{[], snv}})), ...",
                                                   "'patworks:modelSelection:ReservedStageName');"),
             "error": "patworks:modelSelection:ReservedStageName"},
            {"case": "labelCount", "source": src.pin("planInputsAreChecked", "Labels={[\"a\", \"b\", \"c\"]}), 'patworks:modelSelection:LabelCount');"),
             "error": "patworks:modelSelection:LabelCount"},
            {"case": "duplicateLabel", "source": src.pin("planInputsAreChecked", "{{patworks.preprocessing.SNV(), patworks.preprocessing.MSC()}}, Labels={[\"a\", \"a\"]}), ...",
                                                         "'patworks:modelSelection:DuplicateLabel');"),
             "error": "patworks:modelSelection:DuplicateLabel"},
            {"case": "emptyPlan", "source": src.pin("planInputsAreChecked", "Exclude=@(c) true), 'patworks:modelSelection:EmptyPlan');"),
             "error": "patworks:modelSelection:EmptyPlan"},
            {"case": "badExclude", "source": src.pin("planInputsAreChecked", "testCase.verifyError(@() patworks.modelSelection.screeningPlan({{[], snv}}, Exclude=1), ...",
                                                     "'patworks:modelSelection:InvalidExclude');"),
             "error": "patworks:modelSelection:InvalidExclude"},
            {"case": "maxPipelines", "source": src.pin("planInputsAreChecked", "Window=5:2:15, PolyOrder=2, Derivative=0:2);",
                                                       "testCase.verifyError(@() patworks.modelSelection.screeningPlan({sg, sg}, MaxPipelines=10), ...",
                                                       "'patworks:modelSelection:MaxPipelinesExceeded');"),
             "error": "patworks:modelSelection:MaxPipelinesExceeded"},
            {"case": "fittedTemplate", "source": src.pin("planInputsAreChecked", "testCase.verifyError(@() patworks.modelSelection.screeningPlan({{[], fitted}}), ...",
                                                         "'patworks:modelSelection:FittedTemplate');"),
             "error": "patworks:modelSelection:FittedTemplate"},
        ],
        "random": {"source": src.pin("planInputsAreChecked",
                                     "a = patworks.modelSelection.screeningPlan({sg, sg}, Mode=\"random\", NumPipelines=20, Seed=5);",
                                     "testCase.verifyEqual(height(a), 20);",
                                     "testCase.verifyEqual(a.Recipe, b.Recipe);",
                                     "testCase.verifyEqual(numel(unique(a.Recipe)), 20);"),
                   "rows": 20, "seed": 5},
        "screens": {
            "named": src.pin("namedScreenAddsStageColumnsAndMatchesCrossValidate",
                             "res = patworks.modelSelection.screenPLS(stages, 1:3, X, y, Splits=splits, ...",
                             "testCase.verifyEqual(res.NumPipelines, 12);",
                             "testCase.verifyEqual(vars(1:6), [\"ModelID\", \"PipelineID\", \"Smoothing\", \"Scatter\", \"Scaling\", \"Recipe\"]);",
                             "testCase.verifyEqual(row.RMSECV, cv.PooledScore, RelTol=1e-12, AbsTol=1e-12);"),
            "orders": src.pin("unionOfStepOrdersScreensEachOrderExactly",
                              "plan = [first; second];",
                              "testCase.verifyEqual(res.NumPipelines, 8);",
                              "testCase.verifyEqual(row.RMSECV, cv.PooledScore, RelTol=1e-12, AbsTol=1e-12);",
                              "testCase.verifyEqual(sub.NumPipelines, 4);",
                              "testCase.verifyEqual(drawn.NumPipelines, 3);",
                              "Splits=splits, NJobs=1), 'patworks:modelSelection:AmbiguousPlanLabel');",
                              "Splits=splits, Exclude=@(c) false, NJobs=1), 'patworks:modelSelection:PlanOptions');"),
            "choose": src.pin("chooseRuleAndOneStandardErrorTolerance",
                              "RMSECVTolerance=0.5, MaxRatio=10, NJobs=1);",
                              "testCase.verifyEqual(chosen.NumComponents, min(sweet.NumComponents));",
                              "testCase.verifyEqual(chosen.RMSECV, min(sameLV.RMSECV));",
                              "testCase.verifyEqual(lowest.Models.RMSECV(lowest.BestModelID), min(sweet.RMSECV));",
                              "testCase.verifyEqual(fewest.Models.InSweetSpot, lowest.Models.InSweetSpot);",
                              "expected = std(cv.FoldScores) / sqrt(numel(splits));",
                              "testCase.verifyEqual(se.Thresholds.RMSECVStandardError, expected, RelTol=1e-10);",
                              "testCase.verifyEqual(se.Thresholds.RMSECVLimit, minRow.RMSECV + expected, RelTol=1e-12);",
                              "testCase.verifyEqual(se.Thresholds.RMSECVTolerance, expected / minRow.RMSECV, RelTol=1e-12);",
                              "'patworks:modelSelection:InvalidRMSECVTolerance');"),
            "interval": src.pin("intervalSelectorInAScreenIsRefittedPerFold",
                                "selector = patworks.featureSelection.IntervalPLSSelector(Strategy=\"single\", Width=10, ...",
                                "testCase.verifyEqual(res.Models.RMSECV(id), cv.PooledScore, RelTol=1e-12, AbsTol=1e-12);"),
            "covsel": src.pin("covSelStepIsLabelledByTopK",
                              "testCase.verifyEqual(label, \"CovSel(5)\");",
                              "testCase.verifyEqual(kind, \"selection\");",
                              "testCase.verifyTrue(ismember(\"CovSel(5)\", string(categories(res.Models.Wavelengths))));"),
            "empty": src.pin("emptySelectionFailsItsPipelineQuietly",
                             "stages.Wavelengths = {[], patworks.featureSelection.FoldPLSSelector(Method=\"sr\", Threshold=1e6)};",
                             "\"patworks:modelSelection:NoVariablesSelected\"));",
                             "Splits=splits, ErrorAction=\"error\", NJobs=1), 'patworks:modelSelection:NoVariablesSelected');"),
            "note": "The screens' data (syntheticSpectra) are MATLAB randn: the checks run on beer's calibration rows with venetian folds (4 for the named and order screens).",
        },
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; NaN is null; rows, columns and stages 0-based.",
        "covSel": covsel_cases(root),
        "recursivePLS": recursive_cases(root),
        "selectAssayBatch": assay_cases(root),
        "nextReferenceSample": reference_cases(root),
        "sampleParameters": sampling_cases(root),
        "randomSearch": random_search_cases(root),
        "selectionStability": stability_cases(root),
        "plsSelectionWorkflow": workflow_cases(root),
        "screening": plan_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/selection_workflows_patworks.json"
    target.write_text(json.dumps(clean(out), indent=1) + "\n")
    counts = {k: len(v) for k, v in out.items() if isinstance(v, list)}
    print(f"wrote {target.name}: " + ", ".join(f"{n} {k}" for k, n in counts.items())
          + f", screening plans and screens; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

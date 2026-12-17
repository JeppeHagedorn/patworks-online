#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the PLS-family completion into one fixture.

    python3 -I tools/extract_plsfam_fixtures.py /path/to/patworks

Covers BiasCorrectedRegressor / correctBias, FoldPLSSelector,
intervalPLSSearch, multiIntervalPLSSearch, intervalSteps and the interval
windows. PATworks has no JSON oracle for these: the inputs (deterministic
formulas such as cos(pi*(t-.5)*(1:12)/36)), options, expected selections,
values and error identifiers are written into the MATLAB tests. This script
transcribes them; every case quotes MATLAB lines that must occur verbatim in
the test (their line numbers are recorded), so an upstream change stops the
script instead of leaving a stale fixture. The data are the tests' own
expressions evaluated with NumPy; indices are converted to the port's
0-based convention (window 1 is 0, variable 9 is 8). Options keep the
tests' form: `Components=2` stays the number 2 (that count alone, as in
PATworks), lists stay lists.

Sources in the PATworks repository (tests/):
  CalibrationTransferDiagnosticsTest.m   correctBias: slope, bias, robust,
                                         constant response, degenerate slope
  FoldPLSSelectorTest.m                  FoldPLSSelector scores, supports,
                                         cross-validation, empty selection
  AxisAndBugFixesTest.m, Release013SelectionTest.m
                                         FoldPLSSelector option rules, TopK;
                                         physical intervals on a decreasing axis
  IntervalSelectionExpansionTest.m       intervalPLSSearch
  MultiIntervalSearchTest.m              multiIntervalPLSSearch strategies,
                                         budgets, mandatory/excluded variables
  NumericCountBoundaryTest.m             exhaustive search with tolerance 0
  PipelineScreeningTest.m                intervalSteps across widths
  SepSyxSlopeReportingTest.m             slope scoring has no direction
Not transcribed: cases that need MATLAB's randn (Release013 TopK and
coefficient data, SepSyxSlope data: the error case is kept with other data),
RobustPLS/HuberPLS/PLSDA supporting models, persistence, parallel pools,
work counters, the genetic strategy, PCA preprocessing.

Writes crates/patworks-core/tests/fixtures/plsfam_patworks.json, read by
crates/patworks-core/tests/plsfam_reference.rs and tools/check_plsfam.mjs.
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
        start = next((k for k, line in enumerate(self.lines)
                      if f"function {test}(" in line or (test.startswith("function ") and test in line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def rows(a):
    a = np.asarray(a, dtype=float)
    if a.ndim == 1:
        a = a[:, None]
    return a.tolist()


# ------------------------------------------------------------------ correctBias

def bias_cases(root):
    src = Source(root, "CalibrationTransferDiagnosticsTest.m")
    cases = []
    # biasCorrectionUsesIndependentModelPredictions: MLR().fit(X,X) on (-5:5)'
    # is the identity, so its predictions of C are C.
    C = np.arange(-3, 4.0)
    cases.append({
        "name": "independent model predictions",
        "source": src.pin("biasCorrectionUsesIndependentModelPredictions",
                          "X=(-5:5)';model=patworks.regression.MLR().fit(X,X);",
                          "C=(-3:3)';Y=(C-2)/3;",
                          "[corrected,stats]=patworks.regression.correctBias(model,C,Y);",
                          "testCase.verifyEqual(corrected.predict([4;7]),[2/3;5/3],AbsTol=1e-14);",
                          "testCase.verifyEqual(stats.Slope,3,AbsTol=1e-14);",
                          "testCase.verifyEqual(stats.Intercept,2,AbsTol=1e-14);"),
        "prediction": rows(C), "reference": rows((C - 2) / 3), "options": {},
        "newRaw": rows([4, 7]), "expect": {"corrected": rows([2 / 3, 5 / 3]), "slope": [3.0], "intercept": [2.0]},
        "absTol": 1e-14,
    })
    # biasPredictionInputIsExplicitForEqualWidths: model 2x, Input="predictions".
    p = np.arange(-3, 4.0)
    cases.append({
        "name": "predictions as input",
        "source": src.pin("biasPredictionInputIsExplicitForEqualWidths",
                          "X=(-5:5)';model=patworks.regression.MLR().fit(X,2*X);",
                          "predictions=(-3:3)';truth=(predictions-1)/2;",
                          "corrected=patworks.regression.correctBias(model,predictions,truth,Input=\"predictions\");",
                          "testCase.verifyEqual(corrected.predict([4;7]),[3.5;6.5],AbsTol=2e-14);"),
        "prediction": rows(p), "reference": rows((p - 1) / 2), "options": {},
        "newRaw": rows([8, 14]), "expect": {"corrected": rows([3.5, 6.5])}, "absTol": 2e-14,
    })
    X = np.arange(-5, 6.0)
    cases.append({
        "name": "offset only keeps the scale",
        "source": src.pin("biasOffsetOnlyRetainsScale",
                          "X=(-5:5)';model=patworks.regression.MLR().fit(X,X);",
                          "corrected=patworks.regression.correctBias(model,X,X-4,UseSlope=false);",
                          "testCase.verifyEqual(corrected.predict([2;3]),[-2;-1],AbsTol=1e-14);"),
        "prediction": rows(X), "reference": rows(X - 4), "options": {"useSlope": False},
        "newRaw": rows([2, 3]), "expect": {"corrected": rows([-2, -1])}, "absTol": 1e-14,
    })
    # biasCorrectionTreatsConstantResponseSeparately: identity MLR on two columns.
    Xc = np.column_stack([np.arange(-3, 4.0), [1, -2, 1, 0, 1, -2, 1]])
    Yc = np.column_stack([(Xc[:, 0] - 2) / 3, 5 * np.ones(7)])
    cases.append({
        "name": "constant response gets a bias only",
        "source": src.pin("biasCorrectionTreatsConstantResponseSeparately",
                          "[X,~]=calibrationData();model=patworks.regression.MLR().fit(X,X);",
                          "Y=[(X(:,1)-2)/3,5*ones(7,1)];",
                          "testCase.verifyEqual(stats.Slope,[3 1],AbsTol=1e-14);",
                          "testCase.verifyEqual(mean(corrected.predict(X),1),mean(Y,1),AbsTol=1e-14);")
        | {"helper": Source(root, "CalibrationTransferDiagnosticsTest.m").pin(
            "function [X,Y]=calibrationData", "X=[(-3:3)',[1;-2;1;0;1;-2;1]];Y=5+X*[2;.5];")},
        "prediction": Xc.tolist(), "reference": Yc.tolist(), "options": {},
        "newRaw": Xc.tolist(), "expect": {"slope": [3.0, 1.0], "correctedMean": Yc.mean(axis=0).tolist()},
        "absTol": 1e-14,
    })
    Xr = np.arange(-20, 21.0)
    pr = 2 + 1.5 * Xr
    pr[20] = 100
    cases.append({
        "name": "robust down-weights an isolated outlier",
        "source": src.pin("robustBiasDownweightsAnIsolatedCalibrationOutlier",
                          "X=(-20:20)';model=patworks.regression.MLR().fit(X,X);",
                          "predictions=2+1.5*X;predictions(21)=100;",
                          "testCase.verifyLessThan(abs(robust.Intercept-2),abs(ordinary.Intercept-2));",
                          "testCase.verifyLessThan(robust.Weights(21),.01);"),
        "prediction": rows(pr), "reference": rows(Xr), "options": {"method": "robust"},
        "compareOrdinary": True, "expect": {"interceptCloserTo": 2.0, "weightBelow": [20, 0.01]},
    })
    po = np.arange(-5, 6.0)
    po[5] = 100
    cases.append({
        "name": "robust offset only does not use the ordinary mean",
        "source": src.pin("robustOffsetOnlyDoesNotSilentlyUseOrdinaryMean",
                          "prediction=X;prediction(6)=100;",
                          "UseSlope=false,Method=\"robust\");",
                          "testCase.verifyEqual(statistics.Intercept,0,AbsTol=1e-13);",
                          "testCase.verifyEqual(statistics.Weights(6),0);",
                          "testCase.verifyTrue(statistics.Converged);"),
        "prediction": rows(po), "reference": rows(np.arange(-5, 6.0)),
        "options": {"useSlope": False, "method": "robust"},
        "expect": {"intercept": [0.0], "weightZero": 5, "converged": True}, "absTol": 1e-13,
    })
    X7 = np.arange(-3, 4.0)
    cases.append({
        "name": "zero prediction slope is refused",
        "source": src.pin("correctionRejectsZeroPredictionSlope",
                          "X=(-3:3)';model=patworks.regression.MLR().fit(X,X);",
                          "testCase.verifyError(@()patworks.regression.correctBias(model,ones(7,1),X,Input=\"predictions\"), ...",
                          "'patworks:regression:BiasDegenerateSlope');"),
        "prediction": rows(np.ones(7)), "reference": rows(X7), "options": {},
        "error": "patworks:regression:BiasDegenerateSlope",
    })
    return cases


# ------------------------------------------------------------------ FoldPLSSelector

def fold_pls_cases(root):
    src = Source(root, "FoldPLSSelectorTest.m")
    helper = src.pin("function [X,y,folds] = regressionData",
                     "coordinate = (1:24).';",
                     "X = [sin(coordinate/3),cos(coordinate/4),sin(coordinate/7), ...",
                     "cos(coordinate/2),sin(coordinate/5),coordinate/24];",
                     "y = 2*X(:,1)-X(:,2)+.25*X(:,3);",
                     "folds = mod(coordinate-1,3)+1;")
    c = np.arange(1, 25.0)
    X = np.column_stack([np.sin(c / 3), np.cos(c / 4), np.sin(c / 7), np.cos(c / 2), np.sin(c / 5), c / 24])
    y = 2 * X[:, 0] - X[:, 1] + .25 * X[:, 2]
    folds = (np.mod(c - 1, 3) + 1).astype(int)
    data = {"X": X.tolist(), "y": y.tolist(), "folds": (folds - 1).tolist()}
    cases = []
    for method in ["vip", "sr"]:
        cases.append({
            "name": f"{method}: scores of a PLS(2) fitted on the same rows",
            "source": src.pin("matchesManualTrainingOnlySelection",
                              "template = foldSelector(method);",
                              "model = supportModel().fit(X,y);",
                              "expected = originalSelector(method,model).fit(X);",
                              "testCase.verifyEqual(fitted.FeatureScores,expected.FeatureScores,AbsTol=0);") | {"helper": helper},
            "data": data, "selector": {"method": method, "threshold": 1, "components": 2, "scale": False},
            "expect": {"scoresOfSupportModel": True},
        })
        cases.append({
            "name": f"{method}: supports of a 1-LV model on a toy design",
            "source": src.pin("selectsNamesAxesAndInverseColumns",
                              "X = [-1 0;0 -1;1 0;0 1];",
                              "Method=method,Threshold=1,ModelFactory=@() ...",
                              "patworks.regression.PLS(NumComponents=1,Scale=false));",
                              "fitted = fitted.fit(X,2*X(:,1));",
                              "testCase.verifyEqual(fitted.getSupport(),[true false]);"),
            "data": {"X": [[-1, 0], [0, -1], [1, 0], [0, 1]], "y": [-2, 0, 2, 0]},
            "selector": {"method": method, "threshold": 1, "components": 1, "scale": False},
            "expect": {"support": [True, False]},
        })
        cases.append({
            "name": f"{method}: cross-validated pipeline equals the explicit fold-1 fits",
            "source": src.pin("cvMatchesExplicitSupportingSelectionAndFinalFits",
                              "template = predictionPipeline(method,0);",
                              "preprocessing = patworks.preprocessing.StandardScaler(WithStd=false);",
                              "supporting = supportModel().fit(training,y(rows));",
                              "selector = originalSelector(method,supporting,0).fit(training);",
                              "final = patworks.regression.PLS(NumComponents=1,Scale=false);",
                              "testCase.verifyEqual(actual.SplitPredictions{1},expected,AbsTol=2e-13);") | {"helper": helper},
            "data": data,
            "pipeline": [{"step": "StandardScaler", "WithStd": False},
                         {"step": "FoldPLSSelector", "Method": method, "Threshold": 0,
                          "SupportModel": {"NumComponents": 2, "Scale": False}}],
            "model": {"components": 1, "scale": False},
            "expect": {"fold": 0, "absTol": 2e-13},
        })
    cases.append({
        "name": "an infinite threshold keeps nothing",
        "source": src.pin("infiniteThresholdPreservesEmptySelectionBehavior",
                          "fitted = patworks.featureSelection.FoldPLSSelector(Threshold=Inf).fit(X,y);",
                          "testCase.verifyEqual(fitted.getSupport(),false(1,size(X,2)));",
                          "'patworks:featureSelection:NoFeaturesSelected');") | {"helper": helper},
        "data": data, "selector": {"method": "vip", "threshold": "Infinity", "components": 2, "scale": False},
        "expect": {"support": [False] * 6},
    })
    axis = Source(root, "AxisAndBugFixesTest.m")
    cases.append({
        "name": "sr and coefficient need a threshold or TopK",
        "source": axis.pin("foldPLSSelectorNeedsACutOffForSRAndCoefficients",
                           "testCase.verifyError(@() patworks.featureSelection.FoldPLSSelector(Method=\"sr\"), ...",
                           "testCase.verifyError(@() patworks.featureSelection.FoldPLSSelector(Method=\"coefficient\"), ...",
                           "'patworks:featureSelection:ThresholdRequired');",
                           "testCase.verifyEqual(vip.Threshold, 1);",
                           "sr = patworks.featureSelection.FoldPLSSelector(Method=\"sr\", TopK=3);"),
        "constructor": [
            {"options": {"method": "sr"}, "error": "patworks:featureSelection:ThresholdRequired"},
            {"options": {"method": "coefficient"}, "error": "patworks:featureSelection:ThresholdRequired"},
            {"options": {"method": "vip"}, "threshold": 1},
            {"options": {"method": "sr", "topK": 3}, "topK": 3},
        ],
    })
    rel = Source(root, "Release013SelectionTest.m")
    cases.append({
        "name": "TopK together with a threshold is refused",
        "source": rel.pin("vipAndSrTopKUseFittedScores", "t.verifyError(@()patworks.featureSelection.FoldPLSSelector(TopK=2,Threshold=1), ...",
                          "'patworks:featureSelection:InvalidTopK');"),
        "constructor": [{"options": {"method": "vip", "topK": 2, "threshold": 1},
                         "error": "patworks:featureSelection:InvalidTopK"}],
    })
    return cases


# ------------------------------------------------------------------ interval searches

def interval_cases(root):
    src = Source(root, "IntervalSelectionExpansionTest.m")
    helper = src.pin("function [X,y,folds,Xtest,ytest] = data",
                     "t = (1:36).';", "X = cos(pi*(t-.5)*(1:12)/36);",
                     "y = 2*X(:,2)-.4*X(:,3)+.01*X(:,11);", "folds = mod(t-1,3)+1;",
                     "tt = (1.5:3.1:34).';", "Xtest = cos(pi*(tt-.5)*(1:12)/36);")
    t = np.arange(1, 37.0)
    j = np.arange(1, 13.0)
    X = np.cos(np.pi * np.outer(t - .5, j) / 36)
    y = 2 * X[:, 1] - .4 * X[:, 2] + .01 * X[:, 10]
    folds = (np.mod(t - 1, 3)).astype(int)
    tt = np.arange(1.5, 34.0 + 1e-9, 3.1)
    Xt = np.cos(np.pi * np.outer(tt - .5, j) / 36)
    yt = 2 * Xt[:, 1] - .4 * Xt[:, 2] + .01 * Xt[:, 10]
    data = {"X": X.tolist(), "y": y.tolist(), "folds": folds.tolist(), "Xtest": Xt.tolist(), "ytest": yt.tolist()}
    cases = [
        {"name": "recovers the informative window", "kind": "single",
         "source": src.pin("recoversKnownInformativeIntervalAndPrediction",
                           "Width=4,Components=[1 2 3],FoldIDs=folds,ModelOptions=struct('Scale',false));",
                           "testCase.verifyEqual(actual.SelectedIndices,(1:4).');",
                           "testCase.verifyLessThan(actual.BestScore,.12);",
                           "testCase.verifyLessThan(sqrt(mean((actual.BestEstimator.predict(Xtest)-ytest).^2)),.12);") | {"helper": helper},
         "data": data, "options": {"width": 4, "components": [1, 2, 3]},
         "expect": {"selected": [0, 1, 2, 3], "bestScoreBelow": .12, "testRmseBelow": .12}},
        {"name": "the chosen score is the direct CV of the chosen window", "kind": "single",
         "source": src.pin("independentDirectCVAgreesWithSelectedError",
                           "Width=4,Components=[1 2],FoldIDs=folds,ModelOptions=struct('Scale',false));",
                           "expected = patworks.modelSelection.crossValidate(direct,X(:,1:4),y, ...",
                           "testCase.verifyEqual(actual.BestScore,expected.Score,AbsTol=2e-10);") | {"helper": helper},
         "data": data, "options": {"width": 4, "components": [1, 2]},
         "expect": {"bestScoreIsDirectCv": [0, 1, 2, 3], "absTol": 2e-10}},
        {"name": "a final partial window", "kind": "single",
         "source": src.pin("includesFinalPartialWindowAndUsesOnePathPerFold",
                           "actual = patworks.modelSelection.intervalPLSSearch(X(:,1:10),y, ...",
                           "testCase.verifyEqual(actual.Intervals{3},[9 10]);",
                           "testCase.verifyEqual(height(actual.Results),6);") | {"helper": helper},
         "data": data | {"columns": 10}, "options": {"width": 4, "components": [1, 2]},
         "expect": {"interval": [2, [8, 9]], "resultRows": 6}},
        {"name": "mandatory and excluded variables in original coordinates", "kind": "single",
         "source": src.pin("mandatoryAndExcludedVariablesUseOriginalCoordinates",
                           "Width=4,Components=1,FoldIDs=folds,MandatoryFeatures=12,ExcludedFeatures=4);",
                           "testCase.verifyTrue(all(cellfun(@(v) ismember(12,v),actual.Intervals)));",
                           "testCase.verifyFalse(any(cellfun(@(v) ismember(4,v),actual.Intervals)));",
                           "testCase.verifyTrue(ismember(12,actual.SelectedIndices));") | {"helper": helper},
         "data": data, "options": {"width": 4, "components": 1, "mandatoryFeatures": [11], "excludedFeatures": [3]},
         "expect": {"everyIntervalHas": 11, "noIntervalHas": 3, "selectedHas": 11}},
        {"name": "preprocessing is fitted before the window is cut", "kind": "single",
         "source": src.pin("preprocessingHappensBeforeRegionSelection",
                           "prefix = @(~) patworks.preprocessing.MeanFilter(Window=3);",
                           "expected = patworks.Pipeline({patworks.preprocessing.MeanFilter(Window=3), ...",
                           "testCase.verifyEqual(actual.BestEstimator.predict(X),expected.predict(X),AbsTol=1e-10);") | {"helper": helper},
         "data": data, "options": {"width": 4, "components": 1, "steps": [{"step": "MeanFilter", "Window": 3}]},
         "expect": {"refitEqualsPipeline": True, "absTol": 1e-10}},
        {"name": "contradictory variables", "kind": "single",
         "source": src.pin("rejectsContradictoryVariablesAndChangedWidth",
                           "Width=4,Components=1,FoldIDs=folds,MandatoryFeatures=3,ExcludedFeatures=3), ...",
                           "'patworks:modelSelection:IntervalFeatures');"),
         "data": data, "options": {"width": 4, "components": 1, "mandatoryFeatures": [2], "excludedFeatures": [2]},
         "error": "patworks:modelSelection:IntervalFeatures"},
        {"name": "width-changing preprocessing", "kind": "single",
         "source": src.pin("rejectsContradictoryVariablesAndChangedWidth",
                           "Width=4,Components=1,FoldIDs=folds,ErrorAction=\"error\", ...",
                           "PreprocessingFactory=@(~) patworks.preprocessing.IndexSelector(Features=1:6)), ...",
                           "'patworks:modelSelection:IntervalPreprocessingWidth');"),
         "data": data, "options": {"width": 4, "components": 1, "errorAction": "error",
                                   "steps": [{"step": "IndexSelector", "Features": [0, 1, 2, 3, 4, 5]}]},
         "error": "patworks:modelSelection:IntervalPreprocessingWidth"},
    ]

    msrc = Source(root, "MultiIntervalSearchTest.m")
    mhelper = msrc.pin("function [X,y,folds]=fixture",
                       "rows=(1:42).'; X=cos(pi*(rows-.5)*(1:12)/42);",
                       "y=4*X(:,1)-3*X(:,9)+.002*sin(rows);", "folds=mod((1:42).',3)+1;")
    r = np.arange(1, 43.0)
    MX = np.cos(np.pi * np.outer(r - .5, j) / 42)
    my = 4 * MX[:, 0] - 3 * MX[:, 8] + .002 * np.sin(r)
    mfolds = np.mod(r, 3).astype(int)  # mod((1:42)',3)+1, 0-based
    mdata = {"X": MX.tolist(), "y": my.tolist(), "folds": mfolds.tolist()}
    subsets = [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11], list(range(8)),
               [0, 1, 2, 3, 8, 9, 10, 11], list(range(4, 12))]
    cases += [
        {"name": "exhaustive equals independent all-subset CV", "kind": "multi",
         "source": msrc.pin("exhaustiveMatchesIndependentAllSubsetCrossValidation",
                            "Width=4,Components=1:3,FoldIDs=folds,Strategy='exhaustive',MaxIntervals=2);",
                            "testCase.verifyEqual(actual.BestScore,expected,AbsTol=1e-10);",
                            "testCase.verifyEqual(actual.SelectedIntervalIndices,[1 3]);",
                            "testCase.verifyEqual(actual.SelectedIndices,[1:4 9:12].');",
                            "testCase.verifyEqual(actual.EvaluatedCandidates,6);",
                            "subsets={1:4,5:8,9:12,1:8,[1:4 9:12],5:12};") | {"helper": mhelper},
         "data": mdata, "options": {"width": 4, "components": [1, 2, 3], "strategy": "exhaustive", "maxIntervals": 2},
         "expect": {"selectedIntervals": [0, 2], "selected": [0, 1, 2, 3, 8, 9, 10, 11], "evaluated": 6,
                    "bestScoreIsMinCvOver": subsets, "absTol": 1e-10}},
        {"name": "forward without stopping and backward keep windows 1 and 3", "kind": "multi",
         "source": msrc.pin("forwardAndBackwardRetainDisjointSignalRegions",
                            "Components=1:3,FoldIDs=folds,Strategy='forward',MaxIntervals=2,StopOnNoImprovement=false);",
                            "testCase.verifyEqual(forward.SelectedIntervalIndices,[1 3]);") | {"helper": mhelper},
         "data": mdata, "options": {"width": 4, "components": [1, 2, 3], "strategy": "forward", "maxIntervals": 2,
                                    "stopOnNoImprovement": False},
         "expect": {"selectedIntervals": [0, 2]}},
        {"name": "backward keeps windows 1 and 3", "kind": "multi",
         "source": msrc.pin("forwardAndBackwardRetainDisjointSignalRegions",
                            "Components=1:3,FoldIDs=folds,Strategy='backward',MaxIntervals=2);",
                            "testCase.verifyEqual(backward.SelectedIntervalIndices,[1 3]);") | {"helper": mhelper},
         "data": mdata, "options": {"width": 4, "components": [1, 2, 3], "strategy": "backward", "maxIntervals": 2},
         "expect": {"selectedIntervals": [0, 2]}},
    ]
    X3 = MX[:, :3]
    y3 = X3[:, 0] + X3[:, 2]
    d3 = {"X": X3.tolist(), "y": y3.tolist(), "folds": mfolds.tolist()}
    pin3 = msrc.pin("forwardInitializesAtMinimumAndSkipsInfeasibleSingletons",
                    "[X,~,folds]=fixture(); X=X(:,1:3); y=X(:,1)+X(:,3);",
                    "Components=2,FoldIDs=folds,MinIntervals=2,MaxIntervals=2);",
                    "Components=2,FoldIDs=folds,MaxIntervals=2);",
                    "testCase.verifyEqual(declared.SelectedIntervalIndices,[1 3]);",
                    "testCase.verifyEqual(adaptive.SelectedIntervalIndices,[1 3]);",
                    "testCase.verifyLessThan(declared.BestScore,1e-10);") | {"helper": mhelper}
    cases += [
        {"name": "forward starts at MinIntervals", "kind": "multi", "source": pin3, "data": d3,
         "options": {"width": 1, "components": 2, "minIntervals": 2, "maxIntervals": 2},
         "expect": {"selectedIntervals": [0, 2], "bestScoreBelow": 1e-10}},
        {"name": "forward skips infeasible singletons", "kind": "multi", "source": pin3, "data": d3,
         "options": {"width": 1, "components": 2, "maxIntervals": 2},
         "expect": {"selectedIntervals": [0, 2]}},
        {"name": "the first forward stage must fit the budget", "kind": "multi",
         "source": msrc.pin("minimumInitializationBudgetIsCheckedBeforeCallbacks",
                            "X,y,Width=3,Components=1,FoldIDs=folds,MinIntervals=2,MaxIntervals=2, ...",
                            "MaxCandidates=4,PreprocessingFactory=factory), ...",
                            "'patworks:modelSelection:IntervalBudget');"),
         "data": mdata, "options": {"width": 3, "components": 1, "minIntervals": 2, "maxIntervals": 2,
                                    "maxCandidates": 4},
         "error": "patworks:modelSelection:IntervalBudget"},
        {"name": "mandatory and excluded variables in combinations", "kind": "multi",
         "source": msrc.pin("mandatoryExcludedAndPhysicalAxisArePreserved",
                            "Components=1:2,FoldIDs=folds,MaxIntervals=2, ...",
                            "MandatoryFeatures=2,ExcludedFeatures=[3 12],Metadata=metadata, ...",
                            "PreprocessingFactory=@(~) patworks.preprocessing.StandardScaler());",
                            "testCase.verifyTrue(ismember(2,result.SelectedIndices));",
                            "testCase.verifyEmpty(intersect([3 12],result.SelectedIndices));"),
         "data": mdata, "options": {"width": 4, "components": [1, 2], "maxIntervals": 2,
                                    "mandatoryFeatures": [1], "excludedFeatures": [2, 11],
                                    "steps": [{"step": "StandardScaler"}]},
         "expect": {"selectedHas": 1, "selectedLacks": [2, 11]}},
        {"name": "the exhaustive budget is checked first", "kind": "multi",
         "source": msrc.pin("exhaustiveBudgetFailsBeforeAnyPreprocessorCallback",
                            "X,y,Width=4,Components=1:2,FoldIDs=folds,Strategy='exhaustive', ...",
                            "MaxIntervals=2,MaxCandidates=5,PreprocessingFactory=factory), ...",
                            "'patworks:modelSelection:IntervalBudget');"),
         "data": mdata, "options": {"width": 4, "components": [1, 2], "strategy": "exhaustive",
                                    "maxIntervals": 2, "maxCandidates": 5},
         "error": "patworks:modelSelection:IntervalBudget"},
        {"name": "a partial last window and failed rows", "kind": "multi",
         "source": msrc.pin("refitFalseAndPartialWindowsHaveExplicitResults",
                            "[X,y,folds]=fixture(); X=X(:,1:9);",
                            "Components=1:3,FoldIDs=folds,MaxIntervals=2,Refit=false);",
                            "testCase.verifyEqual(result.Intervals{3},9);",
                            "testCase.verifyTrue(all(result.SelectedIndices<=9));",
                            "testCase.verifyTrue(any(result.Results.Status==\"failed\"));"),
         "data": mdata | {"columns": 9}, "options": {"width": 4, "components": [1, 2, 3], "maxIntervals": 2},
         "expect": {"interval": [2, [8]], "selectedMax": 8, "someFailed": True}},
        {"name": "overlapping windows give unique columns", "kind": "multi",
         "source": msrc.pin("overlappingWindowsProduceUniqueOriginalColumns",
                            "result=patworks.modelSelection.multiIntervalPLSSearch(X,y,Width=6,Step=3, ...",
                            "testCase.verifyEqual(result.SelectedIndices,unique(result.SelectedIndices));"),
         "data": mdata, "options": {"width": 6, "step": 3, "components": [1, 2], "maxIntervals": 2},
         "expect": {"uniqueSelected": True}},
    ]
    nsrc = Source(root, "NumericCountBoundaryTest.m")
    rr = np.arange(1, 31.0)
    NX = np.cos(np.pi * np.outer(rr - .5, np.arange(1, 7.0)) / 30)
    ny = .01 * (NX[:, 0] - NX[:, 4])
    cases.append({
        "name": "exhaustive search with tolerance 0", "kind": "multi",
        "source": nsrc.pin("integerZeroToleranceCannotRoundCandidateLosses",
                           "rows=(1:30).'; X=cos(pi*(rows-.5)*(1:6)/30);",
                           "y=.01*(X(:,1)-X(:,5)); folds=mod(rows,3)+1;",
                           "Width=2,Components=1:2,FoldIDs=folds,Strategy='exhaustive', ...",
                           "MaxIntervals=2,ImprovementTolerance=0);"),
        "data": {"X": NX.tolist(), "y": ny.tolist(), "folds": np.mod(rr, 3).astype(int).tolist()},
        "options": {"width": 2, "components": [1, 2], "strategy": "exhaustive", "maxIntervals": 2,
                    "improvementTolerance": 0},
        "expect": {"runs": True},
    })
    ssrc = Source(root, "SepSyxSlopeReportingTest.m")
    cases.append({
        "name": "slope scoring has no ranking direction", "kind": "multi",
        "source": ssrc.pin("intervalSearchAndPermutationImportanceRejectSlope",
                           "X, y, Width=4, Components=1:2, Strategy=\"forward\", MaxIntervals=2, ...",
                           "Splits=splits, Scoring=\"slope\", NJobs=1), ...",
                           "'patworks:modelSelection:MissingDirection');"),
        "note": "The test's data come from MATLAB's randn; the error does not depend on them, so the MultiIntervalSearchTest fixture stands in.",
        "data": mdata, "options": {"width": 4, "components": [1, 2], "strategy": "forward", "maxIntervals": 2,
                                   "scoring": "slope"},
        "error": "patworks:modelSelection:MissingDirection",
    })
    return cases


def window_cases(root):
    psrc = Source(root, "PipelineScreeningTest.m")
    rsrc = Source(root, "Release013SelectionTest.m")
    return [
        {"name": "intervalSteps across two widths",
         "source": psrc.pin("intervalStepsProducesValidIndexSelectorsAcrossWidths",
                            "steps = patworks.modelSelection.intervalSteps(20, ...",
                            "Width=[5, 10], Step=[5, 10], Metadata=struct('XAxis', axis));",
                            "testCase.verifyEqual(numel(steps), 6); % 4 windows of width 5 + 2 windows of width 10"),
         "p": 20, "widths": [5, 10], "steps": [5, 10], "expect": {"count": 6}},
        {"name": "physical intervals on a decreasing axis",
         "source": rsrc.pin("physicalIntervalsRespectDecreasingCalibrationAxis",
                            "m=struct('XAxis',uint16([1210 1188 1180 1140 1100 1050]),'XAxisUnits',\"nm\");",
                            "ranges=[1179 1190;1050 1140];",
                            "t.verifyEqual(s.Intervals,{[2 3];[4 5 6]});",
                            "t.verifyError(@()patworks.modelSelection.intervalPLSSearch(X,y,args{:},Width=2), ...",
                            "'patworks:modelSelection:PhysicalIntervals');"),
         "p": 6, "axis": [1210, 1188, 1180, 1140, 1100, 1050], "units": "nm",
         "ranges": [[1179, 1190], [1050, 1140]], "expect": {"windows": [[1, 2], [3, 4, 5]],
                                                          "withWidthError": "patworks:modelSelection:PhysicalIntervals"}},
    ]


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; indices 0-based.",
        "bias": bias_cases(root),
        "foldPls": fold_pls_cases(root),
        "interval": interval_cases(root),
        "windows": window_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/plsfam_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['bias'])} bias, {len(out['foldPls'])} FoldPLSSelector, "
          f"{len(out['interval'])} interval-search and {len(out['windows'])} window cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of patworks.explain into one fixture.

    python3 -I tools/extract_explain_fixtures.py /path/to/patworks

PATworks' tests of the explanations (tests/Explain*Test.m) give models by
formula and what must come out of them: a hand-calculated loss, the closed form
of a linear model, a sum, an error. This script transcribes them. Every case
quotes MATLAB lines that must occur verbatim in the test (their line numbers
are recorded), so an upstream change stops the script instead of leaving a
stale fixture. Expected numbers that a test states as a formula are calculated
here from that formula with NumPy.

A model is { coef, offset, classes }, as the tests' own PredictionModel: scores
X*coef+offset, and with classes the label of the largest score.

Not transcribed: the state of MATLAB's global random stream, which nothing here
has; the metadata a gateway passes on (a dataset carries its axis itself);
ExplainSVMTest (needs MATLAB's toolbox); augmenters inside a fitted pipeline,
which this engine does not have; and the classes with randn data of
ExplainPLSDATest, whose statement is checked on other data.

Writes crates/patworks-core/tests/fixtures/explain_patworks.json, read by
tools/check_explain.mjs.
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
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def gateway(root):
    """PredictionGateway: each case a model, options (response counted from 0 here), rows and their output or an error."""
    test = Source(root, "ExplainGatewayTest.m")
    classification = Source(root, "ExplainClassificationTest.m")
    source = Source(root, "ExplainPLSDATest.m")
    X = [[1, 3], [4, 2]]
    three = [[1, 2], [3, 5], [4, 1]]
    ones = [[1, 1]] * 3
    both = {"coef": [[1, 0], [0, 2]], "offset": 0}
    named = {"coef": [[1, 0], [0, 1]], "offset": 0, "classes": ["zeta", "alpha"]}
    several = test.pin("multiresponseRequiresExplicitTarget", "@(X) [X(:,1),2*X(:,2)]);", "'patworks:explain:TargetRequired'", "Response=2);", "testCase.verifyEqual(chosen.predict([1 3;4 2]),[6;4]);")
    labels = test.pin("classScoresNeedLabelAndExactClassWidth", "'patworks:explain:ClassRequired'", "ClassLabel=\"missing\"", "'patworks:explain:ClassLabel'", "Invalid=\"wrongScores\"", "'patworks:explain:Prediction'")
    invalid = test.pin("invalidPredictionsFailBeforeExplanation", "explaintest.PredictionModel([1;2],Invalid=invalid)", "gateway.predict(ones(3,2))", "'patworks:explain:Prediction'")
    return [
        {"name": "a function of one number per row", "source": test.pin("explicitFunctionReturnsOneNumericTarget", "@(X) 2*X(:,1)-X(:,2));", "testCase.verifyEqual(gateway.predict([1 3;4 2]),[-1;6]);"),
         "model": {"coef": [[2], [-1]], "offset": 0}, "as": "function", "X": X, "values": [-1, 6]},
        {"name": "several responses and none chosen", "source": several, "model": both, "as": "function", "X": X, "error": "patworks:explain:TargetRequired"},
        {"name": "the second of two responses", "source": several, "model": both, "as": "function", "options": {"response": 1}, "X": X, "values": [6, 4]},
        {"name": "one row keeps its several responses", "source": test.pin("oneQueryRowKeepsItsMultipleResponseColumns", "@(X) [X(:,1),X(:,2)],Response=2);", "testCase.verifyEqual(gateway.predict([3 7]),7);"),
         "model": {"coef": [[1, 0], [0, 1]], "offset": 0}, "as": "function", "options": {"response": 1}, "X": [[3, 7]], "values": [7]},
        {"name": "a model that is not fitted", "source": test.pin("rejectsUnfittedTemplatesWithoutCallingFit", "IsFitted=false", "'patworks:explain:UnfittedModel'"), "as": "template", "error": "patworks:explain:UnfittedModel"},
        {"name": "the score of a class, in the order of the model's classes", "source": test.pin("actualClassOrderSelectsTheRequestedScore", "X=[1 2;3 5;4 1];", "explaintest.PredictionModel([1 4;2 -3],Classes=[\"zeta\";\"alpha\"]);", "ClassLabel=\"alpha\"", "testCase.verifyEqual(gateway.predict(X),4*X(:,1)-3*X(:,2));", "\"class-score\""),
         "model": {"coef": [[1, 4], [2, -3]], "offset": 0, "classes": ["zeta", "alpha"]}, "options": {"classLabel": "alpha"}, "X": three, "values": (np.array(three) @ [4, -3]).tolist(), "outputKind": "class-score"},
        {"name": "a classifier without a class", "source": labels, "model": named, "error": "patworks:explain:ClassRequired"},
        {"name": "a class the model does not have", "source": labels, "model": named, "options": {"classLabel": "missing"}, "error": "patworks:explain:ClassLabel"},
        {"name": "scores of another width than the classes", "source": labels, "model": {**named, "invalid": "wrongScores"}, "options": {"classLabel": "alpha"}, "X": ones, "error": "patworks:explain:Prediction"},
        *({"name": f"a prediction that is {what}", "source": invalid, "model": {"coef": [[1], [2]], "offset": 0, "invalid": what}, "X": ones, "error": "patworks:explain:Prediction"} for what in ["infinite", "wrongRows", "text"]),
        {"name": "a class score of a pipeline goes through its steps", "source": classification.pin("calibratedClassScoresApplyTheActualFittedPipelinePrefix", "X=[-3 2;-2 5;-1 1;1 -1;2 4;3 -2];", "patworks.preprocessing.StandardScaler()", "testCase.verifyEqual(gateway.predict(X),scores(:,2),AbsTol=1e-12);"),
         "as": "scaled classifier", "X": [[-3, 2], [-2, 5], [-1, 1], [1, -1], [2, 4], [3, -2]], "labels": ["zeta"] * 3 + ["alpha"] * 3, "options": {"classLabel": "alpha"}, "tol": 1e-12},
        {"name": "labels that are numbers", "source": classification.pin("explicitLabelGatewayRetainsNumericLabelsAndDefaultsToAccuracy", "explaintest.PredictionModel([-1 1],Classes=[10;80]);", "PredictionType=\"labels\"", "testCase.verifyEqual(gateway.predict([-1;2]),[10;80]);", "\"class-label\""),
         "model": {"coef": [[-1, 1]], "offset": 0, "classes": [10, 80]}, "options": {"predictionType": "labels"}, "X": [[-1], [2]], "labels": [10, 80], "outputKind": "class-label"},
        {"name": "a function that gives text where numbers are asked for", "source": classification.pin("numericFunctionCallbacksStillRequireNumericPredictions", "repmat(\"class\",size(X,1),1)", "'patworks:explain:Prediction'"), "model": {"coef": [[1], [2]], "offset": 0, "invalid": "text"}, "as": "function", "X": ones, "error": "patworks:explain:Prediction"},
        {"name": "a classifier with labels only", "source": source.pin("unsupportedContinuousInterfacesHaveAnActionableBoundary", "explaintest.LabelsOnlyModel(),ClassLabel=\"high\"", "'patworks:explain:ClassScoresUnavailable'"),
         "model": {"coef": [[1, 0], [0, 1]], "offset": 0, "classes": ["low", "high"], "invalid": "labelsOnly"}, "options": {"classLabel": "high"}, "X": ones, "error": "patworks:explain:ClassScoresUnavailable"},
        {"name": "the margin of two classes has the sign of the class", "source": source.pin("binaryMarginsUseTheActualFirstAndSecondClassSigns", "testCase.verifyEqual(first.predict(X),-expected,AbsTol=1e-12);", "testCase.verifyEqual(second.predict(X),expected,AbsTol=1e-12);"), "as": "two classes on beer", "tol": 1e-12},
        {"name": "more classes: the column of the class", "source": source.pin("multiclassScoresPreserveSortedActualLabelColumnMapping", "testCase.verifyEqual(gateway.predict(X),expected(:,2),AbsTol=1e-12);", "\"negative centroid distance\""), "as": "three classes on beer", "tol": 1e-12},
    ]


def importance(root):
    """permutationImportance: each case a model, spectra, reference values and options (columns counted from 0 here), and what must come out: a statement that check_explain.mjs knows by its name (`holds`), work, or an error."""
    test = Source(root, "ExplainPermutationTest.m")
    boundary = Source(root, "ExplainBoundaryTest.m")
    callback = Source(root, "ExplainCallbackBoundaryTest.m")
    determinism = Source(root, "ExplainDeterminismTest.m")
    classification = Source(root, "ExplainClassificationTest.m")
    first = {"coef": [[1], [0]], "offset": 0}
    linear = [[k, float(np.cos(k))] for k in range(1, 9)]
    groups = test.pin("overlappingGroupsAndUnspecifiedCallbackDirectionAreRejected", "@(X) X(:,1),X,ones(4,1),VariableGroups={[1 2],[2 3]}), ...", "'patworks:explain:Groups'", "@(X) X(:,1),X,ones(4,1),Scoring=@(truth,prediction) mean(truth-prediction)), ...", "'patworks:explain:Direction'")
    malformed = test.pin("malformedGroupsNamesAndFeaturesAreRejected", "f,X,y,VariableGroups=[1 2]),'patworks:explain:Groups');", 'f,X,y,VariableGroups={1,[2 3]},VariableGroupNames="only one"), ...', 'f,X,y,VariableGroups={1,[2 3]},VariableGroupNames=["peak",""]), ...')
    flat = {"model": {"coef": [[1], [0], [0]], "offset": 0}, "as": "function", "X": [[1, 1, 1]] * 4, "y": [1] * 4}
    four = {"model": {"coef": [[1]], "offset": 0}, "as": "function", "X": [[1], [2], [3], [4]], "y": [1, 2, 3, 4]}
    weights = callback.pin("callbackWeightsUseTheSharedValidationContract", "Direction=\"minimize\",SampleWeights=invalidWeights), ...", "'patworks:metrics:InvalidWeights'")
    signs = {"model": {"coef": [[-1, 1]], "offset": 0, "classes": ["low", "high"]}, "X": [[-1], [1]]}
    return [
        {"name": "a linear model: the squared error of the exchanged values, and nothing for a variable it does not use", "source": test.pin("knownLinearAndNullFeatureHaveHandCalculatedLosses", "X=[(1:8).',cos((1:8).')]; y=2*X(:,1);", "explaintest.PredictionModel([2;0]),X,y,Scoring=\"mse\",NumRepeats=3,Seed=19);", "expected=mean((2*reshape(X(result.RowPermutations,1),8,3)-y).^2,1);", "testCase.verifyEqual(result.Importance(1,:),expected,AbsTol=1e-12);", "testCase.verifyEqual(result.Importance(2,:),zeros(1,3));", "testCase.verifyEqual(result.BaselineScore,0);", "testCase.verifyEqual(result.Work.PredictionRows,8*(1+2*3));"),
         "model": {"coef": [[2], [0]], "offset": 0}, "X": linear, "y": [2 * row[0] for row in linear], "options": {"scoring": "mse", "numRepeats": 3, "seed": 19}, "holds": "squared error of the first column", "tol": 1e-12, "predictionRows": 8 * (1 + 2 * 3)},
        {"name": "two equal variables shuffled together: four times one of them", "source": test.pin("duplicatePredictorsMoveJointlyWithinDeclaredGroup", "X=repmat((1:8).',1,2); y=sum(X,2);", "Scoring=\"mse\",NumRepeats=3,Seed=7);", "VariableGroups={[1 2]},Scoring=\"mse\",NumRepeats=3,Seed=7);", "testCase.verifyEqual(grouped.Importance,4*separate.Importance(1,:),AbsTol=1e-12);"),
         "model": {"coef": [[1], [1]], "offset": 0}, "as": "function", "X": [[k, k] for k in range(1, 9)], "y": [2 * k for k in range(1, 9)], "options": {"scoring": "mse", "numRepeats": 3, "seed": 7}, "grouped": [[0, 1]], "holds": "four times", "tol": 1e-12},
        {"name": "rows change places within their block", "source": test.pin("rowBlocksConstrainExchangesAndPreserveCallerRNG", "X=[(1:9).',zeros(9,1)]; blocks=repelem((1:3).',3);", "RowBlocks=blocks,NumRepeats=4,Seed=91);", "testCase.verifyEqual(reshape(blocks(result.RowPermutations),9,4),repmat(blocks,1,4));"),
         "model": first, "as": "function", "X": [[k, 0] for k in range(1, 10)], "y": list(range(1, 10)), "options": {"rowBlocks": [1, 1, 1, 2, 2, 2, 3, 3, 3], "numRepeats": 4, "seed": 91}, "holds": "blocks"},
        {"name": "a score that is good when high has the sign of a loss", "source": test.pin("largerAndSmallerMetricsHaveTheSameDegradationSign", "X=(1:8).'; y=X;", "Scoring=\"mse\",NumRepeats=2,Seed=4);", "Scoring=@(truth,prediction) -mean((truth-prediction).^2), ...", "Direction=\"maximize\",NumRepeats=2,Seed=4);", "testCase.verifyEqual(score.Importance,loss.Importance,AbsTol=1e-12);", "testCase.verifyGreaterThan(score.MeanImportance,0);"),
         "model": {"coef": [[1]], "offset": 0}, "as": "function", "X": [[k] for k in range(1, 9)], "y": list(range(1, 9)), "options": {"scoring": "mse", "numRepeats": 2, "seed": 4}, "holds": "same as minus mse", "tol": 1e-12},
        {"name": "more predictions than allowed: refused before the first", "source": test.pin("budgetRejectsBeforeTheFirstPrediction", "f,ones(5,2),ones(5,1),NumRepeats=3,MaxEvaluations=34), ...", "'patworks:explain:Budget'", "testCase.verifyEqual(readCount(),0);"),
         "model": first, "as": "function", "X": [[1, 1]] * 5, "y": [1] * 5, "options": {"numRepeats": 3, "maxEvaluations": 34}, "error": "patworks:explain:Budget", "calls": 0},
        {"name": "one prediction more than allowed", "source": determinism.pin("integerRepeatCountsCannotSaturateThePreflightBudget", "predictor,reshape(1:200,100,2),(1:100).', ...", "NumRepeats=uint8(3),MaxEvaluations=699), ...", "'patworks:explain:Budget'", "testCase.verifyEqual(readCount(),0);"),
         "model": first, "as": "function", "X": [[k, k + 100] for k in range(1, 101)], "y": list(range(1, 101)), "options": {"numRepeats": 3, "maxEvaluations": 699}, "error": "patworks:explain:Budget", "calls": 0},
        {"name": "groups that overlap", "source": groups, **flat, "options": {"variableGroups": [[0, 1], [1, 2]]}, "error": "patworks:explain:Groups"},
        {"name": "a scoring function without a direction", "source": groups, **flat, "scoring": "mean difference", "error": "patworks:explain:Direction"},
        {"name": "groups that are no list of lists", "source": malformed, **flat, "options": {"variableGroups": [0, 1]}, "error": "patworks:explain:Groups"},
        {"name": "one name for two groups", "source": malformed, **flat, "options": {"variableGroups": [[0], [1, 2]], "variableGroupNames": ["only one"]}, "error": "patworks:explain:Groups"},
        {"name": "an empty name", "source": malformed, **flat, "options": {"variableGroups": [[0], [1, 2]], "variableGroupNames": ["peak", ""]}, "error": "patworks:explain:Groups"},
        {"name": "a scoring function that gives NaN", "source": boundary.pin("aMetricCallbackMustReturnOneFiniteRealScalar", "@(X) X,(1:4).',(1:4).',Scoring=@(~,~) NaN,Direction=\"minimize\"), ...", "'patworks:explain:Metric'"), **four, "scoring": "NaN", "options": {"direction": "minimize"}, "error": "patworks:explain:Metric"},
        {"name": "an error of the scoring function reaches the caller", "source": callback.pin("metricErrorsAlsoRestoreTheExactCallerStream", "@(X) X,(1:4).',(1:4).',Scoring=@failingMetric,Direction=\"minimize\"), ...", "'explaintest:MetricFailure'"), **four, "scoring": "failing", "options": {"direction": "minimize"}, "error": "explaintest:MetricFailure"},
        *({"name": f"weights {json.dumps(w)}", "source": weights, **four, "scoring": "zero", "options": {"direction": "minimize", "weights": w}, "error": "patworks:metrics:InvalidWeights"} for w in [[1, 1, 1], [-1, 1, 1, 1], [0, 0, 0, 0]]),
        {"name": "a scoring function gets the weights", "source": callback.pin("callbackWeightsAreValidatedColumnVectors", "X=(1:4).'; weights=[1;2;3;4];", "Scoring=@weightedMetric,Direction=\"minimize\",SampleWeights=weights.',NumRepeats=2);", "expected=sum(weights.*reshape(X(result.RowPermutations),4,2).^2,1)/sum(weights);", "testCase.verifyEqual(result.BaselineScore,sum(weights.*X.^2)/sum(weights),AbsTol=1e-12);", "testCase.verifyEqual(result.PermutedScores,expected,AbsTol=1e-12);"),
         **four, "y": [0] * 4, "scoring": "weighted", "options": {"direction": "minimize", "weights": [1, 2, 3, 4], "numRepeats": 2}, "holds": "weighted squares", "baselineScore": 10, "tol": 1e-12},
        {"name": "labels: the share of them that changes", "source": classification.pin("labelPermutationMeasuresActualStringClassificationAccuracy", "X=[[-3;-2;-1;1;2;3],cos((1:6).')];", "model=explaintest.PredictionModel([-1 1;0 0],Classes=[\"zeta\";\"alpha\"]);", "PredictionType=\"labels\",Scoring=\"accuracy\",NumRepeats=4,Seed=29);", "expected=mean(reshape(labels(result.RowPermutations),6,4)~=labels,1);", "testCase.verifyEqual(result.Importance(1,:),expected,AbsTol=1e-12);", "testCase.verifyEqual(result.Importance(2,:),zeros(1,4));", "testCase.verifyEqual(result.BaselineScore,1);", "testCase.verifyEqual(result.Direction,\"maximize\");"),
         "model": {"coef": [[-1, 1], [0, 0]], "offset": 0, "classes": ["zeta", "alpha"]}, "X": [[v, float(np.cos(k + 1))] for k, v in enumerate([-3, -2, -1, 1, 2, 3])], "labels": ["zeta"] * 3 + ["alpha"] * 3, "options": {"predictionType": "labels", "scoring": "accuracy", "numRepeats": 4, "seed": 29}, "holds": "labels changed", "baselineScore": 1, "direction": "maximize", "tol": 1e-12},
        {"name": "labels that are numbers, through a gateway: accuracy", "source": classification.pin("explicitLabelGatewayRetainsNumericLabelsAndDefaultsToAccuracy", "patworks.explain.permutationImportance(gateway,[-1;2],[10;80],NumRepeats=2);", "testCase.verifyEqual(result.Metric,\"accuracy\");", "testCase.verifyEqual(result.Provenance.OutputKind,\"class-label\");"),
         "model": {"coef": [[-1, 1]], "offset": 0, "classes": [10, 80]}, "gateway": {"predictionType": "labels"}, "X": [[-1], [2]], "labels": [10, 80], "options": {"numRepeats": 2}, "metric": "accuracy", "outputKind": "class-label"},
        {"name": "the score of a class is no label", "source": classification.pin("continuousClassScoresCannotMasqueradeAsAccuracyLabels", "model,[-1;1],[0;1],ClassLabel=\"high\",Scoring=\"accuracy\"), ...", "'patworks:explain:Metric'"), **signs, "options": {"classLabel": "high", "scoring": "accuracy", "reference": [0, 1]}, "error": "patworks:explain:Metric"},
    ]


def shapley(root):
    """permutationShapley: each case a model (or a `function` that check_explain.mjs knows by its name), the spectra, the background and options, and the parts, or an error."""
    test = Source(root, "ExplainShapleyTest.m")
    boundary = Source(root, "ExplainBoundaryTest.m")
    determinism = Source(root, "ExplainDeterminismTest.m")
    classification = Source(root, "ExplainClassificationTest.m")
    background, query, beta = np.array([[0, 1, 2], [2, 3, 4], [4, 5, 6]]), np.array([[5, 4, 3], [1, 2, 7]]), np.array([2, -3, 0])
    total = {"model": {"coef": [[1], [1], [1]], "offset": 0}, "as": "function", "X": [[1, 1, 1]] * 2, "background": [[0, 0, 0]] * 4}
    one = {"model": {"coef": [[1]], "offset": 0}, "as": "function"}
    partition = test.pin("completeFeaturePartitionAndHardBudgetsAreRequired", "@(X) sum(X,2),ones(2,3),zeros(4,3),VariableGroups={[1 2]}), ...", "'patworks:explain:GroupPartition'", "@(X) sum(X,2),ones(2,3),zeros(4,3),NumPermutations=5,MaxEvaluations=85), ...", "'patworks:explain:Budget'")
    limits = test.pin("queryAndBackgroundLimitsAreExplicitErrors", "@(X) X,ones(33,1),zeros(2,1)), 'patworks:explain:Limits');", "@(X) X,ones(1,1),zeros(65,1)), 'patworks:explain:Limits');")
    return [
        {"name": "a linear model: the distance from the mean background times the coefficient, in every order", "source": test.pin("linearModelHasExactAnalyticalGroupValues", "background=[0 1 2;2 3 4;4 5 6]; query=[5 4 3;1 2 7]; beta=[2;-3;0];", "explaintest.PredictionModel(beta,Offset=7),query,background,NumPermutations=5,Seed=8);", "testCase.verifyEqual(result.BaseValue,7+mean(background,1)*beta,AbsTol=1e-12);", "testCase.verifyEqual(result.Values,(query-mean(background,1)).*beta.',AbsTol=1e-12);", "testCase.verifyEqual(result.BaseValue+sum(result.Values,2),result.Prediction,AbsTol=1e-12);", "testCase.verifyEqual(result.StandardDeviation,zeros(2,3),AbsTol=1e-12);"),
         "model": {"coef": [[2], [-3], [0]], "offset": 7}, "X": query.tolist(), "background": background.tolist(), "options": {"numPermutations": 5, "seed": 8}, "baseValue": float(7 + background.mean(axis=0) @ beta), "values": ((query - background.mean(axis=0)) * beta).tolist(), "standardDeviation": [[0] * 3] * 2, "tol": 1e-12},
        {"name": "two variables as one group", "source": test.pin("duplicateChannelsCanBeExplainedAsOneCoherentGroup", "@(X) X(:,1).*X(:,2), ...", "[3 3],[0 0;2 2],VariableGroups={[1 2]},NumPermutations=3);", "testCase.verifyEqual(result.BaseValue,2); testCase.verifyEqual(result.Values,7);", "testCase.verifyEqual(result.Prediction,9);"),
         "function": "product", "X": [[3, 3]], "background": [[0, 0], [2, 2]], "options": {"variableGroups": [[0, 1]], "numPermutations": 3}, "baseValue": 2, "values": [[7]], "prediction": [9]},
        {"name": "a model that is not linear: the parts add up for every spectrum", "source": test.pin("nonlinearEfficiencyHoldsForEveryQuery", "@(X) X(:,1).*X(:,2)+sin(X(:,3)),[1 2 3;3 4 5], ...", "[0 0 0;2 1 3],NumPermutations=7,Seed=5);", "result.Prediction,AbsTol=2e-12);", '"empirical-interventional-group-permutation"', "testCase.verifyFalse(result.Conditional);"),
         "function": "product and sine", "X": [[1, 2, 3], [3, 4, 5]], "background": [[0, 0, 0], [2, 1, 3]], "options": {"numPermutations": 7, "seed": 5}, "repeatable": True, "tol": 2e-12},
        {"name": "one seed, one result", "source": test.pin("seededPathsAreRepeatableWithoutGlobalRNGChanges", "@(X) X(:,1).*X(:,2),[3 4],[0 0;1 2],NumPermutations=9,Seed=17);", "testCase.verifyEqual(second.Values,first.Values);"),
         "function": "product", "X": [[3, 4]], "background": [[0, 0], [1, 2]], "options": {"numPermutations": 9, "seed": 17}, "repeatable": True, "tol": 2e-12},
        {"name": "groups that leave a variable out", "source": partition, **total, "options": {"variableGroups": [[0, 1]]}, "error": "patworks:explain:GroupPartition"},
        {"name": "one prediction more than allowed", "source": partition, **total, "options": {"numPermutations": 5, "maxEvaluations": 85}, "error": "patworks:explain:Budget"},
        {"name": "33 spectra to explain", "source": limits, **one, "X": [[1]] * 33, "background": [[0]] * 2, "error": "patworks:explain:Limits"},
        {"name": "65 spectra in the background", "source": limits, **one, "X": [[1]], "background": [[0]] * 65, "error": "patworks:explain:Limits"},
        {"name": "whole numbers have a mean that is none", "source": boundary.pin("integerPredictionsArePromotedBeforeFractionalAveraging", "@(X) int32(X(:,1)), ...", "2,[0;1],NumPermutations=2);", "testCase.verifyEqual(result.BaseValue,.5);", "testCase.verifyEqual(result.Values,1.5);"),
         **one, "X": [[2]], "background": [[0], [1]], "options": {"numPermutations": 2}, "baseValue": 0.5, "values": [[1.5]]},
        {"name": "differences that are too large for a number", "source": boundary.pin("finitePointPredictionsCannotReturnOverflowedShapleyValues", "f=@(X) 1e308*sign(sum(X,2)-.5);", "f,[1 1],[0 0],NumPermutations=3), ...", "'patworks:explain:Numerics'"),
         "function": "large sign", "X": [[1, 1]], "background": [[0, 0]], "options": {"numPermutations": 3}, "error": "patworks:explain:Numerics"},
        {"name": "as many predictions as allowed", "source": determinism.pin("integerShapleyCountsKeepTheirExactWorkAndLinearTruth", "@(X) X(:,1)+2*X(:,2),[1 2],[0 0;1 1], ...", "NumPermutations=uint8(3),MaxEvaluations=uint8(9));", "testCase.verifyEqual(result.Values,[.5 3],AbsTol=1e-12);", "testCase.verifyEqual(result.Work.PredictionRows,9);"),
         "model": {"coef": [[1], [2]], "offset": 0}, "as": "function", "X": [[1, 2]], "background": [[0, 0], [1, 1]], "options": {"numPermutations": 3, "maxEvaluations": 9}, "values": [[0.5, 3]], "predictionRows": 9, "tol": 1e-12},
        {"name": "labels have no parts", "source": classification.pin("continuousEffectsRejectLabelsBeforeArithmetic", 'Classes=["low";"high"]);', "patworks.explain.permutationShapley(gateway,[2],[-1;1]), ...", "'patworks:explain:ContinuousRequired'"),
         "model": {"coef": [[-1, 1]], "offset": 0, "classes": ["low", "high"]}, "gateway": {"predictionType": "labels"}, "X": [[2]], "background": [[-1], [1]], "error": "patworks:explain:ContinuousRequired"},
    ]


def dependence(root):
    """partialDependence: each case a model, spectra and options (the feature counted from 0 here), and the grid and the curves, or an error."""
    test = Source(root, "ExplainEffectsTest.m")
    determinism = Source(root, "ExplainDeterminismTest.m")
    classification = Source(root, "ExplainClassificationTest.m")
    permutation = Source(root, "ExplainPermutationTest.m")
    X, grid = np.array([[1, 2], [3, 4], [5, 6]]), np.array([0, 2, 7])
    steps = np.linspace(0, 5, 5)
    total = {"coef": [[1], [1]], "offset": 0}
    return [
        {"name": "a linear model: a line for every spectrum and their mean", "source": test.pin("linearPartialDependenceAndICEHaveKnownValues", "X=[1 2;3 4;5 6]; grid=[0;2;7];", "@(X) 2*X(:,1)+3*X(:,2), ...", "X,Feature=1,Grid=grid);", "testCase.verifyEqual(result.ICE,2*grid.'+3*X(:,2),AbsTol=1e-12);", "testCase.verifyEqual(result.PartialDependence,2*grid+3*mean(X(:,2)),AbsTol=1e-12);", "testCase.verifyEqual(result.Work.PredictionRows,9);"),
         "model": {"coef": [[2], [3]], "offset": 0}, "as": "function", "X": X.tolist(), "options": {"feature": 0, "grid": grid.tolist()}, "grid": grid.tolist(), "ice": (2 * grid + 3 * X[:, 1:]).tolist(), "partialDependence": (2 * grid + 3 * X[:, 1].mean()).tolist(), "predictionRows": 9, "tol": 1e-12},
        {"name": "the raw values change before the first step of the pipeline", "source": test.pin("partialDependenceChangesRawCoordinatesThroughThePipeline", "X=[(1:20).',sin((1:20).')]; y=2*X(:,1)-X(:,2);", "patworks.regression.PLS(NumComponents=2,Scale=false)});", "Feature=1,Grid=[1;10]);", "altered=X; altered(:,1)=10;", "testCase.verifyEqual(result.ICE(:,2),fitted.predict(altered),AbsTol=1e-12);"),
         "as": "scaled pls", "X": [[k, float(np.sin(k))] for k in range(1, 21)], "y": [2 * k - float(np.sin(k)) for k in range(1, 21)], "options": {"feature": 0, "grid": [1, 10]}, "tol": 1e-12},
        {"name": "a variable with one value: a grid of one", "source": test.pin("constantFeatureUsesOneGridAndZeroALE", "X=[ones(6,1)*7,(1:6).'];", "patworks.explain.partialDependence(@(X) sum(X,2),X,Feature=1);", "testCase.verifyEqual(pdp.Grid,7);"),
         "model": total, "as": "function", "X": [[7, k] for k in range(1, 7)], "options": {"feature": 0}, "grid": [7]},
        {"name": "a variable of a group", "source": test.pin("groupedCoordinatesRequireAnExplicitJointEffectDesign", "X=ones(5,3);", "@(X) sum(X,2),X,Feature=1,VariableGroups={[1 2],3}), ...", "'patworks:explain:GroupedFeature'"),
         "model": {"coef": [[1], [1], [1]], "offset": 0}, "as": "function", "X": [[1, 1, 1]] * 5, "options": {"feature": 0, "variableGroups": [[0, 1], [2]]}, "error": "patworks:explain:GroupedFeature"},
        {"name": "more predictions than allowed: refused before the first", "source": test.pin("effectsHonorBudgetsBeforeCallbackAndPreserveRandomness", "@forbidden,ones(5,2),Grid=[1;2;3],MaxEvaluations=14), ...", "'patworks:explain:Budget'"),
         "model": total, "as": "function", "X": [[1, 1]] * 5, "options": {"grid": [1, 2, 3], "maxEvaluations": 14}, "error": "patworks:explain:Budget", "calls": 0},
        {"name": "the quantiles of 0 to 5, and as many predictions as allowed", "source": determinism.pin("integerGridCountsKeepExactLinearPartialDependence", "patworks.explain.partialDependence(@(X) 2*X, ...", "(0:5).',NumGridPoints=uint8(5),MaxEvaluations=uint8(30));", "testCase.verifyEqual(result.Grid,linspace(0,5,5).',AbsTol=1e-12);", "testCase.verifyEqual(result.PartialDependence,2*result.Grid,AbsTol=1e-12);", "testCase.verifyEqual(result.Work.PredictionRows,30);"),
         "model": {"coef": [[2]], "offset": 0}, "as": "function", "X": [[k] for k in range(6)], "options": {"numGridPoints": 5, "maxEvaluations": 30}, "grid": steps.tolist(), "partialDependence": (2 * steps).tolist(), "predictionRows": 30, "tol": 1e-12},
        {"name": "labels have no curve", "source": classification.pin("continuousEffectsRejectLabelsBeforeArithmetic", 'Classes=["low";"high"]);', "patworks.explain.partialDependence(gateway,[-1;1]), ...", "'patworks:explain:ContinuousRequired'"),
         "model": {"coef": [[-1, 1]], "offset": 0, "classes": ["low", "high"]}, "gateway": {"predictionType": "labels"}, "X": [[-1], [1]], "error": "patworks:explain:ContinuousRequired"},
        {"name": "a variable that is not there", "source": permutation.pin("malformedGroupsNamesAndFeaturesAreRejected", "patworks.explain.partialDependence(f,X,Feature=4), ...", "'patworks:explain:Feature'"),
         "model": {"coef": [[1], [0], [0]], "offset": 0}, "as": "function", "X": [[1, 1, 1]] * 4, "options": {"feature": 3}, "error": "patworks:explain:Feature"},
    ]


def effects(root):
    """accumulatedLocalEffects: each case a model, spectra and options, and the bins and the curve (None: an empty bin), or an error."""
    test = Source(root, "ExplainEffectsTest.m")
    boundary = Source(root, "ExplainALEBoundaryTest.m")
    determinism = Source(root, "ExplainDeterminismTest.m")
    classification = Source(root, "ExplainClassificationTest.m")
    centers = np.array([0.5 + (k + 0.5) * 2 / 3 for k in range(3)])
    return [
        {"name": "a variable with one value: no effect, and the model is not asked", "source": test.pin("constantFeatureUsesOneGridAndZeroALE", "X=[ones(6,1)*7,(1:6).'];", "patworks.explain.accumulatedLocalEffects(@(X) sum(X,2),X,Feature=1);", "testCase.verifyEqual(ale.Effects,0);", "testCase.verifyEqual(ale.BinCounts,6);", "testCase.verifyTrue(ale.ConstantFeature);"),
         "model": {"coef": [[1], [1]], "offset": 0}, "as": "function", "X": [[7, k] for k in range(1, 7)], "options": {"feature": 0}, "effects": [0], "binCounts": [6], "constantFeature": True, "calls": 0},
        {"name": "a linear model: its slope, and mean 0 over the rows", "source": test.pin("linearALEUsesObservedBinWeightsForCentering", "X=[(.5:1:3.5).',[1;5;-2;7]];", "@(X) 2*X(:,1)+3*X(:,2),X,Feature=1,Edges=0:4);", "testCase.verifyEqual(result.Effects,[-3;-1;1;3],AbsTol=1e-12);", "testCase.verifyEqual(result.BinCounts,ones(4,1));", "testCase.verifyEqual(sum(result.BinCounts.*result.Effects),0,AbsTol=1e-12);", "testCase.verifyEqual(result.Work.PredictionRows,8);"),
         "model": {"coef": [[2], [3]], "offset": 0}, "as": "function", "X": [[0.5, 1], [1.5, 5], [2.5, -2], [3.5, 7]], "options": {"feature": 0, "edges": [0, 1, 2, 3, 4]}, "effects": [-3, -1, 1, 3], "binCounts": [1] * 4, "predictionRows": 8, "tol": 1e-12},
        {"name": "empty bins part the curve", "source": test.pin("emptyALEBinsAreVisibleAndDisconnectedSegmentsAreCentered", "X=[.5;3.5];", "@(X) 2*X,X,Edges=0:4);", "testCase.verifyEqual(result.BinCounts,[1;0;0;1]);", "testCase.verifyTrue(all(isnan(result.Effects(2:3))));", "testCase.verifyEqual(result.Effects([1 4]),[0;0],AbsTol=1e-12);", "testCase.verifyTrue(result.HasGaps);", "testCase.verifyEqual(result.Segment,[1;0;0;2]);"),
         "model": {"coef": [[2]], "offset": 0}, "as": "function", "X": [[0.5], [3.5]], "options": {"edges": [0, 1, 2, 3, 4]}, "effects": [0, None, None, 0], "binCounts": [1, 0, 0, 1], "segment": [1, 0, 0, 2], "hasGaps": True, "tol": 1e-12},
        {"name": "equal quantiles are one edge", "source": test.pin("quantileTiesCollapseWithoutInventingEmptyEstimates", "patworks.explain.accumulatedLocalEffects(@(X) X.^2, ...", "[0;0;0;1;1;2;2;2],NumBins=7);", "testCase.verifyTrue(all(diff(result.Edges)>0));", "testCase.verifyEqual(sum(result.BinCounts),8);", "testCase.verifyTrue(all(isfinite(result.Effects(result.BinCounts>0))));"),
         "function": "square", "X": [[v] for v in [0, 0, 0, 1, 1, 2, 2, 2]], "options": {"numBins": 7}, "holds": "8 rows in bins that rise"},
        {"name": "a variable of a group", "source": test.pin("groupedCoordinatesRequireAnExplicitJointEffectDesign", "patworks.explain.accumulatedLocalEffects( ...", "@(X) sum(X,2),X,Feature=1,VariableGroups={[1 2],3}), ...", "'patworks:explain:GroupedFeature'"),
         "model": {"coef": [[1], [1], [1]], "offset": 0}, "as": "function", "X": [[1, 1, 1]] * 5, "options": {"feature": 0, "variableGroups": [[0, 1], [2]]}, "error": "patworks:explain:GroupedFeature"},
        {"name": "more predictions than allowed: refused before the first", "source": test.pin("effectsHonorBudgetsBeforeCallbackAndPreserveRandomness", "@forbidden,(1:5).',MaxEvaluations=9), ...", "'patworks:explain:Budget'"),
         "model": {"coef": [[1]], "offset": 0}, "as": "function", "X": [[k] for k in range(1, 6)], "options": {"maxEvaluations": 9}, "error": "patworks:explain:Budget", "calls": 0},
        {"name": "another width than the model's, also with one value", "source": boundary.pin("constantFeatureStillRequiresTheFittedRawWidth", "model=explaintest.PredictionModel([1;2]);", "model,ones(4,3),Feature=1), ...", "'patworks:explain:FeatureWidth'"),
         "model": {"coef": [[1], [2]], "offset": 0}, "X": [[1, 1, 1]] * 4, "options": {"feature": 0}, "error": "patworks:explain:FeatureWidth"},
        {"name": "differences whose sum is too large for a number", "source": boundary.pin("finiteBinDifferencesCannotReturnOverflowedEffects", "X=[.5 1;1.5 2;2.5 3];", "model=@(Z) 1e308*(Z(:,1)-Z(:,2)+.5);", "model,X,Feature=1,Edges=0:3), ...", "'patworks:explain:Numerics'"),
         "function": "large", "X": [[0.5, 1], [1.5, 2], [2.5, 3]], "options": {"feature": 0, "edges": [0, 1, 2, 3]}, "error": "patworks:explain:Numerics"},
        {"name": "three bins, and as many predictions as allowed", "source": determinism.pin("integerALEBinsKeepCountCenteredLinearEffects", "patworks.explain.accumulatedLocalEffects(@(X) 2*X, ...", "[.5;1.5;2.5],NumBins=uint8(3),MaxEvaluations=uint8(6));", "2*(result.BinCenters-mean(result.BinCenters)),AbsTol=1e-12);", "testCase.verifyEqual(result.BinCounts,ones(3,1));", "testCase.verifyEqual(result.Work.PredictionRows,6);"),
         "model": {"coef": [[2]], "offset": 0}, "as": "function", "X": [[0.5], [1.5], [2.5]], "options": {"numBins": 3, "maxEvaluations": 6}, "binCenters": centers.tolist(), "effects": (2 * (centers - centers.mean())).tolist(), "binCounts": [1] * 3, "predictionRows": 6, "tol": 1e-12},
        {"name": "labels have no curve", "source": classification.pin("continuousEffectsRejectLabelsBeforeArithmetic", 'Classes=["low";"high"]);', "patworks.explain.accumulatedLocalEffects(gateway,[-1;1]), ...", "'patworks:explain:ContinuousRequired'"),
         "model": {"coef": [[-1, 1]], "offset": 0, "classes": ["low", "high"]}, "gateway": {"predictionType": "labels"}, "X": [[-1], [1]], "error": "patworks:explain:ContinuousRequired"},
    ]


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "gateway": gateway(root),
        "importance": importance(root),
        "shapley": shapley(root),
        "dependence": dependence(root),
        "effects": effects(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/explain_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: " + ", ".join(f"{len(v)} cases of {k}" for k, v in out.items() if isinstance(v, list)) + f"; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

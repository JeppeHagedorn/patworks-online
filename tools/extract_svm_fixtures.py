#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the support vector machines into one fixture.

    python3 -I tools/extract_svm_fixtures.py /path/to/patworks

PATworks has no table of numbers for these models: its tests
(tests/SVMFamilyTest.m, NativeClassifiersTest.m, NativeModelIntegrationTest.m,
AuditModelFixesTest.m, ConstantChannelScalingTest.m) state data by formula, a solution known in closed form, the formulas of the
kernels, properties and errors. This script transcribes those whose data are
formulas. Every case quotes MATLAB lines that must occur verbatim in the test
(their line numbers are recorded), so an upstream change stops the script
instead of leaving a stale fixture. What a test computes from its data (a
kernel by its formula, a standard deviation) is computed here with NumPy.

Not transcribed: the data that MATLAB draws with mrg32k3a (twoBlobs,
threeBlobs, noisySine, gaussianCloud), which cannot be repeated without it.
The properties those tests state (optimality conditions, the nu-property) are
checked on data drawn by tools/make_svm_reference.py in the same shapes.

Writes crates/patworks-core/tests/fixtures/svm_patworks.json, read by
crates/patworks-core/tests/svm.rs and tools/check_svm.mjs.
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
        start = next((k for k, line in enumerate(self.lines) if test in line and ("function" in line or "properties" in line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def solver_cases(src):
    return [
        {
            "name": "one variable, two classes: weight 1, offset 0",
            "source": src.pin("solverMatchesAnIndependentDualSolutionForSmallProblems",
                              "X = [-2; -1; 1; 2];", "y = [-1; -1; 1; 1];",
                              "'Tolerance', 1e-10, 'MaxIterations', 1000, 'CacheSizeMB', 1, 'Formulation', \"standard\");",
                              "solution = patworks.internal.kernel.smoSolve(X, (1:4).', y, -ones(4, 1), 10 * ones(4, 1), ...",
                              "testCase.verifyEqual(w, 1, AbsTol=1e-8);", "testCase.verifyEqual(-solution.Rho, 0, AbsTol=1e-8);",
                              "testCase.verifyEqual(solution.Alpha, [0; 0.5; 0.5; 0], AbsTol=1e-8);"),
            "X": [[-2.0], [-1.0], [1.0], [2.0]], "y": [-1, -1, 1, 1], "p": [-1] * 4, "bound": [10] * 4,
            "kernel": "linear", "tolerance": 1e-10, "maxIterations": 1000, "cacheSizeMB": 1,
            "expect": {"alpha": [0, 0.5, 0.5, 0], "rho": 0, "weight": 1, "tol": 1e-8},
        },
    ]


def kernel_cases(src):
    A, B, s = np.array([[1, 2], [-1, 0.5], [0, 3]]), np.array([[0.5, -1], [2, 2]]), 1.7
    pin = lambda *lines: src.pin("polynomialAndSigmoidKernelsMatchTheirFormulas", "A = [1 2; -1 0.5; 0 3];", "B = [0.5 -1; 2 2];", "s = 1.7;", *lines)
    distance = (A[:, :1] - B[:, 0]) ** 2 + (A[:, 1:] - B[:, 1]) ** 2
    shared = {"A": A.tolist(), "B": B.tolist(), "scale": s, "tol": 1e-14}
    return [
        shared | {"kernel": "polynomial", "degree": 2, "coef0": 0.5, "K": ((A @ B.T / s**2 + 0.5) ** 2).tolist(),
                  "source": pin("testCase.verifyEqual(K, (A * B.' / s^2 + 0.5).^2, AbsTol=1e-14);")},
        shared | {"kernel": "sigmoid", "degree": 3, "coef0": -0.2, "K": np.tanh(A @ B.T / s**2 - 0.2).tolist(),
                  "source": pin("testCase.verifyEqual(K, tanh(A * B.' / s^2 - 0.2), AbsTol=1e-14);")},
        shared | {"kernel": "rbf", "degree": 3, "coef0": 1, "K": np.exp(-distance / (2 * s**2)).tolist(),
                  "source": pin("testCase.verifyEqual(K, exp(-distance / (2 * s^2)), AbsTol=1e-14);")},
    ]


def spectra(src):
    """spectra() of SVMFamilyTest: 20 made spectra of 8 channels, without random numbers."""
    n, p = 20, 8
    t, v = np.arange(1.0, n + 1)[:, None], np.arange(1.0, p + 1)[None, :]
    X = np.sin(0.37 * t @ v / p + 0.2 * v) + 0.3 * np.cos(0.9 * t + 0.5 * v) + 0.05 * t / n
    y = X @ np.linspace(1, -0.5, p) + 0.02 * np.sin(2.3 * t[:, 0])
    return {
        "source": src.pin("function d = spectra()", "n = 20; p = 8;", "t = (1:n).'; v = 1:p;",
                          "X = sin(0.37 * t * v / p + 0.2 * v) + 0.3 * cos(0.9 * t + 0.5 * v) + 0.05 * t / n;",
                          "y = X * linspace(1, -0.5, p).' + 0.02 * sin(2.3 * t);",
                          "d = patworks.SpectralData(X, Axis=1100 + 25 * (0:p-1), AxisName=\"Wavelength\", ..."),
        "axis": (1100 + 25 * np.arange(p)).tolist(), "X": X.tolist(), "y": y.tolist(),
        "tests": {
            "svr": src.pin("svrSpectralDataMatchesMatrixAndKeepsValueSemantics",
                           "testCase.verifyError(@() fromData.predict(d.X(:, 1:3)), 'patworks:estimator:FeatureMismatch');",
                           "testCase.verifyError(@() patworks.regression.SVR(KernelScale=-1), 'patworks:regression:KernelScale');"),
            "grid": src.pin("svrWorksInPipelineAndGridSearch",
                            "grid = patworks.modelSelection.parameterGrid(struct('BoxConstraint', [1 10], 'Epsilon', [0.05 0.2]));",
                            "factory = @(p) patworks.Pipeline({patworks.decomposition.PCA(NumComponents=3), ...",
                            "FoldIDs=repmat((1:4).', 5, 1), Scoring=\"rmse\", NJobs=1, ErrorAction=\"error\");",
                            "testCase.verifyEqual(height(result.Results), 4);"),
            "oneClass": src.pin("oneClassSvmSpectralDataAndErrors", "template = patworks.outliers.OneClassSVM(Nu=0.2);",
                                "testCase.verifyError(@() fromData.predict(d.X(:, 1:2)), 'patworks:estimator:FeatureMismatch');",
                                "'patworks:outliers:KernelScale');"),
        },
    }


def line_in_the_tube(src, audit):
    x = np.linspace(-1, 1, 30)
    y = 2 * x + 1
    return {
        "source": src.pin("epsilonSvrRecoversALinearSlopeInsideTheTube",
                          "x = linspace(-1, 1, 30).';", "y = 2 * x + 1;",
                          "model = patworks.regression.SVR(Kernel=\"linear\", Scale=false, BoxConstraint=100, ...",
                          "Epsilon=0.01, Tolerance=1e-7).fit(x, y);",
                          "testCase.verifyEqual(epsilon, 0.01 * std(y), RelTol=1e-12);",
                          "testCase.verifyLessThanOrEqual(abs(residual), epsilon + 1e-6);",
                          "testCase.verifyEqual(model.Coef, 2, AbsTol=2 * epsilon);",
                          "testCase.verifyEqual(model.Intercept, 1, AbsTol=2 * epsilon);",
                          "testCase.verifyEqual(model.predict(x), x * model.Coef.' + model.Intercept, AbsTol=1e-10);")
        | {"score": audit.pin("kernelModelsScoreARowOfResponses", "xs = linspace(-1, 1, 30).';", "ys = 2*xs + 1;",
                              "Epsilon=0.01, Tolerance=1e-7, NJobs=1), xs, ys);", "rSquared(ys, predict(svr, xs)), AbsTol=1e-10);")},
        "X": x[:, None].tolist(), "y": y.tolist(),
        "options": {"kernel": "linear", "scale": False, "boxConstraint": 100, "epsilon": 0.01, "tolerance": 1e-7},
        "expect": {"fittedEpsilon": 0.01 * np.std(y, ddof=1), "fittedEpsilonRelTol": 1e-12, "residualTol": 1e-6, "slope": 2, "intercept": 1, "linearTol": 1e-10},
    }


def constant_channels(src):
    t, s = np.arange(1.0, 25), np.arange(1.0, 5) + 0.5
    channels = lambda t: np.column_stack([np.sin(1.3 * t), np.cos(2.1 * t), np.sin(0.7 * t + 1)])
    X = channels(t)
    dead = np.concatenate([[0.1, 0.3, 0.7, 1.1, 3.3], 1000.1 + 0.1 * np.arange(12)])
    return {
        "source": src.pin("regressionIgnoresConstantChannels", "model = fit(estimator(), [X, dead], y);",
                          "testCase.verifyEqual(model.XScale(size(X, 2) + 1:end), ones(1, size(dead, 2)));",
                          "moved = dead(1:size(Xnew, 1), :) + 1e-9;", "reference.predict(Xnew), AbsTol=1e-6);")
        | {"estimator": src.pin("properties (TestParameter)", "'SVR', @() patworks.regression.SVR(Scale=true, Tolerance=1e-8), ..."),
           "oneClass": src.pin("supportVectorClassifiersIgnoreConstantChannels", "fit(patworks.outliers.OneClassSVM(), [X, dead])};",
                               "testCase.verifyEqual(models{k}.XScale(p + 1:end), ones(1, size(dead, 2)));"),
           "data": src.pin("function [X, y, Xnew] = trainingData()", "t = (1:24).';", "X = [sin(1.3*t), cos(2.1*t), sin(0.7*t + 1)];",
                           "y = X*[1; -2; 0.5] + 0.2*X(:, 1).^2;", "s = (1:4).' + 0.5;", "Xnew = [sin(1.3*s), cos(2.1*s), sin(0.7*s + 1)];",
                           "dead = repmat([0.1, 0.3, 0.7, 1.1, 3.3, 1000.1:0.1:1001.2], n, 1);")},
        "X": X.tolist(), "y": (X @ np.array([1, -2, 0.5]) + 0.2 * X[:, 0] ** 2).tolist(), "Xnew": channels(s).tolist(),
        "constant": dead.tolist(), "moved": 1e-9, "options": {"tolerance": 1e-8}, "tol": 1e-6,
    }


def median_heuristic(X):
    """median(pairDistances(X)) / sqrt(2), one pair of rows at a time as in the test."""
    distances = [np.linalg.norm(X[i] - X[j]) for i in range(len(X)) for j in range(i + 1, len(X))]
    return np.median(distances) / np.sqrt(2)


def three_classes():
    t = np.linspace(-0.25, 0.25, 12)
    level = np.full(12, 3.0)
    X = np.vstack([np.column_stack([-3 + t, 0 * t]), np.column_stack([3 + t, 0 * t]), np.column_stack([t, level])])
    return X, np.repeat([-3, 7, 21], 12)


def classifiers(native, family, constants, integration):
    """SVMDA: what the tests state for data given by formula. In the order of the tests."""
    line = [[-2.0], [-1.0], [1.0], [2.0]]
    X3, y3 = three_classes()
    Z3 = (X3 - X3.mean(axis=0)) / X3.std(axis=0, ddof=1)
    rows = np.arange(1.0, 601)
    many = np.column_stack([np.sin(rows / 7), np.cos(rows / 11), np.mod(rows, 13) / 13])
    used = many[np.round(np.linspace(1, 600, 500)).astype(int) - 1]
    t = np.linspace(-0.5, 0.5, 18)
    searched = np.vstack([np.column_stack([-2 + t, t**2]), np.column_stack([2 + t, t**2])])
    data = native.pin("function [X,y]=threeClasses()", "t=linspace(-.25,.25,12).';", "X=[[-3+t,zeros(12,1)];[3+t,zeros(12,1)];[t,3+zeros(12,1)]];",
                      "y=[repmat(-3,12,1);repmat(7,12,1);repmat(21,12,1)];")
    return {
        "linear": {
            "source": native.pin("svmLinearSolutionHasAnalyticalWeightAndZeroGap", "Scale=false,BoxConstraint=10,Tolerance=1e-7,NJobs=1);",
                                 "fitted=model.fit([-2;-1;1;2],[1;1;2;2]);", "testCase.verifyEqual(fitted.PairwiseWeights,-1,AbsTol=1e-7);",
                                 "testCase.verifyEqual(fitted.PairwiseIntercept,0,AbsTol=1e-7);", "testCase.verifyEqual(fitted.predict([-3;3]),[1;2]);",
                                 "testCase.verifyLessThan(fitted.Convergence{1}.DualityGap,1e-6);", "testCase.verifyLessThan(fitted.Convergence{1}.KKTResidual,1e-6);"),
            "X": line, "labels": [1, 1, 2, 2], "options": {"kernel": "linear", "scale": False, "boxConstraint": 10, "tolerance": 1e-7},
            "Xnew": [[-3], [3]], "expect": {"weight": -1, "intercept": 0, "tol": 1e-7, "labels": [1, 2], "gap": 1e-6, "kkt": 1e-6},
        },
        "centred": {
            "source": native.pin("linearSvmUsesTrainingCenterWithoutInterceptCancellation", "X=[-1;1];y=[1;2];queries=[-.5;-1/1024;0;1/1024;.5];offset=1e12;",
                                 "BoxConstraint=.1,Tolerance=1e-7,NJobs=1).fit(X,y);",
                                 "testCase.verifyEqual(actual.PairwiseMargins,expected.PairwiseMargins,AbsTol=1e-14);"),
            "X": [[-1], [1]], "labels": [1, 2], "options": {"scale": True, "boxConstraint": 0.1, "tolerance": 1e-7},
            "Xnew": [[-0.5], [-1 / 1024], [0], [1 / 1024], [0.5]], "offset": 1e12, "tol": 1e-14,
        },
        "tinyCost": {
            "source": native.pin("svmTinyBoxConstraintStillSolvesBoundedDual", "cost=1e-12;", 'BoxConstraint=cost,Tolerance=1e-7,NJobs=1).fit([-1;1],["a";"b"]);',
                                 "testCase.verifyEqual(model.PairwiseWeights,-2*cost,RelTol=1e-10);",
                                 "testCase.verifyEqual(model.BinaryModels{1}.Alpha,[cost;cost],RelTol=1e-10);",
                                 "testCase.verifyLessThan(model.Convergence{1}.DualityGap,1e-22);"),
            "X": [[-1], [1]], "labels": ["a", "b"], "options": {"scale": False, "boxConstraint": 1e-12, "tolerance": 1e-7},
            "expect": {"weight": -2e-12, "alpha": [1e-12, 1e-12], "relTol": 1e-10, "gap": 1e-22},
        },
        "unequalWeights": {
            "source": native.pin("svmUnequalClassBoundsRetainSmallFreeMultipliers", 'ClassWeights=[1e12 1],Tolerance=1e-7,NJobs=1).fit([-2;-1;1],["a";"a";"b"]);',
                                 "testCase.verifyEqual(model.PairwiseWeights,-1,AbsTol=1e-7);", "testCase.verifyEqual(model.PairwiseIntercept,0,AbsTol=1e-7);",
                                 "testCase.verifyLessThan(model.Convergence{1}.KKTResidual,1e-7);", "testCase.verifyLessThan(model.Convergence{1}.DualityGap,1e-6);"),
            "X": [[-2], [-1], [1]], "labels": ["a", "a", "b"], "options": {"scale": False, "classWeights": [1e12, 1], "tolerance": 1e-7},
            "expect": {"weight": -1, "intercept": 0, "tol": 1e-7, "gap": 1e-6, "kkt": 1e-7},
        },
        "translated": {
            "source": native.pin("svmRbfIsInvariantToLargeCommonTranslation", 'X=[0;1;2;3];y=["a";"a";"b";"b"];',
                                 "Scale=false,BoxConstraint=10,Tolerance=1e-7,NJobs=1).fit(1e9+X,y);",
                                 "testCase.verifyEqual(shifted.decisionFunction(1e9+X),first.decisionFunction(X),AbsTol=1e-8);"),
            "X": [[0], [1], [2], [3]], "labels": ["a", "a", "b", "b"], "options": {"kernel": "rbf", "scale": False, "boxConstraint": 10, "tolerance": 1e-7},
            "offset": 1e9, "tol": 1e-8,
        },
        "exclusiveOr": {
            "source": native.pin("svmRbfSeparatesNonlinearExclusiveOr", 'X=[-1 -1;-1 1;1 -1;1 1]; y=["same";"different";"different";"same"];',
                                 "Scale=false,KernelScale=1,BoxConstraint=10, ...", "testCase.verifyEqual(model.predict(X),y);"),
            "X": [[-1, -1], [-1, 1], [1, -1], [1, 1]], "labels": ["same", "different", "different", "same"],
            "options": {"kernel": "rbf", "scale": False, "kernelScale": 1, "boxConstraint": 10, "tolerance": 1e-7},
        },
        "duplicates": {
            "source": native.pin("svmDuplicateOppositeLabelsUseEndpointUpdates", "Tolerance=1e-7,NJobs=1).fit(zeros(6,2),[1;1;1;2;2;2]);", "report=model.diagnostics(zeros(2,2));",
                                 "testCase.verifyLessThan(model.Convergence{1}.EqualityResidual,1e-10);", "testCase.verifyLessThan(model.Convergence{1}.DualityGap,1e-6);"),
            "X": [[0, 0]] * 6, "labels": [1, 1, 1, 2, 2, 2], "options": {"scale": False, "tolerance": 1e-7}, "expect": {"equality": 1e-10, "gap": 1e-6},
        },
        "threeClasses": {
            "source": data | {
                "fit": native.pin("svmMulticlassRetainsOriginalLabelsAndCalibrationScaling", "testCase.verifyEqual(labels,y);", "testCase.verifyEqual(model.Classes,[-3;7;21]);",
                                  "testCase.verifyEqual(model.XMean,mean(X,1),AbsTol=1e-14);"),
                "width": native.pin("svmAutoKernelScaleIsTheMedianHeuristic", "median(pairDistances(Z))/sqrt(2),RelTol=1e-10);",
                                    "testCase.verifyEqual(fixed.decisionFunction(X),model.decisionFunction(X),AbsTol=1e-12);",
                                    "testCase.verifyError(@()patworks.classification.SVMDA(KernelScale=-1), ..."),
                "cache": native.pin("svmKernelCacheBudgetDoesNotChangeSolution", "Tolerance=1e-6,CacheSizeMB=8,NJobs=1).fit(X,y);", "Tolerance=1e-6,CacheSizeMB=.001,NJobs=1).fit(X,y);",
                                    "testCase.verifyEqual(bounded.decisionFunction(X),reference.decisionFunction(X),AbsTol=1e-7);"),
                "optimality": native.pin("function verifyCacheOptimality(testCase,model)", "testCase.verifyLessThan(cellfun(@(s)s.EqualityResidual,model.Convergence),1e-10);",
                                         "testCase.verifyLessThanOrEqual(cellfun(@(s)s.DualityGap,model.Convergence),30*model.Tolerance);"),
                "limit": native.pin("svmIterationLimitIsReportedTruthfully", "model=patworks.classification.SVMDA(MaxIterations=1,NJobs=1).fit(X,y);", "testCase.verifyFalse(model.Converged);"),
                "folds": native.pin("classifiersWorkAsPipelineFinalStepsAndCrossValidate", "pipeline=patworks.Pipeline({patworks.preprocessing.StandardScaler(), ...",
                                    "FoldIDs=repmat((1:3).',12,1),NJobs=1);", "testCase.verifyEqual(result.OutOfFoldPredictions,y);", "testCase.verifyEqual(result.MeanScore,1,AbsTol=1e-14);"),
            },
            "X": X3.tolist(), "labels": y3.tolist(), "expect": {"mean": X3.mean(axis=0).tolist(), "kernelScale": median_heuristic(Z3), "kernelScaleRelTol": 1e-10, "cacheTol": 1e-7},
        },
        "manyRows": {
            "source": native.pin("svmAutoKernelScaleSubsamplesLargeCalibrationSets", "rows=(1:600).';", "X=[sin(rows/7) cos(rows/11) mod(rows,13)/13];", "y=1+(X(:,1)>0);",
                                 "MaxIterations=50,NJobs=1).fit(X,y);", "used=X(round(linspace(1,600,500)),:);", "median(pairDistances(used))/sqrt(2),RelTol=1e-10);",
                                 "NJobs=1).fit(ones(4,2),[1;1;2;2]);", "testCase.verifyEqual(constant.FittedKernelScale,1);"),
            "rows": 600, "options": {"kernel": "rbf", "scale": False, "maxIterations": 50}, "expect": {"kernelScale": median_heuristic(used), "relTol": 1e-10},
        },
        "coupling": {
            "source": family.pin("pairwiseCouplingRecoversConsistentProbabilities", "p = [0.5 0.3 0.2; 0.1 0.6 0.3];", "R = p(:, pairs(:, 1)) ./ (p(:, pairs(:, 1)) + p(:, pairs(:, 2)));",
                                 "testCase.verifyEqual(P, p, AbsTol=5e-3);"),
            "p": [[0.5, 0.3, 0.2], [0.1, 0.6, 0.3]], "tol": 5e-3,
        },
        "constantChannels": {
            "source": constants.pin("supportVectorClassifiersIgnoreConstantChannels", "labels = double(y > median(y));",
                                    'models = {fit(patworks.classification.SVMDA(Kernel="rbf"), [X, dead], labels), ...',
                                    "testCase.verifyEqual(models{1}.predict([X, dead + 1e-9]), reference.predict(X));"),
        },
        "search": {
            "source": integration.pin("nativeClassifierSearchRefitsWinningFactory", "t=linspace(-.5,.5,18).';", "X=[[-2+t,t.^2];[2+t,t.^2]];",
                                      'y=[repmat("low",18,1);repmat("high",18,1)];', "candidates=struct('C',{.1,1});", "candidates,X,y,FoldIDs=repmat((1:3).',12,1), ...",
                                      "testCase.verifyEqual(search.BestEstimator.predict(X),y);", "testCase.verifyEqual(search.BestEstimator.Steps{2}.NumSamples,36);"),
            "X": searched.tolist(), "labels": ["low"] * 18 + ["high"] * 18, "costs": [0.1, 1], "folds": 3,
        },
        "refused": {
            "source": [family.pin("nuSvcRejectsInfeasibleNuAndCSettings", 'y(1:15) = "a";   % 15 a, 5 b: nu at most 2*5/20 = 0.5', "'patworks:classification:InfeasibleNu');",
                                  "'patworks:classification:ClassWeights');", "'patworks:classification:Solver');"),
                       family.pin("predictProbaNeedsAProbabilityModel", "testCase.verifyError(@() model.predictProba(X), 'patworks:classification:NoProbabilityModel');"),
                       native.pin("svmRejectsUnfittedAndMismatchedFeatures", "testCase.verifyError(@()model.fit([1;2],[1;1]),'patworks:classification:Classes');")],
            "sizes": [15, 5], "nu": 0.6, "limit": 0.5,
        },
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    family, constants = Source(root, "SVMFamilyTest.m"), Source(root, "ConstantChannelScalingTest.m")
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "solver": solver_cases(family),
        "kernels": kernel_cases(family),
        "spectra": spectra(family),
        "line": line_in_the_tube(family, Source(root, "AuditModelFixesTest.m")),
        "constantChannels": constant_channels(constants),
        "classifiers": classifiers(Source(root, "NativeClassifiersTest.m"), family, constants, Source(root, "NativeModelIntegrationTest.m")),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/svm_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

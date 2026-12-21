#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the wave-7 regressors into one fixture.

    python3 -I tools/extract_regressors_fixtures.py /path/to/patworks

Covers HuberPLS, KernelPLS, LocallyWeightedPLS, LSSVM, SBC, SPORT,
DomainInvariantPLS, MultiBlockRegressor and PredictionEnsemble. PATworks
has no numeric oracle for these: its tests state identities (HuberPLS with
TuningConstant=Inf is PLS; KernelPLS with a linear kernel is PLS; LS-SVM
equals the bordered kernel ridge system; ...), closed forms written in the
test, bounds and error identifiers. This script transcribes them; every
case quotes MATLAB lines that must occur verbatim in the test (their line
numbers are recorded), so an upstream change stops the script instead of
leaving a stale fixture. Indices are 0-based (sample 22 is 21; IndexSelector
Features=1 is column 0).

Data: where the test builds its data from formulas (HuberPLSTest's
calibration, LocalKernelModelsTest's linearData, LSSVMTest's spectra,
SubspaceRotationModelsTest's SBC designs, MultiBlockExpansionTest and
EnsembleExpansionTest), the formulas are evaluated with NumPy. KernelPLS's
nonlinear case uses RandStream('mt19937ar', Seed=3) rand, which NumPy's
legacy RandomState(3).random_sample reproduces (same Mersenne Twister and
init_genrand seeding, 53-bit doubles), filled in MATLAB's column order.
Tests whose data come from MATLAB's randn (Ziggurat) or mrg32k3a streams
(LSSVMTest's sampleData, SPORTRegressorTest, DomainInvariantPLSTest, SBC's
noiseFixture and the wide-ridge case) are transcribed with the same shapes
and formulas around substitute normal deviates from NumPy's
RandomState(<the test's seed>).standard_normal ("substituteData": true in
the case): the identities they assert hold for any such data, and the
closed-form expectations are recomputed here from the test's own MATLAB
expressions with NumPy.

Not transcribed: persistence (save/load), parallel pools, Metadata
functions (MetadataFunctionTransformer), physical-axis metadata errors,
"fitted template" and value-semantics checks (the JavaScript API has no
fitted templates), multi-response fits (the API carries one response),
SBC's NoiseCalibrationOnly (pw.sbc().fit takes no responses), and SPORT's
SpectralView validation of fitted or augmentation steps (steps in the API
are always unfitted specifications).

Writes crates/patworks-core/tests/fixtures/regressors_patworks.json, read by
crates/patworks-core/tests/regressors_patworks.rs and tools/check_regressors.mjs.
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


def vec(a):
    return np.asarray(a, dtype=float).ravel().tolist()


def matlab_rand(seed, n, p):
    """RandStream('mt19937ar','Seed',seed) rand(n,p): column-major fill."""
    return np.random.RandomState(seed).random_sample(n * p).reshape((p, n)).T


def substitute_normal(seed, *shapes):
    """Normal deviates in place of MATLAB's randn (not reproducible here)."""
    state = np.random.RandomState(seed)
    return [state.standard_normal(n * p).reshape((p, n)).T for (n, p) in shapes]


# ------------------------------------------------------------------ HuberPLS

def huber_cases(root):
    src = Source(root, "HuberPLSTest.m")
    helper = src.pin("function [x,y] = calibration", "q=(1:48)'/10;", "x=[q,sin(2*q),cos(3*q)];",
                     "y=3+2*q+sin(2*q)-.5*cos(3*q)+.03*sin(7*q);")
    q = np.arange(1, 49) / 10
    x = np.column_stack([q, np.sin(2 * q), np.cos(3 * q)])
    y = 3 + 2 * q + np.sin(2 * q) - .5 * np.cos(3 * q) + .03 * np.sin(7 * q)
    cases = []
    for scale in [True, False]:
        cases.append({
            "name": f"infinite tuning constant is PLS (scale {scale})",
            "kind": "equalsPls",
            "source": src.pin("unitWeightsMatchIndependentNativePLSPath",
                              "h = patworks.regression.HuberPLS(NumComponents=2,Scale=autoscale,TuningConstant=Inf).fit(x,y);",
                              "t.verifyEqual(h.TrainingWeights,ones(size(y)));",
                              "t.verifyEqual(h.NumIterations,1);",
                              "t.verifyEqual(h.predict(x),reference.predict(x),AbsTol=1e-9);",
                              "t.verifyEqual(h.Coef,reference.Coef,AbsTol=1e-10);") | {"helper": helper},
            "X": rows(x), "y": vec(y), "options": {"components": 2, "scale": scale, "tuningConstant": "Infinity"},
            "expect": {"weightsOnes": True, "converged": True, "iterations": 1, "predictTol": 1e-9, "coefTol": 1e-10},
        })
    y22 = y.copy()
    y22[21] += 11
    cases.append({
        "name": "three components equal weighted least squares at the returned weights",
        "kind": "weightedLeastSquares",
        "source": src.pin("fullComponentsMatchWeightedRegressionAtReturnedWeights",
                          "y(22)=y(22)+11;", "h=patworks.regression.HuberPLS(NumComponents=3,Scale=true).fit(x,y);",
                          "t.verifyEqual([h.Intercept;h.Coef(:)],solution,AbsTol=2e-8);",
                          "t.verifyLessThan(h.TrainingWeights(22),.05);",
                          "t.verifySize(h.transform(x),[size(x,1),3]);") | {"helper": helper},
        "X": rows(x), "y": vec(y22), "options": {"components": 3, "scale": True},
        "expect": {"absTol": 2e-8, "converged": True, "weightBelow": [21, 0.05], "scoreColumns": 3},
    })
    xo = np.arange(-15, 16.0)
    truth = 4 + .75 * xo
    corrupted = truth + .015 * np.cos(xo)
    corrupted[12] += 50
    x_new = np.array([-22.0, 0, 18])
    cases.append({
        "name": "a response outlier is down-weighted",
        "kind": "outlier",
        "source": src.pin("responseOutlierIsDownweightedWithoutUsingHoldout",
                          "x=(-15:15)'; truth=4+.75*x;", "corrupted=truth+.015*cos(x); corrupted(13)=corrupted(13)+50;",
                          "template=patworks.regression.HuberPLS(NumComponents=1);",
                          "ordinary=patworks.regression.PLS(NumComponents=1,Scale=false).fit(x,corrupted);",
                          "xNew=[-22;0;18]; clean=4+.75*xNew;",
                          "t.verifyLessThan(robust.TrainingWeights(13),.005);",
                          "t.verifyLessThan(norm(robust.predict(xNew)-clean),.02*norm(ordinary.predict(xNew)-clean));",
                          "t.verifyEqual(robust.predict(xNew(2)),batchPrediction(2),AbsTol=1e-12);"),
        "X": rows(xo), "y": vec(corrupted), "options": {"components": 1},
        "xNew": rows(x_new), "clean": vec(4 + .75 * x_new),
        "expect": {"converged": True, "weightBelow": [12, 0.005], "ratio": 0.02, "singleRowTol": 1e-12},
    })
    xc = np.column_stack([np.arange(1, 13.0), np.ones(12)])
    cases.append({
        "name": "a constant response stops with the intercept",
        "kind": "constant",
        "source": src.pin("constantResponseStopsWithInterceptAndNoComponents",
                          "x=[(1:12)' ones(12,1)]; y=3*ones(12,1);",
                          "h=patworks.regression.HuberPLS(NumComponents=2,Scale=true).fit(x,y);",
                          "t.verifyTrue(h.Converged); t.verifyEqual(h.NumComponentsFitted,0);",
                          "t.verifyEqual(h.Coef,[0 0]);t.verifyEqual(h.predict([19 4]),3);"),
        "X": rows(xc), "y": vec(3 * np.ones(12)), "options": {"components": 2, "scale": True},
        "query": [[19.0, 4.0]], "expect": {"converged": True, "fitted": 0, "coef": [0.0, 0.0], "prediction": 3.0, "weightsOnes": True},
    })
    y11 = y.copy()
    y11[10] += 30
    cases.append({
        "name": "the iteration limit keeps the weights of the actual fit",
        "kind": "iterationLimit",
        "source": src.pin("iterationLimitRetainsActualFitWeights",
                          "[x,y]=calibration; y(11)=y(11)+30;", "h=patworks.regression.HuberPLS(MaxIterations=1).fit(x,y);",
                          "t.verifyFalse(h.Converged); t.verifyEqual(h.TerminationReason,\"iteration-limit\");",
                          "t.verifyGreaterThan(h.WeightChange,.5); t.verifyEqual(h.TrainingWeights,ones(size(y)));") | {"helper": helper},
        "X": rows(x), "y": vec(y11), "options": {"maxIterations": 1},
        "expect": {"converged": False, "reason": "iteration-limit", "weightChangeAbove": 0.5, "weightsOnes": True},
    })
    y18 = y.copy()
    y18[17] += 20
    cases.append({
        "name": "cross-validation fits scaler and weights on training rows only",
        "kind": "crossValidation",
        "source": src.pin("crossValidationKeepsWeightsAndScalersInTrainingRows",
                          "[x,y]=calibration; y(18)=y(18)+20;",
                          "factory = @() patworks.Pipeline({patworks.preprocessing.StandardScaler(), ...",
                          "patworks.regression.HuberPLS(NumComponents=2)});",
                          "splits=patworks.modelSelection.makeSplits(numel(y),Method=\"contiguous\",NumFolds=3);",
                          "t.verifyEqual(cv.SplitPredictions{1},manual.predict(x(held,:)),AbsTol=1e-12);") | {"helper": helper},
        "X": rows(x), "y": vec(y18), "steps": [{"step": "StandardScaler"}], "options": {"components": 2},
        "split": {"method": "contiguous", "folds": 3}, "expect": {"fold": 0, "absTol": 1e-12},
    })
    cases.append({
        "name": "more components than variables are refused",
        "kind": "error",
        "source": src.pin("rejectsUnsupportedResponseShapeAndWidths",
                          "t.verifyError(@()m.fit(x(:,1),y),'patworks:regression:TooManyComponents');",
                          "t.verifyError(@()f.predict(x(:,1)),'patworks:estimator:FeatureMismatch');") | {"helper": helper},
        "X": rows(x[:, :1]), "y": vec(y), "options": {}, "error": "patworks:regression:TooManyComponents",
    })
    return cases


# ------------------------------------------------------------------ LocalKernelModelsTest data

def linear_data():
    n, p = 30, 12
    t = np.arange(1, n + 1.0)[:, None]
    v = np.arange(1, p + 1.0)[None, :]
    X = np.sin(0.37 * t * v / p + 0.2 * v) + 0.3 * np.cos(0.9 * t + 0.5 * v) + 0.05 * t / n
    y = X @ np.linspace(1, -0.5, p) + 0.02 * np.sin(2.3 * t[:, 0])
    s = np.arange(1, 7.0)[:, None] + 0.5
    Xnew = np.sin(0.37 * s * v / p + 0.2 * v) + 0.3 * np.cos(0.9 * s + 0.5 * v) + 0.05 * s / n
    return X, y, Xnew


def kernel_pls_cases(root):
    src = Source(root, "LocalKernelModelsTest.m")
    helper = src.pin("function [X, y, Xnew] = linearData",
                     "X = sin(0.37 * t * v / p + 0.2 * v) + 0.3 * cos(0.9 * t + 0.5 * v) + 0.05 * t / n;",
                     "y = X * linspace(1, -0.5, p).' + 0.02 * sin(2.3 * t);",
                     "Xnew = sin(0.37 * s * v / p + 0.2 * v) + 0.3 * cos(0.9 * s + 0.5 * v) + 0.05 * s / n;")
    X, y, Xnew = linear_data()
    data = {"X": rows(X), "y": vec(y), "Xnew": rows(Xnew)}
    cases = []
    for count in range(1, 5):
        cases.append({
            "name": f"linear kernel is PLS ({count} LVs)", "kind": "equalsPls",
            "source": src.pin("kernelPLSWithLinearKernelIsPLS",
                              "kernel = fit(patworks.regression.KernelPLS(NumComponents=count, Kernel=\"linear\"), X, y);",
                              "testCase.verifyEqual(kernel.predict(Xnew), reference.predict(Xnew), AbsTol=1e-8);",
                              "testCase.verifyEqual(kernel.predict(X), reference.predict(X), AbsTol=1e-8);") | {"helper": helper},
            **data, "options": {"components": count, "kernel": "linear"}, "pls": {"components": count, "scale": False},
            "expect": {"absTol": 1e-8},
        })
    cases.append({
        "name": "linear kernel with Scale=true is autoscaled PLS", "kind": "equalsPls",
        "source": src.pin("kernelPLSWithLinearKernelIsPLS",
                          "scaled = fit(patworks.regression.PLS(NumComponents=2, Scale=true), X, y);",
                          "kernel = fit(patworks.regression.KernelPLS(NumComponents=2, Kernel=\"linear\", Scale=true), X, y);",
                          "testCase.verifyEqual(kernel.predict(Xnew), scaled.predict(Xnew), AbsTol=1e-8);") | {"helper": helper},
        **data, "options": {"components": 2, "kernel": "linear", "scale": True}, "pls": {"components": 2, "scale": True},
        "expect": {"absTol": 1e-8},
    })
    cases.append({
        "name": "rbf scores are orthonormal and transform reproduces them", "kind": "orthonormal",
        "source": src.pin("kernelPLSScoresAreOrthonormalAndTransformMatches",
                          "model = fit(patworks.regression.KernelPLS(NumComponents=3, Kernel=\"rbf\"), X, y);",
                          "testCase.verifyEqual(T.' * T, eye(3), AbsTol=1e-10);",
                          "testCase.verifyEqual(model.transform(X), T, AbsTol=1e-8);",
                          "testCase.verifyGreaterThan(model.FittedKernelScale, 0);") | {"helper": helper},
        **data, "options": {"components": 3, "kernel": "rbf"}, "expect": {"gramTol": 1e-10, "transformTol": 1e-8},
    })
    Xr = matlab_rand(3, 60, 3) * 2 - 1
    yr = (Xr ** 2).sum(axis=1)
    cases.append({
        "name": "rbf and polynomial kernels fit a quadratic response", "kind": "nonlinear",
        "source": src.pin("kernelPLSFitsNonlinearResponse",
                          "stream = RandStream(\"mt19937ar\", \"Seed\", 3);",
                          "X = rand(stream, 60, 3) * 2 - 1;", "y = sum(X.^2, 2);",
                          "rbf = fit(patworks.regression.KernelPLS(NumComponents=6, Kernel=\"rbf\"), X, y);",
                          "poly = fit(patworks.regression.KernelPLS(NumComponents=6, Kernel=\"polynomial\", Degree=2), X, y);",
                          "testCase.verifyGreaterThan(rbf.score(X, y), linear.score(X, y) + 0.3);",
                          "testCase.verifyGreaterThan(poly.score(X, y), 0.99);"),
        "X": rows(Xr), "y": vec(yr),
        "models": {"linear": {"components": 3, "kernel": "linear"}, "rbf": {"components": 6, "kernel": "rbf"},
                   "poly": {"components": 6, "kernel": "polynomial", "degree": 2}},
        "expect": {"rbfOverLinear": 0.3, "polyAbove": 0.99},
    })
    cases.append({
        "name": "a negative kernel width is refused", "kind": "error",
        "source": src.pin("valueSemanticsAndErrors",
                          "testCase.verifyError(@() patworks.regression.KernelPLS(KernelScale=-1), ...",
                          "'patworks:regression:KernelScale');") | {"helper": helper},
        **data, "options": {"kernelScale": -1}, "error": "patworks:regression:KernelScale",
    })
    return cases


def lw_pls_cases(root):
    src = Source(root, "LocalKernelModelsTest.m")
    helper = src.pin("function [X, y, Xnew] = linearData",
                     "X = sin(0.37 * t * v / p + 0.2 * v) + 0.3 * cos(0.9 * t + 0.5 * v) + 0.05 * t / n;")
    X, y, Xnew = linear_data()
    data = {"X": rows(X), "y": vec(y), "Xnew": rows(Xnew)}
    pin = src.pin("lwplsWithEqualWeightsIsGlobalPLS",
                  "Localization=Inf, DistanceSpace=\"x\", NJobs=1), X, y);",
                  "Localization=1e12, NJobs=1), X, y);",
                  "Localization=Inf, Scale=true, Distance=\"mahalanobis\", NJobs=1), X, y);",
                  "testCase.verifyEqual(local.predict(Xnew), scaled, AbsTol=1e-8);") | {"helper": helper}
    cases = [
        {"name": "equal weights on the spectra give global PLS", "kind": "equalsPls", "source": pin, **data,
         "options": {"components": 3, "localization": "Infinity", "distanceSpace": "x"},
         "pls": {"components": 3, "scale": False}, "expect": {"absTol": 1e-8}},
        {"name": "very wide weights in score space give global PLS", "kind": "equalsPls", "source": pin, **data,
         "options": {"components": 3, "localization": 1e12}, "pls": {"components": 3, "scale": False},
         "expect": {"absTol": 1e-8}},
        {"name": "equal weights, autoscaled, Mahalanobis: autoscaled PLS", "kind": "equalsPls", "source": pin, **data,
         "options": {"components": 2, "localization": "Infinity", "scale": True, "distance": "mahalanobis"},
         "pls": {"components": 2, "scale": True}, "expect": {"absTol": 1e-8}},
        {"name": "neighbours, weights and components", "kind": "neighbors",
         "source": src.pin("lwplsNeighboursAndWeights",
                           "NumNeighbors=10, Localization=0.5, NJobs=1), X, y);",
                           "testCase.verifyEqual(max(details.Weights, [], 2), ones(size(Xnew, 1), 1));",
                           "testCase.verifyLessThanOrEqual(details.EffectiveNumNeighbors, 10 + 1e-12);",
                           "testCase.verifyEqual(details.NumComponentsUsed, 2 * ones(size(Xnew, 1), 1));",
                           "testCase.verifyEqual(details.NeighborIndices(1, 1), nearest);") | {"helper": helper},
         **data, "options": {"components": 2, "neighbors": 10, "localization": 0.5},
         "expect": {"k": 10, "effectiveMax": 10 + 1e-12, "componentsUsed": 2}},
    ]
    t = np.linspace(-1, 1, 60)
    Xc = np.column_stack([t, t ** 2 * 0, np.sin(3 * t)]) + 0.01 * np.cos(17 * t)[:, None] * np.ones((1, 3))
    yc = t ** 3 + t
    cases.append({
        "name": "a curved response is followed better than by global PLS", "kind": "curved",
        "source": src.pin("lwplsFollowsCurvedResponse",
                          "t = linspace(-1, 1, 60).';", "X = [t, t.^2 * 0, sin(3 * t)] + 0.01 * cos(17 * t) * [1 1 1];",
                          "y = t.^3 + t;", "NumNeighbors=12, DistanceSpace=\"x\", NJobs=1), X, y);",
                          "testCase.verifyLessThan(norm(local.predict(X) - y), norm(globalModel.predict(X) - y));"),
        "X": rows(Xc), "y": vec(yc), "options": {"components": 1, "neighbors": 12, "distanceSpace": "x"},
        "pls": {"components": 1, "scale": False},
    })
    cases.append({
        "name": "fifty components on 30 x 12 are refused", "kind": "error",
        "source": src.pin("valueSemanticsAndErrors", "NumComponents=50), X, y), 'patworks:regression:TooManyComponents');"),
        **data, "options": {"components": 50}, "error": "patworks:regression:TooManyComponents",
    })
    cases.append({
        "name": "a fractional neighbour count is refused", "kind": "error",
        "source": src.pin("valueSemanticsAndErrors",
                          "testCase.verifyError(@() patworks.regression.LocallyWeightedPLS(NumNeighbors=2.5), ...",
                          "'patworks:regression:NumNeighbors');"),
        **data, "options": {"neighbors": 2.5}, "error": "patworks:regression:NumNeighbors",
    })
    return cases


# ------------------------------------------------------------------ LSSVM

def gaussian(A, B, s):
    d = ((A[:, None, :] - B[None, :, :]) ** 2).sum(axis=2)
    return np.exp(-d / (2 * s * s))


def lssvm_sample(n):
    """sampleData(n) with substitute deviates (the test uses mrg32k3a)."""
    state = np.random.RandomState(31)
    X = 2 * state.random_sample((2, n)).T - 1
    y = np.sin(3 * X[:, 0]) + X[:, 1] + 0.05 * state.standard_normal(n)
    return X, y


def bordered(K, y, gamma):
    n = len(y)
    H = np.zeros((n + 1, n + 1))
    H[0, 1:] = 1
    H[1:, 0] = 1
    H[1:, 1:] = K + np.eye(n) / gamma
    return np.linalg.solve(H, np.concatenate([[0.0], y]))


def lssvm_cases(root):
    src = Source(root, "LSSVMTest.m")
    helper = src.pin("function [X, y] = sampleData", "X = 2 * rand(stream, n, 2) - 1;",
                     "y = sin(3 * X(:, 1)) + X(:, 2) + 0.05 * randn(stream, n, 1);")
    cases = []
    X, y = lssvm_sample(25)
    s, g = 0.8, 5.0
    sol = bordered(gaussian(X, X, s), y, g)
    query = np.array([[0.3, -0.2], [-0.9, 0.4]])
    cases.append({
        "name": "equals kernel ridge with an unpenalised bias", "kind": "kernelRidge", "substituteData": True,
        "source": src.pin("equalsKernelRidgeWithBias",
                          "model = patworks.regression.LSSVM(Gamma=regularisation, KernelScale=s, Scale=false).fit(X, y);",
                          "solution = H \\ [0; y];", "testCase.verifyEqual(model.Solver, \"cholesky\");",
                          "testCase.verifyEqual(model.Bias, solution(1), AbsTol=1e-10);",
                          "testCase.verifyEqual(sum(model.Alpha), 0, AbsTol=1e-10);") | {"helper": helper},
        "X": rows(X), "y": vec(y), "options": {"gamma": g, "kernelScale": s, "scale": False},
        "query": rows(query),
        "expect": {"solver": "cholesky", "bias": sol[0], "alpha": vec(sol[1:]),
                   "queryPredictions": vec(gaussian(query, X, s) @ sol[1:] + sol[0]), "absTol": 1e-10},
    })
    X, y = lssvm_sample(18)
    Y2 = X[:, 0] - 2 * X[:, 1] ** 2
    for kernel in ["rbf", "polynomial", "linear"]:
        for k, response in enumerate([y, Y2]):
            cases.append({
                "name": f"closed-form leave-one-out equals refits ({kernel}, response {k + 1})", "kind": "looRefits",
                "substituteData": True,
                "source": src.pin("closedFormLeaveOneOutEqualsExplicitRefits",
                                  "Y = [y, X(:, 1) - 2 * X(:, 2).^2];",
                                  "template = patworks.regression.LSSVM(Gamma=3, Kernel=kernel, KernelScale=1.1, ...",
                                  "testCase.verifyEqual(model.LOOResiduals, explicit, AbsTol=1e-9);",
                                  "testCase.verifyEqual(model.RMSELOO, sqrt(mean(explicit.^2, 1)), AbsTol=1e-9);") | {"helper": helper},
                "X": rows(X), "y": vec(response),
                "options": {"gamma": 3, "kernel": kernel, "kernelScale": 1.1, "degree": 2, "scale": False},
                "expect": {"absTol": 1e-9},
            })
    X, y = lssvm_sample(20)
    X3 = np.column_stack([X, X[:, 0] * X[:, 1]]) * 10 + 3
    cases.append({
        "name": "the linear kernel gives coefficients in original units", "kind": "linearCoef", "substituteData": True,
        "source": src.pin("linearKernelGivesOriginalUnitCoefficients",
                          "X = [X, X(:, 1) .* X(:, 2)] * 10 + 3;",
                          "model = patworks.regression.LSSVM(Kernel=\"linear\", Gamma=50).fit(X, y);",
                          "testCase.verifyEqual(model.predict(X), X * model.Coef.' + model.Intercept, AbsTol=1e-10);") | {"helper": helper},
        "X": rows(X3), "y": vec(y), "options": {"kernel": "linear", "gamma": 50}, "expect": {"absTol": 1e-10, "coefLength": 3},
    })
    X, y = lssvm_sample(15)
    K = np.tanh(X @ X.T / 0.3 ** 2 - 2)
    sol = bordered((K + K.T) / 2, y, 1e3)
    cases.append({
        "name": "an indefinite sigmoid kernel falls back to the bordered system", "kind": "kernelRidge",
        "substituteData": True,
        "source": src.pin("indefiniteKernelFallsBackToTheBorderedSystem",
                          "model = patworks.regression.LSSVM(Kernel=\"sigmoid\", Coef0=-2, KernelScale=0.3, ...",
                          "K = tanh(X * X.' / 0.3^2 - 2);",
                          "testCase.verifyEqual([model.Bias; model.Alpha], solution, AbsTol=1e-7 * max(1, norm(solution, Inf)));") | {"helper": helper},
        "X": rows(X), "y": vec(y), "options": {"kernel": "sigmoid", "coef0": -2, "kernelScale": 0.3, "gamma": 1e3, "scale": False},
        "expect": {"solverIn": ["cholesky", "lu"], "bias": sol[0], "alpha": vec(sol[1:]),
                   "absTol": 1e-7 * max(1.0, np.abs(sol).max())},
    })
    n, p = 20, 8
    t = np.arange(1, n + 1.0)[:, None]
    v = np.arange(1, p + 1.0)[None, :]
    Xs = np.sin(0.37 * t * v / p + 0.2 * v) + 0.3 * np.cos(0.9 * t + 0.5 * v) + 0.05 * t / n
    ys = Xs @ np.linspace(1, -0.5, p) + 0.02 * np.sin(2.3 * t[:, 0])
    spectra = src.pin("function d = spectra",
                      "X = sin(0.37 * t * v / p + 0.2 * v) + 0.3 * cos(0.9 * t + 0.5 * v) + 0.05 * t / n;",
                      "y = X * linspace(1, -0.5, p).' + 0.02 * sin(2.3 * t);")
    cases.append({
        "name": "a zero kernel width is refused", "kind": "error",
        "source": src.pin("errorsHaveIdentifiers",
                          "testCase.verifyError(@() patworks.regression.LSSVM(KernelScale=0), 'patworks:regression:KernelScale');") | {"helper": spectra},
        "X": rows(Xs), "y": vec(ys), "options": {"kernelScale": 0}, "error": "patworks:regression:KernelScale",
    })
    cases.append({
        "name": "one calibration row is refused", "kind": "error",
        "source": src.pin("errorsHaveIdentifiers",
                          "testCase.verifyError(@() template.fit(d.X(1, :), 1), 'patworks:regression:TooFewSamples');") | {"helper": spectra},
        "X": rows(Xs[:1]), "y": [1.0], "options": {}, "error": "patworks:regression:TooFewSamples",
    })
    cases.append({
        "name": "spectra fitted with the defaults (feature mismatch refused)", "kind": "featureMismatch",
        "source": src.pin("errorsHaveIdentifiers",
                          "testCase.verifyError(@() fitted.predict(d.X(:, 1:3)), 'patworks:estimator:FeatureMismatch');") | {"helper": spectra},
        "X": rows(Xs), "y": vec(ys), "options": {}, "error": "patworks:estimator:FeatureMismatch",
    })
    return cases


# ------------------------------------------------------------------ SBC

def sbc_cases(root):
    src = Source(root, "SubspaceRotationModelsTest.m")
    cases = []
    X = np.vstack([np.eye(4), -np.eye(4)]) * np.sqrt(7 / 2)
    g = np.array([1.0, 2, 0, 1])
    coef = g / (g @ g)
    cases.append({
        "name": "identity noise covariance: closed-form coefficients", "kind": "coef",
        "source": src.pin("sbcIdentityCovarianceHasClosedFormUnitResponse",
                          "X=[eye(4);-eye(4)]*sqrt(7/2);g=[1;2;0;1];",
                          "testCase.verifyEqual(model.Coef,g/(g.'*g),AbsTol=1e-12);",
                          "testCase.verifyEqual(model.UnitResponse,1,AbsTol=1e-13);",
                          "testCase.verifyEqual(model.Sensitivity,1/norm(model.Coef),AbsTol=1e-12);"),
        "X": rows(X), "options": {"analyteSpectrum": vec(g)},
        "expect": {"coef": vec(coef), "absTol": 1e-12, "unitResponse": 1.0, "unitTol": 1e-13, "sensitivity": True},
    })
    helper = src.pin("function [X,g]=noiseFixture",
                     "X=randn(stream,50,8)*chol(toeplitz(.7.^(0:7)))+[1 2 3 4 5 6 7 8];",
                     "g=exp(-((1:8).'-4).^2/3);")
    (Z,) = substitute_normal(67, (50, 8))
    toe = np.array([[.7 ** abs(i - j) for j in range(8)] for i in range(8)])
    Xn = Z @ np.linalg.cholesky(toe).T + np.arange(1, 9.0)
    gn = np.exp(-((np.arange(1, 9.0)) - 4) ** 2 / 3)
    ridge = .15
    S = np.cov(Xn, rowvar=False)
    S = S + ridge * np.trace(S) / 8 * np.eye(8)
    raw = np.linalg.solve(S, gn)
    cases.append({
        "name": "agrees with the dense covariance oracle (ridge 0.15)", "kind": "coef", "substituteData": True,
        "source": src.pin("sbcAgreesWithDenseCovarianceOracle",
                          "[X,g]=noiseFixture();ridge=.15;S=cov(X);S=S+ridge*trace(S)/size(X,2)*eye(size(X,2));",
                          "raw=S\\g;expected=raw/(g.'*raw);",
                          "testCase.verifyEqual(model.Coef,expected,AbsTol=1e-10);") | {"helper": helper},
        "X": rows(Xn), "options": {"analyteSpectrum": vec(gn), "regularization": ridge},
        "expect": {"coef": vec(raw / (gn @ raw)), "absTol": 1e-10},
    })
    Zw, gw = substitute_normal(39, (7, 30), (30, 1))
    gw = gw[:, 0]
    ridge = .2
    S = np.cov(Zw, rowvar=False)
    S = S + ridge * np.trace(S) / 30 * np.eye(30)
    raw = np.linalg.solve(S, gw)
    cases.append({
        "name": "a wide ridge includes the covariance null space", "kind": "coef", "substituteData": True,
        "source": src.pin("sbcWideRidgeIncludesCovarianceNullSpace",
                          "ridge=.2;S=cov(X);S=S+ridge*trace(S)/30*eye(30);raw=S\\g;expected=raw/(g.'*raw);",
                          "testCase.verifyEqual(model.Coef,expected,AbsTol=2e-10);",
                          "testCase.verifyEqual(model.UnitResponse,1,AbsTol=1e-12);"),
        "X": rows(Zw), "options": {"analyteSpectrum": vec(gw), "regularization": ridge},
        "expect": {"coef": vec(raw / (gw @ raw)), "absTol": 2e-10, "unitResponse": 1.0, "unitTol": 1e-12},
    })
    Xd = np.vstack([np.diag([3.0, 2, 1]), -np.diag([3.0, 2, 1])])
    gd = np.array([1.0, 2, 3])
    expected = np.array([1 / (18 / 5), 2 / (8 / 5), 0])
    expected = expected / (gd @ expected)
    cases.append({
        "name": "two noise components and a concentration offset", "kind": "coef",
        "source": src.pin("sbcNoiseSubspaceAndOffsetRemainFixed",
                          "X=[diag([3 2 1]);-diag([3 2 1])];g=[1;2;3];",
                          "NumNoiseComponents=2,ConcentrationOffset=5).fit(X);",
                          "expected=[1/(18/5);2/(8/5);0];expected=expected/(g.'*expected);",
                          "testCase.verifyEqual(model.Coef,expected,AbsTol=1e-12);",
                          "testCase.verifyEqual(model.predict([zeros(1,3);g.']),[5;6],AbsTol=1e-12);"),
        "X": rows(Xd), "options": {"analyteSpectrum": vec(gd), "numNoiseComponents": 2, "concentrationOffset": 5},
        "query": [[0.0, 0, 0], vec(gd)], "expect": {"coef": vec(expected), "absTol": 1e-12, "predictions": [5.0, 6.0]},
    })
    cases.append({
        "name": "an analyte outside the noise span is unidentifiable", "kind": "error",
        "source": src.pin("sbcRejectsUnidentifiableSignalAndSupervisedMisuse",
                          "X=[-1 0 0;1 0 0;0 -1 0;0 1 0];",
                          "first=patworks.regression.SBC(AnalyteSpectrum=[0;0;1]);",
                          "testCase.verifyError(@()first.fit(X),'patworks:regression:UnidentifiableSignal');"),
        "X": [[-1.0, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0]], "options": {"analyteSpectrum": [0.0, 0, 1]},
        "error": "patworks:regression:UnidentifiableSignal",
    })
    return cases


# ------------------------------------------------------------------ DomainInvariantPLS

def di_calibration():
    x, e, z = substitute_normal(44, (30, 5), (30, 1), (23, 5))
    y = x @ np.array([1.2, 1, .3, -.5, .2]) + .01 * e[:, 0]
    z[:, 0] = 4 * z[:, 0] + 2
    return x, y, z


def di_pls_cases(root):
    src = Source(root, "DomainInvariantPLSTest.m")
    helper = src.pin("function [x,y,z] = calibration", "x = randn(stream,30,5);",
                     "y = x*[1.2;1;.3;-.5;.2]+.01*randn(stream,30,1);", "z = randn(stream,23,5);", "z(:,1) = 4*z(:,1)+2;")
    x, y, z = di_calibration()
    data = {"X": rows(x), "y": vec(y), "target": rows(z), "substituteData": True}
    cases = []
    gamma = 12
    xs, xt, yc = x - x.mean(0), z - z.mean(0), y - y.mean()
    d, v = np.linalg.eigh(np.cov(xs, rowvar=False) - np.cov(xt, rowvar=False))
    penalty = v @ np.diag(np.abs(d)) @ v.T
    w = np.linalg.solve(np.eye(5) + gamma * penalty / (yc @ yc), xs.T @ yc)
    w = w / np.linalg.norm(w)
    ts = xs @ w
    slope = w * ((ts @ yc) / (ts @ ts))
    cases.append({
        "name": "one component matches the direct covariance solve", "kind": "closedForm", **data,
        "source": src.pin("oneComponentMatchesDirectCovarianceSolve", "gamma = 12;",
                          "w = (eye(size(x,2))+gamma*penalty/(yc.'*yc))\\(xs.'*yc);",
                          "t.verifyEqual(f.Coef,slope.',AbsTol=1e-11);",
                          "t.verifyEqual(f.SourceScoreVariance,var(ts),AbsTol=1e-11);",
                          "t.verifyEqual(f.TargetScoreVariance,var(xt*w),AbsTol=1e-11);") | {"helper": helper},
        "options": {"components": 1, "regularization": gamma},
        "expect": {"coef": vec(slope), "sourceScoreVariance": [float(np.var(ts, ddof=1))],
                   "targetScoreVariance": [float(np.var(xt @ w, ddof=1))], "absTol": 1e-11},
    })
    cases.append({
        "name": "zero penalty recovers source PLS", "kind": "zeroPenalty", **data,
        "source": src.pin("zeroPenaltyRecoversSourcePLS",
                          "fitted = patworks.regression.DomainInvariantPLS(NumComponents=3,Regularization=0).fit(x,y,z);",
                          "t.verifyEqual(fitted.Coef,reference.Coef,AbsTol=1e-10);",
                          "t.verifyEqual(fitted.predict(x,Domain=\"source\"),reference.predict(x),AbsTol=1e-10);",
                          "t.verifyEqual(fitted.predict(z),reference.predict(z-mean(z)+mean(x)),AbsTol=1e-10);") | {"helper": helper},
        "options": {"components": 3, "regularization": 0}, "pls": {"components": 3, "scale": False}, "expect": {"absTol": 1e-10},
    })
    (G,) = substitute_normal(551, (120, 5))
    q, _ = np.linalg.qr(G)
    cases.append({
        "name": "a wide calibration matches its intrinsic coordinates", "kind": "wide", **data,
        "source": src.pin("wideCalibrationMatchesIntrinsicCoordinates", "[q,~] = qr(randn(stream,120,5),0);",
                          "spec = patworks.regression.DomainInvariantPLS(NumComponents=3,Regularization=16);",
                          "t.verifyEqual(wide.predict(z*q.'),narrow.predict(z),AbsTol=1e-10);",
                          "t.verifyEqual(wide.Coef*q,narrow.Coef,AbsTol=1e-10);") | {"helper": helper},
        "q": rows(q), "options": {"components": 3, "regularization": 16}, "expect": {"absTol": 1e-10},
    })
    shifted = z[7] + 3
    cases.append({
        "name": "held-out rows cannot move the target centre", "kind": "heldOut", **data,
        "source": src.pin("heldOutRowsCannotChangeTargetCenterOrPrediction",
                          "shifted = z(8,:)+3;", "rows = [shifted;z(5,:)-11;shifted];",
                          "t.verifyEqual(preds([1;3]),repmat(fit.predict(shifted),2,1),AbsTol=1e-12);",
                          "t.verifyEqual(fit.TargetMean,mean(z,1));",
                          "t.verifyEqual(fit.predict(fit.TargetMean),mean(y),AbsTol=1e-12);") | {"helper": helper},
        "options": {}, "rows": rows(np.vstack([shifted, z[4] - 11, shifted])),
        "expect": {"absTol": 1e-12, "targetMean": vec(z.mean(0)), "meanTol": 1e-14, "yMean": float(y.mean())},
    })
    cases.append({
        "name": "the preprocessing is fitted on the source and applied to both", "kind": "prefix", **data,
        "source": src.pin("fitsIdenticalPrefixForBothDomains", "prefix = patworks.preprocessing.StandardScaler();",
                          "spec = patworks.regression.DomainInvariantPLS(Preprocessing=prefix,Regularization=9);",
                          "t.verifyEqual(automatic.predict(z),manual.predict(shared.transform(z)),AbsTol=1e-11);") | {"helper": helper},
        "steps": [{"step": "StandardScaler"}], "options": {"regularization": 9}, "expect": {"absTol": 1e-11},
    })
    flat = np.tile(np.arange(1, 6.0), (z.shape[0], 1))
    cases.append({
        "name": "the penalty aligns score variances; a flat target has none", "kind": "shift", **data,
        "source": src.pin("respondsToShiftAndHandlesFlatTarget",
                          "plain = patworks.regression.DomainInvariantPLS(NumComponents=1,Regularization=0).fit(x,y,z);",
                          "adapted = patworks.regression.DomainInvariantPLS(NumComponents=1,Regularization=100).fit(x,y,z);",
                          "flat = repmat([1 2 3 4 5],size(z,1),1);",
                          "t.verifyEqual(estimated.TargetScoreVariance,[0;0]);",
                          "t.verifyEqual(estimated.predict(flat),repmat(mean(y),size(z,1),1),AbsTol=1e-12);") | {"helper": helper},
        "flat": rows(flat), "expect": {"absTol": 1e-12, "yMean": float(y.mean())},
    })
    cases.append({
        "name": "a constant response fits no component", "kind": "constant", **data,
        "source": src.pin("constantResponseAndRefit", "g = f.fit(x,3*ones(size(y)),z);",
                          "t.verifyEqual(g.NumComponentsFitted,0);", "t.verifyEqual(g.predict(z),3*ones(size(z,1),1));") | {"helper": helper},
        "options": {}, "constant": 3.0,
    })
    errs = src.pin("rejectsIncompatibleInputs", "t.verifyError(@()spec.fit(x,y),'patworks:regression:TransferTarget');",
                   "t.verifyError(@()spec.fit(x,y,z(1,:)),'patworks:regression:TransferData');",
                   "t.verifyError(@()spec.fit(x,y,z(:,1:3)),'patworks:regression:TransferData');") | {"helper": helper}
    cases.append({"name": "one target row is refused", "kind": "error", **data, "source": errs, "options": {},
                  "target": rows(z[:1]), "error": "patworks:regression:TransferData"})
    cases.append({"name": "a target of another width is refused", "kind": "error", **data, "source": errs, "options": {},
                  "target": rows(z[:, :3]), "error": "patworks:regression:TransferData"})
    return cases


# ------------------------------------------------------------------ SPORT

def sport_spectra():
    x, e, z = substitute_normal(90, (24, 5), (24, 1), (9, 5))
    y = 3 + x @ np.array([.2, 2, -1, .7, .4]) + .01 * e[:, 0]
    return x, y, z


def sport_cases(root):
    src = Source(root, "SPORTRegressorTest.m")
    helper = src.pin("function [x,y,z] = spectra", "x = randn(stream,24,5);",
                     "y = 3+x*[.2;2;-1;.7;.4]+.01*randn(stream,24,1);", "z = randn(stream,9,5);")
    x, y, z = sport_spectra()
    data = {"X": rows(x), "y": vec(y), "Xnew": rows(z), "substituteData": True}
    sel = lambda j: [{"step": "IndexSelector", "Features": [j]}]  # noqa: E731
    cases = [{
        "name": "one raw view is centred PLS", "kind": "equalsPls", **data,
        "source": src.pin("oneRawViewMatchesCenteredPLS", "f = patworks.regression.SPORT({[]},NumComponents=3).fit(x,y);",
                          "t.verifyEqual(prediction,reference.predict(z),AbsTol=1e-10);",
                          "t.verifyEqual(prediction,mean(y)+part,AbsTol=1e-12);",
                          "t.verifyEqual(f.NumComponentsFitted,3);") | {"helper": helper},
        "views": [None], "components": [3], "pls": {"components": 3, "scale": False},
        "expect": {"absTol": 1e-10, "partTol": 1e-12, "fitted": [3]},
    }]
    x2, z2 = x.copy(), z.copy()
    x2[:, 1] = x2[:, 1] + 2 * x2[:, 0]
    z2[:, 1] = z2[:, 1] - 3 * z2[:, 0]
    y2 = 11 + x2[:, 0] + 2 * x2[:, 1]
    vv = x2[:, 0] - x2[:, 0].mean()
    uu = x2[:, 1] - x2[:, 1].mean()
    lst = lambda a, b: float((a @ b) / (a @ a))  # noqa: E731  (a single column: a\b)
    coeff1 = lst(vv, y2 - y2.mean())
    proj = lst(vv, uu)
    coeff2 = lst(uu - vv * proj, y2 - y2.mean() - vv * coeff1)
    fv = z2[:, 0] - x2[:, 0].mean()
    fu = z2[:, 1] - x2[:, 1].mean()
    cases.append({
        "name": "two correlated views match independent scalar regressions", "kind": "parts", "substituteData": True,
        "source": src.pin("twoCorrelatedViewsMatchIndependentScalarRegressions",
                          "x(:,2) = x(:,2)+2*x(:,1);", "z(:,2) = z(:,2)-3*z(:,1);", "y = 11+x(:,1)+2*x(:,2);",
                          "model = patworks.regression.SPORT({one,two}).fit(x,y);",
                          "t.verifyEqual(parts,[freshV*coeff1,(freshU-freshV*proj)*coeff2],AbsTol=1e-11);",
                          "t.verifyEqual(yp,11+z(:,1)+2*z(:,2),AbsTol=1e-11);",
                          "t.verifyEqual(model.predict(z(3,:)),yp(3),AbsTol=1e-12);",
                          "t.verifyLessThan(abs(model.Models{1}.XScores.'*model.Models{2}.XScores),1e-11);") | {"helper": helper},
        "X": rows(x2), "y": vec(y2), "Xnew": rows(z2), "views": [sel(0), sel(1)], "components": [1, 1],
        "expect": {"parts": rows(np.column_stack([fv * coeff1, (fu - fv * proj) * coeff2])),
                   "predictions": vec(11 + z2[:, 0] + 2 * z2[:, 1]), "absTol": 1e-11, "singleRow": 2, "singleTol": 1e-12,
                   "scoreProduct": 1e-11},
    })
    y3 = 2 * x[:, 0] + x[:, 2]
    cases.append({
        "name": "a redundant middle view leaves the later contribution intact", "kind": "parts", "substituteData": True,
        "source": src.pin("redundantMiddleViewLeavesLaterContributionIntact", "y = 2*x(:,1)+x(:,3);",
                          "f = patworks.regression.SPORT({one,one,three}).fit(x,y);",
                          "t.verifyEqual(f.NumComponentsFitted,[1 0 1]);",
                          "t.verifyEqual(parts(:,2),zeros(size(z,1),1));",
                          "t.verifyEqual(yp,2*z(:,1)+z(:,3),AbsTol=1e-11);") | {"helper": helper},
        "X": rows(x), "y": vec(y3), "Xnew": rows(z), "views": [sel(0), sel(0), sel(2)], "components": [1, 1, 1],
        "expect": {"fitted": [1, 0, 1], "zeroPart": 1, "predictions": vec(2 * z[:, 0] + z[:, 2]), "absTol": 1e-11},
    })
    cases.append({
        "name": "zero-count views are never fitted", "kind": "equalsPls", **data,
        "source": src.pin("zeroViewsAreNeverFittedOrTransformed",
                          "outside = patworks.preprocessing.IndexSelector(Features=900);",
                          "f = patworks.regression.SPORT({outside,[]},NumComponents=[0 2]).fit(x,y);",
                          "t.verifyEqual(parts(:,1),zeros(size(z,1),1));",
                          "t.verifyEqual(yp,ref.predict(z),AbsTol=1e-11);") | {"helper": helper},
        "views": [sel(899), None], "components": [0, 2], "pls": {"components": 2, "scale": False},
        "expect": {"absTol": 1e-11, "zeroPart": 0},
    })
    cases.append({
        "name": "a view with zero components only: the response mean", "kind": "interceptOnly", **data,
        "source": src.pin("zeroViewsAreNeverFittedOrTransformed",
                          "intercept = patworks.regression.SPORT({outside},NumComponents=0).fit(x,y);",
                          "t.verifyEqual(intercept.predict(z),repmat(mean(y),size(z,1),1));") | {"helper": helper},
        "views": [sel(899)], "components": [0], "expect": {"yMean": float(y.mean()), "absTol": 1e-14},
    })
    cases.append({
        "name": "a constant response fits no view", "kind": "constant", **data,
        "source": src.pin("constantResponseAndRefitClearPastModels",
                          "f = patworks.regression.SPORT({[],patworks.preprocessing.StandardScaler()}).fit(x,y);",
                          "g = f.fit(x,repmat(.3,size(y)));", "t.verifyEqual(g.NumComponentsFitted,[0 0]);",
                          "t.verifyEqual(g.predict(z),repmat(.3,size(z,1),1));") | {"helper": helper},
        "views": [None, [{"step": "StandardScaler"}]], "components": [1, 1], "constant": 0.3,
    })
    cases.append({
        "name": "cross-validation fits the views on training rows only", "kind": "crossValidation", **data,
        "source": src.pin("groupedValidationFitsViewsOnlyOnTrainingRows",
                          "factory = @() patworks.regression.SPORT({patworks.preprocessing.StandardScaler(),[]},NumComponents=[1 2]);",
                          "t.verifyEqual(cv.SplitPredictions{k},manual.predict(x(held,:),Metadata=meta),AbsTol=1e-11);") | {"helper": helper},
        "views": [[{"step": "StandardScaler"}], None], "components": [1, 2],
        "split": {"method": "venetian", "folds": 3}, "expect": {"absTol": 1e-11},
    })
    errs = src.pin("validatesViewTemplatesAndProblemDimensions",
                   "t.verifyError(@()patworks.regression.SPORT({[],[]},NumComponents=2),'patworks:regression:SPORTComponents');",
                   "m = patworks.regression.SPORT({[]},NumComponents=6);",
                   "t.verifyError(@()m.fit(x,y),'patworks:regression:TooManyComponents');") | {"helper": helper}
    cases.append({"name": "one count for two views is refused", "kind": "error", **data, "source": errs,
                  "views": [None, None], "components": [2], "error": "patworks:regression:SPORTComponents"})
    cases.append({"name": "six components on five variables are refused", "kind": "error", **data, "source": errs,
                  "views": [None], "components": [6], "error": "patworks:regression:TooManyComponents"})
    return cases


# ------------------------------------------------------------------ MultiBlockRegressor

def multiblock_cases(root):
    src = Source(root, "MultiBlockExpansionTest.m")
    helper = src.pin("function [blocks,y,ids,testBlocks,expected] = data", "t = linspace(-1.4,1.5,20).';",
                     "blocks.nir = struct('Data',[t,t.^2,t.^3]+[4 2 -1],'SampleIDs',ids);",
                     "blocks.raman = struct('Data',[2*flipud(t),flipud(t).^2]+[-3 9], ...",
                     "y = [2*t+.5*t.^2,t.^3-.2*t];", "u = [-1.1;-.2;.4;1.3];",
                     "expected = [2*u+.5*u.^2,u.^3-.2*u];")
    helper = {"data": helper, "estimator": src.pin("function model = estimator",
                                                   "model = patworks.regression.PLS(NumComponents=3,Scale=false);")}
    t = np.linspace(-1.4, 1.5, 20)
    ids = [f"s{k}" for k in range(1, 21)]
    nir = np.column_stack([t, t ** 2, t ** 3]) + [4, 2, -1]
    raman = np.column_stack([2 * t[::-1], t[::-1] ** 2]) + [-3, 9]
    u = np.array([-1.1, -.2, .4, 1.3])
    test_ids = [f"new{k}" for k in range(1, 5)]
    tnir = np.column_stack([u, u ** 2, u ** 3]) + [4, 2, -1]
    traman = np.column_stack([2 * u[::-1], u[::-1] ** 2]) + [-3, 9]
    data = {
        "blocks": {"nir": {"X": rows(nir), "ids": ids}, "raman": {"X": rows(raman), "ids": ids[::-1]}},
        "testBlocks": {"nir": {"X": rows(tnir), "ids": test_ids}, "raman": {"X": rows(traman), "ids": test_ids[::-1]}},
        "estimator": {"components": 3, "scale": False},
    }
    # The API carries one response: each column of y is a case of its own.
    ys = [2 * t + .5 * t ** 2, t ** 3 - .2 * t]
    exp = [2 * u + .5 * u ** 2, u ** 3 - .2 * u]
    cases = []
    for k in range(2):
        cases.append({
            "name": f"shuffled blocks predict in the first block's order (response {k + 1})", "kind": "predict", **data,
            "source": src.pin("shuffledBlocksPredictInFirstBlockSampleOrder",
                              "[predicted,actualIDs] = fitted.predict(testBlocks);",
                              "testCase.verifyEqual(predicted,expected,AbsTol=3e-10);",
                              "testCase.verifyEqual(actualIDs,testBlocks.nir.SampleIDs);") | {"helper": helper},
            "y": vec(ys[k]), "sampleIds": ids, "expect": {"predictions": vec(exp[k]), "ids": test_ids, "absTol": 3e-10},
        })
        cases.append({
            "name": f"unit-variance block scaling keeps the predictions (response {k + 1})", "kind": "predict", **data,
            "source": src.pin("blockScalingAndPersistenceDoNotChangeModelPredictions",
                              "Estimator=estimator(),BlockScaling='unit-variance'),blocks,y,SampleIDs=ids);",
                              "testCase.verifyTrue(all(fitted.BlockScale>0));") | {"helper": helper},
            "y": vec(ys[k]), "sampleIds": ids, "options": {"blockScaling": "unit-variance"},
            "expect": {"predictions": vec(exp[k]), "absTol": 3e-10, "blockScalePositive": True},
        })
        cases.append({
            "name": f"the response order follows explicit sample ids (response {k + 1})", "kind": "predict", **data,
            "source": src.pin("responseRowOrderIsTakenFromExplicitSampleIds",
                              "blocks,flipud(y),SampleIDs=flipud(ids));",
                              "testCase.verifyEqual(fitted.predict(testBlocks),expected,AbsTol=3e-10);") | {"helper": helper},
            "y": vec(ys[k][::-1]), "sampleIds": ids[::-1], "expect": {"predictions": vec(exp[k]), "absTol": 3e-10},
        })
    inner = {k: dict(v) for k, v in data["blocks"].items()}
    inner["raman"] = {"X": rows(raman[1:]), "ids": ids[::-1][1:]}
    cases.append({
        "name": "an inner join reports the samples it kept", "kind": "predict", **data, "blocks": inner,
        "source": src.pin("explicitInnerJoinReportsWhichSamplesWereRetained",
                          "Estimator=estimator(),Join='inner'),blocks,y,SampleIDs=ids);",
                          "testCase.verifyEqual(numel(fitted.TrainingSampleIDs),numel(ids)-1);",
                          "testCase.verifyFalse(ismember(\"s20\",fitted.TrainingSampleIDs));",
                          "testCase.verifyEqual(fitted.predict(testBlocks),expected,AbsTol=3e-10);") | {"helper": helper},
        "y": vec(ys[0]), "sampleIds": ids, "options": {"join": "inner"},
        "expect": {"predictions": vec(exp[0]), "absTol": 3e-10, "trainingCount": 19, "notTrained": "s20"},
    })
    cases.append({
        "name": "a strict join refuses a missing sample", "kind": "error", **data, "blocks": inner,
        "source": src.pin("strictAlignmentRejectsMissingSamples",
                          "blocks.raman.Data = blocks.raman.Data(2:end,:);",
                          "'patworks:regression:SampleIDsMismatch');") | {"helper": helper},
        "y": vec(ys[0]), "sampleIds": ids, "error": "patworks:regression:SampleIDsMismatch",
    })
    tr = traman[::-1]
    cases.append({
        "name": "transform uses the calibration block means", "kind": "transform", **data,
        "source": src.pin("transformUsesCalibrationBlockMeans",
                          "[actual,actualIDs] = fitted.transform(testBlocks);",
                          "raman = flipud(testBlocks.raman.Data);",
                          "testCase.verifyEqual(actual,expected,AbsTol=1e-13);") | {"helper": helper},
        "y": vec(ys[0]), "sampleIds": ids,
        "expect": {"matrix": rows(np.column_stack([tnir - nir.mean(0), tr - raman.mean(0)])), "ids": test_ids, "absTol": 1e-13},
    })
    narrow = {k: dict(v) for k, v in data["testBlocks"].items()}
    narrow["nir"] = {"X": rows(tnir[:, :2]), "ids": test_ids}
    narrow["raman"] = {"X": rows(np.column_stack([traman, np.ones(4)])), "ids": test_ids[::-1]}
    cases.append({
        "name": "block widths cannot be exchanged", "kind": "predictError", **data, "testBlocks": narrow,
        "source": src.pin("individualBlockFeatureWidthsCannotBeExchanged",
                          "testBlocks.nir.Data = testBlocks.nir.Data(:,1:2);",
                          "'patworks:regression:BlockFeatureMismatch');") | {"helper": helper},
        "y": vec(ys[0]), "sampleIds": ids, "error": "patworks:regression:BlockFeatureMismatch",
    })
    dup = {k: dict(v) for k, v in data["testBlocks"].items()}
    dup_ids = list(test_ids[::-1])
    dup_ids[1] = dup_ids[0]
    dup["raman"] = {"X": rows(traman), "ids": dup_ids}
    cases.append({
        "name": "duplicate sample ids are refused", "kind": "predictError", **data, "testBlocks": dup,
        "source": src.pin("duplicateIdsAndMissingNamedBlocksAreRejected",
                          "testBlocks.raman.SampleIDs(2) = testBlocks.raman.SampleIDs(1);",
                          "'patworks:regression:DuplicateSampleIDs');") | {"helper": helper},
        "y": vec(ys[0]), "sampleIds": ids, "error": "patworks:regression:DuplicateSampleIDs",
    })
    cases.append({
        "name": "a missing named block is refused", "kind": "predictError", **data,
        "testBlocks": {"nir": data["testBlocks"]["nir"]},
        "source": src.pin("duplicateIdsAndMissingNamedBlocksAreRejected",
                          "testCase.verifyError(@() fitted.predict(rmfield(testBlocks,'raman')), ...",
                          "'patworks:regression:BlockNamesMismatch');") | {"helper": helper},
        "y": vec(ys[0]), "sampleIds": ids, "error": "patworks:regression:BlockNamesMismatch",
    })
    return cases


# ------------------------------------------------------------------ PredictionEnsemble

def ensemble_cases(root):
    src = Source(root, "EnsembleExpansionTest.m")
    helper = src.pin("function [X,y,Xtest] = data", "t = (1:36).'; scales = [10 5 3 1 .5 .2];",
                     "X = cos(pi*(t-.5)*(1:6)/36).*scales;", "y = X(:,1)/10+5*X(:,3)/3;",
                     "tt = (1.2:3.1:35).';", "Xtest = cos(pi*(tt-.5)*(1:6)/36).*scales;")
    members = src.pin("function values = members", "values = {patworks.regression.PLS(NumComponents=1,Scale=false), ...",
                      "patworks.regression.PLS(NumComponents=3,Scale=false)};")
    t = np.arange(1, 37.0)[:, None]
    scales = np.array([10, 5, 3, 1, .5, .2])
    X = np.cos(np.pi * (t - .5) * np.arange(1, 7) / 36) * scales
    y = X[:, 0] / 10 + 5 * X[:, 2] / 3
    tt = np.arange(1.2, 35.0001, 3.1)[:, None]
    Xt = np.cos(np.pi * (tt - .5) * np.arange(1, 7) / 36) * scales
    data = {"X": rows(X), "y": vec(y), "Xnew": rows(Xt), "members": [{"components": 1}, {"components": 3}]}
    h = {"helper": helper, "members": members}
    return [
        {"name": "the mean averages the members", "kind": "mean", **data,
         "source": src.pin("meanAveragesPredictionsFromCalibratedMembers",
                           "testCase.verifyEqual(fitted.predict(Xtest),mean(individual,3),AbsTol=1e-12);") | h,
         "options": {}, "expect": {"absTol": 1e-12}},
        {"name": "fixed weights are normalised", "kind": "weights", **data,
         "source": src.pin("fixedWeightsAreNormalizedAndApplied",
                           "fitted = patworks.regression.PredictionEnsemble(members(),Weights=[3 1]);",
                           "testCase.verifyEqual(fitted.MemberWeights,[.75;.25],AbsTol=1e-15);",
                           "testCase.verifyEqual(fitted.predict(Xtest), ...") | h,
         "options": {"weights": [3, 1]}, "expect": {"memberWeights": [.75, .25], "weightTol": 1e-15, "absTol": 1e-12}},
        {"name": "the median is a member median", "kind": "median", **data,
         "members": [{"components": 1}, {"components": 3}, {"components": 2}],
         "source": src.pin("medianIsAnActualMemberMedian",
                           "values = [members(),{patworks.regression.PLS(NumComponents=2,Scale=false)}];",
                           "testCase.verifyEqual(fitted.predict(Xtest),median(fitted.predictMembers(Xtest),3),AbsTol=1e-12);") | h,
         "options": {"method": "median"}, "expect": {"absTol": 1e-12}},
        {"name": "CV weights come from out-of-fold errors", "kind": "cvWeights", **data,
         "source": src.pin("cvWeightsUseIndependentOutOfFoldErrors",
                           "fitted = patworks.regression.PredictionEnsemble(values,CVWeighting=true,NumWeightFolds=3);",
                           "testCase.verifyEqual(fitted.CVErrors,expected,AbsTol=2e-12);",
                           "testCase.verifyGreaterThan(fitted.MemberWeights(2),fitted.MemberWeights(1));") | h,
         "options": {"cvWeighting": True, "numWeightFolds": 3}, "expect": {"absTol": 2e-12, "secondHeavier": True}},
        {"name": "negative weights are refused", "kind": "error", **data,
         "source": src.pin("rejectsFittedChildrenAndContradictoryWeights", "Weights=[1 -1]),'patworks:regression:EnsembleWeights');") | h,
         "options": {"weights": [1, -1]}, "error": "patworks:regression:EnsembleWeights"},
        {"name": "median with CV weights is refused", "kind": "error", **data,
         "source": src.pin("rejectsFittedChildrenAndContradictoryWeights",
                           "Method=\"median\",CVWeighting=true),'patworks:regression:EnsembleWeights');") | h,
         "options": {"method": "median", "cvWeighting": True}, "error": "patworks:regression:EnsembleWeights"},
    ]


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; indices 0-based.",
        "huberPls": huber_cases(root),
        "kernelPls": kernel_pls_cases(root),
        "lwPls": lw_pls_cases(root),
        "lssvm": lssvm_cases(root),
        "sbc": sbc_cases(root),
        "diPls": di_pls_cases(root),
        "sport": sport_cases(root),
        "multiBlock": multiblock_cases(root),
        "ensemble": ensemble_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/regressors_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    counts = ", ".join(f"{len(v)} {k}" for k, v in out.items() if isinstance(v, list))
    print(f"wrote {target.name}: {counts}; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the support vector machines into one fixture.

    python3 -I tools/extract_svm_fixtures.py /path/to/patworks

PATworks has no table of numbers for these models: its tests
(tests/SVMFamilyTest.m, AuditModelFixesTest.m, ConstantChannelScalingTest.m)
state data by formula, a solution known in closed form, the formulas of the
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


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    family = Source(root, "SVMFamilyTest.m")
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "solver": solver_cases(family),
        "kernels": kernel_cases(family),
        "spectra": spectra(family),
        "line": line_in_the_tube(family, Source(root, "AuditModelFixesTest.m")),
        "constantChannels": constant_channels(Source(root, "ConstantChannelScalingTest.m")),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/svm_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

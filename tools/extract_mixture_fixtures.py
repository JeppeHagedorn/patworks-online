#!/usr/bin/env python3
"""Transcribe PATworks' test cases of CLS, PACLS and MCR into one JSON.

    python3 -I tools/extract_mixture_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/mixture_patworks.json, read by
crates/patworks-core/tests/mixture_patworks.rs and tools/check_mixture.mjs.

PATworks ships no numeric fixtures for these classes: its tests
(NativeMixturesTest.m, MixtureCalibrationFreeTest.m, IterativeOptimizationTest.m,
NativeNumericalStressTest.m, NativeModelIntegrationTest.m, CoreReviewFixesTest.m)
assert closed forms, exhaustive-search oracles and properties. Each case here
quotes MATLAB lines that must occur verbatim in its test function (line
numbers recorded); if one is gone the script stops, so a changed upstream
test cannot leave a stale fixture. Expected values are the tests' own
expressions (pinv, exhaustive support searches, closed forms) evaluated with
NumPy, never output of the code under test; tolerances are the tests'.

Random data. mixtureSystem draws C = rand(stream, n, 4) from
RandStream('mt19937ar', Seed=s), which is NumPy's RandomState(s) read
column-major (MATLAB maps seed 0 to 5489), then adds noise*randn(...).
MATLAB's randn (ziggurat) cannot be reproduced without MATLAB, so cases with
noise use NumPy normal noise of the same size, and interferentSystem (which
draws after randn) is regenerated with NumPy entirely. Every assertion
transcribed from those tests is a closed form or a property that holds for
any such draw, so the expected values stay the tests' own; the "data" field
of a case says which.

Matrices of more than 40 values are stored once under "matrices" and
referenced as {"$m": key}.

Checks (field "checks" of a case), evaluated by the runners on the fitted
model; matrices are row-major nested lists, NaN as null:
  predict        predict(X) field equals expected within absTol
  fitted         a fitted property (spectra, residualShapes, ...) equals expected
  minPredict     min(predict(X).field) >= atLeast   (likewise minFitted)
  rowSums        rows of predict(X).concentrations sum to `expected`
  kkt            NNLS optimality of predict(X) for library S: C >= -tol,
                 gradient (C S - X) S' >= -tol, |C .* gradient| <= tol
  objective      per-row sum of squares of X - predict(X).concentrations S
                 equals `expected` (the oracle's) within absTol
  rms            rms(predict(X).concentrations - truth) below / above
  identity       reconstruction + residuals = X, qResiduals = row sums of squares
  conditionRatio at most / at least
  historyNonincreasing  max(diff(objectiveHistory)) <= tol
  deterministic  a second fit gives the same spectra
  unitInvariance every matrix input times `factor`: spectra/factor and
                 predictions match the unscaled fit within absTol, and the
                 scaled fit takes more than minIterations - 1 iterations
  folds          fit on each `train` set: spectra (and predictions of `test`)
  pipeline       a pipeline ending with the model (component j) predicts column j
  predictError   predict(X) fails with `error`
  shapeCosine    |cosine| of the first residual shape with `shape` above `atLeast`
  orthogonal     norm(residualShapes S') below `atMost`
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
        start = next((k for k, line in enumerate(self.lines)
                      if re.search(rf"^\s*function\b.*\b{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def enc(array):
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def M(rows):
    return np.atleast_2d(np.asarray(rows, dtype=float))


def twister(seed):
    stream = np.random.RandomState(5489 if seed == 0 else seed)

    def rand(m, n):
        return stream.random_sample(m * n).reshape((m, n), order="F")
    return rand


def case(name, source, model, options, X, C=None, checks=(), **extra):
    out = {"name": name, "source": source, "model": model, "options": options,
           "fit": {"X": None if X is None else enc(M(X)), "C": None if C is None else enc(M(C))},
           "checks": list(checks)}
    out.update(extra)
    return out


def predict(X, expected, tol, field="concentrations", **extra):
    return {"kind": "predict", "X": enc(M(X)), "field": field, "expected": enc(np.atleast_2d(expected)),
            "absTol": tol, **extra}


def fitted(field, expected, tol):
    return {"kind": "fitted", "field": field, "expected": enc(np.atleast_2d(expected)), "absTol": tol}


def exhaustive_nnls(S, X):
    """NativeMixturesTest exhaustiveNnls."""
    k = S.shape[0]
    C = np.zeros((X.shape[0], k))
    for row in range(X.shape[0]):
        best = np.linalg.norm(X[row]) ** 2
        for bits in range(1, 2 ** k):
            chosen = np.array([(bits >> b) & 1 for b in range(k)], bool)
            value = np.linalg.pinv(S[chosen].T) @ X[row]
            residual = np.linalg.norm(X[row] - S[chosen].T @ value) ** 2
            if np.all(value >= 0) and residual < best:
                best = residual
                C[row] = 0
                C[row, chosen] = value
    return C


def exhaustive_fit(S, X, bounded, total):
    """NativeNumericalStressTest exhaustiveFit."""
    count = S.shape[0]
    bound_idx = np.flatnonzero(bounded)
    C = np.zeros((X.shape[0], count))
    for row in range(X.shape[0]):
        best = np.inf
        for bits in range(2 ** len(bound_idx)):
            passive = ~np.asarray(bounded)
            for b, i in enumerate(bound_idx):
                passive[i] = bool((bits >> b) & 1)
            coefficients = np.zeros(count)
            if not passive.any():
                if total is not None and total != 0:
                    continue
            elif total is None:
                coefficients[passive] = np.linalg.pinv(S[passive].T) @ X[row]
            else:
                A = S[passive].T
                kk = A.shape[1]
                system = np.block([[A.T @ A, np.ones((kk, 1))], [np.ones((1, kk)), np.zeros((1, 1))]])
                solution = np.linalg.solve(system, np.concatenate([A.T @ X[row], [total]]))
                coefficients[passive] = solution[:kk]
            if np.any(coefficients[np.asarray(bounded)] < -1e-9):
                continue
            objective = np.sum((X[row] - coefficients @ S) ** 2)
            if objective < best:
                best = objective
                C[row] = coefficients
    return C


def exhaustive_simplex(S, X):
    """MixtureCalibrationFreeTest exhaustiveSimplex."""
    k = S.shape[0]
    C = np.zeros((X.shape[0], k))
    for i in range(X.shape[0]):
        x = X[i]
        best = np.inf
        for mask in range(1, 2 ** k):
            P = [b for b in range(k) if (mask >> b) & 1]
            Sp = S[P]
            m = len(P)
            Mx = np.block([[2 * Sp @ Sp.T, np.ones((m, 1))], [np.ones((1, m)), np.zeros((1, 1))]])
            solution = np.linalg.solve(Mx, np.concatenate([2 * Sp @ x, [1]]))
            z = np.zeros(k)
            z[P] = solution[:m]
            if np.any(z < -1e-12):
                continue
            f = np.sum((x - z @ S) ** 2)
            if f < best:
                best = f
                C[i] = np.maximum(z, 0)
    return C


def mixture_system(n, noise, seed, offset=0.0, noise_seed=None):
    """MixtureCalibrationFreeTest mixtureSystem; NumPy noise (see the module doc)."""
    rand = twister(seed)
    axis = np.linspace(1000, 2000, 200)
    band = lambda mu, w: np.exp(-0.5 * ((axis - mu) / w) ** 2)  # noqa: E731
    S = np.vstack([band(1200, 80) + 0.5 * band(1600, 60), band(1350, 90) + 0.3 * band(1800, 70),
                   band(1500, 100), band(1700, 80) + 0.4 * band(1250, 50)])
    C = offset + rand(n, 4)
    C = C / C.sum(1, keepdims=True)
    X = C @ S
    if noise:
        X = X + noise * np.random.default_rng(noise_seed if noise_seed is not None else 100 + seed).standard_normal(X.shape)
    return {"axis": axis, "band": band, "S": S, "C": C, "X": X}


def interferent_system(seed):
    """MixtureCalibrationFreeTest interferentSystem, drawn with NumPy (see the module doc)."""
    d = mixture_system(1, 0, seed)
    rng = np.random.default_rng(1000 + seed)
    p = d["axis"].size
    d["q"] = d["band"](1450, 60)
    d["Ccal"] = rng.random((25, 4))
    d["Xcal"] = d["Ccal"] @ d["S"] + 0.5 * rng.random((25, 1)) * d["q"] + 1e-6 * rng.standard_normal((25, p))
    d["Ctest"] = rng.random((15, 4))
    d["Xtest"] = d["Ctest"] @ d["S"] + (0.2 + 0.6 * rng.random((15, 1))) * d["q"] + 1e-6 * rng.standard_normal((15, p))
    return d


def cls_cases(root):
    nm = Source(root, "NativeMixturesTest.m")
    st = Source(root, "NativeNumericalStressTest.m")
    io = Source(root, "IterativeOptimizationTest.m")
    ni = Source(root, "NativeModelIntegrationTest.m")
    cr = Source(root, "CoreReviewFixesTest.m")
    out = []

    S = M([[1, 2, 0, 1], [0, 1, 3, 1]]); X = M([[2, -1], [1, 3], [0, 2]]) @ S
    out.append(case("clsLeastSquaresMatchesIndependentPseudoinverse",
                    nm.pin("clsLeastSquaresMatchesIndependentPseudoinverse", "S=[1 2 0 1;0 1 3 1]; X=[2 -1;1 3;0 2]*S;",
                           "testCase.verifyEqual(predict(model,X),X*pinv(S),AbsTol=1e-11);",
                           "testCase.verifyEqual(reconstruct(model,X),X,AbsTol=1e-11);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "ls"}, X,
                    checks=[predict(X, X @ np.linalg.pinv(S), 1e-11), predict(X, X, 1e-11, field="reconstruction")]))

    C = M([[1, 0], [0, 1], [1, 1], [2, 1]]); S = M([[1, -2, 3], [2, 1, -1]]); X = C @ S
    src = nm.pin("clsSpectrumAndConcentrationConstraintsAreSeparate", "C=[1 0;0 1;1 1;2 1]; S=[1 -2 3;2 1 -1]; X=C*S;",
                 "testCase.verifyGreaterThanOrEqual(min(spectral.Spectra,[],'all'),0);",
                 "testCase.verifyEqual(concentration.Spectra,S,AbsTol=1e-11);",
                 "testCase.verifyGreaterThanOrEqual(min(predict(concentration,-X),[],'all'),-1e-12);")
    out.append(case("clsSpectrumConstraint_snnls", src, "CLS", {"algorithm": "snnls"}, X, C,
                    checks=[{"kind": "minFitted", "field": "spectra", "atLeast": 0}]))
    out.append(case("clsConcentrationConstraint_cnnls", src, "CLS", {"algorithm": "cnnls"}, X, C,
                    checks=[fitted("spectra", S, 1e-11),
                            {"kind": "minPredict", "X": enc(-X), "field": "concentrations", "atLeast": -1e-12}]))

    S = M([[1, 0, 1, 2], [1, 1, 2, 1], [0, 1, 1, 1]]); X = M([[-1, 2, 0, 3], [2, -1, 3, 1], [1, 1, -2, 0]])
    out.append(case("nnlsSatisfiesKktConditionsForCorrelatedBasis",
                    nm.pin("nnlsSatisfiesKktConditionsForCorrelatedBasis", "S=[1 0 1 2;1 1 2 1;0 1 1 1]; X=[-1 2 0 3;2 -1 3 1;1 1 -2 0];",
                           "testCase.verifyLessThan(max(abs(C.*gradient),[],'all'),1e-10);",
                           "testCase.verifyEqual(C,exhaustiveNnls(S,X),AbsTol=1e-10);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls"}, X,
                    checks=[{"kind": "kkt", "X": enc(X), "S": enc(S), "tol": 1e-10, "minTol": 1e-12},
                            predict(X, exhaustive_nnls(S, X), 1e-10)]))

    for name, factor, tol in (("nnlsIsInvariantToSmallSpectralUnits", 1e-12, 1e-10),
                              ("nnlsIsInvariantToLargeSpectralUnits", 1e12, 1e-10)):
        S = factor * M([[1, .1, .5], [.2, 1, .3]]); C = M([[1, 2], [3, 4]]); X = C @ S
        out.append(case(name, nm.pin(name, f"S={'1e-12' if factor < 1 else '1e12'}*[1 .1 .5;.2 1 .3];C=[1 2;3 4];X=C*S;",
                                     "testCase.verifyEqual(predict(model,X),C,AbsTol=1e-10);"),
                        "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls"}, X, checks=[predict(X, C, tol)]))
    S = M([[1, .1, .5], [.2, 1, .3]]); C = 1e-12 * M([[1, 2], [3, 4]]); X = C @ S
    out.append(case("nnlsSmallConcentrationsAreNotDroppedByAbsoluteTolerance",
                    nm.pin("nnlsSmallConcentrationsAreNotDroppedByAbsoluteTolerance", "S=[1 .1 .5;.2 1 .3];C=1e-12*[1 2;3 4];X=C*S;",
                           "testCase.verifyEqual(predict(model,X),C,AbsTol=1e-22);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls"}, X, checks=[predict(X, C, 1e-22)]))
    S = M([[1, .1, .5], [.2, 1, .3]]); X = M([[1, 2], [3, 4], [-1, 2], [2, -1]]) @ S
    out.append(case("nnlsFastFeasibleColumnsAndActiveFallbackMatchOracle",
                    nm.pin("nnlsFastFeasibleColumnsAndActiveFallbackMatchOracle", "S=[1 .1 .5;.2 1 .3];X=[1 2;3 4;-1 2;2 -1]*S;",
                           "testCase.verifyEqual(actual,exhaustiveNnls(S,X),AbsTol=1e-10);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls"}, X,
                    checks=[predict(X, exhaustive_nnls(S, X), 1e-10),
                            {"kind": "minPredict", "X": enc(X), "field": "concentrations", "atLeast": 0}]))
    S = M([[1, 2, 3, 4]]); X = np.vstack([-S, np.zeros((1, 4)), 2 * S])
    out.append(case("singleComponentNnlsHandlesNegativeAndZeroObservations",
                    nm.pin("singleComponentNnlsHandlesNegativeAndZeroObservations", "S=[1 2 3 4];X=[-S;zeros(1,4);2*S];",
                           "testCase.verifyEqual(predict(model,X),[0;0;2],AbsTol=1e-12);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls"}, X, checks=[predict(X, [[0], [0], [2]], 1e-12)]))
    C = M([[0], [1], [2], [3]]); X = C @ M([[1, 2, 3]])
    out.append(case("singleComponentNnlsSupportsMultipleSpectralChannels",
                    nm.pin("singleComponentNnlsSupportsMultipleSpectralChannels", "C=[0;1;2;3];X=C*[1 2 3];",
                           "testCase.verifyEqual(model.Spectra,[1 2 3],AbsTol=1e-12);",
                           "testCase.verifyEqual(predict(model,[-1 -2 -3]),0,AbsTol=1e-12);"),
                    "CLS", {"algorithm": "nnls"}, X, C,
                    checks=[fitted("spectra", [[1, 2, 3]], 1e-12), predict([[-1, -2, -3]], [[0]], 1e-12)]))
    C = M([[1, 0], [0, 1], [1, 1], [2, 1]]); X = C @ M([[1, -2, 3], [2, 1, -1]])
    out.append(case("bothConstraintsAreHonoured",
                    nm.pin("bothConstraintsAreHonoured", "C=[1 0;0 1;1 1;2 1]; X=C*[1 -2 3;2 1 -1];",
                           "testCase.verifyGreaterThanOrEqual(min(model.Spectra,[],'all'),0);",
                           "testCase.verifyGreaterThanOrEqual(min(predict(model,X),[],'all'),-1e-12);"),
                    "CLS", {"algorithm": "nnls"}, X, C,
                    checks=[{"kind": "minFitted", "field": "spectra", "atLeast": 0},
                            {"kind": "minPredict", "X": enc(X), "field": "concentrations", "atLeast": -1e-12}]))
    S = M([[1, 0, 1], [0, 1, 1]])
    out.append(case("suppliedSpectraStayFixedAndTemplateIsValue",
                    nm.pin("suppliedSpectraStayFixedAndTemplateIsValue", "S=[1 0 1;0 1 1];",
                           "testCase.verifyEqual(model.Spectra,S);",
                           "testCase.verifyEqual(predict(model,[4 5]*S),[4 5],AbsTol=1e-11);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls"}, M([[2, 3]]) @ S,
                    checks=[fitted("spectra", S, 0), predict(M([[4, 5]]) @ S, [[4, 5]], 1e-11)]))
    out.append(case("constrainedSuppliedNegativeSpectraReject",
                    nm.pin("constrainedSuppliedNegativeSpectraReject", "template=patworks.regression.CLS(PureSpectra=[1 -1;0 1],Algorithm=\"snnls\");",
                           "'patworks:regression:NegativeFixedSpectra');"),
                    "CLS", {"pureSpectra": enc([[1, -1], [0, 1]]), "algorithm": "snnls"}, np.ones((3, 2)),
                    error="patworks:regression:NegativeFixedSpectra"))
    S = np.eye(5); X = M([[0, 2, 0, 0, 0], [0, 0, 0, 3, 0]])
    out.append(case("stepwiseSelectsOnlyNecessaryLibraryTargets",
                    nm.pin("stepwiseSelectsOnlyNecessaryLibraryTargets", "S=eye(5); X=[0 2 0 0 0;0 0 0 3 0];",
                           "testCase.verifyEqual(details.Concentrations,X,AbsTol=1e-12);",
                           "testCase.verifyEqual(details.SelectedComponents,logical(X));"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "stepwise"}, X,
                    checks=[predict(X, X, 1e-12), predict(X, (X != 0).astype(float), 0, field="selected")]))
    X = M([[-2, 3, 0, 0, 0]])
    out.append(case("stepwiseNonnegativeRejectsNegativeContributions",
                    nm.pin("stepwiseNonnegativeRejectsNegativeContributions", "S=eye(5); X=[-2 3 0 0 0];",
                           "testCase.verifyEqual(predict(model,X),[0 3 0 0 0],AbsTol=1e-12);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "stepwisennls"}, X, checks=[predict(X, [[0, 3, 0, 0, 0]], 1e-12)]))
    S = 1e-12 * np.eye(5); C = M([[0, 2, 0, 0, 0], [0, 0, 0, 3, 0]]); X = C @ S
    out.append(case("stepwiseIsInvariantToSpectralUnitScale",
                    nm.pin("stepwiseIsInvariantToSpectralUnitScale", "S=1e-12*eye(5);C=[0 2 0 0 0;0 0 0 3 0];X=C*S;",
                           "testCase.verifyEqual(predict(model,X),C,AbsTol=1e-11);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "stepwise"}, X, checks=[predict(X, C, 1e-11)]))
    S = np.eye(5); C = 1e-12 * M([[0, 2, 0, 0, 0], [0, 0, 0, 3, 0]]); X = C @ S
    out.append(case("stepwiseNnlsRetainsSmallConcentrationAmounts",
                    nm.pin("stepwiseNnlsRetainsSmallConcentrationAmounts", "S=eye(5);C=1e-12*[0 2 0 0 0;0 0 0 3 0];X=C*S;",
                           "testCase.verifyEqual(predict(model,X),C,AbsTol=1e-23);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "stepwisennls"}, X, checks=[predict(X, C, 1e-23)]))
    S = M([[1, 0, 2, 1], [0, 1, 1, 2]]); C = M([[1, -2], [0, 1], [1, -1], [2, 1], [1, 3]])
    out.append(case("clsComponentMaskLeavesSelectedInterferentSigned",
                    nm.pin("clsComponentMaskLeavesSelectedInterferentSigned", "S=[1 0 2 1;0 1 1 2]; C=[1 -2;0 1;1 -1;2 1;1 3];",
                           "NonnegativeComponents=[true false],NJobs=1),C*S);",
                           "testCase.verifyEqual(predict(model,C*S),C,AbsTol=1e-10);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls", "nonnegativeComponents": [True, False]}, C @ S,
                    checks=[predict(C @ S, C, 1e-10)]))
    X = M([[1, 2]]) @ S + M([[.1, -.1, .2, -.2]])
    out.append(case("clsAndMcrResidualDiagnosticsAreExact",
                    nm.pin("clsAndMcrResidualDiagnosticsAreExact", "S=[1 0 2 1;0 1 1 2]; X=[1 2]*S+[.1 -.1 .2 -.2];",
                           "testCase.verifyEqual(data.Reconstruction+data.Residuals,X,AbsTol=1e-14);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "ls"}, X,
                    checks=[{"kind": "identity", "X": enc(X), "absTol": 1e-14}]))

    bases = {"positive": [[1, .2, .5, 1, 0], [.1, 1, .3, 0, 1], [.5, .1, 1, .3, .2]],
             "signed": [[1, -.2, .5, -1, 0], [-.1, 1, .3, 0, -1], [.5, -.1, 1, .3, .2]],
             "correlated": [[1, .2, .5, 1, 0], [1.001, .201, .499, 1, .001], [.5, .1, 1, .3, .2]]}
    # The three bases are NativeNumericalStressTest's TestParameter "basis" (checked below).
    if "basis=struct('positive',[1 .2 .5 1 0;.1 1 .3 0 1;.5 .1 1 .3 .2], ..." not in "\n".join(st.lines):
        sys.exit("NativeNumericalStressTest.m: the basis parameter changed")
    for label, basis in bases.items():
        S = M(basis)
        X = np.sin(np.arange(1, 31)).reshape((6, 5), order="F")
        expected = exhaustive_fit(S, X, np.ones(3, bool), None)
        out.append(case(f"constrainedSpectralFitMatchesEveryActiveFace_{label}",
                        st.pin("constrainedSpectralFitMatchesEveryActiveFace", "X=reshape(sin(1:30),6,5);",
                               "testCase.verifyEqual(sum((actual*basis-X).^2,2),sum((expected*basis-X).^2,2),AbsTol=1e-9);",
                               "testCase.verifyLessThan(max(abs(actual.*gradient),[],'all'),1e-8);"),
                        "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls"}, X,
                        checks=[{"kind": "objective", "X": enc(X), "S": enc(S), "expected": enc(((expected @ S - X) ** 2).sum(1)), "absTol": 1e-9},
                                {"kind": "kkt", "X": enc(X), "S": enc(S), "tol": 1e-8, "minTol": 1e-11}]))
        X = np.cos(np.arange(1, 31)).reshape((6, 5), order="F")
        mask = np.array([True, False, True])
        expected = exhaustive_fit(S, X, mask, None)
        out.append(case(f"signedInterferentMatchesPartiallyBoundedGlobalSolution_{label}",
                        st.pin("signedInterferentMatchesPartiallyBoundedGlobalSolution", "X=reshape(cos(1:30),6,5);mask=[true;false;true];",
                               "testCase.verifyEqual(sum((actual*basis-X).^2,2),sum((expected*basis-X).^2,2),AbsTol=1e-9);"),
                        "CLS", {"pureSpectra": enc(S), "algorithm": "cnnls", "nonnegativeComponents": [True, False, True]}, X,
                        checks=[{"kind": "objective", "X": enc(X), "S": enc(S), "expected": enc(((expected @ S - X) ** 2).sum(1)), "absTol": 1e-9},
                                {"kind": "minPredict", "X": enc(X), "field": "concentrations", "columns": [0, 2], "atLeast": -1e-11}]))

    # IterativeOptimizationTest
    S = M([[2, -1, 3], [5, 1, -2]]); X = M([[-4, 2, 5], [3, 1, 5], [9, 4, -7], [1, 0, 2]])
    contrast = S[0] - S[1]
    fraction = np.clip((X - S[1]) @ contrast / (contrast @ contrast), 0, 1)[:, None]
    Cx = np.hstack([fraction, 1 - fraction])
    out.append(case("directBinaryAgreesWithAnalyticProjection",
                    io.pin("directBinaryAgreesWithAnalyticProjection", "S = [2 -1 3;5 1 -2];", "X = [-4 2 5;3 1 5;9 4 -7;1 0 2];",
                           "test.verifyEqual(C,[fraction 1-fraction],AbsTol=1e-13);",
                           "test.verifyEqual(d.Reconstruction,C*S,AbsTol=1e-12);"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "iot"}, S,
                    checks=[predict(X, Cx, 1e-13), predict(X, Cx @ S, 1e-12, field="reconstruction"),
                            predict(X, ((X - Cx @ S) ** 2).sum(1)[:, None], 1e-12, field="qResiduals")]))
    S = M([[0, 0], [2, 0], [0, -3]]); C = M([[.2, .3, .5], [.7, 0, .3], [0, 1, 0]])
    outside = M([[-1, 0], [2, -3], [0, 1]])
    out.append(case("affineButLinearlyDependentSpectraRemainIdentifiable",
                    io.pin("affineButLinearlyDependentSpectraRemainIdentifiable", "S = [0 0;2 0;0 -3];", "C = [.2 .3 .5;.7 0 .3;0 1 0];",
                           "test.verifyEqual(predict(m,C*S),C,AbsTol=1e-12);", "outside = [-1 0;2 -3;0 1];"),
                    "CLS", {"pureSpectra": enc(S), "algorithm": "iot"}, S,
                    checks=[predict(C @ S, C, 1e-12),
                            {"kind": "minPredict", "X": enc(outside), "field": "concentrations", "atLeast": -1e-13},
                            {"kind": "rowSums", "X": enc(outside), "expected": 1, "absTol": 1e-12},
                            predict(outside, exhaustive_simplex(S, outside), 1e-12)]))
    S = M([[3, 1, 2], [4, 2, -1], [0, -1, 0]]); C = M([[.6, .3, .1], [.2, .6, .2], [.1, .2, .7], [.1, .8, .1]])
    future = M([[.25, .25, .5], [0, .6, .4]])
    out.append(case("indirectReusesCalibrationLibraryAndPhysicalAxis",
                    io.pin("indirectReusesCalibrationLibraryAndPhysicalAxis", "S = [3 1 2;4 2 -1;0 -1 0]; C = [.6 .3 .1;.2 .6 .2;.1 .2 .7;.1 .8 .1];",
                           "test.verifyEqual(model.Spectra,S,AbsTol=1e-12);",
                           "test.verifyEqual(predict(model,future*S,Metadata=meta),future,AbsTol=1e-12);"),
                    "CLS", {"algorithm": "iot"}, C @ S, C,
                    checks=[fitted("spectra", S, 1e-12), predict(future @ S, future, 1e-12),
                            predict(future @ S, future @ S, 1e-12, field="reconstruction")]))
    S = M([[1, 2, -1], [4, 0, 5]]); a = np.arange(1, 13)[:, None] * .05; C = np.hstack([a, 1 - a])
    X = C @ S + np.hstack([a ** 2, np.zeros_like(a), a ** 3])
    groups = np.repeat(np.arange(6), 2)
    # makeSplits(12, Groups=groups, Method="venetian", NumFolds=3): group g in fold mod(g, 3)
    folds = []
    for k in range(3):
        train = [i for i in range(12) if groups[i] % 3 != k]
        folds.append({"train": train, "spectra": enc(np.linalg.pinv(C[train]) @ X[train]), "absTol": 1e-12})
    out.append(case("groupedCVFitsIndirectSpectraInsideEachFold",
                    io.pin("groupedCVFitsIndirectSpectraInsideEachFold", "S = [1 2 -1;4 0 5]; a = (.05:.05:.60).'; C = [a 1-a];",
                           "X = C*S+[a.^2 zeros(size(a)) a.^3];",
                           "test.verifyEqual(cv.FittedModels{k}.Spectra,pinv(C(rows,:))*X(rows,:),AbsTol=1e-12);"),
                    "CLS", {"algorithm": "iot"}, X, C, checks=[{"kind": "folds", "folds": folds}]))
    pin = io.pin("rejectsIncompleteAndUnidentifiableRecipes", "test.verifyError(@()fit(m,eye(2),[40 60;50 50]),'patworks:regression:MixtureFractions');",
                 "test.verifyError(@()fit(m,eye(2),[-.1 1.1;.4 .6]),'patworks:regression:MixtureFractions');",
                 "test.verifyError(@()fit(m,eye(2),[.5 .5;.5 .5]),'patworks:regression:RankDeficientConcentrations');",
                 "bad = patworks.regression.CLS(Algorithm=\"iot\",PureSpectra=[1 1;2 1;3 1]);")
    out.append(case("rejectsIncompleteRecipes_percent", pin, "CLS", {"algorithm": "iot"}, np.eye(2), [[40, 60], [50, 50]], error="patworks:regression:MixtureFractions"))
    out.append(case("rejectsIncompleteRecipes_negative", pin, "CLS", {"algorithm": "iot"}, np.eye(2), [[-.1, 1.1], [.4, .6]], error="patworks:regression:MixtureFractions"))
    out.append(case("rejectsIncompleteRecipes_rank", pin, "CLS", {"algorithm": "iot"}, np.eye(2), [[.5, .5], [.5, .5]], error="patworks:regression:RankDeficientConcentrations"))
    out.append(case("rejectsUnidentifiableRecipes", pin, "CLS", {"algorithm": "iot", "pureSpectra": [[1, 1], [2, 1], [3, 1]]}, np.eye(2),
                    error="patworks:regression:IndistinguishableMixtures"))

    return out


def mixture_cv_case(root):
    ni = Source(root, "NativeModelIntegrationTest.m")
    src = ni.pin("clsValidationLearnsSpectraOnlyFromTrainingRows", "C=[1 0;0 1;1 1;2 1;1 2;2 2;3 1;1 3;3 2];",
                 "S=[1 0 2 1;0 1 1 2];", "X=C*S+.01*cos(reshape(1:36,9,4));", "folds=repmat((1:3).',3,1);",
                 "testCase.verifyEqual(result.FittedModels{1}.Spectra,expected,AbsTol=1e-10);",
                 "testCase.verifyEqual(result.SplitPredictions{1},X(~train,:)*pinv(expected),AbsTol=1e-10);")
    C = M([[1, 0], [0, 1], [1, 1], [2, 1], [1, 2], [2, 2], [3, 1], [1, 3], [3, 2]])
    S = M([[1, 0, 2, 1], [0, 1, 1, 2]])
    X = C @ S + .01 * np.cos(np.arange(1, 37).reshape((9, 4), order="F"))
    folds = np.tile(np.arange(3), 3)
    train = [i for i in range(9) if folds[i] != 0]
    test = [i for i in range(9) if folds[i] == 0]
    expected = np.linalg.pinv(C[train]) @ X[train]
    return case(src["test"], src, "CLS", {"algorithm": "ls"}, X, C,
                checks=[{"kind": "folds", "folds": [{"train": train, "spectra": enc(expected), "absTol": 1e-10,
                                                     "test": test, "predictions": enc(X[test] @ np.linalg.pinv(expected))}]}])


def calibration_free_cases(root):
    mf = Source(root, "MixtureCalibrationFreeTest.m")
    cr = Source(root, "CoreReviewFixesTest.m")
    out = []
    mf.pin("mixtureSystem", "stream = RandStream('mt19937ar', 'Seed', seed);", "C = offset + rand(stream, n, 4);",
           "d.X = d.C * d.S + noise * randn(stream, n, numel(d.axis));")

    d = mixture_system(40, 1e-3, 11)
    out.append(case("iotRecoversFractionsOnTheSimplex",
                    mf.pin("iotRecoversFractionsOnTheSimplex", "d = mixtureSystem(40, 1e-3, 11);",
                           "testCase.verifyEqual(C, d.C, AbsTol=0.01);", "testCase.verifyEqual(sum(C, 2), ones(40, 1), AbsTol=1e-12);",
                           "testCase.verifyEqual(detail.Scale, ones(40, 1));"),
                    "CLS", {"algorithm": "iot", "pureSpectra": enc(d["S"])}, d["S"],
                    data="C from MATLAB's stream (seed 11); noise from NumPy",
                    checks=[predict(d["X"], d["C"], 0.01), {"kind": "rowSums", "X": enc(d["X"]), "expected": 1, "absTol": 1e-12},
                            {"kind": "minPredict", "X": enc(d["X"]), "field": "concentrations", "atLeast": 0},
                            predict(d["X"], np.ones((40, 1)), 0, field="scale"),
                            {"kind": "identity", "X": enc(d["X"]), "absTol": 1e-12},
                            {"kind": "conditionRatio", "atLeast": 1e-10}]))
    d = mixture_system(30, 1e-3, 12, 0.1)
    cu = d["X"] @ np.linalg.pinv(d["S"]); a = np.linalg.solve(d["S"] @ d["S"].T, np.ones(4))
    expected = cu + ((1 - cu.sum(1, keepdims=True)) / a.sum()) * a
    assert expected.min() > 0
    out.append(case("iotEqualsClosedFormEqualityConstrainedLeastSquares",
                    mf.pin("iotEqualsClosedFormEqualityConstrainedLeastSquares", "d = mixtureSystem(30, 1e-3, 12, 0.1);",
                           "expected = cu + ((1 - sum(cu, 2)) / sum(a)) * a.';",
                           "testCase.verifyEqual(predict(model, d.X), expected, AbsTol=1e-10);"),
                    "CLS", {"algorithm": "iot", "pureSpectra": enc(d["S"])}, d["S"],
                    data="C from MATLAB's stream (seed 12); noise from NumPy", checks=[predict(d["X"], expected, 1e-10)]))
    d = mixture_system(12, 0, 13)
    src = mf.pin("iotWithoutConstraintsActiveEqualsUnconstrainedCLS", "d = mixtureSystem(12, 0, 13);",
                 "testCase.verifyEqual(predict(iot, d.X), predict(ls, d.X), AbsTol=1e-11);",
                 "testCase.verifyEqual(predict(iot, d.X), d.C, AbsTol=1e-11);")
    out.append(case("iotWithoutConstraintsActiveEqualsUnconstrainedCLS", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(d["S"])}, d["S"],
                    data="MATLAB's stream (seed 13), no noise", checks=[predict(d["X"], d["C"], 1e-11)]))
    out.append(case("iotWithoutConstraintsActiveEqualsUnconstrainedCLS_ls", src, "CLS", {"algorithm": "ls", "pureSpectra": enc(d["S"])}, d["S"],
                    data="MATLAB's stream (seed 13), no noise", checks=[predict(d["X"], d["C"], 1e-11)]))

    d = mixture_system(14, 0.02, 14)
    C = d["C"].copy(); C[0:5, 0] = 0; C[5:8, [1, 3]] = 0; C = C / C.sum(1, keepdims=True)
    X = C @ d["S"] + 0.02 * np.random.default_rng(140).standard_normal((C.shape[0], d["S"].shape[1]))
    X = np.vstack([X, -0.3 * d["S"][0] + 0.8 * d["S"][1] + 0.5 * d["S"][2]])
    out.append(case("iotActiveSetMatchesExhaustiveSupportSearch",
                    mf.pin("iotActiveSetMatchesExhaustiveSupportSearch", "C(1:5, 1) = 0;", "C(6:8, [2 4]) = 0;",
                           "X(end+1, :) = -0.3*d.S(1, :) + 0.8*d.S(2, :) + 0.5*d.S(3, :);",
                           "testCase.verifyEqual(actual, exhaustiveSimplex(d.S, X), AbsTol=1e-8);"),
                    "CLS", {"algorithm": "iot", "pureSpectra": enc(d["S"])}, d["S"],
                    data="C from MATLAB's stream (seed 14); noise from NumPy",
                    checks=[predict(X, exhaustive_simplex(d["S"], X), 1e-8),
                            {"kind": "rowSums", "X": enc(X), "expected": 1, "absTol": 1e-12}]))

    d = mixture_system(10, 0, 15, 0.2); X = 1.25 * (d["C"] @ d["S"])
    src = mf.pin("closureDoesNotRemoveAPathlengthFactorButEstimateScaleDoes", "d = mixtureSystem(10, 0, 15, 0.2);",
                 "X = 1.25 * (d.C * d.S);", "testCase.verifyGreaterThan(max(abs(biased - d.C), [], 'all'), 1e-3);",
                 "testCase.verifyEqual(detail.Scale, 1.25 * ones(10, 1), AbsTol=1e-10);",
                 "testCase.verifyEqual(predict(scaled, d.C * d.S), d.C, AbsTol=1e-10);")
    out.append(case("closureDoesNotRemoveAPathlengthFactor", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(d["S"])}, d["S"],
                    data="MATLAB's stream (seed 15), no noise",
                    checks=[{"kind": "rms", "X": enc(X), "truth": enc(d["C"]), "maxAbove": 1e-3},
                            {"kind": "rowSums", "X": enc(X), "expected": 1, "absTol": 1e-12}]))
    out.append(case("estimateScaleRemovesAPathlengthFactor", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(d["S"]), "estimateScale": True}, d["S"],
                    data="MATLAB's stream (seed 15), no noise",
                    checks=[predict(X, d["C"], 1e-10), predict(X, 1.25 * np.ones((10, 1)), 1e-10, field="scale"),
                            predict(X, X, 1e-10, field="reconstruction"), predict(d["C"] @ d["S"], d["C"], 1e-10)]))

    d = mixture_system(5, 0, 16)
    src = mf.pin("illConditionedLibrariesRaiseTheDocumentedError", "duplicate = d.S([1 2 3 1], :);",
                 "nearly(4, :) = d.S(1, :) + 1e-11 * d.band(1450, 40);", "moderate(4, :) = d.S(1, :) + 1e-4 * d.band(1450, 40);",
                 "testCase.verifyLessThan(model.ConditionRatio, 1e-3);", "S = [0 0; 2 0; 0 -3];",
                 "PureSpectra=S, EstimateScale=true), S), 'patworks:regression:IndistinguishableMixtures');")
    dup = d["S"][[0, 1, 2, 0]]
    out.append(case("illConditioned_duplicate", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(dup)}, dup, error="patworks:regression:IndistinguishableMixtures"))
    nearly = d["S"].copy(); nearly[3] = d["S"][0] + 1e-11 * d["band"](1450, 40)
    out.append(case("illConditioned_nearly", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(nearly)}, nearly, error="patworks:regression:IndistinguishableMixtures"))
    moderate = d["S"].copy(); moderate[3] = d["S"][0] + 1e-4 * d["band"](1450, 40)
    out.append(case("illConditioned_moderate", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(moderate)}, moderate,
                    checks=[{"kind": "conditionRatio", "atMost": 1e-3}]))
    out.append(case("illConditioned_moderateLimit", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(moderate), "conditionTolerance": 1e-3}, moderate,
                    error="patworks:regression:IndistinguishableMixtures"))
    S = M([[0, 0], [2, 0], [0, -3]])
    out.append(case("illConditioned_affineClosed", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(S)}, S, checks=[]))
    out.append(case("illConditioned_affineScaled", src, "CLS", {"algorithm": "iot", "pureSpectra": enc(S), "estimateScale": True}, S,
                    error="patworks:regression:IndistinguishableMixtures"))
    out.append(case("estimateScaleNeedsIOT",
                    mf.pin("estimateScaleNeedsIOT", "patworks.regression.CLS(Algorithm=\"ls\", EstimateScale=true)", "'patworks:regression:ScaleNeedsClosure');"),
                    "CLS", {"algorithm": "ls", "estimateScale": True}, np.eye(2), np.eye(2), error="patworks:regression:ScaleNeedsClosure"))

    # ---- PACLS
    mf.pin("interferentSystem", "d.q = d.band(1450, 60);", "d.Ccal = rand(stream, 25, 4);",
           "d.Xcal = d.Ccal * d.S + 0.5 * rand(stream, 25, 1) * d.q + 1e-6 * randn(stream, 25, p);")
    data = "interferentSystem drawn with NumPy (seed 1000 + s)"
    d = interferent_system(18)
    src = mf.pin("zeroAugmentationEqualsCLS", "pacls = fit(patworks.regression.PACLS(), d.Xcal, d.Ccal);",
                 "testCase.verifyEqual(predict(pacls, d.Xtest), predict(cls, d.Xtest), AbsTol=1e-12);",
                 "testCase.verifyEqual(fixed.AugmentationSpectra, zeros(0, size(d.S, 2)));")
    Kcal = np.linalg.pinv(d["Ccal"]) @ d["Xcal"]
    out.append(case("zeroAugmentationEqualsCLS", src, "PACLS", {}, d["Xcal"], d["Ccal"], data=data,
                    checks=[predict(d["Xtest"], d["Xtest"] @ np.linalg.pinv(Kcal), 1e-12)]))
    out.append(case("zeroAugmentationEqualsCLS_fixed", src, "PACLS", {"pureSpectra": enc(d["S"])}, None, data=data,
                    checks=[predict(d["Xtest"], d["Xtest"] @ np.linalg.pinv(d["S"]), 1e-12),
                            {"kind": "fittedRows", "field": "augmentationSpectra", "rows": 0}]))
    d = interferent_system(19)
    src = mf.pin("augmentationRemovesInterferentBias", "testCase.verifyGreaterThan(biasCLS, 0.02);",
                 "supplied = fit(patworks.regression.PACLS(Augmentation=d.q), d.Xcal, d.Ccal);",
                 "testCase.verifyLessThan(rms(C - d.Ctest, 'all'), 1e-3);",
                 "testCase.verifyGreaterThan(abs(shape * d.q.') / norm(d.q), 0.999);",
                 "testCase.verifyLessThan(norm(library.ResidualShapes * d.S.'), 1e-8 * norm(d.S));",
                 "testCase.verifyEqual(predict(library, d.Xtest), predict(plain, d.Xtest), AbsTol=1e-9);")
    out.append(case("augmentationRemovesInterferentBias_cls", src, "CLS", {"algorithm": "ls"}, d["Xcal"], d["Ccal"], data=data,
                    checks=[{"kind": "rms", "X": enc(d["Xtest"]), "truth": enc(d["Ctest"]), "above": 0.02}]))
    out.append(case("augmentationRemovesInterferentBias_supplied", src, "PACLS", {"augmentation": enc(d["q"][None])}, d["Xcal"], d["Ccal"], data=data,
                    checks=[{"kind": "rms", "X": enc(d["Xtest"]), "truth": enc(d["Ctest"]), "below": 1e-3},
                            {"kind": "predictShape", "X": enc(d["Xtest"]), "field": "augmentationScores", "shape": [15, 1]},
                            {"kind": "identity", "X": enc(d["Xtest"]), "absTol": 1e-14}]))
    out.append(case("augmentationRemovesInterferentBias_residual", src, "PACLS", {"numResidualComponents": 1}, d["Xcal"], d["Ccal"], data=data,
                    checks=[{"kind": "shapeCosine", "shape": enc(d["q"][None]), "atLeast": 0.999},
                            {"kind": "rms", "X": enc(d["Xtest"]), "truth": enc(d["Ctest"]), "below": 1e-3}]))
    plain = d["Xtest"] @ np.linalg.pinv(d["S"])
    out.append(case("augmentationRemovesInterferentBias_libraryWithoutC", src, "PACLS", {"pureSpectra": enc(d["S"]), "numResidualComponents": 1}, d["Xcal"], data=data,
                    warning="patworks:regression:ResidualShapesNoEffect",
                    checks=[{"kind": "orthogonal", "S": enc(d["S"]), "atMost": 1e-8 * np.linalg.norm(d["S"], 2)},
                            predict(d["Xtest"], plain, 1e-9)]))
    out.append(case("augmentationRemovesInterferentBias_libraryWithC", src, "PACLS", {"pureSpectra": enc(d["S"]), "numResidualComponents": 1}, d["Xcal"], d["Ccal"], data=data,
                    checks=[{"kind": "rms", "X": enc(d["Xtest"]), "truth": enc(d["Ctest"]), "below": 1e-3}]))
    d = interferent_system(20)
    src = mf.pin("predictionTimeAugmentation", "model = fit(patworks.regression.PACLS(PureSpectra=d.S));",
                 "testCase.verifyLessThan(rms(predict(model, d.Xtest, Augmentation=d.q) - d.Ctest, 'all'), 1e-3);")
    out.append(case("predictionTimeAugmentation", src, "PACLS", {"pureSpectra": enc(d["S"])}, None, data=data,
                    checks=[{"kind": "rms", "X": enc(d["Xtest"]), "truth": enc(d["Ctest"]), "above": 0.02},
                            {"kind": "rms", "X": enc(d["Xtest"]), "truth": enc(d["Ctest"]), "below": 1e-3, "augmentation": enc(d["q"][None])}]))
    d = interferent_system(21)
    drift = np.vstack([d["band"](1100, 300), np.linspace(-1, 1, d["axis"].size)])
    rng = np.random.default_rng(210)
    repeats = rng.random((10, 2)) @ drift
    X = d["Ctest"] @ d["S"] + rng.random((15, 2)) @ drift
    src = mf.pin("repeatDriftIsReducedToItsSubspace", "drift = [d.band(1100, 300); linspace(-1, 1, numel(d.axis))];",
                 "Augmentation=repeats - mean(repeats, 1), NumAugmentationComponents=2));",
                 "testCase.verifyEqual(predict(reduced, X), predict(direct, X), AbsTol=1e-9);",
                 "testCase.verifyEqual(predict(direct, X), d.Ctest, AbsTol=1e-9);")
    out.append(case("repeatDriftIsReducedToItsSubspace", src, "PACLS",
                    {"pureSpectra": enc(d["S"]), "augmentation": enc(repeats - repeats.mean(0)), "numAugmentationComponents": 2}, None, data=data,
                    checks=[predict(X, d["Ctest"], 1e-9)]))
    out.append(case("repeatDriftIsReducedToItsSubspace_direct", src, "PACLS", {"pureSpectra": enc(d["S"]), "augmentation": enc(drift)}, None, data=data,
                    checks=[predict(X, d["Ctest"], 1e-9)]))
    d = interferent_system(23)
    src = mf.pin("paclsErrorIdentifiers", "Augmentation=d.S(2, :) + d.S(3, :))), 'patworks:regression:IllConditionedSpectra');",
                 "d.Xcal, d.Ccal), 'patworks:estimator:FeatureMismatch');",
                 "d.Xcal, d.Ccal), 'patworks:regression:TooManyComponents');",
                 "'patworks:regression:MissingCalibration');",
                 "testCase.verifyError(@() predict(model, d.Xtest(:, 1:10)), 'patworks:estimator:FeatureMismatch');")
    out.append(case("paclsErrors_illConditioned", src, "PACLS", {"pureSpectra": enc(d["S"]), "augmentation": enc((d["S"][1] + d["S"][2])[None])}, None,
                    data=data, error="patworks:regression:IllConditionedSpectra"))
    out.append(case("paclsErrors_width", src, "PACLS", {"augmentation": enc(np.ones((1, 7)))}, d["Xcal"], d["Ccal"], data=data, error="patworks:estimator:FeatureMismatch"))
    out.append(case("paclsErrors_tooMany", src, "PACLS", {"numResidualComponents": 30}, d["Xcal"], d["Ccal"], data=data, error="patworks:regression:TooManyComponents"))
    out.append(case("paclsErrors_noConcentrations", src, "PACLS", {}, d["Xcal"], data=data, error="patworks:regression:MissingCalibration", noDatasetResponses=True))
    out.append(case("paclsErrors_residualWithoutX", src, "PACLS", {"pureSpectra": enc(d["S"]), "numResidualComponents": 1}, None, data=data,
                    error="patworks:regression:MissingCalibration"))
    out.append(case("paclsErrors_predictWidth", src, "PACLS", {"pureSpectra": enc(d["S"])}, None, data=data,
                    checks=[{"kind": "predictError", "X": enc(d["Xtest"][:, :10]), "error": "patworks:estimator:FeatureMismatch"}]))

    # CoreReviewFixesTest
    x = np.linspace(1000, 1600, 121)
    K = np.vstack([np.exp(-((x - 1150) / 60) ** 2), np.exp(-((x - 1400) / 80) ** 2)])
    C = M([[0.3, 0.7], [0.6, 0.4], [0.5, 0.5], [0.2, 0.9]]); X = C @ K
    cr.pin("mixtureExample", "x = linspace(1000, 1600, 121);", "K = [exp(-((x-1150)/60).^2); exp(-((x-1400)/80).^2)];",
           "C = [0.3 0.7; 0.6 0.4; 0.5 0.5; 0.2 0.9];")
    out.append(case("paclsPredictUnwrapsBeforeDiagnostics",
                    cr.pin("paclsPredictUnwrapsBeforeDiagnostics", "model = fit(patworks.regression.PACLS(PureSpectra=K), X);",
                           "testCase.verifyEqual(predict(model, d), C, AbsTol=1e-10);"),
                    "PACLS", {"pureSpectra": enc(K)}, X, checks=[predict(X, C, 1e-10)]))
    src = cr.pin("fixedLibraryCLSInAPipelineIgnoresResponses", "patworks.regression.CLS(Algorithm=\"ls\", PureSpectra=K)}), d);",
                 "testCase.verifyEqual(predict(pipe, X), C, AbsTol=1e-10);",
                 "testCase.verifyEqual(predict(paclsPipe, X), C, AbsTol=1e-10);",
                 "'patworks:regression:ConflictingCalibration');")
    out.append(case("fixedLibraryCLSInAPipelineIgnoresResponses", src, "CLS", {"algorithm": "ls", "pureSpectra": enc(K)}, X,
                    checks=[{"kind": "pipeline", "X": enc(X), "expected": enc(C), "absTol": 1e-10}]))
    out.append(case("fixedLibraryPACLSInAPipelineIgnoresResponses", src, "PACLS", {"pureSpectra": enc(K)}, X,
                    checks=[{"kind": "pipeline", "X": enc(X), "expected": enc(C), "absTol": 1e-10}]))
    out.append(case("fixedLibraryCLSConflictingCalibration", src, "CLS", {"pureSpectra": enc(K)}, X, C, error="patworks:regression:ConflictingCalibration"))
    calibration = np.vstack([X, X[0] + 0.05 * K[0] * np.linspace(0, 1, K.shape[1])])
    out.append(case("residualShapesWithoutConcentrationsWarn",
                    cr.pin("residualShapesWithoutConcentrationsWarn", "calibration = [X; X(1, :) + 0.05*K(1, :).*linspace(0, 1, size(K, 2))];",
                           "'patworks:regression:ResidualShapesNoEffect');",
                           "predict(plain, calibration), AbsTol=1e-10);"),
                    "PACLS", {"pureSpectra": enc(K), "numResidualComponents": 1}, calibration,
                    warning="patworks:regression:ResidualShapesNoEffect",
                    checks=[predict(calibration, calibration @ np.linalg.pinv(K), 1e-10)]))
    return out


def mcr_cases(root):
    nm = Source(root, "NativeMixturesTest.m")
    st = Source(root, "NativeNumericalStressTest.m")
    out = []
    S = M([[1, .2, 2, 1], [.1, 1, 1, 2]]); C = M([[1, 0], [0, 1], [1, 1], [2, 1], [1, 3]]); X = C @ S
    known = S.copy(); known[:, 2:4] = np.nan; initial = S.copy(); initial[:, 2:4] *= .6
    out.append(case("mcrPartialEqualityConvergenceIsInvariantToSpectralUnits",
                    nm.pin("mcrPartialEqualityConvergenceIsInvariantToSpectralUnits", "known=S;known(:,3:4)=NaN;initial=S;initial(:,3:4)=.6*initial(:,3:4);",
                           "testCase.verifyGreaterThan(small.NumIterations,2);",
                           "testCase.verifyEqual(small.Spectra/1e-12,base.Spectra,AbsTol=1e-6);",
                           "testCase.verifyEqual(predict(small,[3 4]*S*1e-12),predict(base,[3 4]*S),AbsTol=1e-6);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(initial), "knownSpectra": enc(known), "maxIterations": 200, "tolerance": 1e-12}, X,
                    checks=[{"kind": "unitInvariance", "factor": 1e-12, "absTol": 1e-6, "minIterations": 3, "X": enc(M([[3, 4]]) @ S)}]))
    S = M([[1, 0, 2, 1], [0, 1, 1, 2]]); C = M([[1, 0], [0, 1], [1, 1], [2, 1], [1, 3]])
    out.append(case("mcrKnownSpectraRecoverIndependentMixtures",
                    nm.pin("mcrKnownSpectraRecoverIndependentMixtures", "S=[1 0 2 1;0 1 1 2]; C=[1 0;0 1;1 1;2 1;1 3];",
                           "testCase.verifyEqual(model.Spectra,S);", "testCase.verifyEqual(predict(model,[3 4]*S),[3 4],AbsTol=1e-10);",
                           "testCase.verifyLessThanOrEqual(max(diff(model.ObjectiveHistory)),1e-10);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(S), "knownSpectra": enc(S)}, C @ S,
                    checks=[fitted("spectra", S, 0), predict(M([[3, 4]]) @ S, [[3, 4]], 1e-10), {"kind": "historyNonincreasing", "tol": 1e-10}]))
    S = M([[1, .1, 2, 1], [.2, 1, 1, 2]]); known = np.full(S.shape, np.nan); known[:, [0, 3]] = S[:, [0, 3]]
    out.append(case("mcrPartialSpectralEqualitiesAreExact",
                    nm.pin("mcrPartialSpectralEqualitiesAreExact", "S=[1 .1 2 1;.2 1 1 2]; C=[1 0;0 1;1 1;2 1;1 3];",
                           "known=nan(size(S));known(:,[1 4])=S(:,[1 4]);",
                           "testCase.verifyEqual(model.Spectra(:,[1 4]),S(:,[1 4]));",
                           "testCase.verifyLessThan(max(model.diagnostics(C*S).QResiduals),1e-16);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(S), "knownSpectra": enc(known)}, C @ S,
                    checks=[{"kind": "fittedColumns", "field": "spectra", "columns": [0, 3], "expected": enc(S[:, [0, 3]]), "absTol": 0},
                            {"kind": "maxPredict", "X": enc(C @ S), "field": "qResiduals", "below": 1e-16}]))
    S = M([[1, 0, 2, 1], [0, 1, 1, 2]]); C = M([[1, 0], [0, 1], [.2, .8], [.6, .4], [.5, .5]])
    out.append(case("mcrClosureIsEnforcedDuringConcentrationFit",
                    nm.pin("mcrClosureIsEnforcedDuringConcentrationFit", "S=[1 0 2 1;0 1 1 2]; C=[1 0;0 1;.2 .8;.6 .4;.5 .5];",
                           "testCase.verifyEqual(sum(actual,2),1,AbsTol=1e-12);", "testCase.verifyEqual(actual,[.3 .7],AbsTol=1e-10);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(S), "knownSpectra": enc(S), "closure": True}, C @ S,
                    checks=[{"kind": "rowSums", "X": enc(M([[.3, .7]]) @ S), "expected": 1, "absTol": 1e-12},
                            predict(M([[.3, .7]]) @ S, [[.3, .7]], 1e-10)]))
    S = M([[1, 2, 3]])
    out.append(case("oneComponentMcrClosureRemainsExact",
                    nm.pin("oneComponentMcrClosureRemainsExact", "S=[1 2 3];X=repmat(S,4,1);",
                           "testCase.verifyEqual(predict(model,2*S),1,AbsTol=1e-12);"),
                    "MCR", {"numComponents": 1, "initialSpectra": enc(S), "knownSpectra": enc(S), "closure": True}, np.tile(S, (4, 1)),
                    checks=[predict(2 * S, [[1]], 1e-12)]))
    S = M([[1, .2, 2, 1], [.1, 1, 1, 2]]); C = M([[1, 0], [0, 1], [.2, .8], [.6, .4], [.5, .5]])
    diff = S[0] - S[1]; coef = max(0, min(1, -S[1] @ diff / (diff @ diff)))
    out.append(case("mcrClosureHandlesZeroObservationWithoutZeroDualTolerance",
                    nm.pin("mcrClosureHandlesZeroObservationWithoutZeroDualTolerance", "coefficient=max(0,min(1,-S(2,:)*difference.'/sum(difference.^2)));",
                           "testCase.verifyEqual(actual,[coefficient 1-coefficient],AbsTol=1e-11);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(S), "knownSpectra": enc(S), "closure": True}, C @ S,
                    checks=[predict(np.zeros((1, 4)), [[coef, 1 - coef]], 1e-11),
                            {"kind": "rowSums", "X": enc(np.zeros((1, 4))), "expected": 1, "absTol": 1e-12}]))
    Xn = M([[.3, .7]]) @ S + M([[.05, -.07, .03, .02]])
    coef = max(0, min(1, (Xn[0] - S[1]) @ diff / (diff @ diff)))
    out.append(case("mcrNonorthogonalClosureMatchesIndependentTwoComponentFit",
                    nm.pin("mcrNonorthogonalClosureMatchesIndependentTwoComponentFit", "X=[.3 .7]*S+[.05 -.07 .03 .02];difference=S(1,:)-S(2,:);",
                           "testCase.verifyEqual(predict(model,X),[coefficient 1-coefficient],AbsTol=1e-11);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(S), "knownSpectra": enc(S), "closure": True}, C @ S,
                    checks=[predict(Xn, [[coef, 1 - coef]], 1e-11)]))
    S = M([[1, 0, 2, 1], [0, 1, 1, 2]]); C = M([[1, 0], [0, 1], [1, 1], [2, 1], [1, 3]])
    out.append(case("mcrNoClosurePreservesNonunitTotal",
                    nm.pin("mcrNoClosurePreservesNonunitTotal", "KnownSpectra=S,Closure=false,NJobs=1),C*S);",
                           "testCase.verifyEqual(predict(model,[3 4]*S),[3 4],AbsTol=1e-10);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(S), "knownSpectra": enc(S), "closure": False}, C @ S,
                    checks=[predict(M([[3, 4]]) @ S, [[3, 4]], 1e-10)]))
    X = M([[1, 2, 1, 3], [2, 1, 2, 2], [3, 2, 1, 1], [1, 3, 2, 1], [2, 2, 3, 1]])
    out.append(case("mcrRandomStartsPreserveCallerRandomStream",
                    nm.pin("mcrRandomStartsPreserveCallerRandomStream", "X=[1 2 1 3;2 1 2 2;3 2 1 1;1 3 2 1;2 2 3 1]; before=rng;",
                           "MaxIterations=12,Seed=17,NJobs=1),X);", "testCase.verifyEqual(first.Spectra,second.Spectra);",
                           "testCase.verifyLessThanOrEqual(max(diff(first.ObjectiveHistory)),1e-10);"),
                    "MCR", {"numComponents": 2, "numStarts": 2, "maxIterations": 12, "seed": 17}, X,
                    checks=[{"kind": "deterministic"}, {"kind": "historyNonincreasing", "tol": 1e-10}]))
    C = M([[1, -2], [0, 1], [1, -1], [2, 1], [1, 3]])
    out.append(case("mcrSelectiveNonnegativityAllowsSignedComponent",
                    nm.pin("mcrSelectiveNonnegativityAllowsSignedComponent", "S=[1 0 2 1;0 1 1 2]; C=[1 -2;0 1;1 -1;2 1;1 3];",
                           "KnownSpectra=S,ConcentrationNonnegative=[true false],NJobs=1),C*S);",
                           "testCase.verifyEqual(predict(model,C*S),C,AbsTol=1e-10);"),
                    "MCR", {"numComponents": 2, "initialSpectra": enc(S), "knownSpectra": enc(S), "concentrationNonnegative": [True, False]}, C @ S,
                    checks=[predict(C @ S, C, 1e-10)]))
    S = M([[1, .2, 2, 1, .5, 0], [.1, 1, 1, 2, .2, .5]]); C = M([[1, 0], [0, 1], [1, 1], [2, 1], [1, 3]])
    out.append(case("mcrMultistartWithKnownSpectra",
                    nm.pin("mcrMultistartParforMatchesSerialAndSuppressesInnerWork", "S=[1 .2 2 1 .5 0;.1 1 1 2 .2 .5]; C=[1 0;0 1;1 1;2 1;1 3];X=C*S;",
                           "NumStarts=3,Seed=17,NJobs=1),X);",
                           "testCase.verifyEqual(predict(parallel,[2 4]*S),predict(serial,[2 4]*S),AbsTol=1e-11);"),
                    "MCR", {"numComponents": 2, "knownSpectra": enc(S), "numStarts": 3, "seed": 17}, C @ S,
                    note="the parfor test compares parallel with serial fits; with every spectrum known both predict [2 4]",
                    checks=[fitted("spectra", S, 0), predict(M([[2, 4]]) @ S, [[2, 4]], 1e-10), {"kind": "deterministic"}]))
    S = M([[1, .2, .5, 1, 0], [.1, 1, .3, 0, 1], [.5, .1, 1, .3, .2]])
    C = np.vstack([np.eye(3), [[.2, .3, .5], [.4, .3, .3], [.1, .8, .1]]])
    Xq = M([[-1, .5, 2, .5, 1], [2, -1, .2, 1, 0], [1, 1, 1, 1, 1], [0, 0, 0, 0, 0]])
    out.append(case("closureMatchesIndependentEnumerationOfSimplexFaces",
                    st.pin("closureMatchesIndependentEnumerationOfSimplexFaces", "S=[1 .2 .5 1 0;.1 1 .3 0 1;.5 .1 1 .3 .2];",
                           "X=[-1 .5 2 .5 1;2 -1 .2 1 0;ones(1,5);zeros(1,5)];",
                           "testCase.verifyEqual(actual,expected,AbsTol=1e-9);"),
                    "MCR", {"numComponents": 3, "initialSpectra": enc(S), "knownSpectra": enc(S), "closure": True}, C @ S,
                    checks=[predict(Xq, exhaustive_fit(S, Xq, np.ones(3, bool), 1.0), 1e-9),
                            {"kind": "rowSums", "X": enc(Xq), "expected": 1, "absTol": 1e-12},
                            {"kind": "minPredict", "X": enc(Xq), "field": "concentrations", "atLeast": -1e-12}]))
    return out


def main():
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    cases = cls_cases(root) + [mixture_cv_case(root)] + calibration_free_cases(root) + mcr_cases(root)
    names = [c["name"] for c in cases]
    assert len(set(names)) == len(names), "duplicate case names"
    # Large matrices are stored once in "matrices" and referenced as {"$m": key}.
    table, keys = {}, {}

    def share(value):
        if isinstance(value, dict):
            return {k: share(v) for k, v in value.items()}
        if isinstance(value, list) and value and isinstance(value[0], list) and sum(len(r) for r in value) > 40:
            text = json.dumps(value, separators=(",", ":"))
            if text not in keys:
                keys[text] = f"m{len(keys)}"
                table[keys[text]] = value
            return {"$m": keys[text]}
        if isinstance(value, list):
            return [share(v) for v in value]
        return value
    cases = [share(c) for c in cases]
    out = {"source": "https://github.com/JeppeHagedorn/patworks", "patworksCommit": commit,
           "matrices": table, "cases": cases}
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/mixture_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    counts = {m: sum(c["model"] == m for c in cases) for m in ("CLS", "PACLS", "MCR")}
    print(f"wrote {target.name} ({target.stat().st_size} bytes), PATworks {commit[:7]}: {len(cases)} cases {counts}")


if __name__ == "__main__":
    main()

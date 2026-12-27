#!/usr/bin/env python3
"""Copy what PATworks' tests of RobustPCA, RobustPLS and FAST-MCD state into one fixture.

    python3 -I tools/extract_robust_fixtures.py /path/to/patworks

Transcribed are the cases whose data are formulas or tables. Each quotes
MATLAB lines that must occur verbatim in the test (their line numbers are
recorded), so an upstream change stops the script instead of leaving a stale
fixture. Expected values that a test computes from its own data (an SVD, the
closed forms of MCDObjectiveTest, least squares beside RobustPLS) are computed
here from the same expression with NumPy; none comes from MATLAB.

The set of MCDObjectiveTest (13 rows of 2 variables with its best subset of 8)
is copied from PATworks' tests/fixtures/independent_grid.json, which its
generator makes with Python's standard library, as is the rest of that grid
(tools/extract_grid_fixtures.py).

The other cases of these tests draw normal numbers (MATLAB's randn), which
cannot be drawn again: crates/patworks-core/tests/robust.rs makes data in the
same way from its own normal numbers and asks what the test asks.

Writes crates/patworks-core/tests/fixtures/robust_patworks.json, read by
crates/patworks-core/tests/robust.rs and tools/check_robust.mjs.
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


def classical(X, k):
    _, s, Vt = np.linalg.svd(X - X.mean(axis=0), full_matrices=False)
    return {"projector": (Vt[:k].T @ Vt[:k]).tolist(), "explainedVariance": (s[:k] ** 2 / (len(X) - 1)).tolist(), "mean": X.mean(axis=0).tolist()}


def helpers(root):
    core = Source(root, "RobustCoreTest.m")
    return {
        "source": core.pin("distributionHelpersMatchTabulatedValues",
                           "normalQuantile(.975),1.959963984540054,AbsTol=1e-12);", "chi2Quantile(.95,1),1.959963984540054^2,RelTol=1e-12);",
                           "chi2Quantile(.95,2),-2*log(.05),RelTol=1e-12);", "mcdConsistency(1,3),1);", "subsetSize(100,3,1),100);", "subsetSize(100,3,.5),52);"),
        "normalQuantile": [[0.975, 1.959963984540054]],
        "chi2Quantile": [[0.95, 1, 1.959963984540054 ** 2], [0.95, 2, -2 * np.log(0.05)]],
        "consistencyOfAll": [3, 1],
        "zeroScale": {"source": core.pin("univariateMcdEqualsBruteForceWindowSearch", "uniMCD([zeros(10,1);(1:3)'],8);", "testCase.verifyEqual(zeroScale,0);"),
                      "x": [0] * 10 + [1, 2, 3], "h": 8},
        "mahalanobis": {"source": core.pin("mahalanobisHandlesSingularDirections", "E=[1 0;2 1e-3;3 0];S=diag([4 0]);", "testCase.verifyEqual(d,[.5;Inf;1.5],AbsTol=1e-14);",
                                           "full=patworks.internal.robust.mahalanobis([1 2],[2 1;1 2]);", "testCase.verifyEqual(full,sqrt([1 2]/[2 1;1 2]*[1;2]),AbsTol=1e-14);"),
                        "cases": [{"E": [[1, 0], [2, 1e-3], [3, 0]], "S": [[4, 0], [0, 0]], "d": [0.5, "infinite", 1.5]},
                                  {"E": [[1, 2]], "S": [[2, 1], [1, 2]], "d": [float(np.sqrt(np.array([1, 2]) @ np.linalg.solve([[2.0, 1], [1, 2]], [1, 2])))]}]},
    }


def objective(root):
    src = Source(root, "MCDObjectiveTest.m")
    source = src.pin("minimumAndCorrectedScatterAreReproducible",
                     "testCase.verifyEqual(best(:), data.mcd.subset);",
                     "estimate = patworks.internal.robust.fastMCD(x, 8, 500, RandStream('mt19937ar', 'Seed', 319));",
                     "testCase.verifyEqual(exp(estimate.LogDeterminant), ordered(1), RelTol=1e-12);",
                     "correction = @(alpha) alpha / (alpha + (1-alpha)*log1p(-alpha));",
                     "weights = squaredDistances(x - center, covariance) <= -2*log(0.025);",
                     "testCase.assertEqual(size(inliers, 1), 9);",
                     "covariance = (residual.' * residual / (size(inliers, 1) - 1)) * correction(0.975);",
                     "testCase.verifyEqual(actual, expected, AbsTol=1e-12 * max(abs(expected), [], 'all'));")
    data = json.loads((root / "tests/fixtures/independent_grid.json").read_text())["mcd"]
    x, best = np.array(data["x"]), np.array(data["subset"]) - 1
    correction = lambda a: a / (a + (1 - a) * np.log1p(-a))
    quadratic = lambda z, c: (c[1, 1] * z[:, 0] ** 2 - 2 * c[0, 1] * z[:, 0] * z[:, 1] + c[0, 0] * z[:, 1] ** 2) / (c[0, 0] * c[1, 1] - c[0, 1] ** 2)
    raw_center = x[best].mean(axis=0)
    scatter = (x[best] - raw_center).T @ (x[best] - raw_center) / 8
    raw = scatter * correction(8 / 13)
    weights = quadratic(x - raw_center, raw) <= -2 * np.log(0.025)
    assert weights.sum() == 9
    center = x[weights].mean(axis=0)
    covariance = np.cov(x[weights], rowvar=False) * correction(0.975)
    return {
        "source": source, "X": data["x"], "h": 8, "numTrials": 500, "seed": 319, "relativeTol": 1e-12,
        "subset": best.tolist(), "determinant": float(np.linalg.det(scatter)), "rawCenter": data["center"], "rawCovariance": raw.tolist(),
        "weights": np.flatnonzero(weights).tolist(), "center": center.tolist(), "covariance": covariance.tolist(),
        "distances": np.sqrt(quadratic(x - center, covariance)).tolist(),
    }


def models(root):
    """Fits of RobustPCA: options as pw.robustPca takes them, and what the test asks."""
    native, offset, latent = (Source(root, f"{name}.m") for name in ("NativeRobustModelsTest", "RobustOffsetTest", "LatentGeometryTest"))
    a = np.arange(64) * 2 * np.pi / 64
    waves = np.column_stack([2 * np.cos(a), np.sin(a), 0.2 * np.cos(2 * a)]) + [3, -5, 2]
    count = np.arange(1.0, 21.0)
    t = np.arange(40) * np.pi / 20
    third = np.column_stack([np.cos(t), np.sin(t), 1e-7 * np.cos(2 * t), 1e10 * np.ones(40)])
    shape = np.vstack([np.linspace(1, 2, 8), np.linspace(-1, 1, 8)]) * 0.01
    signal = 10 + np.column_stack([np.cos(t), np.sin(t)]) @ shape
    constant = 1e10 * np.ones((40, 1))
    r = np.arange(1.0, 7.0)[:, None]
    anomalies = np.tile([9.0, -5, 12, 8], (6, 1)) + np.hstack([np.zeros((6, 2)), r, -r])
    plane = np.vstack([np.column_stack([2 * np.cos(t), np.sin(t), np.zeros((40, 2))]), anomalies])
    queries = np.array([[0, 0, 1, -1], [1, 1, 0, 2], [-1, 2, -5, 2], [0.2, -0.5, 0, 0], [1.4, -1.2, 1, 1]])
    projected = queries.copy()
    projected[:, 2:] = 0
    line = np.arange(-20.0, 21.0)
    e = np.arange(40) * 2 * np.pi / 40
    few = {"alpha": 0.75, "confidence": 0.975, "numTrials": 30, "useMCD": True, "seed": 1}
    weak = offset.pin("weakBandIsKeptWhenAnOffsetAlsoAddsRounding", "signal = 10 + [cos(t), sin(t)] * shape;", "testCase.verifyEqual(plain.Rank, 2);", "testCase.verifyGreaterThanOrEqual(weak.Rank, 3);")
    steps = native.pin("projectionWorksInsideNativePipeline", "X=[cos(a),sin(a),.1*cos(2*a)];Y=X*[2;-3;0];",
                       "patworks.Pipeline({patworks.decomposition.RobustPCA(NumComponents=2,Alpha=1),patworks.regression.MLR()});", "testCase.verifyEqual(predict(fitted,X),Y,AbsTol=1e-10);")
    piped = np.column_stack([np.cos(a), np.sin(a), 0.1 * np.cos(2 * a)])
    return [
        {"name": "full coverage is the classical subspace",
         "source": native.pin("pcaFullCoverageMatchesIndependentClassicalSubspace", "X=[2*cos(a),sin(a),.2*cos(2*a)]+[3 -5 2];",
                              "patworks.decomposition.RobustPCA(NumComponents=2,Alpha=1),X);", "testCase.verifyEqual(fitted.Mean,mean(X,1),AbsTol=1e-10);"),
         "X": waves.tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {**classical(waves, 2), "tol": 1e-10}},
        {"name": "constant data",
         "source": native.pin("pcaRejectsConstantAndExcessiveComponents", "patworks.decomposition.RobustPCA(),ones(20,4)), ...", "'patworks:robust:ZeroRank');"),
         "X": np.ones((20, 4)).tolist(), "options": {}, "error": "patworks:robust:ZeroRank"},
        {"name": "more components than directions",
         "source": native.pin("pcaRejectsConstantAndExcessiveComponents", "patworks.decomposition.RobustPCA(NumComponents=3),[(1:20)' (1:20)'.^2]), ...", "'patworks:robust:TooManyComponents');"),
         "X": np.column_stack([count, count ** 2]).tolist(), "options": {"numComponents": 3}, "error": "patworks:robust:TooManyComponents"},
        {"name": "names of the features",
         "source": native.pin("pcaMetadataUsesComponentNames", "X=[cos(a),sin(a),cos(2*a)];", "testCase.verifyEqual(M.FeatureNames,[\"robpca0\",\"robpca1\"]);"),
         "X": np.column_stack([np.cos(e), np.sin(e), np.cos(2 * e)]).tolist(), "options": {"numComponents": 2}, "expect": {"names": ["robpca0", "robpca1"]}},
        {"name": "a row is judged by itself, whatever stands beside it",
         "source": native.pin("pcaOutlierFlagsAreIndependentOfCompanionRows", "t=(-20:20)';X=[t 2*t];", "single=diagnostics(fitted,[1 2.001]);batch=diagnostics(fitted,[1 2.001;1e20 2e20]);",
                              "testCase.verifyFalse(single.InlierMask);", "testCase.verifyEqual(batch.OrthogonalDistance(1),single.OrthogonalDistance,AbsTol=1e-12);"),
         "X": np.column_stack([line, 2 * line]).tolist(), "options": {"numComponents": 1},
         "expect": {"companion": {"alone": [[1, 2.001]], "together": [[1, 2.001], [1e20, 2e20]], "tol": 1e-12}}},
        {"name": "partial coverage finds an exact plane and leaves out the rows off it",
         "source": latent.pin("partialCoverageFindsAnExactPlaneAndRejectsOffPlaneRows", "anomalies = repmat([9 -5 12 8], 6, 1) + [zeros(6, 2), (1:6)', -(1:6)'];",
                              "patworks.decomposition.RobustPCA(NumComponents=2, Alpha=0.75, Seed=0), x);", "testCase.verifyEqual(pca.InlierMask, clean);",
                              "queries = [0 0 1 -1; 1 1 0 2; -1 2 -5 2; 0.2 -0.5 0 0; 1.4 -1.2 1 1];",
                              "verifyScaled(testCase, inverseTransform(pca, transform(pca, queries)), projected, \"RobustPCA\");"),
         "X": plane.tolist(), "options": {"numComponents": 2, "alpha": 0.75, "seed": 0},
         "expect": {"outliers": list(range(40, 46)), "queries": queries.tolist(), "reconstruction": projected.tolist(), "reconstructionRelativeTol": 1e-10}},
        {"name": "a weak direction beside a large constant variable stays",
         "source": offset.pin("genuineThirdDirectionSurvivesLargeUnrelatedBaseline", "x = [cos(t), sin(t), 1e-7 * cos(2 * t), 1e10 * ones(40, 1)];",
                              "p = patworks.internal.robust.robpca(x, 2, 0.75, 0.975, 30, true, ...", "testCase.verifyEqual(p.Rank, 3);"),
         "X": third.tolist(), "options": {"numComponents": 2, **few}, "expect": {"rank": 3}},
        {"name": "rounding on an offset is no direction", "source": weak, "X": np.hstack([signal, constant]).tolist(), "options": {"numComponents": 2, **few}, "expect": {"rank": 2}},
        {"name": "a weak band stays when an offset adds rounding", "source": weak,
         "X": np.hstack([signal, 1e-7 * np.cos(2 * t)[:, None], constant]).tolist(), "options": {"numComponents": 2, **few}, "expect": {"rankAtLeast": 3}},
        {"name": "robust PCA, then MLR", "source": steps, "X": piped.tolist(), "y": (piped @ [2, -3, 0]).tolist(), "options": {"numComponents": 2, "alpha": 1},
         "expect": {"predictionsTol": 1e-10}},
    ]


def regressions(root):
    """Fits of RobustPLS: options as pw.robustPls takes them, and what the test asks. Y has a column for every response."""
    native, latent, triage, paths = (Source(root, f"{name}.m") for name in ("NativeRobustModelsTest", "LatentGeometryTest", "SampleDiagnosticsTest", "NativeLatentDiagnosticsTest"))
    least_squares = lambda X, Y: np.linalg.lstsq(np.column_stack([X, np.ones(len(X))]), Y, rcond=None)[0]
    a = np.arange(64) * 2 * np.pi / 64
    ring = np.column_stack([np.cos(a), np.sin(a)])
    flat = np.column_stack([2 * np.cos(a), np.sin(a)]) + [3, -5]
    Y = (4 + flat @ [2, -3] + 0.2 * np.cos(2 * a))[:, None]
    B = least_squares(flat, Y)
    b = np.arange(80) * 2 * np.pi / 80
    many = np.column_stack([2 * np.cos(b), np.sin(b)]) + [3, -5]
    two = many @ np.array([[2.0, -1], [-3, 4]]) + [7, -2] + np.column_stack([0.1 * np.cos(2 * b), 0.2 * np.sin(2 * b)])
    future = np.array([[2.0, 4], [-3, 1], [8, -6]])
    c = np.arange(20) * 2 * np.pi / 20
    three = np.column_stack([np.cos(c), np.sin(c), np.cos(2 * c) + 0.1 * np.sin(3 * c)])
    exact = (2 + ring @ [3, -1])[:, None]
    exact_source = native.pin("exactFitResidualsHaveZeroDistanceAndNovelErrorsInfinite", "a=(0:63)'*2*pi/64;X=[cos(a),sin(a)];Y=2+X*[3;-1];", "exact=diagnostics(fitted,X,Y);novel=diagnostics(fitted,X,Y+.1);",
                              "testCase.verifyEqual(exact.ResponseDistance,zeros(64,1));", "testCase.verifyEqual(novel.ResponseDistance,Inf(64,1));")
    count = np.arange(1.0, 31.0)
    t = np.arange(40) * np.pi / 20
    r = np.arange(1.0, 7.0)[:, None]
    u, v = 2 * np.cos(t), np.sin(t)
    plane = np.vstack([np.column_stack([u, v, np.zeros((40, 2))]), np.tile([9.0, -5, 12, 8], (6, 1)) + np.hstack([np.zeros((6, 2)), r, -r])])
    queries = np.array([[0, 0, 0, 0], [1, 1, 0, 0], [-1, 2, 0, 0], [0.2, -0.5, 0, 0], [1.4, -1.2, 0, 0.0]])
    d = np.arange(60) * 2 * np.pi / 60
    folds = np.column_stack([np.cos(d), np.sin(d)])
    s = np.arange(1.0, 33.0)[:, None] * np.arange(1.0, 6.0)
    waves = np.sin(s / 7) + np.cos(s / 13) + 0.02 * np.cos(np.arange(1.0, 33.0)[:, None] ** 2 * np.arange(1.0, 6.0))
    later = waves[2:8] + 0.07 * np.cos(np.arange(1.0, 7.0)[:, None] * np.arange(1.0, 6.0))
    fits = [
        {"name": "full coverage is least squares",
         "source": native.pin("plsFullCoverageMatchesIndependentLeastSquares", "a=(0:63)'*2*pi/64;X=[2*cos(a),sin(a)]+[3 -5];Y=4+X*[2;-3]+.2*cos(2*a);", "patworks.regression.RobustPLS(NumComponents=2,Alpha=1),X,Y);",
                              "testCase.verifyEqual(fitted.Coef,independent(1:2)',AbsTol=1e-10);", "testCase.verifyEqual(predict(fitted,X),[X ones(64,1)]*independent,AbsTol=1e-10);"),
         "X": flat.tolist(), "Y": Y.tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {"coef": B[:2].tolist(), "intercept": B[2].tolist(), "tol": 1e-10}},
        {"name": "two responses",
         "source": native.pin("plsSupportsMultipleResponsesAndCalibrationTransforms", "Y=X*[2 -1;-3 4]+[7 -2]+[.1*cos(2*a),.2*sin(2*a)];", "future=[2 4;-3 1;8 -6];reference=[X ones(80,1)]\\Y;",
                              "testCase.verifyEqual(predict(fitted,future),[future ones(3,1)]*reference,AbsTol=1e-10);", "testCase.verifyEqual(reconstruct(fitted,future),T*fitted.XLoadings'+fitted.XMean,AbsTol=1e-11);"),
         "X": many.tolist(), "Y": two.tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {"queries": future.tolist(), "predictions": (np.column_stack([future, np.ones(3)]) @ least_squares(many, two)).tolist(), "tol": 1e-10}},
        {"name": "the distance of a residual is in calibration residual SDs",
         "source": native.pin("plsDiagnosticsUseCalibrationResidualCovariance", "Y=2+X*[3;-1]+.15*cos(2*a);", "testCase.verifyEqual(D.ResponseResiduals,Y-predict(fitted,X),AbsTol=1e-12);",
                              "testCase.verifyEqual(D.ResponseDistance,abs(D.ResponseResiduals)/sqrt(fitted.ResidualCovariance),AbsTol=1e-10);"),
         "X": ring.tolist(), "Y": (exact[:, 0] + 0.15 * np.cos(2 * a))[:, None].tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {"distanceTol": 1e-10}},
        {"name": "the residual variance counts the fitted coefficients",
         "source": native.pin("plsResidualCovarianceCountsTheFittedCoefficients", "a=(0:19)'*2*pi/20;X=[cos(a),sin(a),cos(2*a)+.1*sin(3*a)];", "Y=1+X*[2;-1;.5]+.2*sin(5*a+1);", "testCase.verifyEqual(fitted.ResidualCovariance,sum(residual.^2)/(20-2-1),RelTol=1e-10);"),
         "X": three.tolist(), "Y": (1 + three @ [2, -1, 0.5] + 0.2 * np.sin(5 * c + 1))[:, None].tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {"divisor": 17, "relativeTol": 1e-10}},
        {"name": "more components than directions",
         "source": native.pin("plsMissingResponsesAndRankReject", "X=[(1:30)',sin((1:30)'),cos((1:30)')];", "patworks.regression.RobustPLS(NumComponents=4),X,X(:,1)), ...", "'patworks:robust:TooManyComponents');"),
         "X": np.column_stack([count, np.sin(count), np.cos(count)]).tolist(), "Y": count[:, None].tolist(), "options": {"numComponents": 4}, "error": "patworks:robust:TooManyComponents"},
        {"name": "an exact fit: distance 0, and infinite for a new error", "source": exact_source,
         "X": ring.tolist(), "Y": exact.tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {"exactTol": 1e-11, "novelError": 0.1}},
        {"name": "the shorter fit when nothing is left to predict",
         "source": native.pin("exhaustedPredictiveCovarianceReturnsTheValidShorterFit", "testCase.verifyEqual(fitted.NumComponentsFitted,1);", "testCase.verifyEqual(fitted.TerminationReason,\"predictive-covariance-exhausted\");", "testCase.verifySize(transform(fitted,X),[64 1]);"),
         "X": ring.tolist(), "Y": exact.tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {"fitted": 1, "termination": "predictive-covariance-exhausted"}},
        {"name": "a row is judged by itself, whatever stands beside it",
         "source": native.pin("singularResponseDistanceIsIndependentOfCompanionRows", "query=[1 0;1e20 0];observed=predict(fitted,query)+[.001;0];", "testCase.verifyEqual(single.ResponseDistance,Inf);", "testCase.verifyEqual(batch.ResponseDistance(1),single.ResponseDistance);"),
         "X": ring.tolist(), "Y": exact.tolist(), "options": {"numComponents": 2, "alpha": 1}, "expect": {"companion": {"queries": [[1, 0], [1e20, 0]], "errors": [0.001, 0]}}},
        {"name": "partial coverage finds an exact plane and leaves out the rows off it",
         "source": latent.pin("partialCoverageFindsAnExactPlaneAndRejectsOffPlaneRows", "y = [4 + 2*u - v; (-51:-46)'];", "pls = fit(patworks.regression.RobustPLS(NumComponents=2, RobustComponents=2, ...", "Alpha=0.75, Seed=0), x, y);",
                              "testCase.verifyEqual(pls.InlierMask, clean);", "verifyScaled(testCase, predict(pls, projected), 4 + 2*projected(:, 1) - projected(:, 2), \"RobustPLS\");"),
         "X": plane.tolist(), "Y": np.concatenate([4 + 2 * u - v, np.arange(-51.0, -45.0)])[:, None].tolist(), "options": {"numComponents": 2, "robustComponents": 2, "alpha": 0.75, "seed": 0},
         "expect": {"outliers": list(range(40, 46)), "queries": queries.tolist(), "predictions": (4 + 2 * queries[:, 0] - queries[:, 1])[:, None].tolist(), "tol": 1e-10 * float(np.max(np.abs(4 + 2 * queries[:, 0] - queries[:, 1])))}},
        {"name": "T2 by the leading block of the score covariance",
         "source": paths.pin("robustPlsUsesTheFullLeadingRobustScoreCovariance", "NumComponents=2,NumTrials=30,Seed=19).fit(X,Y);", "scores=model.transform(Q);first=(scores(:,1)-model.ScoreCenter(1)).^2/model.ScoreCovariance(1,1);",
                             "testCase.verifyEqual(actual.Test.T2(:,2),expected.ScoreDistance.^2,AbsTol=2e-9);", "testCase.verifyEqual(actual.Test.Q(:,2),expected.OrthogonalDistance.^2,AbsTol=2e-10);",
                             "r=(1:32).';X=sin(r*(1:5)/7)+cos(r*(1:5)/13)+.02*cos(r.^2*(1:5));", "Y=[2*X(:,1)-.4*X(:,3),X(:,2)+.3*X(:,4)];Q=X(3:8,:)+.07*cos((1:6).'*(1:5));"),
         "X": waves.tolist(), "Y": np.column_stack([2 * waves[:, 0] - 0.4 * waves[:, 2], waves[:, 1] + 0.3 * waves[:, 3]]).tolist(), "options": {"numComponents": 2, "numTrials": 30, "seed": 19},
         "expect": {"path": {"queries": later.tolist(), "t2Tol": 2e-9, "qTol": 2e-10}}},
        {"name": "the folds of a cross-validation are fitted by themselves",
         "source": native.pin("crossValidationRefitsIndependentTrainingRows", "a=(0:59)'*2*pi/60;X=[cos(a),sin(a)];Y=2+X*[3;-1]+.1*cos(2*a);", "patworks.regression.RobustPLS(NumComponents=2,Alpha=1,NumTrials=20)});", "FoldIDs=repmat((1:3)',20,1), ...",
                              "testCase.verifyEqual(result.SplitPredictions{1},predict(independent,X(result.TestIndices{1},:)),AbsTol=1e-10);"),
         "X": folds.tolist(), "Y": (2 + folds @ [3, -1] + 0.1 * np.cos(2 * d))[:, None].tolist(), "options": {"numComponents": 2, "alpha": 1, "numTrials": 20}, "expect": {"foldIds": [i % 3 for i in range(60)], "foldTol": 1e-10}},
    ]
    places = {
        "source": triage.pin("robustArchetypesFollowTheOutlierMaps", "sd = [1; 1; 5; 5; 1; 5; 1];", "od = [1; 1; 1; 1; 9; 9; NaN];", "r = [0.5; -4; 0.5; 4; 0.5; 0.5; NaN];", "robustArchetypes(sd, od, r, 3, 2, 2.5);",
                             "testCase.verifyEqual(arch, [\"inlier\"; \"vertical-outlier\"; \"good-leverage\"; ...", "\"bad-leverage\"; \"spectral-residual\"; \"spectral-residual\"; \"inlier\"]);"),
        "limits": [3, 2, 2.5],
        "rows": [[1, 1, 0.5, "inlier"], [1, 1, -4, "vertical-outlier"], [5, 1, 0.5, "good-leverage"], [5, 1, 4, "bad-leverage"], [1, 9, 0.5, "spectral-residual"], [5, 9, 0.5, "spectral-residual"], [1, None, None, "inlier"]],
    }
    return fits, places


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source. Rows count from 0.",
        "helpers": helpers(root), "mcd": objective(root), "models": models(root),
    }
    out["regressions"], out["places"] = regressions(root)
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/robust_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['models']) + len(out['regressions'])} fits, {target.stat().st_size} bytes; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Copy what PATworks' tests of RobustPCA and FAST-MCD state into one fixture.

    python3 -I tools/extract_robust_fixtures.py /path/to/patworks

Transcribed are the cases whose data are formulas or tables. Each quotes
MATLAB lines that must occur verbatim in the test (their line numbers are
recorded), so an upstream change stops the script instead of leaving a stale
fixture. Expected values that a test computes from its own data (an SVD, the
closed forms of MCDObjectiveTest) are computed here from the same expression
with NumPy; none comes from MATLAB.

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


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source. Rows count from 0.",
        "helpers": helpers(root), "mcd": objective(root), "models": models(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/robust_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['models'])} fits, {target.stat().st_size} bytes; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

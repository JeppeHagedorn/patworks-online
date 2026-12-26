#!/usr/bin/env python3
"""Copy PATworks' independent-reference grid into a fixture of the port.

    python3 -I tools/extract_grid_fixtures.py /path/to/patworks

Pinned to PATworks commit 004e1f4: the script stops when the checkout is at
another commit, and the MATLAB lines that define each comparison must occur
verbatim, so an upstream change stops it instead of leaving a stale fixture.

Sources in the PATworks repository (tests/):
  fixtures/independent_grid.json     seeded synthetic data in six regimes and
                                     references computed from first principles
                                     with the Python standard library
                                     (make_independent_grid_fixture.py);
                                     nothing in it comes from PATworks
  +testSupport/comparisonGrid.m      what each reference is compared with, and
                                     its tolerance relative to the reference's
                                     infinity norm (IndependentGridTest)
  LatentGeometryTest.m               three-component PLS2 of the same data
                                     with a second, exactly linear response:
                                     its NIPALS reference (nipalsPredictions)
                                     is evaluated here with NumPy, for the
                                     IKPLS cases; tolerance 1e-10 of the
                                     largest reference entry

Left out: the contaminated MCD set, which extract_robust_fixtures.py takes.

Writes crates/patworks-core/tests/fixtures/grid_patworks.json, read by
tools/check_grid.mjs.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np

COMMIT = "004e1f4"

GRID_LINES = [
    'filter = patworks.preprocessing.SavGol(Window=7,PolyOrder=3, ...',
    'check("SG-"+key,@() transform(fit(filter,x),z(1,:)),c.filters.(key)\',1e-12)',
    'filter = patworks.preprocessing.NorrisWilliamsDerivative(Window=3,GapSize=3,Derivative=d);',
    'check("Norris-"+d,@() interior(filter,x,z),ref{d}\',1e-12)',
    'check("SNV",@() transform(fit(patworks.preprocessing.SNV(),x),z),c.snv,1e-12)',
    'check("MSC",@() transform(fit(patworks.preprocessing.MSC(),x),z),c.msc,1e-12)',
    'check("detrend",@() transform(fit(patworks.preprocessing.PolynomialBaseline(Order=1),x),z),c.detrend,1e-12)',
    'check("autoscale",@() transform(fit(patworks.preprocessing.StandardScaler(),x),z),c.autoscale,1e-12)',
    'check("PCA",@() reconstruct(x,z),c.pca,1e-10)',
    'check("RobustPCA-alpha1",@() robustReconstruction(x,z),c.pca,1e-10)',
    'model = fit(patworks.decomposition.RobustPCA(NumComponents=2,Alpha=1),x);',
    'check("RobustPLS-alpha1",@() predict(fit(patworks.regression.RobustPLS( ...',
    'NumComponents=2,Alpha=1),x,y),z),c.pls,1e-10)',
    'check("PCR",@() predict(fit(patworks.regression.PCR(NumComponents=2),x,y),z),c.pcr,1e-10)',
    'for alg = {1,2,"simpls","dspls"}',
    'Algorithm=alg{1},NumComponents=2),x,y),z),c.pls,1e-10)',
    '[~,limits] = patworks.diagnostics.sampleDiagnostics(model,x,Y=y);',
    'keys = ["T2CalibrationLimit","T2PredictionLimit","QCritical"];',
    'check(keys(i),@() limits.(keys(i)),c.limits(i),1e-10)',
    'keys = ["rmse","mae","r2","slope","sep","syx"];',
    'check(keys(i),@() patworks.metrics.evaluate(y,c.yhat,Metric=keys(i),SampleWeights=c.w),c.reg(i),1e-12)',
    'keys = ["accuracy","balancedAccuracy","mcc"];',
    'check(keys(i),@() patworks.metrics.evaluate(c.truth,c.labels,Metric=keys(i),SampleWeights=c.w),c.classification(i),1e-12)',
    'result = a(3:end-2);',
    'scale = norm(expected(:),Inf);',
]
LATENT_LINES = [
    "y = [c.y, 0.7*x(:, 3) + x(:, 6) - 0.4*x(:, 5)];",
    "expected = nipalsPredictions(x, y, c.z, 3);",
    "nipalsAlgorithm = struct('ikpls1', 1, 'ikpls2', 2, 'dspls', \"dspls\");",
    "testCase.verifyEqual(actual, expected, 'AbsTol', 1e-10 * max(abs(expected), [], 'all'), string(label));",
    "[u, ~, ~] = svd(xa'*yc, 'econ');",
    "predictions = queryScores*(scores\\yc) + mean(y, 1);",
]


def pin(path, root, snippets):
    lines = path.read_text().splitlines()
    found = []
    for snippet in snippets:
        hit = next((k for k, line in enumerate(lines) if snippet in line), None)
        if hit is None:
            sys.exit(f"{path.relative_to(root)}: line not found: {snippet}")
        found.append(hit + 1)
    return {"file": str(path.relative_to(root)), "lines": found, "matlab": snippets}


def nipals_predictions(x, y, z, k):
    """LatentGeometryTest's nipalsPredictions: X deflated by each score, the
    weight the dominant left singular vector of Xa'Y, least squares on the scores."""
    mu = x.mean(axis=0)
    xa, za, yc = x - mu, z - mu, y - y.mean(axis=0)
    scores, query = [], []
    for _ in range(k):
        w = np.linalg.svd(xa.T @ yc, full_matrices=False)[0][:, 0]
        t, tz = xa @ w, za @ w
        p = xa.T @ t / (t @ t)
        xa, za = xa - np.outer(t, p), za - np.outer(tz, p)
        scores.append(t)
        query.append(tz)
    b = np.linalg.lstsq(np.column_stack(scores), yc, rcond=None)[0]
    return np.column_stack(query) @ b + y.mean(axis=0)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1]).resolve()
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "--short=7", "HEAD"],
                          capture_output=True, text=True, check=True).stdout.strip()
    if head != COMMIT:
        sys.exit(f"PATworks checkout is at {head}, this script is pinned to {COMMIT}")
    tests = root / "tests"
    grid = json.loads((tests / "fixtures/independent_grid.json").read_text())
    names = [c["name"] for c in grid["cases"]]
    if names != ["ordinary", "collinear", "wide", "weighted", "tiny", "large"]:
        sys.exit(f"independent_grid.json: other regimes: {names}")
    pin(tests / "IndependentGridTest.m", root, ["testCase.assertEqual(height(r), 6*51 + 2);"])
    for c in grid["cases"]:
        x, z = np.array(c["x"]), np.array(c["z"])
        y2 = np.column_stack([c["y"], 0.7 * x[:, 2] + x[:, 5] - 0.4 * x[:, 4]])
        c["y2"] = y2.tolist()
        c["pls2ThreeComponents"] = nipals_predictions(x, y2, z, 3).tolist()
    out = {
        "_comment": f"Generated by tools/extract_grid_fixtures.py from PATworks {COMMIT}; do not edit.",
        "sources": [pin(tests / "+testSupport/comparisonGrid.m", root, GRID_LINES),
                    pin(tests / "LatentGeometryTest.m", root, LATENT_LINES)],
        "checksPerCase": 51,
        "tolerances": {"direct": 1e-12, "latent": 1e-10,
                       "why": "comparisonGrid.m: relative to the infinity norm of the reference array, zero references exactly; "
                              "direct calculations (filters, scatter corrections, scaling, metrics) 1e-12, latent models, solves and quantiles 1e-10"},
        "cases": grid["cases"],
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/grid_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

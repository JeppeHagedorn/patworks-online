#!/usr/bin/env python3
"""Independent references for the outlier statistics and limits, on beer.

    python3 -I tools/make_outlier_reference.py

PATworks' own outlier fixtures use chemotools as the oracle. This file
recomputes the statistics from their published definitions with NumPy,
scikit-learn and scipy.stats on real spectra (beer calibration rows fitted,
test rows scored), for PCA (scikit-learn, full solver) and PLS1 (ikpls,
centred, not scaled, as the page fits it):

- Hotelling T² with N-1 score variances; limits for a new row
  A(N²-1)/(N(N-A)) F⁻¹(c; A, N-A) and a calibration row
  (N-1)²/N Beta⁻¹(c; A/2, (N-A-1)/2) (Tracy, Young & Mason 1992)
- Q = squared residual; limits: Jackson & Mudholkar (1979) from the
  eigenvalues of the residual covariance (numpy.linalg.eigvalsh), Box's
  scaled chi-square, and NumPy's linear percentile of the calibration Q
- DModX (SIMCA): sqrt((Q_i/(K-A)) / (SSE/((N-A-1)(K-A)))) with the
  calibration rows scaled by sqrt(N/(N-A-1)) and the limit
  sqrt(F⁻¹(c; K-A, (N-A-1)(K-A)))

Writes crates/patworks-core/tests/fixtures/outliers_independent.json.
"""
import json
import pathlib

import ikpls
import numpy as np
import scipy
from ikpls.numpy import PLS
from scipy import stats
from sklearn.decomposition import PCA

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
X = np.array(beer["calibration"]["X"], dtype=float)
y = np.array(beer["calibration"]["y"], dtype=float)
Xt = np.array(beer["test"]["X"], dtype=float)


def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True)


def jackson_mudholkar(eigenvalues, confidence):
    t1, t2, t3 = (np.sum(eigenvalues ** k) for k in (1, 2, 3))
    h0 = 1 - 2 * t1 * t3 / (3 * t2 ** 2)
    z = stats.norm.ppf(confidence)
    base = 1 + z * h0 * np.sqrt(2 * t2) / t1 + t2 * h0 * (h0 - 1) / t1 ** 2
    return float(t1 * base ** (1 / h0))


cases = []
for label, prep in [("raw", lambda A: A), ("snv", snv)]:
    Xc, Xtc = prep(X), prep(Xt)
    n, k = Xc.shape
    total_variance = np.var(Xc, axis=0, ddof=1).sum()
    for kind, a in [("pca", 4), ("pls", 4), ("pca", 8), ("pls", 8)]:
        if kind == "pca":
            model = PCA(n_components=a, svd_solver="full").fit(Xc)
            sc, st = model.transform(Xc), model.transform(Xtc)
            variances = model.explained_variance_
            rc = Xc - model.inverse_transform(sc)
            rt = Xtc - model.inverse_transform(st)
        else:
            model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False)
            model.fit(Xc, y, a)
            mean = Xc.mean(axis=0)
            sc = (Xc - mean) @ model.R
            st = (Xtc - mean) @ model.R
            variances = sc.var(axis=0, ddof=1)
            rc = Xc - (sc @ model.P.T + mean)
            rt = Xtc - (st @ model.P.T + mean)
        for confidence in (0.95, 0.99):
            t2_cal = (sc ** 2 / variances).sum(axis=1)
            t2_test = (st ** 2 / variances).sum(axis=1)
            prediction = a * (n * n - 1) / (n * (n - a)) * stats.f.ppf(confidence, a, n - a)
            calibration = (n - 1) ** 2 / n * stats.beta.ppf(confidence, a / 2, (n - a - 1) / 2)
            q_cal = (rc ** 2).sum(axis=1)
            q_test = (rt ** 2).sum(axis=1)
            centred = rc - rc.mean(axis=0)
            eig = np.linalg.eigvalsh(centred @ centred.T / (n - 1))
            eig = eig[eig > 1e-12 * total_variance]
            t1, t2 = eig.sum(), (eig ** 2).sum()
            q_box = t2 / t1 * stats.chi2.ppf(confidence, t1 * t1 / t2)
            q_jm = jackson_mudholkar(eig, confidence)
            q_pct = float(np.percentile(q_cal, 100 * confidence, method="linear"))
            sse = (rc ** 2).sum()
            dof = n - a - 1
            model_var = sse / (dof * (k - a))
            dmodx_cal = np.sqrt((q_cal / (k - a)) / model_var) * np.sqrt(n / dof)
            dmodx_test = np.sqrt((q_test / (k - a)) / model_var)
            dmodx_limit = np.sqrt(stats.f.ppf(confidence, k - a, dof * (k - a)))
            cases.append({
                "name": f"{kind}{a}_{label}_c{confidence}",
                "model": kind, "components": a, "preprocess": label, "confidence": confidence,
                "t2Cal": t2_cal.tolist(), "t2Test": t2_test.tolist(),
                "t2PredictionLimit": float(prediction), "t2CalibrationLimit": float(calibration),
                "qCal": q_cal.tolist(), "qTest": q_test.tolist(),
                "qJacksonMudholkar": q_jm, "qChiSquare": float(q_box), "qPercentile": q_pct,
                "dmodxCal": dmodx_cal.tolist(), "dmodxTest": dmodx_test.tolist(), "dmodxLimit": float(dmodx_limit),
            })

out = {
    "description": "Outlier statistics and limits recomputed independently (NumPy, scikit-learn, scipy.stats, ikpls) on beer: calibration rows fitted, test rows scored.",
    "generator": "tools/make_outlier_reference.py",
    "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "ikpls": ikpls.__version__},
    "cases": cases,
}
target = ROOT / "crates/patworks-core/tests/fixtures/outliers_independent.json"
target.write_text(json.dumps(out, separators=(",", ":")))
print(f"wrote {target.relative_to(ROOT)}: {len(cases)} cases, {target.stat().st_size // 1024} KiB")

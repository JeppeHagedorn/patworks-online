#!/usr/bin/env python3
"""Independent Python reference for the models of the JS API beyond pls():
pcr(), mlr(), VIP and selectivity ratio of a fitted pls() pipeline, and
the raw Pls2Model binding, on beer.

    python3 -I tools/make_model_api_reference.py

Writes crates/patworks-core/tests/fixtures/model_api_reference.json, read by
tools/check_wasm.mjs, which runs the same analyses through web/patworks.js
(and the raw bindings) end to end. The core has its own Rust reference tests
for these models (tools/make_selection_reference.py,
tools/make_pls2_reference.py); this file checks the wiring: preprocessing
inside the folds, component curves, the variables a selector scores, the
outlier space of PCR.

Data: web/data/beer.json, 40 calibration rows and 20 test rows of 926
wavelengths (400-2250 nm). Nothing here shares code with the Rust port:

  SNV   (x - mean(x)) / std(x) per row, population standard deviation.
  MSC   per fold: reference = mean of the training rows; each row fitted as
        x = a + b ref by numpy.linalg.lstsq and corrected to (x - a) / b.
  folds venetian: row i in fold i mod K; contiguous: K equal blocks in order.
  PCR   numpy.linalg.svd of the centred (optionally autoscaled, n - 1) X;
        least squares of y on the first a score vectors, a = 1..A.
  MLR   numpy.linalg.lstsq on [1 X] for six wavelengths.
  PLS   NumPy NIPALS PLS1 (deflating X and y), checked against ikpls 6.1.2.
  VIP   Wold, Johansson & Cocchi (1993) from the NIPALS weights.
  SR    Rajalahti et al. (2009): target projection of the centred X on the
        regression vector, explained / residual sum of squares per variable,
        the residual formed explicitly.
  PCR outliers: scikit-learn PCA (full solver) of the centred, optionally
        autoscaled, SNV spectra: T² with N - 1 score variances and the
        new-row limit A(N²-1)/(N(N-A)) F⁻¹(c; A, N-A); Q in the units of the
        spectra (the reconstruction scaled back) with the Jackson-Mudholkar
        limit from numpy.linalg.eigvalsh of the residual covariance
        (eigenvalues above 1e-12 of the total variance); DModX with its F
        limit.
  PLS2  ikpls 6.1.2 algorithms 1 and 2, centred, three responses
        Y = [y, ln y, (y - 10)^2 / 10]; T² and Q of the test rows from its
        rotations R and loadings P as for PCR.
"""
import json
import pathlib
import sys

import ikpls
import numpy as np
import scipy
import sklearn
from ikpls.numpy import PLS
from scipy import stats
from sklearn.decomposition import PCA

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONFIDENCE = 0.95


def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True)


def msc_fit(A):
    return A.mean(axis=0)


def msc_apply(A, reference):
    design = np.column_stack([np.ones_like(reference), reference])
    coefficients = np.linalg.lstsq(design, A.T, rcond=None)[0]
    return (A - coefficients[0][:, None]) / coefficients[1][:, None]


def venetian(n, k):
    return np.arange(n) % k


def contiguous(n, k):
    return np.repeat(np.arange(k), [n // k + (f < n % k) for f in range(k)])


def pcr_fit(X, y, count, scale=False):
    xm, ym = X.mean(0), y.mean()
    xs = X.std(0, ddof=1) if scale else np.ones(X.shape[1])
    Z = (X - xm) / xs
    _, _, Vt = np.linalg.svd(Z, full_matrices=False)
    models = []
    for a in range(1, count + 1):
        T = Z @ Vt[:a].T
        g = np.linalg.lstsq(T, y - ym, rcond=None)[0]
        coef = (Vt[:a].T @ g) / xs
        models.append((coef, ym - xm @ coef))
    return models


def mlr_fit(X, y):
    solution = np.linalg.lstsq(np.column_stack([np.ones(len(y)), X]), y, rcond=None)[0]
    return [(solution[1:], solution[0])]


def predict(models, X):
    return np.array([X @ coef + b0 for coef, b0 in models])


def cross_validate(X, y, folds, prepare, fit):
    """prepare(train, test) -> (train rows, test rows) after the steps fitted on train."""
    n = len(y)
    count = len(fit(*prepare(X, X)[:1], y))
    oof = np.zeros((count, n))
    for fold in range(folds.max() + 1):
        train, test = folds != fold, folds == fold
        A, B = prepare(X[train], X[test])
        oof[:, test] = predict(fit(A, y[train]), B)
    full, _ = prepare(X, X)
    fitted = predict(fit(full, y), full)
    rmse = lambda P: np.sqrt(np.mean((P - y) ** 2, axis=1))
    return {
        "foldIds": folds.tolist(),
        "outOfFold": oof.tolist(),
        "rmsecv": rmse(oof).tolist(),
        "rmsec": rmse(fitted).tolist(),
        "best": int(np.argmin(rmse(oof))) + 1,
    }


def rowwise(step):
    return lambda A, B: (step(A), step(B))


def msc_then(select=None):
    def prepare(A, B):
        reference = msc_fit(A)
        A, B = msc_apply(A, reference), msc_apply(B, reference)
        return (A, B) if select is None else (A[:, select], B[:, select])
    return prepare


def nipals_pls1(X, y, count):
    E = X - X.mean(0)
    f = y - y.mean()
    W, P, T, Q = [], [], [], []
    for _ in range(count):
        w = E.T @ f
        w = w / np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        p = E.T @ t / tt
        q = f @ t / tt
        E = E - np.outer(t, p)
        f = f - q * t
        W.append(w)
        P.append(p)
        T.append(t)
        Q.append(q)
    W, P, T = (np.column_stack(v) for v in (W, P, T))
    Q = np.array(Q)
    return W, T, Q, W @ np.linalg.solve(P.T @ W, Q)


def jackson_mudholkar(eigenvalues, confidence):
    t1, t2, t3 = (np.sum(eigenvalues ** k) for k in (1, 2, 3))
    h0 = 1 - 2 * t1 * t3 / (3 * t2 ** 2)
    z = stats.norm.ppf(confidence)
    base = 1 + z * h0 * np.sqrt(2 * t2) / t1 + t2 * h0 * (h0 - 1) / t1 ** 2
    return float(t1 * base ** (1 / h0))


def latent_outliers(Xc, Xt, sc, st, variances, rebuild):
    """T², Q and DModX of calibration and test rows of a latent model."""
    n, k = Xc.shape
    a = sc.shape[1]
    rc, rt = Xc - rebuild(sc), Xt - rebuild(st)
    q_cal, q_test = (rc ** 2).sum(1), (rt ** 2).sum(1)
    total_variance = np.var(Xc, axis=0, ddof=1).sum()
    centred = rc - rc.mean(0)
    eig = np.linalg.eigvalsh(centred @ centred.T / (n - 1))
    eig = eig[eig > 1e-12 * total_variance]
    dof = n - a - 1
    model_var = (rc ** 2).sum() / (dof * (k - a))
    return {
        "t2Cal": (sc ** 2 / variances).sum(1).tolist(),
        "t2Test": (st ** 2 / variances).sum(1).tolist(),
        "t2PredictionLimit": float(a * (n * n - 1) / (n * (n - a)) * stats.f.ppf(CONFIDENCE, a, n - a)),
        "qCal": q_cal.tolist(),
        "qTest": q_test.tolist(),
        "qJacksonMudholkar": jackson_mudholkar(eig, CONFIDENCE),
        "dmodxTest": np.sqrt((q_test / (k - a)) / model_var).tolist(),
        "dmodxLimit": float(np.sqrt(stats.f.ppf(CONFIDENCE, k - a, dof * (k - a)))),
    }


def pcr_outliers(Xc, Xt, count, scale):
    xm = Xc.mean(0)
    xs = Xc.std(0, ddof=1) if scale else np.ones(Xc.shape[1])
    pca = PCA(n_components=count, svd_solver="full").fit((Xc - xm) / xs)
    sc, st = pca.transform((Xc - xm) / xs), pca.transform((Xt - xm) / xs)
    out = latent_outliers(Xc, Xt, sc, st, pca.explained_variance_, lambda S: pca.inverse_transform(S) * xs + xm)
    return {"components": count, "scale": scale, "confidence": CONFIDENCE, **out}


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    axis = np.array(beer["axis"], dtype=float)
    X = np.array(beer["calibration"]["X"], dtype=float)
    y = np.array(beer["calibration"]["y"], dtype=float)
    Xt = np.array(beer["test"]["X"], dtype=float)
    n = len(y)
    six = [int(v) - 1 for v in np.round(np.linspace(1, X.shape[1], 6))]

    # PCR: SNV (row-wise, once) and MSC (refitted in every fold).
    pcr_snv = cross_validate(X, y, venetian(n, 5), rowwise(snv), lambda A, b: pcr_fit(A, b, 10))
    pcr_snv["testPredictions"] = predict(pcr_fit(snv(X), y, 10), snv(Xt)).tolist()
    pcr_snv_scaled = cross_validate(X, y, venetian(n, 5), rowwise(snv), lambda A, b: pcr_fit(A, b, 6, True))
    pcr_msc = cross_validate(X, y, contiguous(n, 4), msc_then(), lambda A, b: pcr_fit(A, b, 8))
    reference = msc_fit(X)
    pcr_msc["testPredictions"] = predict(pcr_fit(msc_apply(X, reference), y, 8), msc_apply(Xt, reference)).tolist()

    # MLR on six wavelengths: after MSC (refitted per fold), and raw.
    mlr_msc = cross_validate(X, y, venetian(n, 5), msc_then(six), mlr_fit)
    mlr_msc["testPredictions"] = predict(mlr_fit(msc_apply(X, reference)[:, six], y), msc_apply(Xt, reference)[:, six]).tolist()
    mlr_raw = cross_validate(X, y, venetian(n, 5), lambda A, B: (A[:, six], B[:, six]), mlr_fit)

    # VIP and SR of SNV -> 1100-1700 nm -> PLS5.
    window = np.flatnonzero((axis >= 1100) & (axis <= 1700))
    Xw = snv(X)[:, window]
    W, T, Q, b = nipals_pls1(Xw, y, 5)
    upstream = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
    upstream.fit(Xw, y.reshape(-1, 1), 5)
    assert np.max(np.abs(np.asarray(upstream.B[4]).ravel() - b)) < 1e-9 * np.max(np.abs(b)), "IKPLS disagrees"
    ssy = Q ** 2 * np.sum(T ** 2, axis=0)
    vip = np.sqrt(W.shape[0] * ((W / np.linalg.norm(W, axis=0)) ** 2 @ ssy) / ssy.sum())
    centred = Xw - Xw.mean(0)
    t = centred @ (b / np.linalg.norm(b))
    explained = np.outer(t, centred.T @ t / (t @ t))
    sr = np.sum(explained ** 2, axis=0) / np.sum((centred - explained) ** 2, axis=0)
    selectors = {
        "window": [1100, 1700],
        "columns": window.tolist(),
        "components": 5,
        "vip": vip.tolist(),
        "sr": sr.tolist(),
        "vipAbove1": np.flatnonzero(vip > 1).tolist(),
        "srAbove1": np.flatnonzero(sr > 1).tolist(),
    }

    # PLS2 through the raw binding: three related responses.
    Y = np.column_stack([y, np.log(y), (y - 10) ** 2 / 10])
    pls2 = []
    for algorithm in (1, 2):
        model = PLS(algorithm=algorithm, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
        model.fit(X, Y, 4)
        mean = X.mean(0)
        sc, st = (X - mean) @ model.R, (Xt - mean) @ model.R
        out = latent_outliers(X, Xt, sc, st, sc.var(axis=0, ddof=1), lambda S: S @ model.P.T + mean)
        pls2.append({
            "algorithm": algorithm,
            "components": 4,
            "testPredictions": np.asarray(model.predict(Xt, n_components=4)).tolist(),
            "testPredictions2": np.asarray(model.predict(Xt, n_components=2)).tolist(),
            "coef": np.asarray(model.B[3]).T.tolist(),
            "scores": sc.tolist(),
            **{key: out[key] for key in ("t2Test", "qTest", "t2PredictionLimit", "qJacksonMudholkar")},
        })

    out = {
        "_comment": "Generated by tools/make_model_api_reference.py (NumPy, scikit-learn, scipy.stats, ikpls) on web/data/beer.json.",
        "versions": {
            "python": sys.version.split()[0],
            "numpy": np.__version__,
            "scipy": scipy.__version__,
            "sklearn": sklearn.__version__,
            "ikpls": getattr(ikpls, "__version__", "6.1.2"),
        },
        "six": six,
        "responses": Y.tolist(),
        "pcr": {"snv": pcr_snv, "snvScaled": pcr_snv_scaled, "msc": pcr_msc},
        "mlr": {"msc": mlr_msc, "raw": mlr_raw},
        "pcrOutliers": [pcr_outliers(snv(X), snv(Xt), 4, False), pcr_outliers(snv(X), snv(Xt), 4, True)],
        "selectors": selectors,
        "pls2": pls2,
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/model_api_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target.relative_to(ROOT)} ({target.stat().st_size // 1024} KiB)")


if __name__ == "__main__":
    main()

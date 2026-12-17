#!/usr/bin/env python3
"""Independent references for influence and sample diagnostics, on beer.

    python3 -I tools/make_diagnostics_reference.py

Recomputes, from the published definitions and PATworks' help texts (not
from the Rust port), the statistics of patworks.diagnostics.
regressionInfluence, sampleDiagnostics and latentDiagnostics and of
patworks.outliers.CooksDistance, StudentizedResiduals and scoreEllipse on
the beer study (40 calibration and 20 test spectra, web/data/beer.json):

- models: PLS1 (ikpls 6.1.2, algorithm 1, centred), PLS with two responses
  (ikpls; Y = [extract, sqrt(extract)], an arbitrary second response), PCR
  (NumPy SVD of the centred spectra, least squares on the scores), MLR on 8
  wavelengths (numpy.linalg.lstsq), PCA (scikit-learn, full solver); after
  SNV (standard deviation with N divisor, as PATworks' SNV) or a column
  standardisation (population standard deviation, as PATworks'
  StandardScaler)
- Cook's distance (Cook 1977), conditional on the fitted scores:
  D = e^2 h / (p s^2 (1 - h)^2) with h the hat values of [1 T(:, 1:a)],
  p = a + 1, s^2 = SSE / (n - p); and by deletion: the preprocessing and
  the model refitted without each row, D_i = ||yhat - yhat_(i)||^2 / (p s^2)
- leverage of a new row 1/n + (t - tbar) inv(Tc'Tc) (t - tbar)'; studentized
  residuals e / (s sqrt(1 -/+ h)) with s^2 = SSE / (n - A - 1) (Cook &
  Weisberg 1982); their limit numpy.percentile(..., method="linear")
- Hotelling T² with N - 1 score variances and the Tracy, Young & Mason
  (1992) limits (scipy.stats beta and f); Q and the Jackson & Mudholkar
  (1979) limit from numpy.linalg.eigvalsh of the residual covariance
  (eigenvalues above 1e-12 of the total variance); the triage classes of
  PATworks' help (T² or Q over its limit; training rows: Cook's distance
  over 4/N and |studentized| over 2; other rows: |studentized| over 2)
- latentDiagnostics: Q and T² of each component count from a model refitted
  with that many components, and their linear percentiles
- scoreEllipse: the new-row T² limit for k = 1, 2 components, the mean and
  covariance of the scores, numpy.linalg.eigh for the axes (each
  eigenvector signed so that its largest entry is positive), the boundary
  at numpy.linspace(0, 2 pi, 241), and the points beyond the limit

Writes crates/patworks-core/tests/fixtures/diagnostics_independent.json.
"""
import json
import pathlib

import ikpls
import numpy as np
import scipy
import sklearn
from ikpls.numpy import PLS
from scipy import stats
from sklearn.decomposition import PCA

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
X_CAL = np.array(beer["calibration"]["X"], dtype=float)
Y_CAL = np.array(beer["calibration"]["y"], dtype=float)
X_TEST = np.array(beer["test"]["X"], dtype=float)
Y_TEST = np.array(beer["test"]["y"], dtype=float)
CONFIDENCE = 0.95
MLR_COLUMNS = [100, 220, 340, 460, 580, 700, 820, 900]


def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True)


class Standardize:
    def __init__(self, A):
        self.mean = A.mean(axis=0)
        self.std = A.std(axis=0)
        self.std[self.std == 0] = 1.0

    def __call__(self, A):
        return (A - self.mean) / self.std


PREFIXES = {
    "none": lambda train: (lambda A: A),
    "snv": lambda train: snv,
    "standardScaler": lambda train: Standardize(train),
}


# ------------------------------------------------------------------ models

class PlsModel:
    def __init__(self, X, Y, a):
        Y = Y.reshape(len(X), -1)
        self.model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False)
        self.model.fit(X, Y, a)
        self.mean = X.mean(axis=0)
        self.ymean = Y.mean(axis=0)
        self.a = a

    def scores(self, X):
        return (X - self.mean) @ self.model.R[:, :self.a]

    def residual(self, X):
        t = self.scores(X)
        return (X - self.mean) - t @ self.model.P[:, :self.a].T

    def predict(self, X, a=None):
        return self.model.predict(X, a or self.a).reshape(len(X), -1)

    def variances(self, Xcal):
        return self.scores(Xcal).var(axis=0, ddof=1)


class PcrModel:
    def __init__(self, X, Y, a):
        Y = Y.reshape(len(X), -1)
        self.mean = X.mean(axis=0)
        self.ymean = Y.mean(axis=0)
        _, s, vt = np.linalg.svd(X - self.mean, full_matrices=False)
        self.loadings = vt[:a].T
        self.lam = s[:a] ** 2 / (len(X) - 1)
        T = (X - self.mean) @ self.loadings
        self.b = np.linalg.lstsq(T, Y - self.ymean, rcond=None)[0]
        self.a = a

    def scores(self, X):
        return (X - self.mean) @ self.loadings

    def residual(self, X):
        t = self.scores(X)
        return (X - self.mean) - t @ self.loadings.T

    def predict(self, X, a=None):
        a = a or self.a
        return self.ymean + self.scores(X)[:, :a] @ self.b[:a]

    def variances(self, Xcal):
        return self.lam


class MlrModel:
    def __init__(self, X, Y):
        Y = Y.reshape(len(X), -1)
        design = np.hstack([np.ones((len(X), 1)), X])
        self.beta = np.linalg.lstsq(design, Y, rcond=None)[0]

    def predict(self, X, a=None):
        return np.hstack([np.ones((len(X), 1)), X]) @ self.beta


def fit(kind, X, Y, a):
    return {"pls": PlsModel, "pls2": PlsModel, "pcr": PcrModel}[kind](X, Y, a) if kind != "mlr" else MlrModel(X, Y)


# ------------------------------------------------------------------ statistics

def hat(design):
    q, _ = np.linalg.qr(design)
    return (q ** 2).sum(axis=1), q


def cook_conditional(T, Y):
    """Cook (1977) on the design [1 T]: per response, NaN-free here."""
    n = len(T)
    design = np.hstack([np.ones((n, 1)), T])
    h, q = hat(design)
    fitted = q @ (q.T @ Y)
    e = Y - fitted
    p = design.shape[1]
    s2 = (e ** 2).sum(axis=0) / (n - p)
    return e ** 2 / (p * s2) * (h / (1 - h) ** 2)[:, None], h, e, fitted, s2, p


def cook_refit(kind, prefix, Xraw, Y, a, columns=None):
    """Deletion form: the preprocessing and the model refitted without each row."""
    n = len(Xraw)
    Y = Y.reshape(n, -1)
    select = (lambda A: A) if columns is None else (lambda A: A[:, columns])

    def predictions(rows):
        step = PREFIXES[prefix](Xraw[rows])
        model = fit(kind, select(step(Xraw[rows])), Y[rows], a)
        return model.predict(select(step(Xraw))).reshape(n, -1)

    full = predictions(np.arange(n))
    p = (a if kind != "mlr" else len(columns)) + 1
    s2 = ((Y - full) ** 2).sum(axis=0) / (n - p)
    out = np.zeros(Y.shape)
    for row in range(n):
        keep = np.arange(n) != row
        out[row] = ((full - predictions(keep)) ** 2).sum(axis=0) / (p * s2)
    return out


def jackson_mudholkar(residual, total_variance, confidence):
    centred = residual - residual.mean(axis=0)
    eig = np.linalg.eigvalsh(centred @ centred.T / (len(residual) - 1))
    eig = eig[eig > 1e-12 * total_variance]
    t1, t2, t3 = (np.sum(eig ** k) for k in (1, 2, 3))
    h0 = 1 - 2 * t1 * t3 / (3 * t2 ** 2)
    z = stats.norm.ppf(confidence)
    base = 1 + z * h0 * np.sqrt(2 * t2) / t1 + t2 * h0 * (h0 - 1) / t1 ** 2
    return float(t1 * base ** (1 / h0))


def t2_limits(n, a, confidence):
    calibration = (n - 1) ** 2 / n * stats.beta.ppf(confidence, a / 2, (n - a - 1) / 2)
    prediction = a * (n * n - 1) / (n * (n - a)) * stats.f.ppf(confidence, a, n - a)
    return float(calibration), float(prediction)


def new_row_leverage(Tcal, T):
    centre = Tcal.mean(axis=0)
    gram = (Tcal - centre).T @ (Tcal - centre)
    d = T - centre
    return 1 / len(Tcal) + np.einsum("ij,jk,ik->i", d, np.linalg.inv(gram), d)


def archetype(red_t2, red_q, norm_cook, abs_stud, training):
    high_assay = (training and norm_cook > 1 and abs_stud > 2) or (not training and abs_stud > 2)
    if high_assay:
        return "influential-assay-suspect"
    if red_q > 1:
        return "spectral-residual"
    if red_t2 > 1:
        return "good-leverage"
    return "inlier"


def latent_case(kind, prefix, a, response=0):
    """sampleDiagnostics, Cook (conditional and refit), studentized residuals."""
    step = PREFIXES[prefix](X_CAL)
    Xc, Xt = step(X_CAL), step(X_TEST)
    Yc = Y_CAL[:, None] if kind != "pls2" else np.column_stack([Y_CAL, np.sqrt(Y_CAL)])
    Yt = Y_TEST[:, None] if kind != "pls2" else np.column_stack([Y_TEST, np.sqrt(Y_TEST)])
    n = len(Xc)
    model = fit(kind, Xc, Yc, a)
    Tc, Tt = model.scores(Xc), model.scores(Xt)
    var = model.variances(Xc)
    t2c = (Tc ** 2 / var).sum(axis=1)
    t2t = (Tt ** 2 / var).sum(axis=1)
    qc = (model.residual(Xc) ** 2).sum(axis=1)
    qt = (model.residual(Xt) ** 2).sum(axis=1)
    cal_limit, pred_limit = t2_limits(n, a, CONFIDENCE)
    q_limit = jackson_mudholkar(model.residual(Xc), Xc.var(axis=0, ddof=1).sum(), CONFIDENCE)
    paths = [cook_conditional(Tc[:, :c], Yc) for c in range(1, a + 1)]
    cook, h, e, _, _, _ = paths[-1]
    predc, predt = model.predict(Xc), model.predict(Xt)
    ec, et = Yc - predc, Yt - predt
    s = np.sqrt((ec ** 2).sum(axis=0) / (n - a - 1))
    ht = new_row_leverage(Tc, Tt)
    hc = new_row_leverage(Tc, Tc)
    stud_c = ec / (s * np.sqrt(1 - hc)[:, None])
    stud_t = et / (s * np.sqrt(1 + ht)[:, None])
    r = response
    rows = []
    for i in range(n):
        red_t2, red_q, nc = t2c[i] / cal_limit, qc[i] / q_limit, cook[i, r] / (4 / n)
        rows.append([Yc[i, r], predc[i, r], h[i], stud_c[i, r], t2c[i], qc[i], cook[i, r], red_t2, red_q, nc,
                     archetype(red_t2, red_q, nc, abs(stud_c[i, r]), True)])
    for i in range(len(Xt)):
        red_t2, red_q = t2t[i] / pred_limit, qt[i] / q_limit
        rows.append([Yt[i, r], predt[i, r], ht[i], stud_t[i, r], t2t[i], qt[i], None, red_t2, red_q, None,
                     archetype(red_t2, red_q, np.nan, abs(stud_t[i, r]), False)])
    # Q and T² for every count from models refitted with that many components.
    latent = {"q": [], "t2": [], "qTest": [], "t2Test": [], "qLimit": [], "t2Limit": []}
    for c in range(1, a + 1):
        sub = fit(kind, Xc, Yc, c)
        v = sub.variances(Xc)
        qc_c = (sub.residual(Xc) ** 2).sum(axis=1)
        t2c_c = (sub.scores(Xc) ** 2 / v).sum(axis=1)
        latent["q"].append(qc_c.tolist())
        latent["t2"].append(t2c_c.tolist())
        latent["qTest"].append((sub.residual(Xt) ** 2).sum(axis=1).tolist())
        latent["t2Test"].append((sub.scores(Xt) ** 2 / v).sum(axis=1).tolist())
        latent["qLimit"].append(float(np.percentile(qc_c, 100 * CONFIDENCE, method="linear")))
        latent["t2Limit"].append(float(np.percentile(t2c_c, 100 * CONFIDENCE, method="linear")))
    return {
        "name": f"{kind}{a}_{prefix}" + (f"_response{response + 1}" if kind == "pls2" else ""),
        "model": kind, "components": a, "prefix": prefix, "response": response,
        "Y": Yc.tolist(), "YTest": Yt.tolist(),
        "cookConditional": [p[0].tolist() for p in paths],
        "leverage": [p[1].tolist() for p in paths],
        "designRank": [p[5] for p in paths],
        "cookRefit": cook_refit(kind, prefix, X_CAL, Yc, a).tolist(),
        "studentizedWorkset": stud_c.tolist(), "studentizedNew": stud_t.tolist(),
        "studentizedLimit": float(np.percentile(stud_c.ravel(), 100 * CONFIDENCE, method="linear")),
        "table": rows,
        "limits": {"t2Calibration": cal_limit, "t2Prediction": pred_limit, "q": q_limit, "cook": 4 / n},
        "latent": latent,
    }


def mlr_case(prefix):
    step = PREFIXES[prefix](X_CAL)
    Xc = step(X_CAL)[:, MLR_COLUMNS]
    cook, h, *_ = cook_conditional(Xc - Xc.mean(axis=0), Y_CAL[:, None])
    return {
        "name": f"mlr_{prefix}", "model": "mlr", "prefix": prefix, "columns": MLR_COLUMNS,
        "cookConditional": [cook.tolist()], "leverage": [h.tolist()], "designRank": [len(MLR_COLUMNS) + 1],
        "cookRefit": cook_refit("mlr", prefix, X_CAL, Y_CAL, 0, MLR_COLUMNS).tolist(),
    }


def pca_case(prefix, a):
    step = PREFIXES[prefix](X_CAL)
    Xc, Xt = step(X_CAL), step(X_TEST)
    latent = {"q": [], "t2": [], "qTest": [], "t2Test": [], "qLimit": [], "t2Limit": []}
    for c in range(1, a + 1):
        pca = PCA(n_components=c, svd_solver="full").fit(Xc)
        v = pca.explained_variance_
        q = lambda A: ((A - pca.inverse_transform(pca.transform(A))) ** 2).sum(axis=1)
        t2 = lambda A: (pca.transform(A) ** 2 / v).sum(axis=1)
        latent["q"].append(q(Xc).tolist())
        latent["t2"].append(t2(Xc).tolist())
        latent["qTest"].append(q(Xt).tolist())
        latent["t2Test"].append(t2(Xt).tolist())
        latent["qLimit"].append(float(np.percentile(q(Xc), 100 * CONFIDENCE, method="linear")))
        latent["t2Limit"].append(float(np.percentile(t2(Xc), 100 * CONFIDENCE, method="linear")))
    pca = PCA(n_components=a, svd_solver="full").fit(Xc)
    Tc, Tt = pca.transform(Xc), pca.transform(Xt)
    ellipses = []
    for components in ([1, 2], [1, 3], [2]):
        cols = [c - 1 for c in components]
        k, n = len(cols), len(Tc)
        limit = k * (n * n - 1) / (n * (n - k)) * stats.f.ppf(CONFIDENCE, k, n - k)
        S = Tc[:, cols]
        center = S.mean(axis=0)
        cov = np.atleast_2d(np.cov(S.T))
        centred = Tt[:, cols] - center
        if k == 1:
            half = np.sqrt(limit * cov[0, 0])
            curve = [[center[0] - half], [center[0] + half]]
            outside = (np.abs(centred[:, 0]) > half).tolist()
        else:
            values, vectors = np.linalg.eigh((cov + cov.T) / 2)
            for j in range(2):
                if vectors[np.argmax(np.abs(vectors[:, j])), j] < 0:
                    vectors[:, j] = -vectors[:, j]
            theta = np.linspace(0, 2 * np.pi, 241)
            circle = np.vstack([np.cos(theta), np.sin(theta)])
            curve = (center[:, None] + vectors @ (np.sqrt(limit * np.maximum(values, 0))[:, None] * circle)).T.tolist()
            outside = ((centred @ np.linalg.inv(cov)) * centred).sum(axis=1) > limit
            outside = outside.tolist()
        ellipses.append({"components": components, "limit": float(limit), "center": center.tolist(),
                         "covariance": cov.tolist(), "radii": np.sqrt(limit * np.diag(cov)).tolist(),
                         "curve": curve, "outside": outside})
    return {"name": f"pca{a}_{prefix}", "model": "pca", "components": a, "prefix": prefix,
            "latent": latent, "ellipses": ellipses}


cases = [latent_case(kind, prefix, a) for kind, prefix, a in [
    ("pls", "snv", 4), ("pls", "none", 8), ("pls", "standardScaler", 3), ("pcr", "snv", 6), ("pcr", "none", 4)]]
cases += [latent_case("pls2", "snv", 4, response) for response in (0, 1)]
cases += [mlr_case("none"), mlr_case("snv")]
cases += [pca_case("snv", 5)]
out = {
    "description": "Influence, studentized residuals, sample, latent and ellipse diagnostics recomputed independently "
                   "(NumPy, SciPy, scikit-learn, ikpls) on beer: calibration rows fitted, test rows scored.",
    "generator": "tools/make_diagnostics_reference.py",
    "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "sklearn": sklearn.__version__,
                 "ikpls": ikpls.__version__},
    "confidence": CONFIDENCE,
    "tableColumns": ["reference", "predicted", "leverage", "studentizedResidual", "t2", "q", "cooksDistance",
                     "reducedT2", "reducedQ", "normalizedCooksD", "archetype"],
    "cases": cases,
}
target = ROOT / "crates/patworks-core/tests/fixtures/diagnostics_independent.json"


def finite(value):
    if isinstance(value, dict):
        return {k: finite(v) for k, v in value.items()}
    if isinstance(value, list):
        return [finite(v) for v in value]
    if isinstance(value, (float, np.floating)):
        return float(value) if np.isfinite(value) else None
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.bool_):
        return bool(value)
    return value


target.write_text(json.dumps(finite(out), separators=(",", ":")) + "\n")
print(f"wrote {target.relative_to(ROOT)}: {len(cases)} cases, {target.stat().st_size // 1024} KiB")

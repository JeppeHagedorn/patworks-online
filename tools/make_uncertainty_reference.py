#!/usr/bin/env python3
"""Independent NumPy / SciPy reference for split conformal intervals,
limitOfDetection, pairedModelComparison, bootstrapPLS and bootstrapPCA, on
beer.

    python3 -I tools/make_uncertainty_reference.py

Writes crates/patworks-core/tests/fixtures/uncertainty_reference.json, read
by crates/patworks-core/tests/uncertainty_reference.rs and
tools/check_uncertainty.mjs. Written from the definitions (the PATworks .m
files of commit 987286c and the papers they cite), sharing no code with the
port:

  random numbers  MATLAB's RandStream('mt19937ar', Seed=s): NumPy
                  RandomState(s) (s = 0 read as 5489) is the same generator
                  and rand is random_sample; randi(k) is ceil(k * rand);
                  randperm(n) is argsort(rand(1, n)) (stable).
  SNV             row-wise (x - mean) / std (population).
  PLS1            NIPALS on centred X and y (w = X'y/|X'y|, t = Xw, p, q,
                  deflation); R = W (P'W)^-1, b = R q; scores T = Xc R.
  PCR             numpy.linalg.svd of the centred rows; y on the scores.
  MLR             numpy.linalg.lstsq on the centred rows.
  conformal       makeSplits holdout (round(fraction * units) units of
                  randperm), the absolute calibration residuals sorted, the
                  ceil((m + 1) c)-th as half-width (Lei et al. 2018); groups
                  scored by their largest residual.
  LOD             Allegrini and Olivieri (2014) as limitOfDetection.m states
                  it: leverages of the centred scores (QR basis), the fitted
                  values projected on it, h0min/h0max, var_x = residual SS /
                  ((n-1-A)(p-A)), var_y = SSE / (n-A-1) or the CV MSE, the
                  pseudounivariate line of predicted on reference.
  paired          weighted RMSE, MAE, bias, SEP, Syx and slope per group
                  (metrics.evaluate's weighted formulas written out); the
                  cluster bootstrap of the differences with one shared
                  multiplicity vector per draw (randi(k, k, 1)), percentile
                  limits by numpy.percentile (linear).
  bootstrap       resamples as runLatentBootstrap.m draws them but from one
                  mt19937ar stream, replicate after replicate (the port's
                  documented stream); every replicate refitted; loadings and
                  weights aligned by greedy signed correlation matching;
                  VIP_j = sqrt(p sum_a q_a^2 t_a't_a w_ja^2 / sum_a q_a^2 t_a't_a);
                  percentile, basic, BC and BCa limits (Efron 1987;
                  scipy.stats.norm), numpy.quantile type 7; sup-t bands
                  (Montiel Olea and Plagborg-Moller 2019); out-of-bag
                  predictions and jackknife+-after-bootstrap limits (Kim,
                  Xu and Barber 2020).
"""
import json
import math
import pathlib

import numpy as np
import scipy
from scipy.linalg import orthogonal_procrustes
from scipy.stats import norm, t as student_t

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
CAL_X = np.array(beer["calibration"]["X"], dtype=float)
CAL_Y = np.array(beer["calibration"]["y"], dtype=float)
TEST_X = np.array(beer["test"]["X"], dtype=float)
TEST_Y = np.array(beer["test"]["y"], dtype=float)
# Variables (0-based) whose bootstrap limits the fixture keeps.
KEPT = np.arange(0, CAL_X.shape[1], 9)
CAL_IDS = [f"C{i + 1}" for i in range(len(CAL_Y))]
TEST_IDS = [f"T{i + 1}" for i in range(len(TEST_Y))]


def clean(value):
    if isinstance(value, float):
        if math.isnan(value):
            return None
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        return value
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (np.floating, np.integer, np.bool_)):
        return clean(value.item())
    return value


def stream(seed):
    return np.random.RandomState(5489 if seed == 0 else seed)


def randi(s, k, count):
    return np.ceil(k * s.random_sample(count)).astype(int)


def randperm(s, n):
    return np.argsort(s.random_sample(n), kind="stable")


def snv(A):
    return (A - A.mean(1, keepdims=True)) / A.std(1, keepdims=True)


# ------------------------------------------------------------------ models

class Pls1:
    """NIPALS PLS1, centred, unscaled."""

    def __init__(self, X, y, A):
        self.xm = X.mean(0)
        self.ym = y.mean()
        E = X - self.xm
        f = y - self.ym
        p_ = X.shape[1]
        W = np.zeros((p_, A))
        P = np.zeros((p_, A))
        T = np.zeros((X.shape[0], A))
        q = np.zeros(A)
        for a in range(A):
            w = E.T @ f
            w /= np.linalg.norm(w)
            t = E @ w
            tt = t @ t
            P[:, a] = E.T @ t / tt
            q[a] = f @ t / tt
            E = E - np.outer(t, P[:, a])
            f = f - q[a] * t
            W[:, a], T[:, a] = w, t
        self.W, self.P, self.T, self.q = W, P, T, q
        self.R = W @ np.linalg.inv(P.T @ W)
        self.b = self.R @ q
        self.intercept = self.ym - self.xm @ self.b

    def predict(self, X):
        return X @ self.b + self.intercept

    def scores(self, X):
        return (X - self.xm) @ self.R

    def residuals(self, X):
        return (X - self.xm) - self.scores(X) @ self.P.T

    def vip(self):
        ssy = self.q**2 * np.sum(self.T**2, 0)
        w = self.W / np.linalg.norm(self.W, axis=0)
        return np.sqrt(self.W.shape[0] * (w**2 @ ssy) / ssy.sum())


def fit_pipeline(steps, X, y, A):
    """SNV (row-wise) then PLS1."""
    Z = snv(X) if steps == "snv" else X
    return Pls1(Z, y, A)


def predict_pipeline(steps, model, X):
    return model.predict(snv(X) if steps == "snv" else X)


# ------------------------------------------------------------------ conformal

def holdout(n, fraction, seed, groups=None):
    if groups is None:
        units = np.arange(n)
    else:
        seen = {}
        units = np.array([seen.setdefault(g, len(seen)) for g in groups])
    count = units.max() + 1
    number = max(1, min(count - 1, int(math.floor(fraction * count + 0.5))))
    chosen = set(randperm(stream(seed), count)[:number].tolist())
    test = [i for i in range(n) if units[i] in chosen]
    train = [i for i in range(n) if units[i] not in chosen]
    return train, test


def conformal(name, fraction, seed, coverages, groups=None):
    train, cal = holdout(len(CAL_Y), fraction, seed, groups)
    model = fit_pipeline("snv", CAL_X[train], CAL_Y[train], 4)
    residual = np.abs(CAL_Y[cal] - predict_pipeline("snv", model, CAL_X[cal]))
    if groups is not None:
        labels = [groups[i] for i in cal]
        distinct = list(dict.fromkeys(labels))
        residual = np.array([max(r for r, g in zip(residual, labels) if g == d) for d in distinct])
    scores = np.sort(residual)
    m = len(scores)
    point = predict_pipeline("snv", model, TEST_X)
    widths = []
    for c in coverages:
        rank = math.ceil((m + 1) * c)
        widths.append({"coverage": c, "rank": rank, "width": scores[rank - 1] if rank <= m else math.inf})
    return {"name": name, "calibrationFraction": fraction, "seed": seed, "groups": groups,
            "trainingIds": [CAL_IDS[i] for i in train], "calibrationIds": [CAL_IDS[i] for i in cal],
            "scores": scores, "intervals": widths, "testPrediction": point}


# ------------------------------------------------------------------ limit of detection

def lod(Z, y, prediction, scores, residuals, coef, k=3.3, loq=10 / 3.3, vx=None, vy=None, cv=None, test=None,
        blank_residuals=None, legacy=False):
    n, p = Z.shape
    Tc = scores - scores.mean(0)
    U, s, _ = np.linalg.svd(Tc, full_matrices=False)
    r = int(np.sum(s > max(Tc.shape) * np.spacing(s.max())))
    U = U[:, :r]
    leverage = np.sum(U**2, 1)
    if vx is None and legacy:
        # The older convention: mean column variance (n - 1) of the blank residuals.
        vx, vx_source = np.mean(np.var(blank_residuals, axis=0, ddof=1)), "legacy-test-column-variance"
    elif vx is None and blank_residuals is not None:
        vx, vx_source = np.mean(blank_residuals**2), "blank-residual"
    elif vx is None:
        vx = np.sum(residuals**2) / ((n - 1 - r) * (p - r))
        vx_source = "calibration-residual"
    else:
        vx_source = "value"
    if vy is None and legacy:
        vy, vy_source = np.var(test[0] - test[1], ddof=1), "legacy-test-residual"
    elif vy is None and cv is not None:
        vy, vy_source = np.mean((y - cv) ** 2), "cv"
    elif vy is None:
        vy, vy_source = np.sum((y - prediction) ** 2) / (n - r - 1), "calibration-residual"
    else:
        vy_source = "value"
    if legacy:
        # The observed responses instead of the fitted plane; h0max with the
        # average leverage.
        location = y.mean()
        yc = y - location
        ynorm = np.linalg.norm(yc)
    else:
        location = prediction.mean()
        coordinates = U.T @ (prediction - location)
        ynorm = np.linalg.norm(coordinates)
        yc = U @ coordinates
    normb = np.linalg.norm(coef)
    low = (location / ynorm) ** 2
    high = low + np.mean(leverage) if legacy else low + max(0.0, np.max(leverage - (yc / ynorm) ** 2))
    h = np.array([low, high]) + 1 / n
    limits = k * np.sqrt(normb**2 * vx * (1 + h) + h * vy)

    def pseudo(yy, pp):
        m = len(yy)
        ycc, pc = yy - yy.mean(), pp - pp.mean()
        if legacy:
            # Reference regressed on predicted values, var(y - yhat), h0 = h0min - 1/n.
            slope = (ycc @ pc) / (pc @ pc)
            variance = np.var(yy - pp, ddof=1)
            h0 = low
        else:
            slope = (ycc @ pc) / (ycc @ ycc)
            variance = np.sum((pc - slope * ycc) ** 2) / (m - 2)
            h0 = yy.mean() ** 2 / (ycc @ ycc)
        return k / slope * math.sqrt((1 + h0 + 1 / m) * variance), variance, slope, h0

    pu, variance, slope, h0 = pseudo(y, prediction)
    out = {"lodMin": limits[0], "lodMax": limits[1], "loqMin": loq * limits[0], "loqMax": loq * limits[1],
           "h0Min": low, "h0Max": high, "sensitivity": 1 / normb, "analyticalSensitivity": 1 / (normb * math.sqrt(vx)),
           "spectralVariance": vx, "responseVariance": vy, "spectralVarianceSource": vx_source,
           "responseVarianceSource": vy_source, "pseudounivariateLod": pu, "pseudounivariateLoq": loq * pu,
           "pseudoVariance": variance, "pseudoSlope": slope, "pseudoH0": h0, "geometryRank": r, "leverage": leverage}
    if test is not None:
        out["testPseudounivariateLod"] = pseudo(*test)[0]
    return out


def venetian(n, k):
    return np.arange(n) % k


def cv_predictions(X, y, folds, steps, A):
    out = np.zeros(len(y))
    for f in np.unique(folds):
        tr, te = folds != f, folds == f
        m = fit_pipeline(steps, X[tr], y[tr], A)
        out[te] = predict_pipeline(steps, m, X[te])
    return out


def lod_cases():
    cases = []
    Z = snv(CAL_X)
    m = Pls1(Z, CAL_Y, 4)
    pred = m.predict(Z)
    test_pred = m.predict(snv(TEST_X))
    base = dict(Z=Z, y=CAL_Y, prediction=pred, scores=m.scores(Z), residuals=m.residuals(Z), coef=m.b)
    cases.append({"name": "beer SNV + PLS 4, defaults", "steps": "snv", "model": "pls", "components": 4, "options": {},
                  "expect": lod(**base)})
    cases.append({"name": "beer SNV + PLS 4, test set and multiplier from alpha = beta = 0.05", "steps": "snv", "model": "pls",
                  "components": 4, "options": {"multiplier": None, "test": True},
                  "expect": lod(**base, k=norm.ppf(0.95) * 2, test=(TEST_Y, test_pred))})
    # Blank spectra: the 20 test spectra stand in for blanks (their residuals
    # off the model's score space estimate the spectral noise).
    blank = m.residuals(snv(TEST_X))
    cases.append({"name": "beer SNV + PLS 4, spectral variance from blank spectra (the test set)", "steps": "snv", "model": "pls",
                  "components": 4, "options": {"blankSpectra": True}, "expect": lod(**base, blank_residuals=blank)})
    cases.append({"name": "beer SNV + PLS 4, legacy conventions (blanks and test set: the test spectra)", "steps": "snv", "model": "pls",
                  "components": 4, "options": {"blankSpectra": True, "test": True, "legacy": True},
                  "expect": lod(**base, blank_residuals=blank, legacy=True, test=(TEST_Y, test_pred))})
    cv = cv_predictions(CAL_X, CAL_Y, venetian(40, 5), "snv", 4)
    cases.append({"name": "beer SNV + PLS 4, variance from 5-fold venetian CV predictions", "steps": "snv", "model": "pls",
                  "components": 4, "options": {"cvPredictions": True}, "cvPredictions": cv,
                  "expect": lod(**base, cv=cv)})
    # PCR, 5 components on the raw spectra.
    xm = CAL_X.mean(0)
    Xc = CAL_X - xm
    _, _, Vt = np.linalg.svd(Xc, full_matrices=False)
    P = Vt[:5].T
    T = Xc @ P
    g = np.linalg.lstsq(T, CAL_Y - CAL_Y.mean(), rcond=None)[0]
    b = P @ g
    pred = Xc @ b + CAL_Y.mean()
    cases.append({"name": "beer PCR 5", "steps": "none", "model": "pcr", "components": 5, "options": {},
                  "expect": lod(CAL_X, CAL_Y, pred, T, Xc - T @ P.T, b)})
    # MLR on five wavelengths, spectral variance given.
    cols = [100, 300, 500, 700, 900]
    Xs = CAL_X[:, cols]
    Xsc = Xs - Xs.mean(0)
    b = np.linalg.lstsq(Xsc, CAL_Y - CAL_Y.mean(), rcond=None)[0]
    pred = Xsc @ b + CAL_Y.mean()
    cases.append({"name": "beer MLR on five variables, spectralVariance 1e-6", "steps": "select", "columns": cols,
                  "model": "mlr", "options": {"spectralVariance": 1e-6},
                  "expect": lod(Xs, CAL_Y, pred, Xsc, np.zeros_like(Xs), b, vx=1e-6)})
    return cases


# ------------------------------------------------------------------ paired comparison

def weighted_stats(y, p, w):
    """metrics.evaluate's weighted RMSE, MAE, bias, SEP, Syx and slope."""
    w = w / w.sum()
    e = p - y
    out = {"rmse": math.sqrt(w @ e**2), "mae": w @ np.abs(e), "bias": w @ e}
    neff = 1 / np.sum(w**2)
    if len(y) >= 2:
        out["sep"] = math.sqrt(np.sum(w * (e - out["bias"]) ** 2) * neff / (neff - 1))
        ym, pm = w @ y, w @ p
        sxx = w @ (y - ym) ** 2
        slope = (w @ ((y - ym) * (p - pm))) / sxx
        out["slope"] = slope
        resid = p - pm - slope * (y - ym)
        out["syx"] = math.sqrt(np.sum(w * resid**2) * neff / (neff - 2)) if neff > 2 else math.nan
    else:
        out["sep"] = out["slope"] = out["syx"] = math.nan
    return out


def summary(y, a, b, w):
    keep = np.isfinite(y) & np.isfinite(a) & np.isfinite(b) & (w > 0)
    sa = weighted_stats(y[keep], a[keep], w[keep])
    sb = weighted_stats(y[keep], b[keep], w[keep])
    return {"pairs": int(keep.sum()), "weightSum": float(w[keep].sum()),
            **{f"{k}A": sa[k] for k in sa}, **{f"{k}B": sb[k] for k in sb},
            "deltaRMSE": sb["rmse"] - sa["rmse"], "deltaMAE": sb["mae"] - sa["mae"], "deltaBias": sb["bias"] - sa["bias"]}


def cluster_bootstrap(y, a, b, w, labels, num, confidence, seed):
    units = sorted(set(labels))
    k = len(units)
    code = np.array([units.index(v) for v in labels])
    blocks = np.zeros((k, 7))
    for u in range(k):
        sel = (code == u) & np.isfinite(y) & np.isfinite(a) & np.isfinite(b) & (w > 0)
        ea, eb, ww = a[sel] - y[sel], b[sel] - y[sel], w[sel]
        blocks[u] = [ww @ ea**2, ww @ eb**2, ww @ np.abs(ea), ww @ np.abs(eb), ww @ ea, ww @ eb, ww.sum()]
    s = stream(seed)
    draws = np.zeros((num, 3))
    for j in range(num):
        agg = blocks[randi(s, k, k) - 1].sum(0)
        v = agg[:6] / agg[6]
        v[:2] = np.sqrt(v[:2])
        draws[j] = [v[1] - v[0], v[3] - v[2], v[5] - v[4]]
    tail = (1 - confidence) / 2
    return {"lower": np.percentile(draws, 100 * tail, axis=0), "upper": np.percentile(draws, 100 * (1 - tail), axis=0),
            "clusters": int(np.sum(blocks[:, 6] > 0))}


def paired_cases():
    folds = venetian(40, 5)
    pa = cv_predictions(CAL_X, CAL_Y, folds, "none", 3)
    pb = cv_predictions(CAL_X, CAL_Y, folds, "snv", 5)
    specimens = [f"S{i // 2}" for i in range(40)]
    batches = [f"B{i % 4}" for i in range(40)]
    weights = np.array([1 + (i % 3) for i in range(40)], dtype=float)
    out = {"cv": {"folds": 5, "a": {"steps": "none", "components": 3}, "b": {"steps": "snv", "components": 5},
                  "predictionsA": pa, "predictionsB": pb, "specimenIds": specimens, "batches": batches}}
    ones = np.ones(40)
    out["cv"]["summary"] = summary(CAL_Y, pa, pb, ones)
    out["cv"]["weights"] = weights
    out["cv"]["weightedSummary"] = summary(CAL_Y, pa, pb, weights)
    out["cv"]["bySpecimen"] = [summary(CAL_Y[[2 * u, 2 * u + 1]], pa[[2 * u, 2 * u + 1]], pb[[2 * u, 2 * u + 1]], ones[:2]) for u in range(20)]
    out["cv"]["byBatch"] = [summary(CAL_Y[np.arange(40) % 4 == u], pa[np.arange(40) % 4 == u], pb[np.arange(40) % 4 == u], ones[:10]) for u in range(4)]
    out["cv"]["bootstrap"] = {"numBootstraps": 500, "bootstrapUnit": "specimen", "confidence": 0.95, "seed": 2300,
                              **cluster_bootstrap(CAL_Y, pa, pb, ones, specimens, 500, 0.95, 2300)}
    out["cv"]["batchBootstrap"] = {"numBootstraps": 300, "bootstrapUnit": "batch", "confidence": 0.9, "seed": 7,
                                   **cluster_bootstrap(CAL_Y, pa, pb, weights, batches, 300, 0.9, 7)}
    # External predictions of the test set.
    ma = fit_pipeline("none", CAL_X, CAL_Y, 3)
    mb = fit_pipeline("snv", CAL_X, CAL_Y, 5)
    ta, tb = predict_pipeline("none", ma, TEST_X), predict_pipeline("snv", mb, TEST_X)
    out["test"] = {"predictionsA": ta, "predictionsB": tb, "summary": summary(TEST_Y, ta, tb, np.ones(len(TEST_Y)))}
    return out


# ------------------------------------------------------------------ bootstrap

def greedy_alignment(reference, replicate):
    k, m = reference.shape[1], replicate.shape[1]

    def corr(A, B):
        A = A - A.mean(0)
        B = B - B.mean(0)
        na = np.linalg.norm(A, axis=0)
        nb = np.linalg.norm(B, axis=0)
        na[na == 0] = 1
        nb[nb == 0] = 1
        return (A / na).T @ (B / nb)

    C = corr(reference, replicate)
    Q = np.zeros((m, k))
    used = np.zeros(m, bool)
    for a in range(k):
        v = np.abs(C[a]).copy()
        v[used] = -np.inf
        j = int(np.argmax(v))
        used[j] = True
        Q[j, a] = -1.0 if C[a, j] < 0 else 1.0
    return Q


def draws_for(n, B, seed, resample, groups=None, block=None):
    s = stream(seed)
    rows, wild = [], []
    if resample == "samples":
        rows = [randi(s, n, n) - 1 for _ in range(B)]
    elif resample == "groups":
        units = sorted(set(groups))
        code = np.array([units.index(g) for g in groups])
        members = [np.flatnonzero(code == u) for u in range(len(units))]
        rows = [np.concatenate([members[u - 1] for u in randi(s, len(units), len(units))]) for _ in range(B)]
    elif resample == "moving-block":
        nb = math.ceil(n / block)
        for _ in range(B):
            starts = randi(s, n, nb) - 1
            rows.append(np.concatenate([(st + np.arange(block)) % n for st in starts])[:n])
    elif resample in ("wild-rademacher", "wild-mammen"):
        # One multiplier per row, or per group (wild cluster bootstrap),
        # groups coded in sorted order of their labels.
        if groups is None:
            code, units = np.arange(n), n
        else:
            labels = sorted(set(groups))
            code, units = np.array([labels.index(g) for g in groups]), len(labels)
        s5 = math.sqrt(5)
        for _ in range(B):
            rows.append(np.arange(n))
            u = s.random_sample(units)
            if resample == "wild-rademacher":
                v = np.where(u < 0.5, -1.0, 1.0)
            else:
                # Mammen (1993): -(sqrt5 - 1)/2 with probability (sqrt5 + 1)/(2 sqrt5), else (sqrt5 + 1)/2.
                v = np.where(u < (s5 + 1) / (2 * s5), -(s5 - 1) / 2, (s5 + 1) / 2)
            wild.append(v[code])
    return rows, wild


def default_block_length(n):
    return max(2, min(n - 1, int(math.floor(n ** (1 / 3) + 0.5))))


def q7(values, p):
    return float(np.quantile(values, min(max(p, 0), 1), method="linear"))


def interval(theta, boot, jack, confidence, method):
    """One element: (lower, upper)."""
    v = boot[np.isfinite(boot)]
    n = len(v)
    if n < 2:
        return math.nan, math.nan
    lo, hi = (1 - confidence) / 2, (1 + confidence) / 2
    if method in ("bc", "bca"):
        frac = (np.sum(v < theta) + 0.5 * np.sum(v == theta)) / n
        z0 = norm.ppf(min(max(frac, 0.5 / n), 1 - 0.5 / n))
        a = 0.0
        if method == "bca":
            d = jack.mean() - jack
            a = 0.0 if np.max(np.abs(d)) == 0 else np.sum(d**3) / (6 * np.sum(d**2) ** 1.5)
        zl, zu = norm.ppf(lo), norm.ppf(hi)
        lo = norm.cdf(z0 + (z0 + zl) / (1 - a * (z0 + zl)))
        hi = norm.cdf(z0 + (z0 + zu) / (1 - a * (z0 + zu)))
    ql, qh = q7(v, lo), q7(v, hi)
    if method == "basic":
        return 2 * theta - qh, 2 * theta - ql
    return ql, qh


def summarize(original, boot, jack, confidence, method):
    """original (rows x cols), boot (B x rows x cols): limits and sup-t bands."""
    rows, cols = original.shape
    lower = np.full(original.shape, np.nan)
    upper = np.full(original.shape, np.nan)
    for i in range(rows):
        for j in range(cols):
            lower[i, j], upper[i, j] = interval(original[i, j], boot[:, i, j], jack[:, i, j] if jack is not None else None, confidence, method)
    sd = np.nanstd(boot, axis=0, ddof=1)
    sim_lo = np.full(original.shape, np.nan)
    sim_hi = np.full(original.shape, np.nan)
    crit = np.full(cols, np.nan)
    for j in range(cols):
        floor = max(np.spacing(np.max(np.abs(original[:, j]))), np.finfo(float).tiny)
        active = sd[:, j] > floor
        sup = np.max(np.abs(boot[:, active, j] - original[active, j]) / sd[active, j], axis=1)
        crit[j] = q7(sup, confidence)
        sim_lo[:, j] = original[:, j] - crit[j] * sd[:, j]
        sim_hi[:, j] = original[:, j] + crit[j] * sd[:, j]
    return {"original": original, "lower": lower, "upper": upper, "simultaneousLower": sim_lo,
            "simultaneousUpper": sim_hi, "simultaneousCriticalValue": crit, "standardDeviation": sd}


def first_appearances(rows):
    seen, first, positions = set(), [], []
    for pos, i in enumerate(rows):
        if i not in seen:
            seen.add(i)
            first.append(i)
            positions.append(pos)
    return first, positions


def alignment_matrix(L0, L, T0f=None, Tf=None, method="correlation", mode="both", reflection=True):
    """Q with L @ Q matching L0: greedy signed matching, then for
    "procrustes" scipy.linalg.orthogonal_procrustes on the blocks each scaled
    to unit Frobenius norm (scores of the first appearances and/or loadings)."""
    k, m = L0.shape[1], L.shape[1]
    if method == "none":
        return np.eye(m)[:, :k]
    if method == "correlation" or m > k or not reflection:
        S = greedy_alignment(L0, L)
    else:
        S = np.eye(m)[:, :k]
    if method == "correlation":
        return S
    unit = lambda M: M / np.linalg.norm(M)
    blocks = {"scores": ([unit(T0f)], [unit(Tf @ S)]), "loadings": ([unit(L0)], [unit(L @ S)]),
              "both": ([unit(T0f), unit(L0)], [unit(Tf @ S), unit(L @ S)])}[mode]
    A, Bm = np.vstack(blocks[0]), np.vstack(blocks[1])
    R, _ = orthogonal_procrustes(Bm, A)
    assert reflection, "a proper rotation is not computed here"
    return S @ R


def pls_values(model, reference=None, rows=None, alignment="correlation", mode="both"):
    if reference is None:
        Q = np.eye(model.W.shape[1])
    else:
        first, positions = first_appearances(rows)
        Q = alignment_matrix(reference.P, model.P, reference.T[first], model.T[positions], alignment, mode)
    return {"reg": model.b[:, None], "vip": model.vip()[:, None], "loadings": model.P @ Q, "weights": model.W @ Q}


def bootstrap_pls(name, steps, A, B, seed, method, resample, confidence=0.95, groups=None, block=None, query=False,
                  alignment="correlation", mode="both", defaults=False, default_block=False):
    n = len(CAL_Y)
    Z = snv(CAL_X) if steps == "snv" else CAL_X
    full = Pls1(Z, CAL_Y, A)
    original = pls_values(full)
    rows, wild = draws_for(n, B, seed, resample, groups, block)
    yhat = full.predict(Z)
    resid = CAL_Y - yhat
    boot = {k: [] for k in original}
    oob = np.full((n, B), np.nan)
    qz = snv(TEST_X) if steps == "snv" else TEST_X
    qt = np.full((len(TEST_Y), B), np.nan)
    for b, r in enumerate(rows):
        y = yhat + wild[b] * resid if wild else CAL_Y[r]
        m = Pls1(Z[r], y, A)
        for k, v in pls_values(m, full, r, alignment, mode).items():
            boot[k].append(v)
        if not wild:
            out = np.setdiff1d(np.arange(n), r)
            if len(out):
                oob[out, b] = m.predict(Z[out])
                qt[:, b] = m.predict(qz)
    jack = None
    if method == "bca":
        if groups is not None:
            units = sorted(set(groups))
            dels = [[i for i in range(n) if groups[i] != u] for u in units]
        elif resample == "moving-block" and n // block >= 2:
            dels = [[i for i in range(n) if not (j * block <= i < (j + 1) * block)] for j in range(n // block)]
        else:
            dels = [[i for i in range(n) if i != j] for j in range(n)]
        jack = {k: [] for k in original}
        for d in dels:
            m = Pls1(Z[d], CAL_Y[d], A)
            for k, v in pls_values(m, full, d, alignment, mode).items():
                jack[k].append(v)
    options = {"numBootstraps": B, "seed": seed, "method": method, "resample": resample, "confidence": confidence,
               "alignment": alignment, "procrustesMode": mode, **({"blockLength": block} if block else {})}
    # defaults: PATworks' (bootstrapPLS.m: 500 draws, BCa, seed 0, samples,
    # correlation, 0.95), so the check passes no options; default_block:
    # the check leaves blockLength out (round(n^(1/3)) = 3 for 40 rows).
    result = {"name": name, "steps": steps, "components": A, "options": options, "defaults": defaults,
              "defaultBlockLength": default_block, "groups": groups, "query": query,
              "firstResamples": [r.tolist() for r in rows[:3]]}
    for k in original:
        block = summarize(original[k], np.array(boot[k]), np.array(jack[k]) if jack else None, confidence, method)
        # Every element enters the sup-t critical value; every 9th variable
        # is kept to keep the fixture small.
        result[k] = {key: (v if key == "simultaneousCriticalValue" else v[KEPT]) for key, v in block.items()}
    if not wild:
        counts = np.sum(np.isfinite(oob), 1)
        mean = np.array([np.mean(row[np.isfinite(row)]) if c else np.nan for row, c in zip(oob, counts)])
        median = np.array([np.median(row[np.isfinite(row)]) if c else np.nan for row, c in zip(oob, counts)])
        valid = counts >= 1
        result["oob"] = {"counts": counts, "mean": mean, "median": median,
                         "rmse": math.sqrt(np.mean((CAL_Y[valid] - mean[valid]) ** 2))}
        if query:
            res = np.abs(CAL_Y - median)
            mu = np.full((len(TEST_Y), n), np.nan)
            for i in range(n):
                sel = np.isfinite(oob[i])
                if sel.any():
                    mu[:, i] = np.median(qt[:, sel], axis=1)
            active = [i for i in range(n) if np.all(np.isfinite(mu[:, i])) and np.isfinite(res[i])]
            alpha = 1 - confidence
            klo = math.floor(alpha * (len(active) + 1) * (1 + 4 * np.finfo(float).eps))
            if klo < 1:
                lower = np.full(len(TEST_Y), -np.inf)
                upper = np.full(len(TEST_Y), np.inf)
            else:
                khi = len(active) + 1 - klo
                lower = np.sort(mu[:, active] - res[active], axis=1)[:, klo - 1]
                upper = np.sort(mu[:, active] + res[active], axis=1)[:, khi - 1]
            result["queryPrediction"] = {"nominal": full.predict(qz), "lower": lower, "upper": upper}
    return result


def bootstrap_pca(name, A, extra, B, seed, confidence=0.95, alignment="correlation", mode="both"):
    n, p = CAL_X.shape

    def fit(X, count):
        xm = X.mean(0)
        U, s, Vt = np.linalg.svd(X - xm, full_matrices=False)
        V = Vt[:count].T
        signs = np.sign(V[np.argmax(np.abs(V), 0), np.arange(count)])
        signs[signs == 0] = 1
        return V * signs, (U[:, :count] * s[:count]) * signs

    L0, T0 = fit(CAL_X, A)
    rows, _ = draws_for(n, B, seed, "samples")
    count = min(A + extra, n - 1, p)
    boot_l = []
    per_row = [[] for _ in range(n)]
    pooled = []
    for r in rows:
        L, T = fit(CAL_X[r], count)
        first, positions = first_appearances(r)
        Q = alignment_matrix(L0, L, T0[first], T[positions], alignment, mode)
        boot_l.append(L @ Q)
        Ta = T @ Q
        for pos, i in enumerate(r):
            per_row[i].append(Ta[pos])
            pooled.append(Ta[pos])
    block = summarize(L0, np.array(boot_l), None, confidence, "percentile")
    out = {"name": name, "components": A, "extraComponents": extra,
           "options": {"numBootstraps": B, "seed": seed, "method": "percentile", "confidence": confidence,
                       "alignment": alignment, "procrustesMode": mode},
           "loadings": {key: (v if key == "simultaneousCriticalValue" else v[KEPT]) for key, v in block.items()}}
    lo, hi = (1 - confidence) / 2, (1 + confidence) / 2
    out["scores"] = {
        "original": T0,
        "lower": np.array([[q7(np.array(v)[:, c], lo) for c in range(A)] for v in per_row]),
        "upper": np.array([[q7(np.array(v)[:, c], hi) for c in range(A)] for v in per_row]),
        "validCounts": np.array([[len(v)] * A for v in per_row]),
    }
    pooled = np.array(pooled)
    out["scoreGlobalLimits"] = {"lower": [q7(pooled[:, c], lo) for c in range(A)], "upper": [q7(pooled[:, c], hi) for c in range(A)]}
    # t-scaled reference limits: +- sd(T, n - 1) t_{1 - (1 - C)/2, n - 1}.
    spread = np.std(T0, axis=0, ddof=1) * student_t.ppf(1 - (1 - confidence) / 2, n - 1)
    out["scoreAsymptoticLimits"] = {"lower": -spread, "upper": spread}
    return out


def reflection_case():
    """alignLatentFactors with AllowReflection=false where the Procrustes
    rotation of the matched blocks is a reflection: the proper rotation
    flips the last singular direction, U diag(1, 1, -1) V' (the smallest
    singular value, the cheapest flip). The replicate is the reference times
    an improper orthogonal matrix (rounded), loadings mode."""
    ref = np.array([[1, 0, 2], [2, 1, 0], [0, 3, 1], [1, 1, 1], [3, 0, -1], [0, 2, 2], [2, -1, 1],
                    [1, 2, -2], [-1, 1, 3], [2, 2, 0]], float)
    Q = np.array([[0.2613, -0.7258, 0.6363], [-0.9234, -0.3799, -0.0542], [-0.2811, 0.5734, 0.7695]])
    rep = ref @ Q
    S = greedy_alignment(ref, rep)
    A = ref / np.linalg.norm(ref)
    B = rep @ S / np.linalg.norm(rep @ S)
    U, sv, Vt = np.linalg.svd(B.T @ A)
    assert np.linalg.det(U @ Vt) < 0 and sv[1] - sv[2] > 0.05
    D = np.diag([1.0, 1.0, -1.0])
    R = U @ D @ Vt
    return {"reference": ref, "replicate": rep, "mode": "loadings", "allowReflection": False,
            "q": S @ R, "rotationDeterminant": np.linalg.det(R),
            "objectiveBefore": np.linalg.norm(B - A) ** 2, "objectiveAfter": np.linalg.norm(B @ R - A) ** 2}


def main():
    out = {"_comment": "Generated by tools/make_uncertainty_reference.py; do not edit.",
           "versions": {"numpy": np.__version__, "scipy": scipy.__version__}}
    out["conformal"] = [
        # PATworks' defaults (CalibrationFraction 0.25, Seed 2300, Coverage 0.95): the check passes no options.
        {**conformal("beer SNV + PLS 4, 25 % calibration, seed 2300 (PATworks' defaults)", 0.25, 2300, [0.95, 0.5, 0.8, 0.9]), "defaults": True},
        conformal("beer SNV + PLS 4, 40 % calibration, seed 33", 0.4, 33, [0.5, 0.8, 0.9]),
        conformal("beer SNV + PLS 4, whole pairs of rows, seed 7", 0.25, 7, [0.5, 0.8],
                  groups=[f"G{i // 2}" for i in range(40)]),
    ]
    out["lod"] = lod_cases()
    out["paired"] = paired_cases()
    out["keptVariables"] = KEPT
    out["bootstrapPLS"] = [
        bootstrap_pls("beer SNV + PLS 4, BCa, 200 draws, seed 5, test set as queryX", "snv", 4, 200, 5, "bca", "samples", query=True),
        bootstrap_pls("beer PLS 3, percentile, groups of two rows, 100 draws, seed 9", "none", 3, 100, 9, "percentile", "groups",
                      groups=[f"G{i // 2}" for i in range(40)]),
        bootstrap_pls("beer SNV + PLS 3, basic, moving blocks (default length 3), 60 draws, seed 11", "snv", 3, 60, 11, "basic", "moving-block",
                      block=default_block_length(40), default_block=True),
        bootstrap_pls("beer SNV + PLS 2, BC, wild Rademacher, 60 draws, seed 13, 90 %", "snv", 2, 60, 13, "bc", "wild-rademacher", confidence=0.9),
        bootstrap_pls("beer SNV + PLS 2, percentile, wild Mammen, 60 draws, seed 13", "snv", 2, 60, 13, "percentile", "wild-mammen"),
        bootstrap_pls("beer SNV + PLS 3, BCa, wild Rademacher with groups of four rows, 60 draws, seed 23", "snv", 3, 60, 23, "bca",
                      "wild-rademacher", groups=[f"G{i // 4}" for i in range(40)]),
        bootstrap_pls("beer SNV + PLS 3, percentile, Procrustes on the loadings, 60 draws, seed 29", "snv", 3, 60, 29, "percentile",
                      "samples", alignment="procrustes", mode="loadings"),
        bootstrap_pls("beer SNV + PLS 4, PATworks' defaults (500 draws, BCa, seed 0)", "snv", 4, 500, 0, "bca", "samples", defaults=True),
    ]
    out["bootstrapPCA"] = [
        bootstrap_pca("beer PCA 3 (+1 extra), percentile, 100 draws, seed 17", 3, 1, 100, 17),
        bootstrap_pca("beer PCA 3 (+1 extra), percentile, Procrustes on scores and loadings, 60 draws, seed 31", 3, 1, 60, 31,
                      alignment="procrustes", mode="both"),
    ]
    # runLatentBootstrap.m: max(2, min(n - 1, round(n^(1/3)))), MATLAB's round half away from zero.
    out["procrustesReflection"] = reflection_case()
    out["defaultBlockLength"] = [[n, default_block_length(n)] for n in (6, 18, 27, 40, 64, 125, 300)]
    path = ROOT / "crates/patworks-core/tests/fixtures/uncertainty_reference.json"
    path.write_text(json.dumps(clean(out), separators=(",", ":")) + "\n")
    print(f"wrote {path} ({path.stat().st_size // 1024} kB)")


if __name__ == "__main__":
    main()

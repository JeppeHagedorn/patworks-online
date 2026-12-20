#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for the validation group.

    python3 -I tools/make_validation_reference.py

Writes crates/patworks-core/tests/fixtures/validation_reference.json, read by
crates/patworks-core/tests/validation_reference.rs and
tools/check_validation.mjs.

Written from the definitions and PATworks' help texts, not from the Rust
port, on the beer study (40 calibration and 20 test spectra,
web/data/beer.json, 400-2250 nm every 2 nm) and small synthetic sets:

- erfc: scipy.special.erfc.
- spectralDistance: scipy.spatial.distance.cdist ("euclidean", "cityblock",
  "cosine", "correlation"); the spectral angle as arccos of the cosine
  similarity; Mahalanobis with the explicit covariance numpy.cov(C) plus
  r * max(eigvalsh) I, solved with numpy.linalg.solve.
- detectionPerformance: the Youden threshold by brute force over every
  distinct score (highest threshold on ties), sensitivity and specificity
  by counting, ROC area and average precision from scikit-learn
  (roc_auc_score, average_precision_score), the false-positive cap by brute
  force.
- pairedClassifierComparison: scipy.stats.binom (exact and mid-p McNemar),
  scipy.stats.chi2.sf (continuity-corrected chi-square); accuracy,
  balanced accuracy and Matthews correlation from scikit-learn.
- modelContributions and plsInnerRelations: PLS1 of ikpls 6.1.2
  (algorithm 1, centred): Q amplitude X - (T P' + mean), T² amplitude
  (T / sd(T_cal, ddof=1)) V U' with P = U S V' (numpy.linalg.svd); the
  inner relations by deflating the scaled response component by component;
  PCR from numpy.linalg.svd of the centred spectra.
- mccvOutlierMap: the splits as the port documents them (MATLAB's
  mt19937ar is NumPy's RandomState(seed); randperm(n) is the stable argsort
  of n random_sample draws, splits drawn in turn from one stream), ikpls fits
  of min(A, n_train - 1, p) components (plain PLS) or of A after SNV,
  numpy statistics, median + z max(1.482602218505602 MAD, spacing(max(median, 1)))
  cut-offs.
- challengeModel: the disturbances from their definitions (numpy.interp for
  the shift, an explicit Gaussian kernel matrix for the broadening, the
  edge rule with scipy.special.erfc), predictions of an ikpls PLS on
  channels 10..915 of beer, its T² (N - 1 score variances, the
  Tracy-Young-Mason prediction limit with scipy.stats.f) and Q (the
  Jackson-Mudholkar limit from numpy.linalg.eigvalsh of the calibration
  residual covariance), the noise as scipy.stats.norm.ppf of consecutive
  random_sample draws (blocks of n x p filled column-major, as the port
  documents), and the per-severity judgement written from the help text.
"""
import json
import math
import pathlib

import ikpls
import numpy as np
import scipy
import sklearn
from ikpls.numpy import PLS
from scipy import special, stats
from scipy.spatial.distance import cdist
from sklearn.metrics import accuracy_score, average_precision_score, balanced_accuracy_score, matthews_corrcoef, roc_auc_score

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
AXIS = np.array(beer["axis"], dtype=float)
X_CAL = np.array(beer["calibration"]["X"], dtype=float)
Y_CAL = np.array(beer["calibration"]["y"], dtype=float)
X_TEST = np.array(beer["test"]["X"], dtype=float)
Y_TEST = np.array(beer["test"]["y"], dtype=float)


def enc(value):
    if isinstance(value, dict):
        return {k: enc(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [enc(v) for v in value]
    if isinstance(value, np.ndarray):
        return enc(value.tolist())
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        v = float(value)
        if math.isnan(v):
            return None
        if math.isinf(v):
            return "Infinity" if v > 0 else "-Infinity"
        return v
    return value


class Pls:
    def __init__(self, X, y, a):
        self.m = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False)
        self.m.fit(X, y.reshape(-1, 1), a)
        self.mean = X.mean(axis=0)
        self.ymean = y.mean()
        self.a = a
        self.Tcal = (X - self.mean) @ self.m.R
        self.var = self.Tcal.var(axis=0, ddof=1)
        self.n = len(X)
        self.cal_residual = self.residual(X)

    def scores(self, X):
        return (X - self.mean) @ self.m.R

    def residual(self, X):
        return (X - self.mean) - self.scores(X) @ self.m.P.T

    def predict(self, X):
        return self.m.predict(X, self.a).ravel()

    def t2(self, X):
        return np.sum(self.scores(X) ** 2 / self.var, axis=1)

    def q(self, X):
        return np.sum(self.residual(X) ** 2, axis=1)

    def t2_limit(self, confidence):
        n, a = self.n, self.a
        return a * (n * n - 1) / (n * (n - a)) * stats.f.ppf(confidence, a, n - a)

    def q_limit(self, confidence):
        E = self.cal_residual
        lam = np.linalg.eigvalsh(E.T @ E / (self.n - 1))
        lam = lam[lam > 1e-12 * lam.sum()]
        t1, t2, t3 = (np.sum(lam ** k) for k in (1, 2, 3))
        h0 = 1 - 2 * t1 * t3 / (3 * t2 ** 2)
        c = stats.norm.ppf(confidence)
        return t1 * (c * math.sqrt(2 * t2 * h0 ** 2) / t1 + 1 + t2 * h0 * (h0 - 1) / t1 ** 2) ** (1 / h0)


def erfc_reference():
    x = [-3.0, -1.0, -0.2, 0.0, 1e-8, 0.3, 0.9, 1.2, 1.25, 1.3, 2.0, 3.5, 5.0, 8.0, 12.0, 20.0, 26.0]
    return {"x": x, "erfc": special.erfc(x)}


def distances():
    X = X_TEST[:6]
    Y = X_CAL[:8]
    out = []
    for method, metric in [("euclidean", "euclidean"), ("manhattan", "cityblock"), ("cosine", "cosine"), ("correlation", "correlation")]:
        out.append({"name": f"beer {method}", "method": method, "rows": [0, 6], "references": [0, 8],
                    "expected": cdist(X, Y, metric), "relTol": 1e-10, "absTol": 1e-13})
    cos = 1 - cdist(X, Y, "cosine")
    out.append({"name": "beer spectral angle", "method": "spectral-angle", "rows": [0, 6], "references": [0, 8],
                "expected": np.arccos(np.clip(cos, -1, 1)), "relTol": 1e-6, "absTol": 1e-9})
    for ridge in [0.01, 0.1]:
        C = np.cov(X_CAL.T)
        cov = C + ridge * np.linalg.eigvalsh(C).max() * np.eye(C.shape[0])
        D = np.zeros((6, 8))
        for j in range(8):
            d = X - Y[j]
            D[:, j] = np.sqrt(np.sum(np.linalg.solve(cov, d.T).T * d, axis=1))
        out.append({"name": f"beer mahalanobis ridge {ridge}", "method": "mahalanobis", "rows": [0, 6], "references": [0, 8],
                    "calibration": "calibration", "regularization": ridge, "expected": D, "relTol": 1e-8, "absTol": 0,
                    "calibrationRank": int(np.linalg.matrix_rank(X_CAL - X_CAL.mean(axis=0)))})
    cols = [100, 300, 500, 700, 900]
    C = np.cov(X_CAL[:, cols].T)
    D = np.zeros((6, 8))
    for j in range(8):
        d = X[:, cols] - Y[j, cols]
        D[:, j] = np.sqrt(np.sum(np.linalg.solve(C, d.T).T * d, axis=1))
    out.append({"name": "beer mahalanobis on 5 wavelengths", "method": "mahalanobis", "rows": [0, 6], "references": [0, 8],
                "columns": cols, "calibration": "calibration", "regularization": 0, "expected": D, "relTol": 1e-9, "absTol": 0,
                "calibrationRank": 5})
    return out


def detection():
    rs = np.random.RandomState(20261220)
    n = 60
    truth = rs.random_sample(n) < 0.4
    scores = np.round(truth * 1.2 + rs.standard_normal(n), 3)
    cohort = np.where(np.arange(n) < 40, "calibration", "test")
    cal = cohort == "calibration"
    # Youden on the calibration rows, highest threshold among equal optima.
    levels = np.unique(scores[cal])[::-1]
    j = [np.mean(scores[cal][truth[cal]] >= t) - np.mean(scores[cal][~truth[cal]] >= t) for t in levels]
    best = max(j)
    threshold = levels[[k for k, v in enumerate(j) if v >= best - 1e-12][0]]
    if best <= 0:
        threshold = np.inf
    cap = 0.2
    fpr = [np.mean(scores[cal][~truth[cal]] >= t) for t in levels]
    rec = [np.mean(scores[cal][truth[cal]] >= t) for t in levels]
    feasible = [k for k in range(len(levels)) if fpr[k] <= cap]
    best_rec = max([0.0] + [rec[k] for k in feasible])
    cap_threshold = levels[[k for k in feasible if rec[k] >= best_rec - 1e-12][0]] if feasible and best_rec > 0 else np.inf

    def summary(t, rows):
        call = scores[rows] >= t
        tr = truth[rows]
        tp, fp = np.sum(call & tr), np.sum(call & ~tr)
        tn, fn = np.sum(~call & ~tr), np.sum(~call & tr)
        return {"tp": tp, "fp": fp, "tn": tn, "fn": fn, "sensitivity": tp / (tp + fn), "specificity": tn / (tn + fp),
                "precision": tp / (tp + fp) if tp + fp else math.nan,
                "rocArea": roc_auc_score(tr, scores[rows]), "averagePrecision": average_precision_score(tr, scores[rows])}
    return {"truth": truth, "scores": scores, "cohort": cohort,
            "youden": {"threshold": threshold, "summary": [summary(threshold, cal), summary(threshold, ~cal)]},
            "cap": {"maxFalsePositiveRate": cap, "threshold": cap_threshold}}


def mcnemar():
    cases = []
    for b, c in [(0, 0), (1, 0), (3, 7), (25, 12), (0, 40), (120, 95), (1000, 900), (5000, 5100), (2, 9)]:
        n, m = b + c, min(b, c)
        tail = stats.binom.cdf(m, n, 0.5) if n else 1.0
        pm = stats.binom.pmf(m, n, 0.5) if n else 1.0
        chi = max(abs(b - c) - 1, 0) ** 2 / n if n else math.nan
        cases.append({"b": b, "c": c, "pValueExact": min(1, 2 * tail), "pValueMidP": min(1, 2 * tail - pm),
                      "chiSquareCC": chi, "pValueChiSquareCC": stats.chi2.sf(chi, 1) if n else math.nan})
    rs = np.random.RandomState(7)
    classes = np.array(["a", "b", "c"])
    observed = classes[rs.randint(0, 3, 30)]
    pa = np.where(rs.random_sample(30) < 0.75, observed, classes[rs.randint(0, 3, 30)])
    pb = np.where(rs.random_sample(30) < 0.6, observed, classes[rs.randint(0, 3, 30)])
    pb[[3, 17]] = ""  # no class assigned
    labels = ["a", "b", "c", ""]
    metrics = {k: [f(observed, p) for p in (pa, pb)] for k, f in
               [("accuracy", accuracy_score), ("balancedAccuracy", balanced_accuracy_score),
                ("mcc", lambda t, p: matthews_corrcoef(t, p))]}
    return {"cases": cases, "classes": {"observed": observed, "predictionA": pa, "predictionB": pb, "labels": labels,
                                        "onlyA": int(np.sum((pa == observed) & (pb != observed))),
                                        "onlyB": int(np.sum((pa != observed) & (pb == observed))), **metrics}}


def polar(P):
    u, s, vt = np.linalg.svd(P, full_matrices=False)
    return vt.T @ u.T  # V U', the orthonormal polar factor of P'


def contributions():
    out = {}
    X_TEST = globals()["X_TEST"][:6]
    Y_TEST = globals()["Y_TEST"][:6]
    m = Pls(X_CAL, Y_CAL, 4)
    W = polar(m.m.P)
    T = m.scores(X_TEST)
    out["pls"] = {"components": 4, "qAmplitude": m.residual(X_TEST), "t2Amplitude": (T / np.sqrt(m.var)) @ W,
                  "q": m.q(X_TEST), "t2": m.t2(X_TEST)}
    mean = X_CAL.mean(axis=0)
    _, s, vt = np.linalg.svd(X_CAL - mean, full_matrices=False)
    V = vt[:3].T
    lam = s[:3] ** 2 / (len(X_CAL) - 1)
    T = (X_TEST - mean) @ V
    out["pcr"] = {"components": 3, "qAmplitude": (X_TEST - mean) - T @ V.T, "t2Amplitude": (T / np.sqrt(lam)) @ polar(V),
                  "q": np.sum(((X_TEST - mean) - T @ V.T) ** 2, axis=1), "t2": np.sum(T ** 2 / lam, axis=1)}
    # Inner relations: deflated, unit-direction, direct-scores and projection.
    T = m.scores(X_CAL)
    q = m.m.Q.ravel()
    ys = Y_CAL - Y_CAL.mean()
    U, before, after = [], [], []
    r = ys.copy()
    for a in range(4):
        before.append(r ** 2)
        U.append(r * q[a] / q[a] ** 2)
        r = r - T[:, a] * q[a]
        after.append(r ** 2)
    U = np.array(U).T
    out["inner"] = {"components": 4, "xScores": T, "deflated": U, "unitDirection": U * np.abs(q),
                    "directScoresX": T / np.linalg.norm(m.Tcal, axis=0), "projection": np.outer(ys, q / (q @ q)),
                    "responseLoadings": q, "before": np.array(before).T, "after": np.array(after).T,
                    "testX": m.scores(X_TEST), "testDeflated": None}
    rt = Y_TEST - Y_CAL.mean()
    Ut = []
    Tt = m.scores(X_TEST)
    for a in range(4):
        Ut.append(rt * q[a] / q[a] ** 2)
        rt = rt - Tt[:, a] * q[a]
    out["inner"]["testDeflated"] = np.array(Ut).T
    return out


def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True, ddof=0)


def mccv_case(X, y, a, B, seed, fraction=0.8, groups=None, prefix=None, z=3.0):
    n, p = X.shape
    rs = np.random.RandomState(seed)
    if groups is None:
        units, members = n, None
        ntrain = max(a + 2, min(n - 1, int(math.floor(fraction * n + 0.5))))
    else:
        labels = list(dict.fromkeys(groups))
        units = len(labels)
        members = [[i for i in range(n) if groups[i] == g] for g in labels]
        ntrain = max(2, min(units - 1, int(math.floor(fraction * units + 0.5))))
    errors = np.full((n, B), np.nan)
    Xp = X if prefix is None else prefix(X)
    for b in range(B):
        perm = np.argsort(rs.random_sample(units), kind="stable")
        if members is None:
            train, test = np.sort(perm[:ntrain]), np.sort(perm[ntrain:])
        else:
            train = np.sort(np.concatenate([members[u] for u in perm[:ntrain]]))
            test = np.setdiff1d(np.arange(n), train)
        k = min(a, len(train) - 1, p) if prefix is None else a
        model = Pls(Xp[train], y[train], k)
        errors[test, b] = model.predict(Xp[test]) - y[test]
    count = np.sum(np.isfinite(errors), axis=1)
    mae = np.nanmean(np.abs(errors), axis=1)
    mse = np.nanmean(errors, axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        sd = np.nanstd(errors, axis=1, ddof=1)
    sd[count == 1] = 0.0  # MATLAB std of one value is 0
    rmse = np.sqrt(np.nanmean(errors ** 2, axis=1))
    valid = (count >= 2) & np.isfinite(mae) & np.isfinite(sd)

    def cut(v):
        center = np.median(v)
        spread = 1.482602218505602 * np.median(np.abs(v - center))
        return center + z * max(spread, np.spacing(max(center, 1.0)))
    mc, sc = cut(mae[valid]), cut(sd[valid])
    hm, hs = valid & (mae > mc), valid & (sd > sc)
    category = np.where(hm & hs, "joint-outlier", np.where(hm, "y-error-suspect", np.where(hs, "leverage-sensitive", "inlier")))
    return {"components": a, "numResamples": B, "seed": seed, "sampleFraction": fraction, "groups": groups,
            "prefix": None if prefix is None else "snv", "testCount": count, "meanAbsError": mae, "meanSignedError": mse,
            "errorSD": sd, "sampleRMSE": rmse, "meanCutoff": mc, "sdCutoff": sc, "category": category,
            "pooledRMSE": math.sqrt(np.nanmean(errors ** 2)), "firstErrors": errors[:, :3]}


def mccv():
    groups = [f"g{i // 5 + 1}" for i in range(40)]
    spike_rs = np.random.RandomState(3105)
    Xs = spike_rs.standard_normal((45, 50))
    ys = Xs[:, :3] @ np.array([1.8, -1.2, 0.9]) + 0.05 * spike_rs.standard_normal(45)
    ys[1] += 6.0
    return {"plain": mccv_case(X_CAL, Y_CAL, 4, 60, 2300),
            "grouped": mccv_case(X_CAL, Y_CAL, 3, 40, 7, fraction=0.75, groups=groups),
            "snv": mccv_case(X_CAL, Y_CAL, 4, 30, 11, prefix=snv),
            "spike": {"X": Xs, "y": ys, **{k: v for k, v in mccv_case(Xs, ys, 3, 120, 55).items() if k in ("category", "meanAbsError", "errorSD", "meanCutoff", "sdCutoff")}}}


# ------------------------------------------------------------------ challengeModel

KEEP = np.arange(10, 916)  # required channels: the model sees 10..915


def broaden(X, fwhm, axis):
    sigma = fwhm / (2 * math.sqrt(2 * math.log(2)))
    gaps = np.abs(np.diff(axis))
    widths = (np.concatenate([[gaps[0]], gaps]) + np.concatenate([gaps, [gaps[-1]]])) / 2
    K = np.exp(-(axis[:, None] - axis[None, :]) ** 2 / (2 * sigma ** 2)) * widths[None, :]
    K[np.abs(axis[:, None] - axis[None, :]) > 8 * sigma] = 0
    K /= K.sum(axis=1, keepdims=True)
    outside = 0.5 * special.erfc((axis - axis.min()) / (sigma * math.sqrt(2))) + 0.5 * special.erfc((axis.max() - axis) / (sigma * math.sqrt(2)))
    return X @ K.T, np.flatnonzero(outside > 1e-3)


def shift(X, s, axis):
    source = axis - s
    lost = (source < axis.min()) | (source > axis.max())
    out = np.array([np.interp(source, axis, row) for row in X])
    out[:, lost] = np.nan
    return out, np.flatnonzero(lost)


def normals(seed, n, p, blocks):
    u = np.random.RandomState(seed).random_sample(n * p * blocks)
    u[u == 0] = 2.0 ** -54
    z = stats.norm.ppf(u)
    return [z[k * n * p:(k + 1) * n * p].reshape((n, p), order="F") for k in range(blocks)]


def challenge_study(model, X, y, kind, grid, limit, combination=None, noise_sd=0.0, seed=2300, repeats=1, quantile=0.95,
                    criterion="MaxAbsChange", confidence=0.95, diagnostics=True):
    n, p = X.shape
    names = ["broadening", "shift", "gain", "offset", "tilt", "noise"]
    coef = {k: 0.0 for k in names}
    if kind == "combined":
        coef.update(combination)
    else:
        coef[kind] = 1.0
    grid = sorted(set(grid) | {0.0})
    required = np.zeros(p, bool)
    required[KEEP] = True
    z = (AXIS - (AXIS.min() + AXIS.max()) / 2) / ((AXIS.max() - AXIS.min()) / 2)
    stochastic = noise_sd > 0 or coef["noise"] != 0
    computed = repeats if stochastic else 1
    blocks = normals(seed, n, p, 2 * computed) if stochastic else None
    original = model.predict(X[:, KEEP])
    t2_limit, q_limit = model.t2_limit(confidence), model.q_limit(confidence)
    rows = []
    for g in grid:
        size = {k: coef[k] * g for k in names}
        Xd = X.copy()
        lost, edge = np.array([], int), np.array([], int)
        if size["broadening"]:
            Xd, edge = broaden(Xd, size["broadening"], AXIS)
        if size["shift"]:
            Xd, lost = shift(Xd, size["shift"], AXIS)
        Xd = Xd * (1 + size["gain"]) + size["offset"] + size["tilt"] * z
        abstain = bool(np.any(required[lost]))
        preds, t2s, qs = [], [], []
        for r in range(computed):
            Xs = Xd.copy()
            if size["noise"]:
                Xs = Xs + size["noise"] * blocks[2 * r + 1]
            fill = np.zeros(p, bool)
            fill[lost] = True
            fill &= ~required
            Xs[:, fill] = X[:, fill]
            if noise_sd:
                Xs = Xs + noise_sd * blocks[2 * r]
            if abstain:
                preds.append(np.full(n, np.nan))
                t2s.append(np.full(n, np.nan))
                qs.append(np.full(n, np.nan))
                continue
            preds.append(model.predict(Xs[:, KEEP]))
            t2s.append(model.t2(Xs[:, KEEP]))
            qs.append(model.q(Xs[:, KEEP]))
        preds = preds * (repeats // computed) if computed == 1 else preds
        t2s = t2s * (repeats // computed) if computed == 1 else t2s
        qs = qs * (repeats // computed) if computed == 1 else qs
        P = np.array(preds)  # R x n
        change = P - original
        resid = P - y
        if abstain:
            crit = [np.nan] * repeats
        elif criterion == "MaxAbsChange":
            crit = list(np.max(np.abs(change), axis=1))
        else:
            crit = list(np.sqrt(np.mean(resid ** 2, axis=1)))
        values = np.sort([c for c in crit if not np.isnan(c)])
        upper = values[max(1, math.ceil(quantile * len(values) - 1e-9)) - 1] if len(values) else np.nan
        covered = 0 if abstain else n * repeats
        status = "fail" if (upper > limit or covered < n * repeats) else ("unevaluated" if np.isnan(upper) else "pass")
        failed = (np.abs(change) > limit) if criterion == "MaxAbsChange" else (np.abs(resid) > limit)
        alarm = (np.array(t2s) > t2_limit) | (np.array(qs) > q_limit)
        rows.append({"severity": g, "status": status, "criterionValue": upper, "criterionMean": np.mean(values) if len(values) else np.nan,
                     "maxAbsChange": np.nan if abstain else np.max(np.abs(change)),
                     "bias": np.nan if abstain else np.mean(resid), "rmsep": np.nan if abstain else math.sqrt(np.mean(resid ** 2)),
                     "meanChange": np.nan if abstain else np.mean(change),
                     "numFailedSamples": 0 if abstain else int(np.sum(failed)),
                     "numAlarms": int(np.sum(alarm)) if diagnostics else np.nan,
                     "numSilentFailures": int(np.sum(failed & ~alarm)) if diagnostics else np.nan,
                     "lostChannels": len(lost), "edgeChannels": len(edge), "abstained": abstain,
                     "challenged": P, "t2": np.array(t2s), "q": np.array(qs), "lost": lost, "edge": edge})
    k0 = grid.index(0.0)
    passes = [r["status"] == "pass" for r in rows]
    passing = [np.nan, np.nan]
    if passes[k0]:
        lo = k0
        while lo - 1 >= 0 and passes[lo - 1]:
            lo -= 1
        hi = k0
        while hi + 1 < len(grid) and passes[hi + 1]:
            hi += 1
        passing = [grid[lo], grid[hi]]
    return {"grid": grid, "original": original, "rows": rows, "passingRange": passing, "t2Limit": t2_limit, "qLimit": q_limit}


def challenge():
    model = Pls(X_CAL[:, KEEP], Y_CAL, 4)
    X = X_TEST[:8]
    y = Y_TEST[:8]
    studies = []
    specs = [
        {"name": "gain", "kind": "gain", "grid": [-0.004, -0.002, 0.002, 0.004], "limit": 0.3},
        {"name": "offset", "kind": "offset", "grid": [-0.004, 0.004], "limit": 0.3},
        {"name": "tilt", "kind": "tilt", "grid": [-0.003, 0.003], "limit": 0.3},
        {"name": "shift", "kind": "shift", "grid": [-3, -1, 1, 3], "limit": 0.5},
        {"name": "shift beyond the required channels", "kind": "shift", "grid": [-18, 30], "limit": 0.5},
        {"name": "broadening", "kind": "broadening", "grid": [4, 12], "limit": 0.5},
        {"name": "noise with repeats", "kind": "noise", "grid": [0.001, 0.003], "limit": 0.3, "repeats": 3, "quantile": 0.5, "seed": 11},
        {"name": "detector noise", "kind": "gain", "grid": [0.002], "limit": 0.3, "noiseSD": 0.0005, "seed": 5, "repeats": 2},
        {"name": "combined", "kind": "combined", "grid": [0.5, 1], "limit": 0.5, "seed": 3,
         "combination": {"broadening": 4, "shift": 1, "gain": 0.002, "offset": 0.001, "tilt": 0.001, "noise": 0.0005}},
        {"name": "MaxRMSEP", "kind": "gain", "grid": [-0.004, 0.004], "limit": 0.9, "criterion": "MaxRMSEP"},
    ]
    for s in specs:
        r = challenge_study(model, X, y, s["kind"], s["grid"], s["limit"], combination=s.get("combination"),
                            noise_sd=s.get("noiseSD", 0.0), seed=s.get("seed", 2300), repeats=s.get("repeats", 1),
                            quantile=s.get("quantile", 0.95), criterion=s.get("criterion", "MaxAbsChange"))
        studies.append({**s, **r})
    return {"model": {"components": 4, "requiredChannels": KEEP, "testRows": 8}, "studies": studies}


def main():
    out = {
        "_source": f"tools/make_validation_reference.py; NumPy {np.__version__}, SciPy {scipy.__version__}, "
                   f"scikit-learn {sklearn.__version__}, ikpls {ikpls.__version__}",
        "erfc": erfc_reference(),
        "spectralDistance": distances(),
        "detection": detection(),
        "mcnemar": mcnemar(),
        "contributions": contributions(),
        "mccv": mccv(),
        "challenge": challenge(),
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/validation_reference.json"
    target.write_text(json.dumps(enc(out)) + "\n")
    print(f"wrote {target} ({target.stat().st_size // 1024} kB)")


if __name__ == "__main__":
    main()

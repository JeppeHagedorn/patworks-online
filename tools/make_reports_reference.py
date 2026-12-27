#!/usr/bin/env python3
"""Independent reference for the evidence of pw.report.calibration and pw.report.classification, by NumPy, SciPy and scikit-learn.

    python3 -I tools/make_reports_reference.py      (a second)

Writes tools/fixtures/reports_reference.json, read by tools/check_reports.mjs. Nothing here
shares code with the port. The case is that of PATworks' ReportTest.m: beer,
SNV and PLS with 4 components.

  PLS         the regression in the Krylov space of X'X and X'y (an
              orthonormal basis by numpy.linalg.qr, then least squares on the
              scores); the port deflates component by component
  metrics     from their definitions, the line and its standard error by
              scipy.stats.linregress
  T2, Q       the distance of the scores in the metric of their covariance,
              and what the projection on the scores leaves of a spectrum
  limits      scipy.stats.f and beta for T2; Jackson and Mudholkar (1979) for Q,
              from the singular values of the residuals
  chance      scipy.stats.binom

Folds: row i is tested in fold i mod 5; and three splits that leave some rows
out and test others twice, for the pooled predictions.

Classification: iris, its 1st, 3rd ... flower for calibration, the others as
test set, as in PATworks' ReportTest.m.

  PLS-DA      sklearn.cross_decomposition.PLSRegression on 0/1 columns of the
              classes, 3 components; the nearest centroid of the scores
  SIMCA       a PCA per class by numpy.linalg.svd, 2 components; Q against the
              limit of Jackson and Mudholkar, T2 against that of new samples, by
              scipy.stats; in no class or in several: not assigned
  counts      sklearn.metrics: confusion_matrix, recall_score, precision_score
"""
import json
import pathlib

import numpy as np
from scipy import stats
from sklearn.cross_decomposition import PLSRegression
from sklearn.metrics import accuracy_score, confusion_matrix, precision_score, recall_score

ROOT = pathlib.Path(__file__).resolve().parent.parent
A = 4


def snv(X):
    """Each spectrum less its mean, over its SD with divisor p, as PATworks' SNV has it."""
    return (X - X.mean(1, keepdims=True)) / X.std(1, keepdims=True)


class PLS:
    def __init__(self, X, y):
        Z = snv(X)
        self.mean, self.y0 = Z.mean(0), y.mean()
        Z, r = Z - self.mean, y - self.y0
        v = Z.T @ r
        K = []
        for _ in range(A):
            for _ in range(2):
                for k in K:
                    v = v - k * (k @ v)
            K.append(v / np.linalg.norm(v))
            v = Z.T @ (Z @ K[-1])
        self.K = np.array(K).T
        T = Z @ self.K
        self.b = np.linalg.lstsq(T, r, rcond=None)[0]
        self.P = np.linalg.lstsq(T, Z, rcond=None)[0]
        self.C = np.linalg.inv(T.T @ T / (len(y) - 1))
        self.left = np.linalg.svd(Z - T @ self.P, compute_uv=False)
        self.n = len(y)

    def scores(self, X):
        Z = snv(X) - self.mean
        return Z, Z @ self.K

    def predict(self, X):
        return self.y0 + self.scores(X)[1] @ self.b

    def t2(self, X):
        T = self.scores(X)[1]
        return np.einsum("ij,jk,ik->i", T, self.C, T)

    def q(self, X):
        Z, T = self.scores(X)
        return ((Z - T @ self.P) ** 2).sum(1)

    def limits(self, level):
        n = self.n
        lam = self.left**2 / (n - 1)
        t1, t2, t3 = (np.sum(lam**k) for k in (1, 2, 3))
        h = 1 - 2 * t1 * t3 / (3 * t2**2)
        z = stats.norm.ppf(level)
        return {
            "t2": A * (n**2 - 1) / (n * (n - A)) * stats.f.ppf(level, A, n - A),
            "t2Calibration": (n - 1) ** 2 / n * stats.beta.ppf(level, A / 2, (n - A - 1) / 2),
            "q": t1 * (z * h * np.sqrt(2 * t2) / t1 + 1 + t2 * h * (h - 1) / t1**2) ** (1 / h),
        }


def metrics(y, p):
    e, n = p - y, len(y)
    line = stats.linregress(y, p)
    rmse, sd = np.sqrt(np.mean(e**2)), y.std(ddof=1)
    return {
        "n": n, "rmse": rmse, "sep": e.std(ddof=1), "bias": e.mean(), "r2": 1 - np.sum(e**2) / np.sum((y - y.mean()) ** 2),
        "slope": line.slope, "intercept": line.intercept, "syx": np.sqrt(np.sum((p - line.intercept - line.slope * y) ** 2) / (n - 2)),
        "slopeSE": line.stderr, "referenceSD": sd, "rpd": sd / rmse,
    }


beer = json.loads((ROOT / "web/data/beer.json").read_text())
(X, y), (Xt, yt) = [(np.array(beer[s]["X"], float), np.array(beer[s]["y"], float)) for s in ("calibration", "test")]
model = PLS(X, y)
rows = np.arange(len(y))
held = np.empty(len(y))
for k in range(5):
    test = rows % 5 == k
    held[test] = PLS(X[~test], y[~test]).predict(X[test])
partial = [rows[(rows * 7 + 3 * k) % 6 < 2] for k in range(3)]
pooled = [PLS(np.delete(X, t, 0), np.delete(y, t)).predict(X[t]) for t in partial]
limits = model.limits(0.95)
outside = lambda S, limit: ((model.t2(S) > limit) | (model.q(S) > limits["q"])).tolist()
out = {
    "calibration": metrics(y, model.predict(X)),
    "crossValidation": metrics(y, held),
    "pooled": {**metrics(np.concatenate([y[t] for t in partial]), np.concatenate(pooled)), "rows": len(set(np.concatenate(partial).tolist()))},
    "partial": [t.tolist() for t in partial],
    "test": metrics(yt, model.predict(Xt)),
    "limits": limits,
    "samples": {
        "calibration": {"predicted": model.predict(X).tolist(), "t2": model.t2(X).tolist(), "q": model.q(X).tolist(), "outside": outside(X, limits["t2Calibration"])},
        "test": {"predicted": model.predict(Xt).tolist(), "t2": model.t2(Xt).tolist(), "q": model.q(Xt).tolist(), "outside": outside(Xt, limits["t2"])},
    },
    "ranges": {"calibration": [y.min(), y.max()], "test": [yt.min(), yt.max()]},
    # P(X >= k) of n samples of which each is outside with 1 - 0.95^2.
    "chance": [[k, n, stats.binom.sf(k - 1, n, 1 - 0.95**2)] for n in (2, 5, 12, 20, 60, 400) for k in range(1, min(n, 80) + 1)],
}


# ---- classification
study = json.loads((ROOT / "web/data/iris.json").read_text())["study"]
I = np.array(study["X"]["data"], float).reshape(study["X"]["shape"])
names = study["ClassNames"]["cells"]
flower = np.array([names[int(k) - 1] for k in study["y"]["data"]])
Ic, It, fc, ft = I[0::2], I[1::2], flower[0::2], flower[1::2]


def plsda(X, labels, new):
    """Labels, and the distance of each row of `new` to the centroid of each class."""
    m = PLSRegression(3, scale=False, tol=1e-15, max_iter=100000).fit(X, np.array([[float(c == n) for n in names] for c in labels]))
    T = m.transform(X)
    centroids = np.array([T[labels == n].mean(0) for n in names])
    d = np.linalg.norm(m.transform(new)[:, None, :] - centroids[None], axis=2)
    return np.array(names)[d.argmin(1)], d


def simca(X, labels, new, a=2):
    """Labels ("" for none or several), and the larger of Q and T2 against their limits for each class."""
    reduced = []
    for n in names:
        C = X[labels == n]
        rows = len(C)
        mean = C.mean(0)
        _, s, V = np.linalg.svd(C - mean, full_matrices=False)
        ev = s**2 / (rows - 1)
        P, rest = V[:a].T, ev[a:]
        th = [np.sum(rest**k) for k in (1, 2, 3)]
        h0 = 1 - 2 * th[0] * th[2] / (3 * th[1] ** 2)
        z = stats.norm.ppf(0.95)
        qlim = th[0] * (z * np.sqrt(2 * th[1] * h0**2) / th[0] + 1 + th[1] * h0 * (h0 - 1) / th[0] ** 2) ** (1 / h0)
        tlim = a * (rows**2 - 1) / (rows * (rows - a)) * stats.f.ppf(0.95, a, rows - a)
        S = (new - mean) @ P
        q = np.sum((new - mean - S @ P.T) ** 2, 1)
        reduced.append(np.maximum(q / qlim, np.sum(S**2 / ev[:a], 1) / tlim))
    d = np.array(reduced).T
    inside = d <= 1
    return np.where(inside.sum(1) == 1, np.array(names)[inside.argmax(1)], ""), d


def scored(truth, predicted):
    order = [*names, *([""] if "" in predicted else [])]
    how = dict(labels=names, average=None, zero_division=np.nan)
    return {
        "n": len(truth),
        "accuracy": accuracy_score(truth, predicted),
        "confusion": confusion_matrix(truth, predicted, labels=order).tolist(),
        "sensitivity": recall_score(truth, predicted, **how).tolist(),
        "specificity": [recall_score(truth != n, predicted != n) for n in names],
        "precision": precision_score(truth, predicted, **how).tolist(),
    }


def case(classify, folds):
    own, d = classify(Ic, fc, Ic)
    new, dt = classify(Ic, fc, It)
    left = np.empty(len(fc), dtype=object)
    for k in range(5):
        held = np.arange(len(fc)) % 5 == k
        left[held] = classify(Ic[~held], fc[~held], Ic[held])[0]
    made = {"calibration": (fc, own), "test": (ft, new), **({"cross-validation": (fc, left)} if folds else {})}
    return {
        "sets": {name: scored(*pair) for name, pair in made.items()},
        "predicted": {name: list(pair[1]) for name, pair in made.items()},
        "distances": {"calibration": d.tolist(), "test": dt.tolist()},
    }


out["classification"] = {"names": names, "plsda": case(plsda, True), "simca": case(simca, True)}
(ROOT / "tools/fixtures/reports_reference.json").write_text(json.dumps(out) + "\n")

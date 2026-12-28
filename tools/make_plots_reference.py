#!/usr/bin/env python3
"""Independent numbers for the figures of pw.plots, by NumPy and SciPy.

    python3 -I tools/make_plots_reference.py

Writes crates/patworks-core/tests/fixtures/plots_reference.json, read by
tools/check_plots.mjs. Written from what PATworks' help texts say that a plot
shows, not from the port:

  spectra   web/data/beer.json. The mean and the standard deviation (n - 1) of
            the spectra of each group at each wavelength: by part of the study
            (40 calibration, 20 test), and by three classes of the reference
            value (below 10.6, below 11.5, the rest). Every 25th wavelength,
            and the sum over all of them, which holds the others too.
            With a gap in one spectrum of a group, the mean and the deviation
            of that group are missing there and nowhere else.
  scores    The same study: the principal components of the calibration by
            numpy.linalg.svd, and all 60 samples on them. For components 1 and
            2, 1 and 3, and for a PCA of one component: the limit for a new
            sample at 95 and 99 %, k(n^2 - 1) / (n(n - k)) F^-1(confidence; k,
            n - k) with scipy.stats.f, the half width of its ellipse along
            each axis, and the rows (from 0) outside of it, by the T2 of each.
            The sign of a component is free: here the largest loading of each
            is positive, and `largest` says which it is. And the ellipse that
            holds 90 % of a normal distribution (scipy.stats.chi2 with 2
            degrees of freedom) of each part of the study and of all samples
            on components 1 and 2: its widths and angle are from
            numpy.linalg.eigh of the covariance.
  uses      PLS after SNV on the calibration samples: the regression vector, VIP, the
            selectivity ratio, and Q and T2 of one spectrum over the wavelengths.
  loadings  The calibration of the same study. Three principal components by
            numpy.linalg.svd, and three latent variables of PLS by NIPALS on
            the spectra after SNV: loadings and (PLS) weights at every 25th
            wavelength with the sum of the absolute values over all of them,
            the shares of X and of y that each explains; the correlation of
            every wavelength with the first two scores of each, and of y with
            those of the PLS; and the biplot of the PCA: the lengths of U S^a
            and P S^(1 - a) for a = 0.5, and the 30 wavelengths with the longest.
            (The largest loading of a principal component is positive here.)
  correlation  The same: r of every wavelength with y (numpy.corrcoef), and
            with a gap in 5 spectra at 3 wavelengths and 4 references missing,
            over the samples that have both.
  predicted The same study: a regression of the reference on the scores of
            three principal components of the calibration (numpy.linalg.svd,
            lstsq), what it predicts for all 60 samples, and the errors of the
            calibration and of the test set, each by its definition: RMSE,
            SEP (deviation of the residuals, n - 1), bias, R2, the line of
            numpy.polyfit through predicted over reference, Syx (n - 2) around
            it, and the deviation of the reference over the RMSE.
  map       60 made-up points in three groups, some without one: of each the share
            of its 4 nearest that have its group (every distance sorted,
            numpy.linalg.norm), the mean of it, and what chance would give.
"""
import json
import pathlib

import numpy as np
from scipy import stats

ROOT = pathlib.Path(__file__).resolve().parent.parent
EVERY = 25


def groups_of(X, labels, names):
    out = []
    for name in names:
        rows = X[np.array([label == name for label in labels])]
        mean, sd = np.mean(rows, axis=0), np.std(rows, axis=0, ddof=1)
        out.append({"group": name, "n": len(rows), "mean": mean[::EVERY].tolist(), "sd": sd[::EVERY].tolist(), "sumOfMeans": float(np.sum(mean)), "sumOfSDs": float(np.sum(sd))})
    return out


def scores_of(X, calibration):
    mean = X[calibration].mean(axis=0)
    _, values, vectors = np.linalg.svd(X[calibration] - mean, full_matrices=False)
    vectors = vectors[:3]
    # The largest loading of each component points up.
    largest = [int(np.argmax(np.abs(v))) for v in vectors]
    vectors = vectors * np.sign([[v[k]] for v, k in zip(vectors, largest)])
    T = (X - mean) @ vectors.T
    n = int(np.sum(calibration))
    limits = []
    for components in ([1, 2], [1, 3], [1]):
        at = [c - 1 for c in components]
        k = len(at)
        about = T[calibration][:, at]
        covariance = np.atleast_2d(np.cov(about.T))
        apart = T[:, at] - about.mean(axis=0)
        t2 = np.sum(apart @ np.linalg.inv(covariance) * apart, axis=1)
        for confidence in (0.95, 0.99):
            limit = k * (n**2 - 1) / (n * (n - k)) * stats.f.ppf(confidence, k, n - k)
            limits.append({"components": components, "confidence": confidence, "limit": limit, "radii": np.sqrt(limit * np.diag(covariance)).tolist(), "outside": np.flatnonzero(t2 > limit).tolist()})
    ellipses = []
    for group, rows in (("All", np.ones(len(X), bool)), ("calibration", calibration), ("test", ~calibration)):
        points = T[rows][:, :2]
        lengths, axes = np.linalg.eigh(np.cov(points.T))
        radius = np.sqrt(stats.chi2.ppf(0.9, 2))
        ellipses.append({"group": group, "n": len(points), "center": points.mean(axis=0).tolist(), "width": 2 * radius * np.sqrt(lengths[1]), "height": 2 * radius * np.sqrt(lengths[0]), "angle": float(np.degrees(np.arctan2(axes[1, 1], axes[0, 1])) % 180)})
    return {"numComponents": 3, "largest": largest, "explained": (values[:3] ** 2 / np.sum(values**2)).tolist(), "scores": T.tolist(), "limits": limits, "ellipseConfidence": 0.9, "ellipses": ellipses}


def pearson(a, b):
    return float(np.corrcoef(a, b)[0, 1])


def nipals(X, y, count):
    """PLS1 with weights of length one: scores, weights, loadings and the shares of X and y."""
    X, y = X - X.mean(axis=0), y - y.mean()
    whole = np.sum(X**2), np.sum(y**2)
    T, W, P, shares = [], [], [], []
    for _ in range(count):
        w = X.T @ y
        w /= np.linalg.norm(w)
        t = X @ w
        p = X.T @ t / (t @ t)
        q = y @ t / (t @ t)
        shares.append((t @ t * (p @ p) / whole[0], t @ t * q**2 / whole[1]))
        X, y = X - np.outer(t, p), y - q * t
        T.append(t), W.append(w), P.append(p)
    return np.array(T).T, np.array(W), np.array(P), np.array(shares)


def loadings_of(X, y):
    U, S, Vt = np.linalg.svd(X - X.mean(axis=0), full_matrices=False)
    signs = np.sign(Vt[np.arange(3), np.argmax(np.abs(Vt[:3]), axis=1)])
    P, T = Vt[:3] * signs[:, None], (U * S)[:, :3] * signs
    snv = (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, ddof=1, keepdims=True)
    t, W, L, shares = nipals(snv, y, 3)
    some = lambda M: {"every": M[:, ::EVERY].tolist(), "sums": np.sum(np.abs(M), axis=1).tolist()}
    with_scores = lambda Z, scores: [[pearson(Z[:, j], scores[:, a]) for j in range(0, Z.shape[1], EVERY)] for a in (0, 1)]
    all_explained = lambda Z, scores: float(sum(pearson(Z[:, j], scores[:, a]) ** 2 for j in range(Z.shape[1]) for a in (0, 1)))
    long = np.hypot(*(P[:2] * np.sqrt(S[:2])[:, None]))
    return {
        "pca": {"numComponents": 3, "loadings": some(P), "explainedX": (S[:3] ** 2 / np.sum(S**2)).tolist(), "r": with_scores(X, T), "sumOfExplained": all_explained(X, T)},
        "pls": {"numComponents": 3, "loadings": some(L), "weights": some(W), "explainedX": shares[:, 0].tolist(), "explainedY": shares[:, 1].tolist(), "r": with_scores(snv, t), "sumOfExplained": all_explained(snv, t), "ofY": [pearson(y, t[:, a]) for a in (0, 1)]},
        "biplot": {"alpha": 0.5, "points": np.hypot(*(U[:, :2] * np.sqrt(S[:2])).T).tolist(), "arrows": {"every": long[::EVERY].tolist(), "sum": float(np.sum(long))}, "longest": np.sort(np.argsort(-long, kind="stable")[:30]).tolist()},
    }


def correlation_of(X, y):
    broken, known = X.copy(), y.copy()
    rows, columns, without = [3, 4, 11, 20, 39], [0, 400, 925], [4, 7, 21, 30]
    broken[np.ix_(rows, columns)] = np.nan
    known[without] = np.nan
    both = [np.isfinite(broken[:, j]) & np.isfinite(known) for j in range(X.shape[1])]
    return {
        "r": [pearson(X[:, j], y) for j in range(X.shape[1])],
        "gaps": {"rows": rows, "columns": columns, "without": without, "n": [int(np.sum(both[j])) for j in columns], "r": [pearson(broken[both[j], j], known[both[j]]) for j in range(X.shape[1])]},
    }


def uses_of(X, y):
    """PLS with three latent variables after SNV: coefficients, VIP, selectivity ratio, and the shares of Q and T2 of one spectrum and on average."""
    snv = (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)
    Z = snv - snv.mean(axis=0)
    T, W, P, _ = nipals(snv, y, 3)
    turn = W.T @ np.linalg.inv(P @ W.T)
    q = np.linalg.lstsq(T, y - y.mean(), rcond=None)[0]
    b = turn @ q
    weight = np.sum(T**2, axis=0) * q**2
    vip = np.sqrt(Z.shape[1] * (W.T**2 @ weight) / np.sum(weight))
    # The variance along the target projection against that beside it, variable by variable (Rajalahti).
    t = Z @ (b / np.linalg.norm(b))
    along = np.outer(t, Z.T @ t) / (t @ t)
    ratio = np.sum(along**2, axis=0) / np.sum((Z - along) ** 2, axis=0)
    residual = Z - T @ P
    # T2 over the variables: the scores in units of their spread, carried back by the nearest orthonormal loadings.
    left, _, right = np.linalg.svd(P.T, full_matrices=False)
    share = (T / T.std(axis=0, ddof=1)) @ (left @ right).T
    some = lambda v: {"every": v[::EVERY].tolist(), "sum": float(np.sum(np.abs(v)))}
    row = 6
    return {
        "numComponents": 3, "coefficients": some(b), "intercept": float(y.mean() - snv.mean(axis=0) @ b), "vip": some(vip), "above": int(np.sum(vip > 1)), "sr": some(ratio),
        "contributions": {"row": row, "q": {**some(residual[row] ** 2), "average": some(np.mean(residual**2, axis=0))}, "t2": {**some(share[row] ** 2), "average": some(np.mean(share**2, axis=0))}},
    }


def plans_of(X, y):
    """PLS after SNV with one to six latent variables: the error of the calibration, and of a cross-validation in which row i is tested in fold i mod 5."""
    snv = (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)
    counts = range(1, 7)

    def path(Z, v, new):
        T, W, P, _ = nipals(Z, v, 6)
        q = np.linalg.lstsq(T, v - v.mean(), rcond=None)[0]
        return np.array([v.mean() + (new - Z.mean(axis=0)) @ (W[:a].T @ np.linalg.inv(P[:a] @ W[:a].T) @ q[:a]) for a in counts])

    fold = np.arange(len(y)) % 5
    left = np.empty((6, len(y)))
    for k in range(5):
        left[:, fold == k] = path(snv[fold != k], y[fold != k], snv[fold == k])
    rmse = lambda values: np.sqrt(np.mean((values - y) ** 2, axis=1)).tolist()
    return {"components": list(counts), "rmsec": rmse(path(snv, y, snv)), "rmsecv": rmse(left)}


def map_of():
    """Points in three groups and some without one: the share of the 4 nearest of each that have its group (all distances sorted), and what chance gives."""
    noise = np.random.default_rng(8)
    points = np.round(noise.standard_normal((60, 2)) + np.repeat([[0, 0], [1.5, 0], [0, 1.5]], 20, axis=0), 6)
    groups = np.repeat(["a", "b", "c"], 20)
    known = noise.random(60) > 0.1
    shares = np.full(60, np.nan)
    at = np.flatnonzero(known)
    for i in at:
        others = at[at != i]
        near = others[np.argsort(np.linalg.norm(points[others] - points[i], axis=1), kind="stable")[:4]]
        shares[i] = np.mean(groups[near] == groups[i])
    sizes = np.array([np.sum(groups[at] == name) for name in "abc"])
    return {"points": points.tolist(), "groups": [str(g) if k else None for g, k in zip(groups, known)], "neighbors": 4, "shares": [None if np.isnan(v) else v for v in shares], "purity": float(np.nanmean(shares)), "chance": float(np.sum(sizes * (sizes - 1)) / (len(at) * (len(at) - 1)))}


def predicted_of(X, y, calibration):
    mean, level = X[calibration].mean(axis=0), y[calibration].mean()
    _, _, vectors = np.linalg.svd(X[calibration] - mean, full_matrices=False)
    T = (X - mean) @ vectors[:3].T
    coefficients = np.linalg.lstsq(T[calibration], y[calibration] - level, rcond=None)[0]
    values = level + T @ coefficients
    metrics = []
    for name, rows in (("calibration", calibration), ("test", ~calibration)):
        reference, found = y[rows], values[rows]
        residual = found - reference
        slope, intercept = np.polyfit(reference, found, 1)
        around = found - (slope * reference + intercept)
        rmse = np.sqrt(np.mean(residual**2))
        spread = np.std(reference, ddof=1)
        metrics.append({"set": name, "n": len(reference), "rmse": rmse, "sep": np.std(residual, ddof=1), "bias": np.mean(residual), "r2": 1 - np.sum(residual**2) / np.sum((reference - reference.mean()) ** 2), "slope": slope, "intercept": intercept, "syx": np.sqrt(np.sum(around**2) / (len(reference) - 2)), "referenceSD": spread, "rpd": spread / rmse})
    return {"model": "principal component regression, 3 components", "numComponents": 3, "values": values.tolist(), "metrics": metrics}


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X = np.array(beer["calibration"]["X"] + beer["test"]["X"], dtype=float)
    y = np.array(beer["calibration"]["y"] + beer["test"]["y"], dtype=float)
    roles = ["calibration"] * len(beer["calibration"]["y"]) + ["test"] * len(beer["test"]["y"])
    classes = ["low" if v < 10.6 else "medium" if v < 11.5 else "high" for v in y]
    # A gap in the third spectrum, wavelengths 100 to 104 (from 0): the calibration has it, the test spectra do not.
    broken = X.copy()
    broken[2, 100:105] = np.nan
    gone = {name: np.flatnonzero(np.isnan(np.mean(broken[[label == name for label in roles]], axis=0))).tolist() for name in ("calibration", "test")}
    out = {
        "note": "Numbers by NumPy and SciPy for the figures of pw.plots, written by tools/make_plots_reference.py.",
        "spectra": {"study": "web/data/beer.json", "every": EVERY, "byRole": groups_of(X, roles, ["calibration", "test"]), "byClass": groups_of(X, classes, ["low", "medium", "high"]), "gap": {"row": 2, "from": 100, "to": 105, "missing": gone}},
        "scores": scores_of(X, np.array([role == "calibration" for role in roles])),
        "loadings": loadings_of(X[:40], y[:40]),
        "correlation": correlation_of(X[:40], y[:40]),
        "uses": uses_of(X[:40], y[:40]),
        "plans": plans_of(X[:40], y[:40]),
        "map": map_of(),
        "predicted": predicted_of(X, np.array(beer["calibration"]["y"] + beer["test"]["y"], dtype=float), np.array([role == "calibration" for role in roles])),
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/plots_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}")


if __name__ == "__main__":
    main()

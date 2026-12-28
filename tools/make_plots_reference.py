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


  residuals What that regression errs by (predicted - reference) for all 60
            samples: bias, deviation (n - 1), the limits at 2 of these around
            the bias, half the width of a band of 2 deviations with n, and the
            rows outside of the limits.
  agreement The same residuals over the mean of both: bias +- 1.96 deviations
            and the rows outside.
  qq        The same residuals in order: Filliben's places, their quantiles
            (scipy.stats.norm.ppf), the line of numpy.polyfit, r of
            numpy.corrcoef, and a + b q -+ z (b / phi(q)) sqrt(p(1 - p) / n)
            for 90 %.
  distribution  The same residuals: numpy.histogram_bin_edges by each of its
            rules, numpy.histogram as counts and densities, the skewness and
            kurtosis of scipy.stats.
  intervals The same predictions +- 1: covered, in the order of the reference.
  inner     PLS of one response on the calibration, two components by NIPALS
            on centred data: t of all 60 samples, and u, what is left of the
            response over its loading. The line of numpy.polyfit through the
            calibration, its R2, and r and RMSE of each part about that line.
  outliers  PLS of one response with three components by the same NIPALS, without
            any step: T2 and Q of all 60 samples; the limits of T2 for a
            calibration sample (beta) and a new one (F), those of Q by Jackson
            and Mudholkar, by Box and as a percentile, of the calibration and
            of the test spectra; the same of a PCA by numpy.linalg.svd; Cook's
            distance by its equation and by 40 fits without a sample each;
            the class of each sample; the percentiles with 1, 2 and 3
            components; and the parts of Q and T2 of two samples at every
            25th wavelength.
  process   The same predictions as four batches, each with a clock of its own
            and a chart that begins with its first half: mean, deviation (n -
            1), the EWMA by scipy.signal.lfilter with its limits, both sums of
            a CUSUM by their recurrences, and the alarms of each and of fixed
            limits. Eight beers on a made-up second instrument: the mean and
            the deviation of the difference, and its RMS, before and after a
            gain and an offset are taken off. And a quadratic surface on nine
            runs by numpy.linalg.lstsq, at the runs and over a grid.
"""
import json
import pathlib

import numpy as np
from scipy import stats
from scipy.signal import lfilter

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


def residuals_of(y, values):
    e = np.array(values) - y
    n = len(e)
    bias, sd = np.mean(e), np.std(e, ddof=1)
    limits, wide = [bias - 2 * sd, bias + 2 * sd], [bias - 1.96 * sd, bias + 1.96 * sd]
    order = np.argsort(e, kind="stable")
    p = (np.arange(1, n + 1) - 0.3175) / (n + 0.365)
    p[-1] = 0.5 ** (1 / n)
    p[0] = 1 - p[-1]
    q = stats.norm.ppf(p)
    slope, intercept = np.polyfit(q, e[order], 1)
    half = stats.norm.ppf(0.95) * slope / stats.norm.pdf(q) * np.sqrt(p * (1 - p) / n)
    bins = {}
    for rule in ("auto", "fd", "doane", "scott", "rice", "sturges", "sqrt", "stone"):
        edges = np.histogram_bin_edges(e, bins=rule)
        bins[rule] = {"edges": edges.tolist(), "counts": np.histogram(e, bins=edges)[0].tolist(), "density": np.histogram(e, bins=edges, density=True)[0].tolist()}
    by_reference = np.argsort(y, kind="stable")
    return {
        "residuals": {"bias": bias, "sd": sd, "rmse": np.sqrt(np.mean(e**2)), "limits": limits, "band": 2 * np.std(e), "outside": np.flatnonzero((e < limits[0]) | (e > limits[1])).tolist()},
        "agreement": {"limits": wide, "outside": np.flatnonzero((e < wide[0]) | (e > wide[1])).tolist(), "sumOfMeans": float(np.sum((np.array(values) + y) / 2))},
        "qq": {"order": order.tolist(), "quantiles": q.tolist(), "slope": slope, "intercept": intercept, "r": np.corrcoef(q, e[order])[0, 1], "level": 0.9, "lower": (intercept + slope * q - half).tolist(), "upper": (intercept + slope * q + half).tolist(),},
        "distribution": {"mean": bias, "sd": sd, "skewness": stats.skew(e), "kurtosis": stats.kurtosis(e), "bins": bins},
        "intervals": {"half": 1, "order": by_reference.tolist(), "covered": (np.abs(e) <= 1)[by_reference].tolist(), "coverage": np.mean(np.abs(e) <= 1)},
    }


def inner_of(X, y, calibration):
    about, level = X[calibration].mean(axis=0), y[calibration].mean()
    left, rest, every, target = X[calibration] - about, y[calibration] - level, X - about, y - level
    out = []
    for component in (1, 2):
        w = left.T @ rest
        w /= np.linalg.norm(w)
        t = left @ w
        loading, q = left.T @ t / (t @ t), rest @ t / (t @ t)
        score = every @ w
        u = target / q
        slope, intercept = np.polyfit(score[calibration], u[calibration], 1)
        parts = []
        for name, rows in (("calibration", calibration), ("test", ~calibration)):
            around = u[rows] - slope * score[rows] - intercept
            parts.append({"set": name, "n": int(np.sum(rows)), "correlation": np.corrcoef(score[rows], u[rows])[0, 1], "r2": 1 - np.sum(around**2) / np.sum((u[rows] - u[rows].mean()) ** 2), "rmse": np.sqrt(np.mean(around**2))})
        out.append({"component": component, "t": score.tolist(), "u": u.tolist(), "slope": slope, "intercept": intercept, "sets": parts})
        left, rest = left - np.outer(t, loading), rest - q * t
        every, target = every - np.outer(score, loading), target - q * score
    return out


def centred_nipals(X, y, count):
    """PLS of one response on centred spectra: means, weights that take spectra to scores, scores, loadings of both."""
    about, level = X.mean(axis=0), y.mean()
    left, rest = X - about, y - level
    W, P, Q = [], [], []
    for _ in range(count):
        w = left.T @ rest
        w /= np.linalg.norm(w)
        t = left @ w
        W.append(w)
        P.append(left.T @ t / (t @ t))
        Q.append(rest @ t / (t @ t))
        left, rest = left - np.outer(t, P[-1]), rest - Q[-1] * t
    W, P = np.array(W).T, np.array(P).T
    return {"about": about, "level": level, "R": W @ np.linalg.inv(P.T @ W), "P": P, "q": np.array(Q)}


def q_limits(residual, confidence):
    """Jackson and Mudholkar (1979), Box's scaled chi-square and the percentile of the calibration."""
    q = np.sum(residual**2, axis=1)
    values = np.linalg.svd(residual - residual.mean(axis=0), compute_uv=False) ** 2 / (len(residual) - 1)
    a, b, c = (float(np.sum(values**k)) for k in (1, 2, 3))
    h = 1 - 2 * a * c / (3 * b**2)
    z = stats.norm.ppf(confidence)
    return {"jackson-mudholkar": a * (1 + z * h * np.sqrt(2 * b) / a + b * h * (h - 1) / a**2) ** (1 / h), "chi-square": b / a * stats.chi2.ppf(confidence, a**2 / b), "percentile": np.percentile(q, 100 * confidence)}


def outliers_of(X, y, calibration):
    count, confidence, asked = 3, 0.95, [42, 0]
    own, target = X[calibration], y[calibration]
    n = len(own)
    model = centred_nipals(own, target, count)
    T = (X - model["about"]) @ model["R"]
    sd = np.std(T[calibration], axis=0, ddof=1)
    rest = (X - model["about"]) - T @ model["P"].T
    t2, q = np.sum((T / sd) ** 2, axis=1), np.sum(rest**2, axis=1)
    fitted = model["level"] + T @ model["q"]
    new = count * (n**2 - 1) / (n * (n - count)) * stats.f.ppf(confidence, count, n - count)
    calibrated = (n - 1) ** 2 / n * stats.beta.ppf(confidence, count / 2, (n - count - 1) / 2)
    limits = q_limits(rest[calibration], confidence)
    q_limit = limits["jackson-mudholkar"]
    # Influence: the fitted scores as a design with an intercept, and without each sample.
    design = np.column_stack([np.ones(n), T[calibration]])
    inverse = np.linalg.inv(design.T @ design)
    leverage = np.sum(design @ inverse * design, axis=1)
    error = target - fitted[calibration]
    variance = error @ error / (n - count - 1)
    cook = error**2 * leverage / ((count + 1) * variance * (1 - leverage) ** 2)
    refitted = []
    for i in range(n):
        left = np.arange(n) != i
        without = centred_nipals(own[left], target[left], count)
        moved = fitted[calibration] - (without["level"] + (own - without["about"]) @ without["R"] @ without["q"])
        refitted.append(moved @ moved / ((count + 1) * variance))
    # Triage: each part of the study by its own limit of T2 and its own form of the studentized residual.
    spread = (T - T[calibration].mean(axis=0)) @ np.linalg.inv(np.cov(T[calibration].T) * (n - 1))
    hat = 1 / n + np.sum(spread * (T - T[calibration].mean(axis=0)), axis=1)
    studentized = np.abs(y - fitted) / np.sqrt(variance * np.where(calibration, 1 - hat, 1 + hat))
    over_t2, over_q = t2 / np.where(calibration, calibrated, new) > 1, q / q_limit > 1
    large = np.zeros(len(X), bool)
    large[calibration] = cook > 4 / n
    suspect = (studentized > 2) & (large | ~calibration)
    classes = np.where(suspect, "influential-assay-suspect", np.where(over_q, "spectral-residual", np.where(over_t2, "good-leverage", "inlier")))
    # T2 and Q with the first components alone, and their percentiles in the calibration.
    path = []
    for k in range(1, count + 1):
        some = np.sum((T[:, :k] / sd[:k]) ** 2, axis=1)
        left = np.sum((X - model["about"] - T[:, :k] @ model["P"][:, :k].T) ** 2, axis=1)
        path.append({"components": k, "t2": some.tolist(), "q": left.tolist(), "t2Limit": np.percentile(some[calibration], 100 * confidence), "qLimit": np.percentile(left[calibration], 100 * confidence)})
    # Where Q and T2 come from: the residual spectrum, and the scores in their standard deviations through the orthonormal factor of the loadings.
    left, _, right = np.linalg.svd(model["P"], full_matrices=False)
    amplitude = (T[asked] / sd) @ (left @ right).T
    middle = own.mean(axis=0)
    values, vectors = np.linalg.svd(own - middle, full_matrices=False)[1:]
    pca_scores = (X - middle) @ vectors[:count].T
    pca_rest = X - middle - pca_scores @ vectors[:count]
    return {
        "numComponents": count, "confidence": confidence, "t2": t2.tolist(), "q": q.tolist(), "t2Limit": new, "t2CalibrationLimit": calibrated, "qLimits": limits, "qLimitsOfTest": q_limits(rest[~calibration], confidence),
        "pca": {"t2": np.sum(pca_scores**2 / (values[:count] ** 2 / (n - 1)), axis=1).tolist(), "q": np.sum(pca_rest**2, axis=1).tolist(), "qLimits": q_limits(pca_rest[calibration], confidence)},
        "cook": cook.tolist(), "leverage": leverage.tolist(), "residual": error.tolist(), "refitted": refitted, "studentized": studentized.tolist(), "classes": classes.tolist(), "path": path,
        "asked": asked, "every": EVERY, "contributions": {"q": rest[asked][:, ::EVERY].tolist(), "t2": amplitude[:, ::EVERY].tolist(), "sumsOfT2": np.sum(amplitude**2, axis=1).tolist()},
    }


def process_of(X, y, predicted):
    """Numbers of the figures of a process, of a transfer and of a plan."""
    n = len(predicted)
    # Four batches of 15, each with a clock of its own that runs against the order of the samples.
    batch = np.repeat(["A", "B", "C", "D"], 15)
    clock = np.array([14 - k % 15 for k in range(n)]) * 2.0
    weight, width, slack, height = 0.3, 2.5, 0.4, 3.0
    charts = []
    for name in "ABCD":
        rows = np.flatnonzero(batch == name)
        rows = rows[np.argsort(clock[rows], kind="stable")]
        p = predicted[rows]
        first = p[: max(2, int(np.ceil(len(p) / 2)))]
        target, sd = first.mean(), first.std(ddof=1)
        z = (p - target) / sd
        smooth = lfilter([weight], [1, weight - 1], z)
        limit = width * np.sqrt(weight / (2 - weight) * (1 - (1 - weight) ** (2 * np.arange(1, len(p) + 1))))
        above, below, high, low = [], [], 0.0, 0.0
        for value in z:
            high, low = max(0.0, high + value - slack), min(0.0, low + value + slack)
            above.append(high)
            below.append(low)
        charts.append({"batch": name, "rows": rows.tolist(), "target": target, "sd": sd, "ewma": (target + sd * smooth).tolist(), "upper": (target + sd * limit).tolist(), "lower": (target - sd * limit).tolist(), "above": above, "below": below,
                       "alarms": {"ewma": (np.abs(smooth) > limit).tolist(), "cusum": ((np.array(above) > height) | (np.array(below) < -height)).tolist(), "shewhart": (np.abs(z) > width).tolist()}})
    # Eight of the beers on a second instrument, made here, and what a gain and an offset take off it.
    rows = np.arange(0, 40, 5)
    first = X[rows]
    second = 1.06 * first + 0.04 + 0.004 * np.sin(np.arange(X.shape[1]) / 40)
    after = (second - 0.04) / 1.06
    sets = [second - first, after - first]
    # A quadratic surface on a plan of two factors, fitted by lstsq on the coded settings, and over a grid.
    a, b = (part.ravel() for part in np.meshgrid([20.0, 50.0, 80.0], [4.0, 6.0, 8.0]))
    made = 60 + 0.05 * a - 0.004 * (a - 45) ** 2 - 2.5 * (b - 6.2) ** 2 + 0.03 * a * b + np.sin(7 * np.arange(9))
    design = lambda s, t: np.column_stack([np.ones_like(s), s, t, s * t, s**2, t**2])
    coded = lambda s, t: design((s - 50) / 30, (t - 6) / 2)
    fitted = np.linalg.lstsq(coded(a, b), made, rcond=None)[0]
    s, t = (part.ravel() for part in np.meshgrid(np.linspace(20, 80, 7), np.linspace(4, 8, 7)))
    return {
        "chart": {"batch": batch.tolist(), "clock": clock.tolist(), "lambda": weight, "limitMultiplier": width, "allowance": slack, "decisionInterval": height, "batches": charts},
        "transfer": {"rows": rows.tolist(), "every": EVERY, "mean": [d.mean(axis=0)[::EVERY].tolist() for d in sets], "sd": [d.std(axis=0, ddof=1)[::EVERY].tolist() for d in sets], "rms": [float(np.sqrt(np.mean(d**2))) for d in sets]},
        "surface": {"runs": np.column_stack([a, b]).tolist(), "y": made.tolist(), "gridSize": 7, "predicted": (coded(a, b) @ fitted).tolist(), "grid": (coded(s, t) @ fitted).tolist()},
    }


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
    out.update(residuals_of(y, out["predicted"]["values"]))
    out["inner"] = inner_of(X, y, np.array([role == "calibration" for role in roles]))
    out["outliers"] = outliers_of(X, y, np.array([role == "calibration" for role in roles]))
    out["process"] = process_of(X, y, np.array(out["predicted"]["values"]))
    target = ROOT / "crates/patworks-core/tests/fixtures/plots_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}")


if __name__ == "__main__":
    main()

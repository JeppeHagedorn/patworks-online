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
  predicted The same study: a regression of the reference on the scores of
            three principal components of the calibration (numpy.linalg.svd,
            lstsq), what it predicts for all 60 samples, and the errors of the
            calibration and of the test set, each by its definition: RMSE,
            SEP (deviation of the residuals, n - 1), bias, R2, the line of
            numpy.polyfit through predicted over reference, Syx (n - 2) around
            it, and the deviation of the reference over the RMSE.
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


def nipals(X, y, count):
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
    model = nipals(own, target, count)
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
        without = nipals(own[left], target[left], count)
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
        "predicted": predicted_of(X, np.array(beer["calibration"]["y"] + beer["test"]["y"], dtype=float), np.array([role == "calibration" for role in roles])),
    }
    out.update(residuals_of(y, out["predicted"]["values"]))
    out["inner"] = inner_of(X, y, np.array([role == "calibration" for role in roles]))
    out["outliers"] = outliers_of(X, y, np.array([role == "calibration" for role in roles]))
    target = ROOT / "crates/patworks-core/tests/fixtures/plots_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}")


if __name__ == "__main__":
    main()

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
    target = ROOT / "crates/patworks-core/tests/fixtures/plots_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}")


if __name__ == "__main__":
    main()

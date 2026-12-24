#!/usr/bin/env python3
"""Independent NumPy reference for chains with computed features: PCA,
SpectralBandFeatures, ColumnTransformer and FeatureUnion, cross-validated on
beer.

    python3 -I tools/make_compose_reference.py

Writes crates/patworks-core/tests/fixtures/compose_reference.json, read by
crates/patworks-core/tests/compose_reference.rs. Written from the PATworks .m
files (commit b882c28), sharing no code with the port: every branch is a
function (training rows, new rows) -> both transformed, fitted on the training
rows of each fold only.

  SNV        row mean and SD (n)
  SavGol     quadratic, first derivative per channel, edges padded with the
             edge value (scipy savgol_filter mode="nearest")
  MSC        least squares of each row on the training mean
  autoscale  training mean and SD (n)
  PCA        numpy.linalg.svd of the centred training rows; signs as they
             come (PLS and MLR do not depend on them)
  bands      SpectralBandFeatures.m: linear interpolation at the band ends,
             chord subtracted, trapezoid area, height, midpoint of the maximum
  PLS        textbook deflation NIPALS PLS1
"""
import json
import pathlib

import numpy as np
from scipy.signal import savgol_filter

ROOT = pathlib.Path(__file__).parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
AXIS = np.array(beer["axis"], dtype=float)
X = np.array(beer["calibration"]["X"], dtype=float).reshape(-1, AXIS.size)
Y = np.array(beer["calibration"]["y"], dtype=float)
N = len(Y)
FOLDS = np.arange(N) % 5


def pls(train, y, test, count):
    """count x rows predictions with 1..count components."""
    mean, ymean = train.mean(0), y.mean()
    e, f, g = train - mean, y - ymean, test - mean
    prediction, out = np.full(len(test), ymean), []
    for _ in range(count):
        w = e.T @ f
        w /= np.linalg.norm(w)
        t, s = e @ w, g @ w
        p, q = e.T @ t / (t @ t), f @ t / (t @ t)
        e, f, g = e - np.outer(t, p), f - q * t, g - np.outer(s, p)
        prediction = prediction + q * s
        out.append(prediction)
    return np.array(out)


def rowwise(f):
    return lambda a, b: (f(a), f(b))


def snv(m):
    return (m - m.mean(1, keepdims=True)) / m.std(1, keepdims=True)


def savgol(m):
    return savgol_filter(m, 11, 2, deriv=1, axis=1, mode="nearest")


def msc(a, b):
    design = np.c_[np.ones(a.shape[1]), a.mean(0)]

    def correct(m):
        offset, slope = np.linalg.lstsq(design, m.T, rcond=None)[0]
        return (m - offset[:, None]) / slope[:, None]

    return correct(a), correct(b)


def autoscale(a, b):
    mean, sd = a.mean(0), a.std(0)
    return (a - mean) / sd, (b - mean) / sd


def pca(count, whiten=False):
    def apply(a, b):
        mean = a.mean(0)
        _, s, vt = np.linalg.svd(a - mean, full_matrices=False)
        scale = s[:count] / np.sqrt(len(a) - 1) if whiten else 1.0
        return (a - mean) @ vt[:count].T / scale, (b - mean) @ vt[:count].T / scale
    return apply


def bands(windows):
    order = np.argsort(AXIS)
    ax = AXIS[order]

    def one(m):
        columns = []
        for lo, hi in windows:
            grid = np.r_[lo, ax[(ax > lo) & (ax < hi)], hi]
            v = np.array([np.interp(grid, ax, row[order]) for row in m])
            u = (grid - lo) / (hi - lo)
            v = v - v[:, :1] - (v[:, -1:] - v[:, :1]) * u
            v[:, [0, -1]] = 0
            columns += [np.trapezoid(v, grid, axis=1), v.max(1), grid[v.argmax(1)]]
        return np.array(columns).T
    return rowwise(one)


def chain(*parts):
    def apply(a, b):
        for part in parts:
            a, b = part(a, b)
        return a, b
    return apply


def branches(*parts):
    """(part or None, columns) side by side."""
    def apply(a, b):
        got = [(a[:, c], b[:, c]) if f is None else f(a[:, c], b[:, c]) for f, c in parts]
        return np.hstack([g[0] for g in got]), np.hstack([g[1] for g in got])
    return apply


ALL = slice(None)
WINDOWS = [[1130.0, 1250.5], [1350.25, 1500.0], [1600.0, 1800.0]]
SAVGOL = {"step": "SavGol", "Window": 11, "PolyOrder": 2, "Derivative": 1}


def index(a, b):
    return list(range(a, b))


CASES = [
    ("ColumnTransformer", 5, branches((msc, slice(0, 400)), (chain(rowwise(savgol), autoscale), slice(400, 800)),
                                      (None, slice(800, None))),
     [{"step": "ColumnTransformer", "Remainder": "passthrough", "Branches": [
         {"name": "low", "steps": [{"step": "MSC"}], "columns": index(0, 400)},
         {"name": "high", "steps": [SAVGOL, {"step": "StandardScaler"}], "columns": index(400, 800)}]}]),
    ("FeatureUnion", 5, branches((rowwise(snv), ALL), (rowwise(savgol), ALL)),
     [{"step": "FeatureUnion", "Branches": [
         {"name": "snv", "steps": [{"step": "SNV"}]}, {"name": "sg1", "steps": [SAVGOL]}]}]),
    ("SNV then PCA", 4, chain(rowwise(snv), pca(4)),
     [{"step": "SNV"}, {"step": "PCA", "NumComponents": 4}]),
    ("whitened scores beside spectra", 4,
     chain(branches((pca(3, True), slice(0, 500)), (rowwise(snv), slice(500, None))), autoscale),
     [{"step": "ColumnTransformer", "Branches": [
         {"name": "scores", "steps": [{"step": "PCA", "NumComponents": 3, "Whiten": True}], "columns": index(0, 500)},
         {"name": "raw", "steps": [{"step": "SNV"}], "columns": index(500, 926)}]}, {"step": "StandardScaler"}]),
    ("bands", 5, chain(bands(WINDOWS), autoscale),
     [{"step": "SpectralBandFeatures", "Bands": WINDOWS}, {"step": "StandardScaler"}]),
    ("bands beside scores, nested", 5,
     chain(branches((bands(WINDOWS), ALL), (branches((pca(2), ALL), (chain(rowwise(snv), pca(2)), ALL)), ALL)), autoscale),
     [{"step": "FeatureUnion", "Branches": [
         {"name": "bands", "steps": [{"step": "SpectralBandFeatures", "Bands": WINDOWS}]},
         {"name": "scores", "steps": [{"step": "FeatureUnion", "Branches": [
             {"name": "raw", "steps": [{"step": "PCA", "NumComponents": 2}]},
             {"name": "snv", "steps": [{"step": "SNV"}, {"step": "PCA", "NumComponents": 2}]}]}]}]},
      {"step": "StandardScaler"}]),
]


def main():
    out = []
    for name, count, transform, steps in CASES:
        oof = np.zeros((count, N))
        for f in range(5):
            train, test = FOLDS != f, FOLDS == f
            a, b = transform(X[train], X[test])
            oof[:, test] = pls(a, Y[train], b, count)
        a, _ = transform(X, X)
        rmsec = np.sqrt(((pls(a, Y, a, count) - Y) ** 2).mean(1))
        rmsecv = np.sqrt(((oof - Y) ** 2).mean(1))
        out.append({"name": name, "steps": steps, "components": count, "width": a.shape[1],
                    "outOfFold": oof.tolist(), "rmsec": rmsec.tolist(), "rmsecv": rmsecv.tolist()})
        print(f"{name}: {a.shape[1]} columns, RMSECV", rmsecv.round(4))
    path = ROOT / "crates/patworks-core/tests/fixtures/compose_reference.json"
    path.write_text(json.dumps({"folds": 5, "cases": out}) + "\n")
    print("wrote", path)


if __name__ == "__main__":
    main()

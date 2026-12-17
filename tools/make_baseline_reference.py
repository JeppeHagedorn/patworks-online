#!/usr/bin/env python3
"""Independent references for the baseline and Raman preprocessing steps
(porting batch 5): AsLS, ArPLS, AirPLS, WhittakerFilter, EMSC, RNV,
RubberbandBaseline, HampelFilter, BandNormalizer and PeakNormalizer.

    python3 tools/make_baseline_reference.py

Written from the published algorithms and the semantics of PATworks' .m
files, with NumPy and SciPy and no code shared with the Rust port (which
factors the Whittaker system with its own banded Cholesky):

- AsLS: Eilers and Boelens (2005), the paper's loop, stopped when the
  weights repeat (further passes would solve the same system again) or
  after MaxIterations, each system solved by scipy.sparse.linalg.spsolve
  (sparse LU).
- ArPLS: Baek et al. (2015), Analyst 140:250, algorithm 1, with the ratio
  test |w - w_new| / |w| < Tolerance.
- AirPLS: Zhang et al. (2010), Analyst 135:1138, the authors' loop, with
  PATworks' one departure: the weight exponent counts from 0, not 1.
- WhittakerFilter: Eilers (2003), Anal. Chem. 75:3631; the hat-matrix
  diagonal for GCV and leave-one-out CV from a dense numpy.linalg.inv.
- EMSC: Martens and Stark (1991); numpy.linalg.lstsq of each weighted
  spectrum on [1, t, ..., t^order, reference, interferents], t over
  linspace(-1, 1, p); interferent components from numpy.linalg.svd
  (Martens et al. 2003; Kohler et al. 2009).
- RNV: Guo et al. (1999): numpy.percentile (linear) and numpy.std of the
  values at or below it.
- RubberbandBaseline: the lower part of scipy.spatial.ConvexHull of the
  points (j, x_j), interpolated by numpy.interp.
- HampelFilter: Hampel (1974) / Pearson (2002) identifier, the window
  median and MAD by numpy.median over windows shrunk at the ends.
- BandNormalizer, PeakNormalizer: NumPy means, numpy.trapezoid, indexing.

Data: beer NIR spectra (web/data/beer.json, calibration rows 0, 19, 31
fitted and 3, 25 transformed, variables 300-599) and synthetic Raman spectra
(three fitted and two transformed rows of 500 variables: Lorentzian bands on
a curved fluorescence background with noise and one cosmic-ray spike).
Indices in the step options are 0-based, as in the port.

Also a cross-validation of WhittakerFilter(Lambda=10) then EMSC(Order=2)
then PLS (ikpls 6.1.2 algorithm 1, centred) on the 40 beer calibration
spectra, venetian 5 folds, with EMSC's reference and the PLS model refitted
on every fold's training rows: what tools/check_wasm.mjs runs through the
WebAssembly module.

Writes crates/patworks-core/tests/fixtures/baseline_reference.json, read by
crates/patworks-core/tests/baseline_reference.rs and tools/check_wasm.mjs.
"""
import json
import os
import pathlib

# One BLAS thread: faster here (the dense inverses are small) and the same
# rounding on every machine.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import ikpls  # noqa: E402
import numpy as np  # noqa: E402
import scipy  # noqa: E402
import scipy.sparse as sparse  # noqa: E402
from ikpls.numpy import PLS  # noqa: E402
from scipy.sparse.linalg import spsolve  # noqa: E402
from scipy.spatial import ConvexHull  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
beer_X = np.array(beer["calibration"]["X"], dtype=float)
beer_y = np.array(beer["calibration"]["y"], dtype=float)
beer_axis = np.array(beer["axis"], dtype=float)

# Synthetic Raman spectra: fluorescence background, Lorentzian bands, noise.
rng = np.random.default_rng(20261217)
shift = np.linspace(200.0, 1800.0, 500)
t = (shift - 200.0) / 1600.0


def raman(k):
    background = (1.5 + 0.3 * k) * np.exp(-1.8 * t) + (0.4 + 0.1 * k) * t**2 + 0.2
    bands = sum(h * (1 + 0.15 * k * s) / (1 + ((shift - c) / w) ** 2)
                for c, w, h, s in [(520, 8, 1.2, 1), (785, 14, 0.6, -1), (1001, 5, 2.0, 0.5),
                                   (1340, 30, 0.5, 1), (1580, 18, 0.9, -0.5)])
    return background + bands + 0.01 * rng.standard_normal(shift.size)


raman_X = np.array([raman(k) for k in range(5)])
raman_X[4, 333] += 1.5  # a cosmic-ray spike in a transformed row

DATA = {
    "beer": {"train": beer_X[[0, 19, 31], 300:600], "test": beer_X[[3, 25], 300:600],
             "axis": beer_axis[300:600]},
    "raman": {"train": raman_X[:3], "test": raman_X[3:], "axis": shift},
}


def second_difference(p):
    return sparse.diags([1.0, -2.0, 1.0], [0, 1, 2], shape=(p - 2, p)).tocsc()


def whittaker(y, w, lam):
    p = y.size
    D = second_difference(p)
    A = (sparse.diags(w) + lam * (D.T @ D)).tocsc()
    return spsolve(A, w * y)


def asls(Y, lam, p, iterations):
    out = []
    for y in Y:
        w = np.ones(y.size)
        for _ in range(iterations):
            z = whittaker(y, w, lam)
            # PATworks: weight p unless the residual is negative (the paper
            # writes p*(y > z) + (1-p)*(y < z), which gives 0 at y == z).
            w_new = np.where(y - z < 0, 1 - p, p)
            if np.array_equal(w_new, w):
                break
            w = w_new
        out.append(y - z)
    return np.array(out)


def arpls(Y, lam, ratio, iterations):
    out = []
    for y in Y:
        w = np.ones(y.size)
        for _ in range(iterations):
            z = whittaker(y, w, lam)
            d = y - z
            dn = d[d < 0]
            m, s = dn.mean(), dn.std()
            with np.errstate(over="ignore"):
                wt = 1.0 / (1.0 + np.exp(2.0 * (d - (2.0 * s - m)) / s))
            if np.linalg.norm(w - wt) / np.linalg.norm(w) < ratio:
                break
            w = wt
        out.append(y - z)
    return np.array(out)


def airpls(Y, lam, itermax):
    out = []
    for x in Y:
        w = np.ones(x.size)
        for i in range(1, itermax + 1):
            z = whittaker(x, w, lam)
            d = x - z
            dssn = np.abs(d[d < 0].sum())
            if dssn < 0.001 * np.abs(x).sum() or i == itermax:
                break
            # Zhang et al. use exp(i |d| / dssn); PATworks counts from 0.
            w[d >= 0] = 0
            w[d < 0] = np.exp((i - 1) * np.abs(d[d < 0]) / dssn)
            w[0] = np.exp((i - 1) * np.abs(d[d < 0]).max() / dssn)
            w[-1] = w[0]
        out.append(x - z)
    return np.array(out)


def whittaker_grid(Y, grid, criterion, weights, pooled):
    """Smooth at the lambda minimising GCV or LOO CV (Eilers 2003)."""
    p = Y.shape[1]
    w = np.ones(p) if weights is None else np.asarray(weights, float)
    used = w != 0
    m = used.sum()
    D = np.diff(np.eye(p), 2, axis=0)
    values, smooth = [], []
    for lam in grid:
        H = np.linalg.inv(np.diag(w) + lam * D.T @ D) @ np.diag(w)
        h = np.diag(H)
        Z = Y @ H.T
        R = Y - Z
        if criterion == "gcv":
            value = (R[:, used] ** 2 @ w[used]) / m / (1 - h[used].sum() / m) ** 2
        else:
            value = np.sqrt(((R[:, used] / (1 - h[used])) ** 2 @ w[used]) / m)
        values.append(value)
        smooth.append(Z)
    values = np.array(values)  # grid x rows
    if pooled:
        k = int(np.argmin(values.sum(axis=1)))
        return grid[k]
    best = np.argmin(values, axis=0)  # first minimum: ties to the smaller lambda
    return np.array([smooth[k][i] for i, k in enumerate(best)])


def emsc_fit(train, order=2, method="mean", reference=None, interferences=None, weights=None,
             samples=None, components=1):
    p = train.shape[1]
    ref = (train.mean(axis=0) if method == "mean" else np.median(train, axis=0)) if reference is None else np.asarray(reference)
    w = np.ones(p) if weights is None else np.asarray(weights, float)
    grid = np.linspace(-1, 1, p)
    columns = [grid**k for k in range(order + 1)] + [ref]
    if interferences is not None:
        columns += list(np.atleast_2d(interferences))
    if samples is not None:
        _, s, vt = np.linalg.svd(samples, full_matrices=False)
        rank = int((s > max(samples.shape) * np.spacing(s.max())).sum())
        columns += list(vt[: min(components, rank)])
    design = np.column_stack(columns)

    def apply(A):
        coef = np.linalg.lstsq(design * w[:, None], (A * w).T, rcond=None)[0]
        b = coef[order + 1].copy()
        coef[order + 1] = 0
        return (A - (design @ coef).T) / b[:, None]
    return apply


def rnv(A, percentile, eps):
    out = []
    for row in A:
        cutoff = np.percentile(row, percentile, method="linear")
        out.append((row - cutoff) / (row[row <= cutoff].std() + eps))
    return np.array(out)


def rubberband(A):
    out = []
    for row in A:
        j = np.arange(row.size)
        v = ConvexHull(np.column_stack([j, row])).vertices  # counter-clockwise
        v = np.roll(v, -v.argmin())
        lower = v[: v.argmax() + 1]  # from the first to the last variable along the bottom
        out.append(row - np.interp(j, lower, row[lower]))
    return np.array(out)


def hampel(A, window, threshold, min_deviation):
    half = window // 2
    out = A.copy()
    for i, row in enumerate(A):
        for j in range(row.size):
            seg = row[max(0, j - half): j + half + 1]
            med = np.median(seg)
            sigma = 1.482602218505602 * np.median(np.abs(seg - med))
            if abs(row[j] - med) > max(min_deviation, threshold * sigma):
                out[i, j] = med
    return out


def band(A, indices, area=False, axis=None, baseline=False):
    out = []
    for row in A:
        b = row[indices].astype(float)
        c = None if axis is None else np.asarray(axis)[indices]
        if baseline:
            frac = np.linspace(0, 1, b.size) if c is None or c[-1] == c[0] else (c - c[0]) / (c[-1] - c[0])
            b = b - (b[0] + (b[-1] - b[0]) * frac)
        f = np.trapezoid(b, c) * np.sign(c[-1] - c[0]) if area else b.mean()
        out.append(row / f)
    return np.array(out)


cases = []


def rounded(A):
    """Full precision (the shortest repr that reads back to the same double)."""
    return np.asarray(A, dtype=float).tolist()


def add(name, data, step, fn, tolerance, stateful=False, with_axis=False):
    """fn(train) returns a function of rows (stateful steps learn from train)."""
    d = DATA[data]
    apply = fn(d["train"]) if stateful else fn
    cases.append({
        "name": name, "data": data, "step": step, "group": step["step"], "tolerance": tolerance,
        "withAxis": with_axis,
        "expectedTrain": rounded(apply(d["train"])) if stateful else None,
        "expectedTest": rounded(apply(d["test"])),
    })


# Tolerances: relative to the largest |expected| value of the case. See
# tests/baseline_reference.rs for why each is what it is. The reweighted
# baselines get 1e-6 from lambda 1e6 up: there SciPy's sparse LU and LAPACK's
# banded Cholesky (scipy.linalg.solveh_banded) alone differ by 5e-8 on the
# lambda 1e7 AsLS case, with the same iteration counts.


def stiff(lam):
    return 1e-6 if lam >= 1e6 else 1e-8


for data, lam, p in [("raman", 1e5, 0.01), ("raman", 1e7, 0.001), ("beer", 1e5, 0.01), ("beer", 1e3, 0.05)]:
    add(f"asls_{data}_l{lam:g}_p{p:g}", data, {"step": "AsLS", "Lambda": lam, "Asymmetry": p},
        lambda A, lam=lam, p=p: asls(A, lam, p, 100), stiff(lam))
add("asls_raman_capped", "raman", {"step": "AsLS", "Lambda": 1e4, "Asymmetry": 0.05, "MaxIterations": 3},
    lambda A: asls(A, 1e4, 0.05, 3), 1e-8)
for data, lam, ratio in [("raman", 1e5, 0.01), ("raman", 1e6, 0.001), ("beer", 1e5, 0.05)]:
    add(f"arpls_{data}_l{lam:g}_r{ratio:g}", data, {"step": "ArPLS", "Lambda": lam, "Tolerance": ratio},
        lambda A, lam=lam, ratio=ratio: arpls(A, lam, ratio, 100), stiff(lam))
add("arpls_raman_capped", "raman", {"step": "ArPLS", "Lambda": 1e4, "MaxIterations": 4},
    lambda A: arpls(A, 1e4, 0.01, 4), 1e-8)
for data, lam in [("raman", 1e5), ("raman", 1e3), ("beer", 1e6)]:
    add(f"airpls_{data}_l{lam:g}", data, {"step": "AirPLS", "Lambda": lam},
        lambda A, lam=lam: airpls(A, lam, 100), stiff(lam))
add("airpls_raman_capped", "raman", {"step": "AirPLS", "Lambda": 1e5, "MaxIterations": 4},
    lambda A: airpls(A, 1e5, 4), 1e-8)

for data, lam in [("raman", 100.0), ("raman", 1e4), ("beer", 1e6)]:
    add(f"whittaker_{data}_l{lam:g}", data, {"step": "WhittakerFilter", "Lambda": lam},
        lambda A, lam=lam: np.array([whittaker(y, np.ones(y.size), lam) for y in A]), 1e-10)
gap = np.where((np.arange(500) % 97) < 6, 0.0, 1.0 + 0.5 * np.sin(np.arange(500) / 40))
add("whittaker_raman_weighted", "raman", {"step": "WhittakerFilter", "Lambda": 300.0, "Weights": gap.tolist()},
    lambda A: np.array([whittaker(y, gap, 300.0) for y in A]), 1e-10)
GRID = 10.0 ** np.arange(-2, 8.0001, 0.25)
for crit in ["gcv", "cv"]:
    add(f"whittaker_raman_{crit}", "raman", {"step": "WhittakerFilter", "Lambda": crit},
        lambda A, crit=crit: whittaker_grid(A, GRID, crit, None, False), 1e-9)
small_grid = [0.5, 3.0, 20.0, 150.0, 1000.0]
add("whittaker_beer_cv_weighted_grid", "beer",
    {"step": "WhittakerFilter", "Lambda": "cv", "LambdaGrid": small_grid, "Weights": gap[:300].tolist()},
    lambda A: whittaker_grid(A, np.array(small_grid), "cv", gap[:300], False), 1e-9)
add("whittaker_raman_gcv_calibration", "raman",
    {"step": "WhittakerFilter", "Lambda": "gcv", "LambdaScope": "calibration"},
    lambda train: (lambda lam: (lambda A: np.array([whittaker(y, np.ones(y.size), lam) for y in A])))(
        whittaker_grid(train, GRID, "gcv", None, True)), 1e-9, stateful=True)

water = np.exp(-(((shift - 1640.0) / 60.0) ** 2))
bad = np.array([water, 0.5 * water + 0.2 * np.exp(-(((shift - 1100.0) / 200.0) ** 2)), 1.5 * water])
beer_weights = np.where((np.arange(300) % 50) < 40, 1.0, 0.0) * np.linspace(0.5, 1.5, 300)
add("emsc_raman_default", "raman", {"step": "EMSC"}, lambda tr: emsc_fit(tr), 1e-9, stateful=True)
add("emsc_beer_median_order1", "beer", {"step": "EMSC", "Method": "median", "Order": 1},
    lambda tr: emsc_fit(tr, order=1, method="median"), 1e-9, stateful=True)
add("emsc_beer_weighted_order3", "beer", {"step": "EMSC", "Order": 3, "Weights": beer_weights.tolist()},
    lambda tr: emsc_fit(tr, order=3, weights=beer_weights), 1e-9, stateful=True)
add("emsc_raman_interference", "raman", {"step": "EMSC", "Interferences": [water.tolist()]},
    lambda tr: emsc_fit(tr, interferences=water), 1e-9, stateful=True)
add("emsc_raman_interferent_samples", "raman",
    {"step": "EMSC", "Order": 1, "InterferentSamples": bad.tolist(), "NumInterferentComponents": 2},
    lambda tr: emsc_fit(tr, order=1, samples=bad, components=2), 1e-9, stateful=True)
ref = DATA["raman"]["train"][1]
add("emsc_raman_reference", "raman", {"step": "EMSC", "Order": 0, "Reference": ref.tolist()},
    lambda tr: emsc_fit(tr, order=0, reference=ref), 1e-9, stateful=True)

for data, pct, eps in [("raman", 25, 1e-10), ("raman", 50, 0.0), ("beer", 10, 1e-10), ("beer", 100, 0.0),
                       ("raman", 0, 0.01), ("raman", 37.3, 1e-10)]:
    add(f"rnv_{data}_p{pct:g}_e{eps:g}", data, {"step": "RNV", "Percentile": pct, "Epsilon": eps},
        lambda A, pct=pct, eps=eps: rnv(A, pct, eps), 1e-12)

for data in ["raman", "beer"]:
    add(f"rubberband_{data}", data, {"step": "RubberbandBaseline"}, rubberband, 1e-12)

for window, threshold, floor in [(7, 3.0, 0.0), (11, 2.0, 0.02), (3, 3.0, 0.0)]:
    add(f"hampel_raman_w{window}_t{threshold:g}_m{floor:g}", "raman",
        {"step": "HampelFilter", "Window": window, "Threshold": threshold, "MinDeviation": floor},
        lambda A, w=window, th=threshold, f=floor: hampel(A, w, th, f), 1e-15)

ax = DATA["raman"]["axis"]
inside = lambda lo, hi: np.flatnonzero((ax >= lo) & (ax <= hi))  # noqa: E731
add("band_raman_index", "raman", {"step": "BandNormalizer", "Start": 120, "End": 160, "PositionUnits": "index"},
    lambda A: band(A, np.arange(120, 160)), 1e-13)
add("band_raman_axis_mean", "raman", {"step": "BandNormalizer", "Start": 980, "End": 1030},
    lambda A: band(A, inside(980, 1030)), 1e-13, with_axis=True)
add("band_raman_area_baseline", "raman",
    {"step": "BandNormalizer", "Start": 1560, "End": 1610, "Aggregation": "area", "BaselineCorrection": True},
    lambda A: band(A, inside(1560, 1610), area=True, axis=ax, baseline=True), 1e-12, with_axis=True)
down = ax[::-1].copy()
idx_down = np.flatnonzero((down >= 950) & (down <= 1050))
add("band_raman_descending_area", "raman",
    {"step": "BandNormalizer", "Start": 1050, "End": 950, "Aggregation": "area", "Axis": down.tolist()},
    lambda A: band(A, idx_down, area=True, axis=down), 1e-12)
add("band_beer_default", "beer", {"step": "BandNormalizer"}, lambda A: band(A, np.arange(300)), 1e-13)
add("peak_raman_index", "raman", {"step": "PeakNormalizer", "Point": 251, "PositionUnits": "index"},
    lambda A: A / A[:, [251]], 1e-15)
near = int(np.argmin(np.abs(ax - 1001.0)))
add("peak_raman_axis", "raman", {"step": "PeakNormalizer", "Point": 1001.0},
    lambda A: A / A[:, [near]], 1e-15, with_axis=True)

# Cross-validation: WhittakerFilter(Lambda=10), EMSC(Order=2), PLS, venetian 5 folds.
COMPONENTS = 6
folds = np.arange(beer_X.shape[0]) % 5
smoothed = np.array([whittaker(y, np.ones(y.size), 10.0) for y in beer_X])
oof = np.zeros((COMPONENTS, beer_X.shape[0]))
for k in range(5):
    held = folds == k
    correct = emsc_fit(smoothed[~held], order=2)
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
    model.fit(correct(smoothed[~held]), beer_y[~held].reshape(-1, 1), COMPONENTS)
    oof[:, held] = model.predict(correct(smoothed[held]))[:, :, 0]
leaky = emsc_fit(smoothed, order=2)(smoothed)  # EMSC fitted on all rows first: the leak
oof_leaky = np.zeros_like(oof)
for k in range(5):
    held = folds == k
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
    model.fit(leaky[~held], beer_y[~held].reshape(-1, 1), COMPONENTS)
    oof_leaky[:, held] = model.predict(leaky[held])[:, :, 0]
rmsecv = np.sqrt(((oof - beer_y) ** 2).mean(axis=1))

out = {
    "description": "Independent NumPy/SciPy references for the batch-5 preprocessing steps (see the generator's docstring).",
    "generator": "tools/make_baseline_reference.py",
    "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "ikpls": ikpls.__version__},
    "datasets": {k: {"Xtrain": v["train"].tolist(), "Xtest": v["test"].tolist(), "axis": v["axis"].tolist()}
                 for k, v in DATA.items()},
    "cases": cases,
    "crossValidation": {
        "steps": [{"step": "WhittakerFilter", "Lambda": 10}, {"step": "EMSC", "Order": 2}],
        "method": "venetian", "numFolds": 5, "foldIds": folds.tolist(), "maxComponents": COMPONENTS,
        "outOfFoldPredictions": oof.tolist(), "rmsecv": rmsecv.tolist(),
        "leakyOutOfFoldPredictions": oof_leaky.tolist(),
    },
}
target = ROOT / "crates/patworks-core/tests/fixtures/baseline_reference.json"
target.write_text(json.dumps(out, separators=(",", ":")))
print(f"wrote {target.relative_to(ROOT)}: {len(cases)} cases, {target.stat().st_size // 1024} KiB")

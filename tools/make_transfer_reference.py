#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for calibration transfer and axis resampling.

    python3 -I tools/make_transfer_reference.py

Writes crates/patworks-core/tests/fixtures/transfer_reference.json, read by
crates/patworks-core/tests/transfer_reference.rs and tools/check_transfer.mjs.

Written from the papers and from the semantics of the PATworks .m files, not
from the Rust port:

- DS (Wang, Veltkamp and Kowalski 1991, Anal. Chem. 63, 2750): F = S2^+ S1
  with NumPy's pinv at PATworks' cutoff max(n, p) eps s_max; with background
  correction both standard sets are centred and b = m1 - m2 F.
- PDS (same paper): for each primary variable i, a PLS1 regression of S1[:, i]
  on the secondary window i-W..i+W (truncated at the ends), by NIPALS
  (Wold's algorithm with X and y deflation, coefficients W (P'W)^-1 q):
  centred (with an intercept) for background correction, else through the
  origin; Scale autoscales by the sample SD (centred) or the column root mean
  square (through the origin), as PATworks' PLS and uncenteredPLS1 do.
  Double-window PDS (PoolingWindow M) stacks the window shifted to each of
  the M neighbours that keep it on the axis, with those neighbours' primary
  columns as responses.
- SST (Du et al. 2011, Anal. Chim. Acta 690, 64): the joint SVD of the
  standardised [S1, S2]; P1, P2 the first K right singular vectors;
  T = I + pinv(P2)(P1 - P2); Y = ((X2 - m2) / s2) T s1 + m1 (NumPy pinv,
  default cutoff 1e-15).
- XAxisInterpolator: numpy.interp (linear), scipy CubicSpline with
  not-a-knot ends (MATLAB spline) and scipy PchipInterpolator (MATLAB
  pchip); grid points outside the input axis get the fill.

Data:
1. synthetic paired instruments: three Gaussian bands, a baseline and noise
   on the primary; on the secondary the bands are shifted by 0.4 channel and
   broadened by 15 %, with gain 1.05, an offset and a sloped baseline
   (AdvancedTransferTest's pairedInstruments, with NumPy's RandomState in
   place of MATLAB's randn). 12 transfer standards, 25 test pairs.
2. beer (Norgaard et al. 2000) with a simulated second instrument: the
   secondary reading at wavelength l is the primary spectrum at l - 1.5 nm
   (linear interpolation, end values repeated), broadened by a Gaussian of
   SD 1.2 channels, times a gain rising from 0.97 to 1.03 along the axis,
   plus 0.02. Transfer standards: every fourth calibration beer (C1, C5,
   ..., C37). A primary SNV + 4-LV PLS1 model (NIPALS) on the 40 calibration
   beers predicts the 20 test beers measured on the secondary instrument, as
   they are and after each transfer.
"""
import hashlib
import json
import pathlib

import numpy as np
import scipy
from scipy.interpolate import CubicSpline, PchipInterpolator

ROOT = pathlib.Path(__file__).resolve().parents[1]
EPS = np.finfo(float).eps


def encode(array):
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


# ------------------------------------------------------------------ methods

def ds(S2, S1, background):
    if background:
        m2, m1 = S2.mean(0), S1.mean(0)
        S2, S1 = S2 - m2, S1 - m1
    n, p = S2.shape
    s = np.linalg.svd(S2, compute_uv=False)
    F = np.linalg.pinv(S2, rcond=max(n, p) * EPS) @ S1
    b = m1 - m2 @ F if background else np.zeros(p)
    return lambda X: X @ F + b


def nipals_pls1(X, y, count, centre, scale):
    """PLS1 coefficients and intercept, y ~ X b + b0."""
    n, p = X.shape
    if centre:
        xm, ym = X.mean(0), y.mean()
        if scale:
            xs = X.std(0, ddof=1)
            ys = y.std(ddof=1)
            xs[xs <= EPS] = 1.0
            ys = 1.0 if ys <= EPS else ys
        else:
            xs, ys = np.ones(p), 1.0
    else:
        xm, ym, ys = np.zeros(p), 0.0, 1.0
        xs = np.sqrt((X**2).mean(0)) if scale else np.ones(p)
        xs[xs == 0] = 1.0
    E = (X - xm) / xs
    f = (y - ym) / ys
    W, P, q = [], [], []
    for _ in range(count):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        pa = E.T @ t / tt
        qa = f @ t / tt
        E = E - np.outer(t, pa)
        f = f - t * qa
        W.append(w), P.append(pa), q.append(qa)
    W, P, q = np.array(W).T, np.array(P).T, np.array(q)
    b = W @ np.linalg.solve(P.T @ W, q)
    b = b / xs * ys
    return b, ym - xm @ b


def windows(S2, S1, i, W, pool):
    p = S2.shape[1]
    first, last = max(0, i - W), min(p - 1, i + W)
    lo, hi = first - i, last - i
    neighbours = range(max(-lo, i - pool), min(p - 1 - hi, i + pool) + 1)
    X = np.vstack([S2[:, k + lo:k + hi + 1] for k in neighbours])
    y = np.concatenate([S1[:, k] for k in neighbours])
    return first, last, X, y


def pds(S2, S1, W, A, scale, background, pooling=1):
    p = S2.shape[1]
    F = np.zeros((p, p))
    b = np.zeros(p)
    for i in range(p):
        first, last, X, y = windows(S2, S1, i, W, (pooling - 1) // 2)
        coef, intercept = nipals_pls1(X, y, A, background, scale)
        F[first:last + 1, i] = coef
        b[i] = intercept if background else 0.0
    return lambda X: X @ F + b


def sst(S2, S1, K, with_mean, with_std):
    p = S2.shape[1]
    m1, m2 = (S1.mean(0), S2.mean(0)) if with_mean else (np.zeros(p), np.zeros(p))
    if with_std:
        s1, s2 = S1.std(0), S2.std(0)
        s1[s1 == 0], s2[s2 == 0] = 1.0, 1.0
    else:
        s1, s2 = np.ones(p), np.ones(p)
    combined = np.hstack([(S1 - m1) / s1, (S2 - m2) / s2])
    Vt = np.linalg.svd(combined, full_matrices=False)[2]
    P1, P2 = Vt[:K, :p], Vt[:K, p:]
    T = np.eye(p) + np.linalg.pinv(P2) @ (P1 - P2)
    return lambda X: ((X - m2) / s2) @ T * s1 + m1


def interpolate(X, axis, grid, method, left=np.nan, right=np.nan):
    """left/right: a number, or None for the end value."""
    X = np.atleast_2d(X)
    axes = np.atleast_2d(axis)
    out = np.empty((X.shape[0], len(grid)))
    for r in range(X.shape[0]):
        a = axes[0 if axes.shape[0] == 1 else r]
        y = X[r]
        if a[0] > a[-1]:
            a, y = a[::-1], y[::-1]
        if method == "linear":
            values = np.interp(grid, a, y)
        elif method == "cubic":
            values = CubicSpline(a, y, bc_type="not-a-knot")(grid)
        else:
            values = PchipInterpolator(a, y)(grid)
        values = np.where(grid < a[0], y[0] if left is None else left, values)
        values = np.where(grid > a[-1], y[-1] if right is None else right, values)
        out[r] = values
    return out


# ------------------------------------------------------------------ data

def paired_instruments():
    rng = np.random.RandomState(20261205)
    count = 120
    channel = np.arange(1, count + 1, dtype=float)
    ramp = (channel - 1) / (count - 1)
    centers = np.array([35.0, 60, 88])[:, None]
    widths = np.array([6.0, 8, 5])[:, None]
    primary_bands = np.exp(-(channel - centers) ** 2 / (2 * widths**2))
    secondary_bands = np.exp(-(channel - centers - 0.4) ** 2 / (2 * (1.15 * widths) ** 2))

    def draw(n, low, high):
        c = rng.random_sample((n, 3))
        c[:, 0] = low + (high - low) * c[:, 0]
        baseline = 0.1 * rng.random_sample((n, 1)) + 0.1 * rng.random_sample((n, 1)) * ramp
        Xp = c @ primary_bands + baseline + 1e-4 * rng.standard_normal((n, count))
        Xs = 1.05 * (c @ secondary_bands + baseline) + 0.02 + 0.03 * ramp + 1e-4 * rng.standard_normal((n, count))
        return Xp, Xs, c[:, 0]

    transfer = draw(12, 0, 1)
    test = draw(25, 0.1, 0.9)
    return {"axis": 1100 + 2 * (channel - 1), "transfer": transfer, "test": test}


def beer_instruments():
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    axis = np.array(beer["axis"], dtype=float)
    cal = np.array(beer["calibration"]["X"], dtype=float)
    test = np.array(beer["test"]["X"], dtype=float)
    p = axis.size
    offsets = np.arange(-6, 7)
    kernel = np.exp(-offsets**2 / (2 * 1.2**2))
    kernel /= kernel.sum()
    gain = 0.97 + 0.06 * (axis - axis[0]) / (axis[-1] - axis[0])

    def second(X):
        shifted = np.array([np.interp(axis - 1.5, axis, row) for row in X])
        padded = np.pad(shifted, ((0, 0), (6, 6)), mode="edge")
        broadened = np.array([np.convolve(row, kernel, mode="valid") for row in padded])
        assert broadened.shape[1] == p
        return broadened * gain + 0.02

    standards = list(range(0, 40, 4))
    return {
        "axis": axis, "cal": cal, "test": test, "yCal": np.array(beer["calibration"]["y"], dtype=float),
        "yTest": np.array(beer["test"]["y"], dtype=float), "calSecondary": second(cal),
        "testSecondary": second(test), "standards": standards,
        "sha256": hashlib.sha256((ROOT / "web/data/beer.json").read_bytes()).hexdigest(),
    }


def snv(X):
    return (X - X.mean(1, keepdims=True)) / X.std(1, ddof=0, keepdims=True)


# ------------------------------------------------------------------ cases

TEST_ROWS = 6  # synthetic test pairs whose mapped spectra are stored


def transfer_case(name, method, options, S2, S1, Xnew, mapped):
    # The standards and test rows are those of "synthetic" (stored once).
    return {"name": name, "method": method, "options": options, "expected": encode(mapped)}


def synthetic_cases(d):
    S1, S2, _ = d["transfer"]
    T2 = d["test"][1][:TEST_ROWS]
    cases = []
    for background in (False, True):
        cases.append(transfer_case(f"synthetic_ds_background_{background}", "DirectStandardization",
                                   {"BackgroundCorrection": background}, S2, S1, T2, ds(S2, S1, background)(T2)))
    pds_options = [
        dict(WindowLength=5, NumComponents=3, Scale=False, BackgroundCorrection=True, PoolingWindow=1),
        dict(WindowLength=5, NumComponents=2, Scale=True, BackgroundCorrection=True, PoolingWindow=1),
        dict(WindowLength=3, NumComponents=2, Scale=False, BackgroundCorrection=False, PoolingWindow=1),
        dict(WindowLength=3, NumComponents=2, Scale=True, BackgroundCorrection=False, PoolingWindow=1),
        dict(WindowLength=5, NumComponents=3, Scale=False, BackgroundCorrection=True, PoolingWindow=3),
        dict(WindowLength=4, NumComponents=2, Scale=True, BackgroundCorrection=True, PoolingWindow=5),
        dict(WindowLength=2, NumComponents=2, Scale=False, BackgroundCorrection=False, PoolingWindow=3),
        dict(WindowLength=200, NumComponents=4, Scale=False, BackgroundCorrection=True, PoolingWindow=1),
    ]
    for o in pds_options:
        tag = "_".join(f"{k[0]}{int(v)}" for k, v in o.items())
        f = pds(S2, S1, o["WindowLength"], o["NumComponents"], o["Scale"], o["BackgroundCorrection"],
                o["PoolingWindow"])
        cases.append(transfer_case(f"synthetic_pds_{tag}", "PiecewiseDirectStandardization",
                                   dict(o, Storage="dense"), S2, S1, T2, f(T2)))
    for K, with_mean, with_std in ((2, True, False), (4, True, True), (3, False, False), (3, False, True), (11, True, False)):
        cases.append(transfer_case(f"synthetic_sst_{K}_{with_mean}_{with_std}", "SpectralSpaceTransform",
                                   {"NumComponents": K, "WithMean": with_mean, "WithStd": with_std}, S2, S1, T2,
                                   sst(S2, S1, K, with_mean, with_std)(T2)))
    return cases


def interpolation_cases(d):
    _, T2, _ = d["test"]
    T2 = T2[:2]
    axis = d["axis"]
    cases = []

    def case(name, method, X, a, grid, left=np.nan, right=np.nan):
        fill = lambda v: "end" if v is None else ("nan" if np.isnan(v) else v)
        cases.append({"name": name, "method": method, "common": encode(grid), "left": fill(left),
                      "right": fill(right), "X": encode(X), "axis": encode(a),
                      "expected": encode(interpolate(X, a, grid, method, left, right))})

    # A secondary axis calibrated differently (stretched and offset), resampled to the primary grid.
    secondary_axis = axis * 1.0004 + 0.7
    irregular = axis + 0.6 * np.sin(np.arange(axis.size) / 3.0)
    assert np.all(np.diff(irregular) > 0)
    for method in ("linear", "cubic", "pchip"):
        case(f"stretched_axis_{method}", method, T2, secondary_axis, axis)
        case(f"stretched_axis_endfills_{method}", method, T2, secondary_axis, axis, None, None)
        case(f"irregular_axis_{method}", method, T2, irregular, np.linspace(1105, 1330, 91), -1.0, 2.5)
        case(f"descending_axis_{method}", method, T2[:, ::-1], irregular[::-1], np.linspace(1340, 1090, 60))
        per_row = axis + np.linspace(-0.9, 0.9, T2.shape[0])[:, None]
        case(f"per_row_axes_{method}", method, T2, per_row, axis[3:-3])
        case(f"three_points_{method}", method, np.array([[1.0, 4, 2]]), np.array([0.0, 1, 3]),
             np.linspace(-0.5, 3.5, 17), None, 7.0)
        case(f"two_points_{method}", method, np.array([[1.0, 4]]), np.array([2.0, 5]), np.linspace(1, 6, 11))
        case(f"four_points_{method}", method, np.array([[1.0, -2, 0.5, 3], [0, 1, 0, 1]]),
             np.array([0.0, 0.3, 1.9, 2.0]), np.linspace(0, 2, 23))
    return cases


def beer_cases(b):
    S2 = b["calSecondary"][b["standards"]]
    S1 = b["cal"][b["standards"]]
    T2 = b["testSecondary"]
    shown = [0, 1]  # mapped spectra stored for T1 and T2; predictions for all
    # Primary model: SNV + PLS1 with 4 components (NIPALS), as the handoff's A2.
    coef, intercept = nipals_pls1(snv(b["cal"]), b["yCal"], 4, True, False)
    predict = lambda X: snv(X) @ coef + intercept
    rmsep = lambda X: float(np.sqrt(np.mean((predict(X) - b["yTest"]) ** 2)))
    methods = {
        "none": (None, None, lambda X: X),
        "ds": ("DirectStandardization", {"BackgroundCorrection": True}, ds(S2, S1, True)),
        "pds": ("PiecewiseDirectStandardization",
                {"WindowLength": 7, "NumComponents": 2, "Scale": False, "BackgroundCorrection": True,
                 "PoolingWindow": 1, "Storage": "dense"},
                pds(S2, S1, 7, 2, False, True)),
        "sst": ("SpectralSpaceTransform", {"NumComponents": 4, "WithMean": True, "WithStd": False},
                sst(S2, S1, 4, True, False)),
    }
    results = {}
    for key, (method, options, f) in methods.items():
        mapped = f(T2)
        results[key] = {"method": method, "options": options, "mapped": encode(mapped[shown]),
                        "predictions": encode(predict(mapped)), "rmsep": rmsep(mapped)}
    return {
        "sha256": b["sha256"],
        "standardIds": [f"C{k + 1}" for k in b["standards"]],
        "simulation": {"shiftNm": 1.5, "broadeningSdChannels": 1.2, "kernelHalfWidth": 6,
                       "gain": [0.97, 1.03], "offset": 0.02},
        # The simulated secondary spectra of C1 and T1, to check a re-simulation.
        "secondaryC1": encode(b["calSecondary"][0]),
        "secondaryT1": encode(T2[0]),
        "model": {"steps": "SNV, PLS1 4 components (NIPALS)", "rmsepPrimary": rmsep(b["test"]),
                  "coef": encode(coef), "intercept": float(intercept)},
        "results": results,
    }


def main():
    d = paired_instruments()
    b = beer_instruments()
    out = {
        "generator": "tools/make_transfer_reference.py",
        "versions": {"numpy": np.__version__, "scipy": scipy.__version__},
        "synthetic": {
            "axis": encode(d["axis"]),
            "transferPrimary": encode(d["transfer"][0]), "transferSecondary": encode(d["transfer"][1]),
            "testSecondary": encode(d["test"][1][:TEST_ROWS]),
        },
        "transfer": synthetic_cases(d),
        "interpolation": interpolation_cases(d),
        "beer": beer_cases(b),
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/transfer_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    beer = out["beer"]
    print(f"wrote {target.name} ({target.stat().st_size} bytes): {len(out['transfer'])} transfer, "
          f"{len(out['interpolation'])} interpolation cases")
    print(f"beer RMSEP: primary {beer['model']['rmsepPrimary']:.4f}; secondary " +
          ", ".join(f"{k} {v['rmsep']:.4f}" for k, v in beer["results"].items()))


if __name__ == "__main__":
    main()

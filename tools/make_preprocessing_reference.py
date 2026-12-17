#!/usr/bin/env python3
"""Independent references for the ported preprocessing steps, on real spectra.

    python3 tools/make_preprocessing_reference.py

PATworks' own fixtures (upstream_preprocessing.json) are 4 x 17 matrices with
chemotools as the oracle. This file checks the same steps on beer spectra
(3 calibration rows fitted, 2 test rows transformed, 160 variables) at
realistic window sizes, against SciPy, NumPy and scikit-learn called
directly, written from the published definitions:

- SavGol: scipy.signal.savgol_filter (every end mode, derivatives 0-2)
- MeanFilter: scipy.ndimage.uniform_filter1d; MedianFilter: scipy.ndimage.median_filter
- Norris-Williams: numpy.convolve of a moving average and a gap difference
- MSC: numpy.linalg.lstsq of each spectrum on [reference, 1]
- PolynomialBaseline: numpy.polynomial.polynomial.polyfit on linspace(-1, 1, p)
- LinearBaseline, VectorNormalizer, RangeNormalizer: NumPy formulas
- StandardScaler: sklearn.preprocessing.StandardScaler; ParetoScaler, MeanCenter: NumPy

Writes crates/patworks-core/tests/fixtures/preprocessing_reference.json, read
by tests/preprocessing_reference.rs.
"""
import json
import pathlib

import numpy as np
import scipy
import scipy.ndimage as ndi
import scipy.signal as signal
import sklearn
from sklearn.preprocessing import StandardScaler

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
X = np.array(beer["calibration"]["X"], dtype=float)[:, 300:460]
train, test = X[[0, 19, 31]], X[[3, 25]]
p = X.shape[1]
cases = []


def rounded(A):
    """14 significant digits: ample for the 1e-10 tolerance, half the bytes."""
    return [[float(f"{v:.14g}") for v in row] for row in A]


STATEFUL = {"MSC", "StandardScaler", "ParetoScaler", "MeanCenter"}


def add(name, step, fn_train, fn_test=None):
    """fn_train(train) -> output; fn_test(test) uses what was learned from train.
    Row-wise steps store only the test rows (the same function gives train)."""
    cases.append({
        "name": name,
        "step": step,
        "expectedTrain": rounded(fn_train(train)) if step["step"] in STATEFUL else None,
        "expectedTest": rounded((fn_test or fn_train)(test)),
    })


SCIPY_MODES = {"nearest": "nearest", "mirror": "mirror", "constant": "constant", "wrap": "wrap", "interp": "interp"}
for window, order, deriv in [(15, 2, 0), (21, 3, 1), (11, 2, 2), (31, 4, 1)]:
    for mode in SCIPY_MODES:
        # scipy's even-window centring differs; PATworks and scipy agree for odd windows.
        add(f"savgol_w{window}_p{order}_d{deriv}_{mode}",
            {"step": "SavGol", "Window": window, "PolyOrder": order, "Derivative": deriv, "PaddingMode": mode},
            lambda A, w=window, o=order, d=deriv, m=mode: signal.savgol_filter(A, w, o, deriv=d, mode=SCIPY_MODES[m], cval=0.0, axis=1))

for window in [5, 9]:
    for mode in ["nearest", "reflect", "mirror", "wrap", "constant"]:
        add(f"mean_w{window}_{mode}", {"step": "MeanFilter", "Window": window, "PaddingMode": mode},
            lambda A, w=window, m=mode: ndi.uniform_filter1d(A, w, axis=1, mode=m, cval=0.0))
        add(f"median_w{window}_{mode}", {"step": "MedianFilter", "Window": window, "PaddingMode": mode},
            lambda A, w=window, m=mode: ndi.median_filter(A, size=(1, w), mode=m, cval=0.0))


def norris(A, window, gap, deriv, mode):
    smoothing = np.ones(window) / window
    difference = np.zeros(gap)
    difference[0] = 1 / gap
    if deriv == 1:
        difference[-1] = -1 / gap
    else:
        difference[-1] = 1 / gap
        difference[(gap - 1) // 2] = -2 / gap
    kernel = np.convolve(smoothing, difference)
    left = (len(kernel) - 1) // 2
    right = len(kernel) - left - 1
    numpy_mode = {"nearest": "edge", "reflect": "symmetric", "mirror": "reflect", "wrap": "wrap", "constant": "constant"}[mode]
    padded = np.pad(A, ((0, 0), (left, right)), mode=numpy_mode)
    return np.array([np.convolve(row, kernel, mode="valid") for row in padded])


for window, gap, deriv in [(5, 5, 1), (11, 7, 2), (7, 3, 1)]:
    for mode in ["nearest", "reflect", "mirror", "wrap", "constant"]:
        add(f"norris_w{window}_g{gap}_d{deriv}_{mode}",
            {"step": "NorrisWilliamsDerivative", "Window": window, "GapSize": gap, "Derivative": deriv, "PaddingMode": mode},
            lambda A, w=window, g=gap, d=deriv, m=mode: norris(A, w, g, d, m))


def msc_fit(reference, weights=None):
    w = np.ones(p) if weights is None else weights
    design = np.column_stack([reference, np.ones(p)]) * w[:, None]

    def apply(A):
        coef = np.linalg.lstsq(design, (A * w).T, rcond=None)[0]
        return (A - coef[1][:, None]) / coef[0][:, None]
    return apply


add("msc_mean", {"step": "MSC"}, msc_fit(train.mean(axis=0)), msc_fit(train.mean(axis=0)))
add("msc_median", {"step": "MSC", "Method": "median"}, msc_fit(np.median(train, axis=0)), msc_fit(np.median(train, axis=0)))
weights = np.where(np.arange(p) % 40 < 30, 1.0, 0.0)
add("msc_weighted", {"step": "MSC", "Weights": weights.tolist()},
    msc_fit(train.mean(axis=0), weights), msc_fit(train.mean(axis=0), weights))

grid = np.linspace(-1, 1, p)
for order in [1, 2, 3]:
    def detrend(A, k=order, idx=None):
        idx = np.arange(p) if idx is None else idx
        coef = np.polynomial.polynomial.polyfit(grid[idx], A[:, idx].T, k)
        return A - np.polynomial.polynomial.polyval(grid, coef)
    add(f"polynomial_order{order}", {"step": "PolynomialBaseline", "Order": order}, detrend)
anchors = np.array([0, 30, 70, 120, 159])
add("polynomial_anchors", {"step": "PolynomialBaseline", "Order": 2, "Indices": anchors.tolist()},
    lambda A: (lambda c: A - np.polynomial.polynomial.polyval(grid, c))(
        np.polynomial.polynomial.polyfit(grid[anchors], A[:, anchors].T, 2)))

add("linear_baseline", {"step": "LinearBaseline"},
    lambda A: A - (A[:, :1] + (A[:, -1:] - A[:, :1]) * np.linspace(0, 1, p)))
for k in [1, 2, 4]:
    add(f"vector_l{k}", {"step": "VectorNormalizer", "LNorm": k},
        lambda A, k=k: A / (np.abs(A) ** k).sum(axis=1, keepdims=True) ** (1 / k))
add("range_minmax", {"step": "RangeNormalizer"},
    lambda A: (A - A.min(axis=1, keepdims=True)) / (A.max(axis=1, keepdims=True) - A.min(axis=1, keepdims=True)))
add("range_max", {"step": "RangeNormalizer", "UseMin": False}, lambda A: A / A.max(axis=1, keepdims=True))

for with_mean, with_std in [(True, True), (True, False), (False, True)]:
    scaler = StandardScaler(with_mean=with_mean, with_std=with_std).fit(train)
    add(f"standard_{with_mean}_{with_std}".lower(), {"step": "StandardScaler", "WithMean": with_mean, "WithStd": with_std},
        scaler.transform, scaler.transform)
for power in [0.5, 1.0]:
    mu, sd = train.mean(axis=0), train.std(axis=0) ** power
    add(f"pareto_{power}", {"step": "ParetoScaler", "P": power},
        lambda A, mu=mu, sd=sd: (A - mu) / sd, lambda A, mu=mu, sd=sd: (A - mu) / sd)
mu = train.mean(axis=0)
add("mean_center", {"step": "MeanCenter"}, lambda A: A - mu, lambda A: A - mu)
add("snv", {"step": "SNV"}, lambda A: (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True))

out = {
    "description": "Independent SciPy/NumPy/scikit-learn references on beer spectra (rows 0,19,31 fitted; 3,25 transformed; variables 300-459).",
    "generator": "tools/make_preprocessing_reference.py",
    "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "sklearn": sklearn.__version__},
    "relativeTolerance": 1e-10,
    "Xtrain": train.tolist(),  # the inputs at full precision
    "Xtest": test.tolist(),
    "cases": cases,
}
target = ROOT / "crates/patworks-core/tests/fixtures/preprocessing_reference.json"
target.write_text(json.dumps(out, separators=(",", ":")))
print(f"wrote {target.relative_to(ROOT)}: {len(cases)} cases, {target.stat().st_size // 1024} KiB")

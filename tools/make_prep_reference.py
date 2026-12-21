#!/usr/bin/env python3
"""Independent NumPy references for the wave-8 preprocessing completions, on beer spectra.

    python3 -I tools/make_prep_reference.py

Written from the definitions in PATworks' class help (inverseTransform,
scaleFactors, dilutionFactors, fiberCenters; GroupCenter, FittedImputer;
VIP after Wold et al. 1993, the selectivity ratio after Rajalahti et al.
2009), not from the Rust code: NumPy statistics, column-major reshapes for
the FeatureModeScaler unfolding, and a NIPALS PLS1 for the models.

Cases:
- inverse: each scaler fitted on the 40 calibration rows of beer, variables
  300-359; its factors of the first five test rows, and inverseTransform of
  Y = 0.01 * test + 0.5 (an arbitrary matrix, not a transform output) with
  those factors (MinMaxScaler, VastScaler, BlockScaler, PoissonScaler both
  dimensions, PQN, FeatureModeScaler on a [6 10] unfolding, both modes);
- crossValidation: RMSECV (1-5 LV) of GroupCenter + PLS (made-up lots:
  calibration row i in ["lotB", "lotA", "lotC"][i mod 3]) and of
  FittedImputer + PLS (every 97th value of the calibration spectra NaN),
  all 926 variables, venetian folds (row i in fold i mod 5), the step
  refitted on each training fold; and the predictions of the 20 test rows
  by the pipelines fitted on all 40 calibration rows (test row i in
  ["lotC", "lotB", "lotA"][i mod 3]; FittedImputer: every 89th test value
  NaN);
- selectors: VIPSelector (threshold 1) and SRSelector (threshold 2) of a
  3-LV PLS fitted on the 40 calibration rows, as the first step of a 3-LV
  PLS pipeline fitted on the same rows: the scores, the kept variables and
  the predictions of the 20 test rows.

Writes crates/patworks-core/tests/fixtures/prep_reference.json, read by
crates/patworks-core/tests/prep_reference.rs and tools/check_prep.mjs.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
FULL = np.array(beer["calibration"]["X"], dtype=float)
FULL_Y = np.array(beer["calibration"]["y"], dtype=float)
FULL_TEST = np.array(beer["test"]["X"], dtype=float)
COLS = (300, 360)
CAL = FULL[:, COLS[0]:COLS[1]]
TEST = FULL_TEST[:5, COLS[0]:COLS[1]]
Y_ARB = 0.01 * TEST + 0.5
p = CAL.shape[1]


def r(A):
    """14 significant digits (5e-15 relative, ample for 1e-12); NaN as null."""
    A = np.asarray(A, dtype=float)
    if A.ndim == 0:
        return None if np.isnan(A) else float(f"{A:.14g}")
    if A.ndim == 1:
        return [None if np.isnan(v) else float(f"{v:.14g}") for v in A]
    return [r(row) for row in A]


inverse = []


def inv_case(name, spec, inverted, factors=None, method=None):
    case = {"name": name, "step": spec, "Y": "0.01 * test + 0.5", "expected": r(inverted)}
    if method:
        case["method"] = method
        case["factors"] = r(factors)
    inverse.append(case)


# MinMaxScaler: Y = X * scale + offset, scale = (high - low) / range (range < 10 eps -> 1).
lo, hi = CAL.min(0), CAL.max(0)
rng = np.where(hi - lo < 10 * np.finfo(float).eps, 1, hi - lo)
scale = 3 / rng
offset = -1 - lo * scale
inv_case("MinMaxScaler [-1 2]", {"step": "MinMaxScaler", "FeatureRange": [-1, 2]}, (Y_ARB - offset) / scale)


def unit(s):
    return np.where(s == 0, 1.0, s)


# VastScaler: Y = (X - center) / scale; inverse X = Y * scale + center.
med = np.median(CAL, 0)
mad = np.median(np.abs(CAL - med), 0)
std = CAL.std(0, ddof=1)
mean = CAL.mean(0)
for name, spec, c, s in [
    ("VastScaler mean / sample-std", {"Center": "mean", "Scaling": "sample-std"}, mean, std),
    ("VastScaler median / mad", {"Center": "median", "Scaling": "mad"}, med, mad),
    ("VastScaler mean / vast", {"Center": "mean", "Scaling": "vast"}, mean, std * std / mean),
    ("VastScaler none / range", {"Center": "none", "Scaling": "range"}, np.zeros(p), hi - lo),
]:
    inv_case(name, {"step": "VastScaler", **spec}, Y_ARB * unit(s) + c)

# BlockScaler: three blocks of 20 variables, each divided by sqrt(sum of its sample variances).
labels = [f"b{j // 20}" for j in range(p)]
var = CAL.var(0, ddof=1)
bscale = np.array([np.sqrt(sum(var[k] for k in range(p) if labels[k] == labels[j])) for j in range(p)])
inv_case("BlockScaler, three blocks", {"step": "BlockScaler", "VariableGroups": labels}, Y_ARB * bscale + mean)

# PoissonScaler: divide by sqrt(|mean| + offset), offset 3 % of the largest calibration level.
levels = np.abs(CAL.mean(0))
pv = np.sqrt(levels + 0.03 * levels.max())
inv_case("PoissonScaler variables", {"step": "PoissonScaler"}, Y_ARB * pv, pv, "scaleFactors")
row_offset = 0.03 * np.abs(CAL.mean(1)).max()
ps = np.sqrt(np.abs(TEST.mean(1)) + row_offset)
inv_case("PoissonScaler samples", {"step": "PoissonScaler", "Dimension": "samples"}, Y_ARB * ps[:, None], ps,
         "scaleFactors")

# PQN: reference = median of the L1-normalised calibration rows; factor = median quotient.
ref = np.median(CAL / np.abs(CAL).sum(1, keepdims=True), 0)
dil = np.median(TEST / ref, 1)
inv_case("PQN", {"step": "PQN"}, Y_ARB * dil[:, None], dil, "dilutionFactors")
ref_none = np.median(CAL, 0)
dil_none = np.median(TEST / ref_none, 1)
inv_case("PQN without L1", {"step": "PQN", "InitialNormalization": "none"}, Y_ARB * dil_none[:, None], dil_none,
         "dilutionFactors")


# FeatureModeScaler: a row unfolded column-major into a 6 x 10 array.
def feature_mode(mode, scaling, center):
    cube = CAL.reshape(-1, 6, 10, order="F")  # n x 6 x 10, element [i, a, b] = row[a + 6 b]
    lv = np.moveaxis(cube, mode, 1)  # n x levels x fibers: the values of each level over all rows and fibers
    vals = lv.transpose(1, 0, 2).reshape(lv.shape[1], -1)
    if scaling == "rms":
        s = np.sqrt(np.mean(vals ** 2, 1))
    elif scaling == "sample-std":
        s = vals.std(1, ddof=1)
    else:
        s = np.ones(vals.shape[0])
    s = unit(s)
    tq = np.moveaxis(TEST.reshape(-1, 6, 10, order="F"), mode, 1) / s[None, :, None]  # n x levels x fibers
    loc = {"mean": tq.mean(1), "median": np.median(tq, 1), "none": np.zeros((tq.shape[0], tq.shape[2]))}[center]
    ya = np.moveaxis(Y_ARB.reshape(-1, 6, 10, order="F"), mode, 1)
    xa = (ya + loc[:, None, :]) * s[None, :, None]
    X = np.moveaxis(xa, 1, mode).reshape(Y_ARB.shape[0], -1, order="F")
    return X, loc


for mode, scaling, center in [(2, "rms", "mean"), (1, "sample-std", "median")]:
    X, loc = feature_mode(mode, scaling, center)
    inv_case(f"FeatureModeScaler [6 10] mode {mode} {scaling} {center}",
             {"step": "FeatureModeScaler", "FeatureShape": [6, 10], "Mode": mode, "Scaling": scaling, "Center": center},
             X, loc, "fiberCenters")


# ---------------------------------------------------------------- PLS and cross-validation
def nipals(X, y, count):
    """NIPALS PLS1 on centred data: coefficients (and intercepts) for 1..count
    components, and the weights, scores and y loadings of `count`."""
    mx, my = X.mean(0), y.mean()
    E, f = X - mx, y - my
    W, P, q, T = [], [], [], []
    for _ in range(count):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        pk = E.T @ t / tt
        qk = f @ t / tt
        E = E - np.outer(t, pk)
        f = f - qk * t
        W.append(w), P.append(pk), q.append(qk), T.append(t)
    W, P, q, T = np.array(W).T, np.array(P).T, np.array(q), np.array(T).T
    models = []
    for a in range(1, count + 1):
        B = W[:, :a] @ np.linalg.solve(P[:, :a].T @ W[:, :a], q[:a])
        models.append((B, my - mx @ B))
    return models, W, T, q


def cv(fit, apply, X, y, groups=None, comps=5, folds=5):
    n = X.shape[0]
    fold = np.arange(n) % folds
    pred = np.zeros((comps, n))
    for k in range(folds):
        tr, te = fold != k, fold == k
        g_tr = None if groups is None else groups[tr]
        g_te = None if groups is None else groups[te]
        state = fit(X[tr], g_tr)
        Xt, Xe = apply(state, X[tr], g_tr), apply(state, X[te], g_te)
        for a, (B, b0) in enumerate(nipals(Xt, y[tr], comps)[0]):
            pred[a, te] = Xe @ B + b0
    return np.sqrt(np.mean((pred - y) ** 2, 1))


def group_fit(X, g, pooled=False):
    names = sorted(set(g))
    means = {name: X[g == name].mean(0) for name in names}
    centroid = np.mean([means[n] for n in names], 0)
    if pooled:
        ss = sum(((X[g == n] - means[n]) ** 2).sum(0) for n in names)
        s = unit(np.sqrt(ss / (X.shape[0] - len(names))))
    else:
        s = np.ones(X.shape[1])
    return means, centroid, s


def group_within(state, X, g):
    means, _, s = state
    return (X - np.array([means[name] for name in g])) / s


def group_centroid(state, X, g):
    _, centroid, s = state
    return (X - centroid) / s


# Lots whose order of first appearance is neither sorted nor the same in the
# calibration and test rows, so that coding groups by sorted name in one
# place and by first appearance in another cannot pass.
LOTS = ["lotB", "lotA", "lotC"]
TEST_LOTS = ["lotC", "lotB", "lotA"]
lots = np.array([LOTS[i % 3] for i in range(FULL.shape[0])])
test_lots = np.array([TEST_LOTS[i % 3] for i in range(FULL_TEST.shape[0])])
gappy = FULL.copy()
gappy.reshape(-1)[::97] = np.nan
gappy_test = FULL_TEST.copy()
gappy_test.reshape(-1)[::89] = np.nan


def impute_fit(X, _g, how="mean"):
    return np.nanmean(X, 0) if how == "mean" else np.nanmedian(X, 0)


def impute(state, X, _g):
    return np.where(np.isnan(X), state, X)


def final_predictions(fit, apply, X, y, Xt, g=None, gt=None, comps=3):
    state = fit(X, g)
    (B, b0) = nipals(apply(state, X, g), y, comps)[0][comps - 1]
    return apply(state, Xt, gt) @ B + b0


cases = []
for name, steps, fit, apply, X, Xt, g, gt in [
    ("GroupCenter (within) + PLS", [{"step": "GroupCenter"}], lambda X, g: group_fit(X, g), group_within,
     FULL, FULL_TEST, lots, test_lots),
    ("GroupCenter (centroid, pooled scale) + PLS", [{"step": "GroupCenter", "Mode": "centroid", "PooledScale": True}],
     lambda X, g: group_fit(X, g, True), group_centroid, FULL, FULL_TEST, lots, test_lots),
    ("FittedImputer (mean) + PLS", [{"step": "FittedImputer"}], impute_fit, impute, gappy, gappy_test, None, None),
    ("FittedImputer (median) + PLS", [{"step": "FittedImputer", "Strategy": "median"}],
     lambda X, g: impute_fit(X, g, "median"), impute, gappy, gappy_test, None, None),
]:
    cases.append({
        "name": name, "steps": steps, "groups": g is not None, "missing": g is None,
        "rmsecv": cv(fit, apply, X, FULL_Y, g).tolist(),
        "testPredictions3": final_predictions(fit, apply, X, FULL_Y, Xt, g, gt).tolist(),
    })

# ---------------------------------------------------------------- selectors
models, W, T, q = nipals(FULL, FULL_Y, 3)
ssy = q ** 2 * (T ** 2).sum(0)
vip = np.sqrt(FULL.shape[1] * (W ** 2 @ ssy) / ssy.sum())
coef = models[2][0]
Xc = FULL - FULL.mean(0)
t = Xc @ (coef / np.linalg.norm(coef))
load = Xc.T @ t / (t @ t)
explained = (t @ t) * load ** 2
total = (Xc ** 2).sum(0)
sr = explained / np.maximum(total - explained, np.spacing(total))
selectors = []
for name, scores, threshold in [("VIPSelector", vip, 1.0), ("SRSelector", sr, 2.0)]:
    kept = np.flatnonzero(scores > threshold)
    margin = np.min(np.abs(scores - threshold))
    B, b0 = nipals(FULL[:, kept], FULL_Y, 3)[0][2]
    selectors.append({"name": name, "threshold": threshold, "components": 3, "scores": r(scores),
                      "kept": kept.tolist(), "thresholdMargin": float(margin),
                      "testPredictions": (FULL_TEST[:, kept] @ B + b0).tolist()})

out = {
    "generator": "tools/make_prep_reference.py",
    "numpy": np.__version__,
    "data": {"file": "web/data/beer.json", "inverse": "fit calibration[:, 300:360]; factors of test[0:5, 300:360]; "
             "Y = 0.01 * test[0:5, 300:360] + 0.5", "crossValidation": "all 40 calibration rows, 926 variables, venetian 5",
             "gaps": "calibration: every 97th value (row-major) NaN; test: every 89th",
             "lots": lots.tolist(), "testLots": test_lots.tolist()},
    "tolerance": "inverse and factors: |port - reference| <= 1e-12 * max(1, |reference|) (the same formulas, summed "
                 "in another order); RMSECV and predictions: relative 1e-9 (NIPALS here, IKPLS in the port); "
                 "selector scores relative 1e-9 (VIP and SR of two PLS algorithms), kept variables exact "
                 "(thresholdMargin: the closest score to the threshold)",
    "inverse": inverse,
    "crossValidation": cases,
    "selectors": selectors,
}
target = ROOT / "crates/patworks-core/tests/fixtures/prep_reference.json"
target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False) + "\n")
print(f"wrote {target.name}: {len(inverse)} inverse, {len(cases)} cross-validation and {len(selectors)} selector "
      f"cases ({target.stat().st_size // 1024} kB); selector margins "
      + ", ".join(f"{s['name']} {s['thresholdMargin']:.2e}" for s in selectors))

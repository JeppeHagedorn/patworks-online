#!/usr/bin/env python3
"""Independent NumPy references for the wave-7 scalers, on beer spectra.

    python3 -I tools/make_scalers_reference.py

Written from the definitions in PATworks' class help and the papers, not
from the Rust code: every statistic is NumPy's own (np.median, np.quantile
with its default linear method for VastScaler's iqr, np.std with ddof,
np.interp for the imputer, np.unique for the groups, a NIPALS PLS1 for the
cross-validations). Data: the beer study's calibration rows (40) and the
first five test rows, variables 300-359 (1000-1118 nm), so each case stores
5 x 60 expected values; the inputs are read from web/data/beer.json by the
checks.

Cases:
- steps: each step fitted on the 40 calibration rows and applied to the five
  test rows (MinMaxScaler, VastScaler: every Center x Scaling, PoissonScaler
  both dimensions, BlockScaler, FeatureModeScaler on [6 10] and [3 4 5]
  unfoldings, PQN, SubsetSNV, CenteredVectorNormalizer, ConstantBaseline and
  ReferenceBaseline by index and by axis value);
- reports: normalizationReport divisors, actions and outputs on the five
  test rows plus a NaN row and a flat row, for every supported normaliser;
- groupCenter: within / centroid / pooled scale / unseen group;
- imputer: mean / median / constant / interpolate on gapped beer rows;
- crossValidation: RMSECV of scaler + PLS (1-5 LV) on the 40 calibration
  rows, venetian folds (row i in fold i mod 5), the scaler refitted on each
  training fold, all 926 variables.

Writes crates/patworks-core/tests/fixtures/scalers_reference.json, read by
crates/patworks-core/tests/scalers_reference.rs and tools/check_scalers.mjs.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
FULL = np.array(beer["calibration"]["X"], dtype=float)
FULL_Y = np.array(beer["calibration"]["y"], dtype=float)
COLS = (300, 360)
AXIS = np.array(beer["axis"], dtype=float)[COLS[0]:COLS[1]]
CAL = FULL[:, COLS[0]:COLS[1]]
TEST = np.array(beer["test"]["X"], dtype=float)[:5, COLS[0]:COLS[1]]
p = CAL.shape[1]


def r(A):
    """14 significant digits (5e-15 relative: ample for the 1e-12 tolerance,
    half the bytes); NaN as null."""
    A = np.asarray(A, dtype=float)
    if A.ndim == 1:
        return [None if np.isnan(v) else float(f"{v:.14g}") for v in A]
    return [r(row) for row in A]


steps = []


def step(name, spec, fit, transform, uses_axis=False, columns=None):
    """`columns`: {j: (40 calibration values, 5 test values)} replacing
    column j of both (stored in the case as "columns", applied by the checks)."""
    cal, test = CAL.copy(), TEST.copy()
    case = {"name": name, "step": spec, "axis": uses_axis}
    if columns:
        for j, (c, t) in columns.items():
            cal[:, j], test[:, j] = c, t
        # Full precision (not r()): the 4-eps range must survive.
        case["columns"] = {str(j): {"fit": [float(v) for v in c], "test": [float(v) for v in t]} for j, (c, t) in columns.items()}
    case["expected"] = r(transform(fit(cal), test))
    steps.append(case)


# ---------------------------------------------------------------- MinMaxScaler
for low, high, clip in [(0, 1, False), (-1, 2, False), (-1, 2, True)]:
    def fit(X, low=low, high=high):
        lo, hi = X.min(axis=0), X.max(axis=0)
        rng = hi - lo
        rng[rng < 10 * np.finfo(float).eps] = 1
        return lo, rng

    def apply(state, Z, low=low, high=high, clip=clip):
        lo, rng = state
        out = low + (Z - lo) / rng * (high - low)
        return np.clip(out, low, high) if clip else out
    step(f"MinMaxScaler [{low} {high}] clip={clip}", {"step": "MinMaxScaler", "FeatureRange": [low, high], "Clip": clip},
         fit, apply)

# A column whose calibration range (4 eps) is above 0 but below PATworks'
# 10 eps: it is divided by 1, not by its range.
EPS = np.finfo(float).eps
tiny = (np.where(np.arange(40) % 2 == 0, 1.0, 1.0 + 4 * EPS), np.array([1.0, 1.0 + 4 * EPS, 2.0, 0.5, 1.0 + 2 * EPS]))
step("MinMaxScaler [0 1], column 5 with range 4 eps", {"step": "MinMaxScaler"}, lambda X: fit(X, 0, 1),
     lambda st, Z: apply(st, Z, 0, 1, False), columns={5: tiny})

# ---------------------------------------------------------------- VastScaler
def dispersion(X, kind, decay=0.3):
    mu, sd = X.mean(axis=0), X.std(axis=0, ddof=1)
    if kind == "none":
        return np.ones(X.shape[1])
    if kind == "sample-std":
        return sd
    if kind == "mad":
        return np.median(np.abs(X - np.median(X, axis=0)), axis=0)
    if kind == "iqr":
        return np.quantile(X, 0.75, axis=0) - np.quantile(X, 0.25, axis=0)
    if kind == "range":
        return np.ptp(X, axis=0)
    if kind == "maxabs":
        return np.abs(X).max(axis=0)
    if kind == "rms":
        return np.sqrt(np.mean(X ** 2, axis=0))
    if kind == "level":
        return mu
    if kind == "vast":
        return sd ** 2 / mu
    if kind == "log-decay":
        return np.exp(-np.linspace(0, 1, X.shape[1]) / decay)
    raise ValueError(kind)


for center in ["none", "mean", "median"]:
    for kind in ["none", "sample-std", "mad", "iqr", "range", "maxabs", "rms", "level", "vast", "log-decay"]:
        def fit(X, center=center, kind=kind):
            c = {"none": np.zeros(X.shape[1]), "mean": X.mean(axis=0), "median": np.median(X, axis=0)}[center]
            s = dispersion(X, kind)
            s = np.where(s == 0, 1, s)
            return c, s
        step(f"VastScaler {center} {kind}", {"step": "VastScaler", "Center": center, "Scaling": kind},
             fit, lambda st, Z: (Z - st[0]) / st[1])
# "level" and "vast" divide by the signed mean: columns 7 and 33 negated
# (every beer column has a positive mean).
negated = {j: (-CAL[:, j], -TEST[:, j]) for j in (7, 33)}
for center in ["none", "mean"]:
    for kind in ["level", "vast"]:
        def fit(X, center=center, kind=kind):
            c = X.mean(axis=0) if center == "mean" else np.zeros(X.shape[1])
            return c, dispersion(X, kind)
        step(f"VastScaler {center} {kind}, columns 7 and 33 negated", {"step": "VastScaler", "Center": center, "Scaling": kind},
             fit, lambda st, Z: (Z - st[0]) / st[1], columns=negated)
step("VastScaler log-decay 0.05", {"step": "VastScaler", "Center": "none", "Scaling": "log-decay", "DecayConstant": 0.05},
     lambda X: dispersion(X, "log-decay", 0.05), lambda s, Z: Z / s)

# ---------------------------------------------------------------- PoissonScaler
for percent in [0, 3, 10]:
    def fit(X, percent=percent):
        level = np.abs(X.mean(axis=0))
        return np.sqrt(level + percent / 100 * level.max())
    step(f"PoissonScaler variables {percent}%", {"step": "PoissonScaler", "OffsetPercent": percent}, fit, lambda s, Z: Z / s)

    def fit_rows(X, percent=percent):
        return percent / 100 * np.abs(X.mean(axis=1)).max()
    step(f"PoissonScaler samples {percent}%", {"step": "PoissonScaler", "OffsetPercent": percent, "Dimension": "samples"},
         fit_rows, lambda off, Z: Z / np.sqrt(np.abs(Z.mean(axis=1, keepdims=True)) + off))

# ---------------------------------------------------------------- BlockScaler
labels_text = [["fat", "lean", "mid"][(j * 7) % 3] for j in range(p)]
labels_num = [10 + (j // 25) for j in range(p)]
for labels, with_mean in [(None, True), (labels_text, True), (labels_num, False)]:
    def fit(X, labels=labels, with_mean=with_mean):
        names = np.array(labels if labels is not None else [0] * X.shape[1])
        sd = X.std(axis=0, ddof=1)
        scale = np.empty(X.shape[1])
        for g in np.unique(names):
            scale[names == g] = np.sqrt(np.sum(sd[names == g] ** 2))
        return (X.mean(axis=0) if with_mean else np.zeros(X.shape[1])), scale
    spec = {"step": "BlockScaler", "WithMean": with_mean}
    if labels is not None:
        spec["VariableGroups"] = labels
    step(f"BlockScaler {'one block' if labels is None else type(labels[0]).__name__} withMean={with_mean}", spec, fit,
         lambda st, Z: (Z - st[0]) / st[1])

# ---------------------------------------------------------------- FeatureModeScaler
for shape, mode in [([60], 1), ([6, 10], 1), ([6, 10], 2), ([3, 4, 5], 2), ([3, 4, 5], 3)]:
    for scaling in ["none", "rms", "sample-std", "poisson"]:
        for center in (["mean", "median", "none"] if scaling == "rms" else ["mean"]):
            def unfold(Z, shape=shape, mode=mode):
                T = Z.reshape([Z.shape[0]] + shape, order="F")
                return np.moveaxis(T, mode, -1)          # samples, other modes..., levels

            def fit(X, scaling=scaling, unfold=unfold):
                F = unfold(X).reshape(-1, unfold(X).shape[-1])   # all fibers x levels
                s = {"none": np.ones(F.shape[1]), "rms": np.sqrt(np.mean(F ** 2, axis=0)),
                     "sample-std": F.std(axis=0, ddof=1), "poisson": np.sqrt(np.abs(F.mean(axis=0)))}[scaling]
                return np.where(s == 0, 1, s)

            def apply(s, Z, center=center, unfold=unfold, shape=shape, mode=mode):
                U = unfold(Z) / s
                loc = {"mean": U.mean(axis=-1, keepdims=True), "median": np.median(U, axis=-1, keepdims=True),
                       "none": 0}[center]
                T = np.moveaxis(U - loc, -1, mode)
                return T.reshape(Z.shape[0], -1, order="F")
            step(f"FeatureModeScaler {shape} mode {mode} {scaling} {center}",
                 {"step": "FeatureModeScaler", "FeatureShape": shape, "Mode": mode, "Scaling": scaling, "Center": center},
                 fit, apply)

# ---------------------------------------------------------------- PQN
reference_spectrum = FULL[7, COLS[0]:COLS[1]]
for l1, variables, reference in [(True, None, None), (False, None, None), (True, list(range(5, 50, 3)), None),
                                 (False, None, reference_spectrum), (True, [40, 2, 17, 33], reference_spectrum)]:
    def fit(X, l1=l1, variables=variables, reference=reference):
        idx = np.arange(X.shape[1]) if variables is None else np.array(variables)
        C = X if reference is None else reference[None, :]
        if l1:
            C = C / np.abs(C[:, idx]).sum(axis=1, keepdims=True)
        ref = np.median(C, axis=0)
        usable = idx[np.abs(ref[idx]) > np.sqrt(np.finfo(float).eps) * np.abs(ref[idx]).max()]
        return ref, usable

    def apply(st, Z):
        ref, usable = st
        return Z / np.median(Z[:, usable] / ref[usable], axis=1, keepdims=True)
    spec = {"step": "PQN", "InitialNormalization": "l1" if l1 else "none"}
    if variables is not None:
        spec["Variables"] = variables
    if reference is not None:
        spec["Reference"] = reference.tolist()
    step(f"PQN l1={l1} variables={'all' if variables is None else len(variables)} reference={reference is not None}",
         spec, fit, apply)

# ---------------------------------------------------------------- SubsetSNV, CenteredVectorNormalizer
mask = [bool((j // 6) % 2) for j in range(p)]
for variables in [None, list(range(10, 40)), mask, [59, 0, 31]]:
    idx = np.arange(p) if variables is None else (np.flatnonzero(variables) if isinstance(variables[0], bool) else np.array(variables))

    def snv(_, Z, idx=idx):
        sub = Z[:, idx]
        return (Z - sub.mean(axis=1, keepdims=True)) / sub.std(axis=1, ddof=1, keepdims=True)

    def cvn(_, Z, idx=idx):
        C = Z - Z[:, idx].mean(axis=1, keepdims=True)
        return C / np.linalg.norm(C[:, idx], axis=1, keepdims=True)
    tag = "all" if variables is None else ("mask" if isinstance(variables[0], bool) else f"{len(variables)} indices")
    for name, fn in [("SubsetSNV", snv), ("CenteredVectorNormalizer", cvn)]:
        spec = {"step": name}
        if variables is not None:
            spec["Variables"] = variables
        step(f"{name} {tag}", spec, lambda X: None, fn)

# ---------------------------------------------------------------- baselines
for start, end, units in [(None, None, None), (3, 3, "index"), (0, 59, "index"), (1050.0, 1080.0, None),
                          (1110.0, 1001.0, "axis")]:
    def fn(_, Z, start=start, end=end, units=units):
        if units == "index" or (units is None and start is None):
            a, b = (0, 1) if start is None else (start, end)
            idx = np.arange(a, b + 1)
        else:
            lo, hi = min(start, end), max(start, end)
            idx = np.flatnonzero((AXIS >= lo) & (AXIS <= hi))
        return Z - Z[:, idx].mean(axis=1, keepdims=True)
    spec = {"step": "ConstantBaseline"}
    if start is not None:
        spec |= {"Start": start, "End": end}
    if units:
        spec["PositionUnits"] = units
    step(f"ConstantBaseline {start}-{end} {units or 'auto'}", spec, lambda X: None, fn, uses_axis=True)

background = CAL.mean(axis=0)
for scale, start, end, units in [(False, None, None, None), (True, None, None, None), (True, 5, 25, "index"),
                                 (True, 10, -1, "index"), (True, 1020.0, 1090.0, None)]:
    def fn(_, Z, scale=scale, start=start, end=end, units=units):
        if not scale:
            return Z - background
        if units == "index":
            idx = np.arange(start, p if end == -1 else end)
        elif start is None:
            idx = np.arange(p)
        else:
            idx = np.flatnonzero((AXIS >= start) & (AXIS <= end))
        ref = background[idx]
        factor = Z[:, idx] @ ref / (ref @ ref)
        return Z - factor[:, None] * background[None, :]
    spec = {"step": "ReferenceBaseline", "Reference": background.tolist(), "ScaleReference": scale}
    if start is not None:
        spec |= {"Start": start, "End": end}
    if units:
        spec["PositionUnits"] = units
    step(f"ReferenceBaseline scale={scale} {start}-{end} {units or 'auto'}", spec, lambda X: None, fn, uses_axis=True)

# ---------------------------------------------------------------- normalizationReport
# The five test rows, a flat row (0.5: its mean is exact, so its spread is
# exactly 0 in any summation order) and a row with a NaN.
REPORT_X = np.vstack([TEST, np.full(p, 0.5), TEST[1]])
REPORT_X[6, 4] = np.nan


def divide_reason(d, y, lo, hi):
    """normalizationReport's reasons for a row it divides (addReason: in this
    order, joined by ", ")."""
    reasons = []
    if d == 0:
        reasons.append("zero divisor")
    if not np.isfinite(d):
        reasons.append("nonfinite divisor")
    if abs(d) < lo or abs(d) > hi:
        reasons.append("outside divisor limits")
    if not np.isfinite(y).all():
        reasons.append("nonfinite normalized output")
    return ", ".join(reasons)


def report_case(name, spec, divisor, raw=None, actions=None, Y=None, limits=None, bands=None, rows=None,
                chain=None, at=0, axes=None, rejected=None):
    """`chain`: the steps (default [spec]), `at`: the 0-based step reported;
    `axes`: {"fit": ..., "scans": ...}, each "beer" (the window's nm axis) or
    "index" (0..59, which counts as no axis); absent: no axis. `rejected`:
    the rows rejected for a NaN (default those of reportX with one)."""
    n = REPORT_X.shape[0]
    rejected = ~valid if rejected is None else rejected
    raw = divisor if raw is None else raw
    actions = actions or ["divide"] * n
    lo, hi = limits or (0, np.inf)
    review = [a != "divide" or not np.isfinite(d) or d == 0 or not (lo <= abs(d) <= hi) or not np.isfinite(y).all()
              for a, d, y in zip(actions, divisor, Y)]
    # Reasons of the rows divided or rejected for a NaN; the others' come from
    # the method (null: not compared).
    reasons = [divide_reason(d, y, lo, hi) if a == "divide" else None for a, d, y in zip(actions, divisor, Y)]
    reasons = ["nonfinite input" if rejected[i] else reasons[i] for i in range(n)]
    if rows is not None:
        reasons = [v if i in rows else None for i, v in enumerate(reasons)]
    case = {"name": name, "steps": chain or [spec], "divisor": r(divisor), "rawDivisor": r(raw),
            "action": actions, "needsReview": [bool(v) for v in review], "reason": reasons, "Y": r(Y)}
    if at:
        case["step"] = at
    if axes:
        case["axes"] = axes
    if rows is not None:
        case["rows"] = rows
    if limits:
        case["absDivisorLimits"] = [limits[0], None if np.isinf(limits[1]) else limits[1]]
    if bands is not None:
        case["bandSetIndices"] = bands
    reports.append(case)


reports = []
valid = ~np.isnan(REPORT_X).any(axis=1)
Xv = np.where(valid[:, None], REPORT_X, 0.0)


def finish(div, offset, raw=None, flat_policy=None, flat=None, unit=None):
    """Y and actions as normalizationReport defines them (rejected: NaN)."""
    div = np.asarray(div, float).copy()
    raw = div.copy() if raw is None else np.asarray(raw, float).copy()
    actions = []
    Y = (Xv - offset) / div[:, None]
    for i in range(len(div)):
        if not valid[i]:
            actions.append("reject")
        elif flat is not None and flat[i]:
            actions.append("reject" if flat_policy == "error" else "return zeros")
        elif unit is not None and unit[i]:
            actions.append("use unit divisor")
        else:
            actions.append("divide")
    for i, a in enumerate(actions):
        if a == "reject":
            Y[i] = np.nan
            div[i] = np.nan
            if not valid[i]:
                raw[i] = np.nan
        elif a == "return zeros":
            Y[i] = 0
            div[i] = np.nan
    return div, raw, actions, Y


with np.errstate(divide="ignore", invalid="ignore"):
    sd = Xv.std(axis=1)
    d, rw, a, Y = finish(sd, Xv.mean(axis=1, keepdims=True))
    report_case("SNV", {"step": "SNV"}, d, rw, a, Y)
    for L in [1, 2]:
        nrm = np.sum(np.abs(Xv) ** L, axis=1) ** (1 / L)
        d, rw, a, Y = finish(nrm, 0)
        report_case(f"VectorNormalizer L{L}", {"step": "VectorNormalizer", "LNorm": L}, d, rw, a, Y,
                    limits=(1.0, 50.0) if L == 1 else None)
    rng = Xv.max(axis=1) - Xv.min(axis=1)
    d, rw, a, Y = finish(rng, Xv.min(axis=1, keepdims=True))
    report_case("RangeNormalizer", {"step": "RangeNormalizer"}, d, rw, a, Y)
    idx = np.arange(10, 40)
    sub = Xv[:, idx].std(axis=1, ddof=1)
    flat = sub == 0
    for policy in ["error", "zero"]:
        d, rw, a, Y = finish(np.where(flat, 1, sub), Xv[:, idx].mean(axis=1, keepdims=True), raw=sub,
                             flat_policy=policy, flat=flat)
        report_case(f"SubsetSNV {policy}", {"step": "SubsetSNV", "Variables": idx.tolist(), "ZeroScale": policy},
                    d, rw, a, Y, bands=[idx.tolist()])
    C = Xv - Xv.mean(axis=1, keepdims=True)
    nrm = np.linalg.norm(C, axis=1)
    flat = nrm == 0
    d, rw, a, Y = finish(np.where(flat, 1, nrm), Xv.mean(axis=1, keepdims=True), raw=nrm, flat_policy="zero", flat=flat)
    report_case("CenteredVectorNormalizer zero", {"step": "CenteredVectorNormalizer", "ZeroScale": "zero"}, d, rw, a, Y)
    l1 = CAL / CAL.sum(axis=1, keepdims=True)
    ref = np.median(l1, axis=0)
    q = np.median(Xv / ref, axis=1)
    d, rw, a, Y = finish(q, 0)
    report_case("PQN", {"step": "PQN"}, d, rw, a, Y, limits=(1e-3, np.inf))
    offset = 0.03 * np.abs(CAL.mean(axis=1)).max()
    pd_ = np.sqrt(np.abs(Xv.mean(axis=1)) + offset)
    d, rw, a, Y = finish(pd_, 0)
    report_case("PoissonScaler samples", {"step": "PoissonScaler", "Dimension": "samples"}, d, rw, a, Y)
    d, rw, a, Y = finish(Xv[:, 30], 0)
    report_case("PeakNormalizer index 30", {"step": "PeakNormalizer", "Point": 30, "PositionUnits": "index"}, d, rw, a, Y,
                bands=[[30]])
    band = Xv[:, 10:31].mean(axis=1)
    d, rw, a, Y = finish(band, 0)
    report_case("BandNormalizer index 10-30", {"step": "BandNormalizer", "Start": 10, "End": 31,
                                               "PositionUnits": "index"}, d, rw, a, Y, bands=[list(range(10, 31))])
    mref = CAL.mean(axis=0)
    coef = np.array([np.linalg.lstsq(np.column_stack([mref, np.ones(p)]), row, rcond=None)[0] for row in Xv])
    d, rw, a, Y = finish(coef[:, 0], coef[:, 1:2])
    # The flat row's MSC slope is rounding noise (lstsq here, QR there): not compared.
    report_case("MSC", {"step": "MSC"}, d, rw, a, Y, rows=[0, 1, 2, 3, 4, 6])

    # A RangeSelector before a BandNormalizer with its own Axis (the cut
    # axis): the scans' axis is compared after the cut. The NaN of row 6
    # (variable 4, 1008 nm) is cut away, so that row is reported.
    cut = np.flatnonzero((AXIS >= 1050) & (AXIS <= 1100))
    Xc = REPORT_X[:, cut]
    band = (AXIS[cut] >= 1060) & (AXIS[cut] <= 1080)
    div = Xc[:, band].mean(axis=1)
    report_case("RangeSelector 1050-1100 nm + BandNormalizer(Axis) 1060-1080 nm", None, div, Y=Xc / div[:, None],
                chain=[{"step": "RangeSelector", "Start": 1050.0, "End": 1100.0, "PositionUnits": "axis"},
                       {"step": "BandNormalizer", "Start": 1060.0, "End": 1080.0, "PositionUnits": "axis",
                        "Axis": AXIS[cut].tolist()}],
                at=1, axes={"fit": "beer", "scans": "beer"}, rejected=np.zeros(len(div), bool), bands=[np.flatnonzero(band).tolist()])
    # A BandNormalizer with its own Axis, on scans given the index axis 0..59
    # (no axis): nothing to compare, as PATworks without Metadata.XAxis.
    band = (AXIS >= 1060) & (AXIS <= 1080)
    d, rw, a, Y = finish(Xv[:, band].mean(axis=1), 0)
    report_case("BandNormalizer(Axis) 1060-1080 nm on index-axis scans", None, d, rw, a, Y,
                chain=[{"step": "BandNormalizer", "Start": 1060.0, "End": 1080.0, "PositionUnits": "axis",
                        "Axis": AXIS.tolist()}],
                axes={"fit": "index", "scans": "index"}, bands=[np.flatnonzero(band).tolist()])

# ---------------------------------------------------------------- GroupCenter
groups = [["A", "B", "C", "D"][i % 4] for i in range(CAL.shape[0])]
test_groups = ["B", "D", "A", "C", "E"]
group_cases = []
for mode, pooled, unseen in [("within", False, "centroid"), ("within", True, "centroid"), ("centroid", False, "error"),
                             ("centroid", True, "error")]:
    names = np.unique(groups)
    means = np.array([CAL[np.array(groups) == g].mean(axis=0) for g in names])
    centroid = means.mean(axis=0)
    if pooled:
        resid = CAL - means[np.searchsorted(names, groups)]
        scale = np.sqrt((resid ** 2).sum(axis=0) / (CAL.shape[0] - len(names)))
    else:
        scale = np.ones(p)
    if mode == "centroid":
        offset = np.tile(centroid, (5, 1))
    else:
        offset = np.array([means[list(names).index(g)] if g in names else centroid for g in test_groups])
    group_cases.append({"name": f"GroupCenter {mode} pooled={pooled} unseen={unseen}",
                        "options": {"mode": mode, "pooledScale": pooled, "unseenGroup": unseen},
                        "groups": groups, "testGroups": test_groups, "expected": r((TEST - offset) / scale),
                        "groupMeans": r(means), "scale": r(scale)})

# ---------------------------------------------------------------- FittedImputer
gapped = CAL.copy()
rng = np.random.default_rng(20261218)
gapped[rng.random(gapped.shape) < 0.08] = np.nan
gapped[:, 0] = np.where(np.arange(40) % 3 == 0, np.nan, gapped[:, 0])
test_gapped = TEST.copy()
test_gapped[0, [0, 1, 2, 30, 31, 59]] = np.nan
test_gapped[1, 10:20] = np.nan
test_gapped[2, 1::2] = np.nan
test_gapped[3, :58] = np.nan
imputer_cases = []
for strategy in ["mean", "median", "constant"]:
    stats = {"mean": np.nanmean(gapped, axis=0), "median": np.nanmedian(gapped, axis=0),
             "constant": np.full(p, -1.5)}[strategy]
    out = np.where(np.isnan(test_gapped), stats, test_gapped)
    imputer_cases.append({"name": f"FittedImputer {strategy}", "options": {"strategy": strategy, "fillValue": -1.5},
                          "fit": r(gapped), "test": r(test_gapped), "statistics": r(stats), "expected": r(out)})
out = test_gapped.copy()
for i, row in enumerate(out):
    seen = ~np.isnan(row)
    out[i] = np.interp(AXIS, AXIS[seen], row[seen])   # constant beyond the ends
imputer_cases.append({"name": "FittedImputer interpolate on the axis", "options": {"strategy": "interpolate"},
                      "fit": r(gapped), "test": r(test_gapped), "axis": True, "expected": r(out)})

# ---------------------------------------------------------------- cross-validation
def nipals_pls1(X, y, count):
    """NIPALS PLS1 on centred data; coefficients for 1..count components."""
    mx, my = X.mean(axis=0), y.mean()
    E, f = X - mx, y - my
    W, P, q = [], [], []
    for _ in range(count):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        pk = E.T @ t / tt
        qk = f @ t / tt
        E = E - np.outer(t, pk)
        f = f - qk * t
        W.append(w), P.append(pk), q.append(qk)
    W, P, q = np.array(W).T, np.array(P).T, np.array(q)
    out = []
    for a in range(1, count + 1):
        B = W[:, :a] @ np.linalg.solve(P[:, :a].T @ W[:, :a], q[:a])
        out.append((B, my - mx @ B))
    return out


def cv_rmsecv(fit, apply, comps=5, folds=5):
    n = FULL.shape[0]
    fold = np.arange(n) % folds
    pred = np.zeros((comps, n))
    for k in range(folds):
        tr, te = fold != k, fold == k
        state = fit(FULL[tr])
        Xt, Xe = apply(state, FULL[tr]), apply(state, FULL[te])
        for a, (B, b0) in enumerate(nipals_pls1(Xt, FULL_Y[tr], comps)):
            pred[a, te] = Xe @ B + b0
    return np.sqrt(np.mean((pred - FULL_Y) ** 2, axis=1))


def minmax_fit(X):
    lo, hi = X.min(axis=0), X.max(axis=0)
    return lo, np.where(hi - lo < 10 * np.finfo(float).eps, 1, hi - lo)


def pqn_fit(X):
    ref = np.median(X / X.sum(axis=1, keepdims=True), axis=0)
    return ref


cv_cases = [
    {"name": "MinMaxScaler + PLS", "steps": [{"step": "MinMaxScaler"}],
     "rmsecv": cv_rmsecv(minmax_fit, lambda s, Z: (Z - s[0]) / s[1]).tolist()},
    {"name": "PQN + PLS", "steps": [{"step": "PQN"}],
     "rmsecv": cv_rmsecv(pqn_fit, lambda ref, Z: Z / np.median(Z / ref, axis=1, keepdims=True)).tolist()},
    {"name": "VastScaler mean / sample-std + PLS", "steps": [{"step": "VastScaler", "Center": "mean", "Scaling": "sample-std"}],
     "rmsecv": cv_rmsecv(lambda X: (X.mean(axis=0), X.std(axis=0, ddof=1)), lambda s, Z: (Z - s[0]) / s[1]).tolist()},
    {"name": "PoissonScaler + PLS", "steps": [{"step": "PoissonScaler"}],
     "rmsecv": cv_rmsecv(lambda X: np.sqrt(np.abs(X.mean(axis=0)) + 0.03 * np.abs(X.mean(axis=0)).max()),
                         lambda s, Z: Z / s).tolist()},
    {"name": "SubsetSNV (row-wise) + PLS", "steps": [{"step": "SubsetSNV", "Variables": list(range(100, 600))}],
     "rmsecv": cv_rmsecv(lambda X: None, lambda s, Z: (Z - Z[:, 100:600].mean(axis=1, keepdims=True))
                         / Z[:, 100:600].std(axis=1, ddof=1, keepdims=True)).tolist()},
]

out = {
    "generator": "tools/make_scalers_reference.py",
    "numpy": np.__version__,
    "data": {"file": "web/data/beer.json", "calibrationRows": "all 40", "testRows": [0, 1, 2, 3, 4],
             "columns": list(COLS), "note": "steps fit on calibration[:, 300:360], transform test[0:5, 300:360]"},
    "tolerance": "|port - reference| <= 1e-12 * max(1, |reference|) for transforms and divisors (the same "
                 "formulas, summed in another order: rounding of order p * eps); RMSECV: relative 1e-9 (NIPALS "
                 "here, PATworks' PLS in the port: two algorithms, agreeing to rounding of the deflations)",
    "steps": steps,
    "reportRows": "the five test rows, a flat row of 0.5 and test row 1 with variable 4 NaN (reportX)",
    "reportX": [[None if np.isnan(v) else float(v) for v in row] for row in REPORT_X],
    "reports": reports,
    "groupCenter": group_cases,
    "imputer": imputer_cases,
    "crossValidation": cv_cases,
}
target = ROOT / "crates/patworks-core/tests/fixtures/scalers_reference.json"
target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False) + "\n")
print(f"wrote {target.name}: {len(steps)} step, {len(reports)} report, {len(group_cases)} GroupCenter, "
      f"{len(imputer_cases)} imputer and {len(cv_cases)} cross-validation cases ({target.stat().st_size // 1024} kB)")

#!/usr/bin/env python3
"""NumPy reference for constant channels in scaled models and scalers, for
channels that a derivative or a baseline makes 0, and for flat spectra.

    python3 -I tools/make_constant_reference.py

The spectra are those of PATworks' ConstantChannelScalingTest (three varying
channels, evaluated by tools/extract_constant_fixtures.py) with channels that
repeat one value. The rule under test says that such a channel has scale 1
and no spread. A column of zeros has exactly that in any arithmetic, so here
every constant channel is subtracted before anything is computed: no mean is
rounded and nothing has to be detected. The models are the NumPy ones of the
other make_*_reference.py scripts (NIPALS PLS, kernel PLS as a Krylov
problem, LS-SVM by a dense solve, SIMCA and BatchMonitor by SVD, the
transfer map by pinv), which share no code with the port; PCR and MLR are
least squares on the SVD scores, written here.

Derivatives and baselines ("zeros"): SciPy's savgol_filter and CubicSpline
and the definitions of the others, with 0 written where the definition says
0. "beer" holds the errors of page chains with a linear baseline before
autoscaling, on the beer data, with the last channel exactly 0.

"flat": weighted MSC and EMSC by numpy.linalg.lstsq on the weighted channels;
spectra that the baseline terms describe completely, which have no slope,
and the same with a trace of the reference added, whose correction is the
reference itself; and L-norms of values whose powers leave the range of a
double, computed with decimal (60 digits).

"moved" adds to the constant channels of the new rows: a model that divides
by a rounding SD answers with another prediction there.

Writes crates/patworks-core/tests/fixtures/constant_reference.json, read by
crates/patworks-core/tests/constant_reference.rs and
tools/check_constant.mjs.
"""
import decimal
import importlib.util
import json
import pathlib

import numpy as np
from scipy.interpolate import CubicSpline
from scipy.signal import savgol_filter

HERE = pathlib.Path(__file__).resolve().parent
FIXTURES = HERE.parent / "crates/patworks-core/tests/fixtures"


def module(name):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


regressors = module("make_regressors_reference")
classifiers = module("make_classifiers_reference")
monitoring = module("make_monitoring_reference")
transfer = module("make_transfer_reference")

patworks = json.loads((FIXTURES / "constant_patworks.json").read_text())
data = patworks["data"]
X, y, Xnew, dead = (np.array(data[k]) for k in ("X", "y", "Xnew", "dead"))
n, p = X.shape
MOVED = 1e-9


def zeros(A, count=len(dead), add=0.0):
    """A with its constant channels, each less its value."""
    return np.hstack([A, np.full((len(A), count), add)])


def sd(A):
    s = A.std(0, ddof=1)
    return np.where(s == 0, 1.0, s)


# ------------------------------------------------------------------ regression

def pcr(A, y, B, count, scale):
    """Least squares on the scores of the first `count` right singular vectors."""
    m, s = A.mean(0), sd(A) if scale else np.ones(A.shape[1])
    Z = (A - m) / s
    V = np.linalg.svd(Z, full_matrices=False)[2][:count].T
    g = np.linalg.lstsq(Z @ V, y - y.mean(), rcond=None)[0]
    return ((B - m) / s) @ V @ g + y.mean()


def pls(A, y, B, count, scale):
    s = sd(A) if scale else np.ones(A.shape[1])
    return regressors.pls1(A / s, y, count)["predict"](B / s)


def mlr(A, y, B, scale):
    s = sd(A) if scale else np.ones(A.shape[1])
    design = np.column_stack([np.ones(len(A)), A / s])
    return np.column_stack([np.ones(len(B)), B / s]) @ np.linalg.lstsq(design, y, rcond=None)[0]


def knn(A, y, B, k):
    D, _ = classifiers.knn_distances(A, B, True, "euclidean", 0.0)
    return np.array([y[np.argsort(row, kind="stable")[:k]].mean() for row in D])


MODELS = {
    "pls": ({"components": 2, "scale": True}, lambda A, B: pls(A, y, B, 2, True)),
    "pcr": ({"components": 2, "scale": True}, lambda A, B: pcr(A, y, B, 2, True)),
    "pcr3": ({"components": 3, "scale": True}, lambda A, B: pcr(A, y, B, 3, True)),
    "pcrUnscaled": ({"components": 2, "scale": False}, lambda A, B: pcr(A, y, B, 2, False)),
    "mlr": ({"scale": False}, lambda A, B: mlr(A, y, B, False)),
    "mlrScaled": ({"scale": True}, lambda A, B: mlr(A, y, B, True)),
    "lssvm": ({"gamma": 10, "kernel": "rbf", "scale": True}, lambda A, B: regressors.lssvm(A, y, B, 10, "rbf", scale_x=True)[0]),
    "kernelPls": ({"components": 2, "kernel": "rbf", "scale": True}, lambda A, B: regressors.kernel_pls(A, y, B, 2, "rbf", scale_x=True)[0]),
    "locallyWeightedPls": ({"components": 2, "numNeighbors": 15, "distanceSpace": "x", "scale": True},
                           lambda A, B: regressors.lw_pls_branch(A, y, B, 2, 15, 1.0, "x", False, True)[0]),
    "knnRegression": ({"neighbors": 5, "scale": True}, lambda A, B: knn(A, y, B, 5)),
}
regression = {}
for name, (options, predict) in MODELS.items():
    A = zeros(X)
    regression[name] = {"options": options, "predictions": predict(A, zeros(Xnew)).tolist(),
                        "moved": predict(A, zeros(Xnew, add=MOVED)).tolist()}

# Venetian folds, 5: the scaled model is learned again on each training part.
folds = np.arange(n) % 5
for name, predict, count in (("pls", pls, 2), ("pcr", pcr, 2), ("pcr3", pcr, 3)):
    held = np.empty(n)
    for k in range(5):
        out = folds == k
        held[out] = predict(zeros(X[~out]), y[~out], zeros(X[out]), count, True)
    regression[name]["rmsecv"] = float(np.sqrt(np.mean((held - y) ** 2)))

# ------------------------------------------------------------------ SIMCA, one class

A = zeros(X)
_, models = classifiers.simca_fit(A, ["a"] * n, 2, True, 0.95)
simca = {"options": {"components": 2, "scale": True, "confidence": 0.95}, "qLimit": models[0]["qlim"], "t2Limit": models[0]["t2lim"],
         "scale": models[0]["sd"].tolist(), "eigenvalues": models[0]["eig"][:p].tolist()}
for name, add in (("own", 0.0), ("moved", MOVED)):
    q, t2, *_ = classifiers.simca_apply(["a"], models, zeros(X, add=add), "both")
    simca[name] = {"q": q[:, 0].tolist(), "t2": t2[:, 0].tolist()}

# ------------------------------------------------------------------ BatchMonitor

t = np.arange(1.0, 101)
M = np.column_stack([np.sin(t), np.cos(1.7 * t), np.sin(2.3 * t) + 0.1 * t])
batches = {"own": zeros(M[:5]), "moved": zeros(M[:5], add=1e-6)}
monitor = {"X": M.tolist(), "batchRows": 5, "moved": 1e-6}
for method in ("crossvalidated", "resubstitution"):
    result = monitoring.batch_monitor(zeros(M), batches, components=2, confidence=0.95, method=method)
    monitor[method] = {"referenceScale": result["referenceScale"].tolist(), "qLimit": result["qLimit"], "t2Limit": result["t2Limit"],
                       "q": {k: b["q"].tolist() for k, b in result["batches"].items()},
                       "t2": {k: b["t2"].tolist() for k, b in result["batches"].items()}}

# ------------------------------------------------------------------ SBC and SpectralSpaceTransform

analyte = np.concatenate([[1.0, -2.0, 0.5], np.full(len(dead), 0.25)])
b, _ = regressors.sbc(zeros(X), analyte, k=2, scale_x=True)
# The offset is -mean @ b, with the means of the channels as they are.
b0 = -np.concatenate([X.mean(0), dead]) @ b
sbc = {"options": {"analyteSpectrum": analyte.tolist(), "numNoiseComponents": 2, "scale": True},
       "coef": b.tolist(), "intercept": float(b0)}
SOURCE_DEAD = 1.7 * dead
mapped = transfer.sst(zeros(X), zeros(1.1 * X), 1, True, True)
back = np.concatenate([np.zeros(p), SOURCE_DEAD])
sst = {"components": 1, "sourceFactor": 1.1, "sourceDeadFactor": 1.7,
       "mapped": (mapped(zeros(Xnew)) + back).tolist(), "moved": (mapped(zeros(Xnew, add=MOVED)) + back).tolist()}

# ------------------------------------------------------------------ scalers
# center and scale of every column; a constant channel: its own value (where
# the step centres) and 1.

ones = np.ones(len(dead))
spread, mean, population = X.std(0, ddof=1), X.mean(0), X.std(0)
centre = np.concatenate([mean, dead])
none = np.zeros(p + len(dead))
iqr = np.quantile(X, 0.75, axis=0) - np.quantile(X, 0.25, axis=0)


def scaler(spec, center, scale):
    return {"spec": spec, "center": center.tolist(), "scale": np.asarray(scale).tolist()}


scalers = [
    scaler({"step": "VastScaler", "Center": "mean", "Scaling": "sample-std"}, centre, np.concatenate([spread, ones])),
    scaler({"step": "VastScaler", "Center": "mean", "Scaling": "iqr"}, centre, np.concatenate([iqr, ones])),
    scaler({"step": "VastScaler", "Center": "mean", "Scaling": "vast"}, centre, np.concatenate([spread ** 2 / mean, ones])),
    scaler({"step": "VastScaler", "Center": "none", "Scaling": "level"}, none, np.concatenate([mean, dead])),
    scaler({"step": "ParetoScaler"}, centre, np.concatenate([population ** 0.5, ones])),
    scaler({"step": "ParetoScaler", "P": 0.1}, centre, np.concatenate([population ** 0.1, ones])),
    scaler({"step": "ParetoScaler", "P": 0}, centre, np.concatenate([population ** 0.0, ones])),
    scaler({"step": "BlockScaler", "VariableGroups": [1] * p + [2] * len(dead)}, centre,
           np.concatenate([np.full(p, np.sqrt((spread ** 2).sum())), ones])),
    # A block of one varying and all constant channels has the variance of the varying one.
    scaler({"step": "BlockScaler", "VariableGroups": [1, 2, 2] + [1] * len(dead)}, centre,
           np.concatenate([[spread[0]], np.full(2, np.sqrt((spread[1:] ** 2).sum())), np.full(len(dead), spread[0])])),
    scaler({"step": "StandardScaler"}, centre, np.concatenate([population, ones])),
]
# FeatureModeScaler of a 2 x (2 + 17) array along its second mode: a level is
# two channels; the last 17 repeat one constant value in both.
pairs = np.column_stack([X[:, 0], X[:, 1], X[:, 2], X[:, 0] + 2])
levels = [np.concatenate([pairs[:, 0], pairs[:, 1]]).std(ddof=1), np.concatenate([pairs[:, 2], pairs[:, 3]]).std(ddof=1)]
feature_mode = {"spec": {"step": "FeatureModeScaler", "FeatureShape": [2, 2 + len(dead)], "Mode": 2, "Scaling": "sample-std", "Center": "none"},
                "X": np.hstack([pairs, np.tile(np.repeat(dead, 2), (n, 1))]).tolist(), "scale": np.concatenate([levels, ones]).tolist()}
# GroupCenter: two groups, each at its own level of every constant channel.
groups = 1 + np.arange(1, n + 1) % 2
residual = np.vstack([X[groups == g] - X[groups == g].mean(0) for g in (1, 2)])
group_center = {"groups": groups.tolist(), "groupMeans": [np.concatenate([X[groups == g].mean(0), g * dead]).tolist() for g in (1, 2)],
                "scale": np.concatenate([np.sqrt((residual ** 2).sum(0) / (n - 2)), ones]).tolist()}

# ------------------------------------------------------------------ zeros by definition

PAD = {"nearest": "edge", "mirror": "reflect", "reflect": "symmetric", "wrap": "wrap"}


def filtered(A, spec):
    """The derivative steps of the fixture, row by row, from their definitions."""
    window, mode = spec.get("Window"), spec.get("PaddingMode", "nearest")
    if spec["step"] == "SavGol":
        return savgol_filter(A, window, spec["PolyOrder"], deriv=spec["Derivative"], mode=mode, axis=1)
    if spec["step"] == "SIMCADerivative":
        # The slope of the least-squares parabola over the window: sum t x / sum t^2.
        t = np.arange(window) - window // 2
        return np.lib.stride_tricks.sliding_window_view(A, window, axis=1) @ (t / (t @ t))
    # Norris-Williams: a moving mean, then the difference across the gap over its size.
    gap, ones = spec["GapSize"], np.full(window, 1 / window)
    difference = np.zeros(gap)
    if spec.get("Derivative", 1) == 1:
        difference[[0, -1]] = 1 / gap, -1 / gap
    else:
        difference[[0, gap // 2, -1]] = 1 / gap, -2 / gap, 1 / gap
    kernel = np.convolve(ones, difference)
    left = (len(kernel) - 1) // 2
    padded = np.pad(A, ((0, 0), (left, len(kernel) - 1 - left)), mode=PAD[mode])
    return np.array([np.convolve(row, kernel, "valid") for row in padded])


def corrected(A, spec):
    """The baseline steps of the fixture."""
    m = A.shape[1]
    at = np.arange(m)
    if spec["step"] == "LinearBaseline":
        return A - (A[:, :1] + (A[:, -1:] - A[:, :1]) * at / (m - 1))
    if spec["step"] == "SplineBaseline":
        anchors = spec["Indices"]
        return A - CubicSpline(anchors, A[:, anchors], axis=1, bc_type="not-a-knot")(at)
    # SNIP on the log-log-square-root scale, widths 1 to 40 (its default) as far as they fit.
    start = np.log(np.log(np.sqrt(A + 1) + 1) + 1)
    v = start.copy()
    for w in range(1, min(40, (m - 1) // 2) + 1):
        v[:, w:m - w] = np.minimum(v[:, w:m - w], (v[:, :m - 2 * w] + v[:, 2 * w:]) / 2)
    back = (np.exp(np.exp(v) - 1) - 1) ** 2 - 1
    return np.where(v == start, 0, A - np.minimum(back, A))


zero = patworks["zeros"]
exact = []
for case, spec, columns in [("mirrored", s, zero["mirrored"]["ends"]) for s in zero["mirrored"]["steps"]] + [
        ("mirrored", zero["mirrored"]["even"], zero["mirrored"]["evenEnds"])] + [("constants", s, []) for s in zero["constants"]["steps"]] + [
        ("baselines", s["step"], s["zeros"]) for s in zero["baselines"]["steps"]]:
    A = np.array(zero[case]["X"])
    Z = (corrected if case == "baselines" else filtered)(A, spec)
    Z[:, columns] = 0
    if case == "constants":
        Z[zero[case]["rows"]] = 0
    # The rows of constants in full; of the others the first six.
    exact.append({"case": case, "step": spec, "expected": Z[:6].tolist()})

study = json.loads((HERE.parent / "web/data/beer.json").read_text())
Xc, Xt = (np.array(study[s]["X"], float) for s in ("calibration", "test"))
yc, yt = (np.array(study[s]["y"], float) for s in ("calibration", "test"))


def linear(A):
    Z = corrected(A, {"step": "LinearBaseline"})
    Z[:, [0, -1]] = 0
    return Z


def vector(A):
    return A / np.sqrt((A ** 2).sum(1, keepdims=True))


beer = []
venetian = np.arange(len(yc)) % 5
for chain, prepare in (("linear>autoscale", linear), ("linear>vector(2)>autoscale", lambda A: vector(linear(A)))):
    A, B = prepare(Xc), prepare(Xt)
    for name, predict, count in (("pls", pls, 3), ("pls", pls, 5), ("pcr", pcr, 5)):
        held = np.empty(len(yc))
        for k in range(5):
            held[venetian == k] = predict(A[venetian != k], yc[venetian != k], A[venetian == k], count, True)
        rms = [float(np.sqrt(np.mean(e ** 2))) for e in (predict(A, yc, B, count, True) - yt, held - yc)]
        beer.append({"chain": chain, "model": name, "components": count, "rmsep": rms[0], "rmsecv": rms[1]})

# ------------------------------------------------------------------ flat spectra


def scatter(A, reference, weights, order):
    """MSC (order 0) or EMSC: the polynomial and the reference on the weighted channels."""
    grid = np.linspace(-1, 1, A.shape[1])
    design = np.column_stack([grid ** k for k in range(order + 1)] + [reference])
    used = weights != 0
    W = weights[used, None]
    b = np.linalg.lstsq(design[used] * W, (A[:, used] * weights[used]).T, rcond=None)[0].T
    return (A - b[:, :-1] @ design[:, :-1].T) / b[:, -1:]


case = patworks["flat"]["scatter"]
A = np.array(case["X"])
corrections = [{"step": s, "expected": scatter(A, A.mean(0), np.array(s["Weights"]), 0 if s["step"] == "MSC" else 2).tolist()}
               for s in case["steps"]]
grid = np.linspace(-1, 1, A.shape[1])
reference = A[0] / 100
described = np.column_stack([1.3 + 0 * grid, 2 + 0.5 * grid, 3 - grid + 0.7 * grid ** 2, 250 * (1 + grid ** 2)]).T
# Exact zero slope against a reference of its own: MSC sees only the constant term.
even, odd = 1 + grid ** 2, grid + 0.0
trace = 1e-4
pure = {"reference": reference.tolist(), "X": described.tolist(), "trace": trace, "almost": (described + trace * reference).tolist(),
        "even": even.tolist(), "odd": (3 + odd).tolist()}

decimal.getcontext().prec = 60


def normalised(row, order):
    exact = [decimal.Decimal(v) for v in row]
    norm = sum(abs(v) ** order for v in exact) ** (decimal.Decimal(1) / order)
    return [float(v / norm) for v in exact], float(norm)


norms = []
for order, rows in ((1, [[1e308, 1.5e308, 2e307], [1.0, -2.0, 5.0]]), (2, [[3e200, -4e200, 1e199], [3e-170, 4e-170, 0.0], [3.0, 4.0, 12.0]]),
                    (50, [[5000.0, 4990.0, 12.0], [1e-7, 9e-8, -1e-7], [0.5, 1.0, 1.01]])):
    pairs = [normalised(row, order) for row in rows]
    norms.append({"lNorm": order, "X": rows, "expected": [e for e, _ in pairs], "divisors": [d if np.isfinite(d) else None for _, d in pairs]})

out = {
    "_comment": "Generated by tools/make_constant_reference.py (NumPy); do not edit.",
    "moved": MOVED, "regression": regression, "simca": simca, "monitor": monitor, "sbc": sbc, "sst": sst,
    "scalers": scalers, "featureMode": feature_mode, "groupCenter": group_center, "zeros": exact, "beer": beer,
    "flat": {"scatter": corrections, "described": pure, "norms": norms},
}
target = FIXTURES / "constant_reference.json"
target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False) + "\n")
print(f"wrote {target}")

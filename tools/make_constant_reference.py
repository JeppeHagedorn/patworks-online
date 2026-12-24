#!/usr/bin/env python3
"""NumPy reference for constant channels in scaled models and scalers.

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

"moved" adds to the constant channels of the new rows: a model that divides
by a rounding SD answers with another prediction there.

Writes crates/patworks-core/tests/fixtures/constant_reference.json, read by
crates/patworks-core/tests/constant_reference.rs and
tools/check_constant.mjs.
"""
import importlib.util
import json
import pathlib

import numpy as np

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

data = json.loads((FIXTURES / "constant_patworks.json").read_text())["data"]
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

out = {
    "_comment": "Generated by tools/make_constant_reference.py (NumPy); do not edit.",
    "moved": MOVED, "regression": regression, "simca": simca, "monitor": monitor, "sbc": sbc, "sst": sst,
    "scalers": scalers, "featureMode": feature_mode, "groupCenter": group_center,
}
target = FIXTURES / "constant_reference.json"
target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False) + "\n")
print(f"wrote {target}")

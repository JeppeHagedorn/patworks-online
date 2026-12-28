#!/usr/bin/env python3
"""An independent reference (NumPy, SciPy) for the models of several responses
that combine or correct others, or take the responses as concentrations.

    python3 -I tools/make_wrapped_responses_reference.py

Reads the made-up spectra and responses of responses_reference.json (26
calibration and 9 test rows, three responses whose sizes differ by five
decades) and writes wrapped_responses_reference.json beside it, read by
tools/check_wrapped_responses.mjs. Written from the definitions, sharing no
route with the engine; its PLS deflates the spectra by every score and takes
the first left singular vector of E'F as weights.

- CLS: the spectra of the components K = pinv(C) X, where C are the three
  responses; by least squares the concentrations X pinv(K), and by "cnnls" the
  nonnegative ones of SciPy's nnls, a spectrum at a time. PACLS: beside K the
  two leading right singular vectors of X - C K. Predictions of the test rows,
  and for CLS those of a cross-validation in five folds.
- predictionEnsemble: the mean squared errors over all responses together of the
  held-out predictions of three members (SNV and PLS with 3 components, PLS with
  2, CLS by least squares) in three given folds, the weights in proportion to
  their inverses, the weighted mean and the median of the test rows.
- splitConformal around a PLS with 3 components, fitted on the first 14 rows and
  calibrated on the other 12: for each response the 11th smallest absolute
  error (coverage 0.8: the 13 x 0.8 rounded up), and jointly the 11th smallest
  of the largest error of a row in standard deviations of the 14 rows.
- biasCorrected: the line of prediction on reference for each response, by the
  first five test rows moved to (value + shift) x factor, or its mean
  difference alone; the other test rows corrected; the RMSE before and after.
- multiBlockRegressor: the first 20 channels autoscaled and the other 14
  centred, each block divided by the square root of its summed variances, and a
  PLS with 4 components of both.
- bootstrapPLS: the rows drawn as make_uncertainty_reference.py draws them
  (its draws, intervals, bands and matching of components are used), the PLS
  refitted on each draw, autoscaled in one case; the VIP of each response with
  its own q_a^2 t_a't_a as weights; the predictions of the rows left out and the
  jackknife+-after-bootstrap limits of the test rows, a response at a time. For
  the wild bootstrap one multiplier for all residuals of a row. Every third
  channel is kept.
"""
import json
import pathlib
import sys

import numpy as np
from scipy.optimize import nnls

TOOLS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
import make_uncertainty_reference as U  # noqa: E402

HERE = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures"


def rows(M):
    return np.asarray(M, float).ravel().tolist()


def library(X, C):
    return np.linalg.pinv(C) @ X


def least_squares(X, K):
    return X @ np.linalg.pinv(K)


def nonnegative(X, K):
    # Every row of K at size 1, or the solver's tolerance would meet five decades.
    size = np.linalg.norm(K, axis=1)
    return np.array([nnls((K / size[:, None]).T, x)[0] for x in X]) / size


def mixtures(X, Y, XT):
    K = library(X, Y)
    shapes = np.linalg.svd(X - Y @ K, full_matrices=False)[2][:2]
    folds = np.arange(len(X)) % 5
    held = np.empty_like(Y)
    for k in range(5):
        held[folds == k] = least_squares(X[folds == k], library(X[folds != k], Y[folds != k]))
    return {
        "spectra": rows(K),
        "ls": rows(least_squares(XT, K)),
        "cnnls": rows(nonnegative(XT, K)),
        "pacls": rows(least_squares(XT, np.vstack([K, shapes]))[:, :3]),
        "heldOut": rows(held),
        "rmsePerResponse": rows(np.sqrt(((held - Y) ** 2).mean(0))),
        "rmsecPerResponse": rows(np.sqrt(((least_squares(X, K) - Y) ** 2).mean(0))),
    }


def snv(X):
    return (X - X.mean(1, keepdims=True)) / X.std(1, ddof=1, keepdims=True)


class PLS2:
    """Wold's PLS of several responses, centred, or autoscaled."""

    def __init__(self, X, Y, components, scale=False):
        self.x, self.y = X.mean(0), Y.mean(0)
        sizes = [M.std(0, ddof=1) if scale else np.ones(M.shape[1]) for M in (X, Y)]
        E, F = (X - self.x) / sizes[0], (Y - self.y) / sizes[1]
        W, P, Q, T = [], [], [], []
        for _ in range(components):
            w = np.linalg.svd(E.T @ F, full_matrices=False)[0][:, 0]
            t = E @ w
            p, c = E.T @ t / (t @ t), F.T @ t / (t @ t)
            E, F = E - np.outer(t, p), F - np.outer(t, c)
            W, P, Q, T = W + [w], P + [p], Q + [c], T + [t]
        self.W, self.P, self.Q, self.T = W, P, Q, T = [np.array(M).T for M in (W, P, Q, T)]
        self.B = W @ np.linalg.solve(P.T @ W, Q.T) / sizes[0][:, None] * sizes[1]

    def __call__(self, X):
        return (X - self.x) @ self.B + self.y


# The folds that predictionEnsemble() draws for 26 rows (the check sees that they are these).
WEIGHT_FOLDS = np.array([0, 0, 1, 0, 1, 1, 1, 2, 2, 0, 1, 2, 1, 2, 0, 2, 0, 1, 2, 2, 2, 0, 0, 1, 1, 0])


def ensemble(X, Y, XT):
    members = [
        lambda A, B, C: PLS2(snv(A), B, 3)(snv(C)),
        lambda A, B, C: PLS2(A, B, 2)(C),
        lambda A, B, C: least_squares(C, library(A, B)),
    ]
    errors = []
    for member in members:
        held = np.empty_like(Y)
        for k in range(3):
            out = WEIGHT_FOLDS == k
            held[out] = member(X[~out], Y[~out], X[out])
        errors.append(((held - Y) ** 2).mean())
    weights = 1 / np.array(errors)
    weights /= weights.sum()
    each = np.array([member(X, Y, XT) for member in members])
    return {
        "foldIds": WEIGHT_FOLDS.tolist(),
        "cvErrors": errors,
        "weights": rows(weights),
        "mean": rows(np.tensordot(weights, each, 1)),
        "median": rows(np.median(each, 0)),
    }


def conformal(X, Y, XT):
    model = PLS2(X[:14], Y[:14], 3)
    errors = np.abs(Y[14:] - model(X[14:]))
    sd = Y[:14].std(0, ddof=1)
    return {
        "predictions": rows(model(XT)),
        "scores": rows(np.sort(errors, 0)),
        "marginal": rows(np.sort(errors, 0)[10]),
        "jointQuantile": float(np.sort((errors / sd).max(1))[10]),
        "joint": rows(np.sort((errors / sd).max(1))[10] * sd),
    }


def bias(X, Y, XT, YT):
    raw = PLS2(X, Y, 4)(XT)
    shift, factor = np.array([0.4, -0.02, 90.0]), np.array([1.2, 0.9, 1.1])
    reference = (YT[:5] + shift) * factor
    out = {"reference": rows(reference)}
    for name in ("slope", "bias"):
        if name == "slope":
            slope, intercept = np.array([np.polyfit(reference[:, j], raw[:5, j], 1) for j in range(3)]).T
        else:
            slope, intercept = np.ones(3), (raw[:5] - reference).mean(0)
        corrected = (raw - intercept) / slope
        out[name] = {
            "intercept": rows(intercept),
            "slope": rows(slope),
            "corrected": rows(corrected[5:]),
            "before": rows(np.sqrt(((raw[:5] - reference) ** 2).mean(0))),
            "after": rows(np.sqrt(((corrected[:5] - reference) ** 2).mean(0))),
        }
    return out


def blocks(X, Y, XT):
    left, right = X[:, :20], X[:, 20:]
    m, s = left.mean(0), left.std(0)  # StandardScaler.m divides by n
    first, second = (left - m) / s, right - right.mean(0)
    sizes = [np.sqrt(block.var(0, ddof=1).sum()) for block in (first, second)]
    model = PLS2(np.hstack([first / sizes[0], second / sizes[1]]), Y, 4)
    new = np.hstack([(XT[:, :20] - m) / s / sizes[0], (XT[:, 20:] - right.mean(0)) / sizes[1]])
    return {"scale": sizes, "predictions": rows(model(new))}


def bootstrap(X, Y, XT, A, draws, seed, method, resample, confidence, scale=False, groups=None):
    (n, p), q = X.shape, Y.shape[1]

    def values(model, reference=None, at=None):
        explained = model.Q**2 * (model.T**2).sum(0)  # responses x components
        vip = np.sqrt(p * (model.W**2 @ explained.T) / explained.sum(1))
        turn = np.eye(A)
        if reference is not None:
            turn = U.alignment_matrix(reference.P, model.P)
        return {"reg": model.B, "vip": vip, "loadings": model.P @ turn, "weights": model.W @ turn}

    full = PLS2(X, Y, A, scale)
    original = values(full)
    at, wild = U.draws_for(n, draws, seed, resample, groups)
    boot = {key: [] for key in original}
    oob, new = np.full((n, q, draws), np.nan), np.full((len(XT), q, draws), np.nan)
    for b, i in enumerate(at):
        model = PLS2(X[i], full(X) + wild[b][:, None] * (Y - full(X)) if wild else Y[i], A, scale)
        for key, v in values(model, full).items():
            boot[key].append(v)
        out = np.setdiff1d(np.arange(n), i)
        if len(out):
            oob[out, :, b], new[:, :, b] = model(X[out]), model(XT)
    jack = None
    if method == "bca":
        fits = [values(PLS2(np.delete(X, i, 0), np.delete(Y, i, 0), A, scale), full) for i in range(n)]
        jack = {key: np.array([fit[key] for fit in fits]) for key in original}
    result = {
        "components": A, "scale": scale, "groups": groups,
        "options": {"numBootstraps": draws, "seed": seed, "method": method, "resample": resample, "confidence": confidence},
        "firstResample": at[0].tolist(),
    }
    for key, v in original.items():
        block = U.summarize(v, np.array(boot[key]), jack and jack[key], confidence, method)
        result[key] = {name: rows(m if name == "simultaneousCriticalValue" else m[::3]) for name, m in block.items()}
    if wild:
        return result
    mean, median = np.nanmean(oob, 2), np.nanmedian(oob, 2)
    error = np.sqrt(((Y - mean) ** 2).mean(0))
    result["oob"] = {"counts": np.isfinite(oob[:, 0]).sum(1).tolist(), "mean": rows(mean), "median": rows(median), "rmsePerResponse": rows(error)}
    lower, upper = np.empty((len(XT), q)), np.empty((len(XT), q))
    k = int(np.floor((1 - confidence) * (n + 1) + 1e-9))
    for j in range(q):
        without = np.array([np.median(new[:, j, np.isfinite(oob[i, j])], 1) for i in range(n)]).T
        off = np.abs(Y[:, j] - median[:, j])
        lower[:, j] = np.sort(without - off, 1)[:, k - 1]
        upper[:, j] = np.sort(without + off, 1)[:, n - k]
    result["query"] = {"nominal": rows(full(XT)), "lower": rows(lower), "upper": rows(upper)}
    return result


def main():
    given = json.loads((HERE / "responses_reference.json").read_text(encoding="utf-8"))
    p, q = given["channels"], len(given["responseNames"])
    X, XT = (np.reshape(given[key], (-1, p)) for key in ("X", "XTest"))
    Y, YT = (np.reshape(given[key], (-1, q)) for key in ("Y", "YTest"))
    out = {
        "description": "What the models of several responses around or beside pls() give for the data of responses_reference.json (see the generator's docstring).",
        "generator": "tools/make_wrapped_responses_reference.py",
        "tolerance": 1e-10,  # the spectra of the components have a condition number of 6e4, times rounding 1e-11
        "mixtures": mixtures(X, Y, XT),
        "ensemble": ensemble(X, Y, XT),
        "conformal": conformal(X, Y, XT),
        "bias": bias(X, Y, XT, YT),
        "blocks": blocks(X, Y, XT),
        "bootstrap": {
            "percentile": bootstrap(X, Y, XT, 3, 60, 11, "percentile", "samples", 0.9),
            "autoscaled, bca": bootstrap(X, Y, XT, 2, 50, 3, "bca", "samples", 0.9, scale=True),
            "wild, whole groups": bootstrap(X, Y, XT, 2, 50, 7, "bc", "wild-mammen", 0.95, groups=[f"g{i // 2:02d}" for i in range(len(X))]),
        },
    }
    (HERE / "wrapped_responses_reference.json").write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print("wrote wrapped_responses_reference.json: " + ", ".join(key for key in out if isinstance(out[key], dict)))


if __name__ == "__main__":
    main()

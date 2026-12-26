#!/usr/bin/env python3
"""Independent reference for the regressors of the family `regression`.

    python3 -I tools/make_regression_reference.py      (under a minute)

Writes crates/patworks-core/tests/fixtures/regression_reference.json, read by
crates/patworks-core/tests/regression.rs and tools/check_regression.mjs.
Nothing here shares code with the Rust port: it is written from the textbook
(Rasmussen and Williams 2006) and from what the help text of PATworks fixes
(standardised variables and response, the starting values, the bounds).

GaussianProcess
  fixed    predictions, their SD and the log marginal likelihood for given
           kernel settings, by a dense inverse and a determinant in 40-digit
           arithmetic (mpmath) on small data, and by eigenvalues in NumPy's
           doubles on beer. Where scikit-learn is there, its
           GaussianProcessRegressor must agree too, or this script stops.
  gradient of the negative log marginal likelihood by central differences with
           a step of 1e-15 in 60-digit arithmetic: exact to all the digits kept.
  search   scipy.optimize (L-BFGS-B, then BFGS without bounds where it ends
           inside them) from the same starts, which NumPy's RandomState draws
           as the port does.
  beer     web/data/beer.json: 40 calibration and 20 test rows, 926 variables;
           `scores` are the first four principal components after SNV.
"""
import json
import pathlib

import mpmath as mp
import numpy as np
import scipy.optimize

ROOT = pathlib.Path(__file__).resolve().parent.parent
KERNELS = ["squaredexponential", "matern32", "matern52"]


def smooth(n, seed):
    """The formula of smoothData() in PATworks' GaussianProcessTest, with NumPy's draws."""
    draw = np.random.RandomState(seed)
    x = 2 * draw.random_sample((n, 2)) - 1
    return x, np.sin(2 * x[:, 0]) + 0.5 * x[:, 1] ** 2 + 0.05 * draw.standard_normal(n)


def beer():
    study = json.loads((ROOT / "web/data/beer.json").read_text())
    return [np.array(study[role][name]) for role in ("calibration", "test") for name in ("X", "y")]


def beer_scores():
    X, y, Xt, yt = beer()
    snv = lambda A: (A - A.mean(1, keepdims=True)) / A.std(1, ddof=1, keepdims=True)
    A, B = snv(X), snv(Xt)
    mean = A.mean(0)
    vectors = np.linalg.svd(A - mean, full_matrices=False)[2][:4]
    return (A - mean) @ vectors.T, y, (B - mean) @ vectors.T, yt


# ---------------------------------------------------------- GaussianProcess


def correlation(kind, r, exp=np.exp, sqrt=np.sqrt):
    """Rasmussen and Williams (2006), equations 4.9 and 4.17, at the scaled distance r."""
    if kind == "squaredexponential":
        return exp(-r * r / 2)
    if kind == "matern32":
        return (1 + sqrt(3) * r) * exp(-sqrt(3) * r)
    return (1 + sqrt(5) * r + 5 * r * r / 3) * exp(-sqrt(5) * r)


def covariance(kind, A, B, length):
    A, B = A / length, B / length
    return correlation(kind, np.sqrt(((A[:, None, :] - B[None, :, :]) ** 2).sum(2)))


def exact_likelihood(kind, X, z, theta):
    """-log p(z) in mpmath, by the inverse and the determinant of the covariance."""
    n, p = X.shape
    *length, signal, noise = [mp.exp(t) for t in theta]
    length = length if len(length) > 1 else length * p
    K = mp.matrix(n, n)
    for i in range(n):
        for j in range(n):
            r = mp.sqrt(mp.fsum(((mp.mpf(X[i, d]) - mp.mpf(X[j, d])) / length[d]) ** 2 for d in range(p)))
            K[i, j] = signal**2 * correlation(kind, r, mp.exp, mp.sqrt) + (noise**2 if i == j else 0)
    v = mp.matrix([mp.mpf(a) for a in z])
    return (v.T * mp.inverse(K) * v)[0] / 2 + mp.log(mp.det(K)) / 2 + mp.mpf(n) / 2 * mp.log(2 * mp.pi)


def exact_gradient(kind, X, z, theta):
    h = mp.mpf("1e-15")
    out = []
    for k in range(len(theta)):
        up, down = [mp.mpf(t) for t in theta], [mp.mpf(t) for t in theta]
        up[k] += h
        down[k] -= h
        out.append(float((exact_likelihood(kind, X, z, up) - exact_likelihood(kind, X, z, down)) / (2 * h)))
    return out


def standard(X, Xt, scale):
    mean, sd = (X.mean(0), X.std(0, ddof=1)) if scale else (0, 1)
    return (X - mean) / sd, (Xt - mean) / sd


def median_length(A):
    """The start of the length scale: the median distance between two rows, over the root of 2."""
    distance = np.sqrt(((A[:, None, :] - A[None, :, :]) ** 2).sum(2))
    return float(np.median(distance[np.triu_indices(len(A), 1)]) / np.sqrt(2))


def fixed(kind, X, y, Xt, length, signal, noise, scale):
    """Predictions, SD with and without the noise, log marginal likelihood in response units."""
    A, B = standard(X, Xt, scale)
    mean, sd = y.mean(), y.std(ddof=1)
    z = (y - mean) / sd
    length = median_length(A) if length is None else np.array(length, float)
    values, vectors = np.linalg.eigh(signal**2 * covariance(kind, A, A, length) + noise**2 * np.eye(len(z)))
    K = signal**2 * covariance(kind, B, A, length)
    turned = K @ vectors
    level = mean + sd * (turned @ (vectors.T @ z / values))
    latent = np.maximum(signal**2 - (turned**2 / values).sum(1), 0)
    evidence = -0.5 * ((vectors.T @ z) ** 2 / values).sum() - 0.5 * np.log(values).sum() - len(z) / 2 * np.log(2 * np.pi) - len(z) * np.log(sd)
    return {
        "lengthScale": np.atleast_1d(length).tolist(),
        "predicted": level.tolist(),
        "sd": (sd * np.sqrt(latent + noise**2)).tolist(),
        "sdLatent": (sd * np.sqrt(latent)).tolist(),
        "logMarginalLikelihood": float(evidence),
    }


def with_sklearn(kind, X, y, Xt, found, signal, noise, scale):
    try:
        from sklearn.gaussian_process import GaussianProcessRegressor
        from sklearn.gaussian_process.kernels import RBF, ConstantKernel, Matern, WhiteKernel
    except ImportError:
        return "scikit-learn is not here"
    A, B = standard(X, Xt, scale)
    mean, sd = y.mean(), y.std(ddof=1)
    length = np.array(found["lengthScale"])
    shape = RBF(length) if kind == "squaredexponential" else Matern(length, nu=1.5 if kind == "matern32" else 2.5)
    model = GaussianProcessRegressor(ConstantKernel(signal**2) * shape + WhiteKernel(noise**2), alpha=0, optimizer=None).fit(A, (y - mean) / sd)
    level, spread = model.predict(B, return_std=True)
    evidence = model.log_marginal_likelihood_value_ - len(y) * np.log(sd)
    worst = max(np.abs(mean + sd * level - found["predicted"]).max(), np.abs(sd * spread - found["sd"]).max(), abs(evidence - found["logMarginalLikelihood"]))
    assert worst < 1e-8 * max(1, np.abs(y).max()), (kind, worst)
    return worst


def likelihood(kind, A, z):
    """The function SciPy minimises, with its gradient (eq. 5.9) from the inverse."""
    squares = (A[:, None, :] - A[None, :, :]) ** 2

    def of(theta):
        length, signal, noise = np.exp(theta[:-2]), np.exp(theta[-2]), np.exp(theta[-1])
        scaled = squares / (length if len(length) > 1 else np.repeat(length, A.shape[1])) ** 2
        r = np.sqrt(scaled.sum(2))
        K = signal**2 * correlation(kind, r)
        slope = signal**2 * {"squaredexponential": lambda: np.exp(-r * r / 2), "matern32": lambda: 3 * np.exp(-np.sqrt(3) * r), "matern52": lambda: 5 / 3 * (1 + np.sqrt(5) * r) * np.exp(-np.sqrt(5) * r)}[kind]()
        full = K + noise**2 * np.eye(len(z))
        try:
            np.linalg.cholesky(full)
        except np.linalg.LinAlgError:
            return 1e25, np.zeros(len(theta))
        inverse = np.linalg.inv(full)
        a = inverse @ z
        W = np.outer(a, a) - inverse
        along = [(W * slope * scaled[:, :, d]).sum() for d in range(A.shape[1])]
        along = along if len(length) > 1 else [sum(along)]
        gradient = -0.5 * np.array(along + [2 * (W * K).sum(), 2 * noise**2 * np.trace(W)])
        return 0.5 * z @ a + 0.5 * np.linalg.slogdet(full)[1] + len(z) / 2 * np.log(2 * np.pi), gradient

    return of


def search(kind, X, y, ard, restarts, seed):
    """Each start of the search and the value where SciPy ends from it."""
    A, _ = standard(X, X, True)
    z = (y - y.mean()) / y.std(ddof=1)
    count = A.shape[1] if ard else 1
    first = np.log([median_length(A)] * count + [1, 0.1])
    lower = np.concatenate([first[:count] - 7, np.log([1e-3, 1e-4])])
    upper = np.concatenate([first[:count] + 7, np.log([1e3, 10])])
    draw = np.random.RandomState(seed)
    spread = np.array([1.0] * count + [0.5, 1])
    starts = [first] + [first + spread * draw.standard_normal(len(first)) for _ in range(restarts)]
    starts = [np.clip(s, lower, upper) for s in starts]
    of = likelihood(kind, A, z)
    ends = []
    for start in starts:
        end = scipy.optimize.minimize(of, start, jac=True, method="L-BFGS-B", bounds=list(zip(lower, upper)), options={"maxiter": 2000, "ftol": 1e-15, "gtol": 1e-9})
        best = end
        if np.all(end.x > lower + 1e-6) and np.all(end.x < upper - 1e-6):
            more = scipy.optimize.minimize(of, end.x, jac=True, method="BFGS", options={"gtol": 1e-10})
            if more.fun < end.fun and np.all(more.x >= lower) and np.all(more.x <= upper):
                best = more
        ends.append({"start": start.tolist(), "value": float(best.fun), "theta": best.x.tolist()})
    return ends


def gaussian_process():
    mp.mp.dps = 60
    small, smally = smooth(15, 21)
    query = np.array([[0.1, -0.3], [0.7, 0.2], [-0.9, 0.9], [3.0, -2.0]])
    scores, y, new, _ = beer_scores()
    X, _, Xt, _ = beer()
    out = {"data": {"small": {"X": small.tolist(), "y": smally.tolist(), "new": query.tolist()}, "scores": {"X": scores.tolist(), "y": y.tolist(), "new": new.tolist()}}, "fixed": [], "gradient": [], "search": []}
    data = {"small": (small, smally, query), "scores": (scores, y, new), "beer": (X, y, Xt)}
    cases = [("small", kind, length, 1.3, 0.2, False) for kind in KERNELS for length in ([0.4], [0.7, 1.4])]
    cases += [("scores", kind, length, 1.1, 0.15, True) for kind in KERNELS for length in ([1.5], [0.8, 2, 3, 5])]
    cases += [("beer", kind, None, 1, 0.1, True) for kind in KERNELS]
    for name, kind, length, signal, noise, scale in cases:
        found = fixed(kind, *data[name], length, signal, noise, scale)
        apart = with_sklearn(kind, *data[name], found, signal, noise, scale)
        if name == "small":
            z = (smally - smally.mean()) / smally.std(ddof=1)
            exact = exact_likelihood(kind, small, z, [mp.log(v) for v in [*length, signal, noise]])
            assert abs(-exact - len(z) * mp.log(smally.std(ddof=1)) - found["logMarginalLikelihood"]) < 1e-11
        print(f"fixed {name} {kind} {length}: scikit-learn within {apart}")
        out["fixed"].append({"data": name, "kernel": kind, "ard": length is not None and len(length) > 1, "given": length, "signalSD": signal, "noiseSD": noise, "scale": scale, **found})
    few, fewy = smooth(12, 5)
    z = (fewy - fewy.mean()) / fewy.std(ddof=1)
    out["data"]["few"] = {"X": few.tolist(), "z": z.tolist()}
    for kind in KERNELS:
        for values in ([0.8, 1.1, 0.3], [0.7, 1.4, 1.1, 0.3]):
            theta = [float(np.log(v)) for v in values]
            out["gradient"].append({"kernel": kind, "ard": len(values) > 3, "theta": theta, "value": float(exact_likelihood(kind, few, z, theta)), "gradient": exact_gradient(kind, few, z, theta)})
    for name, kind, ard in [("small", "squaredexponential", False), ("small", "matern52", True), ("scores", "squaredexponential", False), ("scores", "squaredexponential", True), ("scores", "matern32", True), ("scores", "matern52", False)]:
        ends = search(kind, *data[name][:2], ard, 2, 2300)
        print(f"search {name} {kind} {'ARD' if ard else 'one length'}: {[round(e['value'], 6) for e in ends]}")
        out["search"].append({"data": name, "kernel": kind, "ard": ard, "ends": ends})
    return out


def main() -> None:
    out = {"note": "Written by tools/make_regression_reference.py (NumPy, SciPy, mpmath).", "gaussianProcess": gaussian_process()}
    target = ROOT / "crates/patworks-core/tests/fixtures/regression_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}, {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

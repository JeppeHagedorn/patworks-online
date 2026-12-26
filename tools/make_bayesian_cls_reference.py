#!/usr/bin/env python3
"""Independent reference for bayesianCLS (family `regression`).

    python3 -I tools/make_bayesian_cls_reference.py      (about a minute)

Writes crates/patworks-core/tests/fixtures/bayesian_cls_reference.json, read by
crates/patworks-core/tests/bayesian_cls.rs and tools/check_regression.mjs.
Nothing here shares code with the Rust port.

  exact    the posterior itself, without sampling, where that can be had: the
           multivariate t distribution of the conjugate model for amounts
           without limits (Gelman et al. 2013, ch. 14), and integration on a
           fine grid for one or two free amounts. Mean, median, SD, 95 %
           limits, correlations and the mean noise SD. The density is written
           from the residual spectra, not from their products.
  draws    the sampler of the help text of PATworks, written again here with
           NumPy's RandomState([seed, number of the chain]) as its source of
           random numbers: with the same numbers the draws, and so all
           summaries, must be the same.
  chains   convergence measures of given chains by NumPy's FFT: the
           autocovariances of all lags at once.
"""
import json
import math
import pathlib

import numpy as np
import scipy.special
import scipy.stats

ROOT = pathlib.Path(__file__).resolve().parent.parent


def bands(places, width, channels):
    grid = np.linspace(0, 1, channels)
    return np.exp(-(((grid - np.array(places)[:, None]) / width) ** 2))


def without_baseline(A, order):
    """The residuals of a polynomial fitted to every row, by least squares."""
    if order < 0:
        return A
    V = np.polynomial.legendre.legvander(np.linspace(-1, 1, A.shape[1]), order)
    return A - (V @ np.linalg.lstsq(V, A.T, rcond=None)[0]).T


def on_simplex(c):
    """The nearest point of the simplex, its shift found by bisection."""
    low, high = c.min() - 1, c.max()
    for _ in range(200):
        middle = (low + high) / 2
        low, high = (middle, high) if np.maximum(c - middle, 0).sum() > 1 else (low, middle)
    return np.maximum(c - (low + high) / 2, 0)


def model(x, S, constraint, order, precision):
    """The spectra without baseline, the start and s0^2, and the numbers that count."""
    x, S = without_baseline(x[None, :], order)[0], without_baseline(S, order)
    k, channels = len(S), S.shape[1] - order - 1
    G = S @ S.T + precision * np.eye(k)
    start = np.linalg.solve(G + 1e-10 * np.trace(G) / k * np.eye(k), S @ x)
    if constraint == "nonnegative":
        start = np.maximum(start, 1e-6 * np.sqrt(x @ x / np.diag(G).max()))
    if constraint == "simplex":
        start = on_simplex(start)
    conjugate = precision > 0 and constraint != "simplex"
    rss = ((x - start @ S) ** 2).sum() + (0 if conjugate else precision * (start**2).sum())
    s0 = max(rss, 1e-15 * (x @ x)) / (channels - k)
    return x, S, start, s0, channels + 2 + (k if conjugate else 0), channels


def log_posterior(C, x, S, s0, freedom, precision, alpha):
    """For every row of C; alpha None for no limits on the sum. Without the Jacobian of any map."""
    rss = np.zeros(len(C))
    for part in range(0, len(C), 20000):
        rss[part : part + 20000] = ((x - C[part : part + 20000] @ S) ** 2).sum(1)
    out = -freedom / 2 * np.log(2 * s0 + rss + precision * (C**2).sum(1))
    if alpha is not None:
        with np.errstate(divide="ignore"):
            out += (np.where(alpha == 1, 0, alpha - 1) * np.log(np.maximum(C, 1e-300))).sum(1)
    return out, rss


def exact(x, S, constraint="simplex", order=-1, precision=0.0, alpha=1.0, confidence=0.95):
    x, S, start, s0, freedom, channels = model(x, S, constraint, order, precision)
    k = len(S)
    shares = [(1 - confidence) / 2, 0.5, (1 + confidence) / 2]
    root = lambda nu: math.exp(math.lgamma((nu - 1) / 2) - math.lgamma(nu / 2)) / math.sqrt(2)  # E[chi-square^(-1/2)]
    if constraint == "unconstrained":
        G = S @ S.T + precision * np.eye(k)
        centre = np.linalg.solve(G, S @ x)
        nu = channels - k + 2 + (k if precision else 0)
        total = 2 * s0 + ((x - centre @ S) ** 2).sum() + precision * (centre**2).sum()
        cover = np.linalg.inv(G)
        width = np.sqrt(total / nu * np.diag(cover))
        limits = [(centre + width * scipy.stats.t.ppf(q, nu)).tolist() for q in shares]
        d = np.sqrt(np.diag(cover))
        return {"mean": centre.tolist(), "sd": (width * math.sqrt(nu / (nu - 2))).tolist(), "lower": limits[0], "median": limits[1], "upper": limits[2], "correlation": (cover / np.outer(d, d)).tolist(), "noise": math.sqrt(total) * root(nu)}
    alpha = np.broadcast_to(np.asarray(alpha, float), (k,)).copy() if constraint == "simplex" else None
    free = k - 1 if constraint == "simplex" else k
    assert free in (1, 2)
    # Where the posterior is: from the curvature without the limits.
    T = S[:free] - S[-1] if constraint == "simplex" else S
    shape = np.linalg.inv(T @ T.T + precision * np.eye(free)) * s0
    width = 9 * np.sqrt(np.diag(shape))
    near = np.linalg.solve(T @ T.T + precision * np.eye(free), T @ (x - (S[-1] if constraint == "simplex" else 0)))
    points = 200001 if free == 1 else 1201
    sides = []
    for j in range(free):
        low, high = max(0, near[j] - width[j]), near[j] + width[j]
        if constraint == "simplex":
            high = min(1, high)
        if high <= low + width[j] / 9:  # the best point lies outside: all of it is at the limit
            high = low + 9 * width[j]
        edges = np.linspace(low, high, points + 1)
        sides.append((edges[1:] + edges[:-1]) / 2)
    mesh = np.meshgrid(*sides, indexing="ij")
    C = np.stack([m.ravel() for m in mesh], 1)
    if constraint == "simplex":
        C = C[C.sum(1) <= 1]
        C = np.hstack([C, 1 - C.sum(1, keepdims=True)])
    log, rss = log_posterior(C, x, S, s0, freedom, precision, alpha)
    w = np.exp(log - log.max())
    w /= w.sum()
    mean = w @ C
    cover = (C - mean).T @ ((C - mean) * w[:, None])
    limits = []
    for j in range(k):
        # The marginal distribution, on bins of a fiftieth of an SD at most.
        step = (C[:, j].max() - C[:, j].min()) / (1000 if free == 2 else points)
        places = np.floor((C[:, j] - C[:, j].min()) / step).astype(int)
        count, mass = np.bincount(places), np.bincount(places, w)
        middle = np.bincount(places, C[:, j])[count > 0] / count[count > 0]
        mass = mass[count > 0]
        limits.append(np.interp(shares, np.cumsum(mass) - mass / 2, middle))
    limits = np.array(limits).T.tolist()
    d = np.sqrt(np.diag(cover))
    noise = root(freedom) * (w @ np.sqrt(2 * s0 + rss + precision * (C**2).sum(1)))
    return {"mean": mean.tolist(), "sd": d.tolist(), "lower": limits[0], "median": limits[1], "upper": limits[2], "correlation": (cover / np.outer(d, d)).tolist(), "noise": float(noise)}


def measures(chains):
    """R-hat of the halves (Gelman et al. 2013, eq. 11.4), effective sample size by Geyer's (1992)
    initial monotone sequence, and the standard error; `chains` is chains x draws."""
    m, length = chains.shape
    half = length // 2
    pieces = np.concatenate([chains[:, :half], chains[:, length - half :]])
    within = pieces.var(1, ddof=1).mean()
    pooled = (half - 1) / half * within + pieces.mean(1).var(ddof=1)
    if within == 0 and pooled == 0:
        return m * length, 1.0, 0.0
    centred = pieces - pieces.mean(1, keepdims=True)
    power = np.abs(np.fft.rfft(centred, 2 * half, axis=1)) ** 2
    covariance = (np.fft.irfft(power, 2 * half, axis=1)[:, :half] / np.arange(half, 0, -1)).mean(0)
    rho = 1 - (within - covariance) / pooled
    rho[0] = 1
    pairs = rho[: half // 2 * 2].reshape(-1, 2).sum(1)
    ends = np.flatnonzero(pairs <= 0)
    pairs = np.minimum.accumulate(pairs[: ends[0]] if len(ends) else pairs)
    time = max(1 / np.log10(pieces.size), 2 * pairs.sum() - 1) if len(pairs) else 1
    ess = min(m * length, max(1, pieces.size / time))
    return float(ess), float(np.sqrt(pooled / within)), float(chains.std(ddof=1) / np.sqrt(ess))


def sample(x, S, number, constraint="simplex", order=-1, precision=0.0, alpha=1.0, confidence=0.95, draws=1000, warmup=400, chains=4, seed=2300):
    """The sampler of the help text for spectrum `number` (0-based)."""
    x, S, start, s0, freedom, channels = model(x, S, constraint, order, precision)
    k = len(S)
    rss = lambda c: ((x - c @ S) ** 2).sum() + precision * (c**2).sum()
    streams = [np.random.RandomState([seed, number * chains + c + 1]) for c in range(chains)]
    kept, sigmas, accepted, best = np.zeros((chains, draws, k)), [], 0, (-np.inf, start)
    if constraint == "unconstrained":
        G = S @ S.T + precision * np.eye(k)
        centre = np.linalg.solve(G, S @ x)
        nu = max(3, freedom - k)
        shape = np.linalg.inv(np.linalg.cholesky(G)).T
        for c, stream in enumerate(streams):
            z = stream.standard_normal((draws, k))
            sigma = np.sqrt((2 * s0 + rss(centre)) / np.array([stream.chisquare(nu) for _ in range(draws)]))
            kept[c] = centre + sigma[:, None] * (z @ shape.T)
            sigmas.extend(sigma)
        accepted, best = chains * draws, (0, centre)
    else:
        weights = np.broadcast_to(np.asarray(alpha, float), (k,))
        hessian = (S @ S.T + precision * np.eye(k)) / s0
        if constraint == "simplex":
            c0 = np.maximum(start, 1e-4)
            c0 = c0 / c0.sum()
            origin, dim = np.log(c0[:-1] / c0[-1]), k - 1
            J = (np.diag(c0) - np.outer(c0, c0))[:, :-1]
            curvature = J.T @ hessian @ J + 0.25 * np.eye(dim)
            amounts = lambda z: scipy.special.softmax(np.append(z, 0))
            allowed = lambda z: np.abs(z).max() < 40
            log = lambda c: -freedom / 2 * np.log(2 * s0 + rss(c)) + (weights * np.log(np.maximum(c, 2.2250738585072014e-308))).sum()
        else:
            origin, dim = start, k
            curvature = hessian + 1e-6 * np.trace(hessian) / k * np.eye(k)
            amounts, allowed = lambda c: c, lambda c: np.all(c >= 0)
            log = lambda c: -freedom / 2 * np.log(2 * s0 + rss(c))
        shape = 2.38 / math.sqrt(dim) * np.linalg.inv(np.linalg.cholesky(curvature)).T
        for number, stream in enumerate(streams):
            at = origin + (0.15 if constraint == "simplex" else 0.1) * shape @ stream.standard_normal(dim)
            if constraint == "nonnegative":
                at = np.abs(at)
            level, size, taken = log(amounts(at)), 1.0, 0
            for step in range(1, warmup + draws + 1):
                there = at + size * (shape @ stream.standard_normal(dim))
                if allowed(there):
                    new = log(amounts(there))
                    if np.log(stream.random_sample()) < new - level:
                        at, level, taken = there, new, taken + 1
                if step <= warmup:
                    if step % 50 == 0:
                        size = max(0.05, 0.75 * size) if taken / 50 < 0.2 else min(5, 1.25 * size) if taken / 50 > 0.55 else size
                        taken = 0
                    if step == warmup:
                        taken = 0
                    continue
                c = amounts(at)
                kept[number, step - warmup - 1] = c
                if level > best[0]:
                    best = (level, c)
                sigmas.append(np.sqrt((2 * s0 + rss(c)) / max(1, stream.chisquare(freedom))))
            accepted += taken
    pooled = kept.reshape(-1, k)
    known = [measures(kept[:, :, j]) for j in range(k)]
    tail = (1 - confidence) / 2
    quantiles = np.quantile(pooled, [tail, 0.5, 1 - tail], axis=0)
    correlation = np.eye(1) if k == 1 else np.corrcoef(pooled.T)
    return {
        "posteriorMean": pooled.mean(0).tolist(), "posteriorMedian": quantiles[1].tolist(), "posteriorSD": pooled.std(0, ddof=1).tolist(),
        "credibleLower": quantiles[0].tolist(), "credibleUpper": quantiles[2].tolist(), "map": np.asarray(best[1]).tolist(),
        "posteriorCorrelation": correlation.tolist(), "noiseSigmaMean": float(np.mean(sigmas)),
        "ess": [v[0] for v in known], "splitRHat": [v[1] for v in known], "mcse": [v[2] for v in known],
        "acceptanceRate": accepted / (chains * draws), "last": pooled[-1].tolist(),
    }


def mixture(C, S, noise, seed, drift=0.0):
    draw = np.random.RandomState(seed)
    C = np.atleast_2d(C)
    grid = np.linspace(-1, 1, S.shape[1])
    return C @ S + drift * (0.3 + grid) + noise * draw.standard_normal((len(C), S.shape[1]))


def main():
    two, near = bands([0.35, 0.65], 0.2, 40), bands([0.47, 0.53], 0.15, 40)
    three = bands([0.25, 0.5, 0.75], 0.15, 60)
    one = bands([0.5], 0.2, 30)
    settings = [
        ("two components on the simplex", two, [0.3, 0.7], 0.03, {}),
        ("one of two is absent", two, [0, 1], 0.05, {}),
        ("two on the simplex, prior against small amounts", near, [0.5, 0.5], 0.05, {"alpha": [6, 2]}),
        ("two on the simplex, amounts shrunk", near, [0.8, 0.2], 0.05, {"precision": 20}),
        ("three on the simplex", three, [0.2, 0.5, 0.3], 0.04, {}),
        ("three on the simplex, two of them absent", three, [0, 0, 1], 0.05, {"alpha": [1, 2, 1]}),
        ("three on the simplex over a slope", three, [0.1, 0.3, 0.6], 0.03, {"order": 1, "drift": 0.5}),
        ("one amount of at least zero", one, [0.02], 0.1, {"constraint": "nonnegative"}),
        ("two that overlap, one absent", near, [0, 0.4], 0.05, {"constraint": "nonnegative"}),
        ("mol/L and molar absorptivities, one absent", 2e5 * near, [0, 2e-6], 0.05, {"constraint": "nonnegative"}),
        ("two that overlap, amounts shrunk", near, [0.3, 0.3], 0.05, {"constraint": "nonnegative", "precision": 5}),
        ("without limits", three, [0.2, 0.5, 0.3], 0.04, {"constraint": "unconstrained"}),
        ("without limits, few channels, shrunk, over a curve", bands([0.3, 0.7], 0.2, 8), [0.6, 0.4], 0.05, {"constraint": "unconstrained", "precision": 2, "order": 2}),
    ]
    out = {"note": "Written by tools/make_bayesian_cls_reference.py (NumPy, SciPy).", "exact": [], "draws": [], "chains": []}
    for seed, (name, S, c, noise, o) in enumerate(settings):
        o = dict(o)
        x = mixture(c, S, noise, seed + 1, o.pop("drift", 0.0))[0]
        found = exact(x, S, **o)
        out["exact"].append({"name": name, "x": x.tolist(), "S": S.tolist(), "options": named(o), "posterior": found})
        print(name, np.round(found["mean"], 4), np.round(found["sd"], 4))
    runs = [
        (three, {"draws": 200, "warmup": 120, "chains": 2}),
        (three, {"alpha": [0.5, 1, 2], "precision": 3, "order": 2, "draws": 150, "warmup": 200, "chains": 3, "seed": 7, "confidence": 0.8}),
        (three, {"constraint": "nonnegative", "draws": 200, "warmup": 100, "chains": 2}),
        (three, {"constraint": "nonnegative", "precision": 2, "order": 0, "draws": 100, "warmup": 0, "chains": 1, "seed": 0}),
        (three, {"constraint": "unconstrained", "order": 1, "draws": 101, "chains": 2}),
        (three, {"constraint": "unconstrained", "precision": 5, "draws": 60, "chains": 3, "seed": 4294967295}),
        (near, {"constraint": "nonnegative", "draws": 90, "warmup": 100, "chains": 2}),
        (one, {"constraint": "nonnegative", "draws": 80, "warmup": 60, "chains": 2}),
        (two, {"draws": 80, "warmup": 60, "chains": 2}),
    ]
    for S, o in runs:
        k = len(S)
        amounts = np.array([[0.5, 0.2, 0.3], [0, 0.1, 0.9]])[:, -k:]
        X = mixture(amounts, S, 0.05, 3, 0.2 if o.get("order", -1) >= 0 else 0.0)
        out["draws"].append({"X": X.tolist(), "S": S.tolist(), "options": named(o), "spectra": [sample(x, S, i, **o) for i, x in enumerate(X)]})
    draw = np.random.RandomState(9)
    for persistence, count, length in [(0.0, 3, 61), (0.9, 4, 80), (-0.6, 2, 40), (0.99, 1, 30)]:
        chains = np.zeros((count, length))
        for c in range(count):
            for t in range(length):
                chains[c, t] = (persistence * chains[c, t - 1] if t else 0) + draw.standard_normal()
        ess, r, error = measures(chains)
        out["chains"].append({"chains": chains.tolist(), "ess": ess, "splitRHat": r, "mcse": error})
    target = ROOT / "crates/patworks-core/tests/fixtures/bayesian_cls_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}, {target.stat().st_size} bytes")


def named(o):
    """The options as bayesianCLS() of the port calls them."""
    names = {"constraint": "constraint", "order": "baselineOrder", "precision": "priorPrecision", "alpha": "priorAlpha", "confidence": "confidence", "draws": "numDraws", "warmup": "numWarmup", "chains": "numChains", "seed": "seed"}
    return {names[key]: value for key, value in o.items()}


if __name__ == "__main__":
    main()

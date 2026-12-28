#!/usr/bin/env python3
"""Independent reference for the rotations of loadings and of models.

    python3 -I tools/make_projection_reference.py      (some seconds)

Writes crates/patworks-core/tests/fixtures/projection_reference.json, read by
crates/patworks-core/tests/projection.rs and tools/check_projection.mjs.
Nothing here shares code with the Rust port or was written from it: the
definitions are the papers' and those of PATworks' help texts, the methods are
others.

  rotations  Loadings of the beer spectra (web/data/beer.json, 40 calibration
             rows, 926 variables; NumPy's SVD) and of an artificial table of 40
             variables on 5 factors. The port turns one pair of columns at a
             time in closed form; here the whole rotation is found at once by
             gradient projection (Jennrich 2001; Bernaards and Jennrich 2005)
             from 12 starts, the unrotated one and random ones, and the
             highest criterion is kept with the number of starts that reached
             it. Columns by falling sum of squares, each with a positive sum of
             cubes, as PATworks' help says.
  sparse     2 or 3 components of the beer spectra and of `table` under a bound
             on the sum of absolute loadings: Witten, Tibshirani and Hastie's
             rank-one component one after the other, and all together by
             alternating least squares. The bounded loading is
             the soft-thresholded direction at the level that scipy's brentq
             finds; the port bisects for it. Scores by numpy.linalg.lstsq, T2
             with the inverse of their numpy.cov, shares from nested fits.
  kernel     sklearn.decomposition.KernelPCA with its dense eigensolver,
             rbf (gamma = 1 / (2 s^2)), polynomial and linear. The width s is
             given, or for rbf the median distance of two rows (scipy's pdist)
             over sqrt(2) and for polynomial the root mean square of the rows'
             lengths, as PATworks' help says.
  rotatedPca 3 components of the beer spectra turned by that varimax rotation:
             the covariance of the scores (numpy.cov), the share of each
             component in the total variance, and of the 20 test rows T2 with
             numpy.linalg.inv of that covariance and Q by projection. T2 and Q
             are also those of the PCA itself, which is asserted here.
  limits     (of rotatedPca and of each sparse case, at 0.95 and 0.99) T2 of a
             new and of a calibration row by scipy.stats' f and beta quantiles
             (Tracy, Young and Mason 1992), Q by Jackson and Mudholkar (1979)
             and by Box's chi-square from numpy.linalg.eigvalsh of the
             covariance of the residuals (those above 1e-12 of the total
             variance), and numpy.percentile; DModX of the new rows and of the
             calibration rows (with the factor sqrt(n / (n - k - 1))) and its
             F limit, from residual sums of squares.
"""
import json
import pathlib

import numpy as np
from scipy import stats
from scipy.optimize import brentq
from scipy.spatial.distance import pdist
from sklearn.decomposition import KernelPCA

ROOT = pathlib.Path(__file__).resolve().parent.parent
RANDOM = np.random.default_rng(12)


def criterion(a, gamma):
    squares = a**2
    return float((squares**2).sum() - gamma / len(a) * (squares.sum(0) ** 2).sum())


def gradient_projection(a, gamma, start):
    """The orthogonal R from which no small turn raises criterion(a R)."""
    r = start
    step = 1.0
    turned = a @ r
    value = criterion(turned, gamma)
    for _ in range(20000):
        slope = a.T @ (4 * turned**3 - 4 * gamma / len(a) * turned * (turned**2).sum(0))
        inner = r.T @ slope
        along = slope - r @ (inner + inner.T) / 2
        size = np.linalg.norm(along)
        if size < 1e-13 * max(1.0, abs(value)):
            break
        step *= 2
        while True:
            left, _, right = np.linalg.svd(r + step * along)
            candidate = left @ right
            moved = a @ candidate
            reached = criterion(moved, gamma)
            if reached > value + 0.25 * step * size**2 or step < 1e-12:
                break
            step /= 2
        if reached <= value:
            break
        r, turned, value = candidate, moved, reached
    return r, value


def settle(a, gamma, r):
    """The last digits: Newton's method on the k(k-1)/2 angles."""
    k = a.shape[1]
    pairs = [(i, j) for i in range(k) for j in range(i + 1, k)]

    def turn(angles):
        skew = np.zeros((k, k))
        for angle, (i, j) in zip(angles, pairs):
            skew[i, j], skew[j, i] = angle, -angle
        return np.linalg.solve(np.eye(k) + skew / 2, np.eye(k) - skew / 2)  # Cayley: orthogonal

    def slope(r):
        turned = a @ r
        inner = turned.T @ (4 * turned**3 - 4 * gamma / len(a) * turned * (turned**2).sum(0))
        return np.array([inner[j, i] - inner[i, j] for i, j in pairs])

    for _ in range(6):
        here = slope(r)
        h = 1e-6
        curve = np.array([(slope(r @ turn(h * e)) - slope(r @ turn(-h * e))) / (2 * h) for e in np.eye(len(pairs))]).T
        r = r @ turn(np.linalg.lstsq(curve, -here, rcond=None)[0])
        left, _, right = np.linalg.svd(r)
        r = left @ right
    return r


def rotate(loadings, gamma, normalize=False):
    k = loadings.shape[1]
    a = loadings.copy()
    if normalize:
        lengths = np.linalg.norm(a, axis=1, keepdims=True)
        a = a / np.where(lengths == 0, 1, lengths)
    given, a = a, a / abs(a).max()
    starts = [np.eye(k)] + [np.linalg.qr(RANDOM.standard_normal((k, k)))[0] for _ in range(11)]
    found = [gradient_projection(a, gamma, start) for start in starts]
    best = max(value for _, value in found)
    reached = sum(value > best - 1e-9 * abs(best) for _, value in found)
    r = settle(a, gamma, next(r for r, value in found if value > best - 1e-9 * abs(best)))
    turned = loadings @ r
    order = np.argsort(-(turned**2).sum(0), kind="stable")
    r = r[:, order] * np.where((turned[:, order] ** 3).sum(0) < 0, -1, 1)
    return r, criterion(given @ r, gamma), reached


def beer():
    data = json.loads((ROOT / "web/data/beer.json").read_text())
    return np.array(data["calibration"]["X"], dtype=float), np.array(data["test"]["X"], dtype=float)


def rotation_cases(X):
    centred = X - X.mean(0)
    vectors = np.linalg.svd(centred, full_matrices=False)[2]
    variables = np.arange(40.0)
    table = np.column_stack([np.exp(-((variables - centre) / 4) ** 2) for centre in (4, 12, 20, 28, 36)]) + 0.1 * RANDOM.standard_normal((40, 5))
    table = table @ np.linalg.qr(RANDOM.standard_normal((5, 5)))[0]
    out = []
    for name, loadings, methods in (("beer", vectors[:3].T, ("varimax", "quartimax", "equamax", "parsimax")), ("table", table, ("varimax", "quartimax"))):
        n, k = loadings.shape
        weights = {"varimax": 1, "quartimax": 0, "equamax": k / 2, "parsimax": n * (k - 1) / (n + k - 2)}
        for method in methods:
            for normalize in (False, True) if method == "varimax" else (False,):
                r, value, reached = rotate(loadings, weights[method], normalize)
                case = {"data": name, "method": method, "gamma": weights[method], "normalize": normalize, "rotated": (loadings @ r).tolist() if name == "table" else (loadings @ r)[::25].tolist(), "every": 1 if name == "table" else 25, "criterion": value, "startsThatReachedIt": reached}
                out.append(case)
                print(f"  {name} {method}{' normalised' if normalize else ''}: criterion {value:.12g}, {reached} of 12 starts")
    return table, out


def limits(X, residual, of_new, k):
    """T2, Q and DModX limits, and DModX: rows X, their residuals and those of new rows."""
    n, p = X.shape
    values = np.linalg.eigvalsh(np.cov(residual.T) if n > p else (residual - residual.mean(0)) @ (residual - residual.mean(0)).T / (n - 1))
    values = values[values > 1e-12 * X.var(0, ddof=1).sum()]
    t1, t2, t3 = (np.sum(values**j) for j in (1, 2, 3))
    q, fresh = (residual**2).sum(1), (of_new**2).sum(1)
    pooled = q.sum() / ((n - k - 1) * (p - k))
    out = {"dmodx": np.sqrt(fresh / (p - k) / pooled).tolist(), "ownDmodx": np.sqrt(q / (p - k) / pooled * n / (n - k - 1)).tolist(), "at": []}
    for c in (0.95, 0.99):
        h = 1 - 2 * t1 * t3 / (3 * t2**2)
        z = stats.norm.ppf(c)
        out["at"].append({
            "confidence": c,
            "t2": k * (n**2 - 1) / (n * (n - k)) * stats.f.ppf(c, k, n - k),
            "t2Calibration": (n - 1) ** 2 / n * stats.beta.ppf(c, k / 2, (n - k - 1) / 2),
            "q": t1 * (1 + z * h * np.sqrt(2 * t2) / t1 + t2 * h * (h - 1) / t1**2) ** (1 / h),
            "qChiSquare": t2 / t1 * stats.chi2.ppf(c, t1**2 / t2),
            "qPercentile": float(np.percentile(q, 100 * c)),
            "dmodx": np.sqrt(stats.f.ppf(c, p - k, (n - k - 1) * (p - k))),
        })
    return out


def rotated_pca_case(X, new):
    centre = X.mean(0)
    vectors = np.linalg.svd(X - centre, full_matrices=False)[2][:3].T
    r, _, _ = rotate(vectors, 1)
    loadings = vectors @ r
    scores = (X - centre) @ loadings
    covariance = np.cov(scores.T)
    fresh = (new - centre) @ loadings
    t2 = np.einsum("ij,jk,ik->i", fresh, np.linalg.inv(covariance), fresh)
    q = (((new - centre) - fresh @ loadings.T) ** 2).sum(1)
    plain = (new - centre) @ vectors
    assert np.allclose(t2, (plain**2 / ((X - centre) @ vectors).var(0, ddof=1)).sum(1), rtol=1e-9)
    return {"components": 3, "covariance": covariance.tolist(), "ratio": (np.diag(covariance) / X.var(0, ddof=1).sum()).tolist(), "t2": t2.tolist(), "q": q.tolist(), "limits": limits(X, (X - centre) - scores @ loadings.T, (new - centre) - fresh @ loadings.T, 3)}


def bounded(direction, bound, nonnegative):
    """The u of length 1 with sum |u| <= bound that lies closest to direction."""
    size = np.maximum(direction, 0) if nonnegative else abs(direction)
    sign = np.where(direction < 0, -1.0, 1.0)

    def at(level):
        cut = np.maximum(size - level, 0)
        return cut / np.linalg.norm(cut)

    if at(0).sum() <= bound:
        return at(0) * sign
    # (The largest value alone has the sum 1, below every bound here.)
    high = size.max() * (1 - 1e-12)
    level = brentq(lambda v: at(v).sum() - bound, 0, high, xtol=1e-300, rtol=8.9e-16, maxiter=500)
    return at(level) * sign


def pca_start(Z, k):
    """The first right singular vectors, the largest entry of each positive."""
    vectors = np.linalg.svd(Z, full_matrices=False)[2][:k].T
    return vectors * np.sign(vectors[abs(vectors).argmax(0), np.arange(k)])


def one_by_one(Z, k, bound, nonnegative):
    left, loadings, scores = Z.copy(), [], []
    for v in pca_start(Z, k).T:
        v = bounded(v, bound, nonnegative)
        for _ in range(20000):
            t = left @ v
            direction = left.T @ (t / np.linalg.norm(t))
            if nonnegative and np.linalg.norm(np.minimum(direction, 0)) > np.linalg.norm(np.maximum(direction, 0)):
                direction = -direction
            new = bounded(direction, bound, nonnegative)
            moved = min(np.linalg.norm(new - v), np.linalg.norm(new + v))
            v = new
            if moved < 1e-13:
                break
        t = left @ v
        left = left - np.outer(t, v)
        loadings.append(v)
        scores.append(t)
    return np.array(loadings).T, np.array(scores).T


def all_together(Z, k, bound, nonnegative, sweeps):
    """A given number of sweeps: the search settles slowly, and stops by a rule of its own."""
    V = np.column_stack([bounded(v, bound, nonnegative) for v in pca_start(Z, k).T])
    T = np.linalg.lstsq(V, Z.T, rcond=None)[0].T
    for _ in range(sweeps):
        for j in range(k):
            others = [i for i in range(k) if i != j]
            V[:, j] = bounded((Z - T[:, others] @ V[:, others].T).T @ T[:, j], bound, nonnegative)
        T = np.linalg.lstsq(V, Z.T, rcond=None)[0].T
    return V, T


def sparse_case(name, X, new, k, bound, algorithm="deflation", nonnegative=False, scale=False, sweeps=None):
    centre, spread = X.mean(0), X.std(0, ddof=1) if scale else np.ones(X.shape[1])
    Z, fresh = (X - centre) / spread, (new - centre) / spread
    V, T = one_by_one(Z, k, bound, nonnegative) if sweeps is None else all_together(Z, k, bound, nonnegative, sweeps)
    if not nonnegative:
        flip = np.where((V**3).sum(0) < 0, -1, 1)
        V, T = V * flip, T * flip
    assert np.allclose(np.linalg.norm(V, axis=0), 1, atol=1e-12) and (abs(V).sum(0) <= bound + 1e-10).all()
    fit = lambda rows, count: np.linalg.lstsq(V[:, :count], rows.T, rcond=None)[0].T
    scores, of_new = fit(Z, k), fit(fresh, k)
    held = [1 - ((Z - fit(Z, a) @ V[:, :a].T) ** 2).sum() / (Z**2).sum() for a in range(1, k + 1)]
    about = of_new - scores.mean(0)
    t2 = np.einsum("ij,jk,ik->i", about, np.linalg.inv(np.cov(scores.T)), about)
    q = (((fresh - of_new @ V.T) * spread) ** 2).sum(1)
    print(f"  sparse {name} {algorithm}{' nonnegative' if nonnegative else ''}: {(V != 0).sum(0)} of {len(V)} loadings, {np.round(held, 4)}")
    every = 25 if name == "beer" else 1
    return {
        "data": name, "options": {"numComponents": k, "l1Bound": bound, "algorithm": algorithm, "nonnegative": nonnegative, "scale": scale} | ({} if sweeps is None else {"maxIterations": sweeps}),
        "every": every, "loadings": V[::every].tolist(), "nonzero": (V != 0).sum(0).tolist(), "algorithmScores": T.tolist() if name == "table" else T[:5].tolist(), "scores": of_new.tolist(), "ratio": np.diff([0, *held]).tolist(), "t2": t2.tolist(), "q": q.tolist(),
        "limits": limits(X, (Z - scores @ V.T) * spread, (fresh - of_new @ V.T) * spread, k),
    }


def kernel_case(name, X, new, k, kernel, scale=False, width=None, degree=2, offset=1.0):
    centre, spread = X.mean(0), X.std(0, ddof=1) if scale else np.ones(X.shape[1])
    Z, fresh = (X - centre) / spread, (new - centre) / spread
    # (PATworks: from the distances for the rbf kernel, from the lengths of the rows for products of rows.)
    s = width or (np.sqrt((Z**2).sum(1).mean()) if kernel == "polynomial" else np.median(pdist(Z)) / np.sqrt(2))
    settings = {"rbf": {"gamma": 1 / (2 * s**2)}, "polynomial": {"gamma": 1 / s**2, "degree": degree, "coef0": offset}, "linear": {}}[kernel]
    model = KernelPCA(kernel="poly" if kernel == "polynomial" else kernel, eigen_solver="dense", **settings).fit(Z)
    values = model.eigenvalues_
    scores, of_new = model.transform(Z)[:, :k], model.transform(fresh)[:, :k]
    flip = np.sign(scores[abs(scores).argmax(0), np.arange(k)])
    options = {"numComponents": k, "kernel": kernel, "scale": scale} | ({"kernelScale": width} if width else {}) | ({"degree": degree, "offset": offset} if kernel == "polynomial" else {})
    print(f"  kernel {name} {kernel}: width {s:.6g}, shares {np.round(values[:k] / values[values > 0].sum(), 4)}")
    return {"data": name, "options": options, "width": None if kernel == "linear" else s, "eigenvalues": values[:k].tolist(), "ratio": (values[:k] / values[values > 0].sum()).tolist(), "scores": (scores * flip)[:8].tolist(), "of": (of_new * flip).tolist()}


def main():
    calibration, test = beer()
    table, rotations = rotation_cases(calibration)
    out = {
        "note": "Independent calculations with NumPy; tools/make_projection_reference.py says how.",
        "table": table.tolist(),
        "rotations": rotations,
        "rotatedPca": rotated_pca_case(calibration, test),
        "sparse": [
            sparse_case("beer", calibration, test, 2, 6.0),
            sparse_case("beer", calibration, test, 2, 12.0, nonnegative=True),
            sparse_case("table", table[:32], table[32:], 3, 1.5),
            sparse_case("table", table[:32], table[32:], 3, 1.5, scale=True),
            sparse_case("table", table[:32], table[32:], 2, 1.3, "als", sweeps=4),
            sparse_case("table", table[:32], table[32:], 2, 1.7, "als", nonnegative=True, sweeps=6),
        ],
        "kernel": [
            kernel_case("beer", calibration, test, 3, "rbf"),
            kernel_case("beer", calibration, test, 2, "rbf", scale=True, width=20.0),
            kernel_case("beer", calibration, test, 3, "polynomial", degree=3, offset=0.5),
            kernel_case("beer", calibration, test, 3, "linear"),
        ],
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/projection_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}: {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

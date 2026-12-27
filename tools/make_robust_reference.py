#!/usr/bin/env python3
"""Independent reference for robust PCA (ROBPCA), its FAST-MCD, and robust PLS (RSIMPLS).

    python3 -I tools/make_robust_reference.py      (about two minutes)

Writes robust_reference.json and robust_pls_reference.json in
crates/patworks-core/tests/fixtures, read by
crates/patworks-core/tests/robust.rs and tools/check_robust.mjs. Nothing here
shares code with the Rust port, and it was written before it, from the papers
(Hubert, Rousseeuw and Vanden Branden 2005; Rousseeuw and Van Driessen 1999;
Croux and Haesbroeck 1999; for robust PLS Hubert and Vanden Branden 2003,
de Jong 1993 and Rousseeuw, Van Aelst, Van Driessen and Agullo 2004) and from
what the help text of PATworks' RobustPCA and RobustPLS fixes: sizes, limits,
counts and the order of the draws.

The two take the same random subsets, so they must end at the same samples and
the same numbers. The draws are those of the port: NumPy's own Mersenne Twister
(RandomState, seed 0 read as 5489), a subset of k of n being the first k places
of the order that sorts n uniform numbers. (MATLAB draws the subsets of
randperm(n, k) in a way that is not published, so its subsets are others.)

What is computed differently here, on purpose:

  space       projection pursuit works on the centred spectra themselves, and
              FAST-MCD on their coordinates in LAPACK's singular vectors; the
              port has its own SVD and coordinates
  univariate  every window of h sorted values is judged by numpy.var; the port
              has running sums
  distances   numpy.linalg.solve with the covariance; the port a Cholesky
              factor of the correlation
  volume      numpy.linalg.slogdet; the port the diagonal of that factor
  vectors     numpy.linalg.eigh of covariances; the port an SVD of the rows
  levels      scipy.stats.chi2 and norm
  RSIMPLS     the whole covariance of spectra and responses, variables x
              variables, and least squares with numpy.linalg.lstsq; the port
              never forms that covariance. A direction is taken off the
              earlier ones with their pseudo-inverse; the port keeps an
              orthonormal basis

Four more routes to an answer:

  exhaustive  of small clouds, all subsets of h samples: the one with the
              smallest determinant, which FAST-MCD is there to find
  sklearn     scikit-learn's fast_mcd on a cloud of 120 samples, with its own
              search and draws, for 20 random states: most of them end at a
              subset of a larger determinant, so the best one is what counts,
              and none may be below ours
  seeds       ROBPCA for ten seeds, on beer as it is and with five planted
              outliers: how far another seed moves the result. RSIMPLS too,
              with wrong reference values and wrong spectra
  PLS         scikit-learn's PLSRegression (NIPALS), which RSIMPLS with
              nothing trimmed has to equal for one response
"""
import itertools
import json
import pathlib

import numpy as np
from scipy.stats import chi2, norm

ROOT = pathlib.Path(__file__).resolve().parent.parent
EPS = np.finfo(float).eps


# ---------------------------------------------------------------- the draws
class Stream:
    def __init__(self, seed):
        self.state = np.random.RandomState(5489 if seed == 0 else seed)

    def subset(self, n, k):
        """k of n places, in the order drawn."""
        return np.argsort(self.state.random_sample(n), kind="stable")[:k]

    def one_of(self, n):
        """A place among n."""
        return max(int(np.ceil(self.state.random_sample() * n)), 1) - 1


# ------------------------------------------------- one variable: the exact MCD
def consistency(share, p):
    """Croux and Haesbroeck: makes the scatter of the `share` nearest points right for normal data."""
    return 1.0 if share >= 1 else share / chi2.cdf(chi2.ppf(share, p), p + 2)


def univariate_mcd(x, h):
    x = np.asarray(x, dtype=float)
    n = len(x)
    if h >= n:
        return x.mean(), x.std(ddof=1), np.arange(n)
    order = np.argsort(x, kind="stable")
    ascending = x[order]
    spread = np.var(np.lib.stride_tricks.sliding_window_view(ascending - np.median(x), h), axis=1)
    first = int(np.argmin(spread))
    window = ascending[first:first + h]
    return window.mean(), np.sqrt(consistency(h / n, 1) * window.var()), order[first:first + h]


# ------------------------------------------------------------------ FAST-MCD
def is_singular(C):
    """The correlations have an eigenvalue at rounding level."""
    p = len(C)
    s = np.sqrt(np.diag(C))
    if not np.all(np.isfinite(s)) or np.any(s <= 0):
        return True
    return np.linalg.eigvalsh(C / np.outer(s, s))[0] <= 1e3 * p * EPS


def squared_distances(X, center, C):
    D = X - center
    return np.einsum("ij,ij->i", D, np.linalg.solve(C, D.T).T)


def moments(X, rows):
    """Mean and covariance (divided by their number) of some rows, always summed in the order of the data."""
    part = X[np.sort(rows)]
    return part.mean(axis=0), np.atleast_2d(np.cov(part, rowvar=False, ddof=0))


def nearest(X, center, C, h):
    if is_singular(C):
        normal = np.linalg.eigh(C)[1][:, 0]
        d = np.abs((X - center) @ normal)
    else:
        d = squared_distances(X, center, C)
    return np.sort(np.argsort(d, kind="stable")[:h])


def search_mcd(X, h, trials, stream):
    """(rows, whether they lie on a hyperplane)"""
    n, p = X.shape
    if n > 1500:
        part = np.sort(stream.subset(n, 1500))
        h_part = min(max(int(np.ceil(h * 1500 / n)), p + 1), 1500)
    else:
        part, h_part = np.arange(n), h
    P = X[part]
    m = len(part)
    found = []
    for _ in range(trials):
        start = list(stream.subset(m, min(p + 1, m)))
        center, C = moments(P, start)
        while is_singular(C) and len(start) < h_part:
            others = np.setdiff1d(np.arange(m), start)
            start.append(others[stream.one_of(len(others))])
            center, C = moments(P, start)
        if is_singular(C):
            if m == n:
                return np.sort(start), True
            found.append((-np.inf, center, C))
            continue
        volume = np.inf
        for _ in range(2):
            rows = nearest(P, center, C, h_part)
            center, C = moments(P, rows)
            if is_singular(C):
                if m == n:
                    return rows, True
                volume = -np.inf
                break
            volume = np.linalg.slogdet(C)[1]
        found.append((volume, center, C))
    best = sorted(range(trials), key=lambda t: found[t][0])[:10]
    lowest, answer = np.inf, None
    for t in best:
        _, center, C = found[t]
        rows, last = None, np.inf
        for _ in range(100):
            proposal = nearest(X, center, C, h)
            if rows is not None and np.array_equal(proposal, rows):
                break
            center_, C_ = moments(X, proposal)
            if is_singular(C_):
                return proposal, True
            volume = np.linalg.slogdet(C_)[1]
            if volume >= last:
                break
            rows, last, center, C = proposal, volume, center_, C_
        if rows is not None and last < lowest:
            lowest, answer = last, rows
    return answer, False


def rank_aware_distances(D, C):
    """Mahalanobis distances where C may lack directions: off those, infinitely far."""
    p = len(C)
    values, vectors = np.linalg.eigh(C)
    values = np.maximum(values, 0)
    level = np.sqrt(p * EPS * values.max())
    along = D @ vectors
    regular = values > level ** 2
    d = np.sqrt(np.sum(along[:, regular] ** 2 / values[regular], axis=1))
    d[np.any(np.abs(along[:, ~regular]) > level, axis=1)] = np.inf
    return d


def fast_mcd(X, h, trials, stream):
    n, p = X.shape
    h = min(max(int(round(h)), p + 1), n)
    if h >= n:
        C = np.atleast_2d(np.cov(X, rowvar=False))
        return {"center": X.mean(axis=0), "covariance": C, "subset": np.arange(n), "kept": np.ones(n, bool), "exact": False, "raw": True}
    if p == 1:
        location, scale, subset = univariate_mcd(X[:, 0], h)
        subset, center = np.sort(subset), np.array([location])
        if scale <= 0:
            exact, C = True, np.array([[X[subset, 0].var()]])
        else:
            exact, raw = False, np.array([[scale ** 2]])
    else:
        subset, exact = search_mcd(X, h, trials, stream)
        center, C = moments(X, subset)
        raw = C * consistency(h / n, p)
    if exact:
        return {"center": center, "covariance": C, "subset": subset, "kept": np.isfinite(rank_aware_distances(X - center, C)), "exact": True, "raw": True}
    kept = squared_distances(X, center, raw) <= chi2.ppf(0.975, p)
    out = {"center": center, "covariance": raw, "subset": subset, "kept": kept, "exact": False, "raw": True}
    if kept.sum() > p + 1:
        C = np.atleast_2d(np.cov(X[kept], rowvar=False)) * consistency(0.975, p)
        if not is_singular(C):
            out.update(center=X[kept].mean(axis=0), covariance=C, raw=False)
    return out


# -------------------------------------------------------------------- ROBPCA
def leading(C, k):
    values, vectors = np.linalg.eigh(C)
    return vectors[:, ::-1][:, :k], np.maximum(values[::-1][:k], 0)


def off_the_plane(E, B):
    return np.linalg.norm(E - (E @ B) @ B.T, axis=1)


def distance_limit(od, h, confidence):
    """Wilson and Hilferty: od^(2/3) is about normal."""
    location, scale, _ = univariate_mcd(od ** (2 / 3), h)
    return max(location + scale * norm.ppf(confidence), 0) ** 1.5


def robpca(X, k, alpha=0.75, confidence=0.975, trials=250, seed=0, use_mcd=True):
    """For data of more than k dimensions whose kept rows span more than k too (no exact fits on a plane)."""
    n, p = X.shape
    stream = seed if isinstance(seed, Stream) else Stream(seed)
    mean = X.mean(axis=0)
    E = X - mean
    U, s, Vt = np.linalg.svd(E, full_matrices=False)
    r = int(np.sum(s > max(n, p) * np.spacing(s[0])))
    V = Vt[:r].T
    everyone = np.ones(n, bool)
    out = {"rank": r, "route": "classical", "h": n, "initial": np.arange(n), "refined": everyone, "kept": everyone, "directions": 0}
    if alpha >= 1:
        P, variances, center = V[:, :k], s[:k] ** 2 / (n - 1), mean
    else:
        h = min(n, max(int(np.floor(alpha * n)), (n + k + 1) // 2))
        if use_mcd and r <= 20 and r < n / 5:
            h = min(n, max(h, (n + r + 1) // 2))
            mcd = fast_mcd(E @ V, h, trials, stream)
            W, variances = leading(mcd["covariance"], k)
            P, center = V @ W, mean + V @ mcd["center"]
            out.update(route="mcd", initial=mcd["subset"], kept=mcd["kept"])
        else:
            if n * (n - 1) // 2 <= trials:
                pairs = [(i, j) for j in range(n) for i in range(j + 1, n)]
            else:
                pairs = [stream.subset(n, 2) for _ in range(trials)]
            lines = np.array([E[a] - E[b] for a, b in pairs])
            lengths = np.linalg.norm(lines, axis=1)
            outlying = np.zeros(n)
            used = 0
            for line, length in zip(lines, lengths):
                if length <= 64 * np.spacing(lengths.max()):
                    continue
                t = E @ (line / length)
                location, scale, _ = univariate_mcd(t, h)
                if scale <= 64 * np.spacing(np.abs(t).max()):
                    continue
                outlying = np.maximum(outlying, np.abs(t - location) / scale)
                used += 1
            initial = np.sort(np.argsort(outlying, kind="stable")[:h])
            refined = everyone
            if k < r:
                c = E[initial].mean(axis=0)
                B = np.linalg.svd(E[initial] - c, full_matrices=False)[2][:k].T
                od = off_the_plane(E - c, B)
                refined = od <= distance_limit(od, h, 0.975)
                if refined.sum() <= k:
                    refined = np.isin(np.arange(n), initial)
            c = E[refined].mean(axis=0)
            B = np.linalg.svd(E[refined] - c, full_matrices=False)[2][:k].T
            mcd = fast_mcd((E - c) @ B, h, trials, stream)
            W, variances = leading(mcd["covariance"], k)
            P, center = B @ W, mean + c + B @ mcd["center"]
            out.update(route="projection-pursuit", initial=initial, refined=refined, kept=mcd["kept"], directions=used)
        out["h"] = h
    P = P * np.sign(P[np.argmax(np.abs(P), axis=0), np.arange(k)])
    D = X - center
    T = D @ P
    sd = np.sqrt(np.sum(T ** 2 / variances, axis=1))
    od = off_the_plane(D, P)
    limits = [np.sqrt(chi2.ppf(confidence, k)), distance_limit(od, out["h"], confidence)]
    out.update(center=center, loadings=P, variances=variances, sd=sd, od=od, limits=limits, inliers=(sd <= limits[0]) & (od <= limits[1]))
    return out


# ------------------------------------------------------------------- RSIMPLS
def rank_of(X):
    s = np.linalg.svd(X - X.mean(axis=0), compute_uv=False)
    return int(np.sum(s > max(X.shape) * np.spacing(s[0])))


def coverage(n, dims, alpha):
    """Samples of the MCD regression: from (n + dims + 1) / 2 at alpha 0.5 to all at 1 (Rousseeuw and Van Driessen)."""
    half = (n + dims + 1) // 2
    return min(max(int(np.floor(2 * half - n + 2 * (n - half) * alpha)), 1), n)


def distances_of(D, C):
    return np.sqrt(np.einsum("ij,ij->i", D, np.linalg.solve(C, D.T).T))


def rsimpls(X, Y, a, robust=None, alpha=0.75, confidence=0.975, trials=250, seed=0):
    """For data without exact fits: more directions than components, and responses that no plane of the scores holds."""
    n, p = X.shape
    q = Y.shape[1]
    J = np.hstack([X, Y])
    stream = Stream(seed)
    rank, joint_rank = rank_of(X), rank_of(J)
    out = {"rank": rank, "jointRank": joint_rank, "route": "classical", "jointH": n}
    # Centre and covariance of spectra and responses together.
    if alpha >= 1:
        k, center, S = joint_rank, J.mean(axis=0), np.cov(J, rowvar=False)
    else:
        k = robust or max(a, min(joint_rank, max(a + q, 10), n // 2))
        joint = robpca(J, k, alpha, confidence, trials, stream)
        center, S = joint["center"], joint["loadings"] @ np.diag(joint["variances"]) @ joint["loadings"].T
        out.update(route="robpca-" + joint["route"], jointH=joint["h"])
    Sxx, Sxy = S[:p, :p], S[:p, p:]
    # SIMPLS: each direction has the largest covariance with the responses among those whose scores are uncorrelated with the earlier ones.
    R = np.zeros((p, 0))
    for _ in range(a):
        L = Sxx @ R
        rest = Sxy - L @ (np.linalg.pinv(L) @ Sxy) if R.shape[1] else Sxy
        w = np.linalg.svd(rest, full_matrices=False)[0][:, 0]
        w = w / np.sqrt(w @ Sxx @ w)
        R = np.column_stack([R, w * np.sign(w[np.argmax(np.abs(w))])])
    L = Sxx @ R
    middle = center[:p]
    T = (X - middle) @ R
    # Regression of the responses on the scores.
    h = coverage(n, a + q, alpha)
    if alpha >= 1:
        kept, score_center, score_covariance, factor = np.ones(n, bool), T.mean(axis=0), np.atleast_2d(np.cov(T, rowvar=False)), 1.0
    else:
        mcd = fast_mcd(np.hstack([T, Y]), h, trials, stream)
        C = mcd["covariance"]
        score_center, score_covariance = mcd["center"][:a], C[:a, :a]
        slopes = np.linalg.solve(score_covariance, C[:a, a:])
        offset = mcd["center"][a:] - score_center @ slopes
        first = Y - offset - T @ slopes
        kept = distances_of(first, C[a:, a:] - C[a:, :a] @ slopes) ** 2 <= chi2.ppf(0.975, q)
        factor = consistency(0.975, q)
    solution = np.linalg.lstsq(np.column_stack([np.ones(kept.sum()), T[kept]]), Y[kept], rcond=None)[0]
    offset, slopes = solution[0], solution[1:]
    E = Y - offset - T @ slopes
    residual_covariance = E[kept].T @ E[kept] / (kept.sum() - a - 1) * factor
    B = R @ slopes

    def looked_at(X, Y):
        D = X - middle
        T = D @ R
        return {
            "scores": T, "predicted": offset + D @ B, "sd": distances_of(T - score_center, score_covariance),
            "od": np.linalg.norm(D - T @ L.T, axis=1), "rd": distances_of(Y - offset - D @ B, residual_covariance),
        }

    own = looked_at(X, Y)
    limits = {"score": np.sqrt(chi2.ppf(confidence, a)), "orthogonal": distance_limit(own["od"], h, confidence), "response": np.sqrt(chi2.ppf(confidence, q))}
    out.update(
        robustComponents=k, h=h, kept=kept, center=middle, offset=offset, B=B, R=R, L=L, score_center=score_center, score_covariance=score_covariance,
        residual_covariance=residual_covariance, limits=limits, own=own, look=looked_at,
        inliers=(own["od"] <= limits["orthogonal"]) & (own["rd"] <= limits["response"]),
    )
    return out


def outlier_map(m, looks, confidence):
    """Hubert and Vanden Branden's outlier maps at another level, for the first response: squared distances over their squared limits, and where each sample lies."""
    a = m["R"].shape[1]
    sd_limit, od_limit = np.sqrt(chi2.ppf(confidence, a)), distance_limit(m["own"]["od"], m["h"], confidence)
    r_limit = np.sqrt(chi2.ppf(confidence, 1))
    rows = []
    for d, y in looks:
        for sd, od, r in zip(d["sd"], d["od"], (y[:, 0] - d["predicted"][:, 0]) / np.sqrt(m["residual_covariance"][0, 0])):
            far, off, wrong = sd > sd_limit, od > od_limit, abs(r) > r_limit
            place = ("bad-leverage" if far else "vertical-outlier") if wrong else "spectral-residual" if off else "good-leverage" if far else "inlier"
            rows.append([float((sd / sd_limit) ** 2), float((od / od_limit) ** 2), float(r), place])
    return {"confidence": confidence, "limits": [float(sd_limit), float(od_limit), float(r_limit)], "rows": rows}


def path(m, X, confidence):
    """Q and T2 with the first 1, 2, ... components, and the percentile of the rows."""
    D = X - m["center"]
    Q, T2 = [], []
    for a in range(1, m["R"].shape[1] + 1):
        T = D @ m["R"][:, :a]
        Q.append(np.sum((D - T @ m["L"][:, :a].T) ** 2, axis=1))
        T2.append(distances_of(T - m["score_center"][:a], m["score_covariance"][:a, :a]) ** 2)
    return {"q": np.array(Q).T.tolist(), "t2": np.array(T2).T.tolist(), "qLimit": np.quantile(Q, confidence, axis=1).tolist(), "t2Limit": np.quantile(T2, confidence, axis=1).tolist()}


# ------------------------------------------------------------------ the data
def beer(what="X"):
    study = json.loads((ROOT / "web/data/beer.json").read_text())
    return [np.array(study[role][what]) for role in ("calibration", "test")], np.array(study["axis"])


def planted(X, places):
    """A band that no beer has (as wide as 40 points, 0.1 high) in some spectra."""
    X = X.copy()
    j = np.arange(X.shape[1])
    X[places] += 0.1 * np.exp(-(((j - 300) / 40) ** 2))
    return X


def cloud(seed, n, p, spreads, outliers, shift, digits):
    """Rows about a plane, the last ones moved, rounded so that the fixture holds them exactly."""
    rng = np.random.default_rng(seed)
    Q = np.linalg.qr(rng.normal(size=(p, p)))[0]
    X = rng.normal(size=(n, p)) * np.array(spreads) @ Q.T + 3
    X[n - outliers:] += shift * Q[:, p - 1]
    return np.round(X, digits)


def told(result, X, fresh):
    """What the fixture keeps: scores of all rows and of fresh ones say where the plane is, some variables where its vectors are."""
    P, center = result["loadings"], result["center"]
    some = np.unique(np.linspace(0, X.shape[1] - 1, 30).round().astype(int))
    D = fresh - center
    rows = lambda flags: np.flatnonzero(flags).tolist()
    return {
        "rank": result["rank"], "route": result["route"], "h": result["h"], "directions": result["directions"],
        "initial": result["initial"].tolist(), "refined": rows(result["refined"]), "kept": rows(result["kept"]), "outliers": rows(~result["inliers"]),
        "limits": [float(v) for v in result["limits"]], "variances": result["variances"].tolist(),
        "variables": some.tolist(), "center": center[some].tolist(), "loadings": P[some].tolist(),
        "sd": result["sd"].tolist(), "od": result["od"].tolist(), "scores": ((X - center) @ P).tolist(),
        "fresh": {"scores": (D @ P).tolist(), "sd": np.sqrt(np.sum((D @ P) ** 2 / result["variances"], axis=1)).tolist(), "od": off_the_plane(D, P).tolist()},
    }


def angle(P, Q):
    """Largest angle between two planes, in degrees."""
    return float(np.degrees(np.arcsin(min(1.0, np.linalg.norm(P - Q @ (Q.T @ P), 2)))))


def main():
    (calibration, test), _ = beer()
    places = [3, 11, 19, 27, 35]
    with_band = planted(calibration, places)
    data = {
        "beer": (calibration, test),
        "beer with a band": (with_band, planted(test, [0, 10])),
        "cloud": (cloud(1, 80, 6, [3, 1.5, 0.05, 0.05, 0.05, 0.05], 15, 4, 4),) * 2,
        "long": (cloud(2, 1600, 3, [2, 1, 0.2], 200, 3, 2),) * 2,
        "coarse": (np.minimum(cloud(3, 90, 4, [2, 1, 0.6, 0.6], 12, 6, 0), 6.0),) * 2,
    }
    cases = []
    for name, options in [
        ("beer", {"k": 1}), ("beer", {"k": 2}), ("beer", {"k": 3}), ("beer", {"k": 4, "alpha": 0.5}), ("beer", {"k": 3, "alpha": 0.9, "seed": 7, "trials": 60}),
        ("beer", {"k": 2, "trials": 1000, "confidence": 0.9}), ("beer", {"k": 3, "alpha": 1}),
        ("beer with a band", {"k": 2}), ("beer with a band", {"k": 3, "seed": 5}), ("beer with a band", {"k": 3, "alpha": 1}),
        ("cloud", {"k": 2}), ("cloud", {"k": 2, "use_mcd": False}), ("cloud", {"k": 1, "alpha": 0.6, "seed": 4}), ("cloud", {"k": 2, "alpha": 1}),
        ("long", {"k": 2}), ("coarse", {"k": 2}), ("coarse", {"k": 3, "alpha": 0.5, "seed": 2}),
    ]:
        X, fresh = data[name]
        result = robpca(X, **options)
        cases.append({"data": name, "options": options, **told(result, X, fresh[:20])})
        print(f"{name} {options}: {result['route']}, h {result['h']}, outliers {np.flatnonzero(~result['inliers']).tolist()[:12]}")

    # FAST-MCD where h samples or more lie on a hyperplane, or at one place.
    rng = np.random.default_rng(31)
    flat = np.round(rng.normal(size=(40, 3)) * [4, 3, 2])
    flat[:33, 2] = flat[:33, 0] - 2 * flat[:33, 1]
    same = np.round(rng.normal(size=(40, 2)) * 3)
    same[:35] = same[0]
    exact = []
    for name, X, h, seed in [("on a plane", flat, 30, 0), ("on a plane", flat, 30, 6), ("at one place", same, 30, 0), ("at one place", same, 30, 8)]:
        r = fast_mcd(X, h, 40, Stream(seed))
        exact.append({"name": name, "X": X.tolist(), "h": h, "trials": 40, "seed": seed, "exact": bool(r["exact"]), "subset": r["subset"].tolist(), "kept": np.flatnonzero(r["kept"]).tolist(), "center": r["center"].tolist(), "covariance": r["covariance"].tolist()})
        print(f"{name}, seed {seed}: exact fit {r['exact']}, {r['kept'].sum()} rows kept")

    # Every subset of h samples.
    exhaustive = []
    for seed, n, p, h in [(11, 14, 2, 9), (12, 15, 3, 10), (13, 13, 2, 7)]:
        X = np.round(np.random.default_rng(seed).normal(size=(n, p)), 3)
        X[-3:] = np.round(X[-3:] + 4, 3)
        best = min(itertools.combinations(range(n), h), key=lambda rows: np.linalg.slogdet(np.atleast_2d(np.cov(X[list(rows)], rowvar=False, ddof=0)))[1])
        rows = list(best)
        exhaustive.append({"X": X.tolist(), "h": h, "subset": rows, "center": X[rows].mean(axis=0).tolist(), "logDeterminant": float(np.linalg.slogdet(np.cov(X[rows], rowvar=False, ddof=0))[1])})

    # scikit-learn's own search.
    from sklearn.covariance import fast_mcd as sklearn_mcd
    X = cloud(21, 120, 4, [3, 2, 1, 0.5], 25, 6, 3)
    runs = [sklearn_mcd(X, support_fraction=0.75, random_state=state) for state in range(20)]
    volumes = [float(np.linalg.slogdet(np.cov(X[run[2]], rowvar=False, ddof=0))[1]) for run in runs]
    location, covariance, support, _ = runs[int(np.argmin(volumes))]
    by_sklearn = {"X": X.tolist(), "h": int(support.sum()), "subset": np.flatnonzero(support).tolist(), "center": location.tolist(), "covariance": covariance.tolist(), "logDeterminants": volumes}
    print(f"scikit-learn: {np.sum(np.isclose(volumes, min(volumes)))} of 20 random states end at its best subset")

    # Other seeds.
    seeds = []
    for name, k in [("beer", 2), ("beer", 3), ("beer with a band", 2), ("beer with a band", 3)]:
        X = data[name][0]
        runs = [robpca(X, k, seed=seed) for seed in range(10)]
        seeds.append({
            "data": name, "k": k,
            "outliers": [np.flatnonzero(~r["inliers"]).tolist() for r in runs],
            "angles": [angle(runs[0]["loadings"], r["loadings"]) for r in runs],
        })
        print(name, k, seeds[-1]["outliers"], np.round(seeds[-1]["angles"], 2).tolist())

    out = {
        "note": "Written by tools/make_robust_reference.py; see there. Rows and variables count from 0.",
        "band": {"rows": {"calibration": places, "test": [0, 10]}, "center": 300, "width": 40, "height": 0.1},
        "data": {name: X.tolist() for name, (X, _) in data.items() if not name.startswith("beer")},
        "cases": cases, "exact": exact, "exhaustive": exhaustive, "sklearn": by_sklearn, "seeds": seeds,
    }
    write("robust_reference.json", out)


def write(name, out):
    target = ROOT / "crates/patworks-core/tests/fixtures" / name
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {name}: {target.stat().st_size} bytes, {len(out['cases'])} cases")


def two_responses():
    """80 samples of 6 variables and 2 responses; 8 with wrong responses, 6 with wrong variables too."""
    X = cloud(41, 80, 6, [3, 2, 1, 0.3, 0.3, 0.3], 6, 5, 3)
    rng = np.random.default_rng(42)
    Y = X @ np.array([[1.0, -0.5], [0.5, 2], [-1, 0.3], [0.2, 0.1], [0, 1], [0.7, -1]]) + [4, -20] + rng.normal(size=(80, 2)) * [0.2, 0.4]
    Y[60:68] += [5, -8]
    Y[74:] -= [9, 0]
    return X, np.round(Y, 3)


def robust_pls():
    (calibration, test), _ = beer()
    (y, y_test), _ = beer("y")
    band = [3, 11, 19, 27, 35]
    wrong = [0, 9, 18, 30]
    with_band = planted(calibration, band)
    y_wrong = y.copy()
    y_wrong[wrong] = np.round(y_wrong[wrong] + [3, -3, 3, -3], 2)
    small, responses = two_responses()
    long = cloud(43, 1600, 3, [2, 1, 0.5], 150, 4, 2)
    y_long = np.round(long @ [1, -1, 0.5] + np.random.default_rng(44).normal(size=1600) * 0.3, 2)
    y_long[-150:] += 6
    data = {
        "beer": (calibration, y[:, None], test, y_test[:, None]),
        "beer with wrong values": (calibration, y_wrong[:, None], test, y_test[:, None]),
        "beer with a band": (with_band, y[:, None], planted(test, [0, 10]), y_test[:, None]),
        "beer with both": (with_band, y_wrong[:, None], planted(test, [0, 10]), y_test[:, None]),
        "two responses": (small, responses, small[::7] + 0.5, responses[::7]),
        "long": (long, y_long[:, None], long[:10] - 0.25, y_long[:10, None]),
    }
    from sklearn.cross_decomposition import PLSRegression
    cases = []
    for name, options in [
        ("beer", {"a": 1}), ("beer", {"a": 2}), ("beer", {"a": 4}), ("beer", {"a": 3, "alpha": 0.5}), ("beer", {"a": 3, "alpha": 0.9, "seed": 7, "trials": 60}),
        ("beer", {"a": 2, "robust": 4, "confidence": 0.9}), ("beer", {"a": 4, "alpha": 1}),
        ("beer with wrong values", {"a": 3}), ("beer with wrong values", {"a": 3, "alpha": 1}), ("beer with a band", {"a": 3}), ("beer with both", {"a": 3}), ("beer with both", {"a": 4, "seed": 3, "alpha": 0.6}),
        ("two responses", {"a": 3}), ("two responses", {"a": 2, "robust": 5, "alpha": 0.6, "seed": 2}), ("two responses", {"a": 3, "alpha": 1}),
        ("long", {"a": 2}),
    ]:
        X, Y, fresh, y_fresh = data[name]
        m = rsimpls(X, Y, **options)
        some = np.unique(np.linspace(0, X.shape[1] - 1, 20).round().astype(int))
        own, new = m["own"], m["look"](fresh, y_fresh)
        rows = lambda flags: np.flatnonzero(flags).tolist()
        listed = lambda d: {key: value.tolist() for key, value in d.items()}
        case = {
            "data": name, "options": options, **{key: m[key] for key in ("rank", "jointRank", "route", "jointH", "h", "robustComponents")},
            "kept": rows(m["kept"]), "outliers": rows(~m["inliers"]), "limits": [float(m["limits"][key]) for key in ("score", "orthogonal", "response")],
            "variables": some.tolist(), "center": m["center"][some].tolist(), "coef": m["B"][some].tolist(), "rotations": m["R"][some].tolist(), "loadings": m["L"][some].tolist(),
            "offset": m["offset"].tolist(), "intercept": (m["offset"] - m["center"] @ m["B"]).tolist(), "scoreCenter": m["score_center"].tolist(), "scoreCovariance": m["score_covariance"].tolist(), "residualCovariance": m["residual_covariance"].tolist(),
            "own": listed(own), "fresh": listed(new), "map": outlier_map(m, [(own, Y), (new, y_fresh)], 0.95), "path": {"own": path(m, X, 0.95), "fresh": path(m, fresh, 0.95)},
        }
        if options.get("alpha") == 1 and Y.shape[1] == 1:
            case["byNipals"] = PLSRegression(n_components=options["a"], scale=False).fit(X, Y).predict(fresh).ravel().tolist()
        if name == "long":
            case["own"] = {key: value[::40] for key, value in case["own"].items()}
            case["path"]["own"] = {key: value[::40] if key in ("q", "t2") else value for key, value in case["path"]["own"].items()}
            case["map"]["rows"] = case["map"]["rows"][:1600:40] + case["map"]["rows"][1600:]
        cases.append(case)
        print(f"{name} {options}: {m['route']}, {m['robustComponents']} joint components, h {m['h']}, outliers {rows(~m['inliers'])[:12]}")
        if name == "beer with wrong values" or name == "beer with both":
            print("   error on the test beers", np.sqrt(np.mean((new["predicted"] - y_fresh) ** 2)))

    seeds = []
    for name, a in [("beer", 2), ("beer", 3), ("beer with wrong values", 3), ("beer with both", 3)]:
        X, Y, fresh, _ = data[name]
        runs = [rsimpls(X, Y, a, seed=seed) for seed in range(10)]
        predictions = np.array([r["look"](fresh, np.zeros((len(fresh), 1)))["predicted"][:, 0] for r in runs])
        seeds.append({"data": name, "a": a, "outliers": [np.flatnonzero(~r["inliers"]).tolist() for r in runs], "predicted": predictions.tolist()})
        print(name, a, seeds[-1]["outliers"], "largest spread of a prediction", np.ptp(predictions, axis=0).max())

    write("robust_pls_reference.json", {
        "note": "Written by tools/make_robust_reference.py; see there. Rows and variables count from 0.",
        "band": {"rows": {"calibration": band, "test": [0, 10]}, "center": 300, "width": 40, "height": 0.1},
        "wrong": {"rows": wrong, "values": y_wrong[wrong].tolist()},
        "data": {name: {"X": data[name][0].tolist(), "Y": data[name][1].tolist(), "fresh": data[name][2].tolist(), "freshY": data[name][3].tolist()} for name in ("two responses", "long")},
        "cases": cases, "seeds": seeds,
    })


if __name__ == "__main__":
    main()
    robust_pls()

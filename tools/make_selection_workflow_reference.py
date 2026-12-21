#!/usr/bin/env python3
"""Independent Python reference for the selection workflows: CovSel, rPLS,
plsSelectionWorkflow scores, nextReferenceSample, selectAssayBatch,
sampleParameters, the randomSearch and selectionStability draws, the
stability summaries and screenPLS, on beer.

    python3 -I tools/make_selection_workflow_reference.py

Writes crates/patworks-core/tests/fixtures/selection_workflows_reference.json,
read by crates/patworks-core/tests/selection_workflows_reference.rs and
tools/check_selection_workflows.mjs. Written from the PATworks .m files
(commit 987286c) and the papers, sharing no code with the port:

  CovSel        Roger et al. (2011) with the simultaneous least-squares
                projector of CovSelSelectorTest's independent check: at step
                k the residual of the centred X after regressing it on the
                k - 1 chosen original columns (numpy.linalg.lstsq), its
                covariance with the centred, SD-scaled, sqrt(weight)-weighted
                responses, the largest sum of squares wins.
  rPLS          Rinnan et al. (2014): textbook deflation NIPALS PLS1 on the
                weighted spectra, weights times |b|, divided by their maximum.
  PLS scores    the definitions of PLSSelectionWorkflowTest's referenceScores
                (VIP of Wold et al., Rajalahti's selectivity ratio of the
                centred data, |b| sd(x) / sd(y)) on a deflation NIPALS.
  iGS           Wu, Lin and Huang (2019): Euclidean distances
                (numpy.linalg.norm), the minimum over calibration specimens
                of dx * dy (or dx, dy), the largest wins, ties by pool order;
                replicate scans averaged.
  assay batch   selectAssayBatch.m's description: Gaussian kernel
                exp(-d^2 / (2 median(d^2 > 0))) of explicit squared
                distances, predictive variance 1 - k' (K + noise I)^-1 k by
                scipy.linalg.cho_factor/cho_solve, times var(y);
                farthest-point seeds from the most uncertain specimen,
                nearest-seed clusters, silhouette (b - a) / max(a, b), merit
                variance (1 + s) / 2.
  draws         MATLAB's RandStream('mt19937ar', Seed): NumPy
                RandomState(seed) (seed 0 read as 5489, MATLAB's default
                state), rand = random_sample. sampleParameters: one
                rand(1, N) per setting in order, PATworks' maps. The port's
                stand-in for randperm(n, k): the first k of argsort(rand(1, n))
                (stable); subsamples: those units' rows, ascending.
  stability     frequencies, Jaccard (|A & B| / |A | B|, 1 for two empty
                sets), the mean above the diagonal, Nogueira, Sechidis and
                Brown (2018) eq. 2 (Phi = 1 - mean(s_f^2) / (kbar/p (1 -
                kbar/p)), s_f^2 = M/(M-1) p_f (1 - p_f)), per band too.
  screenPLS     runScreen.m / evaluateScreeningUnit.m: every pipeline (grid
                order, first stage fastest) fitted on all rows and on each
                training fold (SNV, scipy savgol_filter(mode="nearest"), MSC
                on the training mean, centring and autoscaling on the
                training rows, VIP top-K selection on a deflation NIPALS),
                PLS by ikpls (algorithm 1, centred, unscaled) with the
                largest count, RMSEC, RMSECV and the CV statistics of
                quickR2 / quickSlopeSyx (or metrics.evaluate's weighted
                formulas), the Pareto front, the sweet spot and the rank as
                Python tuple sorts.
"""
import json
import pathlib

import numpy as np
from ikpls.numpy import PLS
from scipy.linalg import cho_factor, cho_solve
from scipy.signal import savgol_filter

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
CAL_X = np.array(beer["calibration"]["X"], dtype=float)
CAL_Y = np.array(beer["calibration"]["y"], dtype=float)
TEST_X = np.array(beer["test"]["X"], dtype=float)
TEST_Y = np.array(beer["test"]["y"], dtype=float)
N, P = CAL_X.shape


def nan_to_none(value):
    if isinstance(value, float) and not np.isfinite(value):
        return None
    if isinstance(value, dict):
        return {k: nan_to_none(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [nan_to_none(v) for v in value]
    if isinstance(value, np.ndarray):
        return nan_to_none(value.tolist())
    if isinstance(value, np.bool_):
        return bool(value)
    if isinstance(value, (np.floating, np.integer)):
        return nan_to_none(value.item())
    return value


def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True)


def nipals(X, y, A):
    """Deflation NIPALS PLS1 on centred X, y: W, P, T, q and coefficients (X units)."""
    xm = X.mean(axis=0)
    E = X - xm
    f = y - y.mean()
    n, p = X.shape
    W = np.zeros((p, A))
    Pl = np.zeros((p, A))
    T = np.zeros((n, A))
    q = np.zeros(A)
    for a in range(A):
        w = E.T @ f
        w = w / np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        Pl[:, a] = E.T @ t / tt
        q[a] = f @ t / tt
        E = E - np.outer(t, Pl[:, a])
        f = f - t * q[a]
        W[:, a], T[:, a] = w, t
    coef = W @ np.linalg.solve(Pl.T @ W, q)
    return W, Pl, T, q, coef


# ------------------------------------------------------------------ CovSel

def covsel(X, Y, top_k, scale=True, weights=None):
    n = X.shape[0]
    Xc = X - X.mean(axis=0)
    Yc = Y - Y.mean(axis=0)
    sd = Yc.std(axis=0, ddof=1) if scale else np.ones(Y.shape[1])
    sd = np.where(sd == 0, 1.0, sd)
    w = np.ones(Y.shape[1]) if weights is None else np.asarray(weights, float)
    targets = Yc / sd
    order, contributions, gaps = [], [], []
    for _ in range(top_k):
        residual = Xc
        if order:
            prior = Xc[:, order]
            residual = Xc - prior @ np.linalg.lstsq(prior, Xc, rcond=None)[0]
        contrib = (residual.T @ targets / (n - 1)) ** 2 * w
        total = contrib.sum(axis=1)
        total[order] = -np.inf
        ranked = np.argsort(-total, kind="stable")
        order.append(int(ranked[0]))
        contributions.append(contrib[ranked[0]].tolist())
        gaps.append(float((total[ranked[0]] - total[ranked[1]]) / total[ranked[0]]))
    return {"order": order, "contributions": contributions, "responseScale": sd.tolist(), "relativeGap": min(gaps)}


def covsel_cases():
    y2 = CAL_X[:, 200:220].mean(axis=1) * 100.0
    Y = np.column_stack([CAL_Y, y2])
    S = snv(CAL_X)
    cases = []
    for name, X, Yv, opts in [
        ("raw, one response, 12", CAL_X, CAL_Y[:, None], {"topK": 12}),
        ("SNV, one response, 15", S, CAL_Y[:, None], {"topK": 15}),
        ("raw, two responses scaled, 10", CAL_X, Y, {"topK": 10}),
        ("raw, two responses unscaled, 8", CAL_X, Y, {"topK": 8, "scaleResponses": False}),
        ("SNV, two responses weighted 1:3, 10", S, Y, {"topK": 10, "responseWeights": [1, 3]}),
    ]:
        ref = covsel(X, Yv, opts["topK"], opts.get("scaleResponses", True), opts.get("responseWeights"))
        cases.append({"name": name, "snv": X is S, "responses": Yv.tolist(), "options": opts, "expect": ref})
    return cases


# ------------------------------------------------------------------ rPLS

def rpls(X, y, A=2, iters=8, threshold=0.01, tol=1e-8):
    weights = np.ones(X.shape[1])
    path = [weights.copy()]
    converged = False
    for _ in range(iters):
        coef = nipals(X * weights, y, A)[4]
        updated = weights * np.abs(coef)
        updated = updated / updated.max()
        path.append(updated)
        converged = bool(np.max(np.abs(updated - weights)) <= tol)
        weights = updated
        if converged:
            break
    final = path[-1]
    margin = float(np.min(np.abs(final - threshold)))
    return {"weightPath": np.array(path).tolist(), "converged": converged, "support": (final >= threshold).tolist(),
            "thresholdMargin": margin}


def rpls_cases():
    S = snv(CAL_X)
    return [{"name": name, "snv": snvd, "options": opts,
             "expect": rpls(S if snvd else CAL_X, CAL_Y, opts.get("numComponents", 2), opts.get("maxIterations", 8),
                            opts.get("threshold", 0.01))}
            for name, snvd, opts in [("raw defaults", False, {}),
                                     ("SNV, 3 LV, 4 rounds, 0.05", True, {"numComponents": 3, "maxIterations": 4, "threshold": 0.05}),
                                     ("raw, 1 LV, 3 rounds", False, {"numComponents": 1, "maxIterations": 3, "threshold": 0.2})]]


# ------------------------------------------------------ PLS selection scores

def reference_scores(X, y, A, scale, method):
    n, p = X.shape
    xm, ym = X.mean(axis=0), y.mean()
    sx = X.std(axis=0, ddof=1) if scale else np.ones(p)
    sy = y.std(ddof=1) if scale else 1.0
    W, Pl, T, q, coef_s = nipals((X - xm) / sx, (y - ym) / sy, A)
    coefficients = coef_s / sx * sy
    if method == "vip":
        explained = q ** 2 * np.sum(T ** 2, axis=0)
        return np.sqrt(p * np.sum(explained * W ** 2, axis=1) / explained.sum())
    if method == "coefficient":
        return np.abs(coefficients) * X.std(axis=0, ddof=1) / y.std(ddof=1)
    Xc = X - xm
    target = Xc @ (coefficients / np.linalg.norm(coefficients))
    explained = (Xc.T @ target) ** 2 / (target @ target)
    total = np.sum(Xc ** 2, axis=0)
    return explained / (total - explained)


def top_k_mask(scores, k):
    order = np.argsort(-scores, kind="stable")
    mask = np.zeros(scores.size, bool)
    mask[order[:k]] = True
    gap = float(scores[order[k - 1]] - scores[order[k]]) / float(scores[order[0]])
    return mask, gap


def workflow_cases():
    cases = []
    for method in ["vip", "sr", "coefficient"]:
        for scale in [False, True]:
            s = reference_scores(CAL_X, CAL_Y, 3, scale, method)
            mask, gap = top_k_mask(s, 25)
            cases.append({"name": f"{method}, scale {scale}", "options": {"method": method, "numComponents": 3, "scale": scale, "topK": 25},
                          "expect": {"scores": s.tolist(), "support": mask.tolist(), "relativeGap": gap}})
    s = reference_scores(CAL_X, CAL_Y, 2, False, "vip")
    cases.append({"name": "vip defaults (> 1)", "options": {}, "expect": {"scores": s.tolist(), "support": (s > 1).tolist(),
                                                                          "relativeGap": float(np.min(np.abs(s - 1)))}})
    return cases


# ------------------------------------------------------------ acquisition

def pca_scores(Xc_ref, X, k):
    mean = Xc_ref.mean(axis=0)
    _, _, vt = np.linalg.svd(Xc_ref - mean, full_matrices=False)
    return (X - mean) @ vt[:k].T


def igs(xcal, ycal, xpool, pred, method, cal_groups=None, pool_groups=None):
    def average(X, v, groups):
        if groups is None:
            return X, v, list(range(len(X))), [1] * len(X)
        labels = list(dict.fromkeys(groups))
        g = np.array([labels.index(x) for x in groups])
        return (np.array([X[g == k].mean(axis=0) for k in range(len(labels))]),
                np.array([v[g == k].mean() for k in range(len(labels))]), labels,
                [int(np.sum(g == k)) for k in range(len(labels))])
    C, cy, cal_ids, _ = average(xcal, ycal, cal_groups)
    Q, qy, pool_ids, counts = average(xpool, pred, pool_groups)
    dx = np.linalg.norm(Q[:, None, :] - C[None, :, :], axis=2)
    dy = np.abs(qy[:, None] - cy[None, :])
    d = {"igs": dx * dy, "gsx": dx, "gsy": dy}[method]
    limiting = np.argmin(d, axis=1)
    score = d[np.arange(len(Q)), limiting]
    order = sorted(range(len(Q)), key=lambda i: (-score[i], i))
    chosen = order[0]
    rows = [i for i in range(len(xpool)) if (pool_groups is None and i == chosen) or (pool_groups is not None and pool_ids.index(pool_groups[i]) == chosen)]
    return {"rows": rows, "poolUnit": order, "score": score[order].tolist(),
            "limiting": [int(limiting[i]) for i in order], "scanCount": [counts[i] for i in order],
            "predicted": qy[order].tolist(),
            "predictorDistance": dx[order, limiting[order]].tolist(), "responseDistance": dy[order, limiting[order]].tolist()}


def acquisition_cases():
    xcal = pca_scores(CAL_X, CAL_X, 5)
    xpool = pca_scores(CAL_X, TEST_X, 5)
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
    model.fit(CAL_X, CAL_Y, 3)
    pred = model.predict(TEST_X, n_components=3).ravel()
    groups = [f"S{i // 2}" for i in range(len(TEST_X))]
    cases = []
    for method in ["igs", "gsx", "gsy"]:
        cases.append({"name": method, "method": method, "expect": igs(xcal, CAL_Y, xpool, pred, method)})
    cases.append({"name": "igs, pool scans paired into specimens", "method": "igs", "poolGroups": groups,
                  "calibrationGroups": [f"C{i}" for i in range(len(CAL_X))],
                  "expect": igs(xcal, CAL_Y, xpool, pred, "igs", [f"C{i}" for i in range(len(CAL_X))], groups)})
    return {"xCal": xcal.tolist(), "xPool": xpool.tolist(), "predicted": pred.tolist(), "cases": cases}


def assay_batch(X, y, pool, ids, k, noise=0.01):
    labels = list(dict.fromkeys(ids))
    g = np.array([labels.index(v) for v in ids])
    pool = np.array([pool[g == j].mean(axis=0) for j in range(len(labels))])
    center = X.mean(axis=0)
    Xc, Pc = X - center, pool - center
    d2 = ((Xc[:, None, :] - Xc[None, :, :]) ** 2).sum(axis=2)
    length2 = np.median(d2[d2 > 0])
    K = np.exp(-d2 / (2 * length2)) + noise * np.eye(len(X))
    cross = np.exp(-((Xc[:, None, :] - Pc[None, :, :]) ** 2).sum(axis=2) / (2 * length2))
    variance = np.maximum(0, 1 - np.sum(cross * cho_solve(cho_factor(K, lower=True), cross), axis=0)) * np.var(y, ddof=1)
    D = np.sqrt(((Pc[:, None, :] - Pc[None, :, :]) ** 2).sum(axis=2))
    m = len(labels)
    seeds = [int(np.argmax(variance))]
    while len(seeds) < k:
        nearest = D[:, seeds].min(axis=1)
        nearest[seeds] = -np.inf
        seeds.append(int(np.argmax(nearest)))
    cluster = np.argmin(D[:, seeds], axis=1)
    cluster[seeds] = np.arange(k)
    silhouette = np.zeros(m)
    choice = []
    for j in range(k):
        members = np.flatnonzero(cluster == j)
        if k > 1 and len(members) > 1:
            for i in members:
                a = D[i, members].sum() / (len(members) - 1)
                b = min(D[i, cluster == h].mean() for h in range(k) if h != j)
                silhouette[i] = (b - a) / max(a, b, np.finfo(float).eps)
        merit = variance[members] * (1 + silhouette[members]) / 2
        choice.append(int(members[np.argmax(merit)]))
    return {"ids": [labels[c] for c in choice], "cluster": cluster.tolist(), "predictiveVariance": variance.tolist(),
            "silhouette": silhouette.tolist(), "selected": [i in choice for i in range(m)], "labels": labels}


def assay_cases():
    ids = [f"S{i // 2}" for i in range(len(TEST_X))]
    S = snv(CAL_X)
    return [{"name": "raw spectra, pairs, 4", "snv": False, "ids": ids, "batchSize": 4, "expect": assay_batch(CAL_X, CAL_Y, TEST_X, ids, 4)},
            {"name": "SNV spectra, scans, 6", "snv": True, "ids": [f"T{i}" for i in range(len(TEST_X))], "batchSize": 6,
             "expect": assay_batch(S, CAL_Y, snv(TEST_X), [f"T{i}" for i in range(len(TEST_X))], 6)},
            {"name": "raw spectra, pairs, 1, noise 0.1", "snv": False, "ids": ids, "batchSize": 1, "noise": 0.1,
             "expect": assay_batch(CAL_X, CAL_Y, TEST_X, ids, 1, 0.1)}]


# ------------------------------------------------------------------ draws

def stream_of(seed):
    """RandStream('mt19937ar', 'Seed', seed): seed 0 is MATLAB's default state 5489."""
    return np.random.RandomState(5489 if seed == 0 else seed)


def sample_parameters(descriptors, count, seed):
    stream = stream_of(seed)
    out = [dict() for _ in range(count)]
    for name, d in descriptors.items():
        u = stream.random_sample(count)
        t = d["type"]
        if t == "categorical":
            v = [d["values"][int(np.floor(x * len(d["values"])))] for x in u]
        elif t == "integer":
            v = (d["lower"] + np.floor(u * (d["upper"] - d["lower"] + 1))).tolist()
        elif t == "uniform":
            v = (d["lower"] * (1 - u) + d["upper"] * u).tolist()
        else:
            v = np.minimum(np.maximum(np.exp(np.log(d["lower"]) * (1 - u) + np.log(d["upper"]) * u), d["lower"]), d["upper"]).tolist()
        for row, value in zip(out, v):
            row[name] = value
    return out


def subset(stream, n, k):
    return np.argsort(stream.random_sample(n), kind="stable")[:k].tolist()


def draw_cases():
    descriptors = {"Components": {"type": "integer", "lower": 1, "upper": 4},
                   "Lambda": {"type": "loguniform", "lower": 1e-3, "upper": 1e3},
                   "Shift": {"type": "uniform", "lower": -2, "upper": 3},
                   "Scheme": {"type": "categorical", "values": ["a", "b"]}}
    sp = [{"descriptors": descriptors, "numCandidates": n, "seed": s, "expect": sample_parameters(descriptors, n, s)}
          for n, s in [(24, 53), (500, 12), (7, 0), (10, 2300)]]
    rs = [{"n": n, "k": k, "seed": s, "expect": subset(stream_of(s), n, k)} for n, k, s in [(6, 3, 17), (40, 10, 2300), (5, 4, 23)]]
    res = []
    for units, b, frac, seed in [(list(range(40)), 20, 0.75, 2300), (np.repeat(np.arange(8), 3).tolist(), 12, 0.5, 20),
                                 (list(range(10)), 5, 0.3, 7)]:
        stream = stream_of(seed)
        count = max(units) + 1
        take = max(1, int(np.floor(frac * count)))
        rows = []
        for _ in range(b):
            chosen = set(subset(stream, count, take))
            rows.append([i for i, u in enumerate(units) if u in chosen])
        res.append({"units": units, "numResamples": b, "sampleFraction": frac, "seed": seed, "expect": rows})
    return {"sampleParameters": sp, "randomSearch": rs, "stabilityResamples": res}


# ------------------------------------------------------------- stability

def nogueira(freq, m):
    rate = freq.mean()
    if m < 2 or rate <= 0 or rate >= 1:
        return float("nan")
    s2 = m / (m - 1) * freq * (1 - freq)
    return float(1 - s2.mean() / (rate * (1 - rate)))


def stability_summary(masks, bands=None):
    M = np.array(masks, dtype=bool)
    m = len(M)
    freq = M.mean(axis=0)
    J = np.ones((m, m))
    for a in range(m):
        for b in range(m):
            union = np.sum(M[a] | M[b])
            if union:
                J[a, b] = np.sum(M[a] & M[b]) / union
    pairs = [J[a, b] for b in range(m) for a in range(b)]
    out = {"frequency": freq.tolist(), "jaccard": J.tolist(), "meanJaccard": float(np.mean(pairs)) if pairs else float("nan"),
           "chanceAdjusted": nogueira(freq, m)}
    if bands is not None:
        labels = list(dict.fromkeys(bands))
        bf = np.array([np.mean([any(M[r, j] for j in range(len(bands)) if bands[j] == lab) for r in range(m)]) for lab in labels])
        out["bandFrequency"] = bf.tolist()
        out["bandChanceAdjusted"] = nogueira(bf, m)
    return out


def stability_cases():
    stream = stream_of(2300)
    resamples = []
    for _ in range(15):
        chosen = set(subset(stream, N, int(np.floor(0.75 * N))))
        resamples.append([i for i in range(N) if i in chosen])
    masks, gaps = [], []
    for rows in resamples:
        s = reference_scores(CAL_X[rows], CAL_Y[rows], 3, False, "vip")
        mask, gap = top_k_mask(s, 40)
        masks.append(mask.tolist())
        gaps.append(gap)
    bands = [f"B{j // 48}" for j in range(P)]
    return {"workflow": {"numComponents": 3, "topK": 40}, "numResamples": 15, "seed": 2300, "bands": bands,
            "expect": {"trainIndices": resamples, "supports": masks, "minRelativeGap": min(gaps), **stability_summary(masks, bands)}}


# ------------------------------------------------------------------ screen

def fit_chain(steps, A, y):
    """Fit `steps` on rows A (responses y); return (transformed A, transform of new rows, kept columns)."""
    funcs = []
    kept = np.arange(A.shape[1])
    cur = A
    for step in steps:
        kind = step[0]
        if kind == "snv":
            f = snv
        elif kind == "sg":
            f = (lambda B, w=step[1], o=step[2], d=step[3]: savgol_filter(B, w, o, deriv=d, mode="nearest", axis=1))
        elif kind == "msc":
            ref = cur.mean(axis=0)

            def f(B, ref=ref):
                coef = np.linalg.lstsq(np.column_stack([np.ones_like(ref), ref]), B.T, rcond=None)[0]
                return (B - coef[0][:, None]) / coef[1][:, None]
        elif kind == "center":
            mu = cur.mean(axis=0)
            f = (lambda B, mu=mu: B - mu)
        elif kind == "auto":
            mu, sd = cur.mean(axis=0), cur.std(axis=0, ddof=1)
            sd = np.where(sd == 0, 1.0, sd)
            f = (lambda B, mu=mu, sd=sd: (B - mu) / sd)
        elif kind == "vip":
            scores = reference_scores(cur, y, step[2], False, "vip")
            cols = np.sort(np.argsort(-scores, kind="stable")[:step[1]])
            kept = kept[cols]
            f = (lambda B, cols=cols: B[:, cols])
        else:
            raise ValueError(kind)
        cur = f(cur)
        funcs.append(f)

    def transform(B):
        for f in funcs:
            B = f(B)
        return B
    return cur, transform, kept.tolist()


def path_predictions(Xtr, ytr, Xte, amax):
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
    model.fit(Xtr, ytr, amax)
    return np.array([model.predict(Xte, n_components=a + 1).ravel() for a in range(amax)])


def statistics(y, cal, cv, w):
    if w is None:
        rms = lambda p: np.sqrt(np.mean((p - y) ** 2))
        e = cv - y
        r2 = lambda p: 1 - np.sum((y - p) ** 2) / np.sum((y - y.mean()) ** 2)
        dy, dp = y - y.mean(), cv - cv.mean()
        slope = np.sum(dy * dp) / np.sum(dy ** 2)
        out = {"rmsec": rms(cal), "rmsecv": rms(cv), "r2Cal": r2(cal), "r2CV": r2(cv), "biasCV": e.mean(),
               "sepCV": e.std(ddof=1), "slopeCV": slope, "syxCV": np.linalg.norm(dp - slope * dy) / np.sqrt(len(y) - 2)}
    else:
        wn = w / w.sum()
        neff = 1 / np.sum(wn ** 2)
        rms = lambda p: np.sqrt(np.sum(wn * (p - y) ** 2))
        mu = np.sum(wn * y)
        r2 = lambda p: 1 - np.sum(wn * (y - p) ** 2) / np.sum(wn * (y - mu) ** 2)
        e = cv - y
        bias = np.sum(wn * e)
        mp = np.sum(wn * cv)
        slope = np.sum(wn * (y - mu) * (cv - mp)) / np.sum(wn * (y - mu) ** 2)
        out = {"rmsec": rms(cal), "rmsecv": rms(cv), "r2Cal": r2(cal), "r2CV": r2(cv), "biasCV": bias,
               "sepCV": np.sqrt(neff / (neff - 1) * np.sum(wn * (e - bias) ** 2)), "slopeCV": slope,
               "syxCV": np.sqrt(neff / (neff - 2) * np.sum(wn * ((cv - mp) - slope * (y - mu)) ** 2))}
    rc, rv = out["rmsec"], out["rmsecv"]
    out["ratio"] = rv / rc if rc > 0 else (1.0 if rv == 0 else float("inf"))
    return out


def screen(pipelines, counts, folds, w=None, tolerance=0.05, max_ratio=1.25, choose="fewest-components", top_k=25):
    y = CAL_Y
    n = len(y)
    fold_ids = np.arange(n) % folds
    models = []
    for steps in pipelines:
        calX, _, kept = fit_chain(steps, CAL_X, y)
        fold_data = []
        for f in range(folds):
            tr, te = np.flatnonzero(fold_ids != f), np.flatnonzero(fold_ids == f)
            Xtr, tf, _ = fit_chain(steps, CAL_X[tr], y[tr])
            fold_data.append((tr, te, Xtr, tf(CAL_X[te])))
        min_dim = min([min(calX.shape)] + [min(d[2].shape) for d in fold_data])
        feasible = [c for c in counts if c <= min_dim]
        amax = max(feasible)
        cal_path = path_predictions(calX, y, calX, amax)
        oof = np.zeros((amax, n))
        for tr, te, Xtr, Xte in fold_data:
            oof[:, te] = path_predictions(Xtr, y[tr], Xte, amax)
        for c in counts:
            if c not in feasible:
                models.append({"status": "failed", "numComponents": c})
                continue
            s = statistics(y, cal_path[c - 1], oof[c - 1], w)
            if w is None:
                fr = [np.sqrt(np.mean((oof[c - 1][fold_ids == f] - y[fold_ids == f]) ** 2)) for f in range(folds)]
            else:
                # A fold with no weight has no RMSE (NaN), as runScreen.m.
                fr = [np.sqrt(np.sum(w[fold_ids == f] * (oof[c - 1][fold_ids == f] - y[fold_ids == f]) ** 2) / np.sum(w[fold_ids == f]))
                      if np.sum(w[fold_ids == f]) > 0 else float("nan") for f in range(folds)]
            models.append({"status": "passed", "numComponents": c, "numVariables": calX.shape[1], "support": kept,
                           "foldRmse": fr, **s})
    passed = [i for i, m in enumerate(models) if m["status"] == "passed" and np.isfinite(m["rmsecv"]) and np.isfinite(m["ratio"])]
    eff = {i: max(1.0, models[i]["ratio"]) for i in passed}
    pareto = set()
    best = np.inf
    for i in sorted(passed, key=lambda i: (models[i]["rmsecv"], eff[i], models[i]["numComponents"], i)):
        if eff[i] < best - 1e-12:
            pareto.add(i)
            best = eff[i]
    lo = min(passed, key=lambda i: (models[i]["rmsecv"], i))
    if tolerance == "1se":
        # std(foldRMSE, 'omitnan') / sqrt(nnz(isfinite(foldRMSE))): a fold
        # with no weight has a NaN RMSE; MATLAB's std of one value is 0.
        fr = np.array(models[lo]["foldRmse"], float)
        fr = fr[np.isfinite(fr)]
        se = (fr.std(ddof=1) if len(fr) > 1 else 0.0) / np.sqrt(len(fr))
        limit = models[lo]["rmsecv"] + se
        fraction = se / models[lo]["rmsecv"]
    else:
        se = float("nan")
        limit = models[lo]["rmsecv"] * (1 + tolerance)
        fraction = tolerance
    sweet = {i for i in passed if models[i]["rmsecv"] <= limit and models[i]["ratio"] <= max_ratio}
    if not sweet:
        sweet = {i for i in pareto if models[i]["rmsecv"] <= limit}
    if choose == "fewest-components":
        key = lambda i: (i not in sweet, models[i]["numComponents"], models[i]["rmsecv"], eff[i], i)
    else:
        key = lambda i: (i not in sweet, models[i]["rmsecv"], eff[i], models[i]["numComponents"], i)
    ranked = sorted(passed, key=key)
    for i, m in enumerate(models):
        m["isPareto"] = i in pareto
        m["inSweetSpot"] = i in sweet
        m["rank"] = ranked.index(i) + 1 if i in passed else None
    # The elite pool: the top_k ranked models, then the Pareto models in model
    # order, each once (first occurrence kept).
    elite = []
    for i in ranked[:top_k] + sorted(pareto):
        if i not in elite:
            elite.append(i)
    return {"models": models, "best": ranked[0], "minRmsecvModel": lo, "limit": limit, "tolerance": fraction, "standardError": se,
            "eliteIds": elite}


def screen_cases():
    scatter = [(None, []), ("SNV", [("snv",)]), ("MSC", [("msc",)])]
    deriv = [(None, []), ("SavGol(W=11,P=2,D=1)", [("sg", 11, 2, 1)]), ("SavGol(W=15,P=2,D=2)", [("sg", 15, 2, 2)])]
    scaling = [("MeanCenter", [("center",)]), ("AutoScale", [("auto",)])]
    select = [(None, []), ("VIP(TopK=100)", [("vip", 100, 2)])]

    def grid(*stages):
        rows = [[]]
        for stage in stages:  # first stage fastest
            rows = [r + [opt] for opt in stage for r in rows]
        return rows

    def build(rows):
        pipes = [sum((o[1] for o in r), []) for r in rows]
        recipes = [" -> ".join(o[0] for o in r if o[0] is not None) or "Raw" for r in rows]
        return pipes, recipes

    def reorder(rows):
        # grid() appends later stages last but varies the first fastest.
        return rows

    out = []
    rows = grid(scatter, deriv, scaling)
    pipes, recipes = build(rows)
    counts = [1, 2, 3, 4, 5, 6, 7, 8]
    w = np.linspace(0.5, 2.0, N)
    for name, kwargs in [("default", {}), ("lowest-rmsecv", {"choose": "lowest-rmsecv"}), ("1se", {"tolerance": "1se"}),
                         ("loose", {"tolerance": 0.5, "max_ratio": 10, "top_k": 7}), ("weighted", {"w": w}),
                         ("1se, weight on one fold", {"tolerance": "1se", "w": (np.arange(N) % 5 == 0).astype(float)})]:
        ref = screen(pipes, counts, 5, **kwargs)
        out.append({"name": name, "stages": "scatter x derivative x scaling", "recipes": recipes, "components": counts, "folds": 5,
                    "options": {k: v for k, v in kwargs.items() if k != "w"}, "weighted": "w" in kwargs,
                    "weights": kwargs["w"].tolist() if "w" in kwargs else None, "expect": ref})
    rows = grid(scatter[:2], select)
    pipes, recipes = build(rows)
    ref = screen(pipes, [1, 2, 3, 4], 4)
    out.append({"name": "selector stage", "stages": "scatter x selection", "recipes": recipes, "components": [1, 2, 3, 4], "folds": 4,
                "options": {}, "weighted": False, "weights": None, "expect": ref})
    return out


def main() -> None:
    out = {
        "note": "Independent NumPy/SciPy/ikpls reference (tools/make_selection_workflow_reference.py); NaN is null; 0-based.",
        "data": "web/data/beer.json, calibration rows (40) and test rows",
        "covSel": covsel_cases(),
        "recursivePLS": rpls_cases(),
        "plsSelectionWorkflow": workflow_cases(),
        "nextReferenceSample": acquisition_cases(),
        "selectAssayBatch": assay_cases(),
        "draws": draw_cases(),
        "selectionStability": stability_cases(),
        "screenPLS": screen_cases(),
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/selection_workflows_reference.json"
    target.write_text(json.dumps(nan_to_none(out)) + "\n")
    print(f"wrote {target.name}: {len(out['covSel'])} CovSel, {len(out['recursivePLS'])} rPLS, "
          f"{len(out['plsSelectionWorkflow'])} PLS scores, {len(out['nextReferenceSample']['cases'])} iGS, "
          f"{len(out['selectAssayBatch'])} assay batches, {len(out['screenPLS'])} screens")


if __name__ == "__main__":
    main()

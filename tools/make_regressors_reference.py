#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for the wave-7 regressors, on beer.

    python3 -I tools/make_regressors_reference.py

Writes crates/patworks-core/tests/fixtures/regressors_reference.json, read by
crates/patworks-core/tests/regressors_reference.rs and
tools/check_regressors.mjs. Nothing here shares code with the Rust port; it
is written from the definitions (papers cited in the .m files) and, where
PATworks fixes a convention, from the .m files' documented behaviour.
Where an algorithm can be written another way, it is, so that agreement
means more than a transcription:

  data    web/data/beer.json: 40 calibration and 20 test rows, 926 variables.
  PLS1    NIPALS deflating X and y; coefficients W (P'W)^-1 q (Helland 1988).
  Huber   IRLS (Holland & Welsch 1977): weighted PLS1 = NIPALS on the rows
          centred on the weighted mean and scaled by sqrt(w / sum w); Huber
          weights min(1, c s / |r|) with s = MAD / 0.6744897501960817;
          stop when no weight changes by more than the tolerance. One
          calibration reference is moved by +5 so that weights matter.
  KPLS    kernel PLS1 written as a Krylov problem (the conjugate-gradient
          view of PLS): the dual coefficients alpha lie in
          span{y, Kc y, ..., Kc^(A-1) y} and Kc alpha is the projection of
          the centred y on span{Kc y, ..., Kc^A y}; Kc = H K H. Kernels from
          their formulas; the rbf width is median(pdist(Z)) / sqrt(2)
          (scipy.spatial.distance.pdist), the polynomial width the RMS row
          norm.
  LSSVM   the bordered system [0 1'; 1 K + I/gamma] solved by
          numpy.linalg.solve (Suykens & Vandewalle 1999); leave-one-out
          residuals by 40 explicit refits (not the closed form the port
          uses).
  LW-PLS  global PLS1 scores, Euclidean distances to the calibration rows,
          the k nearest, w = exp(-(d - min d) / (std(d) phi)); the local
          model is PLS1 by NIPALS on rows scaled by sqrt(w) about the
          weighted mean (equivalent to Kim et al.'s weighted NIPALS).
  SBC     b = S^-1 g / (g' S^-1 g) with the dense p x p covariance S of the
          noise rows plus ridge * trace(S) / p (Marbach 2005); with k noise
          components, S^+ on the k leading eigenvectors (numpy.linalg.eigh).
  di-PLS  per component the weight vector solves
          (I + gamma |cov(Xs) - cov(Xt)| / y'y) w = Xs' y, |.| the matrix
          absolute value from numpy.linalg.eigh on the full 926 x 926
          problem (the port works in the 60-dimensional span of the rows);
          coefficients W (P'W)^-1 q. Target: the test spectra times 1.03
          plus 0.02 (a simulated domain shift).
  SPORT   raw and SNV views: PLS1 on the first, then PLS1 on the SNV view
          after projecting out the first view's scores, fitted to what the
          first left of y (Roger, Biancolillo & Marini 2020).
  blocks  variables 0-399 and 400-925 as two blocks, each centred and
          divided by sqrt(sum of its column variances), joined, PLS1(4).
  ensemble mean, weighted mean (3:1) and median of PLS1 predictions.
  branches the options the cases above leave at their defaults:
          HuberPLS with Scale (columns divided by the weighted SD
          sqrt(sum w e^2 / (1 - sum w^2)), recomputed every pass) and two
          moved references; KernelPLS rbf on autoscaled spectra; LS-SVM
          without scaling; LW-PLS with distances in (autoscaled) X space,
          and with Mahalanobis distances in score space,
          d^2 = (s - q)' inv(cov(S)) (s - q) by numpy.linalg.inv (the port
          whitens with a Cholesky factor); SBC on autoscaled noise with a
          ridge.
"""
import json
import os
import pathlib

# One BLAS thread: on a shared machine, oversubscribed threads made this take minutes.
for _name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_name, "1")

import numpy as np  # noqa: E402
from scipy.spatial.distance import pdist  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[1]


def nipals(E, f, A):
    """PLS1 by NIPALS on centred E, f: W, P, q, T (columns)."""
    W, P, T, q = [], [], [], []
    for _ in range(A):
        w = E.T @ f
        w = w / np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        p = E.T @ t / tt
        qa = f @ t / tt
        E = E - np.outer(t, p)
        f = f - qa * t
        W.append(w), P.append(p), T.append(t), q.append(qa)
    W, P, T = np.array(W).T, np.array(P).T, np.array(T).T
    return W, P, np.array(q), T


def pls1(X, y, A):
    xm, ym = X.mean(0), y.mean()
    W, P, q, T = nipals(X - xm, y - ym, A)
    b = W @ np.linalg.solve(P.T @ W, q)
    R = W @ np.linalg.inv(P.T @ W)
    return {"coef": b, "intercept": ym - xm @ b, "xm": xm, "R": R, "T": T,
            "predict": lambda Z: Z @ b + (ym - xm @ b), "scores": lambda Z: (Z - xm) @ R}


def snv(A):
    return (A - A.mean(1, keepdims=True)) / A.std(1, keepdims=True)


# ------------------------------------------------------------------ HuberPLS

def huber(X, y, A, c=1.345, max_iter=100, tol=1e-6, scale_x=False):
    n = len(y)
    weights = np.ones(n)
    floor = max(np.finfo(float).tiny, 8 * np.spacing(np.abs(y).max()))
    for it in range(1, max_iter + 1):
        w = weights / weights.sum()
        xm, ym = w @ X, w @ y
        s = np.sqrt(w)[:, None]
        xs = np.ones(X.shape[1])
        if scale_x:
            # The weighted SD with the unbiased-weights correction.
            xs = np.sqrt((w @ (X - xm) ** 2) / (1 - (w ** 2).sum()))
            xs[xs == 0] = 1
        Wv, P, q, _ = nipals(s * (X - xm) / xs, s[:, 0] * (y - ym), A)
        b = Wv @ np.linalg.solve(P.T @ Wv, q) / xs
        r = y - ((X - xm) @ b + ym)
        scale = np.median(np.abs(r - np.median(r))) / 0.6744897501960817
        if scale <= floor:
            scale = np.median(np.abs(r)) / 0.6744897501960817
        scale = max(scale, floor)
        thr = c * scale
        nxt = np.where(np.abs(r) > thr, thr / np.maximum(np.abs(r), 1e-300), 1.0)
        change = np.abs(nxt - weights).max()
        if change <= tol:
            return b, ym - xm @ b, weights, it, True
        weights = nxt
    return b, ym - xm @ b, weights, max_iter, False


# ------------------------------------------------------------------ kernels

def kernel(A, B, kind, s=1.0, degree=2, offset=1.0):
    if kind == "linear":
        return A @ B.T
    if kind == "rbf":
        d2 = ((A[:, None, :] - B[None, :, :]) ** 2).sum(2)
        return np.exp(-d2 / (2 * s * s))
    if kind == "polynomial":
        return (A @ B.T / s ** 2 + offset) ** degree
    if kind == "sigmoid":
        return np.tanh(A @ B.T / s ** 2 + offset)
    raise ValueError(kind)


def auto_width(Z, kind):
    if kind == "rbf":
        return float(np.median(pdist(Z)) / np.sqrt(2))
    if kind == "polynomial":
        return float(np.sqrt((Z ** 2).sum(1).mean()))
    return 1.0


def kernel_pls(X, y, Xt, A, kind, degree=2, offset=1.0, scale_x=False):
    xm = X.mean(0)
    xs = X.std(0, ddof=1) if scale_x else np.ones(X.shape[1])
    xs[xs == 0] = 1
    Z, Zt = (X - xm) / xs, (Xt - xm) / xs
    s = auto_width(Z, kind)
    K = kernel(Z, Z, kind, s, degree, offset)
    Kt = kernel(Zt, Z, kind, s, degree, offset)
    n = len(y)
    H = np.eye(n) - 1 / n
    Kc = H @ K @ H
    Ktc = (Kt - K.mean(0)[None, :] - Kt.mean(1)[:, None] + K.mean())
    yc = y - y.mean()
    V = []
    v = yc.copy()
    for _ in range(A):
        for u in V:
            v = v - (u @ v) * u
        for u in V:
            v = v - (u @ v) * u
        v = v / np.linalg.norm(v)
        V.append(v)
        v = Kc @ v
    V = np.array(V).T
    c = np.linalg.lstsq(Kc @ V, yc, rcond=None)[0]
    alpha = V @ c
    return Ktc @ alpha + y.mean(), Kc @ alpha + y.mean(), s


# ------------------------------------------------------------------ LS-SVM

def lssvm_fit(Z, y, gamma, kind, s, degree, coef0):
    n = len(y)
    K = kernel(Z, Z, kind, s, degree, coef0)
    H = np.zeros((n + 1, n + 1))
    H[0, 1:] = 1
    H[1:, 0] = 1
    H[1:, 1:] = (K + K.T) / 2 + np.eye(n) / gamma
    sol = np.linalg.solve(H, np.concatenate([[0.0], y]))
    return sol[0], sol[1:]


def lssvm(X, y, Xt, gamma, kind, kernel_scale=None, degree=3, coef0=1.0, scale_x=True):
    xm, xs = X.mean(0), X.std(0, ddof=1) if scale_x else np.ones(X.shape[1])
    xs[xs == 0] = 1
    Z, Zt = (X - xm) / xs, (Xt - xm) / xs
    s = kernel_scale if kernel_scale is not None else (auto_width(Z, "rbf") if kind != "linear" else 1.0)
    b, a = lssvm_fit(Z, y, gamma, kind, s, degree, coef0)
    pred = kernel(Zt, Z, kind, s, degree, coef0) @ a + b
    loo = []
    for i in range(len(y)):
        keep = np.arange(len(y)) != i
        # PATworks' LOO keeps the full calibration set's scaling and width.
        bi, ai = lssvm_fit(Z[keep], y[keep], gamma, kind, s, degree, coef0)
        loo.append(y[i] - (kernel(Z[i:i + 1], Z[keep], kind, s, degree, coef0) @ ai + bi)[0])
    return pred, b, a, np.array(loo), s


# ------------------------------------------------------------------ LW-PLS

def lw_pls(X, y, Xt, A, k, phi, global_A=None):
    g = pls1(X, y, global_A or A)
    S, St = g["scores"](X), g["scores"](Xt)
    out, neighbors = [], []
    for q, z in zip(St, Xt):
        d = np.sqrt(((S - q) ** 2).sum(1))
        idx = np.argsort(d, kind="stable")[:k]
        dd = d[idx]
        sd = dd.std(ddof=1)
        w = np.exp(-(dd - dd.min()) / (sd * phi)) if sd > 0 else np.ones(k)
        Xl, yl = X[idx], y[idx]
        wn = w / w.sum()
        xm, ym = wn @ Xl, wn @ yl
        sq = np.sqrt(w)[:, None]
        Wv, P, qv, _ = nipals(sq * (Xl - xm), sq[:, 0] * (yl - ym), A)
        b = Wv @ np.linalg.solve(P.T @ Wv, qv)
        out.append(ym + (z - xm) @ b)
        neighbors.append(idx.tolist())
    return np.array(out), neighbors


def lw_pls_branch(X, y, Xt, A, k, phi, space, mahalanobis, scale_x):
    """LW-PLS with distances in X space or Mahalanobis distances."""
    xm = X.mean(0)
    xs = X.std(0, ddof=1) if scale_x else np.ones(X.shape[1])
    xs[xs == 0] = 1
    Z, Zt = (X - xm) / xs, (Xt - xm) / xs
    if space == "x":
        C, Ct = Z, Zt
    else:
        g = pls1(Z, y, A)
        C, Ct = g["scores"](Z), g["scores"](Zt)
    Ci = np.linalg.inv(np.cov(C, rowvar=False)) if mahalanobis else None
    out, neighbors = [], []
    for q, z in zip(Ct, Zt):
        E = C - q
        d = np.sqrt(np.einsum("ij,jk,ik->i", E, Ci, E)) if mahalanobis else np.sqrt((E ** 2).sum(1))
        idx = np.argsort(d, kind="stable")[:k]
        dd = d[idx]
        sd = dd.std(ddof=1)
        w = np.exp(-(dd - dd.min()) / (sd * phi)) if sd > 0 else np.ones(k)
        Xl, yl = Z[idx], y[idx]
        wn = w / w.sum()
        lm, ym = wn @ Xl, wn @ yl
        sq = np.sqrt(w)[:, None]
        Wv, P, qv, _ = nipals(sq * (Xl - lm), sq[:, 0] * (yl - ym), A)
        b = Wv @ np.linalg.solve(P.T @ Wv, qv)
        out.append(ym + (z - lm) @ b)
        neighbors.append(idx.tolist())
    return np.array(out), neighbors


# ------------------------------------------------------------------ SBC

def sbc(noise, g, ridge=0.0, k=0, offset=0.0, scale_x=False):
    p = noise.shape[1]
    xs = noise.std(0, ddof=1) if scale_x else np.ones(p)
    xs[xs == 0] = 1
    g = g / xs
    S = np.cov(noise / xs, rowvar=False)
    if k == 0:
        S = S + ridge * np.trace(S) / p * np.eye(p)
        raw = np.linalg.solve(S, g)
    else:
        vals, vecs = np.linalg.eigh(S)
        order = np.argsort(vals)[::-1][:k]
        V, L = vecs[:, order], vals[order]
        raw = V @ ((V.T @ g) / L)
    b = raw / (g @ raw) / xs
    return b, offset - noise.mean(0) @ b


# ------------------------------------------------------------------ di-PLS

def di_pls(Xs, y, Xt, A, gamma):
    ms, mt, ym = Xs.mean(0), Xt.mean(0), y.mean()
    S, T, f = Xs - ms, Xt - mt, y - ym
    n, m, p = len(S), len(T), S.shape[1]
    W, P, q, sv, tv = [], [], [], [], []
    for _ in range(A):
        c = S.T @ f
        D = S.T @ S / (n - 1) - T.T @ T / (m - 1)
        vals, vecs = np.linalg.eigh((D + D.T) / 2)
        absD = (vecs * np.abs(vals)) @ vecs.T
        w = np.linalg.solve(np.eye(p) + gamma * absD / (f @ f), c) if gamma > 0 else c
        w = w / np.linalg.norm(w)
        ts, tt = S @ w, T @ w
        pa = S.T @ ts / (ts @ ts)
        qa = f @ ts / (ts @ ts)
        sv.append(ts @ ts / (n - 1)), tv.append(tt @ tt / (m - 1))
        S = S - np.outer(ts, pa)
        f = f - qa * ts
        T = T - np.outer(tt, T.T @ tt / (tt @ tt))
        W.append(w), P.append(pa), q.append(qa)
    W, P = np.array(W).T, np.array(P).T
    b = W @ np.linalg.solve(P.T @ W, np.array(q))
    return b, ms, mt, ym, sv, tv


# ------------------------------------------------------------------ SPORT

def sport(X, y, Xt, A1, A2):
    ym = y.mean()
    m1 = X.mean(0)
    B1, B1t = X - m1, Xt - m1
    first = pls1(B1, y - ym, A1)
    T1, T1t = first["scores"](B1), first["scores"](B1t)
    c1 = first["predict"](B1t)
    residual = (y - ym) - first["predict"](B1)
    V2, V2t = snv(X), snv(Xt)
    m2 = V2.mean(0)
    B2, B2t = V2 - m2, V2t - m2
    adj = np.linalg.lstsq(T1, B2, rcond=None)[0]
    B2, B2t = B2 - T1 @ adj, B2t - T1t @ adj
    second = pls1(B2, residual, A2)
    c2 = second["predict"](B2t)
    return ym + c1 + c2, np.column_stack([c1, c2])


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X = np.array(beer["calibration"]["X"], dtype=float)
    y = np.array(beer["calibration"]["y"], dtype=float)
    Xt = np.array(beer["test"]["X"], dtype=float)
    out = {"note": __doc__.strip().splitlines()[0], "data": "web/data/beer.json"}

    yh = y.copy()
    yh[5] += 5.0
    b, b0, weights, iters, conv = huber(X, yh, 4)
    out["huber"] = {"y": yh.tolist(), "options": {"components": 4}, "predictions": (Xt @ b + b0).tolist(),
                    "coef": b.tolist(), "intercept": float(b0), "weights": weights.tolist(), "iterations": iters, "converged": conv}

    out["kernelPls"] = []
    for kind, A, extra in [("linear", 4, {}), ("rbf", 6, {}), ("polynomial", 3, {"degree": 2})]:
        pred, fitted, s = kernel_pls(X, y, Xt, A, kind, **extra)
        out["kernelPls"].append({"options": {"components": A, "kernel": kind, **extra}, "predictions": pred.tolist(),
                                 "fitted": fitted.tolist(), "kernelScale": s})

    out["lssvm"] = []
    for opts in [{"gamma": 10.0, "kernel": "rbf"}, {"gamma": 100.0, "kernel": "linear"},
                 {"gamma": 50.0, "kernel": "polynomial", "kernelScale": 30.0, "degree": 2}]:
        pred, b, a, loo, s = lssvm(X, y, Xt, opts["gamma"], opts["kernel"], opts.get("kernelScale"), opts.get("degree", 3))
        out["lssvm"].append({"options": opts, "predictions": pred.tolist(), "bias": float(b), "alpha": a.tolist(),
                             "looResiduals": loo.tolist(), "kernelScale": s})

    pred, neighbors = lw_pls(X, y, Xt, 3, 20, 0.5)
    out["lwPls"] = {"options": {"components": 3, "numNeighbors": 20, "localization": 0.5},
                    "predictions": pred.tolist(), "neighbors": neighbors}

    axis = np.array(beer["axis"], dtype=float)
    g = np.exp(-((axis - axis[len(axis) // 2]) / (0.02 * (axis[-1] - axis[0]))) ** 2)
    out["sbc"] = []
    for opts in [{"regularization": 0.05}, {"numNoiseComponents": 5, "concentrationOffset": 2.0}]:
        b, b0 = sbc(X, g, opts.get("regularization", 0.0), opts.get("numNoiseComponents", 0), opts.get("concentrationOffset", 0.0))
        out["sbc"].append({"options": {"analyteSpectrum": g.tolist(), **opts}, "coef": b.tolist(),
                           "predictions": (Xt @ b + b0).tolist()})

    target = Xt * 1.03 + 0.02
    out["diPls"] = []
    for gamma in [0.0, 0.5, 5.0]:
        b, ms, mt, ym, sv, tv = di_pls(X, y, target, 3, gamma)
        out["diPls"].append({"options": {"components": 3, "regularization": gamma}, "target": "1.03 * test + 0.02",
                             "coef": b.tolist(), "predictionsTarget": ((target - mt) @ b + ym).tolist(),
                             "predictionsSource": ((Xt - ms) @ b + ym).tolist(),
                             "sourceScoreVariance": sv, "targetScoreVariance": tv})

    pred, parts = sport(X, y, Xt, 2, 2)
    out["sport"] = {"options": {"views": ["raw", "snv"], "components": [2, 2]}, "predictions": pred.tolist(),
                    "contributions": parts.tolist()}

    blocks = [(0, 400), (400, X.shape[1])]
    parts, tparts = [], []
    for a, z in blocks:
        m = X[:, a:z].mean(0)
        P = X[:, a:z] - m
        s = np.sqrt(P.var(0, ddof=1).sum())
        parts.append(P / s), tparts.append((Xt[:, a:z] - m) / s)
    J, Jt = np.hstack(parts), np.hstack(tparts)
    out["multiBlock"] = {"blocks": blocks, "options": {"components": 4, "blockScaling": "unit-variance"},
                         "predictions": pls1(J, y, 4)["predict"](Jt).tolist()}

    # The first block centred within batches: each row less the mean of its batch, new rows less that of the calibration batch.
    batches = [f"b{i // 5}" for i in range(len(y))]
    tbatches = [f"b{i % 8}" for i in range(len(Xt))]
    means = {g: X[[k == g for k in batches]].mean(0) for g in set(batches)}
    within, twithin = (np.array([row - means[g] for row, g in zip(A, of)]) for A, of in [(X, batches), (Xt, tbatches)])
    joined, tjoined = [], []
    for (a, z), (P, Pt) in zip(blocks, [(within, twithin), (X - X.mean(0), Xt - X.mean(0))]):
        s = np.sqrt(P[:, a:z].var(0, ddof=1).sum())
        joined.append(P[:, a:z] / s), tjoined.append(Pt[:, a:z] / s)
    out["multiBlockGroups"] = {"blocks": blocks, "options": {"components": 3, "blockScaling": "unit-variance"}, "groups": batches, "testGroups": tbatches,
                               "predictions": pls1(np.hstack(joined), y, 3)["predict"](np.hstack(tjoined)).tolist()}

    p = {A: pls1(X, y, A)["predict"](Xt) for A in [2, 3, 5]}
    out["ensemble"] = {"mean": ((p[3] + p[5]) / 2).tolist(), "weighted": (0.75 * p[3] + 0.25 * p[5]).tolist(),
                       "median": np.median(np.vstack([p[2], p[3], p[5]]), 0).tolist()}

    # Branches the cases above leave at their defaults.
    br = {}
    yh2 = y.copy()
    yh2[5] += 5.0
    yh2[17] -= 3.0
    b, b0, weights, iters, conv = huber(X, yh2, 4, scale_x=True)
    br["huberScale"] = {"y": yh2.tolist(), "options": {"components": 4, "scale": True}, "predictions": (Xt @ b + b0).tolist(),
                        "weights": weights.tolist(), "iterations": iters, "converged": conv}
    pred, fitted, s = kernel_pls(X, y, Xt, 5, "rbf", scale_x=True)
    br["kernelPlsScale"] = {"options": {"components": 5, "kernel": "rbf", "scale": True}, "predictions": pred.tolist(),
                            "fitted": fitted.tolist(), "kernelScale": s}
    pred, b, a, loo, s = lssvm(X, y, Xt, 20.0, "rbf", scale_x=False)
    br["lssvmNoScale"] = {"options": {"gamma": 20.0, "kernel": "rbf", "scale": False}, "predictions": pred.tolist(),
                          "looResiduals": loo.tolist(), "kernelScale": s}
    br["lwPls"] = []
    for opts, space, maha, scale_x in [
        ({"components": 3, "numNeighbors": 15, "localization": 1.0, "distanceSpace": "x", "scale": True}, "x", False, True),
        ({"components": 3, "numNeighbors": 20, "localization": 0.7, "distance": "mahalanobis"}, "scores", True, False),
    ]:
        pred, neighbors = lw_pls_branch(X, y, Xt, opts["components"], opts["numNeighbors"], opts["localization"], space, maha, scale_x)
        br["lwPls"].append({"options": opts, "predictions": pred.tolist(), "neighbors": neighbors})
    b, b0 = sbc(X, g, 0.1, scale_x=True)
    br["sbcScale"] = {"options": {"analyteSpectrum": g.tolist(), "regularization": 0.1, "scale": True}, "coef": b.tolist(),
                      "predictions": (Xt @ b + b0).tolist()}
    out["branches"] = br

    target_path = ROOT / "crates/patworks-core/tests/fixtures/regressors_reference.json"
    target_path.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target_path.name}")


if __name__ == "__main__":
    main()

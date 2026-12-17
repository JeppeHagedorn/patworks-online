#!/usr/bin/env python3
"""Independent Python reference for VIP, selectivity ratio, PCR and MLR on beer.

    python3 -I tools/make_selection_reference.py

Writes crates/patworks-core/tests/fixtures/selection_reference.json, read by
crates/patworks-core/tests/beer_feature_selection_reference.rs. Data: web/data/beer.json
(40 calibration rows, 20 test rows, 926 variables).

Nothing here shares code with the Rust port or with PATworks:

  PLS   NumPy NIPALS PLS1 (Wold et al. 1993), deflating X and y explicitly:
            w_a = E'f / ||E'f||, t_a = E w_a, p_a = E't_a / t_a't_a,
            q_a = f't_a / t_a't_a, E <- E - t_a p_a', f <- f - q_a t_a,
        b = W (P'W)^-1 q; checked against IKPLS 6.1.2 (algorithm 1).
        "scaled" autoscales X and y (n - 1 divisor) and returns b in
        original units, b * std(y) / std(X).
  VIP   Wold, Johansson & Cocchi (1993), Chong & Jun (2005):
            VIP_j = sqrt(p sum_a SSY_a (w_ja / ||w_a||)^2 / sum_a SSY_a),
            SSY_a = q_a^2 t_a't_a.
  SR    Rajalahti, Arneberg, Berven, Myhr, Ulvik & Kvalheim (2009), target
        projection (Kvalheim & Karstang 1989) on the regression vector:
            w_TP = b / ||b||, t_TP = X w_TP, p_TP = X't_TP / t_TP't_TP,
            SR_j = ||t_TP p_TP,j||^2 / ||x_j - t_TP p_TP,j||^2,
        with X centred on its column means ("centred", the paper's
        definition) or as given ("raw", the chemotools variant). The
        residual is formed explicitly, not as total minus explained.
  PCR   NumPy SVD (LAPACK) of the centred (optionally autoscaled) X,
        least squares of y on the first A score vectors, A = 1..10;
        also without intercept (no centring).
  MLR   numpy.linalg.lstsq on [1 X] for six wavelengths (MATLAB's
        round(linspace(1, 926, 6))), with and without intercept; for all
        926 wavelengths (more variables than samples) the minimum-norm
        solution numpy.linalg.pinv(Xc) yc of the centred data, with the
        rank cutoff of numpy.linalg.lstsq (eps * max(n, p) * s_1).
        Centring leaves rank 39 and a 40th singular value of rounding size,
        36 times below the cutoff. Autoscaled, that value is only 3.4 times
        below the cutoff: whether it counts depends on how the rounding of
        centring and scaling falls, so the autoscaled wide case is not
        written (the six-wavelength cases are run with and without Scale).
"""
import json
import pathlib
import sys

import ikpls
import numpy as np
from ikpls.numpy import PLS

ROOT = pathlib.Path(__file__).resolve().parents[1]
PLS_COMPONENTS = 5
PCR_COMPONENTS = 10
PCR_SCORES = 3


def nipals_pls1(X, y, count):
    E = X - X.mean(0)
    f = y - y.mean()
    W, P, T, Q = [], [], [], []
    for _ in range(count):
        w = E.T @ f
        w = w / np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        p = E.T @ t / tt
        q = f @ t / tt
        E = E - np.outer(t, p)
        f = f - q * t
        W.append(w)
        P.append(p)
        T.append(t)
        Q.append(q)
    W, P, T = (np.column_stack(v) for v in (W, P, T))
    Q = np.array(Q)
    b = W @ np.linalg.solve(P.T @ W, Q)
    return W, T, Q, b


def vip(W, T, Q):
    ssy = Q ** 2 * np.sum(T ** 2, axis=0)
    Wn = W / np.linalg.norm(W, axis=0)
    return np.sqrt(W.shape[0] * (Wn ** 2 @ ssy) / ssy.sum())


def selectivity_ratio(X, b, center):
    if center:
        X = X - X.mean(0)
    w = b / np.linalg.norm(b)
    t = X @ w
    p = X.T @ t / (t @ t)
    explained = np.outer(t, p)
    residual = X - explained
    return np.sum(explained ** 2, axis=0) / np.sum(residual ** 2, axis=0)


def pls_case(X, y, scale):
    xs = X.std(0, ddof=1) if scale else np.ones(X.shape[1])
    ys = y.std(ddof=1) if scale else 1.0
    W, T, Q, b = nipals_pls1(X / xs, y / ys, PLS_COMPONENTS)
    coef = b * ys / xs
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=scale, scale_Y=scale,
                ddof=1, dtype=np.float64)
    model.fit(X, y.reshape(-1, 1), PLS_COMPONENTS)
    upstream = np.asarray(model.predict(X, n_components=PLS_COMPONENTS)).ravel()
    ours = (X - X.mean(0)) @ coef + y.mean()
    assert np.max(np.abs(upstream - ours)) < 1e-10 * np.max(np.abs(y)), "IKPLS disagrees"
    return {
        "numComponents": PLS_COMPONENTS,
        "scale": scale,
        "coef": coef.tolist(),
        "vip": vip(W, T, Q).tolist(),
        "srCentered": selectivity_ratio(X, coef, True).tolist(),
        "srRaw": selectivity_ratio(X, coef, False).tolist(),
    }


def pcr_case(X, y, Xt, intercept, scale):
    n = X.shape[0]
    xm = X.mean(0) if intercept else np.zeros(X.shape[1])
    ym = y.mean() if intercept else 0.0
    xs = X.std(0, ddof=1) if scale else np.ones(X.shape[1])
    Z = (X - xm) / xs
    U, s, Vt = np.linalg.svd(Z, full_matrices=False)
    fitted, predicted, intercepts = [], [], []
    for a in range(1, PCR_COMPONENTS + 1):
        T = Z @ Vt[:a].T
        g = np.linalg.lstsq(T, y - ym, rcond=None)[0]
        coef = (Vt[:a].T @ g) / xs
        b0 = ym - xm @ coef
        fitted.append(X @ coef + b0)
        predicted.append(Xt @ coef + b0)
        intercepts.append(b0)
    # Sign of each component: its largest loading positive.
    V = Vt[:PCR_SCORES].T
    V = V * np.sign(V[np.argmax(np.abs(V), axis=0), np.arange(PCR_SCORES)])
    return {
        "numComponents": PCR_COMPONENTS,
        "fitIntercept": intercept,
        "scale": scale,
        "coef": coef.tolist(),
        "intercepts": intercepts,
        "fitted": np.array(fitted).tolist(),
        "predicted": np.array(predicted).tolist(),
        "explainedVariance": (s[:PCR_COMPONENTS] ** 2 / (n - 1)).tolist(),
        "explainedVarianceRatio": (s[:PCR_COMPONENTS] ** 2 / np.sum(s ** 2)).tolist(),
        "testScores": (((Xt - xm) / xs) @ V).tolist(),
    }


def mlr_columns(X, y, Xt, columns, intercept):
    A, At = X[:, columns], Xt[:, columns]
    if intercept:
        design = np.column_stack([np.ones(len(y)), A])
        solution, _, rank, _ = np.linalg.lstsq(design, y, rcond=None)
        b0, coef = solution[0], solution[1:]
    else:
        coef, _, rank, _ = np.linalg.lstsq(A, y, rcond=None)
        b0 = 0.0
    return {
        "columns": list(columns),
        "fitIntercept": intercept,
        "rank": int(rank) - (1 if intercept else 0),
        "coef": coef.tolist(),
        "intercept": float(b0),
        "predicted": (At @ coef + b0).tolist(),
    }


def mlr_wide(X, y, Xt, scale):
    n, p = X.shape
    xm, ym = X.mean(0), y.mean()
    xs = X.std(0, ddof=1) if scale else np.ones(p)
    Z = (X - xm) / xs
    s = np.linalg.svd(Z, compute_uv=False)
    cutoff = np.finfo(float).eps * max(n, p) * s[0]
    rank = int(np.sum(s > cutoff))
    # The rank is not a rounding decision: a wide gap around the cutoff.
    assert s[rank - 1] > 1e3 * cutoff and (rank == len(s) or s[rank] < 1e-1 * cutoff), s
    b = np.linalg.pinv(Z, rcond=np.finfo(float).eps * max(n, p)) @ (y - ym)
    coef = b / xs
    b0 = ym - xm @ coef
    return {
        "scale": scale,
        "rank": rank,
        "coef": coef.tolist(),
        "intercept": float(b0),
        "fitted": (X @ coef + b0).tolist(),
        "predicted": (Xt @ coef + b0).tolist(),
    }


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X = np.array(beer["calibration"]["X"], dtype=float)
    y = np.array(beer["calibration"]["y"], dtype=float)
    Xt = np.array(beer["test"]["X"], dtype=float)
    six = [int(v) - 1 for v in np.round(np.linspace(1, X.shape[1], 6))]
    out = {
        "_comment": "Generated by tools/make_selection_reference.py (NumPy NIPALS, SVD, lstsq) on web/data/beer.json.",
        "generator": {
            "python": sys.version.split()[0],
            "numpy": np.__version__,
            "ikpls": ikpls.__version__ if hasattr(ikpls, "__version__") else "6.1.2",
        },
        "pls": [pls_case(X, y, scale) for scale in (False, True)],
        "pcr": [pcr_case(X, y, Xt, intercept, scale)
                for intercept, scale in ((True, False), (True, True), (False, False))],
        "mlr": [mlr_columns(X, y, Xt, six, intercept) for intercept in (True, False)],
        "mlrWide": [mlr_wide(X, y, Xt, False)],
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/selection_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

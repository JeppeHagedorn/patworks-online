#!/usr/bin/env python3
"""Independent NumPy/SciPy references for the wave-8 model completions, on beer spectra.

    python3 -I tools/make_models_reference.py

Written from the definitions (papers and PATworks' help text), not from the
Rust code. Data: the beer study (web/data/beer.json), SNV per row
(population SD), calibration rows (40) and test rows (20); the checks read
the inputs from web/data/beer.json and apply pw.snv() themselves.

Cases:
- pls: textbook NIPALS PLS1 (Wold; X and y deflated by each score) with 4
  LVs: unit weights W, scores T, loadings P, q, coefficients
  B = W (P'W)^-1 q, test predictions and the explained X and y variance
  per LV; SIMPLS (de Jong 1993) for one response written from the paper
  (r = S/|S|, t = X r normalised, p = X't, S projected off v); the expected
  orthonormal scores of "simpls" and "dspls" are T / |T|.
- pca: SVD of the centred calibration rows (numpy.linalg.svd) with the sign
  rule (largest |loading| positive): a variance fraction 0.999, whitened
  test scores, noise variance, Q and T² of the test rows; the eigenvectors
  of X'X/(n-1) (numpy.linalg.eigh) for "covariance_eigh"; Q and T²
  contributions with P' as the polar factor (orthonormal loadings).
- missing: EM-PCA (Walczak & Massart 2001) on calibration rows with 30 gaps,
  4 components, iterated to a relative change of 1e-12 in NumPy; TSR
  (Arteaga & Ferrer 2002, t = P'S(:,O)P* (P*'S(O,O)P*)^-1 P*'x*, S the
  full covariance) and PMP (Nelson et al. 1996, least squares on P*) scores
  of test rows with gaps, of a complete-data PCA with 4 components; TSR of
  rows with fewer observed variables than components, where it is the
  regression on the observed variables themselves, t = P'S(:,O)S(O,O)^-1 x*.
- lessons: PATworks' two missing-data lessons on raw absorbances
  (600-1320 nm, 10 nm grid, 3 components): the RMSE of eight hidden readings
  rebuilt by TSR and PMP, and per fold of the imputation lesson the EM
  iterations at Tolerance 1e-8, the last relative update, the largest
  imputed and observed magnitudes and the RMSE of the hidden cells.
- plsda: NIPALS PLS2 on the 0/1 class indicators of three extract classes
  (low < 9 <= medium < 13 <= high, % Plato), 3 LVs: T² with N-1 score
  variances and the Tracy-Young-Mason limits (SciPy beta and F
  quantiles), Q with the Jackson-Mudholkar limit (eigenvalues of the
  residual covariance above 1e-12 of the total variance), leverage of the
  scores with the intercept (training) and against the centred calibration
  scores (test), indicator reference and PLS2 fitted value of class 2.
- kernel: kernel PLS1 (Rosipal & Trejo 2001) with an RBF kernel of width 1
  on the SNV spectra (centred kernel, unit scores, y deflated), 3 LVs; the
  hat values 1/N + t (T'T)^-1 t' and studentized residuals with
  s² = SSE/(N-A-1).
- simca: per class PCA (2 components, centred) of the three extract classes:
  Q and T² of the test rows for class "medium", the amplitudes of the first
  five (as for PCA).
- metrics: predictionMetrics (RMSE, MAE, bias, SEP, Syx, R², slope,
  intercept) and the weighted R² of the NIPALS PLS test predictions.

Writes crates/patworks-core/tests/fixtures/models_reference.json, read by
crates/patworks-core/tests/models_reference.rs and tools/check_models.mjs.
"""
import json
import pathlib

import numpy as np
from scipy import stats

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())


def snv(X):
    X = np.asarray(X, float)
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)


CAL = snv(beer["calibration"]["X"])
TEST = snv(beer["test"]["X"])
Y = np.array(beer["calibration"]["y"], float)
YT = np.array(beer["test"]["y"], float)
n, p = CAL.shape


def r(a):
    """15 significant digits (5e-16 relative: far below every tolerance); NaN as null."""
    a = np.asarray(a, dtype=float)
    if not a.ndim:
        return float(f"{float(a):.15g}")
    return np.vectorize(lambda v: float(f"{v:.15g}"))(a).tolist() if a.size else a.tolist()


def nipals_pls1(X, y, A):
    xm, ym = X.mean(axis=0), y.mean()
    E, f = X - xm, y - ym
    total_x, total_y = (E ** 2).sum(), (f ** 2).sum()
    W, T, P, q, ex, ey = [], [], [], [], [], []
    for _ in range(A):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        pl = E.T @ t / tt
        ql = f @ t / tt
        before_x, before_y = (E ** 2).sum(), (f ** 2).sum()
        E = E - np.outer(t, pl)
        f = f - t * ql
        ex.append((before_x - (E ** 2).sum()) / total_x)
        ey.append((before_y - (f ** 2).sum()) / total_y)
        W.append(w); T.append(t); P.append(pl); q.append(ql)
    W, T, P, q = map(np.array, (W, T, P, q))
    W, T, P = W.T, T.T, P.T
    B = W @ np.linalg.solve(P.T @ W, q)
    return {"W": W, "T": T, "P": P, "q": q, "B": B, "xm": xm, "ym": ym, "ex": ex, "ey": ey}


def simpls_pls1(X, y, A):
    xm, ym = X.mean(axis=0), y.mean()
    Xc, yc = X - xm, y - ym
    S = Xc.T @ yc
    R, T, V = [], [], []
    for _ in range(A):
        rr = S / np.linalg.norm(S)
        t = Xc @ rr
        for t0, r0 in zip(T, R):  # orthogonalise as in exact arithmetic
            c = t0 @ t
            t = t - c * t0
            rr = rr - c * r0
        nt = np.linalg.norm(t)
        t, rr = t / nt, rr / nt
        pl = Xc.T @ t
        v = pl.copy()
        for v0 in V:
            v -= (v0 @ v) * v0
        v /= np.linalg.norm(v)
        S = S - v * (v @ S)
        R.append(rr); T.append(t); V.append(v)
    R, T = np.array(R).T, np.array(T).T
    B = R @ (T.T @ yc)
    return {"R": R, "T": T, "B": B}


def pls_case():
    A = 4
    nip = nipals_pls1(CAL, Y, A)
    sim = simpls_pls1(CAL, Y, A)
    T_unit = nip["T"] / np.linalg.norm(nip["T"], axis=0)
    pred = (TEST - nip["xm"]) @ nip["B"] + nip["ym"]
    return {
        "components": A, "coef": r(nip["B"]), "intercept": float(nip["ym"] - nip["xm"] @ nip["B"]),
        "xWeights": r(nip["W"]), "unitScores": r(T_unit), "scores": r(nip["T"]),
        "testPredictions": r(pred), "explainedX": r(nip["ex"]), "explainedY": r(nip["ey"]),
        "simplsCoef": r(sim["B"]), "simplsScores": r(sim["T"]),
        "tolerances": {
            "coefRel": 1e-9, "weights": 1e-9, "scores": 1e-9, "predictions": 1e-9, "explained": 1e-10,
            "why": "NIPALS deflates X and y explicitly; the port's algorithms deflate X'y only (or never deflate X): the same model in exact arithmetic, differing by rounding of order cond(X) eps on SNV beer spectra (measured 1e-12 relative); 1e-9 leaves room for the platform's libm",
        },
    }


def sign_fix(V):
    idx = np.argmax(np.abs(V), axis=0)
    s = np.sign(V[idx, np.arange(V.shape[1])])
    s[s == 0] = 1
    return V * s


def pca_full(X):
    xm = X.mean(axis=0)
    U, S, Vt = np.linalg.svd(X - xm, full_matrices=False)
    V = sign_fix(Vt.T)
    var = S ** 2 / (X.shape[0] - 1)
    return xm, V, var


def pca_case():
    xm, V, var = pca_full(CAL)
    total = var.sum()
    frac = 0.999
    count = int(np.argmax(np.cumsum(var) / total > frac)) + 1
    A = 3
    P = V[:, :A]
    scores = (TEST - xm) @ P
    white = scores / np.sqrt(var[:A])
    recon = scores @ P.T + xm
    q = ((TEST - recon) ** 2).sum(axis=1)
    t2 = (scores ** 2 / var[:A]).sum(axis=1)
    noise = var[A:min(n, p)].mean()
    # covariance_eigh
    C = (CAL - xm).T @ (CAL - xm) / (n - 1)
    w, E = np.linalg.eigh((C + C.T) / 2)
    order = np.argsort(w)[::-1]
    Ve = sign_fix(E[:, order[:A]])
    qa = (TEST - xm) - scores @ P.T
    ta = (scores / np.sqrt(var[:A])) @ P.T
    return {
        "fraction": frac, "fractionCount": count, "fractionRatio": r(var[:count] / total),
        "components": A, "loadings": r(P), "variance": r(var[:A]), "ratio": r(var[:A] / total), "noise": float(noise),
        "scores": r(scores), "whitened": r(white), "q": r(q), "t2": r(t2),
        "eighLoadings": r(Ve),
        "qAmplitude": r(qa[:5]), "t2Amplitude": r(ta[:5]),
        "tolerances": {
            "loadings": 1e-9, "variance": 1e-11, "scores": 1e-9, "q": 1e-9, "eigh": 1e-6,
            "why": "LAPACK SVD against the port's one-sided Jacobi, relative to the data scale (variances ~10 on SNV); eigh's eigenvectors come from X'X, whose conditioning squares the error of the trailing kept component (measured ~1e-8 for component 3)",
        },
    }


def em_pca(X, mask, A, tol=1e-12, iters=20000):
    F = X.copy()
    col = np.nanmean(np.where(mask, np.nan, X), axis=0)
    F[mask] = col[np.nonzero(mask)[1]]
    prev = F[mask].copy()
    for it in range(1, iters + 1):
        xm = F.mean(axis=0)
        U, S, Vt = np.linalg.svd(F - xm, full_matrices=False)
        rebuilt = (U[:, :A] * S[:A]) @ Vt[:A] + xm
        cur = rebuilt[mask]
        change = np.linalg.norm(cur - prev) / max(np.linalg.norm(cur), np.finfo(float).tiny)
        F[mask] = cur
        prev = cur
        if change <= tol:
            break
    return F, it, change


def missing_case():
    A = 4
    mask = np.zeros_like(CAL, dtype=bool)
    rng = [(i, (37 * i + 11 * k) % p) for i in range(0, 40, 4) for k in range(3)]
    for i, j in rng:
        mask[i, j] = True
    filled, it, _ = em_pca(CAL, mask, A)
    order = [(i, j) for j in range(p) for i in range(n) if mask[i, j]]  # MATLAB's column-major find
    # TSR / PMP of a complete-data PCA
    xm, V, var = pca_full(CAL)
    P = V[:, :A]
    Xc = CAL - xm
    S = Xc.T @ Xc / (n - 1)
    gaps = {0: [3, 100, 101, 102], 5: list(range(200, 260)), 9: [0, 925]}
    tsr, pmp = [], []
    for i in range(TEST.shape[0]):
        x = TEST[i] - xm
        miss = gaps.get(i, [])
        o = np.array([j for j in range(p) if j not in miss])
        Po = P[o]
        if not miss:
            tsr.append(x @ P); pmp.append(x @ P)
            continue
        tsr.append((P.T @ S[:, o] @ Po) @ np.linalg.solve(Po.T @ S[np.ix_(o, o)] @ Po, Po.T @ x[o]))
        pmp.append(np.linalg.lstsq(Po, x[o], rcond=None)[0])
    return {
        "components": A, "gaps": [[i, j] for i, j in rng], "imputedOrder": [[i, j] for i, j in order],
        "imputed": r([filled[i, j] for i, j in order]), "iterationsNumPy": it,
        "fewObserved": [[int(v) for v in o] for o in FEW], "fewTsr": r(np.array([
            P.T @ S[:, o] @ np.linalg.solve(S[np.ix_(o, o)], TEST[i, o] - xm[o]) for i, o in enumerate(FEW)])),
        "testGaps": {str(k): v for k, v in gaps.items()}, "tsr": r(np.array(tsr)), "pmp": r(np.array(pmp)),
        "tolerances": {
            "imputed": 1e-6, "scores": 1e-9,
            "why": "EM: the port stops at its tolerance (1e-12 here, as NumPy), so the imputed values agree to the convergence level times the gap scale; TSR/PMP: dense covariance solve against the port's factor QR, rounding of cond(P*'SP*) eps",
        },
    }


# The observed variables of test rows 0, 1, 2: fewer than the 4 components.
FEW = [[100, 400, 800], [250, 600], [500]]


def lessons_case():
    A = 3
    axis = np.array(beer["axis"], float)
    columns = np.flatnonzero(np.isin(axis, np.arange(600, 1321, 10)))
    X = np.array(beer["calibration"]["X"], float)[:, columns]
    m, q = X.shape
    one = np.arange(1, m + 1)
    train, known = X[one % 4 != 0], X[one % 4 == 0]
    xm, V, _ = pca_full(train)
    P = V[:, :A]
    S = (train - xm).T @ (train - xm) / (len(train) - 1)
    spread = np.round(np.linspace(1, q, 8)).astype(int) - 1
    bands = []
    for hidden in (spread, np.arange(q - 8, q)):
        o = np.setdiff1d(np.arange(q), hidden)
        z = (known - xm)[:, o]
        tsr = z @ P[o] @ np.linalg.solve(P[o].T @ S[np.ix_(o, o)] @ P[o], P[o].T @ S[o] @ P)
        pmp = np.linalg.lstsq(P[o], z.T, rcond=None)[0].T
        error = [np.sqrt(np.mean(((t @ P.T + xm)[:, hidden] - known[:, hidden]) ** 2)) for t in (tsr, pmp)]
        bands.append({"hidden": hidden.tolist(), "tsr": float(error[0]), "pmp": float(error[1])})
    mask = (7 * one[:, None] + np.arange(1, q + 1)[None, :]) % 19 == 0
    folds = []
    for k in range(5):
        rows = (one - 1) % 5 != k
        x, gaps = X[rows], mask[rows]
        filled, iterations, change = em_pca(x, gaps, A, tol=1e-8, iters=500)
        observed = np.where(gaps, 0, x)[:, gaps.any(axis=0)]
        folds.append({
            "iterations": iterations, "lastRelativeChange": float(change), "gaps": int(gaps.sum()),
            "maxAbsImputed": float(np.abs(filled[gaps]).max()), "maxAbsObserved": float(np.abs(observed).max()),
            "sse": float(((filled - x)[gaps] ** 2).sum()),
        })
    return {
        "components": A, "columns": columns.tolist(), "bands": bands, "folds": folds,
        "tolerances": {
            "values": 1e-9, "change": 1e-6,
            "why": "relative; the same iterations from the same start (measured 1e-13); the last change is a difference of 1e-8 of the values, so rounding (1e-16) enters it at about 1e-8",
        },
    }


def jackson_mudholkar(eig, c):
    t1, t2, t3 = (eig.sum(), (eig ** 2).sum(), (eig ** 3).sum())
    h0 = 1 - 2 * t1 * t3 / (3 * t2 ** 2)
    z = stats.norm.ppf(c)
    return t1 * (z * np.sqrt(2 * t2 * h0 ** 2) / t1 + 1 + t2 * h0 * (h0 - 1) / t1 ** 2) ** (1 / h0)


def classes_of(y):
    return np.where(y < 9, 0, np.where(y < 13, 1, 2))


def plsda_case():
    A = 3
    cls = classes_of(Y)
    cls_t = classes_of(YT)
    Yi = np.eye(3)[cls]
    xm, ym = CAL.mean(axis=0), Yi.mean(axis=0)
    E, F = CAL - xm, Yi - ym
    T, P, W, Q = [], [], [], []
    for _ in range(A):
        # NIPALS PLS2: dominant left singular vector of E'F.
        u, s, vt = np.linalg.svd(E.T @ F, full_matrices=False)
        w = u[:, 0]
        t = E @ w
        tt = t @ t
        pl = E.T @ t / tt
        ql = F.T @ t / tt
        E = E - np.outer(t, pl)
        F = F - np.outer(t, ql)
        T.append(t); P.append(pl); W.append(w); Q.append(ql)
    T, P, W, Q = (np.array(v).T for v in (T, P, W, Q))
    R = W @ np.linalg.inv(P.T @ W)
    B = R @ Q.T
    tvar = T.var(axis=0, ddof=1)
    Tt = (TEST - xm) @ R
    t2 = (T ** 2 / tvar).sum(axis=1)
    t2t = (Tt ** 2 / tvar).sum(axis=1)
    res = (CAL - xm) - T @ P.T
    rest = (TEST - xm) - Tt @ P.T
    q, qt = (res ** 2).sum(axis=1), (rest ** 2).sum(axis=1)
    Rc = res - res.mean(axis=0)
    eig = np.linalg.svd(Rc, compute_uv=False) ** 2 / (n - 1)
    total = ((CAL - xm) ** 2).sum() / (n - 1)
    eig = eig[eig > 1e-12 * total]
    conf = 0.95
    cal_lim = (n - 1) ** 2 / n * stats.beta.ppf(conf, A / 2, (n - A - 1) / 2)
    pred_lim = A * (n * n - 1) / (n * (n - A)) * stats.f.ppf(conf, A, n - A)
    Tc = T - T.mean(axis=0)
    U = np.linalg.svd(Tc, full_matrices=False)[0]
    lev = 1 / n + (U ** 2).sum(axis=1)
    G = np.linalg.inv(Tc.T @ Tc)
    d = Tt - T.mean(axis=0)
    lev_t = 1 / n + np.einsum("ij,jk,ik->i", d, G, d)
    response = 1  # 0-based: class "medium"
    fitted = (CAL - xm) @ B + ym
    fitted_t = (TEST - xm) @ B + ym
    centroids = np.array([T[cls == k].mean(axis=0) for k in range(3)])
    nearest = np.argmin(((Tt[:, None, :] - centroids[None]) ** 2).sum(axis=2), axis=1)
    return {
        "components": A, "classes": ["low", "medium", "high"], "response": response + 1,
        "trainClasses": cls.tolist(), "testClasses": cls_t.tolist(),
        "t2": r(np.r_[t2, t2t]), "q": r(np.r_[q, qt]), "leverage": r(np.r_[lev, lev_t]),
        "reference": r(np.r_[(cls == response), (cls_t == response)].astype(float)),
        "predicted": r(np.r_[fitted[:, response], fitted_t[:, response]]),
        "testPredictedClass": nearest.tolist(),
        "t2CalibrationLimit": float(cal_lim), "t2PredictionLimit": float(pred_lim), "qCritical": float(jackson_mudholkar(eig, conf)),
        "tolerances": {
            "values": 1e-8, "limits": 1e-10, "q": 1e-7,
            "why": "relative; NIPALS PLS2 against IKPLS, LAPACK against the port's SVD; the Q limit adds the residual eigenvalues (relative 1e-9 on these data) and SciPy's quantiles against the port's (1e-12)",
        },
    }


def kernel_case():
    A, width = 3, 1.0
    xm = CAL.mean(axis=0)
    Z, Zt = CAL - xm, TEST - xm
    mu = Z.mean(axis=0)

    def rbf(Aa, Bb):
        Aa, Bb = Aa - mu, Bb - mu
        d = (Aa ** 2).sum(1)[:, None] + (Bb ** 2).sum(1)[None, :] - 2 * Aa @ Bb.T
        return np.exp(-np.maximum(d, 0) / (2 * width ** 2))

    K = rbf(Z, Z)
    colmean, allmean = K.mean(axis=0), K.mean()
    Kc = K - colmean[None, :] - colmean[:, None] + allmean
    Kt = rbf(Zt, Z)
    Ktc = Kt - colmean[None, :] - Kt.mean(axis=1)[:, None] + allmean
    ym = Y.mean()
    f = Y - ym
    Kd = Kc.copy()
    T, U = [], []
    for _ in range(A):
        u = f.copy()
        t = Kd @ u
        t /= np.linalg.norm(t)
        T.append(t); U.append(u)
        D = np.eye(n) - np.outer(t, t)
        Kd = D @ Kd @ D
        f = f - t * (t @ f)
    T, U = np.array(T).T, np.array(U).T
    rot = U @ np.linalg.inv(T.T @ Kc @ U)
    Tt = Ktc @ rot
    fitted = T @ (T.T @ (Y - ym)) + ym
    pred_t = Ktc @ (rot @ (T.T @ (Y - ym))) + ym
    G = np.linalg.inv(T.T @ T)
    h = 1 / n + np.einsum("ij,jk,ik->i", T, G, T)
    ht = 1 / n + np.einsum("ij,jk,ik->i", Tt, G, Tt)
    e = Y - fitted
    s2 = (e ** 2).sum() / (n - A - 1)
    stud = e / np.sqrt(s2 * (1 - h))
    stud_t = (YT - pred_t) / np.sqrt(s2 * (1 + ht))
    return {
        "components": A, "kernelScale": width, "predicted": r(np.r_[fitted, pred_t]),
        "leverage": r(np.r_[h, ht]), "studentized": r(np.r_[stud, stud_t]),
        "tolerances": {"values": 1e-8, "why": "relative; Rosipal's kernel NIPALS with a dense deflation against the port's, rounding of the centred kernel's conditioning"},
    }


def simca_case():
    cls = classes_of(Y)
    k = 1
    members = CAL[cls == k]
    centre = members.mean(axis=0)
    Zc = members - centre
    _, S, Vt = np.linalg.svd(Zc, full_matrices=False)
    P = Vt[:2].T
    var = S[:2] ** 2 / (members.shape[0] - 1)
    Zn = TEST - centre
    sc = Zn @ P
    qa = Zn - sc @ P.T
    ta = (sc / np.sqrt(var)) @ P.T
    return {"class": "medium", "components": 2, "qAmplitude": r(qa[:5]), "t2Amplitude": r(ta[:5]),
            "q": r((qa ** 2).sum(1)), "t2": r((ta ** 2).sum(1)),
            "tolerances": {"values": 1e-9, "why": "LAPACK SVD against the port's, on 18-row class models"}}


def metrics_case():
    nip = nipals_pls1(CAL, Y, 4)
    pred = (TEST - nip["xm"]) @ nip["B"] + nip["ym"]
    e = pred - YT
    nt = len(YT)
    dy, dp = YT - YT.mean(), pred - pred.mean()
    slope = (dy @ dp) / (dy @ dy)
    w = np.linspace(0.5, 2.0, nt)
    yw = (w * YT).sum() / w.sum()
    r2w = 1 - (w * (YT - pred) ** 2).sum() / (w * (YT - yw) ** 2).sum()
    return {
        "rmse": float(np.sqrt((e ** 2).mean())), "mae": float(np.abs(e).mean()), "bias": float(e.mean()),
        "sep": float(e.std(ddof=1)), "syx": float(np.linalg.norm(dp - slope * dy) / np.sqrt(nt - 2)),
        "r2": float(1 - (e ** 2).sum() / (dy @ dy)), "slope": float(slope), "intercept": float(pred.mean() - slope * YT.mean()),
        "weights": r(w), "weightedR2": float(r2w),
        "tolerances": {"values": 1e-9, "why": "relative; the predictions are NIPALS's (1e-12 from the port's)"},
    }


def main():
    out = {
        "_comment": "Generated by tools/make_models_reference.py (NumPy/SciPy, independent of the Rust code); do not edit.",
        "pls": pls_case(), "pca": pca_case(), "missing": missing_case(), "lessons": lessons_case(), "plsda": plsda_case(),
        "kernel": kernel_case(), "simca": simca_case(), "metrics": metrics_case(),
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/models_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=True).replace("NaN", "null") + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

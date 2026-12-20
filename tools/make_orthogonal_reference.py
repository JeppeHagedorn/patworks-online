#!/usr/bin/env python3
"""Independent NumPy reference for the orthogonal and interference filters.

    python3 -I tools/make_orthogonal_reference.py

Writes crates/patworks-core/tests/fixtures/orthogonal_reference.json, read by
crates/patworks-core/tests/orthogonal_reference.rs and
tools/check_orthogonal.mjs.

Written from the papers, with PATworks' documented choices (component
counts, deflation, normalisation, cutoffs), not from the Rust port:

- OSC, Wold et al. (1998), Chemom. Intell. Lab. Syst. 44, 175: start from
  the first principal component score t of centred X; t* = t minus its
  least-squares fit on centred Y; w = X^+ t* (the generalised inverse, NumPy
  pinv with singular values above max(max(n, p) eps, 1e-12) s_1 kept);
  t = X w; repeat until ||t_new - t|| / ||t|| < Tolerance; then w is
  normalised, t = X w, p = X't / t't and X is deflated by t p'. New
  spectra get t = (x - mean) w and lose t p', component by component.
- OSC, Sjoblom et al. (1998), Chemom. Intell. Lab. Syst. 44, 229, as
  PATworks keeps it: the score is centred, orthogonalised to Y and its mean
  restored; w = X't* / ||X't*||; t = X w; iterate on t; the final weight is
  X't* for the converged t*, normalised.
- OSC, Fearn (2000), Chemom. Intell. Lab. Syst. 50, 47: W = X'Y,
  Z = X - X W (W'W)^+ W', the weights are Z's leading right singular vectors,
  T = X W_o and the loadings P = X'T (T'T)^+.
- OPLS, Trygg and Wold (2002), J. Chemometrics 16, 119: w the first left
  singular vector of X'Y (X'y / ||X'y|| for one response), t = X w,
  p = X't / t't, w_o = p - (w'p) w normalised, t_o = X w_o,
  p_o = X't_o / t_o't_o, X deflated by t_o p_o'; one orthogonal component
  at a time.
- Direct orthogonalisation, Andersson (1999), Chemom. Intell. Lab. Syst. 47,
  51: the leading right singular vectors V of Xc - Yc Yc^+ Xc; new spectra
  (x - mean) (I - V V') + mean.
- EPO, Roger et al. (2003), Chemom. Intell. Lab. Syst. 66, 191: the
  within-sample deviations of the external spectra (each from its own
  sample's mean; groups of one row dropped), their leading right singular
  vectors V above max(size) eps(s_1) (at most NumComponents), projected out
  about the calibration mean.
- GLSW, Martens et al. (2003), J. Chemometrics 17, 153 (the PLS_Toolbox
  form PATworks documents): the eigen-decomposition (numpy.linalg.eigh, not
  an SVD) of the nuisance covariance C (divisor n - 1 when centred; the
  plain average of the group covariances in grouped mode; of target minus
  reference rows in paired mode), G = V diag(1 / sqrt(1 + d / alpha^2)) V'
  with d relative to the largest eigenvalue by default; new spectra x G.

Data:
1. beer (Norgaard et al. 2000; web/data/beer.json, 40 calibration and 20
   test beers, 926 wavelengths): every filter fitted on the calibration
   rows (and their extract), applied to all 60.
2. A simulated temperature effect on beer: the spectrum of beer i at
   temperature tau is its spectrum plus tau a + tau^2 b + tau c, with a and b
   Gaussian bands (1450 nm and 1940 nm, SD 40 and 60 nm, heights 0.08 and
   0.03) and c a slope of 0.02 across the axis. External spectra: six
   calibration beers (C1, C8, C15, C22, C29, C36) at tau = -1, -1/3, 1/3, 1,
   labelled by beer. Test beers at tau_i = sin(1.7 i) (i = 1..20). EPO and
   GLSW (grouped; paired: the six beers at tau = 1, 1/3, -1/3, 1, 1/3, -1/3
   against the same beers at tau = -1; single) are fitted on the
   calibration beers with these external spectra, then a 4-LV PLS1 (NIPALS)
   on the filtered calibration predicts the warm and cold test beers.
3. Cross-validations on the beer calibration, venetian folds (row i in fold
   i mod 5), PLS1 by NIPALS with 1-6 LV: every filter refitted on the
   training rows of each fold (with their responses only), applied to the
   held-out rows.
4. Exactly rank-3 spectra on an offset (low_rank_case): Wold OSC where the
   1e-12 floor of the generalised inverse decides which singular values are
   kept.
5. Replicates for GLSW grouped by the rows' own groups: 16 samples x 3
   replicates, 60 variables, replicate variation along two fixed shapes;
   cross-validated with the samples' groups kept together.

Transformed spectra are stored as the first and last test rows whole, and
all rows times a fixed 926 x 3 matrix of N(0, 1) values (seed 20261218),
to keep the file small.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
EPS = np.finfo(float).eps


def encode(array):
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def matlab_eps(x):
    return np.spacing(abs(x)) if x != 0 else np.nextafter(0, 1)


def pinv(A, rcond=None):
    """NumPy pinv; default cutoff max(size) eps s_max as PATworks."""
    if rcond is None:
        rcond = max(A.shape) * EPS
    return np.linalg.pinv(A, rcond=rcond)


def right_vectors(A, count):
    """Leading right singular vectors (columns) and all singular values."""
    _, s, Vt = np.linalg.svd(A, full_matrices=False)
    return Vt[:count].T, s


# ------------------------------------------------------------------ filters

class Fitted:
    def __init__(self, mean, W, P, sequential=True, info=None):
        self.mean, self.W, self.P, self.sequential = mean, W, P, sequential
        self.info = info or {}

    def transform(self, X):
        Xc = X - self.mean
        if self.sequential:
            for k in range(self.W.shape[1]):
                t = Xc @ self.W[:, k]
                Xc = Xc - np.outer(t, self.P[:, k])
        else:
            Xc = Xc - (Xc @ self.W) @ self.P.T
        return Xc + self.mean


class Shrink:
    def __init__(self, G, offset=None):
        self.G, self.offset = G, offset

    def transform(self, X):
        if self.offset is not None:
            X = X - self.offset
        return X @ self.G


def osc(X, Y, components, method="wold", tol=1e-6, max_iter=500):
    mean = X.mean(0)
    Xk = X - mean
    Yc = Y - Y.mean(0)
    total = (Xk ** 2).sum()
    Ypinv = pinv(Yc)
    proj = lambda t: Yc @ (Ypinv @ t)
    if method == "fearn":
        Wy = Xk.T @ Yc
        Z = Xk - (Xk @ Wy) @ pinv(Wy.T @ Wy) @ Wy.T
        Wo, _ = right_vectors(Z, components)
        Wo = Wo / np.linalg.norm(Wo, axis=0)
        T = Xk @ Wo
        P = Xk.T @ T @ pinv(T.T @ T)
        residual = Xk - T @ P.T
        return Fitted(mean, Wo, P, info={"retained": (residual ** 2).sum() / total,
                                          "iterations": [1] * components})
    Ws, Ps, iterations = [], [], []
    for _ in range(components):
        U, s, Vt = np.linalg.svd(Xk, full_matrices=False)
        t = Xk @ Vt[0]
        if method == "wold":
            rcond = max(max(Xk.shape) * EPS, 1e-12)
            Xpinv = np.linalg.pinv(Xk, rcond=rcond)
            for it in range(1, max_iter + 1):
                t_star = t - proj(t)
                w = Xpinv @ t_star
                t_new = Xk @ w
                change = np.linalg.norm(t_new - t) / max(np.linalg.norm(t), EPS)
                t = t_new
                if change < tol:
                    break
            w = w / np.linalg.norm(w)
        else:
            def ortho(t):
                m = t.mean()
                c = t - m
                return c - proj(c) + m
            for it in range(1, max_iter + 1):
                t_star = ortho(t)
                w = Xk.T @ t_star / (t_star @ t_star)
                w = w / np.linalg.norm(w)
                t_new = Xk @ w
                if np.linalg.norm(t_new - t) / max(np.linalg.norm(t), EPS) < tol:
                    break
                t = t_new
            w = Xk.T @ ortho(t)
            w = w / np.linalg.norm(w)
        t = Xk @ w
        p = Xk.T @ t / (t @ t)
        Xk = Xk - np.outer(t, p)
        Ws.append(w)
        Ps.append(p)
        iterations.append(it)
    return Fitted(mean, np.column_stack(Ws), np.column_stack(Ps),
                  info={"retained": (Xk ** 2).sum() / total, "iterations": iterations})


def opls(X, Y, components):
    mean = X.mean(0)
    Xk = X - mean
    Yc = Y - Y.mean(0)
    total = (Xk ** 2).sum()
    Wo, Po = [], []
    for _ in range(components):
        u = np.linalg.svd(Xk.T @ Yc, full_matrices=False)[0][:, 0]
        w = u / np.linalg.norm(u)
        t = Xk @ w
        p = Xk.T @ t / (t @ t)
        wo = p - (w @ p) * w
        wo = wo / np.linalg.norm(wo)
        to = Xk @ wo
        po = Xk.T @ to / (to @ to)
        Xk = Xk - np.outer(to, po)
        Wo.append(wo)
        Po.append(po)
    return Fitted(mean, np.column_stack(Wo), np.column_stack(Po), info={"retained": (Xk ** 2).sum() / total})


def direct(X, Y, components):
    mean = X.mean(0)
    Xc = X - mean
    Yc = Y - Y.mean(0)
    residual = Xc - Yc @ (pinv(Yc) @ Xc)
    V, _ = right_vectors(residual, components)
    corrected = Xc - (Xc @ V) @ V.T
    return Fitted(mean, V, V, sequential=False, info={"retained": (corrected ** 2).sum() / (Xc ** 2).sum()})


def groups_of(labels):
    order = {}
    return np.array([order.setdefault(label, len(order)) for label in labels])


def epo(X, components, external, labels):
    mean = X.mean(0)
    if labels is None:
        D = external - external.mean(0)
    else:
        g = groups_of(labels)
        rows = []
        for k in np.unique(g):
            block = external[g == k]
            if len(block) >= 2:
                rows.append(block - block.mean(0))
        D = np.vstack(rows)
    V, s = right_vectors(D, D.shape[1])
    tolerance = max(D.shape) * matlab_eps(s[0])
    count = min(components, int((s > tolerance).sum()))
    V = V[:, :count]
    return Fitted(mean, V, V, sequential=False, info={"directions": count})


def glsw(X, alpha=0.02, mode="single", relative=True, center=True, components=None, external=None,
         labels=None, reference=None, row_groups=None):
    nuisance = X if external is None else external
    offset = None
    if mode == "paired":
        D = nuisance - reference
        C = np.cov(D, rowvar=False, ddof=1 if center else 0) if center else D.T @ D / len(D)
    elif mode == "grouped":
        g = groups_of(labels if external is not None else row_groups)
        covs = []
        for k in np.unique(g):
            block = nuisance[g == k]
            if center and len(block) < 2:
                continue
            covs.append(np.cov(block, rowvar=False, ddof=1) if center else block.T @ block / len(block))
        C = sum(covs) / len(covs)
    else:
        C = np.cov(nuisance, rowvar=False, ddof=1) if center else nuisance.T @ nuisance / len(nuisance)
    d, V = np.linalg.eigh((C + C.T) / 2)
    order = np.argsort(d)[::-1]
    d, V = np.maximum(d[order], 0), V[:, order]
    keep = d > max(C.shape) * EPS * d[0]
    if components is not None:
        keep &= np.arange(len(d)) < components
    d, V = d[keep], V[:, keep]
    scaled = d / d.max() if relative else d
    attenuation = 1 / np.sqrt(1 + scaled / alpha ** 2)
    G = np.eye(X.shape[1]) + V @ np.diag(attenuation - 1) @ V.T
    return Shrink(G), {"eigenvalues": d, "attenuations": attenuation}


def snv(X):
    return (X - X.mean(1, keepdims=True)) / X.std(1, keepdims=True)


def nipals(X, y, count):
    """PLS1 (Wold's NIPALS with X and y deflation): coefficients for 1..count LV."""
    xm, ym = X.mean(0), y.mean()
    Xk, yk = X - xm, y - ym
    W, P, q, out = [], [], [], []
    for _ in range(count):
        w = Xk.T @ yk
        w = w / np.linalg.norm(w)
        t = Xk @ w
        tt = t @ t
        p = Xk.T @ t / tt
        c = yk @ t / tt
        Xk = Xk - np.outer(t, p)
        yk = yk - c * t
        W.append(w), P.append(p), q.append(c)
        Wm, Pm = np.column_stack(W), np.column_stack(P)
        b = Wm @ np.linalg.solve(Pm.T @ Wm, np.array(q))
        out.append((b, ym - xm @ b))
    return out


# ------------------------------------------------------------------ data

def beer():
    d = json.loads((ROOT / "web/data/beer.json").read_text())
    axis = np.array(d["axis"], dtype=float)
    Xc, yc = np.array(d["calibration"]["X"], dtype=float), np.array(d["calibration"]["y"], dtype=float)
    Xt, yt = np.array(d["test"]["X"], dtype=float), np.array(d["test"]["y"], dtype=float)
    return axis, Xc, yc, Xt, yt


def temperature_shapes(axis):
    a = 0.08 * np.exp(-0.5 * ((axis - 1450) / 40) ** 2)
    b = 0.03 * np.exp(-0.5 * ((axis - 1940) / 60) ** 2)
    c = 0.02 * (axis - axis[0]) / (axis[-1] - axis[0])
    return a, b, c


def replicates():
    n_samples, reps, p = 16, 3, 60
    grid = np.linspace(0, 1, p)
    s = np.arange(1, n_samples + 1)
    conc = 1 + 0.5 * np.sin(0.9 * s)
    other = np.cos(1.3 * s)
    band = np.exp(-((grid - 0.35) / 0.08) ** 2)
    interferent = np.exp(-((grid - 0.6) / 0.15) ** 2)
    shape1 = np.exp(-((grid - 0.5) / 0.3) ** 2)
    shape2 = grid - 0.5
    rows, y, labels = [], [], []
    for i in range(n_samples):
        for r in range(reps):
            e1 = 0.3 * np.sin(2.3 * (3 * i + r) + 1)
            e2 = 0.2 * np.cos(1.7 * (3 * i + r))
            noise = 0.002 * np.sin(np.arange(p) * (i + 1) + r)
            rows.append(conc[i] * band + other[i] * interferent + e1 * shape1 + e2 * shape2 + noise)
            y.append(conc[i])
            labels.append(f"S{i + 1}")
    return np.array(rows), np.array(y), labels


def low_rank_case():
    """Exactly rank-3 spectra on an offset of 200: rounding of the offset
    leaves centred singular values near 1e-13 s_1, between max(n, p) eps and
    the 1e-12 floor of Wold's generalised inverse, which drops them. Stored:
    the filtered spectra and the weights, one row per component."""
    n, p, k = 30, 40, 3
    i = np.arange(1, n + 1, dtype=float)
    grid = np.linspace(0, 1, p)
    C = np.column_stack([1 + 0.5 * np.sin(0.7 * i * (j + 1)) for j in range(k)])
    S = np.vstack([np.exp(-((grid - c) / 0.1) ** 2) for c in np.linspace(0.2, 0.8, k)])
    X = C @ S + 200.0
    y = C[:, 0] + 0.1 * C[:, 1]
    s = np.linalg.svd(X - X.mean(0), compute_uv=False)
    ratios = s / s[0]
    tail = ratios[k:]
    # The case binds the floor: a tail value between the two cutoffs, none near either.
    assert tail[0] > 10 * max(n, p) * EPS and tail.max() < 0.5e-12, ratios[:6]
    fitted = osc(X, y[:, None], 2)
    return {"X": encode(X), "y": encode(y), "step": {"step": "OSC", "NumComponents": 2},
            "singularRatios": encode(ratios[:6]), "transformed": encode(fitted.transform(X)),
            # The floor shows in the weights (w = X^+ t*): kept, the tail adds
            # parts along directions X maps to nearly nothing, which leave the
            # scores X w, and so the filtered spectra, as they are.
            "weights": encode(fitted.W.T),
            "numIterations": fitted.info["iterations"]}


# ------------------------------------------------------------------ cases

def main():
    axis, Xc, yc, Xt, yt = beer()
    rng = np.random.default_rng(20261218)
    R = rng.standard_normal((Xc.shape[1], 3))
    allX = np.vstack([Xc, Xt])
    Y = yc[:, None]

    a, b, c = temperature_shapes(axis)
    warm = lambda X, tau: X + np.outer(tau, a) + np.outer(tau ** 2, b) + np.outer(tau, c)
    chosen = [0, 7, 14, 21, 28, 35]
    taus = np.array([-1, -1 / 3, 1 / 3, 1])
    external = np.vstack([warm(np.repeat(Xc[[i]], 4, 0), taus) for i in chosen])
    ext_labels = [f"C{i + 1}" for i in chosen for _ in taus]
    reference = np.vstack([warm(Xc[[i]], np.array([-1.0])) for i in chosen])
    target_taus = np.array([1, 1 / 3, -1 / 3, 1, 1 / 3, -1 / 3])
    target = np.vstack([warm(Xc[[i]], np.array([t])) for i, t in zip(chosen, target_taus)])
    test_tau = np.sin(1.7 * np.arange(1, 21))
    Xt_warm = warm(Xt, test_tau)
    # The external spectra plus C40 at tau = 1/2 alone: a group of one row.
    external_plus = np.vstack([external, warm(Xc[[39]], np.array([0.5]))])
    ext_labels_plus = ext_labels + ["C40"]

    def stored(fitted, extra=None):
        out = {"testFirst": encode(fitted.transform(Xt[:1])[0]),
               "testLast": encode(fitted.transform(Xt[-1:])[0]),
               "projection": encode(fitted.transform(allX) @ R)}
        out.update(extra or {})
        return out

    filters = []
    specs = [
        ("osc_wold_1", {"step": "OSC", "NumComponents": 1}, lambda: osc(Xc, Y, 1)),
        ("osc_wold_2", {"step": "OSC", "NumComponents": 2}, lambda: osc(Xc, Y, 2)),
        ("osc_sjoblom_1", {"step": "OSC", "NumComponents": 1, "Method": "sjoblom", "Tolerance": 1e-10,
                           "MaxIterations": 5000},
         lambda: osc(Xc, Y, 1, "sjoblom", 1e-10, 5000)),
        ("osc_fearn_2", {"step": "OSC", "NumComponents": 2, "Method": "fearn"}, lambda: osc(Xc, Y, 2, "fearn")),
        ("opls_1", {"step": "OPLSFilter", "NumComponents": 1}, lambda: opls(Xc, Y, 1)),
        ("opls_3", {"step": "OPLSFilter", "NumComponents": 3}, lambda: opls(Xc, Y, 3)),
        ("do_1", {"step": "DirectOrthogonalization", "NumComponents": 1}, lambda: direct(Xc, Y, 1)),
        ("do_3", {"step": "DirectOrthogonalization", "NumComponents": 3}, lambda: direct(Xc, Y, 3)),
    ]
    for name, step, run in specs:
        fitted = run()
        extra = {"retainedVarianceRatio": fitted.info["retained"]}
        if "iterations" in fitted.info:
            extra["numIterations"] = fitted.info["iterations"]
        filters.append({"name": name, "step": step, **stored(fitted, extra)})

    # External-nuisance filters: their inputs by name, rebuilt by the readers.
    nuisance_specs = [
        ("epo_grouped_2", {"step": "EPO", "NumComponents": 2, "XExternal": "external",
                           "ExternalSampleIDs": "externalLabels"},
         lambda: (epo(Xc, 2, external, ext_labels), {})),
        ("epo_centred_1", {"step": "EPO", "NumComponents": 1, "XExternal": "external"},
         lambda: (epo(Xc, 1, external, None), {})),
        ("glsw_grouped", {"step": "GLSW", "Mode": "grouped", "XExternal": "external",
                          "ExternalSampleIDs": "externalLabels"},
         lambda: glsw(Xc, mode="grouped", external=external, labels=ext_labels)),
        ("glsw_paired_covariance", {"step": "GLSW", "Mode": "paired", "Alpha": 0.05, "Normalization": "covariance",
                                    "XExternal": "target", "XReference": "reference"},
         lambda: glsw(Xc, alpha=0.05, mode="paired", relative=False, external=target, reference=reference)),
        ("glsw_single_3", {"step": "GLSW", "NumComponents": 3, "XExternal": "external"},
         lambda: glsw(Xc, components=3, external=external)),
        ("glsw_calibration", {"step": "GLSW", "Alpha": 0.1}, lambda: glsw(Xc, alpha=0.1)),
        # Center=false: second moments about zero, divisor n (single, paired)
        # or n_g per group with every group kept (grouped); absolute
        # variances so that the divisor shows.
        ("glsw_single_uncentred", {"step": "GLSW", "Alpha": 0.05, "Center": False, "Normalization": "covariance",
                                   "XExternal": "external"},
         lambda: glsw(Xc, alpha=0.05, relative=False, center=False, external=external)),
        ("glsw_paired_uncentred", {"step": "GLSW", "Mode": "paired", "Alpha": 0.05, "Center": False,
                                   "Normalization": "covariance", "XExternal": "target", "XReference": "reference"},
         lambda: glsw(Xc, alpha=0.05, mode="paired", relative=False, center=False, external=target,
                      reference=reference)),
        ("glsw_grouped_uncentred", {"step": "GLSW", "Mode": "grouped", "Alpha": 0.05, "Center": False,
                                    "Normalization": "covariance", "XExternal": "externalPlus",
                                    "ExternalSampleIDs": "externalLabelsPlus"},
         lambda: glsw(Xc, alpha=0.05, mode="grouped", relative=False, center=False, external=external_plus,
                      labels=ext_labels_plus)),
        # Centred, with a group of one row: dropped, and not counted in the
        # average of the group covariances (visible in absolute variances).
        ("glsw_grouped_singleton", {"step": "GLSW", "Mode": "grouped", "Alpha": 0.05, "Normalization": "covariance",
                                    "XExternal": "externalPlus", "ExternalSampleIDs": "externalLabelsPlus"},
         lambda: glsw(Xc, alpha=0.05, mode="grouped", relative=False, external=external_plus,
                      labels=ext_labels_plus)),
    ]
    pls_rows = {}
    for name, step, run in nuisance_specs:
        fitted, info = run()
        extra = {}
        if "eigenvalues" in info:
            extra = {"eigenvalues": encode(info["eigenvalues"][:10]), "attenuations": encode(info["attenuations"][:10]),
                     "numDirections": int(len(info["eigenvalues"]))}
        else:
            extra = {"numDirections": int(fitted.W.shape[1])}
        # A 4-LV PLS1 on the filtered calibration, on the warm test beers.
        coef, coef0 = nipals(fitted.transform(Xc), yc, 4)[-1]
        rmsep = float(np.sqrt(np.mean((fitted.transform(Xt_warm) @ coef + coef0 - yt) ** 2)))
        extra["warmRMSEP"] = rmsep
        pls_rows[name] = rmsep
        filters.append({"name": name, "step": step, **stored(fitted, extra)})
    coef, coef0 = nipals(Xc, yc, 4)[-1]
    plain = {"cold": float(np.sqrt(np.mean((Xt @ coef + coef0 - yt) ** 2))),
             "warm": float(np.sqrt(np.mean((Xt_warm @ coef + coef0 - yt) ** 2)))}

    # Cross-validations, venetian 5 folds, 1..6 LV.
    folds = np.arange(len(yc)) % 5

    def cv(fit_filter, X, y, folds, count, groups=None):
        pred = np.full((count, len(y)), np.nan)
        for k in np.unique(folds):
            train, test = folds != k, folds == k
            Xtr = X[train]
            f = fit_filter(Xtr, y[train], None if groups is None else [g for g, m in zip(groups, train) if m])
            out = f.transform(Xtr)
            for a_, (bb, b0_) in enumerate(nipals(out, y[train], count)):
                pred[a_, test] = f.transform(X[test]) @ bb + b0_
        rmsecv = np.sqrt(np.mean((pred - y) ** 2, axis=1))
        return pred, rmsecv

    cv_specs = [
        ("cv_osc_fearn_1", [{"step": "OSC", "NumComponents": 1, "Method": "fearn"}],
         lambda X, y, g: osc(X, y[:, None], 1, "fearn"), False),
        ("cv_osc_wold_1", [{"step": "OSC", "NumComponents": 1}], lambda X, y, g: osc(X, y[:, None], 1), False),
        ("cv_snv_osc_wold_2", [{"step": "SNV"}, {"step": "OSC", "NumComponents": 2}],
         lambda X, y, g: osc(X, y[:, None], 2), True),
        ("cv_opls_2", [{"step": "OPLSFilter", "NumComponents": 2}], lambda X, y, g: opls(X, y[:, None], 2), False),
        ("cv_do_1", [{"step": "DirectOrthogonalization", "NumComponents": 1}],
         lambda X, y, g: direct(X, y[:, None], 1), False),
        ("cv_epo_2", [{"step": "EPO", "NumComponents": 2, "XExternal": "external",
                       "ExternalSampleIDs": "externalLabels"}],
         lambda X, y, g: epo(X, 2, external, ext_labels), False),
        ("cv_glsw_grouped", [{"step": "GLSW", "Mode": "grouped", "XExternal": "external",
                              "ExternalSampleIDs": "externalLabels"}],
         lambda X, y, g: glsw(X, mode="grouped", external=external, labels=ext_labels)[0], False),
    ]
    cvs = []
    for name, steps, fit_filter, use_snv in cv_specs:
        X = snv(Xc) if use_snv else Xc
        pred, rmsecv = cv(fit_filter, X, yc, folds, 6)
        cvs.append({"name": name, "data": "beer", "steps": steps, "folds": "venetian5", "components": 6,
                    "rmsecv": encode(rmsecv), "predictions": encode(pred[3])})

    Xr, yr, labels = replicates()
    rep_folds = np.array([int(label[1:]) % 4 for label in labels])
    pred, rmsecv = cv(lambda X, y, g: glsw(X, alpha=0.05, mode="grouped", row_groups=g)[0], Xr, yr, rep_folds, 4,
                      labels)
    plain_pred, plain_rmsecv = cv(lambda X, y, g: Fitted(X.mean(0), np.zeros((X.shape[1], 0)),
                                                         np.zeros((X.shape[1], 0))), Xr, yr, rep_folds, 4)
    cvs.append({"name": "cv_glsw_rows_grouped", "data": "replicates", "steps": [
        {"step": "GLSW", "Alpha": 0.05, "Mode": "grouped"}], "folds": "groups mod 4", "components": 4,
        "rmsecv": encode(rmsecv), "predictions": encode(pred[3]), "plainRMSECV": encode(plain_rmsecv)})

    out = {
        "generator": "tools/make_orthogonal_reference.py",
        "numpy": np.__version__,
        "projection": encode(R),
        "temperature": {"shapes": encode(np.vstack([a, b, c])), "chosen": chosen, "taus": encode(taus),
                        "targetTaus": encode(target_taus),
                        "testTaus": encode(test_tau), "plainRMSEP": plain},
        "singleton": {"row": 39, "tau": 0.5},
        "replicates": {"X": encode(Xr), "y": encode(yr), "groups": labels,
                       "folds": encode(rep_folds)},
        "lowRank": low_rank_case(),
        "filters": filters,
        "crossValidations": cvs,
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/orthogonal_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target.name} ({target.stat().st_size} bytes): {len(filters)} filters, {len(cvs)} cross-validations")
    print(f"PLS 4 LV RMSEP: cold {plain['cold']:.4f}, warm {plain['warm']:.4f}; "
          + ", ".join(f"{k} {v:.4f}" for k, v in pls_rows.items()))
    for c_ in cvs:
        print(f"  {c_['name']}: RMSECV {np.round(c_['rmsecv'], 4).tolist()}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for the smoothers group.

    python3 -I tools/make_smoothers_reference.py

Writes crates/patworks-core/tests/fixtures/smoothers_reference.json, read by
crates/patworks-core/tests/smoothers_patworks.rs (independent_reference) and
tools/check_smoothers.mjs. Same case layout as smoothers_patworks.json
(tools/extract_smoothers_fixtures.py), except that a matrix may be given as
{"beer": "calibration" | "test", "rows": [...]}: rows of web/data/beer.json,
and an applied X of "fit" is the fit rows.

Written from the papers and from what the PATworks help text defines, not
from the Rust port, with SciPy's own routines where it has one:

- SplineBaseline: scipy CubicSpline (not-a-knot, extrapolated) through the
  anchors.
- IModPolyBaseline (Zhao et al. 2007): numpy lstsq polynomial on
  linspace(-1, 1, p); DEV the sample SD of the residual; peaks above fit + DEV
  leave the first pass; clip to fit + DEV until |DEV - DEV_prev| / DEV < tol.
- SNIPBaseline (Ryan et al. 1988): for k = 1..W, v = min(v, (v[i-k] +
  v[i+k]) / 2); LLS map log(log(sqrt(x + 1) + 1) + 1) and its inverse.
- TopHatBaseline: scipy.ndimage minimum_filter1d then maximum_filter1d
  (mode "nearest", which equals windows that shrink at the ends for a
  minimum or maximum); the smoothed variant a shrinking moving mean by
  cumulative sums.
- GaussianSmoother: the dense Nadaraya-Watson kernel on the axis, cut at
  Truncate*Sigma and renormalised per row.
- LOWESSSmoother (Cleveland 1979): per point, the q nearest neighbours
  (stable sort of the distances: ties to the left), tricube weights, a
  weighted least-squares line by numpy lstsq; robustness by bisquare weights
  on 6 median|r|, a window without weight keeping its previous value.
  Cases on uneven random axes and on beer's evenly spaced axis (nm and
  index) with an even q. A tie between the two window ends cannot change
  the fit (the tied point lies at the radius, tricube weight 0); the
  windows themselves are pinned by a unit test in smoothers.rs.
- PSplineSmoother (Eilers and Marx 1996): scipy BSpline.design_matrix on
  equally spaced knots, the dense penalty np.diff(I, order), dense solves;
  GCV and leave-one-out CV from the dense hat matrix.
- ModifiedSincFilter (Schmid, Rath and Diebold 2022): the kernel sinc((n+4)/2
  x) times the window a exp(-alpha x^2) + b (exp(-alpha (x-2)^2) +
  exp(-alpha (x+2)^2)) + c with w(0) = 1, w(1) = 0, w'(1) = 0 (numpy solve),
  the paper's passband corrections, numpy.pad and numpy.convolve.
- WaveletDenoiser (Donoho and Johnstone 1994, 1995): each level as the dense
  orthogonal matrices H, G of the circular filter bank (rows h[k] at column
  (2m + k) mod n), inverted with their transposes; SURE from its definition
  n - 2 #{|x| <= t} + sum(min(x^2, t^2)) at t = |x_k|, the universal
  threshold on sparse levels. The filter table is checked for orthonormality
  of its even shifts, sum sqrt(2) and the Daubechies vanishing moments.
- SIMCADerivative: scipy.signal.savgol_coeffs(W, 2, deriv=1), valid
  correlation.
- EISC (Pedersen et al. 2002): per spectrum, numpy lstsq of the reference on
  [x, polynomial, -K]; z = b x + polynomial part; K from the centred
  inverted-MSC-corrected spectra and responses (pinv).
- OPLEC (Chen, Morris and Martin 2006): numpy svd; the null vector of
  [T, -y T] by full svd; spectra divided by x V alpha.
- SpectralBandFeatures: numpy.interp at the band limits, numpy.trapezoid,
  the straight line between the limits, plateau midpoints.
- Pipelines on beer: venetian folds (row i in fold i mod 5); each training
  fold refits the steps that learn (EISC) with its own responses, PLS1 by
  NIPALS on the centred training rows.

Tolerances (see check_smoothers.mjs): linear smoothers and filters 1e-12
relative to the data scale (different summation order); the factorised
systems (P-splines, EISC, OPLEC) 1e-9 to 1e-8 (condition numbers of 1e3 to
1e6); IModPoly, SNIP and the morphology match to 1e-12 (the same discrete
decisions); RMSECV 1e-8.
"""
import json
import pathlib

import numpy as np
from scipy import ndimage
from scipy.interpolate import BSpline, CubicSpline
from scipy.signal import savgol_coeffs

ROOT = pathlib.Path(__file__).resolve().parents[1]
BEER = json.loads((ROOT / "web/data/beer.json").read_text())


def encode(array):
    array = np.atleast_2d(np.asarray(array, dtype=float))
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def beer(role, rows):
    X = np.array(BEER[role]["X"], dtype=float)
    return X[rows], {"beer": role, "rows": list(rows)}


AXIS = np.array(BEER["axis"], dtype=float)


def apply(X, expected, abs_tol, what="transform", rel_tol=0.0, axis=None, ref=None, **extra):
    item = {"X": ref if ref is not None else encode(X), "what": what, "expected": encode(expected),
            "absTol": abs_tol, "relTol": rel_tol}
    if axis is not None:
        item["axis"] = np.asarray(axis, dtype=float).tolist()
    item.update(extra)
    return item


def case(name, method, step, X, applies, axis=None, y=None, ref=None, **extra):
    fit = {"X": ref if ref is not None else encode(X)}
    if axis is not None:
        fit["axis"] = np.asarray(axis, dtype=float).tolist()
    if y is not None:
        fit["y"] = np.asarray(y, dtype=float).ravel().tolist()
    applies = [dict(a, X="fit") if a["X"] == fit["X"] else a for a in applies]
    out = {"name": name, "method": method, "step": step, "fit": fit, "apply": applies}
    out.update(extra)
    return out


def linspace(a, b, n):
    out = a + (np.arange(n) * (b - a)) / (n - 1)
    out[0], out[-1] = a, b
    return out


# ------------------------------------------------------------------ synthetic data

def raman(n_rows=2, p=500, seed=1):
    rng = np.random.RandomState(seed)
    x = np.arange(p, dtype=float)
    peaks = (np.exp(-((x - 120) / 4) ** 2) + 0.7 * np.exp(-((x - 260) / 7) ** 2)
             + 0.4 * np.exp(-((x - 390) / 3) ** 2))
    rows = []
    for i in range(n_rows):
        baseline = 0.5 + 0.3 * i + 0.8 * np.sin(x / 300 + i) + 0.0005 * x
        rows.append((1 + 0.2 * i) * peaks + baseline + 0.002 * rng.standard_normal(p))
    return np.array(rows)


def uneven(p=160, seed=3):
    rng = np.random.RandomState(seed)
    axis = np.sort(rng.uniform(1000, 1100, p))
    axis = np.unique(axis)
    clean = np.sin((axis - 1000) / 12) + np.exp(-((axis - 1050) / 3) ** 2)
    X = np.vstack([clean + 0.05 * rng.standard_normal(axis.size), 2 * clean + 0.1 * rng.standard_normal(axis.size)])
    return axis, X


# ------------------------------------------------------------------ references

def spline_baseline(X, indices):
    p = X.shape[1]
    return np.array([CubicSpline(indices, row[indices], bc_type="not-a-knot", extrapolate=True)(np.arange(p))
                     for row in X])


def imodpoly(X, order, tol=0.05, max_iter=100):
    p = X.shape[1]
    t = linspace(-1.0, 1.0, p)
    V = t[:, None] ** np.arange(order + 1)
    out = []
    for row in X:
        work = row.copy()
        keep = np.ones(p, bool)
        previous = np.inf
        for it in range(1, max_iter + 1):
            coef = np.linalg.lstsq(V[keep], work[keep], rcond=None)[0]
            fit = V @ coef
            dev = np.std(work[keep] - fit[keep], ddof=1)
            if it == 1:
                peaks = keep & (work > fit + dev)
                if np.count_nonzero(keep & ~peaks) > order + 1:
                    keep &= ~peaks
            work[keep] = np.minimum(work[keep], fit[keep] + dev)
            if dev == 0 or abs(dev - previous) / dev < tol:
                break
            previous = dev
        out.append(V @ coef)
    return np.array(out)


def snip(X, width, decreasing=False, lls=False):
    v = np.log(np.log(np.sqrt(X + 1) + 1) + 1) if lls else X.copy()
    p = X.shape[1]
    ks = range(width, 0, -1) if decreasing else range(1, width + 1)
    for k in ks:
        if 2 * k >= p:
            continue
        mean = (v[:, :-2 * k] + v[:, 2 * k:]) / 2
        v[:, k:p - k] = np.minimum(v[:, k:p - k], mean)
    if lls:
        return np.minimum((np.exp(np.exp(v) - 1) - 1) ** 2 - 1, X)
    return v


def tophat(X, w, smooth=False):
    opened = ndimage.maximum_filter1d(ndimage.minimum_filter1d(X, 2 * w + 1, axis=1, mode="nearest"),
                                      2 * w + 1, axis=1, mode="nearest")
    if not smooth:
        return opened
    p = X.shape[1]
    c = np.concatenate([np.zeros((X.shape[0], 1)), np.cumsum(opened, axis=1)], axis=1)
    lo = np.maximum(np.arange(p) - w, 0)
    hi = np.minimum(np.arange(p) + w, p - 1)
    return (c[:, hi + 1] - c[:, lo]) / (hi - lo + 1)


def gaussian(X, coords, sigma, truncate):
    d = coords[:, None] - coords[None, :]
    K = np.exp(-0.5 * (d / sigma) ** 2) * (np.abs(d) <= truncate * sigma)
    K /= K.sum(axis=1, keepdims=True)
    return X @ K.T


def lowess(X, coords, span, iterations):
    p = coords.size
    q = min(p, max(2, int(np.floor(span * p + 0.5))))
    hoods = []
    for i in range(p):
        d = np.abs(coords - coords[i])
        idx = np.sort(np.argsort(d, kind="stable")[:q])
        r = d[idx].max()
        u = d[idx] / r if r > 0 else np.zeros(q)
        hoods.append((idx, np.clip(1 - u ** 3, 0, None) ** 3))

    def local(row, robust):
        out = np.empty(p)
        dead = np.zeros(p, bool)
        for i, (idx, tri) in enumerate(hoods):
            w = tri * robust[idx]
            if w.sum() == 0:
                dead[i] = True
                continue
            A = np.column_stack([np.ones(q), coords[idx] - coords[i]]) * np.sqrt(w)[:, None]
            out[i] = np.linalg.lstsq(A, row[idx] * np.sqrt(w), rcond=None)[0][0]
        return out, dead

    result = []
    for row in X:
        fit, _ = local(row, np.ones(p))
        for _ in range(iterations):
            r = row - fit
            s = 6 * np.median(np.abs(r))
            if s == 0:
                break
            new, dead = local(row, np.clip(1 - (r / s) ** 2, 0, None) ** 2)
            new[dead] = fit[dead]
            fit = new
        result.append(fit)
    return np.array(result)


def pspline_basis(coords, knots, degree):
    lo, hi = coords.min(), coords.max()
    nseg = max(1, min(knots, coords.size) - 1)
    step = (hi - lo) / nseg
    t = lo + step * np.arange(-degree, nseg + degree + 1)
    B = BSpline.design_matrix(np.clip(coords, lo, hi), t, degree).toarray()
    return B


def pspline(X, coords, knots, degree, order, lam):
    B = pspline_basis(coords, knots, degree)
    D = np.diff(np.eye(B.shape[1]), order, axis=0)
    A = B.T @ B + lam * D.T @ D
    return (B @ np.linalg.solve(A, B.T @ X.T)).T, B @ np.linalg.solve(A, B.T)


def pspline_search(X, coords, knots, degree, order, grid, criterion):
    m = X.shape[1]
    crit = np.zeros((X.shape[0], len(grid)))
    for k, lam in enumerate(grid):
        Z, H = pspline(X, coords, knots, degree, order, lam)
        R = X - Z
        h = np.diag(H)
        if criterion == "gcv":
            crit[:, k] = (R ** 2).sum(axis=1) / m / (1 - h.sum() / m) ** 2
        else:
            crit[:, k] = np.sqrt(((R / (1 - h)) ** 2).sum(axis=1) / m)
    best = crit.argmin(axis=1)
    Z = np.array([pspline(X[i:i + 1], coords, knots, degree, order, grid[best[i]])[0][0]
                  for i in range(X.shape[0])])
    return Z, np.array(grid)[best], crit


SINC_CORRECTIONS = {6: [(0.00172, 0.02437, 1.64375)],
                    8: [(0.00440, 0.08821, 2.35938), (0.00615, 0.02472, 3.63594)],
                    10: [(0.00118, 0.04219, 2.74688), (0.00367, 0.12780, 2.77031)]}


def sinc_kernel(window, n, alpha, corrections=True):
    m = (window - 1) // 2
    x = np.arange(-m, m + 1) / (m + 1)
    g = lambda s: np.exp(-alpha * s ** 2)
    dg = lambda s: -2 * alpha * s * np.exp(-alpha * s ** 2)
    # w(s) = a g(s) + b (g(s - 2) + g(s + 2)) + c with w(0) = 1, w(1) = 0, w'(1) = 0.
    M = np.array([[g(0), g(-2) + g(2), 1], [g(1), g(-1) + g(3), 1], [dg(1), dg(-1) + dg(3), 0]])
    a, b, c = np.linalg.solve(M, [1, 0, 0])
    w = a * g(x) + b * (g(x - 2) + g(x + 2)) + c
    kernel = np.sinc((n + 4) / 2 * x) * w
    if corrections and n in SINC_CORRECTIONS and m >= n / 2 + 2:
        nu = 2 - (n // 2) % 2
        for j, (k1, k2, k3) in enumerate(SINC_CORRECTIONS[n]):
            kernel += (k1 + k2 / (k3 - m) ** 3) * w * x * np.sin((2 * j + nu) * np.pi * x)
    kernel = (kernel + kernel[::-1]) / 2
    return kernel / kernel.sum()


def sinc_filter(X, window, n, alpha, mode, corrections=True, axis=1):
    k = sinc_kernel(window, n, alpha, corrections)
    m = (window - 1) // 2
    X = X if axis == 1 else X.T
    out = []
    for row in X:
        if mode == "interp":
            padded = np.concatenate([row[0] - (row[1] - row[0]) * np.arange(m, 0, -1), row,
                                     row[-1] + (row[-1] - row[-2]) * np.arange(1, m + 1)])
        else:
            padded = np.pad(row, m, mode={"nearest": "edge", "mirror": "reflect", "constant": "constant",
                                          "wrap": "wrap"}[mode])
        out.append(np.convolve(padded, k, mode="valid"))
    out = np.array(out)
    return out if axis == 1 else out.T


def wavelet_filters():
    # PATworks' table (+preprocessing/+internal/waveletFilter.m), checked
    # below for the defining properties of Daubechies' orthonormal wavelets.
    fixture = ROOT / "crates/patworks-core/tests/fixtures/smoothers_patworks.json"
    from_patworks = json.loads(fixture.read_text())["waveletFilters"]["filters"]
    for name, h in from_patworks.items():
        h = np.array(h)
        L = h.size
        assert abs(h.sum() - np.sqrt(2)) < 1e-14, name
        for shift in range(0, L, 2):
            dot = h[:L - shift] @ h[shift:]
            assert abs(dot - (1.0 if shift == 0 else 0.0)) < 1e-14, (name, shift)
        g = h[::-1] * (-1.0) ** np.arange(L)
        k = np.arange(L, dtype=float) - (L - 1) / 2
        for j in range(L // 2):
            assert abs(np.sum(g * k ** j)) < 1e-9 * max(1.0, np.abs(k).max() ** j), (name, j)
    assert np.allclose(from_patworks["db2"], np.array([1 + np.sqrt(3), 3 + np.sqrt(3), 3 - np.sqrt(3),
                                                       1 - np.sqrt(3)]) / (4 * np.sqrt(2)), atol=1e-15)
    return from_patworks


def filter_bank(n, h):
    L = len(h)
    g = h[::-1] * (-1.0) ** np.arange(L)
    H = np.zeros((n // 2, n))
    G = np.zeros((n // 2, n))
    for m_ in range(n // 2):
        for k in range(L):
            H[m_, (2 * m_ + k) % n] += h[k]
            G[m_, (2 * m_ + k) % n] += g[k]
    return H, G


def sure(x):
    n = x.size
    t = np.sort(np.abs(x))
    risk = np.array([n - 2 * np.count_nonzero(np.abs(x) <= tk) + np.minimum(x ** 2, tk ** 2).sum() for tk in t])
    best = t[np.argmin(risk)]
    universal = np.sqrt(2 * np.log(n))
    best = min(best, universal)
    if (np.sum(x ** 2) - n) / n < np.log2(n) ** 1.5 / np.sqrt(n):
        best = universal
    return best


def wavelet_denoise(X, h, levels, threshold="sure", rule="soft", extension="symmetric", noise="finest"):
    h = np.array(h)
    out = []
    p = X.shape[1]
    for row in X:
        a = np.concatenate([row, row[::-1]]) if extension == "symmetric" else row.copy()
        details, banks, lengths = [], [], []
        for _ in range(levels):
            lengths.append(a.size)
            if a.size % 2:
                a = np.append(a, a[-1])
            H, G = filter_bank(a.size, h)
            details.append(G @ a)
            banks.append((H, G))
            a = H @ a
        sigma0 = np.median(np.abs(details[0])) / 0.6744897501960817
        for lv, d in enumerate(details):
            sigma = np.median(np.abs(d)) / 0.6744897501960817 if noise == "level" else sigma0
            if threshold == "visu":
                t = sigma * np.sqrt(2 * np.log(p))
            else:
                t = 0.0 if sigma == 0 else sigma * sure(d / sigma)
            details[lv] = np.sign(d) * np.maximum(np.abs(d) - t, 0) if rule == "soft" else np.where(np.abs(d) <= t, 0, d)
        for lv in range(levels - 1, -1, -1):
            H, G = banks[lv]
            a = (H.T @ a + G.T @ details[lv])[:lengths[lv]]
        out.append(a[:p])
    return np.array(out)


def simca(X, window, crop=True):
    w = window + (window % 2 == 0)
    c = savgol_coeffs(w, 2, deriv=1, use="dot")
    valid = np.array([np.correlate(row, c, mode="valid") for row in X])
    if crop:
        return valid
    half = (w - 1) // 2
    out = np.full(X.shape, np.nan)
    out[:, half:X.shape[1] - half] = valid
    return out


def eisc_fit(X, y, order, reference=None, K=None):
    p = X.shape[1]
    m = X.mean(axis=0) if reference is None else reference
    t = linspace(-1.0, 1.0, p)
    P = t[:, None] ** np.arange(order + 1)

    def correct(Xn, Kmat):
        rows = []
        for x in Xn:
            D = np.column_stack([x, P] + ([-Kmat] if Kmat is not None else []))
            coef = np.linalg.lstsq(D, m, rcond=None)[0]
            rows.append(coef[0] * x + P @ coef[1:order + 2])
        return np.array(rows)

    if K is None:
        Z = correct(X, None)
        yc = y - y.mean()
        Zc = Z - Z.mean(axis=0)
        K = (np.linalg.pinv(yc[:, None]) @ Zc).T
    return lambda Xn: correct(Xn, K)


def oplec_fit(X, y, J):
    _, _, Vt = np.linalg.svd(X, full_matrices=False)
    V = Vt[:J].T
    T = X @ V
    _, _, Nt = np.linalg.svd(np.column_stack([T, -y[:, None] * T]))
    alpha = Nt[-1, J:]
    factors = T @ alpha
    direction = V @ (alpha / factors.mean())
    return direction, factors / factors.mean()


def bands(X, axis, windows, measures, baseline=True):
    order = np.argsort(axis)
    ax = axis[order]
    out = []
    for row in X[:, order]:
        values_out = []
        for lo, hi in windows:
            grid = np.concatenate([[lo], ax[(ax > lo) & (ax < hi)], [hi]])
            v = np.interp(grid, ax, row)
            tol = 8 * np.spacing(np.abs(v).max())
            if baseline:
                v = v - v[0] - (v[-1] - v[0]) * (grid - grid[0]) / (grid[-1] - grid[0])
                v[[0, -1]] = 0
            height = v.max()
            top = np.flatnonzero(height - v <= tol)
            plateau = top.size == top[-1] - top[0] + 1 and top.size < v.size
            position = (grid[top[0]] + grid[top[-1]]) / 2 if plateau else np.nan
            for measure in measures:
                values_out.append({"area": np.trapezoid(v, grid), "height": height, "position": position}[measure])
        out.append(values_out)
    return np.array(out)


def nipals_pls(X, y, a):
    xm, ym = X.mean(axis=0), y.mean()
    E, f = X - xm, y - ym
    W, P, Q = [], [], []
    for _ in range(a):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        p = E.T @ t / tt
        q = f @ t / tt
        E = E - np.outer(t, p)
        f = f - q * t
        W.append(w), P.append(p), Q.append(q)
    W, P, Q = np.array(W).T, np.array(P).T, np.array(Q)
    coefs = []
    for k in range(1, a + 1):
        b = W[:, :k] @ np.linalg.solve(P[:, :k].T @ W[:, :k], Q[:k])
        coefs.append((b, ym - xm @ b))
    return coefs


def cv_rmse(X, y, fit_steps, a, folds=5):
    n = X.shape[0]
    fold = np.arange(n) % folds
    pred = np.zeros((a, n))
    for k in range(folds):
        tr, te = fold != k, fold == k
        transform = fit_steps(X[tr], y[tr])
        coefs = nipals_pls(transform(X[tr]), y[tr], a)
        Xt = transform(X[te])
        for c, (b, b0) in enumerate(coefs):
            pred[c, te] = Xt @ b + b0
    return np.sqrt(((pred - y) ** 2).mean(axis=1))


# ------------------------------------------------------------------ cases

def main():
    cases = []
    cal_rows = [0, 29]
    Xb, ref_b = beer("calibration", cal_rows)
    Xt, ref_t = beer("test", [11])
    scale = np.abs(Xb).max()

    # Baselines on beer and on Raman-like peaks.
    idx = [0, 150, 450, 700, 925]
    cases.append(case("spline_beer", "scipy CubicSpline not-a-knot", {"step": "SplineBaseline", "Indices": idx},
                      Xb, [apply(Xb, Xb - spline_baseline(Xb, idx), 1e-12 * scale, ref=ref_b),
                           apply(Xt, Xt - spline_baseline(Xt, idx), 1e-12 * scale, ref=ref_t)], ref=ref_b))
    idx2 = [40, 300, 610]
    cases.append(case("spline_beer_extrapolated", "scipy CubicSpline (parabola through 3 anchors)",
                      {"step": "SplineBaseline", "Indices": idx2}, Xb,
                      [apply(Xb, Xb - spline_baseline(Xb, idx2), 1e-11 * scale, ref=ref_b)], ref=ref_b))
    R = raman()
    rs = np.abs(R).max()
    for order in (3, 5):
        cases.append(case(f"imodpoly_raman_order{order}", "numpy lstsq I-ModPoly",
                          {"step": "IModPolyBaseline", "Order": order}, R,
                          [apply(R, imodpoly(R, order), 1e-10 * rs, what="baseline")]))
    cases.append(case("imodpoly_beer", "numpy lstsq I-ModPoly",
                      {"step": "IModPolyBaseline", "Order": 4, "Tolerance": 0.01}, Xb,
                      [apply(Xb, Xb - imodpoly(Xb, 4, 0.01), 1e-10 * scale, ref=ref_b)], ref=ref_b))
    for options, w, dec, lls in (({"MaxHalfWidth": 25}, 25, False, False),
                                 ({"MaxHalfWidth": 25, "Decreasing": True}, 25, True, False),
                                 ({"MaxHalfWidth": 25, "Transform": "lls"}, 25, False, True)):
        tag = "_".join(f"{k}{v}" for k, v in options.items())
        cases.append(case(f"snip_raman_{tag}", "numpy SNIP", {"step": "SNIPBaseline", **options}, R,
                          [apply(R, snip(R, w, dec, lls), 1e-12 * rs, what="baseline")]))
    cases.append(case("snip_beer_axis_units", "numpy SNIP, 40 nm / 2 nm = 20 points",
                      {"step": "SNIPBaseline", "MaxHalfWidth": 40}, Xb,
                      [apply(Xb, Xb - snip(Xb, 20), 1e-12 * scale, axis=AXIS, ref=ref_b)],
                      axis=AXIS, ref=ref_b, properties={"FittedHalfWidth": 20}))
    for smooth in (False, True):
        cases.append(case(f"tophat_raman_smooth{smooth}", "scipy.ndimage grey opening",
                          {"step": "TopHatBaseline", "HalfWidth": 30, "SmoothBaseline": smooth}, R,
                          [apply(R, tophat(R, 30, smooth), 1e-12 * rs, what="baseline")]))
    cases.append(case("tophat_beer_axis_units", "scipy.ndimage grey opening, 50 nm = 25 points",
                      {"step": "TopHatBaseline", "HalfWidth": 50}, Xb,
                      [apply(Xb, Xb - tophat(Xb, 25), 1e-12 * scale, axis=AXIS, ref=ref_b)],
                      axis=AXIS, ref=ref_b, properties={"FittedHalfWidth": 25}))

    # Smoothers.
    ax, U = uneven()
    us = np.abs(U).max()
    cases.append(case("gaussian_uneven_axis", "dense Nadaraya-Watson",
                      {"step": "GaussianSmoother", "Sigma": 1.5, "Truncate": 3}, U,
                      [apply(U, gaussian(U, ax, 1.5, 3), 1e-12 * us, axis=ax)], axis=ax))
    cases.append(case("gaussian_beer_nm", "dense Nadaraya-Watson, Sigma 6 nm",
                      {"step": "GaussianSmoother", "Sigma": 6}, Xb,
                      [apply(Xb, gaussian(Xb, AXIS, 6, 4), 1e-12 * scale, axis=AXIS, ref=ref_b)], axis=AXIS, ref=ref_b))
    for it in (0, 2):
        cases.append(case(f"lowess_uneven_robust{it}", "numpy lstsq LOWESS",
                          {"step": "LOWESSSmoother", "Span": 0.1, "RobustIterations": it}, U,
                          [apply(U, lowess(U, ax, 0.1, it), 1e-10 * us, axis=ax)], axis=ax))
    spiky = U.copy()
    spiky[:, 40] += 3
    spiky[:, 41] -= 2
    cases.append(case("lowess_spikes_robust3", "numpy lstsq LOWESS with bisquare robustness",
                      {"step": "LOWESSSmoother", "Span": 0.08, "RobustIterations": 3}, spiky,
                      [apply(spiky, lowess(spiky, ax, 0.08, 3), 1e-10 * us, axis=ax)], axis=ax))
    # Evenly spaced axes (the usual case for spectra) with an even window, so
    # both window ends are equally far from interior points and the tie rule
    # decides the window: Span 0.05 on p = 926 gives q = 46. The stable argsort
    # keeps the left neighbour on a tie, as LOWESSSmoother's `>` comparison does.
    for it in (0, 2):
        cases.append(case(f"lowess_beer_nm_even_q_robust{it}", "numpy lstsq LOWESS, beer nm axis, q = 46",
                          {"step": "LOWESSSmoother", "Span": 0.05, "RobustIterations": it}, Xb,
                          [apply(Xb, lowess(Xb, AXIS, 0.05, it), 1e-10 * scale, axis=AXIS, ref=ref_b)],
                          axis=AXIS, ref=ref_b))
    cases.append(case("lowess_beer_index_even_q", "numpy lstsq LOWESS, index axis, q = 46",
                      {"step": "LOWESSSmoother", "Span": 0.05}, Xb,
                      [apply(Xb, lowess(Xb, np.arange(1.0, Xb.shape[1] + 1), 0.05, 0), 1e-10 * scale, ref=ref_b)],
                      ref=ref_b))
    for lam in (0.0, 10.0, 1e4):
        Z, _ = pspline(U, ax, 25, 3, 2, lam)
        cases.append(case(f"pspline_uneven_lambda{lam:g}", "scipy BSpline design matrix, dense solve",
                          {"step": "PSplineSmoother", "NumKnots": 25, "Lambda": lam}, U,
                          [apply(U, Z, 1e-9 * us, axis=ax)], axis=ax))
    Z, _ = pspline(U, ax, 30, 2, 3, 5.0)
    cases.append(case("pspline_degree2_order3", "scipy BSpline design matrix, dense solve",
                      {"step": "PSplineSmoother", "NumKnots": 30, "Degree": 2, "Order": 3, "Lambda": 5}, U,
                      [apply(U, Z, 1e-9 * us, axis=ax)], axis=ax))
    grid = [0.01, 0.1, 1, 10, 100, 1000]
    for criterion in ("gcv", "cv"):
        Z, lambdas, crit = pspline_search(U, ax, 30, 3, 2, grid, criterion)
        cases.append(case(f"pspline_{criterion}_per_spectrum", f"dense hat matrix {criterion.upper()}",
                          {"step": "PSplineSmoother", "NumKnots": 30, "Lambda": criterion, "LambdaGrid": grid}, U,
                          [apply(U, Z, 1e-9 * us, axis=ax),
                           apply(U, lambdas[:, None], 0, what="details.Lambdas", axis=ax),
                           apply(U, crit, 0, rel_tol=1e-8, what="details.Criteria", axis=ax)], axis=ax))
    # Calibration scope: the summed criterion.
    _, _, crit = pspline_search(U, ax, 30, 3, 2, grid, "gcv")
    lam = grid[int(np.argmin(crit.sum(axis=0)))]
    Z, _ = pspline(U, ax, 30, 3, 2, lam)
    cases.append(case("pspline_gcv_calibration_scope", "dense hat matrix GCV summed over rows",
                      {"step": "PSplineSmoother", "NumKnots": 30, "Lambda": "gcv", "LambdaGrid": grid,
                       "LambdaScope": "calibration"}, U, [apply(U, Z, 1e-9 * us, axis=ax)], axis=ax,
                      properties={"FittedLambda": lam}))

    for window, n, alpha, mode in ((21, 6, 4.0, "interp"), (15, 8, 4.0, "mirror"), (31, 10, 3.0, "nearest"),
                                   (11, 4, 2.0, "wrap"), (25, 12, 4.0, "constant")):
        options = {"Window": window, "N": n, "Alpha": alpha, "PaddingMode": mode}
        cases.append(case(f"sinc_beer_W{window}_N{n}_{mode}", "numpy convolution of the paper's kernel",
                          {"step": "ModifiedSincFilter", **options}, Xb,
                          [apply(Xb, sinc_filter(Xb, window, n, alpha, mode), 1e-12 * scale, ref=ref_b),
                           apply(Xt, sinc_filter(Xt, window, n, alpha, mode), 1e-12 * scale, ref=ref_t)], ref=ref_b))
    Xs, ref_s = beer("calibration", list(range(12)))
    cases.append(case("sinc_beer_across_samples", "numpy convolution down the columns",
                      {"step": "ModifiedSincFilter", "Window": 7, "N": 4, "Dimension": 1}, Xs,
                      [apply(Xs, sinc_filter(Xs, 7, 4, 4.0, "interp", axis=0), 1e-12 * scale, ref=ref_s)], ref=ref_s))

    filters = wavelet_filters()
    rng = np.random.RandomState(7)
    t = np.linspace(0, 1, 512)
    clean = np.exp(-((t - 0.3) / 0.01) ** 2) + 0.5 * np.exp(-((t - 0.7) / 0.08) ** 2)
    W = np.vstack([clean + 0.05 * rng.standard_normal(512), clean + 0.02 * rng.standard_normal(512)])
    ws = np.abs(W).max()
    for name, options in (("sym8", {}), ("db4", {"Threshold": "visu"}),
                          ("sym5", {"ThresholdRule": "hard", "NoiseEstimate": "level"}),
                          ("db2", {"Extension": "periodic", "Level": 4}), ("haar", {"Threshold": "visu"})):
        h = np.array(filters[name])
        level = options.get("Level", max(1, int(np.floor(np.log2(512 / (h.size - 1))))))
        Z = wavelet_denoise(W, h, level, options.get("Threshold", "sure"), options.get("ThresholdRule", "soft"),
                            options.get("Extension", "symmetric"), options.get("NoiseEstimate", "finest"))
        cases.append(case(f"wavelet_{name}_" + "_".join(f"{v}" for v in options.values()),
                          "dense orthogonal filter bank, SURE from its definition",
                          {"step": "WaveletDenoiser", "Wavelet": name, **options}, W,
                          [apply(W, Z, 1e-11 * ws)], properties={"FittedLevel": level},
                          # waveletZeroThresholdIsIdentityAndDenoises: sym8 and db4 cut the RMS error
                          # of noise SD 0.05 (row 0) below 0.8 of the input's.
                          **({"noiseReduction": {"clean": encode(clean)[0], "atMost": 0.8, "rows": [0]}}
                             if name in ("sym8", "db4") else {})))
    hb = np.array(filters["sym8"])
    level = int(np.floor(np.log2(926 / 15)))
    cases.append(case("wavelet_beer_sym8", "dense orthogonal filter bank on beer",
                      {"step": "WaveletDenoiser"}, Xb,
                      [apply(Xb, wavelet_denoise(Xb, hb, level), 1e-11 * scale, ref=ref_b)], ref=ref_b))

    for window, crop in ((17, True), (10, True), (9, False)):
        cases.append(case(f"simca_beer_W{window}_{'crop' if crop else 'nan'}", "scipy savgol_coeffs",
                          {"step": "SIMCADerivative", "Window": window, "PaddingMode": "crop" if crop else "nan"}, Xb,
                          [apply(Xb, simca(Xb, window, crop), 1e-12 * scale, ref=ref_b)], ref=ref_b))

    # Scatter corrections that learn: EISC and OPLEC.
    Xc, ref_c = beer("calibration", list(range(40)))
    yc = np.array(BEER["calibration"]["y"], dtype=float)
    Xtest_all, ref_tall = beer("test", list(range(20)))
    for order in (1, 2):
        transform = eisc_fit(Xc, yc, order)
        cases.append(case(f"eisc_beer_order{order}", "numpy lstsq inverted model, constituent from y",
                          {"step": "EISC", "Order": order}, Xc,
                          [apply(Xtest_all[:3], transform(Xtest_all[:3]), 1e-9 * scale, ref={**ref_tall, "rows": [0, 1, 2]}),
                           apply(Xc[:2], transform(Xc[:2]), 1e-9 * scale, ref={**ref_c, "rows": [0, 1]})],
                          y=yc, ref=ref_c))
    rng = np.random.RandomState(11)
    S = np.exp(-((np.arange(1, 121) - np.array([[30], [60], [90]])) / 10) ** 2) + 0.1
    C = rng.uniform(size=(25, 3))
    C /= C.sum(axis=1, keepdims=True)
    b = 0.6 + rng.uniform(size=(25, 1))
    Xo = b * (C @ S) + 0.001 * rng.standard_normal((25, 120))
    direction, factors = oplec_fit(Xo, C[:, 0], 3)
    cases.append(case("oplec_mixtures", "numpy svd, null vector of [T, -yT]",
                      {"step": "OPLEC", "NumComponents": 3}, Xo,
                      [apply(Xo, Xo / (Xo @ direction)[:, None], 0, rel_tol=1e-8),
                       apply(Xo, (Xo @ direction)[:, None], 0, rel_tol=1e-8, what="details.PathLengths")],
                      y=C[:, 0], properties={"PathLengths": factors.tolist()}, propertiesRelTol=1e-8))

    # Band features on beer (nm) and on a decreasing wavenumber axis.
    windows = [[1150.5, 1250], [1650, 1749.3], [2000, 2100]]
    measures = ["area", "height", "position"]
    cases.append(case("bands_beer", "numpy interp + trapezoid",
                      {"step": "SpectralBandFeatures", "Bands": windows}, Xb,
                      [apply(Xb, bands(Xb, AXIS, windows, measures), 1e-12 * scale * 100, axis=AXIS, ref=ref_b)],
                      axis=AXIS, ref=ref_b))
    wn = 1e7 / AXIS
    windows_wn = [[5000, 6000], [7000.25, 8000]]
    cases.append(case("bands_beer_wavenumber_no_baseline", "numpy interp + trapezoid on a decreasing axis",
                      {"step": "SpectralBandFeatures", "Bands": windows_wn, "Measures": ["height", "area"],
                       "BaselineCorrection": False}, Xb,
                      [apply(Xb, bands(Xb, wn, windows_wn, ["height", "area"], False), 1e-12 * scale * 1000,
                             axis=wn, ref=ref_b)], axis=wn, ref=ref_b))

    # Pipelines on beer: venetian 5-fold RMSECV, PLS 1..5.
    y_all = yc
    pipelines = []
    rmse = cv_rmse(Xc, y_all, lambda X, y: eisc_fit(X, y, 1), 5)
    pipelines.append({"name": "eisc_pls_beer", "steps": [{"step": "EISC", "Order": 1}], "components": 5,
                      "folds": 5, "rmsecv": rmse.tolist(), "relTol": 1e-8,
                      "method": "EISC refitted on each training fold with its responses, NIPALS PLS1"})
    rmse = cv_rmse(Xc, y_all, lambda X, y: (lambda Z: Z - snip(Z, 20)), 5)
    pipelines.append({"name": "snip_pls_beer", "steps": [{"step": "SNIPBaseline", "MaxHalfWidth": 40}],
                      "components": 5, "folds": 5, "rmsecv": rmse.tolist(), "relTol": 1e-8,
                      "method": "SNIP (40 nm = 20 points) on every row, NIPALS PLS1"})
    rmse = cv_rmse(Xc, y_all, lambda X, y: (lambda Z: simca(Z, 15)), 5)
    pipelines.append({"name": "simca_pls_beer", "steps": [{"step": "SIMCADerivative", "Window": 15}],
                      "components": 5, "folds": 5, "rmsecv": rmse.tolist(), "relTol": 1e-8,
                      "method": "quadratic SG first derivative, cropped, NIPALS PLS1"})

    out = {"generator": "tools/make_smoothers_reference.py", "numpy": np.__version__,
           "scipy": __import__("scipy").__version__, "cases": cases, "pipelines": pipelines}
    target = ROOT / "crates/patworks-core/tests/fixtures/smoothers_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False))
    print(f"wrote {target.name} ({target.stat().st_size} bytes): {len(cases)} cases, {len(pipelines)} pipelines")


if __name__ == "__main__":
    main()

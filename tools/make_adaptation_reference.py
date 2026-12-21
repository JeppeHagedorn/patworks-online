#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for the wave-7 adaptation group.

    python3 -I tools/make_adaptation_reference.py

Writes crates/patworks-core/tests/fixtures/adaptation_reference.json, read by
crates/patworks-core/tests/adaptation_reference.rs and tools/check_adaptation.mjs.

Written from the papers and the definitions stated in the PATworks help
text, not from the Rust port, and with other formulas where one exists:

- TOP (Andrew and Fearn 2004): the orthonormal basis P of the leading right
  singular vectors of the paired differences S1 - S2 (numpy.linalg.svd), or
  of the centred two instrument means; X - X P P'.
- DOP (Zeaiter, Roger and Bellon-Maurel 2006): virtual standards as
  Gaussian-kernel (Nadaraya-Watson) averages of the calibration spectra in
  the response, kernel scale given or by Silverman's rule; P from the SVD of
  the new-minus-virtual differences.
- CCA transfer (Fan et al. 2008): with all canonical pairs, least-squares
  regression of the primary PCA scores on the whitened secondary scores
  (numpy.linalg.lstsq), which the canonical map reduces to; with fewer pairs,
  the canonical directions from the SVD of the whitened cross-product.
- LSS (Chen, Morris and Martin 2005; Chen and Martin 2007 eqs 5-8): uncentred
  SVD of the level-averaged designed spectra, loadings per level by
  numpy.linalg.lstsq, polynomials by numpy.polynomial.polynomial.polyfit in
  the scaled temperature, the correction x + x pinv(P(t)') (P(ref) - P(t))'.
- SpectralRegistration: the same grid then scipy.optimize.minimize_scalar
  (method "bounded", Brent's fminbound) of the profile mismatch, resampling
  by numpy.interp. PiecewiseSpectralRegistration: scipy.signal.find_peaks
  with its prominence, the vertex of numpy.polyfit through three points,
  numpy.interp for the displacement and the resampling.
- variogram (Gy; Minkkinen 2004): V from its definition, the nugget from
  numpy.polyfit, the auxiliary functions w and w' by nested
  scipy.integrate.quad of the broken line (numpy.interp), piece by piece.
- kernelTwoSampleTest (Gretton et al. 2012): the unbiased MMD² from
  scipy.spatial.distance.cdist; the bandwidth as numpy.median of pdist; the
  null statistics recomputed on subsets drawn as the port documents them
  (a partial Fisher-Yates shuffle with NumPy's RandomState(seed), MATLAB's
  mt19937ar).
- net analyte signal (Lorber et al. 1997): the projector I - pinv(B) B.
- replayReferenceRun: the timing rules of its help text and PATworks'
  docs/MONITORING.md; scores by numpy.linalg.lstsq, MATLAB's gradient as its
  help defines it, refits by numpy.polyfit, the trailing estimate as the end
  point of numpy.polyfit through the window.

Data: synthetic (NumPy RandomState with fixed seeds), described with each
case below.
"""
import json
import pathlib

import numpy as np
from scipy import integrate, optimize, signal
from scipy.spatial.distance import cdist, pdist

ROOT = pathlib.Path(__file__).resolve().parents[1]
EPS = np.finfo(float).eps


def enc(array):
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


# ---------------------------------------------------------- transfer

def paired_instruments():
    """AdvancedTransferTest's pairedInstruments, drawn by NumPy."""
    stream = np.random.RandomState(20261205)
    count = 120
    channel = np.arange(1, count + 1, dtype=float)
    ramp = (channel - 1) / (count - 1)
    centers = np.array([35.0, 60, 88])[:, None]
    widths = np.array([6.0, 8, 5])[:, None]
    primary_bands = np.exp(-(channel - centers) ** 2 / (2 * widths ** 2))
    secondary_bands = np.exp(-(channel - centers - 0.4) ** 2 / (2 * (1.15 * widths) ** 2))

    def draw(n, low, high):
        c = stream.random_sample((n, 3))
        c[:, 0] = low + (high - low) * c[:, 0]
        baseline = 0.1 * stream.random_sample((n, 1)) + 0.1 * stream.random_sample((n, 1)) * ramp
        xp = c @ primary_bands + baseline + 1e-4 * stream.standard_normal((n, count))
        xs = 1.05 * (c @ secondary_bands + baseline) + 0.02 + 0.03 * ramp + 1e-4 * stream.standard_normal((n, count))
        return {"Xp": xp, "Xs": xs, "y": c[:, 0]}
    return {"axis": 1100 + 2 * (channel - 1), "transfer": draw(12, 0, 1), "calibration": draw(40, 0, 1),
            "test": draw(25, 0.1, 0.9), "newCondition": draw(15, 0.1, 0.9)}


def svd_basis(D, count):
    u, s, vt = np.linalg.svd(D, full_matrices=False)
    tol = max(max(D.shape) * np.spacing(s[0]), 1e-12 * s[0])
    keep = min(count, int(np.sum(s > tol)))
    return vt[:keep].T, s[:keep]


def project(X, P):
    return X - (X @ P) @ P.T


def transfer_reference():
    d = paired_instruments()
    tr, cal, test, new = d["transfer"], d["calibration"], d["test"], d["newCondition"]
    out = {"data": {k: {"Xp": enc(v["Xp"]), "Xs": enc(v["Xs"]), "y": enc(v["y"])} for k, v in d.items() if k != "axis"},
           "axis": enc(d["axis"])}
    P, s = svd_basis(tr["Xp"] - tr["Xs"], 5)
    out["topDifferences"] = {"options": {"basis": "differences", "numComponents": 5}, "singularValues": enc(s),
                             "testSecondary": enc(project(test["Xs"], P)), "testPrimary": enc(project(test["Xp"], P)),
                             "allSingularValues": enc(np.linalg.svd(tr["Xp"] - tr["Xs"], compute_uv=False))}
    means = np.vstack([tr["Xp"].mean(0), tr["Xs"].mean(0)])
    Pm, sm = svd_basis(means - means.mean(0), 1)
    out["topMeans"] = {"options": {}, "singularValues": enc(sm), "testSecondary": enc(project(test["Xs"], Pm))}

    def dop(width, count):
        logw = -(new["y"][:, None] - cal["y"][None, :]) ** 2 / (2 * width ** 2)
        w = np.exp(logw - logw.max(1, keepdims=True))
        w /= w.sum(1, keepdims=True)
        virtual = w @ cal["Xp"]
        Pd, sd = svd_basis(new["Xs"] - virtual, count)
        return virtual, Pd, sd
    virtual, Pd, sd = dop(0.03, 7)
    out["dop"] = {"options": {"numComponents": 7, "kernelScale": 0.03}, "virtualStandards": enc(virtual), "singularValues": enc(sd),
                  "testSecondary": enc(project(test["Xs"], Pd)), "testPrimary": enc(project(test["Xp"], Pd))}
    m = len(cal["y"])
    silverman = 1.06 * np.std(cal["y"], ddof=1) * m ** (-1 / 5)
    virtual3, Pd3, _ = dop(silverman, 3)
    out["dopSilverman"] = {"options": {"numComponents": 3}, "kernelScale": silverman, "testSecondary": enc(project(test["Xs"], Pd3))}

    def pca(X, count):
        mean = X.mean(0)
        u, s, vt = np.linalg.svd(X - mean, full_matrices=False)
        return mean, u[:, :count], s[:count], vt[:count].T
    mt, ut, st, vt_ = pca(tr["Xs"], 5)
    ms, us, ss, vs = pca(tr["Xp"], 5)
    # All pairs: regress the primary scores (us ss) on the whitened secondary scores ut.
    B, *_ = np.linalg.lstsq(ut, us * ss, rcond=None)
    mapped = ms + ((test["Xs"] - mt) @ vt_ / st) @ B @ vs.T
    out["cca"] = {"options": {"numComponents": 5}, "testSecondary": enc(mapped),
                  "canonicalCorrelations": enc(np.linalg.svd(ut.T @ us, compute_uv=False))}
    # Fewer pairs: on standards whose canonical correlations are well apart
    # (on pairedInstruments the five are all within 1e-6 of 1, so a subset of
    # them is not determined): 12 standards of 30 variables, the primary a
    # noisy linear mix of the secondary.
    stream = np.random.RandomState(29)
    xs = stream.random_sample((12, 30))
    mix = np.eye(30) + 0.3 * stream.standard_normal((30, 30))
    xp = xs @ mix + 0.4 * stream.random_sample((12, 30))
    xtest = stream.random_sample((6, 30))
    mt2, ut2, st2, vt2 = pca(xs, 5)
    ms2, us2, ss2, vs2 = pca(xp, 5)
    L, c, Rt = np.linalg.svd(ut2.T @ us2)
    W = (vt2 / st2) @ L[:, :2] * c[:2]
    Ld = Rt[:2] @ (ss2[:, None] * vs2.T)
    out["cca2"] = {"options": {"numComponents": 5, "numCanonical": 2}, "secondary": enc(xs), "primary": enc(xp), "test": enc(xtest),
                   "testSecondary": enc(ms2 + (xtest - mt2) @ W @ Ld), "canonicalCorrelations": enc(c[:2]), "allCorrelations": enc(c)}
    out["tolerances"] = {"transform": 1e-9, "singularValues": 1e-10, "virtualStandards": 1e-12, "kernelScale": 1e-14,
                         "why": "SVD-based projections and maps of O(1) spectra: rounding of two different SVD routines, well inside 1e-9; the virtual standards are a weighted mean (1e-12)"}
    return out


# ---------------------------------------------------------- LSS

def lss_reference():
    """Two bands whose centre and width drift with temperature (not a polynomial
    model), five samples at six levels with one duplicate row, A = 2."""
    w = np.linspace(0, 1, 50)

    def spectra(conc, t):
        t = np.asarray(t, float)[:, None]
        b1 = np.exp(-((w - 0.3 - 0.0015 * (t - 40)) / (0.08 + 0.0005 * (t - 40))) ** 2)
        b2 = np.exp(-((w - 0.65 + 0.001 * (t - 40)) / 0.1) ** 2) * (1 + 0.004 * (t - 40))
        return conc[:, :1] * b1 + conc[:, 1:2] * b2
    stream = np.random.RandomState(7)
    conc = 0.3 + stream.random_sample((5, 2))
    levels = np.array([25.0, 30, 35, 45, 50, 55])
    ids = np.repeat(np.arange(5), len(levels))
    temps = np.tile(levels, 5)
    design = spectra(conc[ids], temps)
    # A replicate row of sample 3 at 35 degrees, slightly different.
    design = np.vstack([design, design[2 * 6 + 2] * 1.001])
    ids = np.append(ids, 2)
    temps = np.append(temps, 35.0)
    order, A, ref = 2, 2, 40.0
    cells = np.zeros((5, len(levels), w.size))
    for s in range(5):
        for k, lv in enumerate(levels):
            cells[s, k] = design[(ids == s) & (temps == lv)].mean(0)
    xmean = cells.mean(1)
    u, sv, _ = np.linalg.svd(xmean, full_matrices=False)
    T = u[:, :A] * sv[:A]
    centre, half = (levels[0] + levels[-1]) / 2, (levels[-1] - levels[0]) / 2
    z = (levels - centre) / half
    loads = np.array([np.linalg.lstsq(T, cells[:, k], rcond=None)[0].T for k in range(len(levels))])  # K x p x A
    coef = np.polynomial.polynomial.polyfit(z, loads.reshape(len(levels), -1), order)  # (order+1) x (p A)

    def P_at(t):
        return np.polynomial.polynomial.polyval((t - centre) / half, coef).reshape(w.size, A)
    test_conc = 0.3 + stream.random_sample((6, 2))
    test_t = np.array([26.0, 31.5, 40, 44.2, 52.7, 55])
    X = spectra(test_conc, test_t)
    Y = np.empty_like(X)
    for i, t in enumerate(test_t):
        Pt = P_at(t)
        scores = X[i] @ np.linalg.pinv(Pt.T)
        Y[i] = X[i] + scores @ (P_at(ref) - Pt).T
    return {"design": enc(design), "sampleIds": [f"s{int(i) + 1}" for i in ids], "temperature": enc(temps),
            "options": {"numComponents": A, "polynomialOrder": order, "referenceTemperature": ref},
            "X": enc(X), "testTemperature": enc(test_t), "expected": enc(Y), "levels": enc(levels),
            "singularValues": enc(sv), "referenceLoadings": enc(P_at(ref)),
            "tolerance": 1e-9, "why": "two least-squares routes to the same loading polynomials (SVD scores and lstsq here, normalised left vectors and pinv in PATworks): rounding, amplified by the scores of a 5-sample design"}


# ---------------------------------------------------------- registration

def interp(axis, values, q):
    out = np.interp(q, axis, values)
    out[(q < axis[0]) | (q > axis[-1])] = np.nan
    return out


def registration_reference():
    """Two-band spectra on an irregular 700-900 nm axis, shifted by known amounts
    with a small baseline change; SpectralRegistration with MaxShift 3."""
    stream = np.random.RandomState(11)
    axis = 700 + np.cumsum(np.full(200, 1.0) + 0.2 * stream.random_sample(200))
    band = lambda a: np.exp(-((a - 760) / 9) ** 2) + 0.6 * np.exp(-((a - 820) / 14) ** 2) + 0.2 * np.exp(-((a - 850) / 6) ** 2)
    shifts = np.array([0.0, 1.37, -2.11, 0.42])
    X = np.array([band(axis - s) * (1 + 0.05 * k) + 0.01 * k for k, s in enumerate(shifts)])
    reference = band(axis)
    max_shift, points, tol = 3.0, 21, 1e-5
    support = (axis >= axis.min() + max_shift) & (axis <= axis.max() - max_shift)
    out_axis = axis[support]

    def unit(v):
        v = v - v.mean()
        return v / np.linalg.norm(v)
    ref_profile = unit(reference[support])
    grid = np.linspace(-max_shift, max_shift, points)
    found, aligned = [], []
    for row in X:
        read = lambda s: np.interp(np.clip(out_axis + s, axis[0], axis[-1]), axis, row)
        f = lambda s: float(np.sum((unit(read(s)) - ref_profile) ** 2))
        coarse = np.array([f(s) for s in grid])
        best = int(np.argmin(coarse))
        lo, hi = grid[max(0, best - 1)], grid[min(points - 1, best + 1)]
        res = optimize.minimize_scalar(f, bounds=(lo, hi), method="bounded", options={"xatol": tol})
        shift = res.x if res.fun < coarse[best] else grid[best]
        found.append(shift)
        aligned.append(read(shift))
    spectral = {"axis": enc(axis), "unit": "nm", "options": {"maxShift": max_shift}, "fit": enc([reference]), "register": enc(X),
                "trueShifts": enc(shifts), "shifts": enc(found), "aligned": enc(aligned), "outputAxis": enc(out_axis),
                "shiftTolerance": 1e-4, "alignedTolerance": 1e-5,
                "why": "the same Brent (FMM) search in SciPy; its stopping point can differ by about ShiftTolerance (1e-5) from MATLAB's ordering of the same steps, so shifts within 1e-4 and spectra within 1e-5 (slope <= 0.1 per nm)"}

    # Piecewise: three anchors with different shifts on a regular axis.
    x = np.linspace(0, 60, 601)
    prof = lambda pos: (np.exp(-((x - pos[0]) / 1.2) ** 2) + 0.7 * np.exp(-((x - pos[1]) / 1.5) ** 2)
                        + 0.9 * np.exp(-((x - pos[2]) / 1.0) ** 2) + 0.002 * x)
    peaks = np.array([12.0, 30, 47])
    windows = [[8, 16], [25, 35], [43, 51]]
    disp = np.array([[0.31, -0.22, 0.5], [-0.4, 0.15, -0.05], [0.0, 0.6, 0.2]])
    Xp = np.array([prof(peaks + d) for d in disp])
    ref = prof(peaks)
    mshift = 1.0

    def located(values, window):
        ix = np.where((x >= window[0]) & (x <= window[1]))[0]
        v = values[ix]
        found, props = signal.find_peaks(v, prominence=0)
        out = []
        for k in found:
            c = np.polyfit(x[ix][k - 1:k + 2], v[k - 1:k + 2], 2)
            out.append(-c[1] / (2 * c[0]))
        return np.array(out)
    ref_pos = np.array([located(ref, w)[0] for w in windows])
    support = (x >= x[0] + mshift) & (x <= x[-1] - mshift)
    xo = x[support]
    clamp = np.clip(xo, ref_pos[0], ref_pos[-1])
    pos, outp = [], []
    for row in Xp:
        p = np.array([[c for c in located(row, w) if abs(c - r) <= mshift][0] for w, r in zip(windows, ref_pos)])
        pos.append(p)
        dd = np.interp(clamp, ref_pos, p - ref_pos)
        outp.append(interp(x, row, xo + dd))
    piecewise = {"axis": enc(x), "unit": "nm", "options": {"anchorWindows": windows, "maxShift": mshift},
                 "fit": enc([ref]), "register": enc(Xp), "referencePositions": enc(ref_pos), "observedPositions": enc(pos),
                 "trueDisplacements": enc(disp), "aligned": enc(outp), "outputAxis": enc(xo), "tolerance": 1e-9,
                 "why": "the parabola vertex is the same closed form by two routes (polyfit here); the resampling is linear interpolation: rounding only"}
    return {"spectral": spectral, "piecewise": piecewise}


# ---------------------------------------------------------- variogram

def variogram_reference():
    """Three series of 60 increments (a cycle, a trend, noise) with masses."""
    stream = np.random.RandomState(13)
    n = 60
    q = np.arange(1, n + 1, dtype=float)
    A = np.column_stack([5 + 0.3 * np.sin(2 * np.pi * q / 12) + 0.05 * stream.standard_normal(n),
                         2 + 0.01 * q + 0.02 * stream.standard_normal(n),
                         1 + 0.1 * stream.standard_normal(n)])
    mass = 1 + 0.5 * stream.random_sample(n)
    max_lag, nugget_lags, spacing, increments = 20, 5, 0.5, 2
    lot = (mass[:, None] * A).sum(0) / mass.sum()
    h = (A - lot) * (mass / mass.mean())[:, None] / lot
    V = np.array([[np.mean((h[j:, c] - h[:-j, c]) ** 2) / 2 for c in range(3)] for j in range(1, max_lag + 1)])
    lags = np.arange(1, max_lag + 1, dtype=float)
    nugget, truncated = [], []
    for c in range(3):
        slope, intercept = np.polyfit(lags[:nugget_lags], V[:nugget_lags, c], 1)
        truncated.append(bool(intercept < 0))
        nugget.append(max(intercept, 0.0))
    sill = (h ** 2).sum(0) / (n - 1)
    systematic = np.zeros_like(V)
    stratified = np.zeros_like(V)
    for c in range(3):
        nodes = np.concatenate([[nugget[c]], V[:, c]])
        line = lambda u: np.interp(u, np.arange(max_lag + 1), nodes)

        def S(u):
            # Quadrature piece by piece between the breaks of the broken line.
            edges = list(range(0, int(np.floor(u)) + 1)) + ([u] if u > np.floor(u) else [])
            return sum(integrate.quad(line, lo, hi, epsabs=1e-15, epsrel=1e-13)[0] for lo, hi in zip(edges, edges[1:]))
        for j in range(1, max_lag + 1):
            wprime = 2 / j ** 2 * sum(integrate.quad(S, k, k + 1, epsabs=1e-15, epsrel=1e-13)[0] for k in range(j))
            whalf = S(j / 2) / (j / 2)
            stratified[j - 1, c] = wprime / increments
            systematic[j - 1, c] = (2 * whalf - wprime) / increments
    rng = [float(np.argmax(V[:, c] >= sill[c]) + 1) * spacing if np.any(V[:, c] >= sill[c]) else None for c in range(3)]
    return {"series": enc(A), "options": {"maxLag": max_lag, "mass": enc(mass), "spacing": spacing, "numIncrements": increments},
            "V": enc(V), "nugget": enc(nugget), "nuggetTruncated": truncated, "sill": enc(sill), "range": rng,
            "systematic": enc(systematic), "stratified": enc(stratified), "lotMean": enc(lot),
            "tolerance": {"V": 1e-13, "integrals": 1e-9, "why": "V and the sill by their sums (rounding); w and w' by nested Gauss-Kronrod quadrature between the breaks (relative accuracy 1e-13), differenced in Systematic"}}


# ---------------------------------------------------------- kernel test

def mmd(K, sel):
    n = K.shape[0]
    other = np.setdiff1d(np.arange(n), sel)
    a, b = len(sel), len(other)
    kxx = K[np.ix_(sel, sel)]
    kyy = K[np.ix_(other, other)]
    kxy = K[np.ix_(sel, other)]
    return ((kxx.sum() - np.trace(kxx)) / (a * (a - 1)) + (kyy.sum() - np.trace(kyy)) / (b * (b - 1)) - 2 * kxy.mean())


def kernel_reference():
    """Two sets of 5-variable spectra: 18 reference rows (9 specimens scanned
    twice) and 12 new rows from a shifted, correlated population."""
    stream = np.random.RandomState(17)
    ref = stream.standard_normal((18, 5))
    new = stream.standard_normal((12, 5)) @ np.array([[1, 0.6, 0, 0, 0], [0, 1, 0, 0, 0], [0, 0, 1, 0, 0], [0, 0, 0, 1, 0], [0, 0, 0, 0, 1.0]]) + 0.4
    ref_ids = [f"r{k // 2 + 1}" for k in range(18)]
    new_ids = [f"n{k + 1}" for k in range(12)]
    cases = []
    for label, a_ids in (("rows", None), ("specimens", ref_ids)):
        a = ref if a_ids is None else np.array([ref[[i for i, s in enumerate(ref_ids) if s == u]].mean(0) for u in dict.fromkeys(ref_ids)])
        b = new
        X = np.vstack([a, b])
        N = len(X)
        bandwidth = float(np.median(pdist(X)))
        K = np.exp(-0.5 * (cdist(X, X) / bandwidth) ** 2)
        n, m = len(a), len(b)
        stat = mmd(K, np.arange(n) if n <= m else np.arange(n, N))
        seed, B = 2300, 99
        draws = np.random.RandomState(seed)
        small = min(n, m)
        null = []
        for _ in range(B):
            pool = list(range(N))
            for i in range(small):
                j = i + min(int(np.floor(draws.random_sample() * (N - i))), N - i - 1)
                pool[i], pool[j] = pool[j], pool[i]
            null.append(mmd(K, np.sort(pool[:small])))
        null = np.array(null)
        extreme = int(np.sum(null >= stat - 8 * N * EPS))
        cases.append({"name": label, "reference": enc(ref), "incoming": enc(new),
                      "options": {"numPermutations": B, "seed": seed, **({"referenceSpecimenIds": ref_ids, "newSpecimenIds": new_ids} if a_ids else {})},
                      "mmd2": stat, "bandwidth": bandwidth, "nullStatistics": enc(null), "pValue": (1 + extreme) / (B + 1)})
    return {"cases": cases, "tolerance": 1e-12, "why": "Gaussian-kernel sums of at most 900 entries in [0, 1], from two distance routes (cdist here, the centred Gram matrix in PATworks): rounding; the p-value is exact (same draws)"}


# ---------------------------------------------------------- NAS

def nas_reference():
    """NetAnalyteSignalTest's agreesWithIndependentDenseProjection with NumPy draws."""
    stream = np.random.RandomState(44)
    bg = stream.standard_normal((3, 15))
    bg = np.vstack([bg, bg[0] + bg[2]])
    ref = stream.standard_normal((6, 15))
    blanks = stream.standard_normal((10, 15))
    future = stream.standard_normal((5, 15))
    projector = np.eye(15) - np.linalg.pinv(bg) @ bg
    net = projector @ ref.mean(0)
    b = net / (net @ net)
    return {"reference": enc(ref), "background": enc(bg), "blanks": enc(blanks), "future": enc(future),
            "signal": enc(future @ b), "signalToError": enc((future @ b) / np.sqrt(np.mean((blanks @ b) ** 2))),
            "backgroundRank": 3, "tolerance": 1e-12, "why": "PATworks' own tolerance for this case (AbsTol 1e-12): an orthogonal projection by two routes"}


def matlab_gradient(D, x):
    """MATLAB's gradient(D, x) along rows, as its help states it: one-sided
    differences at the ends, (f(i+1) - f(i-1)) / (x(i+1) - x(i-1)) inside
    (numpy.gradient uses another, second-order formula on uneven spacing)."""
    G = np.empty_like(D)
    G[:, 0] = (D[:, 1] - D[:, 0]) / (x[1] - x[0])
    G[:, -1] = (D[:, -1] - D[:, -2]) / (x[-1] - x[-2])
    G[:, 1:-1] = (D[:, 2:] - D[:, :-2]) / (x[2:] - x[:-2])
    return G


def reference_run_reference():
    """replayReferenceRun from the timing rules of PATworks' help text and
    docs/MONITORING.md: differential absorbance against the reference scan,
    CLS scores by numpy.linalg.lstsq, refits by numpy.polyfit, the trailing
    estimate as the end point of numpy.polyfit through the window."""
    stream = np.random.RandomState(2026)
    p, n = 40, 30
    channel = np.arange(p, dtype=float)
    full = np.vstack([np.exp(-((channel - c) / w) ** 2) for c, w in ((10, 4), (21, 5), (30, 3))])
    full[1] += 0.2 * np.exp(-((channel - 34) / 4) ** 2)
    clock = np.cumsum(stream.uniform(0.5, 1.5, n))
    clock -= clock[0]
    conc = np.column_stack([1 + 0.08 * clock, 0.5 + 0.3 * np.sin(clock / 4), 0.2 + 0.02 * clock ** 1.2])
    absorbance = conc @ full + 0.002 * stream.standard_normal((n, p))
    X = 50.0 * 10.0 ** (-absorbance)
    ref = 2
    X[9, 12] = 0.0                       # a library channel: scan 9 is not scored
    X[15, 1] = np.nan                    # outside the library: scan 15 is scored
    variables = np.array([3, 4, 5, 7, 9, 10, 12, 14, 15, 18, 20, 21, 23, 26, 27, 29, 30, 31, 33, 35, 36])
    scans = [{"ScanID": f"r{k:02d}", "ScanTime": float(clock[k])} for k in range(n)]
    initial = [{"Analyte": "A", "Component": 0, "Slope": 8.0, "Intercept": 0.5},
               {"Analyte": "C", "Component": 2, "Slope": 30.0, "Intercept": -1.0}]
    truth = {0: lambda t: 9.0 * (1 + 0.08 * t) + 0.2, 2: lambda t: 25.0 * (0.2 + 0.02 * t ** 1.2) + 1.0}
    assays = []
    for k, t in enumerate(np.sort(stream.uniform(0.5, clock[-1] - 1, 12))):
        assays.append({"AssayID": f"A{k:02d}", "Analyte": "A", "SampleTime": float(t), "AvailableTime": float(t + stream.uniform(0.5, 4)),
                       "Value": float(truth[0](t) + 0.05 * stream.standard_normal()), "Role": "calibration" if k % 4 != 3 else "evaluation"})
    for k, t in enumerate(np.sort(stream.uniform(0.5, clock[-1] - 1, 7))):
        assays.append({"AssayID": f"C{k}", "Analyte": "C", "SampleTime": float(t), "AvailableTime": float(t + stream.uniform(1, 6)),
                       "Value": float(truth[2](t) + 0.05 * stream.standard_normal()), "Role": "calibration"})
    assays[1]["Value"] = None                       # missing result
    assays[2]["AvailableTime"] = None               # unknown availability
    assays[4]["AnchorScanID"] = "r20"               # explicit anchor
    assays[5]["AnchorScanID"] = "nowhere"           # an anchor that names no scan
    assays.append({"AssayID": "late", "Analyte": "A", "SampleTime": float(clock[-1] + 1), "AvailableTime": float(clock[-1] + 2),
                   "Value": 20.0, "Role": "calibration"})          # after the run: unmatched
    assays.append({"AssayID": "C9", "Analyte": "C", "SampleTime": float(clock[-2]), "AvailableTime": float(clock[-1]),
                   "Value": 3.0, "Role": "calibration"})           # released at the last scan: no subsequent scan
    assays.append({"AssayID": "early", "Analyte": "A", "SampleTime": float(clock[1]), "AvailableTime": float(clock[3]),
                   "Value": 9.5, "Role": "calibration"})           # matched to a scan before the reference
    for a in assays:
        a.setdefault("AnchorScanID", None)
    out = {"X": enc(X), "library": enc(full[:, variables]), "scans": scans, "initial": initial, "assays": assays, "variables": variables.tolist(),
           "options": {"referenceScanId": scans[ref]["ScanID"], "minAssays": 3, "predictionWindow": 5}, "runs": {}}
    ids = [s["ScanID"] for s in scans]
    conds = {}
    for method in ("direct", "centered-gradient"):
        L = full[:, variables]
        invalid = ~np.isfinite(X[:, variables]) | (X[:, variables] <= 0)
        status = np.where(invalid.any(1), "invalid intensity", "scored").astype(object)
        status[:ref] = "awaiting reference"
        keep = status == "scored"
        Z = -np.log10(X[keep][:, variables] / X[ref, variables])
        if method == "centered-gradient":
            op = lambda D: (lambda G: G - G.mean(1, keepdims=True))(matlab_gradient(D - D.mean(1, keepdims=True), variables.astype(float)))
            L, Z = op(L), op(Z)
        conds[method] = np.linalg.cond(L)
        scores = np.full((n, 3), np.nan)
        scores[keep] = np.linalg.lstsq(L.T, Z.T, rcond=None)[0].T
        # Assays: matched scan, first scan after the scan and the release.
        matched, first, astatus = [], [], []
        for a in assays:
            if a["AnchorScanID"] is not None:
                row = ids.index(a["AnchorScanID"]) if a["AnchorScanID"] in ids else None
            elif clock[0] <= a["SampleTime"] <= clock[-1]:
                row = int(np.nonzero(clock <= a["SampleTime"])[0][-1])
            else:
                row = None
            f = None
            if row is None:
                s = "unmatched scan"
            elif status[row] != "scored":
                s = "unusable matched scan"
            elif a["Value"] is None:
                s = "missing result"
            elif a["Role"] == "evaluation":
                s = "evaluation only"
            elif a["AvailableTime"] is None:
                s = "unknown availability"
            else:
                later = np.nonzero(clock > max(clock[row], a["AvailableTime"]))[0]
                s, f = ("eligible", int(later[0])) if len(later) else ("no subsequent scan", None)
            matched.append(row)
            first.append(f)
            astatus.append(s)
        run = {"scores": enc(scores), "scanStatus": status.tolist(), "assayMatched": matched, "assayFirst": first,
               "assayStatus": astatus, "analytes": []}
        w = out["options"]["predictionWindow"]
        for init in initial:
            j = init["Component"]
            mine = [k for k, a in enumerate(assays) if a["Analyte"] == init["Analyte"] and first[k] is not None]
            mine.sort(key=lambda k: (first[k], assays[k]["SampleTime"], assays[k]["AssayID"]))
            versions = [{"firstRow": 0, "slope": init["Slope"], "intercept": init["Intercept"], "assayIds": []}]
            updates = []
            for event in sorted({first[k] for k in mine}):
                used = [k for k in mine if first[k] <= event]
                x = np.array([scores[matched[k], j] for k in used])
                y = np.array([assays[k]["Value"] for k in used])
                if len(used) < out["options"]["minAssays"]:
                    s = "too few assays"
                else:
                    slope, intercept = np.polyfit(x, y, 1)
                    versions.append({"firstRow": event, "slope": slope, "intercept": intercept, "assayIds": [assays[k]["AssayID"] for k in used]})
                    s = "activated"
                updates.append({"row": event, "eligible": len(used), "status": s, "activeVersion": len(versions) - 1})
            version = np.array([max(v for v, c in enumerate(versions) if c["firstRow"] <= i) for i in range(n)])
            raw = np.array([versions[version[i]]["slope"] * scores[i, j] + versions[version[i]]["intercept"] for i in range(n)])
            prediction, start = raw.copy(), list(range(n))
            for k in range(w - 1, n):
                window = raw[k - w + 1:k + 1]
                if version[k] > 0 and np.isfinite(window).all():
                    line = np.polyfit(np.arange(w), window, 1)
                    prediction[k] = np.polyval(line, w - 1)
                    start[k] = k - w + 1
            run["analytes"].append({"version": version.tolist(), "raw": enc(raw), "prediction": enc(prediction), "windowStart": start,
                                    "calibrations": versions, "updates": updates})
        out["runs"][method] = run
    out["tolerances"] = {"scores": 1e-12, "slope": 1e-10, "prediction": 1e-9,
                         "why": "scores: the port's SVD projector and numpy.linalg.lstsq (LAPACK gelsd) on a library of condition number "
                                f"{np.linalg.cond(full[:, variables]):.2f} (direct) and {conds['centered-gradient']:.2f} (centred gradient), scores of order 1; slopes and intercepts: the centred least-squares "
                                "formula against numpy.polyfit (a Vandermonde QR); predictions of order 10, through the slope, and the trailing "
                                "end point by weights against numpy.polyfit through the window"}
    return out


def main():
    out = {"script": "tools/make_adaptation_reference.py", "numpy": np.__version__,
           "transfer": transfer_reference(), "lss": lss_reference(), "registration": registration_reference(),
           "variogram": variogram_reference(), "kernel": kernel_reference(), "nas": nas_reference(),
           "referenceRun": reference_run_reference()}
    target = ROOT / "crates/patworks-core/tests/fixtures/adaptation_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target.relative_to(ROOT)}")


if __name__ == "__main__":
    main()

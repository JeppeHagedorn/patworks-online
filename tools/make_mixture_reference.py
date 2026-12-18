#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for CLS, PACLS and MCR-ALS.

    python3 -I tools/make_mixture_reference.py

Writes crates/patworks-core/tests/fixtures/mixture_reference.json, read by
crates/patworks-core/tests/mixture_reference.rs and tools/check_mixture.mjs.

Written from the definitions and from the documented semantics of
PATworks' CLS.m, PACLS.m and MCR.m, not from the Rust port, and with other
solvers than the port's active set:

- CLS (Haaland & Easterling 1980): X = C S + E. "ls": C = X pinv(S); the
  indirect fit S = pinv(C) X. Nonnegative concentrations ("cnnls", "nnls"):
  scipy.optimize.nnls per spectrum; a component mask (some concentrations
  free): scipy.optimize.lsq_linear(method="bvls"). Nonnegative estimated
  spectra ("snnls", "nnls"): nnls per variable of min ||C s - x_j||.
- IOT (Muteki et al. 2013): fractions minimising ||x - c S|| with c >= 0
  and sum(c) = 1, by enumerating every support P and solving the KKT system
  [2 S_P S_P', 1; 1', 0] (the global optimum of a convex problem is the best
  feasible stationary point of some face). PATworks solves it on S and x
  shifted by the first pure spectrum, which leaves the problem unchanged.
  EstimateScale: b = nnls(S', x), scale = sum(b), fractions b / scale.
- Stepwise CLS: per spectrum, forward selection of library rows by the
  residual sum of squares (least squares, or nnls for "stepwisennls"),
  each addition kept when the nested-model F statistic
  (RSS_old - RSS_new) / (RSS_new / d), d = p - rank(S_selected), exceeds
  scipy.stats.f.ppf(confidence, 1, d).
- PACLS (Haaland & Melgaard 2000): K = pinv(C) X (or the fixed library);
  augmentation shapes P (optionally reduced to their leading right
  singular vectors); residual shapes Q = leading right singular vectors of
  X - C K with the span of P removed (or, without C, X with the span of
  [K; P] removed); [c a] = x pinv([K; P; Q]). Shapes are compared through
  quantities that do not depend on their sign or basis: concentrations,
  reconstructions, and the projector onto span(Q).
- MCR-ALS (Tauler 1995) with PATworks' rules: start from InitialSpectra or
  from rand(RandStream('mt19937ar', Seed=seed + start - 1), k, p) (NumPy's
  RandomState(seed), column-major; MATLAB's seed 0 is 5489), minus 0.5 for
  spectra without nonnegativity, times ||X||_F / sqrt(np); known entries
  overwrite; C from S, then repeatedly S from C (constrained, known entries
  fixed) and C from S; an iteration whose normalised objective rises is
  rejected (converged when the rise is within Tolerance, relative), and the
  loop stops when the relative improvement is at most Tolerance. Normalised
  objective: sum(((X - C S) / max|X|)^2) / sum((X / max|X|)^2). The best
  start by normalised objective is kept. Each least-squares step uses the
  solvers above (nnls, bvls, closure by support enumeration).

MCR solutions are unique only up to scale and order, so the cases fix the
start (InitialSpectra, or the MATLAB random stream) and compare the
trajectory; the check also compares invariant quantities (C S, the lack of
fit).
"""
import json
import pathlib

import numpy as np
import scipy
from scipy.optimize import lsq_linear, nnls
from scipy.stats import f as fdist

ROOT = pathlib.Path(__file__).resolve().parents[1]


def enc(a):
    a = np.asarray(a, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(a), None, a).tolist()))


# ------------------------------------------------------------------ data

def bands(axis, specs):
    return np.vstack([sum(h * np.exp(-0.5 * ((axis - mu) / w) ** 2) for mu, w, h in comp) for comp in specs])


def system():
    rng = np.random.RandomState(20261218)
    axis = np.linspace(900, 1700, 120)
    S = bands(axis, [[(1050, 45, 1.0), (1450, 60, 0.4)], [(1200, 70, 0.9), (1550, 40, 0.3)], [(1350, 55, 0.8), (1000, 35, 0.25)]])
    Ccal = 0.05 + rng.random_sample((18, 3))
    Xcal = Ccal @ S + 2e-3 * rng.standard_normal((18, S.shape[1]))
    Ctest = rng.random_sample((12, 3))
    Ctest[[0, 3, 7], [1, 2, 0]] = 0.0  # some components absent: bounds active
    Xtest = Ctest @ S + 2e-3 * rng.standard_normal((12, S.shape[1]))
    Xtest[-1] = 0.6 * S[0] - 0.2 * S[1] + 0.1 * S[2]  # a negative unconstrained coefficient
    q = bands(axis, [[(1300, 80, 0.7)]])[0]
    drift = np.vstack([np.linspace(-1, 1, axis.size), bands(axis, [[(1250, 300, 0.5)]])[0]])
    Xcal_i = Xcal + rng.random_sample((18, 1)) * q
    Xtest_i = Xtest + rng.random_sample((12, 1)) * q + rng.random_sample((12, 2)) @ drift * 0.2
    fr = rng.random_sample((10, 3)) + 0.1
    fr /= fr.sum(1, keepdims=True)
    Xfr = 1.1 * fr @ S + 2e-3 * rng.standard_normal((10, S.shape[1]))
    Xfr[-1] = 1.4 * S[0] - 0.3 * S[1]  # outside the simplex
    return dict(axis=axis, S=S, Ccal=Ccal, Xcal=Xcal, Ctest=Ctest, Xtest=Xtest, q=q, drift=drift,
                Xcal_i=Xcal_i, Xtest_i=Xtest_i, fractions=fr, Xfr=Xfr)


# ------------------------------------------------------------------ solvers

def ls_rows(S, X):
    return X @ np.linalg.pinv(S)


def nnls_rows(S, X, mask=None):
    k = S.shape[0]
    mask = np.ones(k, bool) if mask is None else np.asarray(mask)
    out = np.zeros((X.shape[0], k))
    for i, x in enumerate(X):
        if mask.all():
            out[i] = nnls(S.T, x, maxiter=10000)[0]
        else:
            lb = np.where(mask, 0.0, -np.inf)
            res = lsq_linear(S.T, x, bounds=(lb, np.full(k, np.inf)), method="bvls", tol=1e-14, lsmr_tol=None)
            out[i] = res.x
    return out


def simplex_rows(S, X, total=1.0, mask=None):
    """min ||x - c S|| s.t. sum(c) = total, c_i >= 0 where mask: every support."""
    k = S.shape[0]
    mask = np.ones(k, bool) if mask is None else np.asarray(mask)
    bounded = np.flatnonzero(mask)
    out = np.zeros((X.shape[0], k))
    for i, x in enumerate(X):
        best, arg = np.inf, None
        for bits in range(2 ** bounded.size):
            P = ~mask.copy()
            for b, j in enumerate(bounded):
                if (bits >> b) & 1:
                    P[j] = True
            idx = np.flatnonzero(P)
            if idx.size == 0:
                continue
            A = S[idx]
            m = idx.size
            K = np.block([[2 * A @ A.T, np.ones((m, 1))], [np.ones((1, m)), np.zeros((1, 1))]])
            sol = np.linalg.lstsq(K, np.concatenate([2 * A @ x, [total]]), rcond=None)[0]
            c = np.zeros(k)
            c[idx] = sol[:m]
            if np.any(c[mask] < -1e-12):
                continue
            fval = np.sum((x - c @ S) ** 2)
            if arg is None or fval < best - 1e-15 * max(1.0, best):
                best, arg = fval, np.where(mask, np.maximum(c, 0), c)
        out[i] = arg
    return out


def constrained_rows(S, X, mask, total):
    if total is not None:
        return simplex_rows(S, X, total, mask)
    if not np.any(mask):
        return ls_rows(S, X)
    return nnls_rows(S, X, mask)


def spectra_from(C, X, smask, known):
    """S (k x p) minimising ||X - C S|| per variable, rows of smask nonnegative, finite known entries fixed."""
    k, p = C.shape[1], X.shape[1]
    S = np.zeros((k, p))
    for j in range(p):
        fixed = np.isfinite(known[:, j])
        free = ~fixed
        s = np.where(fixed, known[:, j], 0.0)
        if free.any():
            y = X[:, j] - C[:, fixed] @ s[fixed]
            A = C[:, free]
            m = smask[free]
            if not m.any():
                s[free] = np.linalg.lstsq(A, y, rcond=None)[0]
            elif m.all():
                s[free] = nnls(A, y, maxiter=10000)[0]
            else:
                lb = np.where(m, 0.0, -np.inf)
                s[free] = lsq_linear(A, y, bounds=(lb, np.full(m.size, np.inf)), method="bvls", tol=1e-14).x
        S[:, j] = s
    return S


# ------------------------------------------------------------------ CLS

def stepwise_rows(S, X, nonneg, confidence=0.95):
    k, p = S.shape
    C = np.zeros((X.shape[0], k))
    for i, x in enumerate(X):
        chosen = []
        old = x @ x
        for _ in range(min(k, p - 1)):
            best, winner, value = old, None, None
            for cand in [j for j in range(k) if j not in chosen]:
                trial = sorted(chosen + [cand])
                A = S[trial]
                v = nnls(A.T, x, maxiter=10000)[0] if nonneg else np.linalg.lstsq(A.T, x, rcond=None)[0]
                r = np.sum((x - v @ A) ** 2)
                if r < best:
                    best, winner, value = r, cand, v
            if winner is None or old - best <= 1e-10 * old:
                break
            trial = sorted(chosen + [winner])
            d = p - np.linalg.matrix_rank(S[trial])
            if d < 1:
                break
            if (old - best) / (max(best, np.finfo(float).tiny) / d) <= fdist.ppf(confidence, 1, d):
                break
            chosen, old = trial, best
            C[i] = 0
            C[i, trial] = value
            if best <= 1e-20 * (x @ x):
                break
    return C


def cls_cases(d):
    S, Xtest = d["S"], d["Xtest"]
    out = []
    lib = {"pureSpectra": enc(S)}
    for algorithm, pred in (("ls", ls_rows(S, Xtest)), ("cnnls", nnls_rows(S, Xtest)), ("nnls", nnls_rows(S, Xtest)),
                            ("stepwise", stepwise_rows(S, Xtest, False)), ("stepwisennls", stepwise_rows(S, Xtest, True))):
        out.append({"name": f"fixed_{algorithm}", "options": {**lib, "algorithm": algorithm}, "fitX": "Xcal",
                    "predictX": "Xtest", "concentrations": enc(pred)})
    mask = [True, False, True]
    out.append({"name": "fixed_cnnls_mask", "options": {**lib, "algorithm": "cnnls", "nonnegativeComponents": mask},
                "fitX": "Xcal", "predictX": "Xtest", "concentrations": enc(nnls_rows(S, Xtest, mask))})
    # Indirect: spectra from calibration concentrations.
    Ccal, Xcal = d["Ccal"], d["Xcal"]
    K_ls = np.linalg.pinv(Ccal) @ Xcal
    K_nn = spectra_from(Ccal, Xcal, np.ones(3, bool), np.full(S.shape, np.nan))
    for algorithm, K, pred in (("ls", K_ls, ls_rows(K_ls, Xtest)), ("cnnls", K_ls, nnls_rows(K_ls, Xtest)),
                               ("snnls", K_nn, ls_rows(K_nn, Xtest)), ("nnls", K_nn, nnls_rows(K_nn, Xtest))):
        out.append({"name": f"indirect_{algorithm}", "options": {"algorithm": algorithm}, "fitX": "Xcal", "fitC": "Ccal",
                    "predictX": "Xtest", "spectra": enc(K), "concentrations": enc(pred)})
    # IOT on fractions (closure), with and without a free scale.
    Xfr = d["Xfr"]
    out.append({"name": "iot_fixed", "options": {**lib, "algorithm": "iot"}, "fitX": "S", "predictX": "Xfr",
                "concentrations": enc(simplex_rows(S, Xfr))})
    B = nnls_rows(S, Xfr)
    scale = B.sum(1)
    out.append({"name": "iot_estimateScale", "options": {**lib, "algorithm": "iot", "estimateScale": True}, "fitX": "S",
                "predictX": "Xfr", "concentrations": enc(B / scale[:, None]), "scale": enc(scale),
                "reconstruction": enc(B @ S)})
    fr = d["fractions"]
    Xind = fr @ S + 1e-3 * np.cos(np.arange(10 * S.shape[1]).reshape(10, -1))
    K_iot = np.linalg.pinv(fr) @ Xind
    out.append({"name": "iot_indirect", "options": {"algorithm": "iot"}, "fitXMatrix": enc(Xind), "fitCMatrix": enc(fr),
                "predictX": "Xfr", "spectra": enc(K_iot), "concentrations": enc(simplex_rows(K_iot, Xfr))})
    return out


# ------------------------------------------------------------------ PACLS

def right_vectors(M, r):
    return np.linalg.svd(M, full_matrices=False)[2][:r]


def remove_span(M, rows):
    Q = np.linalg.qr(rows.T)[0]
    return M - (M @ Q) @ Q.T


def pacls_predict(K, shapes, X):
    lib = np.vstack([K] + [s for s in shapes if s.size])
    coef = X @ np.linalg.pinv(lib)
    return coef[:, :K.shape[0]], coef @ lib


def pacls_cases(d):
    Ccal, Xcal, Xtest, q, S, drift = d["Ccal"], d["Xcal_i"], d["Xtest_i"], d["q"], d["S"], d["drift"]
    K = np.linalg.pinv(Ccal) @ Xcal
    out = []
    conc, rec = pacls_predict(K, [], Xtest)
    out.append({"name": "plain", "options": {}, "fitX": "Xcal_i", "fitC": "Ccal", "predictX": "Xtest_i",
                "concentrations": enc(conc), "reconstruction": enc(rec), "spectra": enc(K)})
    P = np.vstack([q, drift])
    conc, rec = pacls_predict(K, [P], Xtest)
    out.append({"name": "augmented", "options": {"augmentation": enc(P)}, "fitX": "Xcal_i", "fitC": "Ccal", "predictX": "Xtest_i",
                "concentrations": enc(conc), "reconstruction": enc(rec)})
    for r in (1, 2):
        Q = right_vectors(Xcal - Ccal @ K, r)
        conc, rec = pacls_predict(K, [Q], Xtest)
        out.append({"name": f"residual{r}", "options": {"numResidualComponents": r}, "fitX": "Xcal_i", "fitC": "Ccal",
                    "predictX": "Xtest_i", "concentrations": enc(conc), "reconstruction": enc(rec),
                    "residualShapes": enc(Q)})
    # Residual shapes outside the supplied shapes.
    Paug = drift
    R = remove_span(Xcal - Ccal @ K, Paug)
    Q = right_vectors(R, 1)
    conc, rec = pacls_predict(K, [Paug, Q], Xtest)
    out.append({"name": "augmented_residual", "options": {"augmentation": enc(Paug), "numResidualComponents": 1},
                "fitX": "Xcal_i", "fitC": "Ccal", "predictX": "Xtest_i", "concentrations": enc(conc), "reconstruction": enc(rec),
                "residualShapes": enc(Q)})
    # Reduced augmentation: repeats of a drift, centred, two leading shapes.
    rng = np.random.RandomState(7)
    repeats = rng.random_sample((9, 2)) @ drift
    repeats -= repeats.mean(0)
    Pr = right_vectors(repeats, 2)
    conc, rec = pacls_predict(S, [Pr], Xtest)
    out.append({"name": "reduced_fixed", "options": {"pureSpectra": enc(S), "augmentation": enc(repeats), "numAugmentationComponents": 2},
                "predictX": "Xtest_i", "concentrations": enc(conc), "reconstruction": enc(rec)})
    # Fixed library, residual shapes without C (orthogonal to the library).
    R = remove_span(Xcal, S)
    Q = right_vectors(R, 2)
    conc, rec = pacls_predict(S, [Q], Xtest)
    out.append({"name": "fixed_residual_withoutC", "options": {"pureSpectra": enc(S), "numResidualComponents": 2}, "fitX": "Xcal_i",
                "predictX": "Xtest_i", "concentrations": enc(conc), "reconstruction": enc(rec),
                "residualShapes": enc(Q)})
    # Prediction-time shapes.
    conc, rec = pacls_predict(S, [q[None]], Xtest)
    out.append({"name": "prediction_time", "options": {"pureSpectra": enc(S)}, "predictX": "Xtest_i",
                "predictAugmentation": enc(q[None]), "concentrations": enc(conc), "reconstruction": enc(rec)})
    return out


# ------------------------------------------------------------------ MCR

def matlab_rand(seed, k, p):
    stream = np.random.RandomState(5489 if seed == 0 else seed)
    return stream.random_sample(k * p).reshape((k, p), order="F")


def mcr_als(X, k, *, cmask=True, smask=True, closure=None, known=None, initial=None, seed=0, starts=1,
            max_iter=200, tol=1e-8):
    n, p = X.shape
    cmask = np.broadcast_to(np.asarray(cmask), (k,)).copy()
    smask = np.broadcast_to(np.asarray(smask), (k,)).copy()
    known_full = np.full((k, p), np.nan)
    if known is not None:
        known_full[:known.shape[0]] = known
    scale = np.max(np.abs(X)) or 1.0
    energy = np.sum((X / scale) ** 2) or 1.0

    def objective(C, S):
        R = X - C @ S
        return np.sum((R / scale) ** 2) / energy, np.sum(R ** 2)

    runs = []
    for index in range(starts):
        if initial is not None and index == 0:
            S = initial.copy()
        else:
            S = matlab_rand((seed + index) % 2 ** 32, k, p)
            S[~smask] -= 0.5
            level = np.linalg.norm(X) / np.sqrt(X.size) or 1.0
            S = S * level
        fixed = np.isfinite(known_full)
        S[fixed] = known_full[fixed]
        C = constrained_rows(S, X, cmask, closure)
        current, absolute = objective(C, S)
        history, normalized = [absolute], [current]
        status, converged, iterations = "maximum-iterations", False, 0
        for it in range(1, max_iter + 1):
            S2 = spectra_from(C, X, smask, known_full)
            C2 = constrained_rows(S2, X, cmask, closure)
            nxt, absolute = objective(C2, S2)
            if nxt > current:
                if nxt - current <= tol * max(current, np.finfo(float).eps):
                    status, converged = "numerical-stationarity", True
                else:
                    status = "nondecreasing-step-rejected"
                break
            iterations = it
            S, C = S2, C2
            history.append(absolute)
            normalized.append(nxt)
            improvement = current - nxt
            current = nxt
            if improvement <= tol * max(normalized[it - 1], np.finfo(float).eps):
                status, converged = "relative-objective-tolerance", True
                break
        runs.append(dict(S=S, C=C, history=history, normalized=normalized, iterations=iterations,
                         status=status, converged=converged))
    finals = [r["normalized"][-1] for r in runs]
    best = int(np.argmin(finals))
    r = runs[best]
    return dict(spectra=r["S"], concentrations=r["C"], objectiveHistory=r["history"],
                normalizedObjectiveHistory=r["normalized"], numIterations=r["iterations"],
                terminationReason=r["status"], converged=r["converged"],
                startObjectives=[x["history"][-1] for x in runs], selectedStart=best)


def mcr_cases(d):
    S, Xcal = d["S"], d["Xcal"]
    rng = np.random.RandomState(11)
    initial = np.abs(S + 0.15 * rng.random_sample(S.shape) * S.max())
    out = []

    def add(name, X, options, **kw):
        r = mcr_als(d[X], options["numComponents"], **kw)
        out.append({"name": name, "X": X, "options": options,
                    **{k: enc(v) if isinstance(v, np.ndarray) else v for k, v in r.items()}})

    add("initial_nonnegative", "Xcal", {"numComponents": 3, "initialSpectra": enc(initial), "maxIterations": 60}, initial=initial,
        max_iter=60)
    Xfr = d["fractions"] @ S + 1e-3 * np.sin(np.arange(10 * S.shape[1]).reshape(10, -1))
    fr_initial = np.abs(S + 0.1 * rng.random_sample(S.shape) * S.max())
    r = mcr_als(Xfr, 3, closure=1.0, initial=fr_initial, max_iter=40)
    out.append({"name": "closure", "XMatrix": enc(Xfr), "options": {"numComponents": 3, "closure": True, "initialSpectra": enc(fr_initial), "maxIterations": 40},
                **{k: enc(v) if isinstance(v, np.ndarray) else v for k, v in r.items()}})
    known = np.full((1, S.shape[1]), np.nan)
    known[0, ::3] = S[0, ::3]
    add("known_partial", "Xcal", {"numComponents": 3, "initialSpectra": enc(initial), "knownSpectra": enc(known), "maxIterations": 40},
        initial=initial, known=known, max_iter=40)
    add("signed_spectrum", "Xcal", {"numComponents": 3, "initialSpectra": enc(initial), "spectrumNonnegative": [True, True, False],
                                    "concentrationNonnegative": [True, False, True], "maxIterations": 30},
        initial=initial, smask=[True, True, False], cmask=[True, False, True], max_iter=30)
    add("random_starts", "Xcal", {"numComponents": 3, "numStarts": 3, "seed": 17, "maxIterations": 25},
        seed=17, starts=3, max_iter=25)
    add("random_seed0", "Xcal", {"numComponents": 2, "maxIterations": 15}, seed=0, max_iter=15)
    return out


def main():
    d = system()
    out = {
        "generator": "tools/make_mixture_reference.py",
        "versions": {"numpy": np.__version__, "scipy": scipy.__version__},
        "data": {k: enc(v) for k, v in d.items() if k in ("axis", "S", "Ccal", "Xcal", "Ctest", "Xtest", "q", "Xcal_i", "Xtest_i", "Xfr")},
        "cls": cls_cases(d),
        "pacls": pacls_cases(d),
        "mcr": mcr_cases(d),
    }
    # Matrices of more than 40 values are stored once in "matrices", referenced as {"$m": key}.
    table, keys = {}, {}

    def share(value):
        if isinstance(value, dict):
            return {k: share(v) for k, v in value.items()}
        if isinstance(value, list) and value and isinstance(value[0], list) and sum(len(r) for r in value) > 40:
            text = json.dumps(value, separators=(",", ":"))
            if text not in keys:
                keys[text] = f"m{len(keys)}"
                table[keys[text]] = value
            return {"$m": keys[text]}
        if isinstance(value, list):
            return [share(v) for v in value]
        return value
    out = share(out)
    out["matrices"] = table
    target = ROOT / "crates/patworks-core/tests/fixtures/mixture_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target.name} ({target.stat().st_size} bytes): {len(out['cls'])} CLS, {len(out['pacls'])} PACLS, "
          f"{len(out['mcr'])} MCR cases")
    for m in out["mcr"]:
        print(f"  MCR {m['name']}: {m['numIterations']} iterations, {m['terminationReason']}, "
              f"final objective {m['objectiveHistory'][-1]:.6g}, start {m['selectedStart']}")


if __name__ == "__main__":
    main()

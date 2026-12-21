#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for the validation group, part 2.

    python3 -I tools/make_precision_reference.py

Writes crates/patworks-core/tests/fixtures/precision_reference.json, read by
crates/patworks-core/tests/precision_reference.rs and
tools/check_validation.mjs.

Written from PATworks' help texts and the port's documented random streams,
not from the Rust code:

- assessSpectralPrecision: every pair of scans of one material is
  enumerated explicitly and pooled by the exact set of factors it shares;
  the mean half squared difference of each pattern is regressed on
  [1, factor differs] with the pair counts as weights (numpy.linalg.lstsq:
  signed components; scipy.optimize.nnls: the nonnegative ones);
  estimability from numpy.linalg.pinv of the unweighted pattern matrix;
  scopes as the help text defines them (repeatability s2_prep/k +
  s2_scan/(k m), intermediate adds the varying Day/Analyst/Instrument
  terms, reproducibility Lab, scan s2_scan/m); the parametric bootstrap as
  the port documents it (one RandomState(seed) = MATLAB's mt19937ar
  stream, scipy.special.ndtri of each random_sample draw, per draw one
  scan error per row and then one effect per sorted ID of each factor,
  scaled by the square roots of the column's nonnegative components) and
  MATLAB's quantile (numpy.quantile method "hazen").
- propagateSpectralUncertainty: the perturbations from the help text
  (second-order Taylor shift with central differences, gain, offset, tilt
  over linspace(-1, 1, p), detector noise), drawn from one RandomState in
  the documented order, a linear model (an ikpls PLS on beer), numpy.std
  (ddof=1) and numpy.quantile (method "linear").

Cases: the NumPy cases of PATworks (crossed, with a Model and 60 draws),
SpectralPrecisionTest's wide study with spectral intervals, and a synthetic
replicate study built from four beer spectra (4 materials x 3 preparations
x 4 scans on 2 days, 926 channels) with an ikpls PLS as the model.
"""
import json
import math
import pathlib

import ikpls
import numpy as np
import scipy
from ikpls.numpy import PLS
from scipy import optimize, special

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
AXIS = np.array(beer["axis"], dtype=float)
X_CAL = np.array(beer["calibration"]["X"], dtype=float)
Y_CAL = np.array(beer["calibration"]["y"], dtype=float)
X_TEST = np.array(beer["test"]["X"], dtype=float)
PATWORKS = json.loads((ROOT / "crates/patworks-core/tests/fixtures/precision_patworks.json").read_text())

CANONICAL = ["Preparation", "Day", "Analyst", "Instrument", "Lab"]


def enc(value):
    if isinstance(value, dict):
        return {k: enc(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [enc(v) for v in value]
    if isinstance(value, np.ndarray):
        return enc(value.tolist())
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        v = float(value)
        if math.isnan(v):
            return None
        if math.isinf(v):
            return "Infinity" if v > 0 else "-Infinity"
        return v
    return value


def pls_coefficients(X, y, a):
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False)
    model.fit(X, y.reshape(-1, 1), a)
    B = model.B[a - 1][:, 0]
    intercept = float(y.mean() - X.mean(axis=0) @ B)
    check = model.predict(X[:3], a).ravel()
    assert np.allclose(check, intercept + X[:3] @ B, rtol=1e-12, atol=1e-12), "PLS coefficients"
    return B, intercept


# ------------------------------------------------------------ the estimator

class Layout:
    """Pairs of scans of one material, pooled by the factors they share."""

    def __init__(self, material, ids):
        n, f = ids.shape
        self.n, self.f = n, f
        keys, pi, pj = {}, [], []
        for i in range(n):
            for j in range(i + 1, n):
                if material[i] != material[j]:
                    continue
                key = tuple(bool(ids[i, k] == ids[j, k]) for k in range(f))
                keys.setdefault(key, []).append(len(pi))
                pi.append(i)
                pj.append(j)
        # Patterns in MATLAB's mask order (bit j set = factor j shared).
        order = sorted(keys, key=lambda key: sum((1 << k) for k in range(f) if key[k]))
        self.patterns = order
        self.pi, self.pj = np.array(pi, dtype=int), np.array(pj, dtype=int)
        self.member = np.zeros((len(order), len(pi)))
        for r, key in enumerate(order):
            self.member[r, keys[key]] = 1.0
        self.counts = self.member.sum(axis=1)
        self.A = np.array([[1.0] + [0.0 if s else 1.0 for s in key] for key in order]).reshape(len(order), f + 1)
        self.sw = np.sqrt(self.counts)
        self.active = np.any(self.A != 0, axis=0) if len(order) else np.zeros(f + 1, dtype=bool)
        P = np.linalg.pinv(self.A) @ self.A if len(order) else np.zeros((f + 1, f + 1))
        self.projector = P
        self.estimable = np.linalg.norm(np.eye(f + 1) - P, axis=1) < 1e-8

    def targets(self, Y):
        """Mean half squared difference of each pattern, per column of Y."""
        d = 0.5 * (Y[self.pi] - Y[self.pj]) ** 2
        return (self.member @ d) / self.counts[:, None]

    def fit(self, Y):
        T = self.targets(Y)
        k = self.f + 1
        q = Y.shape[1]
        signed = np.full((k, q), np.nan)
        constrained = np.zeros((k, q))
        if not len(self.patterns):
            return constrained, signed
        Aw = (self.A * self.sw[:, None])[:, self.active]
        Tw = T * self.sw[:, None]
        signed[self.active] = np.linalg.lstsq(Aw, Tw, rcond=None)[0]
        for c in range(q):
            constrained[self.active, c] = optimize.nnls(Aw, Tw[:, c])[0]
        return constrained, signed


def scope_rows(sources, varying, preps, scans):
    has_prep = "Preparation" in sources
    vary = {s: v for s, v in zip(sources, varying)}
    prep_var = vary.get("Preparation", False)
    within = any(vary.get(s, False) for s in ["Day", "Analyst", "Instrument"])
    labs = vary.get("Lab", False)
    support = [has_prep, prep_var, prep_var and within, prep_var and labs]
    rows = []
    for s, scope in enumerate(["scan", "repeatability", "intermediate", "reproducibility"]):
        for k in ([1] if s == 0 else preps):
            for m in scans:
                w = np.zeros(len(sources))
                w[0] = 1 / (k * m)
                for j, name in enumerate(sources):
                    if s >= 1 and name == "Preparation":
                        w[j] = 1 / k
                    if s >= 2 and name in ("Day", "Analyst", "Instrument") and varying[j]:
                        w[j] = 1
                    if s == 3 and name == "Lab":
                        w[j] = 1
                rows.append((scope, k, m, w, support[s]))
    return rows


def assess(X, study, scans, numsim, seed, coefficients=None, spectral=False, confidence=0.95):
    n, p = X.shape
    material = study["Material"]
    factors = [f for f in CANONICAL if f in study]
    ids = np.array([study[f] for f in factors], dtype=object).T.reshape(n, len(factors))
    Y = X if coefficients is None else np.column_stack([X, X @ np.asarray(coefficients, dtype=float)])
    lay = Layout(material, ids)
    V, S = lay.fit(Y)
    sources = ["Scan"] + factors
    groups = [n] + [len(set(ids[:, j])) for j in range(len(factors))]
    varying = [g > 1 for g in groups]
    scans = sorted(set([1] + list(scans)))
    rows = scope_rows(sources, varying, [1], scans)
    W = np.array([r[3] for r in rows])
    scope_ok = np.array([np.linalg.norm(r[3] - r[3] @ lay.projector) < 1e-8 and r[4] for r in rows])
    k = len(sources)
    cols = Y.shape[1]
    comp_lo = np.full((k, cols), np.nan)
    comp_hi = np.full((k, cols), np.nan)
    sc_lo = np.full((len(rows), cols), np.nan)
    sc_hi = np.full((len(rows), cols), np.nan)
    if numsim > 0:
        rs = np.random.RandomState(seed)
        index = [np.unique(ids[:, j], return_inverse=True)[1] for j in range(len(factors))]
        zs, ze = [], [[] for _ in factors]
        for _ in range(numsim):
            u = rs.random_sample(n)
            zs.append(special.ndtri(np.where(u == 0, 2.0 ** -54, u)))
            for j in range(len(factors)):
                u = rs.random_sample(groups[j + 1])
                ze[j].append(special.ndtri(np.where(u == 0, 2.0 ** -54, u)))
        tail = (1 - confidence) / 2
        first = 0 if spectral else p
        for c in range(first, cols):
            est = V[:, c]
            if not np.any(est > 0):
                continue
            root = np.sqrt(est)
            draws = np.column_stack([zs[b] * root[0] + sum(ze[j][b][index[j]] * root[j + 1] for j in range(len(factors)))
                                     for b in range(numsim)])
            sim, _ = lay.fit(draws)
            lo, hi = np.quantile(sim, [tail, 1 - tail], axis=1, method="hazen")
            ok = lay.estimable & (est > 0)
            comp_lo[ok, c] = np.sqrt(lo[ok])
            comp_hi[ok, c] = np.sqrt(hi[ok])
            scoped = W @ sim
            lo, hi = np.quantile(scoped, [tail, 1 - tail], axis=1, method="hazen")
            ok = scope_ok & (W @ est > 0)
            sc_lo[ok, c] = np.sqrt(lo[ok])
            sc_hi[ok, c] = np.sqrt(hi[ok])
    variance = np.where(lay.estimable[:, None], V, np.nan)
    signed = np.where(lay.estimable[:, None], S, np.nan)
    scope_var = np.where(scope_ok[:, None], W @ V, np.nan)
    out = {"variance": variance[:, :p], "signed": signed[:, :p], "componentLower": comp_lo[:, :p],
           "componentUpper": comp_hi[:, :p], "scopeVariance": scope_var[:, :p], "scopeLower": sc_lo[:, :p],
           "scopeUpper": sc_hi[:, :p], "scopes": [[r[0], r[1], r[2]] for r in rows]}
    if coefficients is not None:
        out.update({"responseVariance": variance[:, p], "responseLower": comp_lo[:, p], "responseUpper": comp_hi[:, p],
                    "responseScopeLower": sc_lo[:, p], "responseScopeUpper": sc_hi[:, p]})
    return out


def precision_cases():
    cases = []
    crossed = next(c for c in PATWORKS["precision"]["cases"]["reference"]["cases"] if c["Name"] == "crossed")
    study = {"Material": crossed["Material"], **crossed["IDs"]}
    X = np.array(crossed["X"], dtype=float)
    cases.append({"name": "crossed, Model, 60 draws", "X": X, "study": study, "scansPerResult": [1, 2], "numSimulations": 60,
                  "seed": 7, "coefficients": crossed["Coefficients"], "spectralIntervals": True, "targetSD": math.nan})
    wide = PATWORKS["precision"]["cases"]["spectralIntervals"]
    cases.append({"name": "wide study, spectral intervals", "X": np.array(wide["X"], dtype=float), "study": wide["study"],
                  "scansPerResult": [1, 2, 4, 8], "numSimulations": 50, "seed": 5, "coefficients": None,
                  "spectralIntervals": True, "targetSD": math.nan})
    # Four beers as materials: 3 preparations (a smooth baseline and a gain)
    # x 4 scans (white noise), preparations on two days.
    rs = np.random.RandomState(20261221)
    base = X_CAL[[0, 10, 20, 30]]
    rows, study = [], {"Material": [], "Preparation": [], "Day": []}
    z = np.linspace(-1, 1, X_CAL.shape[1])
    for m in range(4):
        day_effect = {d: 0.004 * rs.standard_normal() for d in (1, 2)}
        for prep in range(3):
            day = 1 if prep < 2 else 2
            offset = 0.01 * rs.standard_normal() + 0.004 * rs.standard_normal() * z
            gain = 1 + 0.005 * rs.standard_normal()
            for _ in range(4):
                rows.append(base[m] * gain + offset + day_effect[day] + 0.002 * rs.standard_normal(X_CAL.shape[1]))
                study["Material"].append(f"beer {m + 1}")
                study["Preparation"].append(f"B{m + 1}-P{prep + 1}")
                study["Day"].append(f"D{day}")
    Xb = np.array(rows)
    B, _ = pls_coefficients(X_CAL, Y_CAL, 4)
    cases.append({"name": "beer replicate study, PLS model", "X": Xb, "study": study, "scansPerResult": [1, 2, 4], "numSimulations": 200,
                  "seed": 150, "coefficients": B, "spectralIntervals": False, "targetSD": 0.1})
    for c in cases:
        c["expected"] = assess(np.asarray(c["X"], dtype=float), c["study"], c["scansPerResult"], c["numSimulations"], c["seed"],
                               c["coefficients"], c["spectralIntervals"])
    return cases


# ------------------------------------------------------------ propagation

def central_gradient(Y, axis):
    G = np.zeros_like(Y)
    G[:, 1:-1] = (Y[:, 2:] - Y[:, :-2]) / (axis[2:] - axis[:-2])
    G[:, 0] = (Y[:, 1] - Y[:, 0]) / (axis[1] - axis[0])
    G[:, -1] = (Y[:, -1] - Y[:, -2]) / (axis[-1] - axis[-2])
    return G


def propagate(X, axis, b, b0, o):
    n, p = X.shape
    noise = np.broadcast_to(np.asarray(o["noiseSD"], dtype=float), (p,))
    rs = np.random.RandomState(o["seed"])

    def z(count):
        u = rs.random_sample(count)
        return special.ndtri(np.where(u == 0, 2.0 ** -54, u))

    dX = central_gradient(X, axis) if o["shiftSD"] > 0 and p >= 3 else np.zeros_like(X)
    d2X = central_gradient(dX, axis) if o["shiftSD"] > 0 and p >= 3 else np.zeros_like(X)
    grid = np.linspace(-1, 1, p)

    def study(copies, shift, mult, offset, slope, sd):
        preds = []
        for _ in range(copies):
            Xs = X.copy()
            d = shift * z(n) if shift > 0 else None
            g = mult * z(n) if mult > 0 else None
            a = offset * z(n) if offset > 0 else None
            s = slope * z(n) if slope > 0 else None
            e = z(n * p).reshape((n, p), order="F") if np.any(sd > 0) else None
            if d is not None:
                Xs = Xs + d[:, None] * dX + (0.5 * d ** 2)[:, None] * d2X
            if g is not None:
                Xs = Xs * (1 + g)[:, None]
            if a is not None:
                Xs = Xs + a[:, None]
            if s is not None:
                Xs = Xs + s[:, None] * grid[None, :]
            if e is not None:
                Xs = Xs + e * sd[None, :]
            preds.append(b0 + Xs @ b)
        return np.array(preds)  # copies x n

    B = o["numSimulations"]
    sub = min(B, 250)
    total = study(B, o["shiftSD"], o["multiplicativeSD"], o["baselineOffsetSD"], o["baselineSlopeSD"], noise)
    comps = {"noiseSD": np.zeros(n), "shiftSD": np.zeros(n), "baselineSD": np.zeros(n), "multiplicativeSD": np.zeros(n)}
    zero = np.zeros(p)
    if np.any(noise > 0):
        comps["noiseSD"] = study(sub, 0, 0, 0, 0, noise).std(axis=0, ddof=1)
    if o["shiftSD"] > 0:
        comps["shiftSD"] = study(sub, o["shiftSD"], 0, 0, 0, zero).std(axis=0, ddof=1)
    if o["baselineOffsetSD"] > 0 or o["baselineSlopeSD"] > 0:
        comps["baselineSD"] = study(sub, 0, 0, o["baselineOffsetSD"], o["baselineSlopeSD"], zero).std(axis=0, ddof=1)
    if o["multiplicativeSD"] > 0:
        comps["multiplicativeSD"] = study(sub, 0, o["multiplicativeSD"], 0, 0, zero).std(axis=0, ddof=1)
    lo_p = (1 - o["confidence"]) / 2
    nominal = b0 + X @ b
    mean = total.mean(axis=0)
    sd = total.std(axis=0, ddof=1)
    rms = lambda v: float(np.sqrt(np.mean(v ** 2)))
    return {"nominal": nominal, "mean": mean, "sd": sd, "bias": mean - nominal,
            "lower": np.quantile(total, lo_p, axis=0, method="linear"),
            "upper": np.quantile(total, 1 - lo_p, axis=0, method="linear"), "components": comps,
            "summary": {"totalAnalyticalRMSD": rms(sd), "noiseRMSD": rms(comps["noiseSD"]), "shiftRMSD": rms(comps["shiftSD"]),
                        "baselineRMSD": rms(comps["baselineSD"]), "multiplicativeRMSD": rms(comps["multiplicativeSD"]),
                        "meanAbsBias": float(np.mean(np.abs(mean - nominal)))}}


def propagation_cases():
    B, b0 = pls_coefficients(X_CAL, Y_CAL, 4)
    base = {"noiseSD": [0.001], "shiftSD": 0.5, "baselineOffsetSD": 0.002, "baselineSlopeSD": 0.001, "multiplicativeSD": 0.002,
            "numSimulations": 100, "confidence": 0.95, "seed": 2300, "maxBatchRows": 64}
    cases = [{"name": "beer test set, 4-LV PLS, every perturbation", "X": X_TEST, "axis": AXIS, "coefficients": B, "intercept": b0,
              "options": base}]
    mc = PATWORKS["propagation"]["decomposes"]
    Xm = np.array(mc["X"], dtype=float)
    ym = np.array(mc["y"], dtype=float)
    Bm, b0m = pls_coefficients(Xm, ym, 2)
    axis = np.array(mc["axis"], dtype=float)
    noise = 0.01 * (1 + 0.5 * np.sin(np.arange(Xm.shape[1]) / 7))
    cases.append({"name": "MonteCarloSuite design, per-channel noise, 2-LV PLS", "X": Xm[:6], "axis": axis, "coefficients": Bm, "intercept": b0m,
                  "options": {"noiseSD": noise, "shiftSD": 1.2, "baselineOffsetSD": 0.05, "baselineSlopeSD": 0.0, "multiplicativeSD": 0.0,
                              "numSimulations": 300, "confidence": 0.9, "seed": 101, "maxBatchRows": 4096}})
    for c in cases:
        c["expected"] = propagate(np.asarray(c["X"], dtype=float), np.asarray(c["axis"], dtype=float), np.asarray(c["coefficients"]),
                                  c["intercept"], c["options"])
    return cases


def main():
    out = {"_source": f"tools/make_precision_reference.py (NumPy {np.__version__}, SciPy {scipy.__version__}, ikpls {ikpls.__version__})",
           "precision": precision_cases(), "propagation": propagation_cases()}
    target = ROOT / "crates/patworks-core/tests/fixtures/precision_reference.json"
    target.write_text(json.dumps(enc(out)) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

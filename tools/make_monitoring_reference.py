#!/usr/bin/env python3
"""Independent references for process monitoring (BatchMonitor, ResidualControlChart,
kalmanFilter, kalmanModel, alignMeasurements), on synthetic process data.

    python3 -I tools/make_monitoring_reference.py

Written from the semantics stated in PATworks' help text and the literature,
not from the port's Rust, with NumPy and SciPy:

- Batch MSPC (Nomikos & MacGregor 1994/1995, Technometrics 37, 41-59):
  batch trajectories unfolded batch-wise (one row per batch, J variables x
  K times), every column autoscaled on the calibration batches, PCA by
  numpy.linalg.svd, Q (squared residual) and Hotelling T² (n - 1 score
  variances). PATworks' BatchMonitor takes empirical limits: the
  ceil(c (n + 1))-th smallest of the leave-one-out distances (each row
  scored by a standardisation and PCA fitted without it), or the
  ceil(c n)-th smallest in-sample one. The Nomikos-MacGregor parametric
  limits (Beta for calibration T², F for a new batch, Box's g chi²_h for Q,
  from scipy.stats) are written alongside, for context only.
- Population stability index on per-variable bins at the linear-interpolation
  quantiles k/B of the calibration values (positions computed exactly with
  fractions), counts smoothed by a pseudo-count (PATworks' rule), and the
  standardised mean shift.
- A spectral run monitored spectrum by spectrum, with MSC (reference = mean
  of the training rows, refitted in every held-out fit) before the monitor.
- EWMA with the exact start-up variance and the two-sided tabular CUSUM of
  standardised residuals (Montgomery, Introduction to Statistical Quality
  Control, 7th ed., sections 9.1 and 9.2), missing checks pausing a response.
- Kalman filter in the textbook form (Kalman 1960: explicit inverse of the
  innovation covariance and the short update P = (I - K H) P), with the
  discretised continuous-time models obtained by Van Loan's matrix
  exponential (Van Loan 1978, IEEE TAC 23, 395-404; scipy.linalg.expm), not
  from the closed forms.
- Measurement alignment from the rules in alignMeasurements' help text.

Process data: normal batches plus faulty ones (a drift, a step, an increase
of noise), generated deterministically with NumPy's legacy RandomState.

Writes crates/patworks-core/tests/fixtures/monitoring_reference.json (NaN as
null), read by crates/patworks-core/tests/monitoring_reference.rs and
tools/check_monitoring.mjs.
"""
import json
import math
import pathlib
from fractions import Fraction

import numpy as np
import scipy
from scipy import linalg, stats

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "crates/patworks-core/tests/fixtures/monitoring_reference.json"


def clean(value):
    """JSON-ready: arrays to lists, NaN to None."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return None if math.isnan(value) else float(value)
    return value


# ---------------------------------------------------------------- data

def batch_trajectories(rs, count, fault=None):
    """count batches x (J = 3 variables x K = 40 times), variable-major columns.

    Temperature-like ramp, a pressure with a mid-batch peak and a
    concentration that decays; each batch varies in amplitude and in a small
    time shift, plus white noise."""
    K = 40
    t = np.linspace(0.0, 1.0, K)
    rows = []
    for _ in range(count):
        a, b, c = 1 + 0.05 * rs.randn(3)
        shift = 0.03 * rs.randn()
        temp = 60 + 20 * a * (t + shift) + 0.3 * rs.randn(K)
        pres = 2 + b * np.exp(-((t - 0.5 - shift) / 0.15) ** 2) + 0.02 * rs.randn(K)
        conc = 10 * c * np.exp(-3 * (t + shift)) + 0.05 * rs.randn(K)
        if fault == "drift":   # slow fouling: pressure creeps up from time 15
            pres = pres + 0.012 * np.maximum(0, np.arange(K) - 15)
        elif fault == "step":  # a temperature offset from time 25
            temp = temp + 4.0 * (np.arange(K) >= 25)
        elif fault == "noise":  # a failing probe: concentration noise x 4
            conc = conc + 0.3 * rs.randn(K)
        rows.append(np.concatenate([temp, pres, conc]))
    return np.round(np.array(rows), 4)


def spectral_run(rs, count, fault=None, p=40):
    """Spectra of a two-component process with offset and scale scatter."""
    axis = np.linspace(1100, 1500, p)
    band1 = np.exp(-((axis - 1200) / 40) ** 2)
    band2 = np.exp(-((axis - 1380) / 55) ** 2)
    band3 = np.exp(-((axis - 1290) / 25) ** 2)  # a contaminant
    rows = []
    for k in range(count):
        c1 = 1 + 0.1 * rs.randn()
        c2 = 0.6 + 0.08 * rs.randn()
        noise = 0.004
        extra = 0.0
        if fault == "step" and k >= 30:
            extra = 0.15
        if fault == "drift":
            extra = 0.006 * max(0, k - 20)
        if fault == "noise" and k >= 30:
            noise = 0.02
        spectrum = c1 * band1 + c2 * band2 + extra * band3 + noise * rs.randn(p)
        spectrum = (1 + 0.05 * rs.randn()) * spectrum + 0.02 * rs.randn() + 0.3
        rows.append(spectrum)
    return axis, np.round(np.array(rows), 6)


# ------------------------------------------------------------ BatchMonitor

def spacing(x):
    return float(np.spacing(x))


def pca_model(Z, count):
    """PCA of Z (centred again) by SVD: mean, axes (count x p), variances."""
    mean = Z.mean(axis=0)
    _, s, vt = np.linalg.svd(Z - mean, full_matrices=False)
    variances = s[:count] ** 2 / (Z.shape[0] - 1)
    return mean, vt[:count], variances


def distances(model, Z, rows):
    mean, axes, variances = model
    centred = Z - mean
    scores = centred @ axes.T
    q = np.sum((centred - scores @ axes) ** 2, axis=1)
    tolerance = max(rows, len(variances)) * spacing(max(np.max(variances), 1.0))
    defined = bool(np.all(np.isfinite(variances) & (variances > tolerance)))
    t2 = np.sum(scores ** 2 / variances, axis=1) if defined else np.full(len(Z), np.nan)
    return q, t2, defined


def autoscale(X):
    mean = X.mean(axis=0)
    sd = X.std(axis=0, ddof=1)
    sd[sd == 0] = 1.0
    return mean, sd


def msc_fit(X):
    return X.mean(axis=0)


def msc_apply(X, reference):
    design = np.column_stack([np.ones_like(reference), reference])
    coef, *_ = np.linalg.lstsq(design, X.T, rcond=None)
    return (X - coef[0][:, None]) / coef[1][:, None]


def quantile_edges(values, bins):
    v = np.sort(values)
    n = len(v)
    if v[0] == v[-1]:
        return [-math.inf, math.inf]
    edges = []
    for k in range(1, bins):
        position = 1 + Fraction((n - 1) * k, bins)  # 1-based, exact
        lower = math.floor(position)
        upper = math.ceil(position)
        frac = float(position - lower)
        edge = v[lower - 1] + frac * (v[upper - 1] - v[lower - 1])
        if v[0] < edge < v[-1]:
            edges.append(edge)
    return [-math.inf] + sorted(set(edges)) + [math.inf]


def counts(values, edges):
    # [e_k, e_k+1): the bin is the number of interior edges at or below x.
    interior = np.array(edges[1:-1])
    index = np.searchsorted(interior, values, side="right")
    return np.bincount(index, minlength=len(edges) - 1)


def psi(reference_counts, batch_counts, n_ref, n_new, pseudo):
    prior = pseudo / n_ref
    r = reference_counts / n_ref + prior
    q = batch_counts / n_new + prior
    r, q = r / r.max(), q / q.max()
    r, q = r / r.sum(), q / q.sum()
    return max(0.0, float(np.sum((q - r) * np.log(q / r))))


def batch_monitor(Xcal, batches, components=3, confidence=0.99, method="crossvalidated",
                  bins=10, pseudo=0.5, psi_threshold=0.2, shift_threshold=3.0, msc=False,
                  prefixes=()):
    n, p = Xcal.shape
    prep = (lambda A, ref: msc_apply(A, ref)) if msc else (lambda A, ref: A)
    reference = msc_fit(Xcal) if msc else None
    X = prep(Xcal, reference)
    mean, sd = autoscale(X)
    Z = (X - mean) / sd
    count = min(components, n - 1, p)
    model = pca_model(Z, count)
    cal_q, cal_t2, defined = distances(model, Z, n)
    if method == "crossvalidated" and count > n - 2:
        method = "fallback"
    if method == "crossvalidated":
        folds = np.arange(n) if n <= 200 else np.arange(n) % 20
        lim_q = np.zeros(n)
        lim_t2 = np.zeros(n)
        for fold in np.unique(folds):
            out = folds == fold
            train, test = Xcal[~out], Xcal[out]
            if msc:
                ref = msc_fit(train)
                train, test = msc_apply(train, ref), msc_apply(test, ref)
            m, s = autoscale(train)
            fold_model = pca_model((train - m) / s, min(count, train.shape[1]))
            q, t2, d = distances(fold_model, (test - m) / s, train.shape[0])
            lim_q[out] = q
            lim_t2[out] = t2 if (d or not defined) else np.nan
        position = min(n, math.ceil(confidence * (n + 1)))
        threshold = "empirical-crossvalidated"
    else:
        lim_q, lim_t2 = cal_q, cal_t2
        position = max(1, math.ceil(confidence * n))
        threshold = "empirical-calibration" + (" (cross-validation fallback)" if method == "fallback" else "")
    q_limit = float(np.sort(lim_q)[position - 1])
    if not defined:
        t2_limit = math.nan
    elif np.all(np.isfinite(lim_t2)):
        t2_limit = float(np.sort(lim_t2)[position - 1])
    else:
        valid = lim_t2[np.isfinite(lim_t2)]
        m = len(valid)
        t2_limit = float(np.sort(valid)[min(m, math.ceil(confidence * (m + 1))) - 1])
        threshold += f" (T2 limit from {m} of {n} held-out rows)"
    edges = [quantile_edges(X[:, j], bins) for j in range(p)]
    ref_counts = [counts(X[:, j], edges[j]) for j in range(p)]
    out = {
        "options": {"numComponents": components, "confidence": confidence,
                    "limitMethod": "resubstitution" if method == "resubstitution" else "crossvalidated",
                    "numBins": bins, "pseudoCount": pseudo, "psiThreshold": psi_threshold,
                    "meanShiftThreshold": shift_threshold, "msc": msc},
        "components": count,
        "referenceMean": mean, "referenceScale": sd,
        "calibrationQ": cal_q, "calibrationT2": cal_t2,
        "limitQ": lim_q, "limitT2": lim_t2, "qLimit": q_limit, "t2Limit": t2_limit,
        "definedT2": defined, "thresholdMethod": threshold,
        # Interior edges (the outer ones are -Inf and Inf).
        "binEdges": [e[1:-1] for e in edges], "referenceBinCounts": ref_counts,
        "batches": {},
    }
    # Nomikos-MacGregor parametric limits (context only, not PATworks').
    A = count
    g_q = cal_q.var(ddof=1) / (2 * cal_q.mean())
    h_q = 2 * cal_q.mean() ** 2 / cal_q.var(ddof=1)
    out["nomikosMacGregor"] = {
        "t2CalibrationLimit": (n - 1) ** 2 / n * stats.beta.ppf(confidence, A / 2, (n - A - 1) / 2),
        "t2NewLimit": A * (n ** 2 - 1) / (n * (n - A)) * stats.f.ppf(confidence, A, n - A),
        "qBoxLimit": g_q * stats.chi2.ppf(confidence, h_q),
    }
    for name, B in batches.items():
        Bp = prep(B, reference)
        Zb = (Bp - mean) / sd
        q, t2, _ = distances(model, Zb, n)
        bc = [counts(Bp[:, j], edges[j]) for j in range(p)]
        psis = np.array([psi(ref_counts[j], bc[j], n, len(B), pseudo) for j in range(p)])
        shift = (Bp.mean(axis=0) - mean) / sd
        out["batches"][name] = {
            "q": q, "t2": t2, "qExceeded": q > q_limit, "t2Exceeded": t2 > t2_limit,
            "psi": psis, "psiFlag": bool(np.any(psis > psi_threshold)),
            "standardizedMeanShift": shift, "meanShiftFlag": bool(np.any(np.abs(shift) > shift_threshold)),
            "batchBinCounts": bc,
        }
        if prefixes:
            # PSI and shift of the first k rows (the streaming view).
            rows = []
            for k in prefixes:
                bk = [counts(Bp[:k, j], edges[j]) for j in range(p)]
                rows.append({"rows": k,
                             "psi": [psi(ref_counts[j], bk[j], n, k, pseudo) for j in range(p)],
                             "standardizedMeanShift": (Bp[:k].mean(axis=0) - mean) / sd})
            out["batches"][name]["prefixes"] = rows
    return out


# ------------------------------------------------------------- control chart

def control_chart(reference, residuals, lam=0.2, L=3.0, k=0.5, h=5.0, target=None):
    reference = np.asarray(reference, float)
    mu = np.nanmean(reference, axis=0)
    sigma = np.nanstd(reference, axis=0, ddof=1)
    centre = mu if target is None else np.broadcast_to(np.asarray(target, float), mu.shape)
    n, p = residuals.shape
    out = {key: np.full((n, p), np.nan) for key in
           ["ewma", "lower", "upper", "cusumPositive", "cusumNegative"]}
    out["ewmaAlarm"] = np.zeros((n, p), bool)
    out["cusumAlarm"] = np.zeros((n, p), bool)
    out["validCount"] = np.zeros((n, p), int)
    for j in range(p):
        z_s = 0.0
        steps = 0  # charted residuals: the EWMA variance is lam/(2-lam) (1-(1-lam)^(2 steps))
        cp = cn = 0.0
        for i in range(n):
            r = residuals[i, j]
            if not np.isnan(r):
                z = (r - centre[j]) / sigma[j]
                z_s = lam * z + (1 - lam) * z_s
                steps += 1
                var = lam / (2 - lam) * (1 - (1 - lam) ** (2 * steps))
                width = L * math.sqrt(var)
                cp = max(0.0, cp + z - k)
                cn = min(0.0, cn + z + k)
                out["ewma"][i, j] = centre[j] + sigma[j] * z_s
                out["lower"][i, j] = centre[j] - sigma[j] * width
                out["upper"][i, j] = centre[j] + sigma[j] * width
                out["ewmaAlarm"][i, j] = abs(z_s) > width
                out["cusumPositive"][i, j] = cp
                out["cusumNegative"][i, j] = cn
                out["cusumAlarm"][i, j] = cp > h or cn < -h
            out["validCount"][i, j] = steps
    out.update({"target": centre, "referenceScale": sigma,
                "options": {"lambda": lam, "limitMultiplier": L, "allowance": k,
                            "decisionInterval": h, "target": None if target is None else target}})
    return out


# ------------------------------------------------------------------- Kalman

def van_loan(A, G, q, dt):
    """F and Q of dx = A x dt + G dw (white noise of spectral density q)."""
    n = A.shape[0]
    M = np.zeros((2 * n, 2 * n))
    M[:n, :n] = -A
    M[:n, n:] = q * G @ G.T
    M[n:, n:] = A.T
    E = linalg.expm(M * dt)
    F = E[n:, n:].T
    Q = F @ E[:n, n:]
    return F, (Q + Q.T) / 2


def kalman(Z, model, H, R, x0, P0, times=None, t0=None):
    """Textbook filter; model(dt) -> (F, Q)."""
    n, m = len(x0), H.shape[0]
    x, P = np.array(x0, float), np.array(P0, float)
    keys = ["priorState", "priorCovariance", "state", "covariance", "innovation",
            "innovationCovariance", "gain", "updated"]
    out = {key: [] for key in keys}
    previous = t0
    for k, z in enumerate(Z):
        dt = None if times is None else times[k] - previous
        if times is not None:
            previous = times[k]
        F, Q = model(dt)
        x = F @ x
        P = F @ P @ F.T + Q
        out["priorState"].append(x.copy())
        out["priorCovariance"].append(P.copy())
        obs = ~np.isnan(z)
        e = np.full(m, np.nan)
        S = np.full((m, m), np.nan)
        K = np.zeros((n, m))
        if obs.any():
            Ho, Ro = H[obs], R[np.ix_(obs, obs)]
            eo = z[obs] - Ho @ x
            So = Ho @ P @ Ho.T + Ro
            Ko = P @ Ho.T @ np.linalg.inv(So)
            x = x + Ko @ eo
            P = (np.eye(n) - Ko @ Ho) @ P
            e[obs] = eo
            S[np.ix_(obs, obs)] = So
            K[:, obs] = Ko
        out["state"].append(x.copy())
        out["covariance"].append(P.copy())
        out["innovation"].append(e)
        out["innovationCovariance"].append(S)
        out["gain"].append(K)
        out["updated"].append(bool(obs.any()))
    out["finalState"] = x
    out["finalCovariance"] = P
    return out


# ---------------------------------------------------------------- alignment

def align(scans, samples, window, lag=0.0, aggregation="mean", min_scans=1,
          min_coverage=0.0, causal=False, prediction_times=None, values=None):
    """alignMeasurements' rules, on numeric times. scans/samples: dicts of lists."""
    exposure = "start" in scans
    sruns, sids, st = scans["run"], scans["id"], np.array(scans["time"], float)
    start = np.array(scans["start"], float) if exposure else st
    end = np.array(scans["end"], float) if exposure else st
    excluded = np.array(scans.get("excluded", [False] * len(st)))
    result = {"correctedTime": [], "windowStart": [], "windowEnd": [], "numScans": [],
              "coverage": [], "adequate": [], "status": [], "reason": [], "weights": [],
              "averaged": [], "lastEnd": []}
    by_run = {}
    for k, r in enumerate(sruns):
        by_run.setdefault(r, []).append(k)
    for i, (run, t) in enumerate(zip(samples["run"], samples["time"])):
        centre = t - lag
        a, b = centre - window / 2, centre + window / 2
        result["correctedTime"].append(centre)
        result["windowStart"].append(a)
        result["windowEnd"].append(b)
        cov, n, status, reason, ok, last = math.nan, 0, "unmatched", "", False, math.nan
        avg = [math.nan] * (0 if values is None else len(values[0]))
        weights = []
        if t is None or (isinstance(t, float) and math.isnan(t)):
            reason = "missing sample time"
        elif run not in by_run:
            reason = "run has no scans"
        else:
            rows = by_run[run]
            first, final = min(start[k] for k in rows), max(end[k] for k in rows)
            if exposure:
                cand = [(k, min(end[k], b) - max(start[k], a)) for k in rows]
                cand = [(k, o) for k, o in cand if o > 0]
            else:
                cand = [(k, math.nan) for k in rows if a <= st[k] < b]
            cand.sort(key=lambda c: st[c[0]])
            use = [(k, o) for k, o in cand if not excluded[k]]
            n = len(use)
            if exposure:
                pieces = sorted((max(start[k], a), min(end[k], b)) for k, _ in use)
                covered, lo, hi = 0.0, None, None
                for x0, x1 in pieces:
                    if lo is None:
                        lo, hi = x0, x1
                    elif x0 > hi:
                        covered += hi - lo
                        lo, hi = x0, x1
                    else:
                        hi = max(hi, x1)
                if lo is not None:
                    covered += hi - lo
                cov = covered / window
            if n == 0:
                if cand:
                    reason = "only excluded scans in window"
                elif b <= first:
                    reason = "window before the run's scans"
                elif a > final or (exposure and a >= final):
                    reason = "window after the run's scans"
                else:
                    reason = "no scans in window (gap)"
            else:
                total = sum(o for _, o in use)
                weights = [(k, (o / total) if aggregation == "overlap" else 1 / n) for k, o in use]
                problems = []
                if n < min_scans:
                    problems.append("fewer scans than MinScans")
                if exposure and cov < min_coverage:
                    problems.append("coverage below MinCoverage")
                if a < first or b > final:
                    problems.append("window extends beyond the run's scans")
                ok = not problems
                status = "matched" if ok else "inadequate support"
                reason = "; ".join(problems)
                last = max(end[k] for k, _ in use)
                if values is not None:
                    avg = list(sum(w * np.array(values[k], float) for k, w in weights))
        result["numScans"].append(n)
        result["coverage"].append(cov)
        result["adequate"].append(ok)
        result["status"].append(status)
        result["reason"].append(reason)
        result["weights"].append([[k, w] for k, w in weights])
        result["averaged"].append(avg)
        result["lastEnd"].append(last)
    if causal:
        usable, update = [], []
        roles = samples.get("role", ["calibration"] * len(samples["time"]))
        for i in range(len(samples["time"])):
            u = math.nan
            if result["status"][i] == "unmatched":
                s = "unmatched"
            elif not result["adequate"][i]:
                s = "inadequate support"
            elif roles[i] == "evaluation":
                s = "evaluation only"
            elif samples["available"][i] is None or math.isnan(samples["available"][i]):
                s = "unknown availability"
            else:
                u = max(samples["available"][i], result["lastEnd"][i])
                s = "usable"
            usable.append(u)
            update.append(s)
        if prediction_times is None:
            order = sorted(range(len(st)), key=lambda k: (sruns[k], st[k]))
            prediction_times = [(sruns[k], st[k], sids[k]) for k in order]
        else:
            prediction_times = [(r, t, None) for r, t in prediction_times]
        avail = []
        for run, t, scan in prediction_times:
            def eligible(i):
                ts = samples["time"][i]
                return (roles[i] == "calibration" and ts is not None and not math.isnan(ts)
                        and samples["run"][i] == run)
            ready = [i for i in range(len(usable)) if eligible(i) and usable[i] < t]
            wait = [i for i in range(len(usable)) if eligible(i) and samples["time"][i] <= t
                    and not usable[i] < t and update[i] not in ("unmatched", "inadequate support")]
            key = lambda i: (samples["time"][i], samples["id"][i])
            ready.sort(key=key)
            wait.sort(key=key)
            latest = ready[-1] if ready else None
            value = samples.get("value")
            avail.append({"run": run, "scanId": scan, "time": t,
                          "available": [samples["id"][i] for i in ready],
                          "pending": [samples["id"][i] for i in wait],
                          "latest": None if latest is None else samples["id"][latest],
                          "latestValue": math.nan if latest is None or value is None else value[latest]})
        result["usableFrom"] = usable
        result["updateStatus"] = update
        result["availability"] = avail
    del result["lastEnd"]
    return result


# ---------------------------------------------------------------- cases

def main():
    rs = np.random.RandomState(20261217)
    out = {"_comment": "Written by tools/make_monitoring_reference.py; see its docstring.",
           "versions": {"numpy": np.__version__, "scipy": scipy.__version__}}

    # Batch MSPC on unfolded trajectories.
    cal = batch_trajectories(rs, 30)
    tests = {"normal": batch_trajectories(rs, 4), "drift": batch_trajectories(rs, 3, "drift"),
             "step": batch_trajectories(rs, 3, "step"), "noise": batch_trajectories(rs, 3, "noise")}
    out["batchTrajectories"] = {
        "calibration": cal, "batches": tests,
        "cases": [batch_monitor(cal, tests, 3, 0.95),
                  batch_monitor(cal, tests, 3, 0.99, "resubstitution"),
                  batch_monitor(cal, tests, 5, 0.9, bins=6, pseudo=1.0)],
    }

    # A spectral process monitored spectrum by spectrum, with MSC.
    axis, scal = spectral_run(rs, 40)
    runs = {name: spectral_run(rs, 60, None if name == "normal" else name)[1]
            for name in ["normal", "drift", "step", "noise"]}
    spectral = batch_monitor(scal, runs, 2, 0.95, msc=True, prefixes=(1, 10, 30, 45, 60))
    out["spectralRun"] = {"axis": axis, "calibration": scal, "runs": runs, "case": spectral}

    # Residual control charts: two responses; a drift in the first from check
    # 30, a step of one SD in the second at check 40 and more noise from 60.
    ref = 0.1 * rs.randn(30, 2)
    ref[[4, 17], 1] = np.nan
    new = 0.1 * rs.randn(80, 2)
    new[30:, 0] += 0.004 * np.arange(50)
    new[40:, 1] += 0.1
    new[60:, 1] += 0.25 * rs.randn(20)
    ref, new = np.round(ref, 6), np.round(new, 6)
    new[[12, 13, 50], 0] = np.nan
    new[[25, 70], 1] = np.nan
    out["controlChart"] = {
        "reference": ref, "residuals": new,
        "cases": [control_chart(ref, new),
                  control_chart(ref, new, lam=0.1, L=2.7, k=0.5, h=4.0, target=0.0),
                  control_chart(ref, new, lam=1.0, L=3.0, k=0.25, h=3.0, target=[0.01, -0.02])],
    }

    # Kalman filters.
    T = 60
    k = np.arange(1, T + 1)
    F = np.array([[0.999, 0.05, 0.0], [0.0, 0.98, 0.1], [0.0, 0.0, 0.9]])
    H = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 1.0]])
    Q = np.diag([1e-4, 1e-3, 1e-2])
    R = np.array([[0.04, 0.01], [0.01, 0.09]])
    Z = np.column_stack([np.sin(k / 9) + 0.2 * rs.randn(T), np.cos(k / 5) + 0.3 * rs.randn(T)])
    Z = np.round(Z, 6)
    Z[[7, 33], :] = np.nan
    Z[[15, 40, 41], 0] = np.nan
    Z[[22], 1] = np.nan
    fixed = kalman(Z, lambda dt: (F, Q), H, R, [0.0, 0.0, 0.0], np.eye(3))
    fixed.update({"Z": Z, "F": F, "H": H, "Q": Q, "R": R, "x0": [0.0, 0.0, 0.0], "P0": np.eye(3)})

    # A predicted concentration with a step at 40 s, irregular times and gaps.
    steps = 0.5 + 1.5 * rs.rand(50)
    steps[[20, 35]] = [6.0, 9.0]
    times = 2.0 + np.cumsum(steps)
    truth = 5.0 + 1.0 * (times > 40)
    zc = truth + 0.15 * rs.randn(50)
    zc = np.round(zc, 6)
    zc[[5, 6, 30]] = np.nan
    rw = lambda dt, q=0.01: van_loan(np.zeros((1, 1)), np.ones((1, 1)), q, dt)
    walk = kalman(zc[:, None], rw, np.ones((1, 1)), np.array([[0.0225]]), [5.0], np.array([[1.0]]),
                  times, 2.0)
    walk.update({"Z": zc[:, None], "times": times, "initialTime": 2.0, "q": 0.01,
                 "H": [[1.0]], "R": [[0.0225]], "x0": [5.0], "P0": [[1.0]],
                 "model": "randomWalk", "vanLoanQ": [rw(dt)[1] for dt in (0.5, 6.0)]})
    cvA = np.array([[0.0, 1.0], [0.0, 0.0]])
    cvG = np.array([[0.0], [1.0]])
    cvm = lambda dt, q=0.002: van_loan(cvA, cvG, q, dt)
    Hc = np.array([[1.0, 0.0]])
    level = 1.0 + 0.08 * (times - 2) + 0.1 * rs.randn(50)
    level = np.round(level, 6)
    level[[11, 12]] = np.nan
    velocity = kalman(level[:, None], cvm, Hc, np.array([[0.01]]), [1.0, 0.0], np.diag([1.0, 0.1]),
                      times, 2.0)
    velocity.update({"Z": level[:, None], "times": times, "initialTime": 2.0, "q": 0.002,
                     "H": Hc, "R": [[0.01]], "x0": [1.0, 0.0], "P0": np.diag([1.0, 0.1]),
                     "model": "constantVelocity",
                     "vanLoan": [{"dt": dt, "F": cvm(dt)[0], "Q": cvm(dt)[1]} for dt in (0.25, 1.5, 9.0)]})
    out["kalman"] = {"fixed": fixed, "randomWalk": walk, "constantVelocity": velocity}

    # Alignment: two runs, point scans (one excluded) and exposure scans.
    t1 = np.round(np.cumsum(0.5 + rs.rand(80)), 3)
    t2 = np.round(5 + np.cumsum(0.8 + 0.6 * rs.rand(60)), 3)
    scans = {"run": ["A"] * 80 + ["B"] * 60, "id": [f"A{k}" for k in range(80)] + [f"B{k}" for k in range(60)],
             "time": list(t1) + list(t2), "excluded": [k == 30 for k in range(140)]}
    values = np.column_stack([np.sin(np.arange(140) / 7), np.arange(140) / 10.0])
    samples = {"run": ["A", "A", "A", "A", "A", "B", "B", "B", "C", "A"],
               "id": ["a1", "a2", "a3", "a4", "a5", "b1", "b2", "b3", "c1", "a6"],
               "time": [20.0, 35.0, 50.0, 3.0, 200.0, 40.0, 60.0, 30.0, 10.0, math.nan],
               "available": [40.0, math.nan, 52.0, 30.0, 210.0, 41.0, 80.0, 31.0, 11.0, math.nan],
               "role": ["calibration", "calibration", "evaluation", "calibration", "calibration",
                        "calibration", "calibration", "calibration", "calibration", "calibration"],
               "value": [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0]}
    when = [("A", 25.0), ("A", 40.0), ("A", 40.5), ("A", 60.0), ("B", 50.0), ("B", 90.0), ("C", 5.0)]
    points = align(scans, samples, 4.0, lag=2.5, min_scans=3, causal=True, prediction_times=when,
                   values=values)
    every = align(scans, samples, 4.0, lag=2.5, min_scans=3, causal=True, values=values)
    start = np.round(np.arange(0, 120, 3.0) + 0.4 * rs.rand(40), 3)
    length = np.round(1 + 2.5 * rs.rand(40), 3)
    exp_scans = {"run": ["E"] * 40, "id": [f"E{k}" for k in range(40)], "time": list(start + length),
                 "start": list(start), "end": list(start + length)}
    exp_samples = {"run": ["E"] * 5, "id": ["e1", "e2", "e3", "e4", "e5"],
                   "time": [20.0, 47.5, 80.0, 118.0, 1.0],
                   "available": [30.0, 49.0, 81.0, 119.0, 2.0], "value": [1.0, 2.0, 3.0, 4.0, 5.0]}
    exp_values = np.arange(40.0)[:, None]
    overlap = align(exp_scans, exp_samples, 8.0, lag=-3.0, aggregation="overlap", min_coverage=0.5,
                    min_scans=2, causal=True, values=exp_values)
    mean = align(exp_scans, exp_samples, 8.0, lag=-3.0, min_scans=2, values=exp_values)
    out["alignment"] = {
        "points": {"scans": scans, "samples": samples, "values": values, "window": 4.0, "lag": 2.5,
                   "minScans": 3, "predictionTimes": [list(w) for w in when],
                   "withTimes": points, "everyScan": every},
        "exposures": {"scans": exp_scans, "samples": exp_samples, "values": exp_values, "window": 8.0,
                      "lag": -3.0, "minScans": 2, "minCoverage": 0.5,
                      "overlap": overlap, "mean": mean},
    }

    for case in out["batchTrajectories"]["cases"][1:]:
        del case["binEdges"], case["referenceBinCounts"]
    OUT.write_text(json.dumps(clean(out), separators=(",", ":")) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes)")
    for case in out["batchTrajectories"]["cases"]:
        flags = {k: (int(v["qExceeded"].sum()), int(v["t2Exceeded"].sum()), bool(v["psiFlag"]),
                     bool(v["meanShiftFlag"])) for k, v in case["batches"].items()}
        print("batches", case["thresholdMethod"], round(case["qLimit"], 3), round(case["t2Limit"], 3), flags)
    flags = {k: (int(v["qExceeded"].sum()), int(v["t2Exceeded"].sum()), bool(v["psiFlag"]))
             for k, v in spectral["batches"].items()}
    print("spectra", round(spectral["qLimit"], 3), round(spectral["t2Limit"], 3), flags)
    for case in out["controlChart"]["cases"]:
        first = [int(np.argmax(case["cusumAlarm"][:, j])) if case["cusumAlarm"][:, j].any() else None
                 for j in range(2)]
        print("chart first CUSUM alarm per response", first)


if __name__ == "__main__":
    main()

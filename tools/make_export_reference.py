#!/usr/bin/env python3
"""Predictions, T2, Q, leverage and limits of the export cases from the definitions.

    python3 -I tools/make_export_reference.py

An independent NumPy/SciPy implementation that shares no code with the
engine or the generated source: MSC, EMSC and a scaled reference by numpy.linalg.lstsq, polynomial baselines by polyfit, Savitzky-Golay by
scipy.signal.savgol_filter, the gap derivative and the moving mean by
scipy.ndimage.correlate1d, PLS1 by NIPALS with deflation, PCR by the SVD,
leverage from the hat matrix of the centred scores (pinv), limits by
numpy.percentile, and the T2 and Q limits of a new sample from the F quantile
(scipy.stats) and Jackson and Mudholkar's formula on the eigenvalues of the
residual covariance (SVD). It also makes the four probes of PATworks'
limitRuleExample, which the two rules judge differently. Data: crates/patworks-core/tests/fixtures/export_patworks.json
and web/data/beer.json. Writes export_reference.json beside the first.

Tolerance (recorded, used by tools/check_export.mjs): 1e-10 absolute plus
1e-10 relative, PATworks' own for a bundle. The two implementations differ
by rounding of well-conditioned fits (1e-13 or so here); T2 squares scores
divided by their variance and stays well inside it.
"""
import json
import pathlib

import numpy as np
from scipy.ndimage import correlate1d
from scipy.signal import savgol_filter
from scipy.stats import f as f_distribution, norm

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "crates/patworks-core/tests/fixtures"
MODES = {"nearest": "nearest", "mirror": "mirror", "wrap": "wrap", "constant": "constant"}


def array(rows):
    return np.array([[np.nan if v is None else v for v in row] for row in rows], dtype=float)


def fit_step(step, X, axis):
    """(function of new rows, output axis) of one step learned from X."""
    op = step["op"]
    if op == "SNV":
        return (lambda Z: (Z - Z.mean(1, keepdims=True)) / Z.std(1, keepdims=True)), axis
    if op == "MSC":
        reference = np.median(X, axis=0) if step.get("method") == "median" else X.mean(0)
        w = np.array(step.get("weights", np.ones(X.shape[1])))
        design = np.column_stack([reference, np.ones_like(reference)]) * w[:, None]

        def msc(Z):
            slope, offset = np.linalg.lstsq(design, (Z * w).T, rcond=None)[0]
            return (Z - offset[:, None]) / slope[:, None]
        return msc, axis
    if op == "EMSC":
        reference = np.median(X, axis=0) if step.get("method") == "median" else X.mean(0)
        w = np.array(step.get("weights", np.ones(X.shape[1])))
        terms = [np.linspace(-1, 1, X.shape[1]) ** k for k in range(step["order"] + 1)] + [np.array(v) for v in step.get("interferences", [])]
        if "interferentSamples" in step:
            terms += list(np.linalg.svd(np.array(step["interferentSamples"]))[2][:step.get("numInterferentComponents", 1)])
        terms = np.array(terms)

        def emsc(Z):
            c = np.linalg.lstsq(np.vstack([reference, terms]).T * w[:, None], (Z * w).T, rcond=None)[0]
            return (Z - c[1:].T @ terms) / c[0][:, None]
        return emsc, axis
    if op == "PolynomialBaseline":
        t = np.linspace(-1, 1, X.shape[1])
        at = np.array(step.get("indices", range(X.shape[1])))
        return (lambda Z: Z - np.polynomial.polynomial.polyval(t, np.polynomial.polynomial.polyfit(t[at], Z[:, at].T, step["order"]))), axis
    if op == "LinearBaseline":
        ends = [0, X.shape[1] - 1]

        def line(Z):
            out = Z - np.array([np.interp(np.arange(X.shape[1]), ends, z[ends]) for z in Z])
            out[:, ends] = 0
            return out
        return line, axis
    if op == "ConstantBaseline":
        at = (axis >= step["start"]) & (axis <= step["end"]) if step.get("positionUnits") == "axis" else slice(step.get("start", 0), step.get("end", 1) + 1)
        return (lambda Z: Z - Z[:, at].mean(1, keepdims=True)), axis
    if op == "ReferenceBaseline":
        reference = np.array(step["reference"])
        if not step.get("scaleReference"):
            return (lambda Z: Z - reference), axis
        at = slice(step.get("start"), step.get("end"))
        return (lambda Z: Z - np.linalg.lstsq(reference[at][:, None], Z[:, at].T, rcond=None)[0].T * reference), axis
    if op == "SavGol":
        return (lambda Z: savgol_filter(Z, step["window"], step["polyOrder"], deriv=step["derivative"], mode=step["paddingMode"], axis=1)), axis
    if op == "NorrisWilliamsDerivative":
        w, g, d = step["window"], step["gapSize"], step["derivative"]
        difference = np.zeros(g)
        difference[0] = 1 / g
        difference[-1] = -1 / g if d == 1 else 1 / g
        if d == 2:
            difference[(g - 1) // 2] = -2 / g
        kernel = np.convolve(np.ones(w) / w, difference)[::-1]
        return window(kernel, (len(kernel) - 1) // 2, step.get("paddingMode", "nearest")), axis
    if op == "MeanFilter":
        w = step["window"]
        return window(np.ones(w) / w, w // 2, step["paddingMode"]), axis
    if op in ("StandardScaler", "ParetoScaler"):
        sd = X.std(0, ddof=STANDARD_DDOF)
        scale = sd if op == "StandardScaler" else np.sqrt(sd)
        return (lambda Z: (Z - X.mean(0)) / scale), axis
    if op == "FittedImputer":
        fill = (np.nanmean if step["strategy"] == "mean" else np.nanmedian)(X, axis=0)
        return (lambda Z: np.where(np.isnan(Z), fill, Z)), axis
    if op == "RangeSelector":
        keep = np.flatnonzero(np.any([(axis >= a) & (axis <= b) for a, b in step["ranges"]], axis=0))
    elif op == "IndexSelector":
        keep = np.array(step["features"])
    else:
        raise ValueError(op)
    return (lambda Z: Z[:, keep]), axis[keep]


# PATworks' StandardScaler and ParetoScaler use the population SD (std(X, 1, 1)).
STANDARD_DDOF = 0


def window(kernel, left, mode):
    """Correlate rows with `kernel`, `left` weights before the output's column."""
    size = len(kernel)
    right = size - left - 1

    def apply(Z):
        # An odd symmetric support, so that correlate1d is centred.
        full = np.concatenate([np.zeros(max(right - left, 0)), kernel, np.zeros(max(left - right, 0))])
        return correlate1d(Z, full, axis=1, mode=MODES[mode], cval=0.0)
    return apply


def fit_model(step, Z, y):
    """predict, scores and Q functions of the final model."""
    if step["op"] == "mlr":
        mean, ybar = Z.mean(0), y.mean()
        b = np.linalg.lstsq(Z - mean, y - ybar, rcond=None)[0]
        return (lambda N: (N - mean) @ b + ybar), None, None
    A = step["components"]
    if step["op"] == "pls":
        mean, ybar = Z.mean(0), y.mean()
        sx = Z.std(0, ddof=1) if step["scale"] else np.ones(Z.shape[1])
        sy = y.std(ddof=1) if step["scale"] else 1.0
        E, f = (Z - mean) / sx, (y - ybar) / sy
        W, P, q = [], [], []
        for _ in range(A):
            w = E.T @ f
            w /= np.linalg.norm(w)
            t = E @ w
            p = E.T @ t / (t @ t)
            q.append(f @ t / (t @ t))
            E = E - np.outer(t, p)
            W.append(w)
            P.append(p)
        W, P, q = np.array(W).T, np.array(P).T, np.array(q)
        R = W @ np.linalg.inv(P.T @ W)
        b = R @ q
    else:
        centred = step["fitIntercept"]
        mean = Z.mean(0) if centred else np.zeros(Z.shape[1])
        ybar = y.mean() if centred else 0.0
        sx, sy = np.ones(Z.shape[1]), 1.0
        U, s, V = np.linalg.svd(Z - mean, full_matrices=False)
        R = P = V[:A].T
        b = R @ (U[:, :A].T @ (y - ybar) / s[:A])

    def scores(N):
        return (N - mean) / sx @ R

    def residual(N):
        return ((N - mean) / sx - scores(N) @ P.T) * sx
    variance = (scores(Z) ** 2).sum(0) / (len(Z) - 1)
    return (lambda N: (N - mean) / sx @ b * sy + ybar), (lambda N: (scores(N) ** 2 / variance).sum(1), scores, P * sx[:, None]), residual


def parametric_limits(Z, T, residual, confidence=0.95):
    """The limits of a new sample: Hotelling's T2 (Tracy, Young and Mason) and Jackson and Mudholkar's Q."""
    n, a = T.shape
    t2 = a * (n * n - 1) / (n * (n - a)) * f_distribution.ppf(confidence, a, n - a)
    values = np.linalg.svd(residual - residual.mean(0), compute_uv=False) ** 2 / (n - 1)
    values = values[values > 1e-12 * Z.var(0, ddof=1).sum()]
    one, two, three = ((values ** k).sum() for k in (1, 2, 3))
    h = 1 - 2 * one * three / (3 * two ** 2)
    z = norm.ppf(confidence)
    return [float(t2), float(one * (1 + z * h * np.sqrt(2 * two) / one + two * h * (h - 1) / one ** 2) ** (1 / h))]


def evaluate(steps, X, y, axis, probes, domain):
    Z, N, axis = X, probes, np.asarray(axis, dtype=float)
    for step in steps[:-1]:
        apply, axis = fit_step(step, Z, axis)
        Z, N = apply(Z), apply(N)
    predict, latent, residual = fit_model(steps[-1], Z, y)
    out = {"predictions": predict(N).tolist()}
    if domain:
        t2, scores, _ = latent
        T = scores(Z)

        def q(M):
            return (residual(M) ** 2).sum(1)
        centre = T.mean(0)
        H = np.linalg.pinv(T - centre)

        def leverage(M):
            return 1 / len(T) + (((scores(M) - centre) @ H) ** 2).sum(1)
        percentiles = [float(np.percentile(f(Z), 95)) for f in (t2, q, leverage)]
        out["limits"] = {"percentile": percentiles}
        if steps[-1].get("fitIntercept", True):
            out["limits"]["parametric"] = [*parametric_limits(Z, T, residual(Z)), percentiles[2]]
        out["t2"], out["q"], out["leverage"] = (f(N).tolist() for f in (t2, q, leverage))
    return out


def rule_probes(step, X, y):
    """limitRuleExample: only T2 raised, only Q raised (each halfway between its two limits), the mean, far outside."""
    _, (t2, scores, P), residual = fit_model(step, X, y)
    centre = X.mean(0)
    # A loading times a number moves the first score only, a calibration residual Q only.
    inside, outside = P[:, 0], residual(X[:1])[0]
    middle = [(np.percentile(f, 95) + limit) / 2 for f, limit in zip((t2(X), (residual(X) ** 2).sum(1)), parametric_limits(X, scores(X), residual(X)))]
    a, b = np.sqrt(middle[0] / t2((centre + inside)[None])[0]) * inside, np.sqrt(middle[1] / (residual((centre + outside)[None]) ** 2).sum()) * outside
    return centre + np.array([a, b, 0 * a, 10 * a + 10 * b])


def main():
    patworks = json.loads((FIXTURES / "export_patworks.json").read_text(encoding="utf-8"))
    raw = patworks["raw"]
    cases = {}
    for case in raw["cases"]:
        cases[case["name"]] = evaluate(case["steps"], array(raw[case["data"]]), np.array(raw["y"]), raw["axis"],
                                       array(raw[case["probes"]]), case["domain"])
    beer = json.loads((ROOT / "web/data/beer.json").read_text(encoding="utf-8"))
    cases["BeerPLS"] = evaluate(raw["beer"]["steps"], np.array(beer["calibration"]["X"]), np.array(beer["calibration"]["y"], dtype=float),
                                beer["axis"], np.array(beer["test"]["X"]), True)
    # EMSC on the beers: the default, and with everything it can hold. The last
    # is stored with its steps, as the made-up spectra are options of it.
    calibration, axis = np.array(beer["calibration"]["X"]), np.array(beer["axis"])
    bands = [np.exp(-((axis - centre) / 40) ** 2) for centre in (1450, 1930)]
    full = {"op": "EMSC", "order": 1, "method": "median", "interferences": [bands[0].tolist()],
            "interferentSamples": np.outer([1, 2, -1], bands[1]).tolist(), "numInterferentComponents": 1,
            "weights": np.where(axis < 1150, 0, 1 + (axis > 1800)).tolist()}
    for name, step in (("BeerEMSC", {"op": "EMSC", "order": 2}), ("BeerEMSCFull", full)):
        steps = [step, {"op": "pls", "components": 3, "scale": False}]
        cases[name] = {"steps": steps, **evaluate(steps, calibration, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], np.array(beer["test"]["X"]), True)}
    listed = patworks["catalogue"]
    small = {"op": "pls", "components": 2, "scale": False}
    for name, step in listed["steps"].items():
        shift = listed["shift"] if name in listed["shifted"] else 0
        cases[f"Catalogue_{name}"] = evaluate([step, small], array(listed["X"]), np.array(listed["y"]), listed["axis"], array(listed["probes"]) - shift, True)
    steps = [{"op": "PolynomialBaseline", "order": 2}, {"op": "SNV"}, {"op": "pls", "components": 4, "scale": False}]
    cases["BeerDetrend"] = {"steps": steps, **evaluate(steps, calibration, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], np.array(beer["test"]["X"]), True)}
    width = patworks["rawWidth"]
    cases["rawWidth"] = evaluate(
        [{"op": "MSC"}, {"op": "SavGol", "window": 7, "polyOrder": 2, "derivative": 1, "paddingMode": "interp"},
         {"op": "RangeSelector", "ranges": [[900, 909], [920, 930]]}, {"op": "pls", "components": 2, "scale": True}],
        array(width["X"]), np.array(width["y"]), width["axis"], array(width["probes"]), True)
    gapped = patworks["gapped"]
    cases["gapped"] = evaluate(
        [{"op": "FittedImputer", "strategy": "median"}, {"op": "SNV"}, {"op": "pls", "components": 2, "scale": False}],
        array(gapped["gapped"]), np.array(gapped["y"]), list(range(1, 13)), array(gapped["probes"]), True)
    limits = patworks["limits"]
    X, y = array(limits["X"]), np.array(limits["y"])
    for op in ("pls", "pcr"):
        step = {"op": op, "components": 2, "scale": False, "fitIntercept": True}
        probes = rule_probes(step, X, y)
        cases[f"Limits_{op}"] = {"probes": probes.tolist(), **evaluate([step], X, y, list(range(1, 13)), probes, True)}
    train, test = np.array(beer["calibration"]["X"]), np.array(beer["test"]["X"])
    for name, last in (("LimitsBeerPCR", {"op": "pcr", "components": 3, "fitIntercept": True}), ("LimitsBeerPLS", {"op": "pls", "components": 3, "scale": True})):
        cases[name] = evaluate([{"op": "SNV"}, last], train, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], test, True)
    hole = limits["gappedBeer"]
    columns = slice(*hole["columns"])
    train, test = train.copy(), test.copy()
    train[::hole["rowStep"], columns] = test[0, columns] = np.nan
    cases["LimitsGappedPLS"] = evaluate(
        [{"op": "FittedImputer", "strategy": hole["strategy"]}, {"op": "SNV"}, {"op": "pls", "components": hole["components"], "scale": False}],
        train, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], test, True)
    out = {"script": "tools/make_export_reference.py", "absTol": 1e-10, "relTol": 1e-10, "cases": cases}
    path = FIXTURES / "export_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"{path.name}: {len(cases)} cases, {path.stat().st_size} bytes")


main()

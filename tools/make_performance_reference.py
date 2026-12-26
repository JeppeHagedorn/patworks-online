#!/usr/bin/env python3
"""Independent reference for the numbers of pw.assessMethodPerformance, by NumPy and SciPy.

    python3 -I tools/make_performance_reference.py      (a few seconds)

Writes crates/patworks-core/tests/fixtures/performance_reference.json, read by
crates/patworks-core/tests/performance.rs. Nothing here shares code with the
Rust port. It is written from what PATworks' help text says each number is,
and takes another way to it where there is one:

  line        numpy.linalg.lstsq on the references as they are (the port
              centres them and fits the errors)
  intervals   the cluster sandwich as matrices: the sum over the units of
              v v', v = pinv(Z) of the unit's rows times its residuals, times
              the CR1 factor, with scipy.stats.t. The interval of a level's
              bias is the same function with a column of ones
  Deming      the first principal axis (singular value decomposition) after
              scaling the references to the error variance of the results
  lack of fit the F test between two models, the line and a mean per level, by
              their residual sums of squares, with scipy.stats.f
  one report  scipy.stats.t and the sample SD, with the factor sqrt(1 + 1/n)
  signal      numpy.polyfit, numpy.std, numpy.diff

The studies are made by formula: PATworks' demonstration study (reports of
three scans, four laboratories), one with levels and laboratories of unequal
size, missing results and one level of a single report, one with independent
reports, and one that falls instead of rising.
"""
import json
import math
import pathlib

import numpy as np
from scipy import stats

ROOT = pathlib.Path(__file__).resolve().parent.parent
NAN = math.nan


def sandwich(Z, residual, cluster):
    """Cluster-robust covariance of least-squares coefficients (CR1)."""
    n, k = Z.shape
    names = np.unique(cluster)
    m = len(names)
    # inv(Z'Z) Z' is the pseudo-inverse, which does not square the condition of Z.
    P = np.linalg.pinv(Z)
    parts = np.array([P[:, cluster == g] @ residual[cluster == g] for g in names])
    return parts.T @ parts * m / (m - 1) * (n - 1) / (n - k), m


def around(centre, half):
    return [centre - half, centre + half]


def agreement(study):
    x, y = (np.array(study[name], float) for name in ("reference", "result"))
    unit = np.array(study["units"]) if study["units"] else None
    keep = np.isfinite(x) & np.isfinite(y)
    attempted = x[np.isfinite(x)]
    x, y = x[keep], y[keep]
    unit = None if unit is None else unit[keep]
    n, e, levels = len(x), y - x, np.unique(attempted)
    Z = np.column_stack([np.ones(n), x])
    b = np.linalg.lstsq(Z, y, rcond=None)[0]
    residual = y - Z @ b
    out = {"reports": n, "levels": len(np.unique(x)), "bias": e.mean(), "rmse": math.sqrt((e**2).mean()), "slope": b[1], "intercept": b[0]}
    for name in ("slope", "intercept"):
        out[f"{name}Interval"] = [NAN, NAN]
    if unit is not None and len(np.unique(unit)) >= 3:
        C, m = sandwich(Z, residual, unit)
        t = stats.t.ppf((1 + study["confidence"]) / 2, m - 1)
        out["interceptInterval"], out["slopeInterval"] = (around(b[k], t * math.sqrt(C[k, k])) for k in (0, 1))
    out["demingSlope"] = out["demingIntercept"] = NAN
    ratio = study["varianceRatio"]
    if ratio is not None:
        root = math.sqrt(ratio)
        axis = np.linalg.svd(np.column_stack([root * (x - x.mean()), y - y.mean()]), full_matrices=False)[2][0]
        out["demingSlope"] = axis[1] / axis[0] * root
        out["demingIntercept"] = y.mean() - out["demingSlope"] * x.mean()
    out["maxDeparture"] = out["lackOfFitF"] = out["lackOfFitP"] = NAN
    if len(np.unique(x)) == len(levels) >= 3:
        out["maxDeparture"] = max(abs(residual[x == level].mean()) for level in levels)
        if unit is not None and len(np.unique(unit)) == n > len(levels):
            separate = sum(((y[x == level] - y[x == level].mean())**2).sum() for level in levels)
            free, extra = n - len(levels), len(levels) - 2
            f = ((residual @ residual - separate) / extra) / (separate / free)
            out["lackOfFitF"], out["lackOfFitP"] = f, stats.f.sf(f, extra, free)
    rows = []
    for level in levels:
        at = x == level
        error, value, nr = e[at], y[at], int(at.sum())
        row = {"reference": level, "attemptedReports": int((attempted == level).sum()), "reports": nr}
        row["missingPairs"] = row["attemptedReports"] - nr
        row |= {k: NAN for k in ("independentUnits", "bias", "recoveryPercent", "rmse", "sd", "rsdPercent", "fractionWithinLimit", "departure")}
        row |= {"biasInterval": [NAN, NAN], "futureInterval": [NAN, NAN]}
        rows.append(row)
        if nr == 0:
            continue
        row |= {"bias": error.mean(), "rmse": math.sqrt((error**2).mean()), "departure": residual[at].mean()}
        if level != 0:
            row["recoveryPercent"] = 100 * value.mean() / level
        if nr > 1:
            row["sd"] = error.std(ddof=1)
            row["rsdPercent"] = 100 * value.std(ddof=1) / abs(value.mean())
        if study["errorLimit"] is not None:
            row["fractionWithinLimit"] = np.mean(np.abs(error) <= study["errorLimit"])
        if unit is None:
            continue
        m = len(np.unique(unit[at]))
        row["independentUnits"] = m
        if m >= 2:
            C, m = sandwich(np.ones((nr, 1)), error - error.mean(), unit[at])
            row["biasInterval"] = around(error.mean(), stats.t.ppf((1 + study["confidence"]) / 2, m - 1) * math.sqrt(C[0, 0]))
            if m == nr:
                row["futureInterval"] = around(error.mean(), stats.t.ppf((1 + study["coverage"]) / 2, nr - 1) * error.std(ddof=1) * math.sqrt(1 + 1 / nr))
    return out, rows


def study(name, reference, result, units, confidence=.95, coverage=.95, error_limit=None, variance_ratio=None):
    given = {"name": name, "reference": list(reference), "result": list(result), "units": None if units is None else list(units),
             "confidence": confidence, "coverage": coverage, "errorLimit": error_limit, "varianceRatio": variance_ratio}
    summary, levels = agreement(given)
    return given | {"agreement": summary, "levelRows": levels}


def demonstration():
    """demoMethodPerformance: five levels, four laboratories, three days, two preparations; a report is the mean of three scans, whose offsets cancel."""
    curvature = [.36, -.18, -.36, -.18, .36]
    grid = [(level, lab, day, prep) for level in range(5) for lab in range(4) for day in range(3) for prep in range(2)]
    reference = [10.0 + 5 * level for level, *_ in grid]
    result = [r + curvature[level] + .22 * (prep - .5) + .24 * (day - 1) + .3 * (lab - 1.5) for r, (level, lab, day, prep) in zip(reference, grid)]
    return study("the demonstration study", reference, result, [f"L{lab + 1}" for _, lab, *_ in grid], error_limit=.5, variance_ratio=1.0)


def unequal():
    """Levels of 9, 6, 1, 7 and 8 reports in five laboratories that did not all measure every level; two results and one reference are missing."""
    counts = {0.0: 9, 2.5: 6, 4.0: 1, 7.5: 7, 12.0: 8}
    reference = np.repeat(list(counts), list(counts.values()))
    k = np.arange(len(reference))
    units = [f"lab {int(v)}" for v in np.floor(5 * np.abs(np.sin(1.7 * k + .4)))]
    result = .4 + 1.03 * reference - .012 * reference**2 + .3 * np.sin(2.3 * k) + .2 * np.array([laboratory_shift(u) for u in units])
    result[[4, 20]] = NAN
    reference[27] = NAN
    return study("levels and laboratories of unequal size", reference, result, units, confidence=.9, coverage=.99, error_limit=.45, variance_ratio=2.5)


def laboratory_shift(label):
    """A shift per laboratory, by its number."""
    return math.cos(3.1 * int(label[4:]))


def independent():
    """Each report its own unit: the interval of one report and the lack of fit exist. The slope is far below the root of the variance ratio."""
    reference = np.repeat([1.0, 2.0, 4.0, 8.0, 16.0], [3, 5, 4, 3, 4])
    k = np.arange(len(reference))
    result = 2 + .5 * reference + .1 * np.sqrt(reference) + .15 * np.cos(1.9 * k)
    return study("independent reports", reference, result, [f"r{v}" for v in k], coverage=.9, variance_ratio=1.0)


def falling():
    """A result that falls with the reference, at a large offset, with a level that lost its results and no unit."""
    reference = np.repeat([5.0, 6.0, 7.0, 9.0], 3)
    k = np.arange(len(reference))
    result = 1e6 - 2 * reference + .2 * np.sin(k)
    result[3:6] = NAN
    return study("a falling line at a large offset", reference, result, None, variance_ratio=.3)


def signals():
    reference = np.array([1.0, 1, 1, 2, 2, 5, 5, 5, 9, NAN, 3])
    k = np.arange(len(reference))
    signal = .2 + .8 * reference - .02 * reference**2 + .05 * np.sin(3 * k)
    signal[10] = NAN
    blanks = np.array([.21, .18, NAN, .26, .17])
    keep = np.isfinite(reference) & np.isfinite(signal)
    x, y = reference[keep], signal[keep]
    slope, sd = np.polyfit(x, y, 1)[0], np.nanstd(blanks, ddof=1)
    levels = np.unique(x)
    means = np.array([y[x == v].mean() for v in levels])
    return {
        "reference": reference, "signal": signal, "blanks": blanks, "units": ["a", "b", "b", "c", "d"],
        "standards": len(x), "slope": slope, "blankSD": sd, "estimatedDL": 3.3 * sd / abs(slope), "estimatedQL": 10 * sd / abs(slope),
        "levels": levels, "reports": [int((x == v).sum()) for v in levels], "meanSignal": means,
        "signalSD": [y[x == v].std(ddof=1) if (x == v).sum() > 1 else NAN for v in levels], "adjacentSlope": [NAN, *(np.diff(means) / np.diff(levels))],
    }


def plain(value):
    """JSON values; NaN is null."""
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [plain(v) for v in value]
    if isinstance(value, (float, np.floating)):
        return None if math.isnan(value) else float(value)
    return int(value) if isinstance(value, np.integer) else value


def main():
    out = {"_source": "tools/make_performance_reference.py", "agreement": [demonstration(), unequal(), independent(), falling()], "signals": signals()}
    target = ROOT / "crates/patworks-core/tests/fixtures/performance_reference.json"
    target.write_text(json.dumps(plain(out)) + "\n")
    print(f"wrote {target.name} ({target.stat().st_size} bytes)")
    for case in out["agreement"]:
        a = case["agreement"]
        print(f"  {case['name']}: {a['reports']} reports, slope {a['slope']:.6f} {a['slopeInterval']}, lack of fit p {a['lackOfFitP']}")


if __name__ == "__main__":
    main()

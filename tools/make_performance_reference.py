#!/usr/bin/env python3
"""Independent reference for the numbers of pw.assessMethodPerformance, by NumPy and SciPy.

    python3 -I tools/make_performance_reference.py      (a few seconds)

Writes crates/patworks-core/tests/fixtures/performance_reference.json, read by
crates/patworks-core/tests/performance.rs and tools/check_performance.mjs. Nothing here shares code with the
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
  components  every pair of scans of one level written out as an equation,
              scipy.optimize.nnls on all of them (the port groups the scans and
              never lists a pair). What can be estimated: a combination that
              does not raise the rank of the equations
  the whole   the demonstration study scan by scan (tools/check_performance.mjs
              makes the same rows by formula): reports averaged with
              numpy.bincount, the interval of a result from scipy.stats.norm,
              the verdict of every criterion as two questions, is all of the
              interval inside the limits, is any of it, with limits that it
              passes and limits that it fails
  their bounds  where preparations lie far apart, no component comes near 0
              and the refitted variances have a known law: the scan variance
              s2 chi2(f)/f on f = preparations * (scans - 1), and, with as many
              scans per result as were made, the repeatability variance
              v chi2(f)/f on f = preparations - 1 (scipy.stats.chi2)

The studies are made by formula: PATworks' demonstration study (reports of
three scans, four laboratories), one with levels and laboratories of unequal
size, missing results and one level of a single report, one with independent
reports, and one that falls instead of rising; for the precision, the
unbalanced crossed layout of PATworks' MethodPerformanceWorkflowTest, one with
all five factors, two levels and missing IDs, and one without repeated scans.
"""
import json
import math
import pathlib

import numpy as np
from scipy import optimize, stats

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


FACTORS = ("Preparation", "Day", "Analyst", "Instrument", "Lab")
WITHIN = ("Day", "Analyst", "Instrument")


def precision(name, result, level, factors, scans=1):
    """Variance components and scope variances from all pairs of scans of one level."""
    names = [f for f in FACTORS if f in factors]
    columns = [factors[f] for f in names]
    rows = [k for k in range(len(result)) if math.isfinite(result[k]) and level[k] is not None and all(c[k] is not None for c in columns)]
    equations, right = [], []
    for a, i in enumerate(rows):
        for j in rows[a + 1:]:
            if level[i] == level[j]:
                equations.append([1.0] + [float(c[i] != c[j]) for c in columns])
                right.append((result[i] - result[j])**2 / 2)
    A = np.array(equations)
    v = optimize.nnls(A, np.array(right), maxiter=1000)[0]
    varies = {f: len({c[k] for k in rows}) > 1 for f, c in zip(names, columns)}
    rank = np.linalg.matrix_rank(A)
    known = lambda w: np.linalg.matrix_rank(np.vstack([A, w])) == rank
    many = varies.get("Preparation", False)
    enough = {"scan": "Preparation" in names, "repeatability": many, "intermediate": many and any(varies.get(f) for f in WITHIN), "reproducibility": many and varies.get("Lab", False)}
    taken = {"scan": (), "repeatability": ("Preparation",), "intermediate": ("Preparation", *[f for f in WITHIN if varies.get(f)])}
    taken["reproducibility"] = (*taken["intermediate"], "Lab")
    scopes = []
    for scope, needed in enough.items():
        w = np.array([1 / scans] + [float(f in taken[scope]) for f in names])
        scopes.append(float(w @ v) if needed and known(w) else NAN)
    return {
        "name": name, "result": result, "level": level, "factors": {f: factors[f] for f in names}, "scansPerResult": scans, "omitted": len(result) - len(rows),
        "groups": [len(rows)] + [len({c[k] for k in rows}) for c in columns],
        "variance": [float(v[k]) if known(np.eye(len(v))[k]) else NAN for k in range(len(v))], "scopes": scopes,
    }


def unbalanced_crossed():
    """unbalancedCrossedDesignMatchesExplicitPairCalculation: ndgrid(1:3,1:3,1:4,1:2) less every seventh row; results by formula."""
    grid = [(s, p, d, j) for j in range(1, 3) for d in range(1, 5) for p in range(1, 4) for s in range(1, 4)]
    kept = [(k, *row) for k, row in enumerate(grid, 1) if k % 7 != 1]
    result = [10 + math.sin(2.7 * k) + .8 * math.cos(1.3 * k * k) + p - d + 2 * j for k, _, p, d, j in kept]
    return precision("the unbalanced crossed layout", result, ["10"] * len(kept),
                     {"Preparation": [f"{p}-{d}-{j}" for _, _, p, d, j in kept], "Day": [str(d) for *_, d, _ in kept], "Analyst": [str(j) for *_, j in kept]})


def five_factors():
    """Two levels of 14 preparations in three laboratories, each with its own days; analyst and instrument change between the three scans. The day does nothing: its component ends at 0. A missing result and missing IDs."""
    scans = [(p, s) for p in range(28) for s in range(3)]
    lab, day = [p % 3 for p, _ in scans], [(p // 3) % 4 for p, _ in scans]
    analyst = [f"A{int(3 * abs(math.sin(1.1 * p + 2 * s)))}" for p, s in scans]
    instrument = [f"I{int(2 * abs(math.cos(.7 * p + 1.3 * s)))}" for p, s in scans]
    result = [100.0 * (1 + p // 14) + .9 * a + .6 * math.sin(5 * p * p) + .4 * math.cos(2.9 * (3 * p + s)**2) + (.7 if b == "A1" else 0)
              for (p, s), a, b in zip(scans, lab, analyst)]
    preparation, level = [f"P{p}" for p, _ in scans], [f"level {1 + p // 14}" for p, _ in scans]
    result[7], preparation[11], analyst[40], level[21] = NAN, None, None, None
    return precision("five factors, unequal and with gaps", result, level,
                     {"Preparation": preparation, "Day": [f"L{a}D{d}" for a, d in zip(lab, day)], "Analyst": analyst, "Instrument": instrument, "Lab": [f"L{a}" for a in lab]}, scans=3)


def no_repeats():
    """One scan per preparation: the scan and the preparation cannot be told apart, their sum can."""
    result = [5 + math.sin(4 * k) + .5 * (k // 4) for k in range(12)]
    return precision("no repeated scan", result, ["a"] * 12, {"Preparation": [f"p{k}" for k in range(12)], "Day": [f"d{k // 4}" for k in range(12)]})


def far_apart():
    """Ten preparations of three scans: the closed form of the simulated intervals."""
    preparations, scans, share = 10, 3, .95
    result = np.array([50 + 20 * math.sin(2.1 * p) + .6 * math.cos(1.7 * (3 * p + s)**2) for p in range(preparations) for s in range(scans)]).reshape(preparations, scans)
    within, between = result.var(axis=1, ddof=1).mean(), result.mean(axis=1).var(ddof=1)
    bounds = lambda variance, f: [math.sqrt(variance * stats.chi2.ppf(q, f) / f) for q in ((1 - share) / 2, (1 + share) / 2)]
    return {"result": result.ravel(), "preparations": [f"p{p}" for p in range(preparations) for _ in range(scans)], "scansPerResult": scans, "confidence": share,
            "scanVariance": within, "scanInterval": bounds(within, preparations * (scans - 1)), "repeatabilityVariance": between, "repeatabilityInterval": bounds(between, preparations - 1)}


def assessed():
    """demoMethodPerformance as PATworks runs it, blanks, low levels and system checks included: what each criterion rests on, and the verdicts."""
    curvature = [.36, -.18, -.36, -.18, .36]
    grid = [(level, lab, day, prep, scan) for level in range(5) for lab in range(4) for day in range(3) for prep in range(2) for scan in range(3)]
    reference = np.array([10.0 + 5 * level for level, *_ in grid])
    result = reference + np.array([curvature[level] + .16 * (scan - 1) + .22 * (prep - .5) + .24 * (day - 1) + .3 * (lab - 1.5) for level, lab, day, prep, scan in grid])
    preparation = [f"{level}-{lab}-{day}-{prep}" for level, lab, day, prep, _ in grid]
    parts = precision("the demonstration study", result, [str(v) for v in reference], {"Preparation": preparation, "Day": [f"L{lab}D{day}" for _, lab, day, *_ in grid], "Lab": [f"L{lab}" for _, lab, *_ in grid]}, scans=3)
    _, first, number = np.unique(preparation, return_index=True, return_inverse=True)
    means = np.bincount(number, result) / np.bincount(number)
    fit, levels = agreement({"reference": reference[first], "result": means, "units": [f"L{grid[k][1]}" for k in first], "confidence": .95, "coverage": .95, "errorLimit": None, "varianceRatio": None})
    half = stats.norm.isf(.025) * math.sqrt(parts["scopes"][2])
    for row in levels:
        row["projectedInterval"] = around(row["bias"], half)

    def verdict(interval, limits, whole):
        if not np.all(np.isfinite(interval)):
            return "insufficient evidence"
        apart = interval[1] < limits[0] or interval[0] > limits[1]
        inside = not apart and np.array_equal(np.clip(interval, *limits), interval)
        return "within criterion" if inside else "outside criterion" if apart or whole else "insufficient evidence"

    def judge(limits):
        rows = []
        for name, key, whole in (("Bias", "biasInterval", False), ("Individual error", "futureInterval", True), ("Projected error", "projectedInterval", True)):
            if name in limits:
                rows += [(name, row["reference"], row[key], [-limits[name], limits[name]], whole) for row in levels]
        rows += [("Linearity", NAN, [fit["maxDeparture"]] * 2, [0, limits["Linearity"]], False)]
        rows += [(name, NAN, fit[f"{name.lower()}Interval"], limits[name], False) for name in ("Slope", "Intercept") if name in limits]
        table = [{"characteristic": name, "reference": at, "interval": interval, "limits": bounds, "status": verdict(interval, bounds, whole)} for name, at, interval, bounds, whole in rows]
        states = {row["status"] for row in table}
        worst = next((s for s in ("outside criterion", "insufficient evidence") if s in states), None)
        return {"limits": limits, "criteria": table, "conclusion": worst or "within supplied criteria at tested levels"}

    blanks, low = np.array([-.12, .08, -.08, .12]), np.array([-.11, -.06, .06, .11])
    standards = np.concatenate([reference[first], np.ones(4)]), np.concatenate([3 * reference[first], 3 + np.array([-.06, -.03, .03, .06])])
    slope, sd = np.polyfit(*standards, 1)[0], blanks.std(ddof=1)
    return {
        "reports": len(first), "variance": parts["variance"], "scopes": parts["scopes"], "levels": levels, "agreement": fit,
        "slope": slope, "blankSD": sd, "estimatedDL": 3.3 * sd / slope, "estimatedQL": 10 * sd / slope, "lowBias": low.mean(), "lowRMSE": math.sqrt((low**2).mean()),
        "strict": judge({"Projected error": .9, "Bias": .3, "Linearity": .2}), "wide": judge({"Projected error": .9, "Bias": 1.0, "Linearity": .4, "Slope": [.9, 1.1], "Intercept": [-1.0, 1.0]}),
        "unclear": judge({"Projected error": .9, "Bias": .9, "Linearity": .4, "Slope": [.9, 1.1], "Intercept": [-1.0, 1.0]}), "single": judge({"Individual error": 5.0, "Linearity": .4}),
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
    out = {"_source": "tools/make_performance_reference.py", "agreement": [demonstration(), unequal(), independent(), falling()], "signals": signals(),
           "precision": [unbalanced_crossed(), five_factors(), no_repeats()], "bounds": far_apart(), "assessment": assessed()}
    target = ROOT / "crates/patworks-core/tests/fixtures/performance_reference.json"
    target.write_text(json.dumps(plain(out)) + "\n")
    print(f"wrote {target.name} ({target.stat().st_size} bytes)")
    for case in out["agreement"]:
        a = case["agreement"]
        print(f"  {case['name']}: {a['reports']} reports, slope {a['slope']:.6f} {a['slopeInterval']}, lack of fit p {a['lackOfFitP']}")
    whole = out["assessment"]
    print("  the demonstration study as a whole: " + ", ".join(f"{name}: {whole[name]['conclusion']}" for name in ("strict", "wide", "unclear", "single")))
    for case in out["precision"]:
        print(f"  {case['name']}: groups {case['groups']}, variances {case['variance']}, scopes {case['scopes']}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Independent references for the regression metrics and regressionStatistics.

    python3 -I tools/make_metrics_reference.py

Recomputes, from the published definitions and with library routines where
one exists, what PATworks' `patworks.metrics.evaluate` and
`patworks.metrics.regressionStatistics` return (the Rust port follows their
MATLAB source line by line; nothing here does):

- MSE, RMSE, MAE: scikit-learn `mean_squared_error`, `mean_absolute_error`
  (with `sample_weight`); RMSE is the square root of the MSE
- R²: scikit-learn `r2_score`, with PATworks' conventions written out: NaN
  below two (positively weighted) samples, and for a constant reference 1 if
  every prediction is exact and 0 otherwise
- SEP: `numpy.std(ddof=1)`, weighted `numpy.cov(aweights=w)` (the n - 1
  correction with the effective sample size 1/sum(w_i²), w normalised)
- slope and intercept of predicted on reference: `scipy.stats.linregress`,
  weighted `numpy.polyfit(w=sqrt(w))`; Syx the residual SD about that line
  (n - 2, weighted nEff/(nEff - 2))
- RPD: `numpy.std(ddof=1)` of the reference (weighted as SEP) over the RMSE,
  `rpdsep` over the SEP; infinite for a zero denominator, 0 for a constant
  reference predicted with errors, NaN where both are 0 or below two samples
- the "exact" section: the same definitions in rational arithmetic
  (fractions.Fraction) on the doubles as stored, square roots with 60 digits,
  rounded to a double only at the end: extreme units, large offsets,
  shrunk predictions, weights. A second evaluation in NumPy (long double,
  rescaled by powers of two and centred about the first value) must agree
  with it before anything is written
- numeric labels as MATLAB's string() names them: num2str's digit count,
  max(1, floor(log10|x|) + 1) + 4, from the exact decimal value (decimal
  module), written by Python's printf-style %g (round half to even on the
  exact binary value, as C), integers below 1e15 in full
- regressionStatistics: the same quantities per cohort, batch and response
  with pandas, pairs with a NaN skipped, constant reference giving NaN R²;
  whole-batch bootstrap with MATLAB's mt19937ar stream (NumPy RandomState
  with seed 0 mapped to 5489; randi = ceil(imax·rand)) and NumPy's linear
  quantiles; specimen means and pooled within-specimen SD with pandas

Writes crates/patworks-core/tests/fixtures/metrics_reference.json (NaN as
null, infinities as text), read by
crates/patworks-core/tests/metrics_reference.rs, tools/check_wasm.mjs and
tools/check_metrics.mjs.
"""
import json
import math
from decimal import Context, Decimal, localcontext
from fractions import Fraction
import pathlib
import warnings

import numpy as np
import pandas as pd
import scipy
import sklearn
from scipy import stats
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "crates/patworks-core/tests/fixtures/metrics_reference.json"
METRICS = ["mse", "rmse", "mae", "r2", "sep", "slope", "syx", "rpd", "rpdsep"]
TABLE = ["rmse", "mae", "bias", "sep", "syx", "r2", "slope", "intercept", "rpd"]

warnings.simplefilter("ignore")


def clean(value):
    """JSON-ready: NaN as None, numpy scalars as floats."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [clean(v) for v in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        return None if math.isnan(value) else float(value)
    return value


# ------------------------------------------------------------------ evaluate


def ratio(sd, error):
    if math.isnan(error) or math.isnan(sd) or (sd == 0 and error == 0):
        return math.nan
    return math.inf if error == 0 else sd / error


def one_response(t, p, w):
    """Every metric of one response; w None for unweighted."""
    t, p = np.asarray(t, float), np.asarray(p, float)
    r = p - t
    if w is None:
        weights, active = None, np.ones(len(t), bool)
    else:
        weights = np.asarray(w, float)
        active = weights > 0
    ta, pa = t[active], p[active]
    wa = None if weights is None else weights[active] / weights.sum()
    pos = int(active.sum())
    n_eff = len(ta) if wa is None else 1 / np.sum(wa ** 2)
    constant = bool(np.all(ta == ta[0]))
    out = {
        "mse": mean_squared_error(t, p, sample_weight=weights),
        "mae": mean_absolute_error(t, p, sample_weight=weights),
        "bias": np.average(r, weights=weights),
    }
    out["rmse"] = math.sqrt(out["mse"])
    if pos < 2:
        out["r2"] = math.nan
    elif constant:
        out["r2"] = 1.0 if np.all(pa == ta) else 0.0
    else:
        out["r2"] = r2_score(t, p, sample_weight=weights)
    if pos >= 2 and n_eff > 1:
        out["sep"] = float(np.std(r, ddof=1)) if wa is None else math.sqrt(np.cov(r[active], aweights=wa))
    else:
        out["sep"] = math.nan
    if pos >= 2 and not constant:
        if wa is None:
            fit = stats.linregress(ta, pa)
            slope, intercept = fit.slope, fit.intercept
        else:
            slope, intercept = np.polyfit(ta, pa, 1, w=np.sqrt(wa))
        out["slope"] = slope
        resid = pa - (intercept + slope * ta)
        if pos >= 3 and n_eff > 2:
            if wa is None:
                out["syx"] = math.sqrt(np.sum(resid ** 2) / (pos - 2))
            else:
                out["syx"] = math.sqrt(n_eff / (n_eff - 2) * np.sum(wa * resid ** 2))
        else:
            out["syx"] = math.nan
    else:
        out["slope"] = out["syx"] = math.nan
    if pos >= 2 and n_eff > 1:
        sd = 0.0 if constant else float(np.std(t, ddof=1)) if wa is None else math.sqrt(np.cov(ta, aweights=wa))
        out["rpd"], out["rpdsep"] = ratio(sd, out["rmse"]), ratio(sd, out["sep"])
    else:
        out["rpd"] = out["rpdsep"] = math.nan
    return out


# ------------------------------------------------------------------ exact arithmetic


def double(x):
    """The double nearest to a Fraction or Decimal (infinite beyond the range)."""
    try:
        return float(x)
    except OverflowError:
        return math.inf if x > 0 else -math.inf


def root(x):
    """sqrt of a nonnegative Fraction, to 60 digits."""
    with localcontext(Context(prec=60, Emax=999999, Emin=-999999)):
        return (Decimal(x.numerator) / Decimal(x.denominator)).sqrt()


def quotient(a, b):
    with localcontext(Context(prec=60, Emax=999999, Emin=-999999)):
        return double(a / b)


def exact_response(t, p, w):
    """The definitions in rational arithmetic. The errors are the stored
    doubles P - Y (rounded once, as every implementation sees them); the
    line is fitted to P itself."""
    e = [Fraction(float(b) - float(a)) for a, b in zip(t, p)]
    y, q = [Fraction(float(v)) for v in t], [Fraction(float(v)) for v in p]
    w = [Fraction(1)] * len(y) if w is None else [Fraction(float(v)) for v in w]
    total = sum(w)
    w = [v / total for v in w]
    n_eff = 1 / sum(v * v for v in w)
    mean = lambda v: sum(a * b for a, b in zip(w, v))
    my, mq, me = mean(y), mean(q), mean(e)
    syy = mean([(v - my) ** 2 for v in y])
    see = mean([(v - me) ** 2 for v in e])
    mse = mean([v * v for v in e])
    unbiased = n_eff / (n_eff - 1)
    b = mean([(u - my) * (v - mq) for u, v in zip(y, q)]) / syy
    line = mean([(v - mq - b * (u - my)) ** 2 for u, v in zip(y, q)])
    sd = root(syy * unbiased)
    return {
        "mse": double(mse), "rmse": double(root(mse)), "mae": double(mean([abs(v) for v in e])), "bias": double(me),
        "r2": double(1 - mse / syy), "sep": double(root(see * unbiased)), "slope": double(b),
        "intercept": double(mq - b * my), "syx": double(root(line * n_eff / (n_eff - 2))) if n_eff > 2 else math.nan,
        "referenceSD": double(sd), "rpd": quotient(sd, root(mse)), "rpdsep": quotient(sd, root(see * unbiased)),
    }


def numpy_response(t, p, w):
    """The same statistics in long double: each column divided by a power of
    two and centred about its first value, the line always from P."""
    L = np.longdouble
    wn = np.full(len(t), L(1) / len(t)) if w is None else np.asarray(w, L) / np.sum(np.asarray(w, L))
    n_eff = 1 / np.sum(wn ** 2)

    def frame(v):
        v = np.asarray(v, L)
        origin = v[0]
        local = v - origin
        unit = L(2) ** int(np.frexp(np.max(np.abs(local)))[1])
        local = local / unit
        centre = np.sum(wn * local)
        return local - centre, unit, origin + centre * unit

    e = np.asarray(np.asarray(p) - np.asarray(t), L)
    unit = L(2) ** int(np.frexp(np.max(np.abs(e)))[1])
    scaled = e / unit
    square = np.sum(wn * scaled ** 2)
    rmse = np.sqrt(square) * unit
    (dy, uy, my), (dp, up, mp), (de, ue, _) = frame(t), frame(p), frame(e)
    syy = np.sum(wn * dy ** 2)
    b = np.sum(wn * dy * dp) / syy
    sd = np.sqrt(syy * n_eff / (n_eff - 1)) * uy
    sep = np.sqrt(np.sum(wn * de ** 2) * n_eff / (n_eff - 1)) * ue
    slope = b * (up / uy)
    return {
        "mse": rmse ** 2, "rmse": rmse, "mae": np.sum(wn * np.abs(scaled)) * unit, "bias": np.sum(wn * scaled) * unit,
        "r2": 1 - square / syy * (unit / uy) ** 2, "sep": sep, "slope": slope, "intercept": mp - slope * my,
        "syx": np.sqrt(np.sum(wn * (dp - b * dy) ** 2) * n_eff / (n_eff - 2)) * up if n_eff > 2 else math.nan,
        "referenceSD": sd, "rpd": sd / rmse, "rpdsep": sd / sep,
    }


def exact_cases(rng):
    n = 40
    t = np.round(rng.uniform(2, 12, n), 3)
    e = np.round(0.4 * rng.standard_normal(n), 3)
    w = np.round(rng.uniform(0.2, 3, n), 2)
    w[[4, 19]] = 0
    data = {
        "ordinary": (t, t + e),
        "slope 0.7": (t, 0.7 * t + 1.3 + e),
        "units 1e-170": (t * 1e-170, (t + e) * 1e-170),
        "units 1e160": (t * 1e160, (t + e) * 1e160),
        "units 1e-307 (subnormal errors)": (t * 1e-307, (t + e) * 1e-307),
        "units 1e307": (t * 1e306, (t + e) * 1e306),
        "offset 1e6": (t + 1e6, (t + e) + 1e6),
        "offset 1e12": (t + 1e12, (t + e) + 1e12),
        "biased by 1e9": (t, (t + e) + 1e9),
        "biased by 1e9, slope 0.5": (t, (0.5 * t + e) + 1e9),
        "predictions in 1e-9 units": (t, (t + e) * 1e-9),
        "predictions in 1e9 units": (t, (t + e) * 1e9),
        "reversed": (t, 14 - t + e),
        "nearly exact": (t, t * (1 + 1e-11)),
        # Errors of 4e-10 that no line explains: Syx is theirs, far below P's
        # spread, so only a line fitted to the errors resolves it.
        "nearly exact, scattered": (t, t + 1e-9 * e),
    }
    out = []
    worst = 0.0
    for name, (y, p) in data.items():
        for weights in (None, w):
            expected = exact_response(y, p, weights)
            second = numpy_response(y, p, weights)
            for key, value in expected.items():
                other = float(second[key])
                if math.isfinite(value) and value != 0 and abs(value) > 1e-290:
                    # R2, the bias and the intercept may cancel: absolute in
                    # their own units. The residuals of a line fitted to P
                    # resolve to 2^-63 (1e-4 x 1e-15) of P's spread.
                    size = {"r2": max(1.0, abs(value)), "bias": expected["mae"],
                            "syx": max(value, 1e-4 * abs(expected["slope"]) * expected["referenceSD"]),
                            "intercept": max(abs(value), abs(float(np.mean(p))), abs(expected["slope"] * float(np.mean(y))))}
                    difference = abs(other - value) / size.get(key, abs(value))
                    worst = max(worst, difference)
                    assert difference < 1e-15, (name, key, value, other)
            out.append({"name": name + ("" if weights is None else ", weighted"), "truth": y, "prediction": p,
                        "weights": None if weights is None else weights.tolist(), "expected": expected})
    print(f"exact: {len(out)} cases; NumPy long double within {worst:.1e} of the rational values")
    return out


def evaluate_case(name, truth, prediction, weights=None):
    truth = np.asarray(truth, float).reshape(len(truth), -1)
    prediction = np.asarray(prediction, float).reshape(truth.shape)
    per = [one_response(truth[:, j], prediction[:, j], weights) for j in range(truth.shape[1])]
    expected = {m: {"perOutput": [o[m] for o in per], "value": float(np.mean([o[m] for o in per]))} for m in METRICS}
    expected["bias"] = {"perOutput": [o["bias"] for o in per]}
    w = None if weights is None else np.asarray(weights, float)
    return {
        "name": name,
        "truth": truth,
        "prediction": prediction,
        "weights": weights,
        "expected": expected,
        "sampleCount": truth.shape[0],
        "positiveWeightCount": truth.shape[0] if w is None else int(np.count_nonzero(w)),
        "totalWeight": float(truth.shape[0]) if w is None else float(w.sum()),
    }


def grouped_case(name, truth, prediction, groups, weights=None):
    """What pw.evaluate(..., { by: "group", weights }) reports: pooled scores,
    per-group scores, and the three group summaries (groups whose weights are
    all zero have no scores and take no part in the summaries)."""
    truth, prediction = np.asarray(truth, float), np.asarray(prediction, float)
    groups = np.asarray(groups)
    w = None if weights is None else np.asarray(weights, float)
    pooled = one_response(truth, prediction, w)
    by_group = {}
    for g in sorted(set(groups.tolist())):
        rows = groups == g
        if w is not None and w[rows].sum() == 0:
            by_group[g] = None
            continue
        by_group[g] = one_response(truth[rows], prediction[rows], None if w is None else w[rows])
    scored = [s for s in by_group.values() if s is not None]
    return {
        "name": name,
        "truth": truth,
        "prediction": prediction,
        "groups": groups.tolist(),
        "weights": weights,
        "pooled": pooled,
        "byGroup": by_group,
        "rmseByGroup": {
            "pooled": pooled["rmse"],
            "equalGroup": math.sqrt(np.mean([s["mse"] for s in scored])),
            "meanGroup": float(np.mean([s["rmse"] for s in scored])),
            "groups": len(scored),
        },
    }


# ------------------------------------------------------------------ regressionStatistics


def measures(y, p):
    """One response, NaN pairs dropped: rmse, mae, bias, sep, syx, r2, slope, intercept, rpd, and the reference SD."""
    frame = pd.DataFrame({"y": y, "p": p}).dropna()
    n = len(frame)
    e = frame.p - frame.y
    out = dict.fromkeys([*TABLE, "referenceSD"], math.nan)
    if n:
        out["rmse"] = math.sqrt(np.mean(e ** 2))
        out["mae"] = float(np.mean(np.abs(e)))
        out["bias"] = float(np.mean(e))
    if n >= 2:
        out["sep"] = float(e.std(ddof=1))
        if frame.y.nunique() > 1:
            fit = stats.linregress(frame.y, frame.p)
            out["slope"], out["intercept"] = fit.slope, fit.intercept
            out["r2"] = 1 - np.sum(e ** 2) / np.sum((frame.y - frame.y.mean()) ** 2)
            if n >= 3:
                resid = frame.p - (fit.intercept + fit.slope * frame.y)
                out["syx"] = math.sqrt(np.sum(resid ** 2) / (n - 2))
        out["referenceSD"] = float(frame.y.std(ddof=1)) if frame.y.nunique() > 1 else 0.0
        out["rpd"] = ratio(out["referenceSD"], out["rmse"])
    return out, n


class MatlabTwister:
    """RandStream('mt19937ar', 'Seed', s): NumPy's MT19937 with the same seeding."""

    def __init__(self, seed):
        self.state = np.random.RandomState(5489 if seed == 0 else seed)

    def randi(self, imax, count):
        return np.ceil(imax * self.state.random_sample(count)).astype(int)


def regression_statistics(observed, predicted, options):
    observed = np.asarray(observed, float)
    predicted = np.asarray(predicted, float)
    n, r = observed.shape
    names = options.get("responseNames") or [f"Response {k}" for k in range(1, r + 1)]
    frame = pd.DataFrame({"cohort": options.get("cohorts") or ["all"] * n})
    batches = options.get("batches")
    if batches:
        frame["batch"] = batches
    boots = options.get("numBootstraps", 0)
    confidence = options.get("confidence", 0.95)
    stream = MatlabTwister(options.get("seed", 2300))
    summary, by_batch, intervals = [], [], []

    def rows_for(cohort, batch, idx, total):
        out = []
        for j, name in enumerate(names):
            values, count = measures(observed[idx, j], predicted[idx, j])
            row = {"cohort": cohort}
            if batch is not None:
                row["batch"] = batch
            row.update({"response": name, "n": count, "missingPairs": total - count, **values})
            out.append(row)
        return out

    for cohort, part in frame.groupby("cohort", sort=False):
        idx = part.index.to_numpy()
        table = rows_for(cohort, None, idx, len(idx))
        if batches:
            members = [g.index.to_numpy() for _, g in part.groupby("batch", sort=False)]
            represented = np.zeros(r, int)
            for b, rows in zip(part.batch.unique(), members):
                block = rows_for(cohort, b, rows, len(rows))
                represented += np.array([row["n"] > 0 for row in block])
                by_batch.extend(block)
            for row, count in zip(table, represented):
                row["numBatches"] = int(count)
            if boots:
                draws = []
                if len(members) >= 2 and np.any(represented >= 2):
                    for _ in range(boots):
                        picked = stream.randi(len(members), len(members))
                        rows = np.concatenate([members[k - 1] for k in picked])
                        draws.append([measures(observed[rows, j], predicted[rows, j])[0] for j in range(r)])
                tail = (1 - confidence) / 2
                for metric in TABLE:
                    for j, name in enumerate(names):
                        estimate = table[j][metric]
                        entry = {"cohort": cohort, "response": name, "metric": metric, "estimate": estimate,
                                 "lower": math.nan, "upper": math.nan, "validReplicates": 0}
                        if represented[j] >= 2 and np.isfinite(estimate):
                            samples = np.array([d[j][metric] for d in draws])
                            samples = samples[np.isfinite(samples)]
                            entry["validReplicates"] = len(samples)
                            if len(samples) >= 2:
                                entry["lower"], entry["upper"] = np.quantile(samples, [tail, 1 - tail])
                        intervals.append(entry)
        summary.extend(table)

    out = {"summary": summary, "byBatch": by_batch, "intervals": intervals,
           "specimenMeans": [], "specimenSummary": [], "repeatability": []}
    specimens = options.get("specimenIds")
    if specimens:
        conditions = options.get("conditions") or ["all"] * n
        long = pd.DataFrame({
            "cohort": np.tile(frame.cohort, r), "specimen": np.tile(specimens, r),
            "condition": np.tile(conditions, r), "batch": np.tile(batches or [""] * n, r),
            "response": np.repeat(names, n), "y": observed.T.ravel(), "p": predicted.T.ravel(),
        })
        long["valid"] = long.y.notna() & long.p.notna()
        long["pv"] = long.p.where(long.y.notna())
        specimen_rows = []
        keys = ["response", "cohort", "specimen"]
        for (response, cohort, specimen), g in long.groupby(keys, sort=False):
            assert g.y.dropna().nunique() <= 1
            mean = g.pv.mean()
            reference = g.y.dropna().iloc[0] if g.y.notna().any() else math.nan
            specimen_rows.append({"cohort": cohort, "specimenId": specimen, "response": response,
                                  "scans": len(g), "validPairs": int(g.pv.notna().sum()),
                                  "observed": reference, "meanPrediction": mean,
                                  "residual": mean - reference})
        out["specimenMeans"] = specimen_rows
        means = pd.DataFrame(specimen_rows)
        for cohort in pd.unique(means.cohort):
            for name in names:
                part = means[(means.cohort == cohort) & (means.response == name)]
                values, count = measures(part.observed.to_numpy(), part.meanPrediction.to_numpy())
                out["specimenSummary"].append({"cohort": cohort, "response": name, "n": count,
                                               "missingPairs": len(part) - count, **values})
        cells = long.groupby(["response", "cohort", "condition", "specimen", "batch"], sort=False).pv
        stats_ = cells.agg(count="count", ss=lambda v: float(np.sum((v.dropna() - v.mean()) ** 2))).reset_index()
        for (cohort, condition), part in stats_.groupby(["cohort", "condition"], sort=False):
            for name in names:
                block = part[part.response == name]
                df = int(np.sum(np.maximum(block["count"] - 1, 0)))
                ss = float(block.ss.sum())
                out["repeatability"].append({
                    "cohort": cohort, "condition": condition, "response": name,
                    "validScans": int(block["count"].sum()), "replicatedSets": int((block["count"] > 1).sum()),
                    "degreesOfFreedom": df, "withinSumSquares": ss,
                    "pooledSd": math.sqrt(ss / df) if df > 0 else math.nan})
    return out


def matlab_label(x):
    """MATLAB string() of a double, by num2str's rule and C's %g."""
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Inf" if x > 0 else "-Inf"
    if x == int(x) and abs(x) < 1e15:
        return str(int(x))
    magnitude = Decimal(abs(x)).adjusted()  # floor(log10|x|), exactly
    digits = min(16, max(1, magnitude + 1) + 4)
    return "%.*g" % (digits, x)


def number_labels(rng):
    """Values with exact ties at the last digit, powers of ten, subnormals and random ones."""
    values = [1 / 3, 1.00001, 1.00002, math.pi, 0.828125, 7.03125, 0.0703125, 2.5e-5, 1.5e-5, 99999.95,
              9.99995, 0.1 + 0.2, 123456.789, 1e15 + 0.5, 1e20, 1e300, 5e-324, 2.2250738585072014e-308,
              -0.5, -2.675, 12345.65, 0.000123456785, math.inf, -math.inf, math.nan, 1e-5, 2 ** 53, -0.0]
    # Binary fractions k/2^m with a 5 just past the digits kept: exact ties.
    for m in range(1, 25):
        for k in rng.integers(1, 2 ** m, 4):
            values.append(float(k) / 2 ** m * 10 ** int(rng.integers(-3, 6)))
    values += (rng.standard_normal(150) * 10.0 ** rng.integers(-8, 12, 150)).tolist()
    values += rng.uniform(-1e3, 1e3, 50).round(3).tolist()
    # JSON has no Inf or NaN: those values are written as text ("Infinity", "NaN").
    return [[v if math.isfinite(v) else repr(v).replace("inf", "Infinity").replace("nan", "NaN"), matlab_label(v)]
            for v in values]


def statistics_case(name, observed, predicted, **options):
    observed = np.asarray(observed, float)
    observed = observed.reshape(len(observed), -1)
    predicted = np.asarray(predicted, float).reshape(observed.shape)
    return {"name": name, "observed": observed, "predicted": predicted, "options": options,
            "expected": regression_statistics(observed, predicted, options)}


def main():
    rng = np.random.default_rng(20261217)
    evaluate_cases = []
    # A calibration-like response and a second with a slope error.
    t = np.linspace(1, 10, 25)
    t2 = np.linspace(-5, 5, 25)
    p = 0.95 * t + 0.3 + 0.2 * rng.standard_normal(25)
    p2 = 1.1 * t2 - 0.4 + 0.3 * rng.standard_normal(25)
    weights = rng.uniform(0.2, 3, 25)
    weights[[3, 11]] = 0.0
    both_t, both_p = np.column_stack([t, t2]), np.column_stack([p, p2])
    evaluate_cases += [
        evaluate_case("one_response", t, p),
        evaluate_case("two_responses", both_t, both_p),
        evaluate_case("two_responses_weighted", both_t, both_p, weights.tolist()),
        evaluate_case("uniform_weights", t, p, [3.0] * 25),
        evaluate_case("n1", [2.5], [3.0]),
        evaluate_case("n2", [1.0, 2.0], [1.1, 2.3]),
        evaluate_case("n3_weighted_one_zero", [1.0, 2.0, 4.0], [1.5, 1.5, 4.5], [1.0, 0.0, 2.0]),
        evaluate_case("constant_reference", [5.0, 5.0, 5.0, 5.0], [4.0, 5.0, 6.0, 5.5]),
        evaluate_case("constant_reference_exact", [5.0, 5.0], [5.0, 5.0]),
        evaluate_case("constant_weighted_unrounded_mean", [0.1, 0.1, 0.1], [0.0, 0.0, 0.0], [1.0, 2.0, 4.0]),
        evaluate_case("pure_offset", [1, 2, 3, 4, 5], [1.5, 2.5, 3.5, 4.5, 5.5]),
        evaluate_case("pure_slope", [1, 2, 3, 4, 5], [1.2, 2.4, 3.6, 4.8, 6.0]),
        evaluate_case("weights_effective_n_below_3", [1.0, 2.0, 3.0, 4.0], [1.1, 2.2, 2.8, 4.3], [100.0, 1.0, 1.0, 1.0]),
    ]
    grouped = [
        grouped_case("groups", t, p, ["B2", "B10", "B1", "B2", "B10"] * 5),
        grouped_case("groups_weighted", t, p, ["B2", "B10", "B1", "B2", "B10"] * 5, weights.tolist()),
        grouped_case("group_weighted_out", [1, 2, 3, 4, 5, 6], [1.5, 2, 2.5, 4, 6, 6.5],
                     ["A", "A", "B", "B", "C", "C"], [1, 2, 0, 0, 1, 1]),
    ]

    # regressionStatistics: two cohorts, batches, NaN pairs, bootstrap.
    n = 36
    y = np.column_stack([np.round(rng.uniform(2, 12, n), 2), np.round(rng.uniform(40, 60, n), 1)])
    yp = y * [0.97, 1.02] + [0.2, -1.0] + rng.standard_normal((n, 2)) * [0.3, 0.8]
    yp[[2, 17], 0] = np.nan
    y[[5], 1] = np.nan
    y[[9, 30], 0] = np.nan
    cohorts = ["calibration"] * 20 + ["test"] * 16
    batches = [f"L{k // 4 + 1}" for k in range(n)]
    batches[20:] = [f"T{k % 3 + 1}" for k in range(16)]
    statistics = [
        statistics_case("cohorts_batches_bootstrap", y, yp, cohorts=cohorts, batches=batches,
                        responseNames=["extract", "density"], numBootstraps=250, confidence=0.9, seed=7),
        statistics_case("bootstrap_seed_0_default_confidence", y[:, 0], yp[:, 0], batches=batches,
                        numBootstraps=40, seed=0),
        statistics_case("one_response_default", y[:, 1], yp[:, 1]),
        # n = 1, 2 and 3 complete pairs, a cohort with none, a constant reference.
        statistics_case("small_and_constant", [[1, 4], [2, 4], [3, 4], [4, 4], [5, np.nan], [6, 4], [7, 4], [8, 4], [9, 4], [np.nan, 4]],
                        [[1.2, 4.5], [2.1, 3.0], [2.7, 5.0], [4.4, 4.0], [5.1, 4.1], [np.nan, 4.2], [7.3, np.nan], [8.8, 4.4], [9.1, 3.9], [1.0, np.nan]],
                        cohorts=["one", "two", "two", "three", "three", "three", "four", "four", "four", "none"]),
        statistics_case("specimens_conditions_batches",
                        [[5, 1], [5, 1], [5, np.nan], [8, 2], [8, 2], [3, 3], [3, 3], [3, 3], [6, 4], [6, 4]],
                        [[5.4, 1.1], [6.0, np.nan], [5.2, 9.0], [7.1, 2.5], [8.3, 1.8], [3.3, 3.4], [2.6, 3.1], [3.9, 2.2], [6.6, 4.4], [5.5, 4.0]],
                        specimenIds=["s1", "s1", "s1", "s2", "s2", "s3", "s3", "s3", "s1", "s1"],
                        cohorts=["cal"] * 8 + ["val"] * 2,
                        conditions=["static", "moving", "static", "static", "static", "moving", "moving", "static", "static", "static"],
                        batches=["b1", "b1", "b2", "b1", "b1", "b2", "b2", "b2", "b3", "b3"]),
    ]
    reference = {
        "generator": "tools/make_metrics_reference.py",
        "versions": {"numpy": np.__version__, "scipy": scipy.__version__,
                     "scikit-learn": sklearn.__version__, "pandas": pd.__version__},
        "evaluate": evaluate_cases,
        "grouped": grouped,
        "exact": exact_cases(np.random.default_rng(432)),
        "regressionStatistics": statistics,
        "numberLabels": number_labels(np.random.default_rng(5)),
    }
    OUT.write_text(json.dumps(clean(reference), indent=1) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {len(evaluate_cases)} evaluate, {len(grouped)} grouped, "
          f"{len(statistics)} regressionStatistics cases")


if __name__ == "__main__":
    main()

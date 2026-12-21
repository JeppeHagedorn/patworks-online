#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for the augmentation, MultiwayPCA, DOE
and ASCA ports.

    python3 -I tools/make_augment_reference.py

Written from the definitions (PATworks' documentation, the cited papers and
the libraries' own routines), not from the Rust code:

* the stream: NumPy's legacy RandomState(seed) is the same Mersenne Twister
  as MATLAB's RandStream("mt19937ar", "Seed", seed) (init_genrand; MATLAB's
  seed 0 is the reference default 5489), random_sample is MATLAB's rand
  (genrand_res53); standard_normal is the polar method this port uses in
  place of MATLAB's Ziggurat; poisson is NumPy's own sampler (multiplication
  below rate 10, Hormann's PTRS from 10: the algorithms PATworks names);
  exponential draws are -log(u) of random_sample; integers in lo..hi are
  lo - 1 + ceil(n u), MATLAB's randi;
* the augmenters: the draws above in MATLAB's column-major order, then the
  perturbation from its definition: scipy.interpolate.CubicSpline
  (not-a-knot) for FractionalShift, numpy.polyfit lines for the "linear"
  ends, scipy.ndimage.gaussian_filter1d for GaussianBroadening (scipy's
  modes, cval and truncate are PATworks' definitions), numpy.roll and
  slicing for IndexShift;
* MultiwayPCA: the unfolding reshape(permute(X, order), n, []) in NumPy's
  Fortran order, then numpy.linalg.svd of the centred matrix (projections,
  which do not depend on signs);
* DOE: model matrices built term by term from the coded factors, OLS by
  numpy.linalg.lstsq, Student t quantiles by scipy.stats.t.ppf, leverage
  from the hat matrix, rank and condition by numpy.linalg, alias space by
  scipy.linalg.null_space (as a projector), log det by slogdet(C'C);
* desirability from Derringer and Suich's definitions (bounded ramps, a
  weighted geometric mean);
* ASCA: cell and level means by indexing, sums of squares, numpy SVD;
* run sheets: replicate groups from numpy.unique(coded rows, axis=0), the
  CSV text by Python's csv module with %.15g numbers.

Writes crates/patworks-core/tests/fixtures/augment_reference.json, read by
tools/check_augment.mjs and crates/patworks-core/tests/augment_reference.rs.
"""
import json
import math
import pathlib

import numpy as np
import scipy
from scipy import linalg, stats
from scipy.interpolate import CubicSpline
from scipy.ndimage import gaussian_filter1d


def clean(value):
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return None if not math.isfinite(value) else float(value)
    return value


def stream(seed):
    return np.random.RandomState(5489 if seed == 0 else seed)


# ------------------------------------------------------------ the stream

def stream_cases():
    cases = []
    for seed in (0, 1, 42, 2300, 4294967295):
        r = stream(seed)
        uniform = r.random_sample(6)
        r = stream(seed)
        normal = r.standard_normal(7)
        # Interleaved: the polar method's spare survives uniform draws.
        r = stream(seed)
        mixed = [*r.standard_normal(3), *r.random_sample(2), *r.standard_normal(2)]
        r = stream(seed)
        exponential = -1.5 * np.log(r.random_sample(5))
        r = stream(seed)
        rates = np.array([0, 0.2, 2, 9.9, 10, 37.5, 400, 1000, 5, 0])
        counts = np.array([r.poisson(lam) for lam in rates], dtype=float)
        r = stream(seed)
        u = r.random_sample(12)
        integers = -5 - 1 + np.ceil(u * 13)  # randint(-5, 8)
        cases.append({"seed": seed, "uniform": uniform, "normal": normal, "mixed": mixed,
                      "exponential": exponential, "exponentialScale": 1.5,
                      "rates": rates, "poisson": counts, "integers": integers, "low": -5, "high": 8})
    return cases


# ------------------------------------------------------------ augmenters

def line(points, positions):
    slope, intercept = np.polyfit(np.arange(len(points), dtype=float), points, 1)
    return slope * np.asarray(positions, dtype=float) + intercept


def index_shift(row, s, mode, pad):
    p = len(row)
    if s == 0:
        return row.copy()
    if mode == "wrap":
        return np.roll(row, s)
    out = np.zeros(p)
    k = abs(s)
    if s > 0 and k < p:
        out[k:] = row[:p - k]
    elif s < 0 and k < p:
        out[:p - k] = row[k:]
    e = min(k, p)
    if mode == "constant":
        out[:e] = pad if s > 0 else out[:e]
        if s < 0:
            out[p - e:] = pad
    elif mode == "extend":
        if s > 0:
            out[:e] = row[0]
        else:
            out[p - e:] = row[-1]
    elif mode == "mirror":
        if s > 0:
            out[:e] = row[:e][::-1]
        else:
            out[p - k:] = row[:-1][::-1][:k]
    elif mode == "linear":
        fit = min(max(k + 1, 2), p)
        if s > 0:
            out[:k] = line(row[:fit], np.arange(-k, 0))
        else:
            out[p - k:] = line(row[p - fit:], np.arange(fit, fit + k))
    return out


def fractional_shift(row, s, mode, pad):
    p = len(row)
    knots = np.arange(p, dtype=float)
    positions = knots - s
    spline = CubicSpline(knots, row, bc_type="not-a-knot")
    out = spline(positions)
    left, right = positions < 0, positions > p - 1
    if mode in ("zeros", "constant"):
        out[left | right] = 0 if mode == "zeros" else pad
    elif mode == "extend":
        out[left], out[right] = row[0], row[-1]
    elif mode == "mirror":
        outside = left | right
        folded = np.mod(positions[outside], 2 * (p - 1))
        folded = np.where(folded > p - 1, 2 * (p - 1) - folded, folded)
        out[outside] = spline(folded)
    elif mode == "linear":
        fit = min(5, p)
        if left.any():
            out[left] = line(row[:fit], positions[left])
        if right.any():
            out[right] = line(row[p - fit:], positions[right] - (p - fit))
    return out


def augment(op, options, X, seed):
    r = stream(seed)
    n, p = X.shape
    u = r.random_sample
    if op == "AddNoise":
        scale = options.get("scale", 0)
        kind = options.get("distribution", "gaussian")
        if kind == "gaussian":
            noise = scale * r.standard_normal(n * p).reshape((n, p), order="F")
        elif kind == "exponential":
            noise = -scale * np.log(u(n * p)).reshape((n, p), order="F") - scale
        else:
            rates = X.flatten("F")
            noise = (np.array([r.poisson(lam) for lam in rates], dtype=float) - rates).reshape((n, p), order="F") * scale
        return X + noise
    if op == "BaselineShift":
        return X + options["scale"] * u(n)[:, None]
    if op == "SpectrumScale":
        s = options["scale"]
        return X * ((1 - s) + 2 * s * u(n))[:, None]
    if op == "ScatterShift":
        order, m, a = options.get("order", 2), options.get("multiplicativeScale", 0), options.get("additiveScale", 0)
        multipliers = (1 - m) + 2 * m * u(n)
        coefficients = (-a + 2 * a * u(n * (order + 1))).reshape((n, order + 1), order="F")
        t = np.linspace(-1, 1, p) if p > 1 else np.array([-1.0])
        basis = t[:, None] ** np.arange(order + 1)[None, :]
        return multipliers[:, None] * X + coefficients @ basis.T
    if op == "IndexShift":
        S, mode, pad = options.get("shift", 0), options.get("paddingMode", "linear"), options.get("padValue", 0)
        out = np.empty_like(X)
        for i in range(n):
            s = 0 if S == 0 else int(-S - 1 + math.ceil(u() * (2 * S + 1)))
            out[i] = index_shift(X[i], s, mode, pad)
        return out
    if op == "FractionalShift":
        S, mode, pad, minimum = options.get("shift", 0), options.get("paddingMode", "linear"), options.get("padValue", 0), options.get("minShift")
        out = np.empty_like(X)
        for i in range(n):
            if minimum is None:
                s = -S + 2 * S * u()
            else:
                magnitude = minimum + (S - minimum) * u()
                s = (-1 if math.ceil(u() * 2) == 1 else 1) * magnitude
            out[i] = fractional_shift(X[i], s, mode, pad)
        return out
    if op == "GaussianBroadening":
        sigma, mode, pad, truncate = options.get("sigma", 1), options.get("mode", "reflect"), options.get("padValue", 0), options.get("truncate", 4)
        out = X.copy()
        for i in range(n):
            s = sigma * u()
            if s > 0:
                out[i] = gaussian_filter1d(X[i], s, mode=mode, cval=pad, truncate=truncate)
        return out
    raise ValueError(op)


def augmenter_cases():
    j = np.arange(60, dtype=float)
    rows = np.arange(5, dtype=float)[:, None]
    spectra = 1 + np.exp(-((j - 25 - 2 * rows) / 6) ** 2) + 0.4 * np.exp(-((j - 45) / 3) ** 2) * (1 + rows / 10) + 0.01 * j
    small = np.array([[1.0, 4.0, 2.0], [3.0, 3.5, 5.0]])
    two = np.array([[1.0, 3.0], [2.0, -1.0]])
    specs = [
        ("AddNoise", {"scale": 0.01}, spectra, 1),
        ("AddNoise", {"scale": 0.02, "distribution": "exponential"}, spectra, 7),
        ("AddNoise", {"scale": 0.1, "distribution": "poisson"}, 50 * spectra, 3),
        ("BaselineShift", {"scale": 0.5}, spectra, 2300),
        ("SpectrumScale", {"scale": 0.1}, spectra, 0),
        ("ScatterShift", {"multiplicativeScale": 0.1, "additiveScale": 0.2}, spectra, 11),
        ("ScatterShift", {"order": 0, "multiplicativeScale": 0.05, "additiveScale": 0.1}, small, 12),
        ("ScatterShift", {"order": 3, "additiveScale": 0.3}, spectra, 13),
    ]
    for k, mode in enumerate(["linear", "zeros", "constant", "wrap", "extend", "mirror"]):
        specs.append(("IndexShift", {"shift": 4, "paddingMode": mode, "padValue": -2}, spectra, 20 + k))
    specs.append(("IndexShift", {"shift": 2, "paddingMode": "linear"}, small, 31))
    for k, mode in enumerate(["linear", "zeros", "constant", "extend", "mirror"]):
        specs.append(("FractionalShift", {"shift": 3.5, "paddingMode": mode, "padValue": 0.5}, spectra, 40 + k))
    specs.append(("FractionalShift", {"shift": 2.5, "minShift": 1.5}, spectra, 46))
    specs.append(("FractionalShift", {"shift": 0.7}, small, 47))
    specs.append(("FractionalShift", {"shift": 0.7, "paddingMode": "mirror"}, two, 48))
    for k, mode in enumerate(["reflect", "constant", "nearest", "mirror", "wrap"]):
        specs.append(("GaussianBroadening", {"sigma": 3, "mode": mode, "padValue": 0.25}, spectra, 50 + k))
    specs.append(("GaussianBroadening", {"sigma": 1.5, "truncate": 2}, small, 56))
    return [{"op": op, "options": options, "X": X, "seed": seed, "expected": augment(op, options, X, seed)}
            for op, options, X, seed in specs]


# ------------------------------------------------------------ MultiwayPCA

def multiway_cases():
    batches, variables, times = 12, 5, 8
    b = np.arange(batches, dtype=float)[:, None, None]
    v = np.arange(variables, dtype=float)[None, :, None]
    t = np.arange(times, dtype=float)[None, None, :]
    tensor = np.sin(0.3 * t * (v + 1)) + 0.2 * np.cos(0.7 * b + v) * t / times + 0.05 * np.sin(1.3 * b * (t + 1) + v)
    new = tensor[:3] * 1.02 + 0.01
    cases = []
    for mode, perm in ((1, (0, 1, 2)), (3, (1, 2, 0)), (2, (1, 0, 2))):
        X = np.transpose(tensor, perm)  # samples now in mode `mode`
        Xn = np.transpose(new, perm)
        order = [mode - 1] + [k for k in range(3) if k != mode - 1]
        unfold = lambda a: np.transpose(a, order).reshape(a.shape[mode - 1], -1, order="F")
        M, Mn = unfold(X), unfold(Xn)
        mean = M.mean(axis=0)
        U, S, Vt = np.linalg.svd(M - mean, full_matrices=False)
        k = 3
        V = Vt[:k].T
        variance = S[:k] ** 2 / (M.shape[0] - 1)
        scores = (Mn - mean) @ V
        rebuilt = scores @ V.T + mean
        cases.append({
            "sampleMode": mode, "numComponents": k, "data": X.flatten("C"), "shape": list(X.shape),
            "newData": Xn.flatten("C"), "newShape": list(Xn.shape), "mean": mean,
            "explainedVariance": variance, "explainedVarianceRatio": S[:k] ** 2 / np.sum(S ** 2),
            "projection": (M - mean) @ V @ V.T, "newProjection": scores @ V.T,
            "qResiduals": np.sum((Mn - rebuilt) ** 2, axis=1), "hotellingT2": np.sum(scores ** 2 / variance, axis=1),
            "reconstruction": np.transpose(rebuilt.reshape([Mn.shape[0]] + [Xn.shape[o] for o in order[1:]], order="F"),
                                           np.argsort(order)).flatten("C")})
    return cases


# ------------------------------------------------------------ DOE

def coded(schema, runs):
    out = []
    for name, kind, extra in schema:
        v = runs[name]
        if kind == "continuous":
            low, high = extra
            out.append([2 * (x - low) / (high - low) - 1 for x in v])
        elif kind == "mixture":
            out.append(list(v))
        else:
            out.append([extra.index(x) + 1 for x in v])
    return np.array(out, dtype=float).T


def model_columns(schema, runs, model):
    """Intercept, main effects (indicators, one mixture part left out), interactions, squares."""
    z = coded(schema, runs)
    n = z.shape[0]
    mixture = [k for k, (_, kind, _) in enumerate(schema) if kind == "mixture"]
    dropped = mixture[-1:] if mixture else []
    basis, names, source, category = [], [], [], []
    for k, (name, kind, extra) in enumerate(schema):
        if k in dropped:
            continue
        if kind == "categorical":
            for level in range(2, len(extra) + 1):
                basis.append((z[:, k] == level).astype(float))
                names.append(f"{name}={extra[level - 1]}")
                source.append(k)
                category.append(True)
        else:
            basis.append(z[:, k])
            names.append(name)
            source.append(k)
            category.append(False)
    cols, terms = [np.ones(n)], ["Intercept"]
    cols += basis
    terms += names
    if model != "linear":
        for a in range(len(basis)):
            for b in range(a + 1, len(basis)):
                if category[a] and category[b] and source[a] == source[b]:
                    continue
                cols.append(basis[a] * basis[b])
                terms.append(f"{names[a]}:{names[b]}")
    if model == "quadratic":
        for a in range(len(basis)):
            if not category[a]:
                cols.append(basis[a] ** 2)
                terms.append(f"{names[a]}^2")
    return np.column_stack(cols), terms


def doe_cases():
    schema = [("Temperature", "continuous", (20, 80)), ("Catalyst", "categorical", ["A", "B", "C"]), ("Time", "continuous", (1, 5))]
    js_schema = {"names": ["Temperature", "Catalyst", "Time"], "types": ["continuous", "categorical", "continuous"],
                 "bounds": [[20, 80], [None, None], [1, 5]], "levels": [None, ["A", "B", "C"], None]}
    temps, cats, times = [20, 50, 80], ["A", "B", "C"], [1, 3, 5]
    runs = {"Temperature": [], "Catalyst": [], "Time": []}
    for c in cats:
        for tt in times:
            for te in temps:
                runs["Temperature"].append(te)
                runs["Catalyst"].append(c)
                runs["Time"].append(tt)
    n = len(runs["Temperature"])
    k = np.arange(n, dtype=float)
    C, terms = model_columns(schema, runs, "quadratic")
    truth = np.linspace(-1, 1, C.shape[1])
    y = C @ truth + 0.05 * np.sin(3.7 * k)
    y2 = C @ truth[::-1] + 0.03 * np.cos(2.1 * k)
    Y = np.column_stack([y, y2])
    beta, *_ = np.linalg.lstsq(C, Y, rcond=None)
    resid = Y - C @ beta
    dfe = n - C.shape[1]
    s2 = np.sum(resid ** 2, axis=0) / dfe
    at = {"Temperature": [35, 65, 80], "Catalyst": ["C", "A", "B"], "Time": [2, 4.5, 1]}
    Ca, _ = model_columns(schema, at, "quadratic")
    info = np.linalg.inv(C.T @ C)
    leverage = np.einsum("ij,jk,ik->i", Ca, info, Ca)
    pred = Ca @ beta
    out = {"schema": js_schema, "model": "quadratic", "runs": runs, "termNames": terms, "matrix": C, "y": Y,
           "coefficients": beta, "dfe": dfe, "residualVariance": s2, "residuals": resid,
           "conditionNumber": np.linalg.cond(C), "at": at, "atMatrix": Ca, "prediction": pred, "leverage": leverage}
    intervals = []
    for confidence, kind in ((0.95, "mean"), (0.9, "prediction"), (0.99, "mean")):
        t = stats.t.ppf(1 - (1 - confidence) / 2, dfe)
        half = t * np.sqrt((leverage + (kind == "prediction"))[:, None] * s2[None, :])
        intervals.append({"confidence": confidence, "interval": kind, "critical": t, "lower": pred - half, "upper": pred + half})
    out["intervals"] = intervals
    # Interactions model: matrix and terms only.
    Ci, ti = model_columns(schema, runs, "interactions")
    out["interactions"] = {"matrix": Ci, "termNames": ti}
    # Diagnostics of the full model, and of an aliased one (a sub-design).
    _, slog = np.linalg.slogdet(C.T @ C)
    H = C @ info @ C.T
    norms = np.sqrt(np.sum(C ** 2, axis=0))
    G = (C / norms).T @ (C / norms)
    out["diagnostics"] = {"rank": np.linalg.matrix_rank(C), "conditionNumber": np.linalg.cond(C),
                          "singularValues": np.linalg.svd(C, compute_uv=False), "leverage": np.diag(H),
                          "logDetInformation": slog, "normalizedTermGram": G, "predictionVariance": leverage}
    sub = {key: [v[i] for i in range(0, n, 3)] for key, v in runs.items()}  # Temperature always 20: aliased
    Cs, _ = model_columns(schema, sub, "quadratic")
    Z = linalg.null_space(Cs)
    out["aliased"] = {"runs": sub, "rank": np.linalg.matrix_rank(Cs), "numTerms": Cs.shape[1], "aliasProjector": Z @ Z.T}
    # Mixture with a process factor, interactions.
    mschema = [("Water", "mixture", None), ("Ethanol", "mixture", None), ("Acetone", "mixture", None), ("Temperature", "continuous", (20, 80))]
    mjs = {"names": ["Water", "Ethanol", "Acetone", "Temperature"], "types": ["mixture", "mixture", "mixture", "continuous"],
           "bounds": [[0, 1], [0, 1], [0, 1], [20, 80]]}
    mruns = {"Water": [1, 0, 0, .5, .5, 0, 1 / 3, .2], "Ethanol": [0, 1, 0, .5, 0, .5, 1 / 3, .3],
             "Acetone": [0, 0, 1, 0, .5, .5, 1 / 3, .5], "Temperature": [20, 80, 50, 20, 80, 50, 50, 35]}
    Cm, tm = model_columns(mschema, mruns, "interactions")
    out["mixture"] = {"schema": mjs, "runs": mruns, "model": "interactions", "matrix": Cm, "termNames": tm, "dropped": ["Acetone"]}
    out["runSheet"] = run_sheet_case()
    return out


def g15(x):
    """C's %.15g, writetable's number format."""
    return "%.15g" % x


def run_sheet_case():
    # planRunSheet / exportPlan of a replicated plan with a categorical factor
    # and a given execution order: rows in run order, replicate groups as
    # numpy.unique(coded rows, axis=0)'s inverse (MATLAB's unique(...,'rows')),
    # the occurrence within each group, and the CSV text of csv.writer.
    import csv
    import io
    schema = [("Temperature", "continuous", (20, 80)), ("Catalyst", "categorical", ["A", "B"])]
    js_schema = {"names": ["Temperature", "Catalyst"], "types": ["continuous", "categorical"],
                 "bounds": [[20, 80], [None, None]], "levels": [None, ["A", "B"]], "units": ["degC", ""]}
    runs = {"Temperature": [20, 80, 20, 80, 50, 20, 80, 50.123456789012345],
            "Catalyst": ["A", "A", "B", "B", "A", "A", "B", "B"]}
    n = len(runs["Temperature"])
    codes = coded(schema, runs)
    _, inverse = np.unique(codes, axis=0, return_inverse=True)
    group = inverse.ravel() + 1
    index = np.array([np.sum(group[:i + 1] == group[i]) for i in range(n)])
    order = [5, 2, 8, 1, 3, 7, 4, 6]
    blocks = [1, 1, 1, 1, 2, 2, 2, 2]
    types = ["design"] * 6 + ["center", "center"]
    ids = [f"RUN-{i + 1:06d}" for i in range(n)]
    names = ["RunID", "Block", "StandardOrder", "RunOrder", "RunType", "ReplicateGroup", "ReplicateIndex", "Temperature", "Catalyst"]
    rows = []
    for position, standard in enumerate(order):
        i = standard - 1
        rows.append([ids[i], blocks[i], standard, position + 1, types[i], int(group[i]), int(index[i]),
                     runs["Temperature"][i], runs["Catalyst"][i]])
    text = io.StringIO()
    writer = csv.writer(text, lineterminator="\n")
    writer.writerow(names)
    for row in rows:
        writer.writerow([g15(v) if isinstance(v, float) else v for v in row])
    return {"schema": js_schema, "physicalRuns": runs, "runOrder": order, "blocks": blocks, "runTypes": types,
            "variableNames": names, "rows": rows, "replicateGroup": group, "replicateIndex": index, "csv": text.getvalue(),
            "coded": codes}


def desirability_cases():
    rng = np.random.RandomState(4)
    P = rng.uniform(-1, 12, size=(25, 3))
    bounds = np.array([[0, 10], [2, 8], [1, 11]], dtype=float)
    goals = ["maximize", "minimize", "target"]
    targets = [np.nan, np.nan, 4.0]
    weights = np.array([1.0, 2.0, 0.5])
    importance = np.array([1.0, 3.0, 2.0])
    D = np.zeros_like(P)
    for k in range(3):
        lo, hi = bounds[k]
        v = P[:, k]
        if goals[k] == "maximize":
            f = (v - lo) / (hi - lo)
        elif goals[k] == "minimize":
            f = (hi - v) / (hi - lo)
        else:
            f = np.minimum((v - lo) / (targets[k] - lo), (hi - v) / (hi - targets[k]))
        D[:, k] = np.clip(f, 0, 1) ** weights[k]
    w = importance / importance.sum()
    with np.errstate(divide="ignore"):
        overall = np.exp(np.log(D) @ w)
    return {"prediction": P, "goals": goals, "bounds": bounds, "targets": targets, "weights": weights,
            "importance": importance, "individual": D, "overall": overall}


def stable_codes(values):
    """Level codes in order of first appearance (MATLAB's unique(..., 'stable'))."""
    first = {}
    return np.array([first.setdefault(v, len(first)) for v in values.tolist()])


def asca_cases():
    levels_a, levels_b, reps, p = 3, 2, 3, 7
    a = np.repeat(np.arange(levels_a), levels_b * reps)
    b = np.tile(np.repeat(np.arange(levels_b), reps), levels_a)
    r = np.tile(np.arange(reps), levels_a * levels_b)
    order = np.argsort((r * 7 + a * 3 + b * 5) % (levels_a * levels_b * reps), kind="stable")  # shuffled rows
    a, b, r = a[order], b[order], r[order]
    j = np.arange(p, dtype=float)
    X = (2 + np.sin(j)[None, :] + 0.5 * np.cos(a[:, None] * 1.3 + j) + 0.3 * np.sin(b[:, None] * 2.1 + 0.5 * j)
         + 0.2 * np.cos(a[:, None] * b[:, None] + j) + 0.05 * np.sin(r[:, None] * 3.1 + j * 1.7 + a[:, None]))
    X[:, 3] = 1.25  # a constant channel
    names = np.array(["low", "mid", "high"])
    out = []
    for scale in (False, True):
        mean = X.mean(axis=0)
        sd = X.std(axis=0, ddof=1)
        constant = np.all(X == X[0], axis=0)
        mean[constant] = X[0, constant]
        s = np.where(constant | (sd == 0), 1.0, sd) if scale else np.ones(p)
        Z = (X - mean) / s
        total = np.sum(Z ** 2)

        def level_means(data, codes):
            m = np.zeros_like(data)
            for c in np.unique(codes):
                m[codes == c] = data[codes == c].mean(axis=0)
            return m

        A = level_means(Z, a)
        B = level_means(Z, b)
        R1 = Z - A - B
        cells = a + levels_a * b
        AB = level_means(R1, cells)
        E = R1 - AB
        effects = []
        for name, term, df, M in (("Factor", "main", 2, A), ("Shift", "main", 1, B), ("Factor × Shift", "interaction", 2, AB),
                                  ("Residual", "residual", len(a) - 6, E)):
            sv = np.linalg.svd(M, compute_uv=False)
            tol = max(M.shape) * np.spacing(np.linalg.norm(Z))
            kc = min(2, int(np.sum(sv > tol)))
            U, S, Vt = np.linalg.svd(M, full_matrices=False)
            effects.append({"name": name, "term": term, "df": df, "matrix": M, "sumSquares": np.sum(M ** 2),
                            "fractionOfTotal": np.sum(M ** 2) / total, "numComponents": kc, "singularValues": S[:kc],
                            "approximation": (U[:, :kc] * S[:kc]) @ Vt[:kc]})
        out.append({"scale": scale, "X": X, "design": {"Factor": names[a].tolist(), "Shift": (b + 1).tolist()},
                    "grandMean": mean, "scaleVector": s, "totalSumSquares": total, "effects": effects,
                    "cellIndex": stable_codes(names[a]) + levels_a * stable_codes(b) + 1})
    return out


def main():
    out = {
        "_comment": "Written by tools/make_augment_reference.py (NumPy/SciPy, independent of the Rust code); see its docstring.",
        "numpy": np.__version__, "scipy": scipy.__version__,
        "streams": stream_cases(),
        "augmenters": augmenter_cases(),
        "multiway": multiway_cases(),
        "doe": doe_cases(),
        "desirability": desirability_cases(),
        "asca": asca_cases(),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/augment_reference.json"
    target.write_text(json.dumps(clean(out), separators=(",", ":")) + "\n")
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

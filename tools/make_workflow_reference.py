#!/usr/bin/env python3
"""Independent Python reference for the model-selection workflows:
parameterGrid, stepGrid, gridSearch, nestedValidate, permutationTest and
randomizationTest, on beer and on the data of PATworks' own tests.

    python3 -I tools/make_workflow_reference.py

Writes crates/patworks-core/tests/fixtures/workflows_reference.json, read by
crates/patworks-core/tests/workflows_reference.rs and
tools/check_workflows.mjs. Written from the PATworks .m files (commit
432f9a3), sharing no code with the port:

  parameterGrid  itertools.product, the first field varying fastest.
  stepGrid       every combination (first option fastest); SavGol's
                 constructor rules (Window >= 3, odd when Derivative = 0,
                 PolyOrder < Window) and Derivative > PolyOrder pruned; a
                 degree P step is dropped when the grid holds P - 1 with the
                 same window, derivative and padding and the two filters
                 have equal coefficients (scipy.signal.savgol_coeffs, so the
                 parity rule of stepGrid.m is checked, not assumed).
  folds          venetian: row i in fold i mod K; contiguous: K blocks.
  SNV, MSC       NumPy; MSC's reference is the mean of the training rows
                 after the steps before it, each row fitted by lstsq.
  SavGol         scipy.signal.savgol_filter(mode="nearest"), odd windows.
  IndexSelector  column indexing.
  PLS            ikpls 6.1.2 (NumPy, algorithm 1), centred, unscaled.
  PCR            numpy.linalg.svd of the centred training rows.
  MLR            numpy.linalg.lstsq on [1 X].
  scores         crossValidate (runCVFolds.m, finalizeCVScore.m): fold
                 metric on each fold's rows, their mean, the pooled metric
                 of all held-out rows in fold order; with weights, the
                 weighted formulas of metrics.evaluate (rmse, r2, sep, mae
                 written out here); "pooled" or "mean-fold" selection.
  gridSearch     ranks by the selection score, ties by candidate order.
  nestedValidate outer folds; the search (gridSearch, rmse, pooled) on the
                 outer training rows with venetian inner folds of those rows;
                 the best refitted on all outer training rows predicts the
                 outer test rows.
  permutationTest row orders from MATLAB's RandStream('mt19937ar', Seed):
                 NumPy RandomState(seed) (seed 0 read as 5489) is the same
                 generator and rand is random_sample; randperm(stream, n) is
                 argsort(rand(1, n)) (stable), the algorithm of MATLAB's
                 randperm.m, which reproduces the published randperm(6),
                 randperm(8) (MATLAB documentation, fresh session) and
                 rng(0)/rng(1) randperm(10) (MathWorks blog); larger n
                 unchecked against MATLAB. generateRows of
                 permutationTest.m: one randperm per exchangeability block,
                 whole groups moved in their row order.
  randomizationTest  randomizationTest.m: unit sums of the loss
                 differences, every sign pattern (bit j of pattern p flips
                 unit j) when 2^m <= NumPermutations + 1, otherwise
                 rand(stream, rows, m) > 0.5 filled column by column.
"""
import itertools
import json
import pathlib

import ikpls
import numpy as np
import scipy
from ikpls.numpy import PLS
from scipy.signal import savgol_coeffs, savgol_filter

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
CAL_X = np.array(beer["calibration"]["X"], dtype=float)
CAL_Y = np.array(beer["calibration"]["y"], dtype=float)
TEST_X = np.array(beer["test"]["X"], dtype=float)
TEST_Y = np.array(beer["test"]["y"], dtype=float)


def nan_to_none(value):
    if isinstance(value, float) and not np.isfinite(value):
        return None
    if isinstance(value, dict):
        return {k: nan_to_none(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [nan_to_none(v) for v in value]
    if isinstance(value, np.ndarray):
        return nan_to_none(value.tolist())
    if isinstance(value, (np.floating, np.integer)):
        return nan_to_none(value.item())
    return value


# ------------------------------------------------------------------ grids

def parameter_grid(grid):
    names = list(grid)
    lists = [v if isinstance(v, list) else [v] for v in grid.values()]
    # itertools.product varies the last list fastest: reverse the fields.
    return [dict(zip(names, reversed(combo))) for combo in itertools.product(*reversed(lists))]


def step_grid(grid):
    names = list(grid)
    lists = [v if isinstance(v, list) else [v] for v in grid.values()]
    kept = []
    for combo in itertools.product(*reversed(lists)):
        s = dict(zip(names, reversed(combo)))
        w, p, d = s.get("Window", 3), s.get("PolyOrder", 1), s.get("Derivative", 0)
        pad = s.get("PaddingMode", "nearest")
        if d > p or w < 3 or (d == 0 and w % 2 == 0) or p >= w:
            continue
        kept.append((w, p, d, pad))

    def same(a, b):
        return np.allclose(savgol_coeffs(a[0], a[1], deriv=a[2]), savgol_coeffs(b[0], b[1], deriv=b[2]), rtol=0, atol=1e-12)

    out = []
    for k in kept:
        twin = [o for o in kept if o[0] == k[0] and o[2] == k[2] and o[3] == k[3] and o[1] == k[1] - 1]
        if k[3] != "interp" and twin and same(k, twin[0]):
            continue
        out.append({"Window": k[0], "PolyOrder": k[1], "Derivative": k[2], "PaddingMode": k[3]})
    return out


# ------------------------------------------------------------------ models

def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True)


def fit_steps(steps, A):
    """Fit preprocessing `steps` on rows A; return a function of new rows."""
    fitted = []
    current = A
    for step in steps:
        kind = step[0]
        if kind == "msc":
            ref = current.mean(axis=0)

            def f(B, ref=ref):
                coef = np.linalg.lstsq(np.column_stack([np.ones_like(ref), ref]), B.T, rcond=None)[0]
                return (B - coef[0][:, None]) / coef[1][:, None]
        elif kind == "snv":
            f = snv
        elif kind == "sg":
            f = (lambda B, w=step[1], o=step[2], dv=step[3]: savgol_filter(B, w, o, deriv=dv, mode="nearest", axis=1))
        elif kind == "cols":
            f = (lambda B, c=step[1]: B[:, c])
        else:
            raise ValueError(kind)
        fitted.append(f)
        current = f(current)

    def apply(B):
        for f in fitted:
            B = f(B)
        return B
    return apply


def fit_predict(model, Xtr, ytr, Xte, count):
    """count x n_test predictions with 1..count components (1 for MLR)."""
    if model == "pls":
        m = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
        m.fit(Xtr, ytr.reshape(-1, 1), count)
        return m.predict(Xte)[:, :, 0]
    if model == "pcr":
        mean, ym = Xtr.mean(axis=0), ytr.mean()
        U, s, Vt = np.linalg.svd(Xtr - mean, full_matrices=False)
        out = []
        for a in range(1, count + 1):
            b = Vt[:a].T @ ((U[:, :a].T @ (ytr - ym)) / s[:a])
            out.append((Xte - mean) @ b + ym)
        return np.array(out)
    if model == "mlr":
        coef = np.linalg.lstsq(np.column_stack([np.ones(len(Xtr)), Xtr]), ytr, rcond=None)[0]
        return (np.column_stack([np.ones(len(Xte)), Xte]) @ coef)[None, :]
    raise ValueError(model)


def fold_ids(n, method, k):
    if method == "venetian":
        return np.arange(n) % k
    if method == "contiguous":
        return np.repeat(np.arange(k), n // k + (np.arange(k) < n % k))
    raise ValueError(method)


def oof(X, y, folds, steps, model, count):
    out = np.zeros((count, len(y)))
    for f in range(folds.max() + 1):
        held = folds == f
        prep = fit_steps(steps, X[~held])
        out[:, held] = fit_predict(model, prep(X[~held]), y[~held], prep(X[held]), count)
    return out


# ------------------------------------------------------------------ scores

def metric(name, t, p, w=None):
    """metrics.evaluate for one response (weighted: normalised weights)."""
    e = p - t
    if w is None:
        w = np.ones_like(t)
    act = w > 0
    t, p, e, w = t[act], p[act], e[act], w[act] / w[act].sum()
    if name == "rmse":
        return np.sqrt(np.sum(w * e ** 2))
    if name == "mse":
        return np.sum(w * e ** 2)
    if name == "mae":
        return np.sum(w * np.abs(e))
    if name == "r2":
        if len(t) < 2:
            return np.nan
        tm = np.sum(w * t)
        sst = np.sum(w * (t - tm) ** 2)
        sse = np.sum(w * e ** 2)
        if np.all(t == t[0]):
            return 1.0 if sse == 0 else 0.0
        return 1 - sse / sst
    if name == "sep":
        if len(t) < 2:
            return np.nan
        neff = 1 / np.sum(w ** 2)
        return np.sqrt(neff / (neff - 1) * np.sum(w * (e - np.sum(w * e)) ** 2))
    raise ValueError(name)


def cv_score(y, pred, folds, name, aggregation, w=None):
    fold_scores = []
    order = []
    for f in range(folds.max() + 1):
        rows = np.flatnonzero(folds == f)
        order.extend(rows)
        fw = None if w is None else w[rows]
        if fw is not None and not np.any(fw > 0):
            assert aggregation == "pooled"
            fold_scores.append(np.nan)
            continue
        fold_scores.append(metric(name, y[rows], pred[rows], fw))
    order = np.array(order)
    pooled = metric(name, y[order], pred[order], None if w is None else w[order])
    mean = float(np.mean(fold_scores))
    return {"score": pooled if aggregation == "pooled" else mean, "pooled": pooled, "mean": mean, "folds": fold_scores}


MAXIMIZE = {"rmse": False, "mse": False, "mae": False, "sep": False, "r2": True}


def ranks(scores, maximize):
    signed = [-s if maximize else s for s in scores]
    order = sorted(range(len(scores)), key=lambda k: (signed[k], k))
    r = [0] * len(scores)
    for position, k in enumerate(order):
        r[k] = position + 1
    best = order[0]
    return best, r


def step_list(spec):
    out = []
    for s in spec:
        out.append(tuple(s))
    return out


def grid_search(X, y, folds, candidates, scorings):
    """candidates: (steps, model, count). Predictions per candidate and, per
    scoring (name, aggregation, weights), every candidate's scores and ranks."""
    preds = []
    for steps, model, count in candidates:
        preds.append(oof(X, y, folds, steps, model, count)[count - 1])
    results = []
    for name, aggregation, w in scorings:
        scores = [cv_score(y, p, folds, name, aggregation, w) for p in preds]
        best, r = ranks([s["score"] for s in scores], MAXIMIZE[name])
        results.append({"scoring": name, "aggregation": aggregation, "weights": None if w is None else w.tolist(),
                        "scores": scores, "ranks": r, "bestIndex": best})
    return preds, results


def js_steps(steps):
    """The pipeline steps as the port's step specifications."""
    out = []
    for s in steps:
        if s[0] == "snv":
            out.append({"step": "SNV"})
        elif s[0] == "msc":
            out.append({"step": "MSC"})
        elif s[0] == "sg":
            out.append({"step": "SavGol", "Window": s[1], "PolyOrder": s[2], "Derivative": s[3]})
        elif s[0] == "cols":
            out.append({"step": "IndexSelector", "Features": list(s[1])})
    return out


def grid_case(name, X, y, method, k, candidates, scorings):
    folds = fold_ids(len(y), method, k)
    preds, results = grid_search(X, y, folds, candidates, scorings)
    return {
        "name": name, "split": {"method": method, "folds": k}, "foldIds": folds.tolist(),
        "candidates": [{"steps": js_steps(s), "model": m, "components": c} for s, m, c in candidates],
        "predictions": [p.tolist() for p in preds],
        "scorings": results,
    }


# ------------------------------------------------------------------ nested

def nested_case(name, X, y, outer_method, outer_k, inner_k, candidates):
    outer = fold_ids(len(y), outer_method, outer_k)
    folds = []
    predicted = np.zeros(len(y))
    order = []
    for f in range(outer_k):
        train = np.flatnonzero(outer != f)
        test = np.flatnonzero(outer == f)
        inner = fold_ids(len(train), "venetian", inner_k)
        _, results = grid_search(X[train], y[train], inner, candidates, [("rmse", "pooled", None)])
        best = results[0]["bestIndex"]
        steps, model, count = candidates[best]
        prep = fit_steps(steps, X[train])
        p = fit_predict(model, prep(X[train]), y[train], prep(X[test]), count)[count - 1]
        predicted[test] = p
        order.extend(test)
        folds.append({"bestIndex": best, "innerFoldIds": inner.tolist(), "score": metric("rmse", y[test], p),
                      "innerScores": [s["score"] for s in results[0]["scores"]]})
    order = np.array(order)
    pooled = metric("rmse", y[order], predicted[order])
    return {"name": name, "outer": {"method": outer_method, "folds": outer_k}, "inner": {"method": "venetian", "folds": inner_k},
            "candidates": [{"steps": js_steps(s), "model": m, "components": c} for s, m, c in candidates],
            "outerFolds": folds, "predictions": predicted.tolist(), "pooledScore": pooled,
            "meanScore": float(np.mean([f["score"] for f in folds]))}


# ------------------------------------------------------------------ permutations

def matlab_stream(seed):
    return np.random.RandomState(5489 if seed == 0 else seed)


def randperm(stream, n):
    return np.argsort(stream.random_sample(n), kind="stable")


def codes(labels):
    seen = {}
    return np.array([seen.setdefault(v, len(seen)) for v in labels])


def generate_rows(stream, n, blocks, groups):
    unit_rows = [np.flatnonzero(groups == u) for u in range(groups.max() + 1)]
    unit_blocks = np.array([blocks[r[0]] for r in unit_rows])
    rows = np.arange(n)
    for block in np.unique(unit_blocks):
        targets = np.flatnonzero(unit_blocks == block)
        sources = targets[randperm(stream, len(targets))]
        for target, source in zip(targets, sources):
            rows[unit_rows[target]] = unit_rows[source]
    return rows


def permutation_case(name, X, y, method, k, steps, count, count_perms, seed, blocks=None, groups=None):
    n = len(y)
    folds = fold_ids(n, method, k)
    b = np.zeros(n, int) if blocks is None else codes(blocks)
    g = np.arange(n) if groups is None else codes(groups)
    stream = matlab_stream(seed)

    def statistic(response):
        return cv_score(response, oof(X, response, folds, steps, "pls", count)[count - 1], folds, "rmse", "pooled")["score"]

    observed = statistic(y)
    rows, null = [], []
    for _ in range(count_perms):
        r = generate_rows(stream, n, b, g)
        rows.append(r.tolist())
        null.append(statistic(y[r]))
    extreme = int(np.sum(np.array(null) <= observed))
    return {"name": name, "X": X.tolist() if X.shape[0] <= 20 else None, "split": {"method": method, "folds": k},
            "steps": js_steps(steps), "components": count, "numPermutations": count_perms, "seed": seed,
            "blocks": None if blocks is None else list(blocks), "groups": None if groups is None else list(groups),
            "permutations": rows, "observed": observed, "null": null, "extremeCount": extreme,
            "pValue": (1 + extreme) / (1 + count_perms)}


def randomization(y, a, b, groups=None, loss="squared", tail="both", num=1999, seed=2300):
    n = len(y)
    la, lb = ((a - y) ** 2, (b - y) ** 2) if loss == "squared" else (np.abs(a - y), np.abs(b - y))
    diff = lb - la
    code = np.arange(n) if groups is None else codes(groups)
    m = code.max() + 1
    unit = np.zeros(m)
    np.add.at(unit, code, diff)
    stat = unit.sum() / n
    exact = 2 ** m <= num + 1
    if exact:
        p = np.arange(2 ** m)
        signs = 1 - 2 * ((p[:, None] >> np.arange(m)[None, :]) & 1)
        null = signs @ unit / n
    else:
        stream = matlab_stream(seed)
        null = np.zeros(num)
        block = max(1, 2_000_000 // m)
        for first in range(0, num, block):
            rows = min(block, num - first)
            draws = stream.random_sample(rows * m).reshape(m, rows).T   # column by column
            null[first:first + rows] = (2 * (draws > 0.5) - 1) @ unit / n
    slack = 1e-12 * np.abs(unit).sum() / n
    if tail == "both":
        extreme = np.abs(null) >= abs(stat) - slack
    elif tail == "left":
        extreme = null <= stat + slack
    else:
        extreme = null >= stat - slack
    pv = extreme.sum() / len(null) if exact else (extreme.sum() + 1) / (len(null) + 1)
    sa, sb = la.mean(), lb.mean()
    if loss == "squared":
        sa, sb = np.sqrt(sa), np.sqrt(sb)
    return {"options": {"groups": None if groups is None else list(groups), "loss": loss, "tail": tail,
                        "numPermutations": num, "seed": seed},
            "pValue": float(pv), "difference": stat, "scoreA": sa, "scoreB": sb, "numUnits": int(m),
            "numPermutations": int(len(null)), "exact": bool(exact), "null": null.tolist()}


def main():
    out = {"versions": {"numpy": np.__version__, "scipy": scipy.__version__, "ikpls": ikpls.__version__}}
    out["parameterGrid"] = [
        {"grid": g, "expect": parameter_grid(g)}
        for g in [{"window": [7, 11, 15], "components": [2, 3], "method": ["snv", "msc"]},
                  {"single": 5, "list": [1, 2, 3, 4]}]
    ]
    out["stepGrid"] = [
        {"grid": g, "expect": step_grid(g)}
        for g in [{"Window": [5, 7, 9, 11], "PolyOrder": [1, 2, 3, 4], "Derivative": [0, 1, 2]},
                  {"Window": [3, 4, 5, 6, 7], "PolyOrder": [0, 1, 2], "Derivative": [0, 1]},
                  {"Window": [7, 9], "PolyOrder": [2, 3, 4], "Derivative": [1, 2], "PaddingMode": ["nearest", "interp"]}]
    ]

    # gridSearch on beer.
    weights = 1.0 + (np.arange(len(CAL_Y)) % 3)
    weights_zero = weights.copy()
    weights_zero[np.arange(len(CAL_Y)) % 5 == 2] = 0.0   # fold 2 of 5 venetian folds carries no weight
    sg = [([("snv",), ("sg", w, 2, 1)], "pls", c) for c in range(2, 7) for w in (7, 11, 15)]
    out["gridSearch"] = [
        grid_case("snvSavgolPls", CAL_X, CAL_Y, "venetian", 5, sg,
                  [("rmse", "pooled", None), ("rmse", "mean-fold", None), ("r2", "pooled", None),
                   ("sep", "pooled", None), ("mae", "mean-fold", None), ("rmse", "pooled", weights),
                   ("rmse", "mean-fold", weights), ("r2", "pooled", weights_zero)]),
        grid_case("mscPcrAndPls", CAL_X, CAL_Y, "contiguous", 4,
                  [([("msc",)], model, c) for model in ("pcr", "pls") for c in range(1, 7)],
                  [("rmse", "pooled", None), ("r2", "mean-fold", None)]),
        grid_case("snvSelectedMlr", CAL_X, CAL_Y, "venetian", 5,
                  [([("snv",), ("cols", cols)], "mlr", 1) for cols in ([200, 400, 600], [150, 350, 550, 750], [100, 300, 500, 700, 900])],
                  [("rmse", "pooled", None)]),
    ]

    out["nestedValidate"] = [
        nested_case("snvAndDerivativePls", CAL_X, CAL_Y, "venetian", 4, 3,
                    [(steps, "pls", c) for steps in ([("snv",)], [("snv",), ("sg", 11, 2, 1)]) for c in range(1, 9)]),
        nested_case("mscPls", CAL_X, CAL_Y, "contiguous", 5, 4, [([("msc",)], "pls", c) for c in range(1, 7)]),
    ]

    t = np.arange(1, 13)
    small_X = np.column_stack([t, np.sin(t)]).astype(float)
    small_y = t + 0.1 * np.cos(t)
    n = len(CAL_Y)
    out["permutationTest"] = [
        permutation_case("snvPls3", CAL_X, CAL_Y, "venetian", 5, [("snv",)], 3, 49, 7),
        permutation_case("blocksAndPairs", CAL_X, CAL_Y, "contiguous", 4, [("snv",)], 2, 19, 11,
                         blocks=[int(i // 20) for i in range(n)], groups=[int(i // 2) for i in range(n)]),
        permutation_case("patworksCrossValidateTest", small_X, small_y, "venetian", 3, [], 1, 99, 3),
    ]
    out["permutationTest"][2]["X"] = small_X.tolist()
    out["permutationTest"][2]["y"] = small_y.tolist()

    def fit_pls_predict(count):
        prep = fit_steps([("snv",)], CAL_X)
        return fit_predict("pls", prep(CAL_X), CAL_Y, prep(TEST_X), count)[count - 1]

    pa, pb = fit_pls_predict(2), fit_pls_predict(4)
    pairs = [int(i // 2) for i in range(len(TEST_Y))]
    quads = [f"q{i // 4}" for i in range(len(TEST_Y))]
    cases = [
        ("beerPls2VsPls4", {}),
        ("absoluteLeft", {"loss": "absolute", "tail": "left", "num": 99, "seed": 5}),
        ("pairsExact", {"groups": pairs}),
        ("quadsRight", {"groups": quads, "tail": "right"}),
        ("seed0", {"num": 150, "seed": 0}),
    ]
    out["randomizationTest"] = {
        "y": TEST_Y.tolist(), "a": pa.tolist(), "b": pb.tolist(),
        "cases": [{"name": name, **randomization(TEST_Y, pa, pb, **kw)} for name, kw in cases],
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/workflows_reference.json"
    target.write_text(json.dumps(nan_to_none(out)) + "\n")
    print(f"wrote {target.name}: {len(out['gridSearch'])} grids, {len(out['nestedValidate'])} nested, "
          f"{len(out['permutationTest'])} permutation, {len(cases)} randomization cases")


if __name__ == "__main__":
    main()

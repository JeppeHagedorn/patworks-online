#!/usr/bin/env python3
"""Independent reference for the four functions that explain a model.

    python3 -I tools/make_explain_reference.py      (a few seconds)

Writes crates/patworks-core/tests/fixtures/explain_reference.json, read by
crates/patworks-core/tests/explain.rs and tools/check_explain.mjs. NumPy only,
written from the definitions and from what the help texts of PATworks'
functions fix; nothing here shares code with the port.

  orders      numpy.random.RandomState(seed) is mt19937 with the seeding of
              MATLAB's RandStream('mt19937ar', 'Seed', seed) (where seed 0
              stands for 5489), random_sample() its 53-bit rand. An order of n
              is the stable argsort of n of them, one stream through all
              repeats, block after block. That MATLAB's randperm does this is
              known for n up to 10 only (crate::permutation).
  importance  SNV and a PLS model by the NIPALS algorithm of the textbooks
              (Wold, Sjostrom and Eriksson 2001) on the 40 calibration spectra
              of beer (web/data/beer.json); the 20 test spectra are shuffled,
              in 20 bands of about equal width, and in some single variables.
  shapley     the same model. Bands of 20 test spectra against the 40
              calibration spectra, every coalition predicted by itself. And 5
              bands of two spectra, where all 32 coalitions can be predicted:
              the Shapley values by their definition, a weighted sum over the
              coalitions, without any order drawn.
  quantiles   type 7 of Hyndman and Fan in fractions, without rounding; also
              for values that many rows share.
  dependence  the same model. Every one of the 20 test spectra predicted with
              one wavelength at each value of a grid (Friedman 2001; Goldstein
              et al. 2015), spectrum by spectrum.
  effects     the same model and the 40 calibration spectra. Apley and Zhu
              (2020), section 3: within a bin the mean change of the
              prediction between its edges, for the spectra in it, one at a
              time; the sums of these at the edges, at the middle of a bin
              their mean, minus the mean over the spectra. With own edges
              that leave bins empty each run of bins has a mean of its own,
              as PATworks has it (the paper has no empty bins).
"""
import fractions
import itertools
import json
import math
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
beer = json.loads((ROOT / "web/data/beer.json").read_text())
CAL, TEST = (np.array(beer[role]["X"], float).reshape(-1, len(beer["axis"])) for role in ("calibration", "test"))
Y, Y_TEST = (np.array(beer[role]["y"], float) for role in ("calibration", "test"))
P = CAL.shape[1]


def stream(seed):
    return np.random.RandomState(5489 if seed == 0 else seed)


def randperm(draws, n):
    return np.argsort(draws.random_sample(n), kind="stable")


def row_orders(blocks, repeats, seed):
    draws, blocks, orders = stream(seed), np.asarray(blocks), []
    for _ in range(repeats):
        order = np.zeros(len(blocks), int)
        for block in np.unique(blocks):
            members = np.flatnonzero(blocks == block)
            order[members] = members[randperm(draws, len(members))]
        orders.append(order)
    return orders


def group_orders(groups, permutations, seed):
    draws = stream(seed)
    return [randperm(draws, groups) for _ in range(permutations)]


def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)


def pls(X, y, components):
    """NIPALS: the regression vector and the offset."""
    E, f, W, L, q = X - X.mean(axis=0), y - y.mean(), [], [], []
    for _ in range(components):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        load, share = E.T @ t / (t @ t), f @ t / (t @ t)
        E, f = E - np.outer(t, load), f - share * t
        W.append(w), L.append(load), q.append(share)
    W, L = np.array(W).T, np.array(L).T
    b = W @ np.linalg.solve(L.T @ W, np.array(q))
    return b, y.mean() - X.mean(axis=0) @ b


B, OFFSET = pls(snv(CAL), Y, 4)


def predict(X):
    return snv(X) @ B + OFFSET


def bands(count):
    """`count` bands that cover the spectrum, as [first, one past the last]."""
    edges = [math.floor(k * P / count + 0.5) for k in range(count + 1)]
    return [[a, b] for a, b in zip(edges, edges[1:])]


def rmse(y, p, w=None):
    return math.sqrt(np.average((p - y) ** 2, weights=w))


def r2(y, p, w=None):
    return 1 - np.average((p - y) ** 2, weights=w) / np.average((y - np.average(y, weights=w)) ** 2, weights=w)


def importance(name, groups, repeats, seed, metric, maximize, blocks=None, weights=None):
    orders = row_orders(blocks if blocks is not None else [0] * len(TEST), repeats, seed)
    baseline = metric(Y_TEST, predict(TEST), weights)
    scores = []
    for first, end in groups:
        row = []
        for order in orders:
            X = TEST.copy()
            X[:, first:end] = TEST[order, first:end]
            row.append(metric(Y_TEST, predict(X), weights))
        scores.append(row)
    change = (np.array(scores) - baseline) * (-1 if maximize else 1)
    return {
        "name": name, "groups": groups, "numRepeats": repeats, "seed": seed, "scoring": metric.__name__, "direction": "maximize" if maximize else "minimize",
        "rowBlocks": blocks, "weights": weights, "baselineScore": baseline, "permutedScores": scores, "importance": change.tolist(),
        "meanImportance": change.mean(axis=1).tolist(), "standardDeviation": (change.std(axis=1, ddof=1) if repeats > 1 else np.zeros(len(groups))).tolist(),
        "rowPermutations": [order.tolist() for order in orders],
    }


def coalition(row, background, groups, taken):
    """The mean prediction of the background with the bands `taken` from `row`."""
    X = background.copy()
    for g in taken:
        X[:, groups[g][0]:groups[g][1]] = row[groups[g][0]:groups[g][1]]
    return predict(X).mean()


def shapley(name, queries, background, count, permutations, seed):
    groups, orders = bands(count), group_orders(count, permutations, seed)
    rows, base = TEST[:queries], CAL[:background]
    means = np.array([[[coalition(row, base, groups, order[: k + 1]) for k in range(count - 1)] for row in rows] for order in orders])
    parts = np.zeros((permutations, queries, count))
    prediction, start = predict(rows), predict(base).mean()
    for k, order in enumerate(orders):
        path = np.column_stack([np.full(queries, start), means[k], prediction])
        parts[k][:, order] = np.diff(path, axis=1)
    values = parts.mean(axis=0)
    return {
        "name": name, "queries": queries, "background": background, "groups": groups, "numPermutations": permutations, "seed": seed,
        "baseValue": start, "prediction": prediction.tolist(), "values": values.tolist(), "standardDeviation": parts.std(axis=0, ddof=1).tolist(),
        "meanAbsoluteValue": np.abs(values).mean(axis=0).tolist(), "groupOrders": [order.tolist() for order in orders],
    }, means


def exact(queries, background, count):
    """Shapley's definition: over all coalitions without the band, weighted by the share of the orders in which they come before it."""
    groups, base, rows = bands(count), CAL[:background], []
    for row in TEST[:queries]:
        worth = {taken: coalition(row, base, groups, taken) for size in range(count + 1) for taken in itertools.combinations(range(count), size)}
        values = []
        for g in range(count):
            without = [taken for taken in worth if g not in taken]
            values.append(math.fsum(math.factorial(len(s)) * math.factorial(count - len(s) - 1) / math.factorial(count) * (worth[tuple(sorted((*s, g)))] - worth[s]) for s in without))
        rows.append({"worth": [[list(taken), v] for taken, v in worth.items()], "values": values})
    return {"queries": queries, "background": background, "groups": groups, "rows": rows}


def quantiles(values, count):
    """`count` quantiles from the least to the greatest, every value once, exact until the last rounding."""
    exact, found = [fractions.Fraction(v) for v in sorted(values)], []
    for k in range(count):
        place = fractions.Fraction(k * (len(exact) - 1), count - 1)
        at = math.floor(place)
        value = exact[at] if place == at else exact[at] + (place - at) * (exact[at + 1] - exact[at])
        found.append(float(value))
    return sorted(set(found))


def with_value(row, column, value):
    X = row.copy()
    X[column] = value
    return predict(X[None, :])[0]


def dependence(name, column, grid=None, points=15):
    grid = quantiles(TEST[:, column], points) if grid is None else grid
    ice = np.array([[with_value(row, column, value) for value in grid] for row in TEST])
    return {"name": name, "feature": column, "numGridPoints": points, "grid": grid, "ice": ice.tolist(), "partialDependence": ice.mean(axis=0).tolist()}


def effects(name, column, count=10, edges=None):
    own, values = edges is not None, CAL[:, column]
    edges = edges if own else quantiles(values, count + 1)
    k = len(edges) - 1
    inside = [(values >= edges[b]) & ((values < edges[b + 1]) if b < k - 1 else (values <= edges[b + 1])) for b in range(k)]
    counts = [int(rows.sum()) for rows in inside]
    assert sum(counts) == len(CAL)
    change = [np.mean([with_value(row, column, edges[b + 1]) - with_value(row, column, edges[b]) for row in CAL[inside[b]]]) if counts[b] else None for b in range(k)]
    middle, segment, run, height = [None] * k, [0] * k, 0, 0.0
    for b in range(k):
        if not counts[b]:
            continue
        if b == 0 or not counts[b - 1]:
            run, height = run + 1, 0.0
        segment[b], middle[b] = run, (height + height + change[b]) / 2
        height += change[b]
    for r in range(1, run + 1):
        members = [b for b in range(k) if segment[b] == r]
        mean = np.average([middle[b] for b in members], weights=[counts[b] for b in members])
        for b in members:
            middle[b] -= mean
    return {"name": name, "feature": column, "numBins": count, "ownEdges": own, "edges": edges, "binCenters": [(a + b) / 2 for a, b in zip(edges, edges[1:])], "binCounts": counts, "localDifferences": change, "effects": middle, "segment": segment}


def main() -> None:
    weights = [float(1 + k % 3) for k in range(len(TEST))]
    blocks = [[3, 1, 2][k % 3] for k in range(len(TEST))]
    many, _ = shapley("20 bands of 20 spectra", 20, 40, 20, 8, 2300)
    few, means = shapley("5 bands of 2 spectra", 2, 10, 5, 6, 11)
    strongest = int(np.argmax(CAL.std(axis=0)))
    low, high = CAL[:, 400].min(), CAL[:, 400].max()
    gaps = sorted(CAL[:, 400])
    # Two edges in the widest gap between two spectra: an empty bin between them.
    wide = max(range(len(gaps) - 1), key=lambda i: gaps[i + 1] - gaps[i])
    a, b = gaps[wide], gaps[wide + 1]
    own = [float(v) for v in [low - 0.1, (low + a) / 2, a + (b - a) / 3, b - (b - a) / 3, (b + high) / 2, high + 0.05]]
    tied = [float(min(k, 63) if k < 80 else k) for k in range(91)]
    out = {
        "note": "Made by tools/make_explain_reference.py (NumPy). Rows, columns and groups count from 0; a band is [first, one past the last].",
        "orders": {
            "rows": [{"blocks": b, "repeats": r, "seed": s, "orders": [o.tolist() for o in row_orders(b, r, s)]} for b, r, s in [([0] * 40, 3, 2300), ([0] * 7, 2, 0), ([2, 0, 2, 1, 0, 0, 2, 1, 1, 0, 2], 4, 4294967295), ([0], 2, 5)]],
            "groups": [{"groups": g, "permutations": b, "seed": s, "orders": [o.tolist() for o in group_orders(g, b, s)]} for g, b, s in [(20, 8, 2300), (32, 3, 0), (1, 2, 9)]],
        },
        "importance": [
            importance("20 bands, rmse", bands(20), 5, 2300, rmse, False),
            importance("5 bands within blocks, r2, weighted", bands(5), 4, 91, r2, True, blocks, weights),
            importance("single variables, one repeat", [[k, k + 1] for k in range(0, P, 115)], 1, 7, rmse, False),
        ],
        "shapley": [many, {**few, "means": means.tolist()}],
        "exact": exact(2, 10, 5),
        "quantiles": [{"values": v, "count": c, "quantiles": quantiles(v, c)} for v, c in [([3.0, 1.0, 2.0, 10.0], 4), ([3.0, 1.0, 2.0, 10.0], 8), ([0.0, 0.0, 0.0, 1.0, 1.0, 2.0, 2.0, 2.0], 8), ([7.0] * 6, 15), ([-0.5], 5), (tied, 11), (CAL[:, strongest].tolist(), 15)]],
        "dependence": [dependence("the wavelength that varies most, 15 quantiles", strongest), dependence("own values, some beyond the data", 700, grid=[-0.5, 0.0, 0.25, 1.5], points=4)],
        "effects": [effects("the wavelength that varies most, 10 bins", strongest), effects("40 bins, one spectrum in most", 600, count=40), effects("own edges with an empty bin", 400, edges=own)],
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/explain_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}, {target.stat().st_size / 1e3:.0f} kB")


if __name__ == "__main__":
    main()

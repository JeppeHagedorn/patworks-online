#!/usr/bin/env python3
"""Independent reference for Kennard-Stone and DUPLEX sample selection.

    python3 -I tools/make_sample_selection_reference.py

Written from the published algorithms, not from PATworks' code:

- Kennard & Stone (1969), Technometrics 11:137-148: start with the two
  samples farthest apart; then repeatedly add the sample whose distance to
  its nearest selected sample is largest.
- Snee (1977), Technometrics 19:415-428, DUPLEX: the two samples farthest
  apart start the first (calibration) set, the two farthest apart of the
  rest start the second (test) set; then the sets take turns, each adding the
  remaining sample farthest from its nearest member, until the calibration
  set has `count` samples and the test set the rest.

Distances are Euclidean, from direct differences (no |a|^2 + |b|^2 - 2ab),
computed with NumPy broadcasting. The conventions where the papers leave a
choice are PATworks' documented ones (selectSamples.m help text and its
tests): ties go to the earlier sample (np.argmax; for the farthest pair the
first (i, j), i < j, in row order); one sample is the one farthest from the
centroid; with one test sample wanted, DUPLEX's test set starts with the
remaining sample farthest from the remaining samples' mean; Scale divides
each column by its standard deviation (ddof 1, a spread <= eps counting as
1); with groups, whole groups are selected through their mean spectra, in
order of first appearance.

Data: the 60 beer spectra (web/data/beer.json, calibration rows then test
rows, as the JS dataset orders them), raw, after SNV, as 5 PCA scores of
the SNV spectra, and the extract values alone; synthetic data stored in the
fixture (Gaussian, an exact grid full of ties, duplicated rows). Writes
crates/patworks-core/tests/fixtures/sample_selection_reference.json, read by
crates/patworks-core/tests/sample_selection_reference.rs and
tools/check_wasm.mjs. Only indices are stored (0-based).
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "crates/patworks-core/tests/fixtures/sample_selection_reference.json"
beer = json.loads((ROOT / "web/data/beer.json").read_text())
X_beer = np.array(beer["calibration"]["X"] + beer["test"]["X"], dtype=float)
y_beer = np.array(beer["calibration"]["y"] + beer["test"]["y"], dtype=float)


# ------------------------------------------------------------ the algorithms

def squared_distances(Z):
    diff = Z[:, None, :] - Z[None, :, :]
    return np.einsum("ijk,ijk->ij", diff, diff)


def farthest_pair(D, candidates):
    """First (i, j), i < j in the order of `candidates`, with the largest distance."""
    sub = D[np.ix_(candidates, candidates)].copy()
    sub[np.tril_indices(len(candidates))] = -np.inf
    flat = int(np.argmax(sub))  # row-major: first i, then first j
    i, j = divmod(flat, len(candidates))
    return [candidates[i], candidates[j]]


def farthest_from_set(D, members, taken):
    """The sample not yet taken whose nearest member is farthest away."""
    nearest = D[:, members].min(axis=1)
    nearest[taken] = -np.inf
    return int(np.argmax(nearest))


def kennard_stone(Z, k):
    n = len(Z)
    if k == 0:
        return []
    if k == 1:
        return [int(np.argmax(((Z - Z.mean(axis=0)) ** 2).sum(axis=1)))]
    D = squared_distances(Z)
    chosen = farthest_pair(D, list(range(n)))
    taken = np.zeros(n, bool)
    taken[chosen] = True
    while len(chosen) < k:
        nxt = farthest_from_set(D, chosen, taken)
        chosen.append(nxt)
        taken[nxt] = True
    return chosen


def duplex(Z, k):
    n = len(Z)
    if k == 0:
        return []
    D = squared_distances(Z)
    taken = np.zeros(n, bool)
    if k == 1:
        cal = [int(np.argmax(((Z - Z.mean(axis=0)) ** 2).sum(axis=1)))]
    else:
        cal = farthest_pair(D, list(range(n)))
    taken[cal] = True
    want_test = n - k
    rest = [i for i in range(n) if not taken[i]]
    if want_test == 0:
        test = []
    elif want_test == 1:
        local = Z[rest] - Z[rest].mean(axis=0)
        test = [rest[int(np.argmax((local ** 2).sum(axis=1)))]]
    else:
        test = farthest_pair(D, rest)
    taken[test] = True
    while len(cal) < k or len(test) < want_test:
        if len(cal) < k:
            nxt = farthest_from_set(D, cal, taken)
            cal.append(nxt)
            taken[nxt] = True
        if len(test) < want_test:
            nxt = farthest_from_set(D, test, taken)
            test.append(nxt)
            taken[nxt] = True
    return cal


def select(X, k, method, scale=False, groups=None, included=None):
    """Selected rows in pick order, as PATworks' SelectionOrder (0-based)."""
    n = len(X)
    eligible = list(range(n)) if included is None else sorted(included)
    if groups is None:
        units = [[i] for i in eligible]
    else:
        labels = list(dict.fromkeys(groups))  # first appearance
        units = [[i for i in range(n) if groups[i] == g] for g in labels]
        units = [u for u in units if u[0] in eligible]
    Z = np.array([X[u].mean(axis=0) for u in units])
    if scale and len(Z) > 1:
        sd = Z.std(axis=0, ddof=1)
        sd[sd <= np.finfo(float).eps] = 1.0
        Z = (Z - Z.mean(axis=0)) / sd
    order = (duplex if method == "duplex" else kennard_stone)(Z, k)
    return [row for u in order for row in units[u]], eligible


# ------------------------------------------------------------ data

def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)


def pca_scores(X, a):
    Xc = X - X.mean(axis=0)
    U, s, _ = np.linalg.svd(Xc, full_matrices=False)
    return U[:, :a] * s[:a]


rng = np.random.default_rng(20261217)
gauss = rng.standard_normal((50, 8)) * np.array([1, 2, 3, 0.5, 1, 1, 4, 0.1])
grid = np.array([[a, b] for a in range(-4, 5) for b in range(-4, 5)], dtype=float)
grid = grid[rng.permutation(len(grid))]
distinct = rng.standard_normal((6, 3))
duplicated = distinct[[0, 1, 2, 3, 4, 5, 2, 0, 5, 1, 3, 3, 4, 0]]

datasets = {
    "beer": X_beer,
    "beer-snv": snv(X_beer),
    "beer-snv-scores5": pca_scores(snv(X_beer), 5),
    "beer-y": y_beer[:, None],
    "gauss": gauss,
    "grid": grid,
    "duplicated": duplicated,
}
stored = {"gauss": gauss, "grid": grid, "duplicated": duplicated}

cases = []


def add(data, method, count, scale=False, groups=None, included=None):
    order, eligible = select(datasets[data], count, method, scale, groups, included)
    indices = sorted(order)
    cases.append({
        "data": data,
        "method": method,
        "count": count,
        "scale": scale,
        "groups": groups,
        "included": included,
        "order": order,
        "indices": indices,
        "test": [i for i in eligible if i not in set(order)],
    })


for k in [1, 2, 3, 5, 10, 20, 40, 59, 60]:
    add("beer", "kennard-stone", k)
for k in [1, 2, 3, 10, 20, 30, 40, 57, 58, 59, 60]:
    add("beer", "duplex", k)
for method in ["kennard-stone", "duplex"]:
    add("beer", method, 20, scale=True)
    add("beer-snv", method, 20)
    add("beer-snv-scores5", method, 15)
    add("beer-y", method, 10)
    # Calibration rows only (the help text's example), and groups of three
    # consecutive rows (twenty "batches") with the last batch excluded.
    add("beer", method, 15, included=list(range(40)))
    add("beer", method, 6, groups=[f"B{i // 3 + 1}" for i in range(60)], included=list(range(57)))
    for k in [1, 2, 7, 25, 48, 49, 50]:
        add("gauss", method, k)
    add("gauss", method, 12, scale=True)
    for k in [2, 5, 10, 30, 79, 81]:
        add("grid", method, k)
    for k in [3, 6, 9, 14]:
        add("duplicated", method, k)

fixture = {
    "description": "Kennard-Stone and DUPLEX selections from an independent NumPy "
    "implementation (tools/make_sample_selection_reference.py); indices 0-based; "
    "order is the pick order (PATworks SelectionOrder), indices ascending, test the "
    "eligible rows not selected.",
    "versions": {"numpy": np.__version__},
    "beer": "web/data/beer.json, calibration rows then test rows, raw spectra; "
    "beer-snv: SNV (population SD); beer-snv-scores5: scores of a 5-component "
    "centred PCA of the SNV spectra; beer-y: the extract values as one column",
    "datasets": {name: [[float(v) for v in row] for row in A] for name, A in stored.items()},
    "cases": cases,
}
OUT.write_text(json.dumps(fixture, separators=(",", ":")) + "\n")
print(f"{len(cases)} cases -> {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes)")

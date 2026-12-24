#!/usr/bin/env python3
"""Independent Python reference for the model-selection completions:
makeSplits designs, crossValidate of any design, plsPathSearch with a score
tolerance, and the cross-validation designs of PATworks' demo.

    python3 -I tools/make_modelsel_reference.py

Writes crates/patworks-core/tests/fixtures/modelsel_reference.json, read by
crates/patworks-core/tests/modelsel_reference.rs and tools/check_modelsel.mjs.
Written from PATworks' makeSplits.m (commit b882c28) and MATLAB's
documented random streams, sharing no code with the port:

  stream      RandStream('mt19937ar', Seed=s): NumPy RandomState(s) (seed 0
              read as 5489) is the same generator and rand is random_sample.
  randperm    randperm(stream, n): argsort(rand(1, n), stable), MATLAB's
              randperm.m algorithm (see make_workflow_reference.py for what
              this reproduces of MATLAB's published outputs).
  designs     makeSplits.m: units are rows or groups (codes in order of first
              appearance); per class (Labels) the units in randperm order,
              then sorted largest first (stable), a randperm fold priority,
              each unit to the fold with the least class load, then least
              total load, first in priority order. Holdout: per class
              max(1, min(m - 1, round(fraction m))) units of randperm(m).
              Venetian / contiguous within each class; locks then repair of
              empty folds (applyLocks); time windows and group-time windows
              over batch boundaries.
  PLS         ikpls (NumPy, algorithm 1), centred, unscaled (PLS() default).
  SNV         NumPy.
  scores      RMSE of all held-out appearances in split order (pooled) and
              per split; plsPathSearch's ScoreTolerance: the fewest
              components whose pooled RMSECV is within T (absolute) of the
              best, and among those the lowest.
"""
import json
import pathlib

import numpy as np
from ikpls.numpy import PLS

ROOT = pathlib.Path(__file__).resolve().parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
CAL_X = np.array(beer["calibration"]["X"], dtype=float)
CAL_Y = np.array(beer["calibration"]["y"], dtype=float)


def stream(seed):
    return np.random.RandomState(5489 if seed == 0 else seed)


def randperm(rs, n):
    return np.argsort(rs.random_sample(n), kind="stable")


def codes(values):
    seen = {}
    return np.array([seen.setdefault(v, len(seen)) for v in values], dtype=int)


def kfold_units(sizes, labels, k, rs):
    """foldAssignments of makeSplits.m (0-based units and folds)."""
    m = len(sizes)
    labels = np.zeros(m, dtype=int) if labels is None else labels
    out = np.zeros(m, dtype=int)
    total = np.zeros(k)
    for c in range(labels.max() + 1):
        units = np.flatnonzero(labels == c)
        order = units[randperm(rs, len(units))]
        order = order[np.argsort(-sizes[order], kind="stable")]
        priority = randperm(rs, k)
        load = np.zeros(k)
        for u in order:
            cand = np.flatnonzero(load == load.min())
            cand = cand[total[cand] == total[cand].min()]
            choice = next(f for f in priority if f in cand)
            out[u] = choice
            load[choice] += sizes[u]
            total[choice] += sizes[u]
    return out


def unit_view(n, groups, labels):
    units = np.arange(n) if groups is None else codes(groups)
    count = units.max() + 1
    sizes = np.bincount(units, minlength=count).astype(float)
    ul = None
    if labels is not None:
        lab = codes(labels)
        ul = np.array([lab[units == u][0] for u in range(count)])
    return units, count, sizes, ul


def splits_from_assign(units, assign, k):
    rows = np.arange(len(units))
    return [{"train": rows[assign[units] != f].tolist(), "test": rows[assign[units] == f].tolist()} for f in range(k)]


def kfold(n, k=5, seed=2300, groups=None, labels=None, repeats=1):
    units, count, sizes, ul = unit_view(n, groups, labels)
    rs = stream(seed)
    out = []
    for _ in range(repeats):
        out += splits_from_assign(units, kfold_units(sizes, ul, k, rs), k)
    return out


def holdout(n, fraction=0.2, seed=2300, groups=None, labels=None, repeats=1):
    units, count, sizes, ul = unit_view(n, groups, labels)
    ul = np.zeros(count, dtype=int) if ul is None else ul
    rs = stream(seed)
    out = []
    rows = np.arange(n)
    for _ in range(repeats):
        chosen = []
        for c in range(ul.max() + 1):
            members = np.flatnonzero(ul == c)
            m = len(members)
            number = max(1, min(m - 1, int(np.floor(fraction * m + 0.5))))
            chosen += members[randperm(rs, m)[:number]].tolist()
        test = np.isin(units, chosen)
        out.append({"train": rows[~test].tolist(), "test": rows[test].tolist()})
    return out


def venetian_locked(n, k, groups, labels, locks):
    """Class-wise venetian blinds over units, then applyLocks (1-based locks)."""
    units, count, sizes, ul = unit_view(n, groups, labels)
    assign = np.zeros(count, dtype=int)
    for c in range(ul.max() + 1):
        members = np.flatnonzero(ul == c)
        assign[members] = np.arange(len(members)) % k
    lock = np.zeros(count, dtype=int)
    for r, v in enumerate(locks):
        lock[units[r]] = max(lock[units[r]], v)
    assign[lock > 0] = lock[lock > 0] - 1
    for c in range(ul.max() + 1):
        members = ul == c
        loads = np.bincount(assign[members], minlength=k)
        for empty in np.flatnonzero(loads == 0):
            free = np.flatnonzero(members & (lock == 0) & (loads[assign] > 1))
            donor_loads = loads[assign[free]]
            unit = free[np.flatnonzero(donor_loads == donor_loads.max())[-1]]
            loads[assign[unit]] -= 1
            assign[unit] = empty
            loads[empty] = 1
    return splits_from_assign(units, assign, k)


def group_time(groups, k, initial, block, gap):
    g = codes(groups)
    n = len(g)
    bounds = [0] + [i for i in range(1, n) if g[i] != g[i - 1]] + [n]
    out = []
    for f in range(k):
        first = initial + gap + f * block
        out.append({"train": list(range(bounds[first - gap])), "gap": list(range(bounds[first - gap], bounds[first])), "test": list(range(bounds[first], bounds[first + block]))})
    return out


def pls_predict(Xtr, ytr, Xte, a):
    m = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
    m.fit(Xtr, ytr.reshape(-1, 1), a)
    return m.predict(Xte)[:, :, 0]


def design_rmse(X, y, splits, a):
    errs, fold = [], []
    for s in splits:
        tr, te = np.array(s["train"]), np.array(s["test"])
        p = pls_predict(X[tr], y[tr], X[te], a)[a - 1]
        e = p - y[te]
        errs.append(e)
        fold.append(float(np.sqrt(np.mean(e**2))))
    allerr = np.concatenate(errs)
    return float(np.sqrt(np.mean(allerr**2))), fold


def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, ddof=1, keepdims=True)


def demo_data():
    specimen = np.repeat(np.arange(1, 13), np.tile([1, 3], 6))
    material = np.repeat(["A", "B", "C"], 8)
    reading = np.arange(1, len(specimen) + 1)
    levels = np.array([1.1, 3.2, 2.0, 4.1, 2.6, 1.3, 3.8, 2.2, 3.0, 4.3, 1.7, 2.8])
    y = levels[specimen - 1]
    w = np.linspace(1000, 1600, 48)
    analyte = np.exp(-(((w - 1260) / 55) ** 2))
    matrix = np.exp(-(((w - 1430) / 75) ** 2))
    X = np.outer(y, analyte) + np.outer(1 + 0.3 * np.cos(specimen), matrix) + 0.015 * np.sin(reading[:, None] + w[None, :] / 45)
    return X, y, specimen, material


def main():
    out = {"source": "tools/make_modelsel_reference.py", "designs": [], "cv": [], "path": None, "demo": None}
    lab45 = np.repeat([0, 1, 2], 15)
    groups32 = np.repeat(np.arange(8), [2, 5, 3, 4, 2, 6, 3, 7])
    groups27 = np.repeat(np.arange(6), [2, 3, 4, 5, 6, 7])
    t = np.arange(1, 25)
    class24 = np.tile([1, 2, 3], 8)
    cases = [
        ("kfold 20, seed 13", 20, {"seed": 13}, kfold(20, seed=13)),
        ("kfold 20, seed 14", 20, {"seed": 14}, kfold(20, seed=14)),
        ("kfold 37 rows, 4 folds, seed 0", 37, {"numFolds": 4, "seed": 0}, kfold(37, 4, seed=0)),
        ("random, 2 folds, 3 repeats", 8, {"method": "random", "numFolds": 2, "numRepeats": 3}, kfold(8, 2, repeats=3)),
        ("stratified 45 rows, 3 classes", 45, {"method": "stratified", "labels": lab45.tolist()}, kfold(45, labels=lab45)),
        ("stratified classData, seed 513", 24, {"method": "stratified", "labels": class24.tolist(), "numFolds": 3, "seed": 513}, kfold(24, 3, seed=513, labels=class24)),
        ("group, unequal groups", 32, {"method": "group", "numFolds": 4, "groups": groups32.tolist()}, kfold(32, 4, groups=groups32)),
        ("stratified over groups", 36, {"method": "stratified", "numFolds": 3, "groups": np.repeat(np.arange(18), 2).tolist(), "labels": np.repeat([0, 1, 2], 12).tolist()}, kfold(36, 3, groups=np.repeat(np.arange(18), 2), labels=np.repeat([0, 1, 2], 12))),
        ("holdout, 3 repeats, text labels", 20, {"method": "holdout", "labels": ["low"] * 10 + ["high"] * 10, "testFraction": 0.2, "numRepeats": 3}, holdout(20, 0.2, labels=np.array(["low"] * 10 + ["high"] * 10), repeats=3)),
        ("holdout of groups, 4 repeats", 27, {"method": "holdout", "groups": groups27.tolist(), "testFraction": 0.5, "numRepeats": 4}, holdout(27, 0.5, groups=groups27, repeats=4)),
        ("holdout 40 rows, seed 7", 40, {"method": "holdout", "seed": 7, "testFraction": 0.25}, holdout(40, 0.25, seed=7)),
        # MATLAB's round of a half (2.5 -> 3, 3.5 -> 4 per class), not floor.
        ("holdout 10 rows, 0.25 (round 2.5)", 10, {"method": "holdout", "testFraction": 0.25}, holdout(10, 0.25)),
        ("holdout 14 rows, 2 classes, 0.5 (round 3.5)", 14, {"method": "holdout", "testFraction": 0.5, "labels": ["a"] * 7 + ["b"] * 7}, holdout(14, 0.5, labels=np.array(["a"] * 7 + ["b"] * 7))),
        # applyLocks repairs an empty fold from the LAST free unit of a largest fold.
        ("venetian 8 rows, locks empty fold 3", 8, {"method": "venetian", "numFolds": 3, "foldIds": [0, 0, 1, 0, 0, 1, 0, 0]}, venetian_locked(8, 3, None, np.zeros(8, dtype=int), [0, 0, 1, 0, 0, 1, 0, 0])),
        ("venetian 12 rows, 2 classes, locks empty a class's fold 2", 12, {"method": "venetian", "numFolds": 3, "labels": ["a", "b"] * 6, "foldIds": [0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0]}, venetian_locked(12, 3, None, np.array(["a", "b"] * 6), [0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0])),
    ]
    for name, n, options, splits in cases:
        out["designs"].append({"name": name, "n": n, "options": options, "splits": splits})

    # crossValidate of designs that are not partitions, on beer (PLS, 4 components).
    n = len(CAL_Y)
    for name, options, splits in [
        ("holdout, 3 repeats", {"method": "holdout", "numRepeats": 3}, holdout(n, 0.2, repeats=3)),
        ("kfold, 5 folds, 2 repeats", {"numRepeats": 2}, kfold(n, 5, repeats=2)),
        ("stratified 4 folds (a partition)", {"method": "stratified", "numFolds": 4, "labels": (CAL_Y > np.median(CAL_Y)).astype(int).tolist()}, kfold(n, 4, labels=(CAL_Y > np.median(CAL_Y)).astype(int))),
    ]:
        pooled, fold = design_rmse(CAL_X, CAL_Y, splits, 4)
        out["cv"].append({"name": name, "options": options, "components": 4, "pooledRmse": pooled, "foldRmse": fold})

    # plsPathSearch on beer: [raw, SNV] x [3 1 2 4 5], 5 venetian folds.
    folds = np.arange(n) % 5
    comps = [3, 1, 2, 4, 5]
    rows = []
    for c, prep in enumerate([lambda A: A, snv]):
        Xp = prep(CAL_X)
        pred = np.zeros((5, n))
        for f in range(5):
            tr, te = folds != f, folds == f
            pred[:, te] = pls_predict(Xp[tr], CAL_Y[tr], Xp[te], 5)
        for a in comps:
            rows.append({"candidate": c, "components": a, "rmsecv": float(np.sqrt(np.mean((pred[a - 1] - CAL_Y) ** 2)))})
    scores = np.array([r["rmsecv"] for r in rows])
    optimal = int(np.argmin(scores))
    tolerance = 0.5
    within = [r["components"] for r in rows if abs(r["rmsecv"] - scores[optimal]) <= tolerance]
    fewest = min(within)
    best = min((k for k, r in enumerate(rows) if r["components"] == fewest), key=lambda k: (scores[k], k))
    out["path"] = {"components": comps, "rows": rows, "optimalIndex": optimal, "tolerance": tolerance, "bestIndex": best}

    # PATworks' demo of cross-validation designs (demoCrossValidationDesigns.m).
    X, y, specimen, material = demo_data()
    locks = np.zeros(len(y), dtype=int)
    locks[0] = 3
    blinds = venetian_locked(len(y), 3, specimen, material, locks)
    pooled, fold = design_rmse(X, y, blinds, 2)
    forward = group_time(specimen, 3, 5, 2, 1)
    fpooled, _ = design_rmse(X, y, forward, 2)
    out["demo"] = {
        "X": X.tolist(), "y": y.tolist(), "specimen": specimen.tolist(), "material": material.tolist(),
        "blinds": blinds, "pooledRmse": pooled, "meanFoldRmse": float(np.mean(fold)), "forward": forward, "forwardRmse": fpooled,
    }
    path = ROOT / "crates/patworks-core/tests/fixtures/modelsel_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {path.relative_to(ROOT)}: demo pooled {pooled:.15g} (PATworks 0.012053027260354426), mean fold {np.mean(fold):.15g} (0.012505762208828056), forward {fpooled:.15g} (0.013588761259876368)")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Independent reference for gradient boosting of a response and of classes.

    python3 -I tools/make_boosting_reference.py      (about a minute)

Writes crates/patworks-core/tests/fixtures/boosting_reference.json, read by
crates/patworks-core/tests/boosting.rs and tools/check_trees.mjs. Nothing here
shares code with the Rust port; the trees are those of
tools/make_trees_reference.py. Every case holds each tree of each stage, the
loss after each stage and what new rows get after each stage.

  definition  Friedman's (2001) least-squares boosting and his Algorithm 6 (K
              classes) and 5 (two classes), with trees from the definition of
              CART: no bins, no running sums, all rows in every stage. The data
              are drawn so that at every node of every stage one split is best by
              more than 1e-9: the whole model is then determined. scikit-learn's
              GradientBoostingRegressor and GradientBoostingClassifier must give
              the calibration rows the same values after every stage (asserted
              here within 1e-10; between the calibration values its thresholds
              stand elsewhere).
  source      The same, but trees by the rule of PATworks' source where splits
              are equal: integers, constant and copied columns, and beer, where
              hundreds of wavelengths part the rows alike and rounding decides.
              The rounding is part of the case: residuals are y - f as they
              stand, exp and ln are the doubles nearest to the true value (from
              Python's decimal module), sums run from the first row to the last.
  draws       The same with subsamples, drawn variables and held-out rows: stage
              m from NumPy's RandomState([seed, m + 1]), the held-out rows from
              RandomState([seed, 1]); k of n rows are those of the k least of n
              uniform numbers.
  rounded     exp and ln of 600 numbers, rounded to the nearest double.
"""
import json
import pathlib
import runpy
from decimal import Context, Decimal

import numpy as np
from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor

ROOT = pathlib.Path(__file__).resolve().parent.parent
TREES = runpy.run_path(str(ROOT / "tools/make_trees_reference.py"))
cart, as_source, binned, answers, bumps, clouds = (TREES[k] for k in ("cart", "as_source", "binned", "answers", "bumps", "clouds"))
MORE = Context(prec=50)
exp = np.vectorize(lambda v: float(Decimal(float(v)).exp(MORE)), otypes=[float])
ln = np.vectorize(lambda v: float(Decimal(float(v)).ln(MORE)), otypes=[float])
in_turn = lambda v: float(np.cumsum(v)[-1])  # np.sum adds in pairs
half_up = lambda v: int(np.floor(v + 0.5))


def leaf_of(nodes, X):
    out = np.zeros(len(X), dtype=int)
    for i, row in enumerate(X):
        k = 0
        while nodes[k]["variable"] >= 0:
            k = nodes[k]["left"] if row[nodes[k]["variable"]] <= nodes[k]["threshold"] else nodes[k]["right"]
        out[i] = k
    return out


def shares_of(scores):
    """Softmax of rows of scores; one column is the log-odds of the second of two classes."""
    if scores.shape[1] == 1:
        scores = np.hstack([-scores / 2, scores / 2])
    e = exp(scores - scores.max(axis=1, keepdims=True))
    return e / np.cumsum(e, axis=1)[:, -1:]


def boost(X, target, new, classes=0, definition=False, numTrees=20, rate=0.1, maxDepth=3, minLeaf=1, maxSplits=None, mtry=None, subsample=1.0, numBins=256, validation=0.0, patience=10, seed=2300):
    """The model; and how far the next best split of any node is behind."""
    n, p = X.shape
    held = np.zeros(n, dtype=bool)
    if validation > 0:
        stream = np.random.RandomState([seed, 1])
        for members in [np.arange(n)] if not classes else [np.flatnonzero(target == k) for k in range(classes)]:
            count = half_up(validation * len(members))
            if not classes or 0 < count < len(members):
                held[members[np.argsort(stream.random_sample(len(members)), kind="stable")[:count]]] = True
    Xf, tf, Xh, th = X[~held], target[~held], X[held], target[held]
    m = len(Xf)
    if classes:
        prior = ln(np.bincount(tf, minlength=classes) / m)
        initial = prior - in_turn(prior) / classes
        start = np.array([initial[1] - initial[0]]) if classes == 2 else initial
        step = 1.0 if classes == 2 else (classes - 1) / classes
        loss = lambda f, t: -in_turn(ln(np.maximum(shares_of(f)[np.arange(len(t)), t], np.finfo(float).eps))) / len(t)
    else:
        initial = start = np.array([in_turn(tf) / m])
        loss = lambda f, t: in_turn((t - f[:, 0]) ** 2) / len(t)
    width = len(start)
    fit, out, fresh = (np.tile(start, (len(Z), 1)) for Z in (Xf, Xh, new))
    codes, cuts = binned(Xf, numBins)
    draw = max(1, min(m, half_up(subsample * m)))
    margin, trees, train, valid, stages = np.inf, [], [], [], []
    for stage in range(1, numTrees + 1):
        stream = np.random.RandomState([seed, stage + 1])
        rows = np.sort(np.argsort(stream.random_sample(m), kind="stable")[:draw]) if draw < m else np.arange(m)
        shares, of_stage = shares_of(fit) if classes else None, []
        for t in range(width):
            k = 1 if classes == 2 else t
            residual = (tf == k).astype(float) - shares[:, k] if classes else tf - fit[:, 0]
            if definition:
                nodes, behind = cart(Xf, residual, "mse", minLeaf=minLeaf, maxDepth=maxDepth, maxSplits=maxSplits)
                margin = min(margin, behind)
            else:
                nodes = as_source(codes[rows], residual[rows], cuts, "mse", 1, minLeaf, maxDepth, maxSplits, min(p, mtry or p), stream)
            leaf = leaf_of(nodes, Xf)
            value = np.array([node["value"][0] for node in nodes])
            if classes:
                r = residual[rows]
                up, down = (np.bincount(leaf[rows], weights=w, minlength=len(nodes)) for w in (r, np.abs(r) * (1 - np.abs(r))))
                value = np.array([step * a / b if b > 1e-150 else 0.0 for a, b in zip(up, down)])
            value = value * rate
            fit[:, t] += value[leaf]
            fresh[:, t] += value[leaf_of(nodes, new)]
            if held.any():
                out[:, t] += value[leaf_of(nodes, Xh)]
            of_stage.append([[node["variable"], node["threshold"], node["left"], node["right"], float(v), node["numSamples"], node["gain"], node["depth"]] for node, v in zip(nodes, value)])
        trees.append(of_stage)
        train.append(loss(fit, tf))
        stages.append((shares_of(fresh) if classes else fresh).tolist())
        if held.any():
            valid.append(loss(out, th))
            if stage - 1 - int(np.argmin(valid)) >= patience:
                break
    kept = int(np.argmin(valid)) + 1 if valid else len(train)
    gains = np.zeros(p)
    for of_stage in trees[:kept]:
        for tree in of_stage:
            for node in tree:
                if node[0] >= 0:
                    gains[node[0]] += node[6]
    return {"initial": initial.tolist(), "trees": trees[:kept], "trainLoss": train, "validationLoss": valid, "validationRows": held.astype(int).tolist(),
            "stages": stages[:kept], "impurityImportance": gains.tolist(), "numBins": len(cuts) + 1}, margin


def after_every_stage(made, X, classes):
    """What the model gives the rows of X after each stage, from its trees."""
    initial = np.array(made["initial"])
    f = np.tile(np.array([initial[1] - initial[0]]) if classes == 2 else initial, (len(X), 1))
    for of_stage in made["trees"]:
        for t, tree in enumerate(of_stage):
            nodes = [dict(zip(("variable", "threshold", "left", "right"), node)) for node in tree]
            f[:, t] += np.array([node[4] for node in tree])[leaf_of(nodes, X)]
        yield shares_of(f) if classes else f[:, 0]


def same_as_scikit_learn(made, X, target, classes, o):
    kind = GradientBoostingClassifier if classes else GradientBoostingRegressor
    model = kind(n_estimators=o["numTrees"], learning_rate=o["rate"], max_depth=o["maxDepth"], min_samples_leaf=o["minLeaf"], random_state=0).fit(X, target)
    theirs = model.staged_predict_proba(X) if classes else model.staged_predict(X)
    off = [np.abs(a - b).max() for a, b in zip(after_every_stage(made, X, classes), theirs, strict=True)]
    assert max(off) < 1e-10, max(off)
    return max(off)


def main():
    cases = []

    def case(name, X, target, new, classes, options, data=None, **more):
        made, _ = boost(X, target, new, classes, **options)
        cases.append({"name": name, "classes": classes, "options": options, "target": target.tolist(), **more, **made} | ({"data": data} if data else {"X": X.tolist(), "new": new.tolist()}))
        print(f"  {name}: {len(made['trees'])} of {len(made['trainLoss'])} stages, loss {made['trainLoss'][-1]:.4g}")

    print("from the definition")
    for name, make, classes, options in [
        ("a response, one best split everywhere", bumps, 0, {"numTrees": 25, "rate": 0.2, "maxDepth": 3, "minLeaf": 5}),
        ("a response, stumps", lambda s: bumps(s, n=40, p=4), 0, {"numTrees": 40, "rate": 1.0, "maxDepth": 1, "minLeaf": 2}),
        ("three classes, one best split everywhere", lambda s: clouds(s, n=60), 3, {"numTrees": 12, "rate": 0.3, "maxDepth": 2, "minLeaf": 4}),
        ("two classes, one best split everywhere", lambda s: (lambda d: (d[0], (d[1] > 0).astype(int)))(clouds(s, n=60)), 2, {"numTrees": 20, "rate": 0.2, "maxDepth": 3, "minLeaf": 5}),
    ]:
        for seed in range(1, 200):
            X, target = make(seed)
            fresh = make(seed + 5000)[0][:15]
            made, margin = boost(X, target, fresh, classes, definition=True, **options)
            if margin > 1e-9:
                break
        else:
            raise SystemExit(f"{name}: no draw without ties")
        off = same_as_scikit_learn(made, X, target, classes, options)
        # The trees of the definition and those of the source's rule are the same here; the numbers to rounding.
        cases.append({"name": name, "classes": classes, "options": options, "definition": True, "target": target.tolist(), **made, "X": X.tolist(), "new": fresh.tolist()})
        print(f"  {name}: draw {seed}, next best split {margin:.1e} behind, scikit-learn within {off:.1e}")

    rng = np.random.default_rng(12)
    whole = rng.integers(0, 5, (50, 5)).astype(float)
    whole[:, 2] = 7  # constant
    whole[:, 4] = whole[:, 1]  # a copy
    whole_new = rng.integers(-1, 6, (12, 5)).astype(float)
    whole_y = whole[:, 1] + 2 * (whole[:, 3] > 2) + rng.integers(0, 3, 50)
    whole_k = ((whole[:, 0] + whole[:, 3] + rng.integers(0, 2, 50)) % 3).astype(int)
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    cal_x, cal_y = np.array(beer["calibration"]["X"], float), np.array(beer["calibration"]["y"], float)
    test_x = np.array(beer["test"]["X"], float)
    cal_k = np.digitize(cal_y, np.quantile(cal_y, [1 / 3, 2 / 3]))
    print("with equal splits, all rows in every stage")
    case("integers", whole, whole_y, whole_new, 0, {"numTrees": 15, "rate": 0.5})
    case("integers in 3 bins, no limit of depth, 6 splits", whole, whole_y, whole_new, 0, {"numTrees": 6, "maxDepth": None, "maxSplits": 6, "minLeaf": 2, "numBins": 3})
    case("integers, three classes", whole, whole_k, whole_new, 3, {"numTrees": 8, "rate": 0.5})
    case("beer", cal_x, cal_y, test_x, 0, {"numTrees": 60}, "beer")
    case("beer in 8 bins, stumps", cal_x, cal_y, test_x, 0, {"numTrees": 30, "rate": 0.3, "maxDepth": 1, "numBins": 8, "minLeaf": 3}, "beer")
    case("beer in thirds", cal_x, cal_k, test_x, 3, {"numTrees": 25}, "beer")
    case("beer in two", cal_x, (cal_k > 0).astype(int), test_x, 2, {"numTrees": 40, "maxDepth": 2}, "beer")

    print("with draws")
    X, y = bumps(3, n=60)
    fresh, _ = bumps(4, n=12)
    K, k = clouds(5, n=60)
    fresh_k, _ = clouds(6, n=12)
    case("half of the rows, two variables", X, y, fresh, 0, {"numTrees": 15, "subsample": 0.5, "mtry": 2, "seed": 4})
    case("held-out rows end it", X, y, fresh, 0, {"numTrees": 200, "rate": 0.5, "validation": 0.25, "patience": 5})
    case("held-out rows, subsamples, all stages run", X, y, fresh, 0, {"numTrees": 12, "validation": 0.1, "subsample": 0.7, "seed": 4294967295})
    case("beer, half of the rows, 30 variables", cal_x, cal_y, test_x, 0, {"numTrees": 20, "subsample": 0.5, "mtry": 30, "seed": 0}, "beer")
    case("classes, held-out rows end it", K, k, fresh_k, 3, {"numTrees": 200, "rate": 0.5, "maxDepth": 2, "validation": 0.3, "patience": 5, "seed": 21})
    case("classes, half of the rows, two variables", K, k, fresh_k, 3, {"numTrees": 10, "subsample": 0.5, "mtry": 2, "rate": 0.4, "seed": 11})
    case("two classes, held-out rows and subsamples", K, (k > 0).astype(int), fresh_k, 2, {"numTrees": 60, "rate": 0.4, "validation": 0.2, "subsample": 0.8, "patience": 4, "seed": 9})

    rng = np.random.default_rng(5)
    x = np.concatenate([-rng.exponential(3, 300), rng.uniform(-700, 700, 100), rng.normal(0, 1e-3, 100), rng.uniform(-40, 40, 100)])
    u = np.concatenate([rng.random(300), np.exp(rng.uniform(-600, 600, 200)), 1 - 10.0 ** rng.uniform(-6, 0, 100)])
    out = {"cases": cases, "rounded": {"x": x.tolist(), "exp": exp(x).tolist(), "u": u.tolist(), "ln": ln(u).tolist()}}
    target = ROOT / "crates/patworks-core/tests/fixtures/boosting_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}, {target.stat().st_size / 1000:.0f} kB; np.exp is off for {int(np.sum(np.exp(x) != exp(x)))} of {len(x)} of its numbers")


if __name__ == "__main__":
    main()

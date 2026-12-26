#!/usr/bin/env python3
"""Independent reference for decision trees and random forests.

    python3 -I tools/make_trees_reference.py      (about a minute)

Writes crates/patworks-core/tests/fixtures/trees_reference.json, read by
crates/patworks-core/tests/trees.rs and tools/check_trees.mjs. Nothing here
shares code with the Rust port.

  trees    one tree by a grower written from the definition of CART (Breiman et
           al. 1984): at every node every variable and every way to part the rows
           by its values is tried, and the loss of both sides is computed from
           scratch (sum of squares about the mean; rows times Gini or entropy).
           No bins, no running sums. The data are drawn so that no two splits of
           any node come within 1e-9 of each other: with one best split
           everywhere, the tree is determined. scikit-learn's decision tree must
           part the rows in the same way at every node (asserted here) wherever
           it has the setting. Its thresholds differ inside a gap: it cuts
           halfway between the two values of the node, PATworks halfway between
           the lower one and the next value that any calibration row has.
  ties     the rule of PATworks' source where splits are equal, which the
           definition leaves open: growTree.m and binPredictors.m line by line in
           NumPy (bincount for accumarray, cumsum, the first of the largest). On
           integers with many equal values, on constant and copied columns, and on
           beer, where hundreds of wavelengths part a few samples alike and
           rounding decides. MATLAB's sum() may round in another order than
           cumsum; the order is a choice made here and in the port.
           Entropy takes ln(c) of the counts rounded to the nearest double (from
           Python's decimal module), the port too: with np.log or log() of a
           platform, a unit off for some counts, another of two equal splits can
           come first.
  forests  the same with the random draws of the port: tree t from NumPy's
           RandomState([seed, t]), rows by ceil(n u), the variables of a node by
           the first steps of a Fisher-Yates shuffle, orders by sorting uniform
           numbers. Out-of-bag results and both importances from their
           definitions, in dense NumPy arrays over all trees.
  level    scikit-learn's trees with its own draws, 20 forests of 100 trees each:
           mean and spread of the out-of-bag and the test error. The bootstrap
           rows are given to DecisionTreeRegressor as they are, as its own forest
           counts a row drawn twice once for min_samples_leaf and PATworks twice.
  beer     web/data/beer.json: 40 calibration and 20 test rows, 926 variables.
"""
import json
import pathlib
from decimal import Context, Decimal

import numpy as np
from sklearn.tree import DecisionTreeClassifier, DecisionTreeRegressor

ROOT = pathlib.Path(__file__).resolve().parent.parent
NO_LIMIT = {"minLeaf": 1, "maxDepth": None, "maxSplits": None}


# ---------------------------------------------------------- from the definition

def loss_of(target, criterion, classes):
    if criterion == "mse":
        return float(np.sum((target - target.mean()) ** 2))
    share = np.bincount(target, minlength=classes) / len(target)
    if criterion == "gini":
        return len(target) * float(1 - np.sum(share**2))
    share = share[share > 0]
    return -len(target) * float(np.sum(share * np.log(share)))


def cart(X, target, criterion, classes=1, minLeaf=1, maxDepth=None, maxSplits=None):
    """One tree; and the least distance between the best split of a node and the next."""
    nodes, waiting, splits, margin = [], [(np.arange(len(X)), 0)], 0, np.inf
    while len(nodes) < len(waiting):
        rows, depth = waiting[len(nodes)]
        own = target[rows]
        value = [float(own.mean())] if criterion == "mse" else (np.bincount(own, minlength=classes) / len(own)).tolist()
        node = {"variable": -1, "threshold": 0.0, "left": 0, "right": 0, "value": value, "numSamples": len(rows), "gain": 0.0, "depth": depth}
        nodes.append(node)
        if len(set(own.tolist())) == 1 or (maxDepth is not None and depth >= maxDepth) or (maxSplits is not None and splits >= maxSplits):
            continue
        here = loss_of(own, criterion, classes)
        found = []
        for j in range(X.shape[1]):
            for low in np.unique(X[rows, j])[:-1]:
                cut = (low + X[X[:, j] > low, j].min()) / 2
                left = X[rows, j] <= cut
                if min(left.sum(), (~left).sum()) >= minLeaf:
                    found.append((here - loss_of(own[left], criterion, classes) - loss_of(own[~left], criterion, classes), j, cut))
        if not found:
            continue
        found.sort(key=lambda f: -f[0])
        gain, j, cut = found[0]
        if len(found) > 1:
            margin = min(margin, gain - found[1][0])
        if gain <= 1e-9:
            continue
        left = X[rows, j] <= cut
        node.update(variable=j, threshold=float(cut), left=len(waiting), right=len(waiting) + 1, gain=float(gain))
        waiting += [(rows[left], depth + 1), (rows[~left], depth + 1)]
        splits += 1
    return nodes, margin


def answers(nodes, X):
    out = []
    for row in X:
        k = 0
        while nodes[k]["variable"] >= 0:
            k = nodes[k]["left"] if row[nodes[k]["variable"]] <= nodes[k]["threshold"] else nodes[k]["right"]
        out.append(nodes[k]["value"])
    return np.array(out)


def same_as_scikit_learn(nodes, X, target, criterion, minLeaf, maxDepth):
    kind = DecisionTreeRegressor if criterion == "mse" else DecisionTreeClassifier
    name = "squared_error" if criterion == "mse" else criterion
    tree = kind(criterion=name, min_samples_leaf=minLeaf, max_depth=maxDepth, random_state=0).fit(X, target).tree_
    # Its nodes are numbered depth first, these breadth first.
    pairs, k = [(0, 0, np.arange(len(X)))], 0
    while k < len(pairs):
        ours, theirs, rows = pairs[k]
        node = nodes[ours]
        assert tree.n_node_samples[theirs] == node["numSamples"]
        assert np.allclose(tree.value[theirs][0], node["value"], rtol=0, atol=1e-12)
        assert (tree.feature[theirs] if tree.children_left[theirs] >= 0 else -1) == node["variable"]
        if node["variable"] >= 0:
            left = X[rows, node["variable"]] <= node["threshold"]
            assert np.array_equal(left, X[rows, node["variable"]] <= tree.threshold[theirs])
            pairs += [(node["left"], tree.children_left[theirs], rows[left]), (node["right"], tree.children_right[theirs], rows[~left])]
        k += 1
    assert len(pairs) == len(nodes) == tree.node_count


# ------------------------------------------- line by line from PATworks' source

def binned(X, num_bins):
    values = [np.unique(X[:, j]) for j in range(X.shape[1])]
    most = max(max(len(v) for v in values), 2)
    count = max(2, min(most if num_bins is None else num_bins, most))
    codes = np.zeros(X.shape, dtype=int)
    cuts = np.full((count - 1, X.shape[1]), np.inf)
    for j, u in enumerate(values):
        if len(u) < 2:
            continue
        if len(u) <= count:
            positions = np.arange(1, len(u))
        else:
            positions = np.unique(np.floor(np.arange(1, count) * len(u) / count + 0.5).astype(int))
        edges = (u[positions - 1] + u[positions]) / 2
        edges = np.where(edges >= u[positions], u[positions - 1], edges)
        cuts[: len(edges), j] = edges
        codes[:, j] = np.searchsorted(edges, X[:, j], side="left")
    return codes, cuts


total = lambda v: float(np.cumsum(v)[-1])
# ln(c) rounded to the nearest double (np.log is a unit off for some, and which of two
# splits that part the classes alike comes first is a matter of rounding).
LOGS = np.array([0.0] + [float(Decimal(c).ln(Context(prec=50))) for c in range(1, 2001)])
x_log_x = lambda c: c * LOGS[np.asarray(c, dtype=int)]


def draw_variables(p, count, stream):
    order = list(range(p))
    for k in range(count):
        other = k + int(min(max(np.ceil(stream.random_sample() * (p - k)), 1), p - k)) - 1
        order[k], order[other] = order[other], order[k]
    return order[:count]


def as_source(codes, target, cuts, criterion, classes, minLeaf, maxDepth, maxSplits, mtry, stream):
    n, p = codes.shape
    bins = len(cuts) + 1
    nodes, members, depths, splits = [], [np.arange(n)], [0], 0
    while len(nodes) < len(members):
        rows, depth = members[len(nodes)], depths[len(nodes)]
        own, count = target[rows], len(rows)
        if criterion == "mse":
            mean = total(own) / count
            value, pure = [mean], bool(np.all(own == own[0]))
        else:
            tally = np.bincount(own, minlength=classes)
            value, pure = (tally / count).tolist(), tally.max() == count
        node = {"variable": -1, "threshold": 0.0, "left": 0, "right": 0, "value": value, "numSamples": count, "gain": 0.0, "depth": depth}
        nodes.append(node)
        if pure or (maxSplits is not None and splits >= maxSplits) or (maxDepth is not None and depth >= maxDepth) or count < 2 * minLeaf:
            continue
        tried = draw_variables(p, mtry, stream) if mtry < p else list(range(p))
        block = (codes[np.ix_(rows, tried)] + np.arange(len(tried)) * bins).T.ravel()
        cells = bins * len(tried)
        with np.errstate(divide="ignore", invalid="ignore"):
            if criterion == "mse":
                centred = own - mean
                occupancy = np.bincount(block, minlength=cells).reshape(len(tried), bins)[:, :-1]
                sums = np.bincount(block, weights=np.tile(centred, len(tried)), minlength=cells).reshape(len(tried), bins)[:, :-1]
                left, s = np.cumsum(occupancy, axis=1), np.cumsum(sums, axis=1)
                right = count - left
                gain = s**2 * count / (left * right).astype(float)
                least = 1e-12 * total(centred**2)
            else:
                counts = np.stack([np.bincount(block, weights=np.tile(own == k, len(tried)).astype(float), minlength=cells).reshape(len(tried), bins) for k in range(classes)], axis=2)
                occupancy = counts[:, :-1].sum(axis=2)
                c_left = np.cumsum(counts[:, :-1], axis=1)
                totals = counts[0].sum(axis=0)
                c_right = totals - c_left
                left = c_left.sum(axis=2)
                right = count - left
                add = lambda a: np.cumsum(a, axis=-1)[..., -1]
                if criterion == "gini":
                    gain = add(c_left**2) / left + add(c_right**2) / right - add(totals**2) / count
                else:
                    gain = (x_log_x(count) - add(x_log_x(totals))) - (x_log_x(left) - add(x_log_x(c_left))) - (x_log_x(right) - add(x_log_x(c_right)))
                least = 1e-10 * count
        gain = np.where((occupancy > 0) & (left >= minLeaf) & (right >= minLeaf), gain, -np.inf)
        place = int(np.argmax(gain))
        column, bin_ = divmod(place, bins - 1)
        if not gain[column, bin_] > least:
            continue
        chosen = tried[column]
        goes_left = codes[rows, chosen] <= bin_
        splits += 1
        node.update(variable=chosen, threshold=float(cuts[bin_, chosen]), left=len(members), right=len(members) + 1, gain=float(gain[column, bin_]))
        members += [rows[goes_left], rows[~goes_left]]
        depths += [depth + 1, depth + 1]
    return nodes


def forest(X, target, new, criterion="mse", classes=1, numTrees=20, minLeaf=5, maxDepth=None, maxSplits=None, numBins=256, mtry=None, bootstrap=True, seed=2300):
    n, p = X.shape
    mtry = min(p, mtry or max(1, p // 3 if criterion == "mse" else int(np.sqrt(p))))
    codes, cuts = binned(X, numBins)
    in_bag, said, said_new, gains, shuffled, trees = [], [], [], [], [], []
    for t in range(1, numTrees + 1):
        stream = np.random.RandomState([seed, t])
        rows = np.clip(np.ceil(n * stream.random_sample(n)), 1, n).astype(int) - 1 if bootstrap else np.arange(n)
        tree = as_source(codes[rows], target[rows], cuts, criterion, classes, minLeaf, maxDepth, maxSplits, mtry, stream)
        drawn = np.bincount(rows, minlength=n)
        out = np.flatnonzero(drawn == 0)
        values = answers(tree, X)
        loss = (lambda v: float(np.mean((v[:, 0] - target[out]) ** 2))) if criterion == "mse" else (lambda v: float(np.mean(v.argmax(axis=1) != target[out])))
        grows = np.zeros(p)
        if len(out) > 1:
            for j in sorted({node["variable"] for node in tree} - {-1}):
                mixed = X[out].copy()
                mixed[:, j] = X[out[np.argsort(stream.random_sample(len(out)), kind="stable")], j]
                grows[j] = loss(answers(tree, mixed)) - loss(values[out])
        gain = np.zeros(p)
        for node in tree:
            if node["variable"] >= 0:
                gain[node["variable"]] += node["gain"]
        in_bag.append(drawn), said.append(values), said_new.append(answers(tree, new)), gains.append(gain), shuffled.append(grows), trees.append(tree)
    in_bag = np.array(in_bag)
    said = np.where((in_bag == 0)[:, :, None], np.array(said), np.nan)
    times = (in_bag == 0).sum(axis=0)
    with np.errstate(invalid="ignore"):
        oob = np.nansum(said, axis=0) / times[:, None]
    seen = times > 0
    result = {
        "numPredictorsSampled": mtry, "numBins": len(cuts) + 1, "inBag": in_bag.tolist(), "tree": trees[0], "nodes": [len(t) for t in trees],
        "predicted": np.mean(said_new, axis=0).tolist(), "impurityImportance": np.mean(gains, axis=0).tolist(),
        "oob": [[None if np.isnan(v) else float(v) for v in row] for row in oob],
    }
    left = (in_bag == 0).any(axis=1)
    result["permutationImportance"] = np.mean(np.array(shuffled)[left], axis=0).tolist() if left.any() else None
    if criterion == "mse":
        error = target[seen] - oob[seen, 0]
        result["treeStd"] = np.std(np.array(said_new)[:, :, 0], axis=0, ddof=min(1, numTrees - 1)).tolist()
        result["oobError"] = float(np.sqrt(np.mean(error**2))) if seen.any() else None
        result["oobR2"] = float(1 - np.sum(error**2) / np.sum((target[seen] - target[seen].mean()) ** 2)) if seen.sum() > 1 else None
    else:
        result["oobError"] = float(np.mean(oob[seen].argmax(axis=1) != target[seen])) if seen.any() else None
    return result


# ------------------------------------------------------------------------ level

def level(X, target, new, truth, criterion, classes=1, forests=20, trees=100, min_leaf=5):
    n, p = X.shape
    rng = np.random.default_rng(1)
    errors = []
    for f in range(forests):
        out_sum, times, new_sum = np.zeros((n, classes)), np.zeros(n), 0
        for t in range(trees):
            rows = rng.integers(0, n, n)
            kind = DecisionTreeRegressor if criterion == "mse" else DecisionTreeClassifier
            mtry = max(1, p // 3 if criterion == "mse" else int(np.sqrt(p)))
            tree = kind(max_features=mtry, min_samples_leaf=min_leaf, random_state=int(rng.integers(2**31))).fit(X[rows], target[rows])

            def say(Z):
                if criterion == "mse":
                    return tree.predict(Z)[:, None]
                full = np.zeros((len(Z), classes))
                full[:, tree.classes_] = tree.predict_proba(Z)
                return full

            out = np.setdiff1d(np.arange(n), rows)
            out_sum[out] += say(X[out])
            times[out] += 1
            new_sum = new_sum + say(new)
        seen = times > 0
        oob = out_sum[seen] / times[seen, None]
        if criterion == "mse":
            errors.append([np.sqrt(np.mean((oob[:, 0] - target[seen]) ** 2)), np.sqrt(np.mean((new_sum[:, 0] / trees - truth) ** 2))])
        else:
            errors.append([np.mean(oob.argmax(axis=1) != target[seen]), np.mean(new_sum.argmax(axis=1) != truth)])
    errors = np.array(errors)
    return {"forests": forests, "trees": trees, "minLeaf": min_leaf, "oobMean": float(errors[:, 0].mean()), "oobSd": float(errors[:, 0].std(ddof=1)), "testMean": float(errors[:, 1].mean()), "testSd": float(errors[:, 1].std(ddof=1))}


# ------------------------------------------------------------------------- data

def grid(rng, *shape):
    """Drawn values that single precision holds exactly, as scikit-learn turns X into it."""
    return np.round(rng.standard_normal(shape) * 4096) / 4096


def steps(seed, n=80, p=4):
    """A response with few levels, exact in binary: nodes become pure before two rows are left, which any variable could part."""
    rng = np.random.default_rng(seed)
    X = grid(rng, n, p)
    y = 3.125 * (X[:, 1] > 0.2) + 1.75 * (X[:, 3] > -0.3) * (X[:, 1] <= 0.2) + 0.875 * (X[:, 0] > 0.5)
    return X, y


def bumps(seed, n=70, p=5):
    rng = np.random.default_rng(seed)
    X = grid(rng, n, p)
    return X, 2 * np.sin(2 * X[:, 0]) + X[:, 2] * (X[:, 3] > 0) + 0.3 * rng.standard_normal(n)


def clouds(seed, n=90, p=4, apart=1.2):
    rng = np.random.default_rng(seed)
    k = np.arange(n) % 3
    centres = apart * np.array([[0, 0, 0, 0], [1.5, 0, 0.5, 0], [0, 1.5, -0.5, 0]])[:, :p]
    return np.round((centres[k] + rng.standard_normal((n, p))) * 4096) / 4096, k


def without_ties(make, grow):
    """The first draw of the data on which every node has one best split."""
    for seed in range(1, 2000):
        X, target = make(seed)
        nodes, margin = grow(X, target)
        if margin > 1e-9:
            return seed, X, target, nodes, margin
    raise SystemExit("no draw without ties")


def main():
    cases = []

    def tree_case(name, make, criterion, classes=1, sklearn=True, new=None, **settings):
        o = {**NO_LIMIT, **settings}
        seed, X, target, nodes, margin = without_ties(make, lambda X, t: cart(X, t, criterion, classes, **o))
        if sklearn:
            same_as_scikit_learn(nodes, X, target, criterion, o["minLeaf"], o["maxDepth"])
        fresh = make(seed + 5000)[0][:25]
        cases.append({"name": name, "criterion": criterion, "classes": classes, "settings": o, "X": X.tolist(), "target": target.tolist(), "new": fresh.tolist(), "nodes": nodes, "predicted": answers(nodes, fresh).tolist(), "scikitLearnToo": sklearn})
        print(f"  {name}: draw {seed}, {len(nodes)} nodes, next best split {margin:.1e} behind")

    print("one tree, from the definition")
    tree_case("one variable, no limit", lambda s: (lambda d: (d[0][:40, :1], d[1][:40]))(bumps(s)), "mse")
    tree_case("levels of four variables, no limit", steps, "mse")
    tree_case("five variables, at least 5 rows in a leaf", bumps, "mse", minLeaf=5)
    tree_case("five variables, depth 3", bumps, "mse", maxDepth=3, minLeaf=2)
    tree_case("five variables, 6 splits", bumps, "mse", sklearn=False, maxSplits=6)
    tree_case("three classes, Gini, at least 4 rows in a leaf", clouds, "gini", 3, minLeaf=4)
    tree_case("three classes, entropy, at least 4 rows in a leaf", clouds, "entropy", 3, minLeaf=4)
    tree_case("three classes, entropy, one variable, 5 splits", lambda s: (lambda d: (d[0][:50, :1], d[1][:50]))(clouds(s)), "entropy", 3, sklearn=False, maxSplits=5)

    rng = np.random.default_rng(11)
    whole = rng.integers(0, 5, (60, 6)).astype(float)
    whole[:, 2] = 7  # constant
    whole[:, 4] = whole[:, 1]  # a copy
    whole_new = rng.integers(-1, 6, (20, 6)).astype(float)
    whole_y = np.round(whole[:, 1] + 2 * (whole[:, 3] > 2) + rng.integers(0, 2, 60), 0)
    whole_k = ((whole[:, 0] + whole[:, 3] + rng.integers(0, 3, 60)) % 3).astype(int)
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    cal_x, cal_y = np.array(beer["calibration"]["X"], float), np.array(beer["calibration"]["y"], float)
    test_x, test_y = np.array(beer["test"]["X"], float), np.array(beer["test"]["y"], float)
    cal_k = np.digitize(cal_y, np.quantile(cal_y, [1 / 3, 2 / 3]))
    ties = []
    for name, X, target, criterion, classes, settings, bins in [
        ("integers", whole, whole_y, "mse", 1, NO_LIMIT, None),
        ("integers in 3 bins", whole, whole_y, "mse", 1, {**NO_LIMIT, "minLeaf": 2}, 3),
        ("integers, Gini", whole, whole_k, "gini", 3, NO_LIMIT, None),
        ("integers, entropy", whole, whole_k, "entropy", 3, NO_LIMIT, 4),
        ("beer", cal_x, cal_y, "mse", 1, NO_LIMIT, None),
        ("beer in 8 bins", cal_x, cal_y, "mse", 1, {**NO_LIMIT, "minLeaf": 3}, 8),
        ("beer in thirds, Gini", cal_x, cal_k, "gini", 3, NO_LIMIT, 256),
    ]:
        codes, cuts = binned(X, bins)
        nodes = as_source(codes, target, cuts, criterion, classes, settings["minLeaf"], settings["maxDepth"], settings["maxSplits"], X.shape[1], None)
        case = {"name": name, "criterion": criterion, "classes": classes, "settings": settings, "numBins": bins, "nodes": nodes, "target": target.tolist()}
        ties.append(case | ({"X": X.tolist()} if X is whole else {"data": "beer"}))

    print("forests")
    X, y = bumps(3, n=60)
    fresh, _ = bumps(4, n=15)
    K, k = clouds(5, n=60)
    fresh_k, _ = clouds(6, n=15)
    forests = []
    for name, data, args, options in [
        ("bumps", None, (X, y, fresh), {"numTrees": 20}),
        ("bumps, exact, all variables, other limits", None, (X, y, fresh), {"numTrees": 7, "minLeaf": 2, "maxDepth": 4, "maxSplits": 9, "numBins": None, "mtry": 5, "seed": 0}),
        ("bumps in 6 bins, no bootstrap", None, (X, y, fresh), {"numTrees": 4, "numBins": 6, "mtry": 2, "bootstrap": False, "seed": 4294967295}),
        ("bumps, two trees leave some rows never out", None, (X, y, fresh), {"numTrees": 2, "seed": 7}),
        ("beer", "beer", (cal_x, cal_y, test_x), {"numTrees": 12}),
        ("clouds", None, (K, k, fresh_k), {"criterion": "gini", "classes": 3, "numTrees": 20, "minLeaf": 1}),
        ("clouds, entropy", None, (K, k, fresh_k), {"criterion": "entropy", "classes": 3, "numTrees": 6, "minLeaf": 3, "mtry": 3, "seed": 11}),
        ("beer in thirds", "beer", (cal_x, cal_k, test_x), {"criterion": "gini", "classes": 3, "numTrees": 12, "minLeaf": 1}),
    ]:
        made = forest(*args, **options)
        case = {"name": name, "options": options, "target": args[1].tolist(), **made}
        forests.append(case | ({"data": data} if data else {"X": args[0].tolist(), "new": args[2].tolist()}))
        print(f"  {name}: out-of-bag error {made['oobError']}")

    print("scikit-learn's forests")
    wide, wide_y = bumps(21, n=100)
    held, held_y = bumps(22, n=400)
    many, many_k = clouds(23, n=90, apart=1.6)
    held_c, held_k = clouds(24, n=600, apart=1.6)
    levels = [
        {"name": "beer", "data": "beer", "criterion": "mse", "classes": 1, **level(cal_x, cal_y, test_x, test_y, "mse")},
        {"name": "bumps", "criterion": "mse", "classes": 1, "X": wide.tolist(), "target": wide_y.tolist(), "new": held.tolist(), "truth": held_y.tolist(), **level(wide, wide_y, held, held_y, "mse")},
        {"name": "clouds", "criterion": "gini", "classes": 3, "X": many.tolist(), "target": many_k.tolist(), "new": held_c.tolist(), "truth": held_k.tolist(), **level(many, many_k, held_c, held_k, "gini", 3, min_leaf=1)},
    ]
    for l in levels:
        print(f"  {l['name']}: out-of-bag {l['oobMean']:.4f} (SD {l['oobSd']:.4f}), test {l['testMean']:.4f} (SD {l['testSd']:.4f})")

    out = {"trees": cases, "ties": ties, "forests": forests, "level": levels}
    target = ROOT / "crates/patworks-core/tests/fixtures/trees_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}, {target.stat().st_size / 1000:.0f} kB")


if __name__ == "__main__":
    main()

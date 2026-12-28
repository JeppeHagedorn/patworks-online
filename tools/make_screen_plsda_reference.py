#!/usr/bin/env python3
"""Independent NumPy reference for screenPLSDA on beer.

    python3 -I tools/make_screen_plsda_reference.py

Writes crates/patworks-core/tests/fixtures/screen_plsda_reference.json, read
by crates/patworks-core/tests/screen_plsda_reference.rs. Written from
screenPLSDA.m, runScreen.m (finishClassification) and
evaluateScreeningUnit.m (scoreLeafClassifiers) of PATworks commit 004e1f4,
sharing no code with the port. (tests/ScreenPLSDATest.m stores no numbers.)

  classes   terciles of the extract content (three classes of 13 or 14)
  PLS-DA    deflation PLS2 on the 0/1 indicators, weights from
            numpy.linalg.svd of X'Y; class = nearest class mean of the
            training scores
  VIP       of the same PLS2, on the classes of the training rows alone
  scores    pooled error rate, balanced error, indicator RMSE per class
            averaged; weights score, they do not fit
  ranking   Python tuple sorts; "drawn" are 400 rankings of made-up models
            full of ties, NaN and infinite ratios (random.seed(4)).
"""
import json
import math
import pathlib
import random

import numpy as np
from scipy.signal import savgol_filter

ROOT = pathlib.Path(__file__).parents[1]
beer = json.loads((ROOT / "web/data/beer.json").read_text())
X = np.array(beer["calibration"]["X"], dtype=float).reshape(-1, len(beer["axis"]))
Y = np.array(beer["calibration"]["y"], dtype=float)
N = len(Y)
RANKS = np.argsort(np.argsort(Y, kind="stable"), kind="stable")
LABELS = np.array(["weak", "middle", "strong"])[RANKS * 3 // N]
CLASSES = np.unique(LABELS)
TRUTH = np.searchsorted(CLASSES, LABELS)
INDICATOR = (TRUTH[:, None] == np.arange(3)).astype(float)
COUNT = 5


def snv(m):
    return (m - m.mean(1, keepdims=True)) / m.std(1, keepdims=True)


def msc(a, b, rows):
    design = np.c_[np.ones(a.shape[1]), a.mean(0)]

    def correct(m):
        offset, slope = np.linalg.lstsq(design, m.T, rcond=None)[0]
        return (m - offset[:, None]) / slope[:, None]
    return correct(a), correct(b)


def union(a, b, rows):
    """SNV of the first 463 channels beside 4 PCA scores of the rest."""
    mean = a[:, 463:].mean(0)
    v = np.linalg.svd(a[:, 463:] - mean, full_matrices=False)[2][:4].T
    return tuple(np.hstack([snv(m[:, :463]), (m[:, 463:] - mean) @ v]) for m in (a, b))

def important(a, b, rows):
    """The 60 channels with the highest VIP of a PLS of two components on the
    class indicators of the rows of `a` (FoldPLSSelector with a PLSDA)."""
    e, f = a - a.mean(0), INDICATOR[rows] - INDICATOR[rows].mean(0)
    share, total = np.zeros(a.shape[1]), 0.0
    for _ in range(2):
        w = np.linalg.svd(e.T @ f, full_matrices=False)[0][:, 0]
        t = e @ w
        q = f.T @ t / (t @ t)
        explained = (q @ q) * (t @ t)
        share, total = share + explained * w**2, total + explained
        e, f = e - np.outer(t, e.T @ t / (t @ t)), f - np.outer(t, q)
    vip = np.sqrt(len(share) * share / total)
    order = np.argsort(-vip)
    assert vip[order[59]] - vip[order[60]] > 1e-9, "a tie at the limit"
    kept = np.sort(order[:60])
    return a[:, kept], b[:, kept]


PIPELINES = [
    ("none", lambda a, b, rows: (a, b), [{"step": "MeanCenter"}]),
    ("SNV", lambda a, b, rows: (snv(a), snv(b)), [{"step": "SNV"}]),
    ("SavGol", lambda a, b, rows: tuple(savgol_filter(m, 11, 2, deriv=1, axis=1, mode="nearest") for m in (a, b)),
     [{"step": "SavGol", "Window": 11, "PolyOrder": 2, "Derivative": 1}]),
    ("MSC", msc, [{"step": "MSC"}]),
    ("branches", union, [{"step": "ColumnTransformer", "Branches": [
        {"name": "low", "steps": [{"step": "SNV"}], "columns": list(range(463))},
        {"name": "high", "steps": [{"step": "PCA", "NumComponents": 4}], "columns": list(range(463, 926))}]}]),
    ("VIP", important, [{"step": "FoldPLSSelector", "Method": "vip", "TopK": 60,
                         "SupportModel": {"op": "plsda", "NumComponents": 2, "Scale": False, "Algorithm": 1}}]),
]


def plsda(train, rows, test):
    """Classes (count x m) and indicator predictions (count x m x 3)."""
    group, target = TRUTH[rows], INDICATOR[rows]
    mean, tmean = train.mean(0), target.mean(0)
    e, f, g = train - mean, target - tmean, test - mean
    predicted = np.tile(tmean, (len(test), 1))
    scores, new = np.zeros((len(train), 0)), np.zeros((len(test), 0))
    labels, values = [], []
    for _ in range(COUNT):
        w = np.linalg.svd(e.T @ f, full_matrices=False)[0][:, 0]
        t, s = e @ w, g @ w
        p, q = e.T @ t / (t @ t), f.T @ t / (t @ t)
        e, f, g = e - np.outer(t, p), f - np.outer(t, q), g - np.outer(s, p)
        predicted = predicted + np.outer(s, q)
        scores, new = np.c_[scores, t], np.c_[new, s]
        centres = np.array([scores[group == k].mean(0) for k in range(3)])
        labels.append(((new[:, None] - centres[None]) ** 2).sum(2).argmin(1))
        values.append(predicted)
    return np.array(labels), np.array(values)


def recall(predicted, w, rows, skip):
    values = []
    for k in range(3):
        mine = rows & (TRUTH == k)
        if not mine.any() or (skip and w[mine].sum() <= 0):
            continue
        total = w[mine].sum()
        values.append((w[mine] * (predicted[mine] == k)).sum() / total if total > 0 else math.nan)
    return float(np.mean(values)) if values else math.nan


def indicator_rmse(values, w):
    return float(np.sqrt((w[:, None] * (values - INDICATOR) ** 2).sum(0) / w.sum()).mean())


def pareto(score, ratio, count, rows):
    front, best = set(), math.inf
    for i in sorted(rows, key=lambda i: (score[i], ratio[i], count[i], i)):
        if ratio[i] < best - 1e-12:
            front.add(i)
            best = ratio[i]
    return front


def rank(error, ratio, count, folds, tolerance, max_ratio, choose):
    rows = [i for i in range(len(error)) if math.isfinite(error[i]) and math.isfinite(ratio[i])]
    clipped = [max(1.0, r) for r in ratio]
    front = pareto(error, clipped, count, rows)
    lowest = min(rows, key=lambda i: (error[i], i))
    if tolerance == "1se":
        finite = [v for v in folds[lowest] if math.isfinite(v)]
        tolerance = (math.nan if not finite else 0.0 if len(finite) == 1
                     else float(np.std(finite, ddof=1)) / math.sqrt(len(finite)))
    limit = error[lowest] + tolerance
    sweet = {i for i in rows if error[i] <= limit + 1e-12 and ratio[i] <= max_ratio}
    if not sweet:
        sweet = {i for i in front if error[i] <= limit + 1e-12}
    if choose == "fewest-components":
        order = sorted(rows, key=lambda i: (i not in sweet, count[i], error[i], clipped[i], i))
    else:
        order = sorted(rows, key=lambda i: (i not in sweet, error[i], clipped[i], count[i], i))
    place = [0] * len(error)
    for k, i in enumerate(order):
        place[i] = k + 1
    return {"rank": place, "pareto": sorted(front), "sweet": sorted(sweet), "lowest": lowest,
            "tolerance": tolerance, "limit": limit}


def clean(value):
    """NaN and infinities as null."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def screens():
    weights = {
        "plain": (5, None),
        "weighted": (5, (1 + np.arange(N) % 3).astype(float)),
        "a fold with weight in one class only": (4, np.where((np.arange(N) % 4 == 1) & (TRUTH != 0), 0.0, 1.0)),
        "a class without weight": (5, np.where(TRUTH == 1, 0.0, 1.0)),
    }
    out = []
    for name, (num_folds, w) in weights.items():
        ones = np.ones(N) if w is None else w
        folds = np.arange(N) % num_folds
        everything = np.ones(N, bool)
        models = []
        for label, transform, _ in PIPELINES:
            held, values = np.zeros((COUNT, N), int), np.zeros((COUNT, N, 3))
            for f in range(num_folds):
                train, test = folds != f, folds == f
                a, b = transform(X[train], X[test], train)
                held[:, test], values[:, test] = plsda(a, train, b)
            a, _ = transform(X, X, everything)
            fitted, fitted_values = plsda(a, everything, a)
            for k in range(COUNT):
                balanced = recall(held[k], ones, everything, False)
                rmsec, rmsecv = indicator_rmse(fitted_values[k], ones), indicator_rmse(values[k], ones)
                models.append({
                    "pipeline": label, "components": k + 1, "outOfFold": held[k].tolist(),
                    "errorRateCal": float((ones * (fitted[k] != TRUTH)).sum() / ones.sum()),
                    "errorRateCV": float((ones * (held[k] != TRUTH)).sum() / ones.sum()),
                    "balancedErrorCV": 1 - balanced, "rmsec": rmsec, "rmsecv": rmsecv, "ratio": rmsecv / rmsec,
                    "foldErrors": [1 - recall(held[k], ones, folds == f, True) for f in range(num_folds)]})
        rankings = []
        if any(math.isfinite(m["balancedErrorCV"]) for m in models):
            columns = [[m[k] for m in models] for k in ("balancedErrorCV", "ratio", "components", "foldErrors")]
            for tolerance in (0.02, 0.1, "1se"):
                for choose in ("fewest-components", "lowest-error"):
                    rankings.append({"tolerance": tolerance, "maxRatio": 1.25, "choose": choose,
                                     "expect": rank(*columns, tolerance, 1.25, choose)})
        out.append({"name": name, "folds": num_folds, "weights": None if w is None else w.tolist(),
                    "models": models, "rankings": rankings})
        print(name, [round(m["balancedErrorCV"], 3) for m in models])
    return out


def drawn():
    random.seed(4)
    cases = []
    while len(cases) < 400:
        sizes = [random.randint(8, 20) for _ in range(3)]
        hits = [[random.randint(n // 2, n) for n in sizes] for _ in range(4)]
        error, ratio, count, folds = [], [], [], []
        for _ in range(random.randint(1, 5)):
            for a in range(random.randint(1, 5)):
                error.append(1 - sum(h / n for h, n in zip(random.choice(hits), sizes)) / 3)
                ratio.append(random.choice([0.9, 0.95, 1.0, 1.1, 1.25, 1.3, random.uniform(0.8, 2)]))
                count.append(a + 1)
                folds.append([random.choice([0.0, 0.125, 0.25, 0.5, math.nan]) for _ in range(4)])
                if random.random() < 0.05:
                    error[-1] = math.nan
                if random.random() < 0.03:
                    ratio[-1] = math.inf
        finite = [e for e, r in zip(error, ratio) if math.isfinite(e) and math.isfinite(r)]
        if not finite:
            continue
        tolerance = random.choice([0.0, 0.02, 0.05, random.choice(finite) - min(finite), "1se"])
        choose = random.choice(["fewest-components", "lowest-error"])
        cases.append({"error": error, "ratio": ratio, "components": count, "foldErrors": folds,
                      "tolerance": tolerance, "maxRatio": 1.25, "choose": choose,
                      "expect": rank(error, ratio, count, folds, tolerance, 1.25, choose)})
    return cases


def main():
    out = {"labels": LABELS.tolist(), "classes": CLASSES.tolist(), "components": COUNT,
           "pipelines": [p[2] for p in PIPELINES], "screens": screens(), "drawn": drawn()}
    path = ROOT / "crates/patworks-core/tests/fixtures/screen_plsda_reference.json"
    path.write_text(json.dumps(clean(out)) + "\n")
    print("wrote", path, path.stat().st_size)


if __name__ == "__main__":
    main()

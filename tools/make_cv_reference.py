#!/usr/bin/env python3
"""Independent Python reference for the scoring of cross-validation and for
searches on spectra with gaps.

    python3 -I tools/make_cv_reference.py

Writes crates/patworks-core/tests/fixtures/cv_reference.json, read by
tools/check_cv.mjs. Shares no code with the port:

  PLS         ikpls (NumPy, algorithm 1), centred, unscaled (PLS() default)
  SNV         NumPy (n - 1)
  imputer     np.nanmean / np.nanmedian of the training rows of each fold
  scores      written from the definitions, with weights w normalised to sum
              1, effective size m = 1 / sum(w^2), errors e = p - y:
                rmse sqrt(sum w e^2), mae sum w |e|, bias sum w e,
                r2   1 - sum w e^2 / sum w (y - ybar)^2,
                sep  sqrt(sum w (e - bias)^2 m / (m - 1)),
                slope weighted least squares of p on y,
                syx  sqrt(sum w (p - line)^2 m / (m - 2)),
              rpd  s_y / rmse and rpdsep s_y / sep, with s_y =
                   sqrt(sum w (y - ybar)^2 m / (m - 1))
              pooled over all held-out rows, or the mean of the fold scores
  k-NN        scikit-learn KNeighborsClassifier (3 neighbours, Euclidean),
              a vote tied three ways going to the nearest neighbour's class
  classes     scikit-learn accuracy_score, balanced_accuracy_score and
              matthews_corrcoef with sample_weight

Cases: the manual fold calculations of PATworks' tests of cv_patworks.json
(run tools/extract_cv_fixtures.py first); SNV + PLS with 1-4 components on
beer, five venetian folds, nine metrics, both aggregations, with and
without weights; the grid, the fold fill values and a nested validation of
FittedImputer + PLS on beer with 1 % of the values missing.
"""
import json
import pathlib

import numpy as np
from ikpls.numpy import PLS
from sklearn.metrics import accuracy_score, balanced_accuracy_score, matthews_corrcoef
from sklearn.neighbors import KNeighborsClassifier

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "crates/patworks-core/tests/fixtures"
beer = json.loads((ROOT / "web/data/beer.json").read_text())
X = np.array(beer["calibration"]["X"], dtype=float)
Y = np.array(beer["calibration"]["y"], dtype=float)
N = len(Y)
W = 1.0 + np.arange(N) % 4
W[[3, 17]] = 0.0


def snv(x):
    return (x - x.mean(1, keepdims=True)) / x.std(1, ddof=1, keepdims=True)


def pls_path(xt, yt, xp, count):
    """Predictions of xp with 1..count components (count x rows)."""
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False)
    model.fit(xt, yt.reshape(-1, 1), count)
    return model.predict(xp)[:, :, 0]


def score(name, y, p, w=None):
    w = np.ones(len(y)) if w is None else np.asarray(w, dtype=float)
    keep = w > 0
    y, p, w = np.asarray(y)[keep], np.asarray(p)[keep], w[keep] / w.sum()
    m = 1 / np.sum(w**2)
    e = p - y
    bias = np.sum(w * e)
    dy = y - np.sum(w * y)
    if name == "mse":
        return np.sum(w * e**2)
    if name == "rmse":
        return np.sqrt(np.sum(w * e**2))
    if name == "mae":
        return np.sum(w * np.abs(e))
    if name == "r2":
        return 1 - np.sum(w * e**2) / np.sum(w * dy**2)
    if name == "sep":
        return np.sqrt(np.sum(w * (e - bias) ** 2) * m / (m - 1))
    if name in ("rpd", "rpdsep"):
        error = e if name == "rpd" else (e - bias) * np.sqrt(m / (m - 1))
        return np.sqrt(np.sum(w * dy**2) * m / (m - 1)) / np.sqrt(np.sum(w * error**2))
    slope = np.sum(w * dy * (p - np.sum(w * p))) / np.sum(w * dy**2)
    if name == "slope":
        return slope
    line = np.sum(w * p) + slope * dy
    return np.sqrt(np.sum(w * (p - line) ** 2) * m / (m - 2))


def scored(name, y, p, folds, w=None):
    parts = [score(name, y[r], p[r], None if w is None else w[r]) for r in folds]
    return {"pooled": score(name, y, p, w), "mean": float(np.mean(parts)), "folds": parts}


def fold_rows(ids):
    """Numbers by sorted value, text by first appearance."""
    names = sorted(set(ids)) if not isinstance(ids[0], str) else list(dict.fromkeys(ids))
    return [np.array([i for i, v in enumerate(ids) if v == name]) for name in names]


def filled(x, fill):
    return np.where(np.isnan(x), fill, x)


def imputed_path(x, y, folds, count, rule=np.nanmean):
    out = np.zeros((count, len(y)))
    fills = []
    for test in folds:
        train = np.setdiff1d(np.arange(len(y)), test)
        fill = rule(x[train], axis=0)
        fills.append(fill)
        out[:, test] = pls_path(filled(x[train], fill), y[train], filled(x[test], fill), count)
    return out, fills


def upstream():
    out = {}
    for c in json.loads((FIXTURES / "cv_patworks.json").read_text())["cases"]:
        if "X" not in c or "components" not in c or "y" not in c or c["kind"] in ("error", "nanCallback"):
            continue
        x = np.array([[np.nan if v is None else v for v in r] for r in c["X"]], dtype=float)
        y = np.array(c["y"], dtype=float)
        a = c["components"]
        w = c.get("options", {}).get("weights")
        w = None if w is None else np.array(w, dtype=float)
        if c["kind"] == "repeatedCallback":
            rows, values = [], []
            for s in c["splits"]:
                train, test = np.array(s["trainIndices"]), np.array(s["testIndices"])
                fill = np.nanmean(x[train], axis=0)
                rows += s["testIndices"]
                values += pls_path(filled(x[train], fill), y[train], filled(x[test], fill), a)[-1].tolist()
            out[c["name"]] = {"predictions": values, "score": score("rmse", y[rows], np.array(values), w[rows])}
            continue
        folds = fold_rows(c["foldIds"])
        p = imputed_path(x, y, folds, a)[0][-1]
        name = c.get("options", {}).get("scoring", "rmse")
        name = "rmse" if name == "auto" else name
        entry = {"predictions": p, "pooled": score(name, y, p, w)}
        if all(len(r) > 1 and (w is None or w[r].sum() > 0) for r in folds):
            entry |= {"mean": scored(name, y, p, folds, w)["mean"], "folds": scored(name, y, p, folds, w)["folds"]}
        out[c["name"]] = entry
    return out


def tidy(v):
    if isinstance(v, dict):
        return {k: tidy(u) for k, u in v.items()}
    if isinstance(v, (list, tuple)):
        return [tidy(u) for u in v]
    if isinstance(v, np.ndarray):
        return tidy(v.tolist())
    if isinstance(v, (np.floating, np.integer)):
        return tidy(v.item())
    return None if isinstance(v, float) and np.isnan(v) else v


def main():
    folds = [np.arange(k, N, 5) for k in range(5)]
    path = np.zeros((4, N))
    for test in folds:
        train = np.setdiff1d(np.arange(N), test)
        path[:, test] = pls_path(snv(X[train]), Y[train], snv(X[test]), 4)
    metrics = ["rmse", "mse", "mae", "r2", "sep", "slope", "syx", "rpd", "rpdsep"]
    curves = {m: {k: [scored(m, Y, p, folds, w) for p in path] for k, w in (("plain", None), ("weighted", W))} for m in metrics}

    # Gaps: every 97th value of the spectra, row by row, from the fourth.
    flat = X.ravel().copy()
    flat[3::97] = np.nan
    G = flat.reshape(X.shape)
    grid = {}
    for name, rule in (("mean", np.nanmean), ("median", np.nanmedian)):
        p, fills = imputed_path(G, Y, folds, 4, rule)
        grid[name] = {"predictions": p, "rmse": [score("rmse", Y, v) for v in p], "weightedMae": [score("mae", Y, v, W) for v in p], "rpd": [score("rpd", Y, v) for v in p], "weightedRpdsep": [score("rpdsep", Y, v, W) for v in p], "meanFoldRpd": [scored("rpd", Y, v, folds)["mean"] for v in p], "fold1Fill": fills[0][:12]}
    # Nested: four venetian outer folds; inside, three venetian folds choose 1-4 components.
    # The choice by the lowest pooled RMSE, or by the highest mean of the inner folds' RPD.
    outer = [np.arange(k, N, 4) for k in range(4)]

    def nest(metric, choose):
        chosen, oof = [], np.zeros(N)
        for test in outer:
            train = np.setdiff1d(np.arange(N), test)
            inner = [np.arange(k, len(train), 3) for k in range(3)]
            p, _ = imputed_path(G[train], Y[train], inner, 4)
            a = choose(Y[train], p, inner)
            chosen.append(a + 1)
            fill = np.nanmean(G[train], axis=0)
            oof[test] = pls_path(filled(G[train], fill), Y[train], filled(G[test], fill), a + 1)[-1]
        return {"components": chosen, "predictions": oof, "score": score(metric, Y, oof), "folds": [score(metric, Y[t], oof[t]) for t in outer]}

    nested = nest("rmse", lambda y, p, _: int(np.argmin([score("rmse", y, v) for v in p])))
    nested_rpd = nest("rpd", lambda y, p, inner: int(np.argmax([scored("rpd", y, v, inner)["mean"] for v in p])))

    # Classes: thirds of the reference values, 3-NN on the SNV spectra.
    cuts = np.sort(Y)[[N // 3, 2 * N // 3]]
    labels = np.where(Y < cuts[0], "low", np.where(Y < cuts[1], "mid", "high"))
    S, predicted = snv(X), np.empty(N, dtype=labels.dtype)
    for test in folds:
        train = np.setdiff1d(np.arange(N), test)
        model = KNeighborsClassifier(3, algorithm="brute").fit(S[train], labels[train])
        near = labels[train][model.kneighbors(S[test], return_distance=False)]
        # scikit-learn gives a tied vote to the first class in sorted order, PATworks to the nearest neighbour's.
        tied = np.array([len(set(row)) == 3 for row in near])
        predicted[test] = np.where(tied, near[:, 0], model.predict(S[test]))
    scorers = {"accuracy": accuracy_score, "balancedAccuracy": balanced_accuracy_score, "mcc": matthews_corrcoef}
    knn = {"cuts": cuts, "predictions": predicted, "scores": {}}
    for name, fn in scorers.items():
        knn["scores"][name] = {k: {"pooled": fn(labels, predicted, sample_weight=w), "folds": [fn(labels[r], predicted[r], sample_weight=None if w is None else w[r]) for r in folds]} for k, w in (("plain", None), ("weighted", W))}

    # Rank 3 plus noise with 10 % of the values missing: what MissingDataFitTest draws with randn (statuses only are asserted there).
    rng = np.random.RandomState(42)
    P = rng.standard_normal((12, 3))
    T = rng.standard_normal((30, 3)) * [5, 3, 2]
    L = T @ P.T + 10 + rng.standard_normal(12) + 0.05 * rng.standard_normal((30, 12))
    full = L.copy()
    L[rng.random_sample(L.shape) < 0.1] = np.nan
    low = {"complete": full, "X": L, "y": T @ [1, -0.5, 0.25] + 0.05 * rng.standard_normal(30)}

    out = {"weights": W, "beer": {"predictions": path, "curves": curves}, "gapped": {"start": 3, "step": 97, "grid": grid, "nested": nested, "nestedRpd": nested_rpd}, "knn": knn, "lowRank": low, "upstream": upstream()}
    (FIXTURES / "cv_reference.json").write_text(json.dumps(tidy(out)) + "\n")
    print("wrote cv_reference.json; best:", {k: int(np.argmin(v["rmse"])) + 1 for k, v in grid.items()}, "nested", nested["components"], nested["score"], nested_rpd["components"], nested_rpd["score"])


if __name__ == "__main__":
    main()

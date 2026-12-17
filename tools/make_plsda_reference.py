#!/usr/bin/env python3
"""Independent Python reference for PLS-DA, its path search and the
classification metrics (patworks_core::{plsda, plsda_search, class_metrics}).

    pip install numpy scipy scikit-learn ikpls==6.1.2
    python3 -I tools/make_plsda_reference.py

Writes crates/patworks-core/tests/fixtures/plsda_reference.json (NaN as
null), read by crates/patworks-core/tests/plsda_reference.rs and
tools/check_plsda.mjs.

Written from PATworks' definitions (PLSDA.m's help: 0/1 indicator
responses, PLS2, class centroids = mean calibration X-scores, nearest
centroid in plain Euclidean distance over the score columns, first class on
ties; predictProba = softmax of minus the distances; decisionFunction =
minus the distances, or d1 - d2 with two classes; evaluate.m and
classificationReport.m's help for the metrics), not from the Rust port:

  PLS2    an explicit NIPALS-free PLS2 here: weights are the dominant left
          singular vector (numpy.linalg.svd) of X_a' Y of the deflated X_a,
          X deflated by t p', R = W (P'W)^-1, scores T = X R. Cross-checked
          below, before anything is written, against ikpls 6.1.2 (algorithm
          1) and scikit-learn's PLSRegression (tol=1e-30): scores agree up
          to column signs.
  rule    scikit-learn's NearestCentroid on the PLSRegression scores (the
          "PLS-DA equivalent" built from scikit-learn parts) must give the
          same labels as the numpy rule; distances are computed directly as
          ||t - c|| (PATworks expands the square).
  metrics sklearn.metrics accuracy_score, balanced_accuracy_score,
          matthews_corrcoef, confusion_matrix and
          precision_recall_fscore_support (zero_division=nan), with sample
          weights. Two conventions differ from scikit-learn and are applied
          here from PATworks' documentation: an MCC whose denominator is
          zero is NaN (scikit-learn: 0), and a per-class F1 of a class with
          no members that is never assigned is NaN.

Datasets:
  iris       Fisher's iris from scikit-learn (150 x 4, three classes);
             PLS-DA with 1-3 components, centred and autoscaled; a path
             search over no preprocessing and column autoscaling
             (StandardScaler, refitted in every fold), 1-4 components,
             venetian folds (row i in fold i mod 5)
  beer       web/data/beer.json, 1100-1328 nm; classes from the extract:
             "low" below 10.6, "medium" below 11.5, "high" otherwise (13, 14
             and 13 calibration beers). SNV and MSC (reference
             the training mean, refitted in every fold), PLS-DA 1-8
             components, venetian 5 folds; the calibration fit with each
             count predicts the 20 test beers
  synthetic  48 x 40 spectra of three classes (24, 14, 10 rows) whose band
             positions differ, rows shuffled; venetian 4 folds; sample
             weights; scored by MCC and accuracy, pooled and mean-fold, with
             and without a score tolerance of 0.05
  metrics    random label vectors (numbers and text, 2-5 classes, with and
             without weights and class orders), one with unassigned ("")
             predictions for the report
"""
import json
import math
import pathlib

import ikpls
import numpy as np
import scipy
import sklearn
from ikpls.numpy import PLS as IKPLS
from sklearn.cross_decomposition import PLSRegression
from sklearn.datasets import load_iris
from sklearn.metrics import (accuracy_score, balanced_accuracy_score, confusion_matrix,
                             matthews_corrcoef, precision_recall_fscore_support)
from sklearn.neighbors import NearestCentroid

ROOT = pathlib.Path(__file__).resolve().parents[1]
EPS = np.finfo(float).eps
# The 1100-1328 nm window (inclusive) of the README's interval preset.
BEER_WINDOW = (1100, 1328)


# ------------------------------------------------------------------ PLS-DA


def blocks(X, Y, scale):
    """Centre, and with scale divide by the n-1 standard deviation (a column
    with std <= eps keeps 1), as PATworks' preparePLSBlocks."""
    xm, ym = X.mean(axis=0), Y.mean(axis=0)
    xs, ys = np.ones(X.shape[1]), np.ones(Y.shape[1])
    if scale:
        xs, ys = X.std(axis=0, ddof=1), Y.std(axis=0, ddof=1)
        xs[xs <= EPS], ys[ys <= EPS] = 1.0, 1.0
    return (X - xm) / xs, (Y - ym) / ys, xm, xs


def pls2_rotations(Xc, Yc, count):
    """R (p x count) with T = Xc R, by SVD of the deflated cross product."""
    Xa = Xc.copy()
    W, P = [], []
    for _ in range(count):
        U, _, _ = np.linalg.svd(Xa.T @ Yc, full_matrices=False)
        w = U[:, 0]
        t = Xa @ w
        p = Xa.T @ t / (t @ t)
        Xa = Xa - np.outer(t, p)
        W.append(w)
        P.append(p)
    W, P = np.array(W).T, np.array(P).T
    return W @ np.linalg.inv(P.T @ W)


def indicator(labels, classes):
    Y = np.zeros((len(labels), len(classes)))
    if len(classes) > 1:
        for i, label in enumerate(labels):
            Y[i, classes.index(label)] = 1.0
    return Y


def classes_of(labels):
    return sorted(set(labels))


class PLSDA:
    def __init__(self, X, labels, count, scale):
        self.classes = classes_of(labels)
        Y = indicator(labels, self.classes)
        Xc, Yc, self.xm, self.xs = blocks(X, Y, scale)
        self.R = pls2_rotations(Xc, Yc, count)
        self.T = Xc @ self.R
        codes = np.array([self.classes.index(v) for v in labels])
        self.centroids = np.array([self.T[codes == k].mean(axis=0) for k in range(len(self.classes))])
        self.count, self.scale = count, scale
        self._cross_check(X, Y, labels)

    def _cross_check(self, X, Y, labels):
        """ikpls and scikit-learn give the same scores up to column signs."""
        if len(self.classes) < 2:
            return
        ik = IKPLS(algorithm=1, center_X=True, center_Y=True, scale_X=self.scale, scale_Y=self.scale,
                   ddof=1, dtype=np.float64)
        ik.fit(X, Y, self.count)
        Tik = ((X - self.xm) / self.xs) @ ik.R
        sk = PLSRegression(n_components=self.count, scale=self.scale, tol=1e-30, max_iter=5000).fit(X, Y)
        for other in (Tik, sk.x_scores_):
            signs = np.sign((other * self.T).sum(axis=0))
            gap = np.abs(other * signs - self.T).max() / np.abs(self.T).max()
            assert gap < 1e-8, gap
        # The scikit-learn PLS-DA: PLSRegression scores + NearestCentroid.
        ours = np.array([self.classes[k] for k in self.codes_of(self.T)])
        nc = NearestCentroid().fit(sk.x_scores_, np.array(labels))
        assert (nc.predict(sk.transform(X)) == ours).all()

    def scores(self, X):
        return ((X - self.xm) / self.xs) @ self.R

    def distances(self, X, count=None):
        count = count or self.count
        T = self.scores(X)[:, :count]
        C = self.centroids[:, :count]
        return np.linalg.norm(T[:, None, :] - C[None, :, :], axis=2)

    def codes_of(self, T):
        D = np.linalg.norm(T[:, None, :] - self.centroids[None, :, :], axis=2)
        return D.argmin(axis=1)

    def predict(self, X, count=None):
        return [self.classes[k] for k in self.distances(X, count).argmin(axis=1)]

    def proba(self, X, count=None):
        D = self.distances(X, count)
        E = np.exp(-(D - D.min(axis=1, keepdims=True)))
        return E / E.sum(axis=1, keepdims=True)

    def decision(self, X, count=None):
        D = self.distances(X, count)
        return D[:, :1] - D[:, 1:2] if D.shape[1] == 2 else -D


# ------------------------------------------------------------------ metrics


def nan_to_none(value):
    if isinstance(value, dict):
        return {k: nan_to_none(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [nan_to_none(v) for v in value]
    if isinstance(value, (float, np.floating)):
        return None if math.isnan(value) else float(value)
    if isinstance(value, np.integer):
        return int(value)
    return value


def mcc_or_nan(truth, predicted, weights=None):
    """scikit-learn's MCC, NaN (PATworks) where all predictions or all true
    labels fall in one class."""
    t, p = np.asarray(truth), np.asarray(predicted)
    w = np.ones(len(t)) if weights is None else np.asarray(weights)
    live = w > 0
    if len(set(t[live])) < 2 or len(set(p[live])) < 2:
        return math.nan
    return float(matthews_corrcoef(t, p, sample_weight=weights))


def class_scores(truth, predicted, weights=None, order=None):
    """accuracy, balancedAccuracy, mcc, confusion, class order and recall."""
    order = order if order is not None else sorted(set(truth) | set(predicted))
    counts = confusion_matrix(truth, predicted, labels=order, sample_weight=weights).astype(float)
    support = counts.sum(axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        recall = np.diag(counts) / support
    return {
        "accuracy": float(accuracy_score(truth, predicted, sample_weight=weights)),
        "balancedAccuracy": float(balanced_accuracy_score(truth, predicted, sample_weight=weights)),
        "mcc": mcc_or_nan(truth, predicted, weights),
        "confusion": counts.tolist(),
        "classOrder": list(order),
        "classRecall": recall.tolist(),
        "classMcc": [mcc_or_nan(np.asarray(truth) == c, np.asarray(predicted) == c, weights)
                     for c in order],
    }


def report(truth, predicted, classes=None):
    """classificationReport with labels: "" is not assigned. Labels are
    compared as text; numbers (integers here) sort as numbers."""
    numeric = all(not isinstance(v, str) for v in list(truth) + list(predicted))
    if classes is None and numeric:
        classes = [str(v) for v in sorted(set(truth) | set(predicted))]
    truth = [str(v) for v in truth]
    predicted = [str(v) for v in predicted]
    classes = classes or sorted(set(truth) | {p for p in predicted if p != ""})
    n = len(truth)
    precision, recall, f1, support = precision_recall_fscore_support(
        truth, predicted, labels=classes, average=None, zero_division=np.nan)
    rows = []
    for k, c in enumerate(classes):
        t = np.array([v == c for v in truth])
        a = np.array([v == c for v in predicted])
        tp, fn, fp = int((t & a).sum()), int((t & ~a).sum()), int((~t & a).sum())
        tn = n - tp - fn - fp
        mcc = mcc_or_nan(t, a)
        # PATworks: NaN when a factor of the denominator is zero.
        if 0 in (tp + fp, tp + fn, tn + fp, tn + fn):
            mcc = math.nan
        f = float(f1[k]) if (2 * tp + fp + fn) > 0 else math.nan
        rows.append({"class": c, "support": int(support[k]), "assigned": int(a.sum()), "tp": tp,
                     "fn": fn, "fp": fp, "tn": tn, "sensitivity": float(recall[k]),
                     "specificity": tn / (tn + fp) if tn + fp else math.nan,
                     "precision": float(precision[k]), "f1": f, "mcc": mcc,
                     "notAssigned": int((t & np.array([v == "" for v in predicted])).sum())})
    present = [r for r in rows if r["support"] > 0]
    # Overall MCC: "not assigned" as one more class (scikit-learn's labels).
    with_none = [p if p != "" else "\u0000none" for p in predicted]
    return {
        "classes": classes,
        "perClass": rows,
        "accuracy": float(np.mean([t == p for t, p in zip(truth, predicted)])),
        "balancedAccuracy": float(np.mean([r["sensitivity"] for r in present])),
        "macroF1": float(np.mean([r["f1"] for r in present])),
        "mcc": mcc_or_nan(truth, with_none),
        "numNotAssigned": sum(p == "" for p in predicted),
    }


def random_labels(rng, n, k, accuracy, text):
    truth = rng.integers(1, k + 1, size=n)
    wrong = rng.random(n) > accuracy
    shift = rng.integers(1, k, size=n)
    predicted = np.where(wrong, (truth - 1 + shift) % k + 1, truth)
    if text:
        names = ["alpha", "Beta", "gamma", "delta", "Zeta"]
        return [names[v - 1] for v in truth], [names[v - 1] for v in predicted]
    return [int(v) * 10 - 25 for v in truth], [int(v) * 10 - 25 for v in predicted]


def metric_cases():
    rng = np.random.default_rng(20261217)
    cases = []
    for seed, (n, k, acc, text, weighted, extra) in enumerate([
        (30, 2, 0.8, False, False, False), (41, 3, 0.6, True, False, False),
        (57, 4, 0.5, False, True, False), (25, 5, 0.4, True, True, True),
        (60, 3, 0.9, True, True, False), (18, 2, 0.3, False, True, True),
        (12, 3, 1.0, True, False, False),
    ]):
        truth, predicted = random_labels(rng, n, k, acc, text)
        weights = rng.uniform(0.0, 3.0, size=n) if weighted else None
        if weighted:
            weights[rng.integers(0, n, size=3)] = 0.0
        order = None
        if extra:
            order = sorted(set(truth) | set(predicted), key=str, reverse=True)
            order = order + (["unused"] if text else [999])
        scores = class_scores(truth, predicted, weights, order)
        cases.append({"truth": truth, "predicted": predicted,
                      "weights": None if weights is None else weights.tolist(),
                      "classOrder": order, **scores,
                      "report": report(truth, predicted)})
    # All predictions in one class: undefined MCC.
    truth, predicted = ["a", "a", "b", "b"], ["a", "a", "a", "a"]
    cases.append({"truth": truth, "predicted": predicted, "weights": None, "classOrder": None,
                  **class_scores(truth, predicted), "report": report(truth, predicted)})
    # Unassigned predictions in the report.
    truth = ["A", "A", "A", "B", "B", "B", "C", "C"]
    predicted = ["A", "", "A", "B", "", "A", "C", "B"]
    reports = [{"truth": truth, "predicted": predicted, "report": report(truth, predicted)}]
    return cases, reports


# ------------------------------------------------------------------ path search


def venetian(n, k):
    return np.arange(n) % k


def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)


def prefix(name, Xtrain):
    """A preprocessing candidate fitted on the training rows: a function of new rows."""
    if name == "none":
        return lambda A: A
    if name == "snv":
        return snv
    if name == "standardScale":
        m, s = Xtrain.mean(axis=0), Xtrain.std(axis=0, ddof=1)
        s[s == 0] = 1.0
        return lambda A: (A - m) / s
    if name == "msc":
        reference = Xtrain.mean(axis=0)

        def apply(A):
            design = np.column_stack([reference, np.ones_like(reference)])
            coef = np.linalg.lstsq(design, A.T, rcond=None)[0]
            return (A - coef[1][:, None]) / coef[0][:, None]
        return apply
    raise ValueError(name)


def path_search(X, labels, candidates, components, folds, scale=False, scoring="balancedAccuracy",
                aggregation="pooled", weights=None, tolerance=None):
    """plsdaPathSearch with fold ids, from its documentation: every
    candidate's preprocessing fitted on each training fold, a PLS-DA model
    per count, scores pooled over all held-out rows or averaged over folds,
    the highest score (first on ties) or, with a tolerance, the fewest
    components within it (then the best candidate at that count)."""
    labels = list(labels)
    n = len(labels)
    rows = []
    for g, name in enumerate(candidates):
        oof = {c: [None] * n for c in components}
        fold_scores = {c: [] for c in components}
        for fold in sorted(set(folds)):
            test = [i for i in range(n) if folds[i] == fold]
            train = [i for i in range(n) if folds[i] != fold]
            apply = prefix(name, X[train])
            Xtr, Xte = apply(X[train]), apply(X[test])
            for c in components:
                # An independent fit per count (the port reads the smaller
                # counts from one fit with the most components).
                model = PLSDA(Xtr, [labels[i] for i in train], c, scale)
                predicted = model.predict(Xte)
                for i, p in zip(test, predicted):
                    oof[c][i] = p
                w = None if weights is None else weights[test]
                fold_scores[c].append(class_scores([labels[i] for i in test], predicted, w)[scoring])
        for c in components:
            pooled = class_scores(labels, oof[c], weights)[scoring]
            mean = float(np.mean(fold_scores[c]))
            rows.append({"candidate": g, "numComponents": c, "predictions": oof[c],
                         "foldScores": fold_scores[c], "meanScore": mean, "pooledScore": pooled,
                         "selectionScore": pooled if aggregation == "pooled" else mean})
    scores = [r["selectionScore"] for r in rows]
    optimal = int(np.argmax(scores))  # first of the highest
    best = optimal
    if tolerance is not None:
        fewest = min(r["numComponents"] for r in rows
                     if abs(r["selectionScore"] - scores[optimal]) <= tolerance)
        at = [k for k, r in enumerate(rows) if r["numComponents"] == fewest]
        best = at[int(np.argmax([scores[k] for k in at]))]
    order = sorted(range(len(rows)), key=lambda k: (-scores[k], k))
    for rank, k in enumerate(order):
        rows[k]["rank"] = rank + 1
    return {"candidates": candidates, "components": components, "foldIds": [int(f) for f in folds],
            "scale": scale, "scoring": scoring, "aggregation": aggregation,
            "weights": None if weights is None else weights.tolist(), "scoreTolerance": tolerance,
            "rows": rows, "bestIndex": best, "optimalIndex": optimal}


def model_case(name, X, labels, Xtest, count, scale):
    model = PLSDA(X, labels, count, scale)
    return {
        "name": name, "numComponents": count, "scale": scale, "classes": model.classes,
        "centroids": model.centroids.tolist(), "trainScores": model.T.tolist(),
        "testScores": model.scores(Xtest).tolist(),
        "path": [{"labels": model.predict(Xtest, a), "probabilities": model.proba(Xtest, a).tolist(),
                  "decision": model.decision(Xtest, a).tolist()} for a in range(1, count + 1)],
        "trainLabels": model.predict(X),
    }


def main() -> None:
    iris = load_iris()
    names = [str(iris.target_names[t]) for t in iris.target]
    Xi = iris.data
    cases, reports = metric_cases()

    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    window = (np.array(beer["axis"]) >= BEER_WINDOW[0]) & (np.array(beer["axis"]) <= BEER_WINDOW[1])
    Xb, Xbt = np.array(beer["calibration"]["X"])[:, window], np.array(beer["test"]["X"])[:, window]

    def beer_class(v):
        return "low" if v < 10.6 else "medium" if v < 11.5 else "high"
    yb = [beer_class(v) for v in beer["calibration"]["y"]]
    ybt = [beer_class(v) for v in beer["test"]["y"]]
    beer_test = []
    for count in range(1, 9):
        model = PLSDA(snv(Xb), yb, count, False)
        predicted = model.predict(snv(Xbt))
        beer_test.append({"numComponents": count, "predicted": predicted,
                          **class_scores(ybt, predicted), "report": report(ybt, predicted)})

    rng = np.random.default_rng(48)
    sizes = [24, 14, 10]
    axis = np.linspace(0, 1, 40)
    Xs, ys = [], []
    for k, (size, centre) in enumerate(zip(sizes, [0.45, 0.5, 0.55])):
        for _ in range(size):
            height, shift = 1 + 0.2 * rng.standard_normal(), 0.02 * rng.standard_normal()
            Xs.append(height * np.exp(-((axis - centre - shift) / 0.08) ** 2) + 0.05 * rng.standard_normal(40))
            ys.append(f"class{k + 1}")
    order = rng.permutation(len(ys))
    Xs, ys = np.array(Xs)[order], [ys[i] for i in order]
    ws = rng.uniform(0.2, 3.0, size=len(ys))

    out = {
        "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "sklearn": sklearn.__version__,
                     "ikpls": "6.1.2"},
        "metrics": cases,
        "reports": reports,
        "models": [
            model_case("iris, centred, 3 LV", Xi, names, Xi[::7], 3, False),
            model_case("iris, autoscaled, 3 LV", Xi, names, Xi[::7], 3, True),
            model_case("synthetic, centred, 4 LV", Xs, ys, Xs[::5], 4, False),
            model_case("beer SNV, centred, 5 LV", snv(Xb), yb, snv(Xbt), 5, False),
        ],
        "iris": {"X": Xi.tolist(), "labels": names},
        "synthetic": {"X": Xs.tolist(), "labels": ys},
        "beer": {"calibrationLabels": yb, "testLabels": ybt, "thresholds": [10.6, 11.5],
                 "window": list(BEER_WINDOW), "columns": np.flatnonzero(window).tolist(), "test": beer_test},
        "searches": [
            {"data": "iris", **path_search(Xi, names, ["none", "standardScale"], [1, 2, 3, 4],
                                           venetian(150, 5))},
            {"data": "iris", **path_search(Xi, names, ["none"], [3, 1, 2], venetian(150, 5),
                                           scale=True, scoring="mcc")},
            {"data": "beer", **path_search(Xb, yb, ["snv", "msc"], list(range(1, 9)), venetian(40, 5))},
            {"data": "synthetic", **path_search(Xs, ys, ["none", "snv"], [1, 2, 3, 4, 5], venetian(48, 4),
                                                scoring="mcc", weights=ws)},
            {"data": "synthetic", **path_search(Xs, ys, ["none", "snv"], [1, 2, 3, 4, 5], venetian(48, 4),
                                                scoring="accuracy", aggregation="mean-fold", weights=ws,
                                                tolerance=0.05)},
        ],
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/plsda_reference.json"
    target.write_text(json.dumps(nan_to_none(out), separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

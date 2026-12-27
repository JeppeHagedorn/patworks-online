#!/usr/bin/env python3
"""Independent Python reference for the searches on lists of splits.

    python3 -I tools/make_searches_reference.py

Writes crates/patworks-core/tests/fixtures/searches_reference.json, read by
tools/check_searches.mjs. Data: tools/fixtures/contract_data.json (36 rows of
40 variables). It shares no code with the port:

  designs     four lists of splits drawn here with NumPy's own generator, held
              in the file: 5 folds five times, 3 hold-outs of 9 rows, 4 time
              windows of 6 rows after 12 or more, and 3 lists of 20 rows with
              6 others, which overlap, leave rows out and are in no order.
  steps       SNV and MSC (against the mean of the training rows) in NumPy.
  PLS1        the NIPALS formulas for one response (Wold): w = X'y / |X'y|,
              t = Xw, p = X't / t't, q = y't / t't, X - tp', y - qt, centred
              on the training rows, b = W (P'W)^-1 q.
  scores      for each candidate the metric of every split, their mean, and
              the metric of all held-out rows put one split after the other;
              RMSE and R2 (about the mean of the rows scored), and RMSE with
              row weights.
  GridSearchCV  of scikit-learn, given the same lists as `cv`, for pipelines of
              SNV (or MSC) and PLSRegression(scale=False): the mean over the
              splits of each candidate's RMSE, and its choice. This is the
              "mean-fold" score.
"""
import json
import pathlib

import numpy as np
from sklearn.base import BaseEstimator, TransformerMixin
from sklearn.cross_decomposition import PLSRegression
from sklearn.model_selection import GridSearchCV
from sklearn.pipeline import Pipeline

ROOT = pathlib.Path(__file__).resolve().parents[1]
data = json.loads((ROOT / "tools/fixtures/contract_data.json").read_text())
X = np.array(data["X"], dtype=float)
Y = np.array(data["y"], dtype=float)
N = len(Y)
WEIGHTS = np.array([(3 * i) % 4 for i in range(N)], dtype=float)  # (every fourth row counts for nothing)
COMPONENTS = [1, 2, 3, 4]


class SNV(TransformerMixin, BaseEstimator):
    def fit(self, X, y=None):
        self.n_features_in_ = X.shape[1]
        return self

    def transform(self, X):
        return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, ddof=1, keepdims=True)


class MSC(TransformerMixin, BaseEstimator):
    def fit(self, X, y=None):
        self.reference_ = X.mean(axis=0)
        return self

    def transform(self, X):
        r = self.reference_ - self.reference_.mean()
        centred = X - X.mean(axis=1, keepdims=True)
        slope = centred @ r / (r @ r)
        return centred / slope[:, None] + self.reference_.mean()


STEPS = {"snv": SNV, "msc": MSC}


def designs():
    rs = np.random.default_rng(20261227)
    out = {}
    repeats = []
    for _ in range(5):
        order = rs.permutation(N)
        for k in range(5):
            test = np.sort(order[k::5])
            repeats.append((np.setdiff1d(np.arange(N), test), test))
    out["repeats"] = repeats
    out["hold-outs"] = [(np.setdiff1d(np.arange(N), test), test) for test in (np.sort(rs.permutation(N)[:9]) for _ in range(3))]
    out["time"] = [(np.arange(12 + 6 * k), np.arange(12 + 6 * k, 18 + 6 * k)) for k in range(4)]
    lists = []
    for _ in range(3):
        order = rs.permutation(N - 4)  # (the last four rows are in no list)
        lists.append((order[:20], order[20:26]))
    out["own lists"] = lists
    return out


def pls1(X, y, count):
    """The coefficients of 1..count components on centred data, by NIPALS."""
    x_mean, y_mean = X.mean(axis=0), y.mean()
    E, f = X - x_mean, y - y_mean
    W, P, q = [], [], []
    fits = []
    for _ in range(count):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        p = E.T @ t / (t @ t)
        c = f @ t / (t @ t)
        E, f = E - np.outer(t, p), f - c * t
        W.append(w), P.append(p), q.append(c)
        Wa, Pa = np.array(W).T, np.array(P).T
        fits.append((Wa @ np.linalg.solve(Pa.T @ Wa, np.array(q)), x_mean, y_mean))
    return fits


def rmse(y, p, w=None):
    return float(np.sqrt(np.average((y - p) ** 2, weights=w)))


def r2(y, p, w=None):
    return float(1 - np.average((y - p) ** 2, weights=w) / np.average((y - np.average(y, weights=w)) ** 2, weights=w))


def main():
    out = {"weights": WEIGHTS.tolist(), "components": COMPONENTS, "designs": {}}
    for name, splits in designs().items():
        order = np.concatenate([test for _, test in splits])
        entry = {
            "splits": [{"trainIndices": train.tolist(), "testIndices": test.tolist()} for train, test in splits],
            "testCounts": np.bincount(order, minlength=N).tolist(),
            "candidates": [],
        }
        held = {}
        for step, make in STEPS.items():
            parts = []
            for train, test in splits:
                fitted = make().fit(X[train])
                fits = pls1(fitted.transform(X[train]), Y[train], max(COMPONENTS))
                seen = fitted.transform(X[test])
                parts.append([(seen - xm) @ b + ym for b, xm, ym in fits])
            for a in COMPONENTS:
                held[step, a] = [part[a - 1] for part in parts]
        for (step, a), parts in held.items():
            pooled = np.concatenate(parts)
            row = {"step": step, "components": a, "predictions": pooled.tolist()}
            for key, metric, w in (("rmse", rmse, None), ("r2", r2, None), ("weighted", rmse, WEIGHTS)):
                of = lambda rows, p: metric(Y[rows], p, None if w is None else w[rows])
                folds = [of(test, p) for (_, test), p in zip(splits, parts)]
                row[key] = {"folds": folds, "mean": float(np.mean(folds)), "pooled": of(order, pooled)}
            entry["candidates"].append(row)
        search = GridSearchCV(
            Pipeline([("step", SNV()), ("pls", PLSRegression(scale=False))]),
            [{"step": [make()], "pls__n_components": COMPONENTS} for make in STEPS.values()],
            cv=[(train, test) for train, test in splits],
            scoring="neg_root_mean_squared_error",
            refit=False,
        ).fit(X, Y)
        entry["gridSearchCV"] = {"mean": (-search.cv_results_["mean_test_score"]).tolist(), "bestIndex": int(np.argmax(search.cv_results_["mean_test_score"]))}
        apart = max(abs(row["rmse"]["mean"] - m) for row, m in zip(entry["candidates"], entry["gridSearchCV"]["mean"]))
        print(f"{name}: {len(splits)} splits; formulas and scikit-learn differ by {apart:.1e}")
        out["designs"][name] = entry
    path = ROOT / "crates/patworks-core/tests/fixtures/searches_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()

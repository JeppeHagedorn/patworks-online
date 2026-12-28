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
  intervals   PLS1 with 1 to 3 components on windows of 10 variables, cut after
              SNV or MSC of the whole spectrum was fitted on the training rows:
              for each window, step and count the pooled RMSE, R2, weighted RMSE
              and the mean of the splits' RMSE; the predictions of the lowest
              pooled RMSE; and of each one or two windows together the lowest
              pooled RMSE and the lowest weighted one
  screens     screenPLS and screenPLSDA of the spectra as they are, after SNV
              and after MSC, with 1 to 4 components: the formulas above, and
              for the classes PLS of their 0/1 columns with the leading left
              singular vector of X'Y as weights and the nearest mean of the
              scores. Of all rows fitted together RMSEC and R2; of all held-out
              appearances RMSECV, R2, bias, SEP, slope and residual SD of the
              line of the predictions on the references, and for the classes
              the error rate, the balanced error (1 - the mean recall of the
              classes held out) and the RMSE of the 0/1 columns, with and
              without row weights; the rank by runScreen's rules with the
              limit of one standard error of the splits' errors; and what each
              row was given by the last split that held it out. A training set
              that lacks a class has no PLS-DA (null).
  genetic     searchGenetic and fillPopulation of multiIntervalPLSSearch.m
              written from the .m file, on NumPy's RandomState (the generator
              of MATLAB's mt19937ar stream): rand its doubles, randi one of
              them scaled, and randperm(n, k) the first k places of n of them
              in ascending order, which is not known to be MATLAB's. The
              combinations in the order in which they were scored, for
              PATworks' test data cut to windows of one variable and for the
              data above on the five times 5 folds.
  classifierGrids  GridSearchCV again, on the same lists, for the three
              classifiers below, each with four settings (settings): the mean
              over the splits of the accuracy and of the balanced accuracy
  nested      GridSearchCV once more, fitted on the training rows of each
              split of each list, with the row at place i among them in inner
              fold i mod 3: what it chooses by the mean over the inner folds
              (RMSE; the accuracy of the classifiers) among the settings above,
              and what the choice, refitted on all training rows, predicts of
              the held-out ones. The metric of every split and of all rows.
  inTime      the same with windows in time at both levels, for PLS1 and knn:
              the rows were measured in an order drawn here (measured, the
              place of each row; an order in which each outer window has
              another choice); 3 outer windows of 6 rows after 18 or more, and
              in the training rows of each 3 inner windows after 8 or more, 1
              row between left out, as long as they fit (3, 5 and 7 rows)
  permutations  six row orders drawn here; on the first and the third list
              the statistic of the data as they are and with the references or
              classes in each order: the RMSE of PLS1 with 3 components, the
              accuracy of knn and lda, the balanced accuracy of plsda
  iris        MCC of the PLS-DA below without SNV, 1 to 3 components, the rows
              of scikit-learn's iris dealt to 5 folds one by one
  classes     the rows in three classes by the third of the references they are
              in; on each list the held-out labels of three classifiers behind
              SNV, one split after the other:
                knn    the 5 nearest, by 1/distance: scikit-learn's
                       KNeighborsClassifier
                lda    class means, the covariance about them over n - K, a
                       tenth of it moved to trace/p on the diagonal, class
                       shares of the training rows as priors: NumPy
                plsda  scikit-learn's PLSRegression(scale=False) on 0/1 columns
                       of the classes with 3 components, and the nearest mean of
                       the scores
              and scikit-learn's accuracy (of every split and pooled), balanced
              accuracy and Matthews correlation (pooled) of these labels.
"""
import itertools
import json
import math
import pathlib
import warnings

import numpy as np
from sklearn.base import BaseEstimator, ClassifierMixin, TransformerMixin
from sklearn.cross_decomposition import PLSRegression
from sklearn.datasets import load_iris
from sklearn.metrics import accuracy_score, balanced_accuracy_score, matthews_corrcoef
from sklearn.model_selection import GridSearchCV
from sklearn.neighbors import KNeighborsClassifier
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


NAMES = np.array(["a", "b", "c"])
CLASSES = NAMES[np.minimum(2, 3 * np.array([np.sum(Y < v) for v in Y]) // N)]


def knn(X, c, seen, neighbors=5):
    return KNeighborsClassifier(neighbors, weights="distance").fit(X, c).predict(seen)


def lda(X, c, seen, regularization=0.1):
    names, n = np.unique(c), len(c)
    means = np.array([X[c == k].mean(axis=0) for k in names])
    within = sum((X[c == k] - m).T @ (X[c == k] - m) for k, m in zip(names, means)) / (n - len(names))
    p = X.shape[1]
    S = (1 - regularization) * within + regularization * np.trace(within) / p * np.eye(p)
    scores = []
    for k, m in zip(names, means):
        d = seen - m
        scores.append(np.log(np.mean(c == k)) - 0.5 * np.sum(d * np.linalg.solve(S, d.T).T, axis=1))
    return names[np.argmax(scores, axis=0)]


def plsda(X, c, seen, components=3):
    names = np.unique(c)
    fitted = PLSRegression(components, scale=False, tol=1e-14, max_iter=100000).fit(X, (c[:, None] == names).astype(float))
    T, S = fitted.transform(X), fitted.transform(seen)
    means = np.array([T[c == k].mean(axis=0) for k in names])
    return names[np.argmin(np.linalg.norm(S[:, None] - means, axis=2), axis=1)]


class Labelling(ClassifierMixin, BaseEstimator):
    """One of the three above as an estimator of scikit-learn."""

    def __init__(self, how="lda", setting=None):
        self.how, self.setting = how, setting

    def fit(self, X, y):
        self.seen_, self.classes_ = (X, y), np.unique(y)
        return self

    def predict(self, X):
        return CLASSIFIERS[self.how](*self.seen_, X, self.setting)


CLASSIFIERS = {"knn": knn, "lda": lda, "plsda": plsda}
SETTINGS = {"knn": [1, 3, 5, 7], "lda": [0.05, 0.1, 0.5, 0.9], "plsda": [1, 2, 3, 4]}


def rmse(y, p, w=None):
    return float(np.sqrt(np.average((y - p) ** 2, weights=w)))


def r2(y, p, w=None):
    return float(1 - np.average((y - p) ** 2, weights=w) / np.average((y - np.average(y, weights=w)) ** 2, weights=w))


def intervals(splits, width=10, components=(1, 2, 3)):
    """PLS1 on windows of the fitted rows, one alone and two together."""
    order = np.concatenate([test for _, test in splits])
    fitted = {step: [(m.transform(X[train]), Y[train], m.transform(X[test])) for train, test in splits for m in [make().fit(X[train])]] for step, make in STEPS.items()}
    count = X.shape[1] // width

    def held(windows, step):
        cols = np.concatenate([np.arange(k * width, (k + 1) * width) for k in windows])
        parts = [[(seen[:, cols] - xm) @ b + ym for b, xm, ym in pls1(own[:, cols], y, max(components))] for own, y, seen in fitted[step]]
        return [[part[a - 1] for part in parts] for a in components]

    rows, best = [], None
    for k in range(count):
        for step in STEPS:
            for a, parts in zip(components, held([k], step)):
                pooled = np.concatenate(parts)
                row = {
                    "interval": k, "step": step, "components": a, "rmse": rmse(Y[order], pooled), "r2": r2(Y[order], pooled), "weighted": rmse(Y[order], pooled, WEIGHTS[order]),
                    "mean": float(np.mean([rmse(Y[test], p) for (_, test), p in zip(splits, parts)])),
                }
                rows.append(row)
                if best is None or row["rmse"] < best[0]:
                    best = row["rmse"], pooled
    subsets = [(k,) for k in range(count)] + [(j, k) for j in range(count) for k in range(j + 1, count)]
    together = []
    for windows in subsets:
        pools = [np.concatenate(parts) for step in STEPS for parts in held(windows, step)]
        together.append({"intervals": list(windows), "rmse": min(rmse(Y[order], p) for p in pools), "weighted": min(rmse(Y[order], p, WEIGHTS[order]) for p in pools)})
    return {"width": width, "components": list(components), "rows": rows, "predictions": best[1].tolist(), "subsets": together}


def plsda_path(X, c, seen, count):
    """The classes and the values of the 0/1 columns of 1..count components."""
    group = (c[:, None] == NAMES).astype(float)
    mean, level = X.mean(axis=0), group.mean(axis=0)
    E, F, G = X - mean, group - level, seen - mean
    values, own, new, out = np.tile(level, (len(seen), 1)), [], [], []
    for _ in range(count):
        w = np.linalg.svd(E.T @ F, full_matrices=False)[0][:, 0]
        t, s = E @ w, G @ w
        p, q = E.T @ t / (t @ t), F.T @ t / (t @ t)
        E, F, G = E - np.outer(t, p), F - np.outer(t, q), G - np.outer(s, p)
        values = values + np.outer(s, q)
        own.append(t), new.append(s)
        T, S = np.array(own).T, np.array(new).T
        means = np.array([T[c == k].mean(axis=0) for k in NAMES])
        out.append((np.argmin(np.linalg.norm(S[:, None] - means, axis=2), axis=1), values))
    return out


def ranked(models, error, tolerance_of, choose_error):
    """The place of each model (null: none) by runScreen's rules, and the limit."""
    rows = [i for i, m in enumerate(models) if m is not None]
    clipped = {i: max(1.0, models[i]["ratio"]) for i in rows}
    lowest = min(rows, key=lambda i: (models[i][error], i))
    limit = models[lowest][error] + tolerance_of(models[lowest])
    front, best = [], np.inf
    for i in sorted(rows, key=lambda i: (models[i][error], clipped[i], models[i]["components"], i)):
        if clipped[i] < best - 1e-12:
            front.append(i)
            best = clipped[i]
    slack = 1e-12 if error == "balancedErrorCV" else 0
    sweet = [i for i in rows if models[i][error] <= limit + slack and models[i]["ratio"] <= 1.25]
    sweet = sweet or [i for i in front if models[i][error] <= limit + slack]
    keys = (lambda i: (models[i][error], clipped[i], models[i]["components"])) if choose_error else (lambda i: (models[i]["components"], models[i][error], clipped[i]))
    order = sorted(rows, key=lambda i: (i not in sweet, *keys(i), i))
    return {"rank": [order.index(i) + 1 if i in order else None for i in range(len(models))], "sweet": sweet, "limit": limit}


def screens(splits):
    order = np.concatenate([test for _, test in splits])
    last = {int(row): k for k, row in enumerate(order)}
    deviation = lambda values: float(np.std(values, ddof=1) / np.sqrt(len(values))) if len(values) > 1 else 0.0
    out = {}
    for name in ("values", "classes"):
        models = {None: [], "weighted": []}
        for make in (None, SNV, MSC):
            step = make() if make else None
            fit = lambda rows: step.fit(X[rows]) if step else None
            at = lambda rows: step.transform(X[rows]) if step else X[rows]
            fit(np.arange(N))
            everything = at(np.arange(N))
            if name == "values":
                own = [(everything - xm) @ b + ym for b, xm, ym in pls1(everything, Y, 4)]
            else:
                own = plsda_path(everything, CLASSES, everything, 4)
            parts, whole = [], True
            for train, test in splits:
                fit(train)
                a, b = at(train), at(test)
                if name == "values":
                    parts.append([(b - xm) @ c + ym for c, xm, ym in pls1(a, Y[train], 4)])
                elif len(np.unique(CLASSES[train])) < len(NAMES):
                    whole = False
                else:
                    parts.append(plsda_path(a, CLASSES[train], b, 4))
            for count in range(1, 5):
                for key, w in ((None, None), ("weighted", WEIGHTS)):
                    if not whole:
                        models[key].append(None)
                        continue
                    held = None if w is None else w[order]
                    if name == "values":
                        p, cal = np.concatenate([part[count - 1] for part in parts]), own[count - 1]
                        y = Y[order]
                        m = {"rmsec": rmse(Y, cal, w), "rmsecv": rmse(y, p, held), "r2Cal": r2(Y, cal, w), "r2CV": r2(y, p, held)}
                        if w is None:
                            slope, start = np.polyfit(y, p, 1)
                            m |= {"biasCV": float(np.mean(p - y)), "sepCV": float(np.std(p - y, ddof=1)), "slopeCV": float(slope), "syxCV": float(np.sqrt(np.sum((p - start - slope * y) ** 2) / (len(y) - 2)))}
                        errors = [rmse(Y[test], part[count - 1], None if w is None else w[test]) for (_, test), part in zip(splits, parts) if w is None or w[test].sum() > 0]
                    else:
                        codes = np.searchsorted(NAMES, CLASSES)
                        p, values = np.concatenate([part[count - 1][0] for part in parts]), np.vstack([part[count - 1][1] for part in parts])
                        cal, fitted = own[count - 1]
                        v, held = (np.ones(N), np.ones(len(order))) if w is None else (w, held)
                        columns = (codes[:, None] == np.arange(len(NAMES))).astype(float)
                        recall = lambda rows, p: float(np.mean([np.average(p[codes[rows] == k] == k, weights=v[rows][codes[rows] == k]) for k in np.unique(codes[rows]) if v[rows][codes[rows] == k].sum() > 0]))
                        spread = lambda rows, values: float(np.mean(np.sqrt(np.average((values - columns[rows]) ** 2, axis=0, weights=v[rows]))))
                        m = {"errorRateCal": float(np.average(cal != codes, weights=v)), "errorRateCV": float(np.average(p != codes[order], weights=held)), "balancedErrorCV": 1 - recall(order, p), "rmsec": spread(np.arange(N), fitted), "rmsecv": spread(order, values)}
                        errors = [1 - recall(test, part[count - 1][0]) for (_, test), part in zip(splits, parts) if v[test].sum() > 0]
                    m |= {"components": count, "ratio": m["rmsec"] and m["rmsecv"] / m["rmsec"], "standardError": deviation(errors)}
                    if w is None:
                        m["held"] = [None if i not in last else float(p[last[i]]) if name == "values" else str(NAMES[p[last[i]]]) for i in range(N)]
                    models[key].append(m)
        error = "rmsecv" if name == "values" else "balancedErrorCV"
        entry = {"models": models[None], "weighted": models["weighted"]}
        if any(models[None]):
            entry["oneSE"] = ranked(models[None], error, lambda m: m["standardError"], False)
            entry["weightedOneSE"] = ranked(models["weighted"], error, lambda m: m["standardError"], False)
            entry["lowest"] = ranked(models[None], error, lambda m: 0.05 * m[error] if name == "values" else 0.02, True)
        out[name] = entry
    return out


def genetic(score, count, least, most, budget=200, size=12, generations=8, mutation=None, seed=2300, maximize=False):
    """Every combination of `count` windows that the search scores, in order, and whether the budget stopped it."""
    stream = np.random.RandomState(seed or 5489)
    draw = stream.random_sample
    places = lambda n, k: np.argsort(draw(n), kind="stable")[:k]
    whole = lambda low, high: low + int(draw() * (high - low + 1))
    if mutation is None:
        mutation = 1 / count
    size = min(size, budget, sum(math.comb(count, k) for k in range(least, most + 1)))
    scored = {}  # (in the order of insertion)

    def drawn():
        return places(count, whole(least, most))

    def child(parents):
        a, b = (np.isin(np.arange(count), parents[whole(0, len(parents) - 1)]) for _ in range(2))
        mask = np.where(draw(count) > 0.5, b, a) ^ (draw(count) < mutation)
        kept, others = np.flatnonzero(mask), np.flatnonzero(~mask)
        if len(kept) > most:
            kept = kept[places(len(kept), most)]
        if len(kept) < least:
            kept = np.append(kept, others[places(len(others), least - len(kept))])
        return kept

    def population(start, wanted, make):
        found = list(start)
        for _ in range(max(100, 40 * wanted)):
            if len(found) >= wanted:
                break
            one = tuple(sorted(int(w) for w in make()))
            if one not in scored and one not in found:
                found.append(one)
        return found

    def evaluate(found):
        for one in found:
            scored[one] = score(one)

    evaluate(population([(int(w),) for w in places(count, min(count, size))] if least == 1 else [], size, drawn))
    for _ in range(generations - 1):
        if len(scored) >= budget:
            return scored, True
        best = sorted(scored, key=lambda one: -scored[one] if maximize else scored[one])  # (stable: the earlier first)
        parents = best[: math.ceil(len(best) / 2)]
        found = population([], min(size, budget - len(scored)), lambda: child(parents))
        if not found:
            break
        evaluate(found)
    return scored, False


def genetic_cases():
    """The runs of `genetic` on two sets of data, and the best of all combinations."""
    rows = np.arange(1, 43)
    wave = np.cos(np.pi * (rows[:, None] - 0.5) * np.arange(1, 13) / 42)
    level = 4 * wave[:, 0] - 3 * wave[:, 8] + 0.002 * np.sin(rows)
    thirds = [(np.flatnonzero(rows % 3 != k), np.flatnonzero(rows % 3 == k)) for k in range(3)]

    def scorer(X, y, splits, width, components, metric):
        order = np.concatenate([test for _, test in splits])
        known = {}

        def score(windows):
            if windows not in known:
                cols = np.concatenate([np.arange(w * width, (w + 1) * width) for w in windows])
                fits = [pls1(X[np.ix_(train, cols)], y[train], min(components, len(cols))) for train, _ in splits]
                pools = [np.concatenate([(X[np.ix_(test, cols)] - fit[a][1]) @ fit[a][0] + fit[a][2] for fit, (_, test) in zip(fits, splits)]) for a in range(len(fits[0]))]
                known[windows] = (min if metric is rmse else max)(metric(y[order], pool) for pool in pools)
            return known[windows]

        return score

    waves = scorer(wave, level, thirds, 1, 2, rmse)
    study = {metric: scorer(X, Y, designs()["repeats"], 4, 3, metric) for metric in (rmse, r2)}
    runs = [("wave", {"searchSeed": seed}) for seed in (0, 1, 2, 3, 91, 2300, 4294967295)] + [
        ("wave", {"mutationProbability": 0}),
        ("wave", {"mutationProbability": 1, "minIntervals": 2, "maxIntervals": 5}),
        ("wave", {"minIntervals": 3, "maxIntervals": 3, "numGenerations": 1}),
        ("study", {"minIntervals": 2, "maxIntervals": 4, "maxCandidates": 45, "searchSeed": 5}),
        ("study", {"scoring": "r2", "maxIntervals": 5, "populationSize": 7, "numGenerations": 5, "mutationProbability": 0.3, "searchSeed": 7}),
    ]
    out = []
    for name, options in runs:
        o = {"minIntervals": 1, "maxIntervals": 3, "maxCandidates": 200, "populationSize": 12, "numGenerations": 8, "mutationProbability": None, "searchSeed": 2300, **options}
        higher = o.get("scoring") == "r2"
        score = waves if name == "wave" else study[r2 if higher else rmse]
        found, truncated = genetic(score, 12 if name == "wave" else 10, o["minIntervals"], o["maxIntervals"], o["maxCandidates"], o["populationSize"], o["numGenerations"], o["mutationProbability"], o["searchSeed"], higher)
        out.append({"data": name, "options": options, "intervals": [list(one) for one in found], "scores": list(found.values()), "truncated": truncated})
    every = [one for k in (1, 2, 3) for one in itertools.combinations(range(12), k)]
    best = min(every, key=waves)
    return {"wave": {"width": 1, "components": [1, 2]}, "study": {"width": 4, "components": [1, 2, 3]}, "runs": out, "exhaustive": {"count": len(every), "intervals": list(best), "score": waves(best)}}


def nested(how, settings, splits, inner):
    """GridSearchCV inside the training rows of each of `splits`, on `inner(count)`, lists of places among them."""
    seen = Y if how == "pls" else CLASSES
    chosen, parts = [], []
    for train, test in splits:
        search = GridSearchCV(
            Pipeline([("step", SNV()), ("model", PLSRegression(scale=False) if how == "pls" else Labelling(how))]),
            {"model__n_components" if how == "pls" else "model__setting": settings},
            cv=inner(len(train)),
            scoring="neg_root_mean_squared_error" if how == "pls" else "accuracy",
        ).fit(X[train], seen[train])
        chosen.append(int(search.best_index_))
        parts.append(np.ravel(search.predict(X[test])))
    score = rmse if how == "pls" else accuracy_score
    order, pooled = np.concatenate([test for _, test in splits]), np.concatenate(parts)
    return {
        "chosen": chosen, "predictions": pooled.tolist(),
        "folds": [float(score(seen[test], p)) for (_, test), p in zip(splits, parts)], "pooled": float(score(seen[order], pooled)),
    }


def windows(rows, initial, size, count, gap=0):
    """Forward windows over `rows`, which stand in the order of time."""
    first = [initial + gap + k * size for k in range(count)]
    return [(rows[: at - gap], rows[at : at + size]) for at in first]


def main():
    out = {"weights": WEIGHTS.tolist(), "components": COMPONENTS, "classes": CLASSES.tolist(), "designs": {}}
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
        entry["intervals"] = intervals(splits)
        entry["screens"] = screens(splits)
        entry["classifiers"] = {}
        entry["classifierGrids"] = {}
        for how, settings in SETTINGS.items():
            search = GridSearchCV(
                Pipeline([("step", SNV()), ("model", Labelling(how))]),
                {"model__setting": settings},
                cv=[(train, test) for train, test in splits],
                scoring={"accuracy": "accuracy", "balancedAccuracy": "balanced_accuracy"},
                refit=False,
            )
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                search.fit(X, CLASSES)
            entry["classifierGrids"][how] = {key: search.cv_results_[f"mean_test_{key}"].tolist() for key in ("accuracy", "balancedAccuracy")}
        thirds = lambda count: [(np.arange(count)[np.arange(count) % 3 != k], np.arange(count)[np.arange(count) % 3 == k]) for k in range(3)]
        entry["nested"] = {how: nested(how, settings, splits, thirds) for how, settings in {"pls": COMPONENTS, **SETTINGS}.items()}
        for classify in (knn, lda, plsda):
            parts = [classify(SNV().fit(X[train]).transform(X[train]), CLASSES[train], SNV().fit(X[train]).transform(X[test])) for train, test in splits]
            pooled = np.concatenate(parts)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")  # (a label that no row of a split has)
                entry["classifiers"][classify.__name__] = {
                    "labels": pooled.tolist(),
                    "folds": [accuracy_score(CLASSES[test], p) for (_, test), p in zip(splits, parts)],
                    "accuracy": accuracy_score(CLASSES[order], pooled),
                    "balancedAccuracy": balanced_accuracy_score(CLASSES[order], pooled),
                    "mcc": matthews_corrcoef(CLASSES[order], pooled),
                }
        apart = max(abs(row["rmse"]["mean"] - m) for row, m in zip(entry["candidates"], entry["gridSearchCV"]["mean"]))
        print(f"{name}: {len(splits)} splits; formulas and scikit-learn differ by {apart:.1e}")
        out["designs"][name] = entry
    out["settings"] = SETTINGS
    out["genetic"] = genetic_cases()
    in_time = np.random.default_rng(24).permutation(N)
    outer = windows(in_time, 18, 6, 3)
    out["inTime"] = {
        "measured": np.argsort(in_time).tolist(),
        "splits": [{"trainIndices": train.tolist(), "testIndices": test.tolist()} for train, test in outer],
        **{how: nested(how, settings, outer, lambda count: windows(np.arange(count), 8, (count - 8 - 1) // 3, 3, gap=1)) for how, settings in {"pls": COMPONENTS, "knn": SETTINGS["knn"]}.items()},
    }
    orders = [np.random.default_rng(seed).permutation(N) for seed in range(1, 7)]
    out["permutations"] = {"orders": [order.tolist() for order in orders], "designs": {}}
    for name, splits in designs().items():
        if name in ("repeats", "time"):
            held = np.concatenate([test for _, test in splits])
            seen = [(SNV().fit(X[train]).transform(X[train]), SNV().fit(X[train]).transform(X[test])) for train, test in splits]

            def statistic(how, order):
                if how == "pls":
                    y = Y[order]
                    b = [(pls1(own, y[train], 3)[-1], other) for (own, other), (train, _) in zip(seen, splits)]
                    return rmse(y[held], np.concatenate([(other - xm) @ c + ym for (c, xm, ym), other in b]))
                c = CLASSES[order]
                labels = np.concatenate([CLASSIFIERS[how](own, c[train], other) for (own, other), (train, _) in zip(seen, splits)])
                return (balanced_accuracy_score if how == "plsda" else accuracy_score)(c[held], labels)

            out["permutations"]["designs"][name] = {how: [float(statistic(how, order)) for order in (np.arange(N), *orders)] for how in ("pls", *CLASSIFIERS)}
    flowers = load_iris()
    kinds = flowers.target_names[flowers.target]
    fold = np.arange(len(kinds)) % 5
    mcc = []
    for components in (1, 2, 3):
        held = np.empty_like(kinds)
        for k in range(5):
            held[fold == k] = plsda(flowers.data[fold != k], kinds[fold != k], flowers.data[fold == k], components)
        mcc.append(matthews_corrcoef(kinds, held))
    out["iris"] = {"components": [1, 2, 3], "numFolds": 5, "mcc": mcc}
    path = ROOT / "crates/patworks-core/tests/fixtures/searches_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()

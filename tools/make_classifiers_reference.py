#!/usr/bin/env python3
"""Independent Python reference for SIMCA, k-NN (classification and
regression) and discriminant analysis (patworks_core::{simca, knn,
discriminant}).

    pip install numpy scipy scikit-learn
    python3 -I tools/make_classifiers_reference.py

Writes crates/patworks-core/tests/fixtures/classifiers_reference.json (NaN
as null), read by crates/patworks-core/tests/classifiers_reference.rs and
tools/check_classifiers.mjs.

Written from the definitions in PATworks' help texts (SIMCA.m,
KNN.m, DiscriminantAnalysis.m and the internal helpers they name), not
from the Rust port:

  SIMCA   one PCA per class from numpy.linalg.svd of the centred (or
          autoscaled, n-1 SDs, a constant variable keeping 1) class rows;
          eigenvalues s²/(n-1); components capped at the numerical rank
          (eigenvalues above max(n,p) eps(largest)), n-2 and p-1. Q limit:
          Jackson & Mudholkar (1979) from the residual eigenvalues, theta_i
          = sum lambda^i, h0 = 1 - 2 theta1 theta3 / (3 theta2²), z =
          scipy.stats.norm.ppf(confidence); when h0 or the bracket is not
          positive, the scaled chi-square g chi2(h) with g = theta2/theta1,
          h = theta1²/theta2 (scipy.stats.chi2.ppf), as SIMCA.m documents;
          PATworks' numerical floor 64 p eps(energy) is applied as written
          there. T² limit: A (n²-1) / (n (n-A)) F(A, n-A) quantile
          (scipy.stats.f.ppf). Q = squared norm of the residual after
          projection on the loadings, T² = sum t²/lambda. Acceptance by the
          rule, nearest class by the smallest hypot(Q/Qlim, T²/T²lim),
          strict label when exactly one class accepts.
  k-NN    distances by scipy.spatial.distance.cdist (euclidean, cosine
          clamped to [0, 2], and Mahalanobis with VI the inverse of the
          shrunk covariance of the scaled calibration rows), neighbours by
          a stable argsort; votes with PATworks' weights (a zero distance
          takes all the weight), ties within 1e-12 to the class of the
          nearest neighbour; regression the weighted mean. Cross-checked
          before anything is written against scikit-learn's
          KNeighborsClassifier / KNeighborsRegressor (euclidean, uniform and
          "distance" weights): vote shares and averages (relative to the
          largest response) must agree to 1e-10 (scikit-learn's expanded
          squared distances lose about 1e-11 relative in 1/d at the
          closest neighbours).
  DA      class means; class covariances with n_k-1, pooled with n-K;
          Friedman's blend (1-lambda) S_k + lambda S and shrinkage (1-g) S +
          g trace(S)/p I, g raised along PATworks' ladder until
          numpy.linalg.cholesky succeeds with (min/max diag)² > 1e-12;
          scores log prior - logdet/2 - Mahalanobis²/2 with logdet from
          numpy.linalg.slogdet and the distance from numpy.linalg.solve;
          posteriors by scipy.special.softmax. Cross-checked against
          scipy.stats.multivariate_normal.logpdf (LDA, QDA), and QDA without
          shrinkage against scikit-learn's QuadraticDiscriminantAnalysis
          predict_proba (with its n_k divisor here for that comparison:
          scikit-learn 1.10 divides by n_k, PATworks by n_k - 1).
  CV      venetian folds (row i in fold i mod k): preprocessing that learns
          (column autoscaling, n-1 SDs) and the classifier refitted on every
          training fold; out-of-fold labels, pooled accuracy, balanced
          accuracy (mean recall over the true classes) and MCC
          (sklearn.metrics.matthews_corrcoef; a SIMCA label "" is one more
          class, as PATworks' metrics see it).

Data:
  iris       Fisher's iris (scikit-learn; identical to PATworks' iris.mat);
             queries are iris rows moved by 0.013 sin(7i + 3j) so that no
             two calibration rows are at the same distance; three edge sets
             from it: four rows per class (SIMCA's n - 2 cap binds), setosa
             under two names (exact ties: SIMCA's nearest class and DA's
             largest posterior go to the first), and a class of one row
             (QDA's shrinkage target falls back to the pooled trace / p)
  synthetic  three classes of 12-variable band spectra (20, 16 and 12
             rows), test rows of each and of a fourth class SIMCA must
             reject
  beer       web/data/beer.json, 1100-1328 nm, SNV; classes from the
             extract ("low" below 10.6, "medium" below 11.5, "high"); with
             the full spectrum (400-2250 nm, no SNV), autoscaled, and one
             SIMCA component, two classes' Q limits take the scaled
             chi-square fallback (scipy.stats.chi2.ppf) and one
             Jackson-Mudholkar, asserted here
"""
import json
import math
import pathlib

import numpy as np
import scipy
import scipy.special
import scipy.stats
import sklearn
from scipy.spatial.distance import cdist
from sklearn.datasets import load_iris
from sklearn.discriminant_analysis import QuadraticDiscriminantAnalysis
from sklearn.metrics import matthews_corrcoef
from sklearn.neighbors import KNeighborsClassifier, KNeighborsRegressor

ROOT = pathlib.Path(__file__).resolve().parents[1]
BEER_WINDOW = (1100, 1328)
LADDER = [1e-10, 1e-8, 1e-6, 1e-4, 1e-3, 1e-2, 0.1, 0.5, 1.0]


def nan_to_none(value):
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, dict):
        return {k: nan_to_none(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [nan_to_none(v) for v in value]
    return value


def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)


def sorted_classes(labels):
    return sorted(set(labels))


# ------------------------------------------------------------------ SIMCA


def jackson_mudholkar(residual, confidence, floor):
    lam = np.maximum(np.asarray(residual, dtype=float), 0.0)
    if lam.size == 0 or lam.max() <= 0:
        return floor, "numerical-residual-floor"
    t1, t2, t3 = (lam ** 1).sum(), (lam ** 2).sum(), (lam ** 3).sum()
    if t1 <= floor:
        return floor, "numerical-residual-floor"
    h0 = 1 - 2 * t1 * t3 / (3 * t2 ** 2)
    z = scipy.stats.norm.ppf(confidence)
    bracket = z * math.sqrt(2 * t2 * h0 ** 2) / t1 + 1 + t2 * h0 * (h0 - 1) / t1 ** 2
    if h0 > 0 and bracket > 0:
        return max(t1 * bracket ** (1 / h0), floor), "Jackson-Mudholkar"
    g, h = t2 / t1, t1 ** 2 / t2
    return max(g * scipy.stats.chi2.ppf(confidence, h), floor), "scaled-chi-square-moment-fallback"


def simca_fit(X, labels, components, scale, confidence):
    classes = sorted_classes(labels)
    labels = np.array(labels)
    models = []
    for k, c in enumerate(classes):
        R = X[labels == c]
        n, p = R.shape
        mean = R.mean(axis=0)
        sd = R.std(axis=0, ddof=1) if scale else np.ones(p)
        sd = np.where(sd == 0, 1.0, sd)
        Z = (R - mean) / sd
        _, s, vt = np.linalg.svd(Z, full_matrices=False)
        eig = s ** 2 / (n - 1)
        rank = int((eig > max(n, p) * np.spacing(eig.max())).sum()) if eig.size else 0
        requested = components if np.isscalar(components) else components[k]
        A = int(min(requested, rank, n - 2, p - 1))
        P = vt[:A].T
        energy = max(eig.sum(), np.abs(Z).max() ** 2, np.finfo(float).tiny)
        floor = max(np.finfo(float).tiny, 64 * p * np.spacing(energy))
        qlim, method = jackson_mudholkar(eig[A:], confidence, floor)
        t2lim = A * (n ** 2 - 1) / (n * (n - A)) * scipy.stats.f.ppf(confidence, A, n - A) if A > 0 else 1.0
        models.append({"mean": mean, "sd": sd, "P": P, "eig": eig, "A": A, "qlim": qlim, "t2lim": t2lim,
                       "method": method, "rank": rank, "n": n})
    return classes, models


def simca_apply(classes, models, X, rule):
    K = len(models)
    q = np.zeros((len(X), K))
    t2 = np.zeros((len(X), K))
    for k, m in enumerate(models):
        Z = (X - m["mean"]) / m["sd"]
        T = Z @ m["P"]
        q[:, k] = ((Z - T @ m["P"].T) ** 2).sum(axis=1)
        t2[:, k] = (T ** 2 / m["eig"][:m["A"]]).sum(axis=1)
    rq = q / np.array([m["qlim"] for m in models])
    rt = t2 / np.array([m["t2lim"] for m in models])
    accept = {"both": (rq <= 1) & (rt <= 1), "q": rq <= 1, "t2": rt <= 1,
              "combined": np.hypot(rq, rt) <= math.sqrt(2)}[rule]
    nearest = np.argmin(np.hypot(rq, rt), axis=1)
    strict = [classes[int(np.flatnonzero(row)[0])] if row.sum() == 1 else "" for row in accept]
    return q, t2, accept, nearest, strict


def simca_case(name, data, prep, Xtrain, labels, Xtest, components=2, scale=False, confidence=0.95,
               rule="both"):
    classes, models = simca_fit(Xtrain, labels, components, scale, confidence)
    q, t2, accept, nearest, strict = simca_apply(classes, models, Xtest, rule)
    return {
        "name": name, "data": data, "prep": prep,
        "options": {"components": components, "scale": scale, "confidence": confidence, "rule": rule},
        "classes": classes,
        "numComponents": [m["A"] for m in models],
        "eigenvalues": [m["eig"][:m["A"] + 3].tolist() for m in models],
        "qLimits": [m["qlim"] for m in models], "t2Limits": [m["t2lim"] for m in models],
        "qLimitMethods": [m["method"] for m in models],
        "q": q.tolist(), "t2": t2.tolist(), "membership": accept.tolist(),
        "nearest": [classes[i] for i in nearest], "strict": strict,
    }


# ------------------------------------------------------------------ shrinkage


def shrink(S, gamma, fallback=0.0):
    """PATworks' ladder; returns the shrunk covariance and g."""
    p = S.shape[0]
    S = (S + S.T) / 2
    target = np.trace(S) / max(p, 1)
    if not target > 0:
        target = fallback
    if not target > 0:
        target = 1.0
    for g in [gamma] + [v for v in LADDER if v >= gamma]:
        M = (1 - g) * S + g * target * np.eye(p)
        try:
            L = np.linalg.cholesky(M)
        except np.linalg.LinAlgError:
            continue
        d = np.abs(np.diag(L))
        if p == 0 or (d.min() / d.max()) ** 2 > 1e-12:
            return M, g
    return target * np.eye(p), 1.0


# ------------------------------------------------------------------ k-NN


def knn_space(X, scale, distance, regularization):
    p = X.shape[1]
    mean = np.zeros(p) if distance == "cosine" else X.mean(axis=0)
    sd = X.std(axis=0, ddof=1) if scale else np.ones(p)
    sd = np.where(sd == 0, 1.0, sd)
    Z = (X - mean) / sd
    VI, applied = None, 0.0
    if distance == "mahalanobis":
        S, applied = shrink(np.cov(Z, rowvar=False, ddof=1).reshape(p, p), regularization)
        VI = np.linalg.inv(S)
    return mean, sd, VI, applied


def knn_distances(Xtrain, Xtest, scale, distance, regularization):
    mean, sd, VI, applied = knn_space(Xtrain, scale, distance, regularization)
    A, B = (Xtest - mean) / sd, (Xtrain - mean) / sd
    if distance == "euclidean":
        D = cdist(A, B)
    elif distance == "cosine":
        D = np.clip(cdist(A, B, "cosine"), 0, 2)
    else:
        D = cdist(A, B, "mahalanobis", VI=VI)
    return D, applied


def weights_of(d, kind):
    if kind == "equal":
        return np.ones_like(d)
    with np.errstate(divide="ignore"):
        w = 1 / d if kind == "inverse" else 1 / d ** 2
    exact = (d == 0) | ~np.isfinite(w)
    return exact.astype(float) if exact.any() else w


def knn_case(name, data, prep, Xtrain, labels, Xtest, neighbors=5, distance="euclidean", weight="equal",
             scale=False, regularization=0.0):
    classes = sorted_classes(labels)
    codes = np.array([classes.index(v) for v in labels])
    D, applied = knn_distances(Xtrain, Xtest, scale, distance, regularization)
    k = min(neighbors, len(Xtrain))
    index = np.argsort(D, axis=1, kind="stable")[:, :k]
    dist = np.take_along_axis(D, index, axis=1)
    proba, predicted, near_ties = [], [], []
    for i in range(len(Xtest)):
        w = weights_of(dist[i], weight)
        votes = np.zeros(len(classes))
        first = np.full(len(classes), np.inf)
        for j in range(k):
            c = codes[index[i, j]]
            votes[c] += w[j]
            first[c] = min(first[c], j)
        best = votes.max()
        tied = votes >= best - 1e-12 * max(best, 1)
        predicted.append(classes[int(np.argmin(np.where(tied, first, np.inf)))])
        proba.append((votes / votes.sum()).tolist())
        # A neighbour order the rounding of the expanded square could change.
        row = np.sort(D[i])
        gaps = np.diff(row[:k + 1]) <= 1e-9 * max(row[k] if k < len(row) else row[-1], 1e-300)
        if gaps.any():
            near_ties.append(i)
    return {
        "name": name, "data": data, "prep": prep,
        "options": {"neighbors": neighbors, "distance": distance, "distanceWeight": weight, "scale": scale,
                    "regularization": regularization},
        "classes": classes, "appliedRegularization": applied, "index": index.tolist(), "distance": dist.tolist(),
        "proba": proba, "labels": predicted, "nearTies": near_ties,
    }


def knn_regression_case(name, data, prep, Xtrain, y, Xtest, neighbors=5, distance="euclidean", weight="equal",
                        scale=False, regularization=0.0):
    D, applied = knn_distances(Xtrain, Xtest, scale, distance, regularization)
    k = min(neighbors, len(Xtrain))
    index = np.argsort(D, axis=1, kind="stable")[:, :k]
    dist = np.take_along_axis(D, index, axis=1)
    y = np.asarray(y, dtype=float)
    pred = []
    for i in range(len(Xtest)):
        w = weights_of(dist[i], weight)
        pred.append(float((w / w.sum()) @ y[index[i]]))
    return {
        "name": name, "data": data, "prep": prep,
        "options": {"neighbors": neighbors, "distance": distance, "distanceWeight": weight, "scale": scale,
                    "regularization": regularization},
        "y": y.tolist(), "appliedRegularization": applied, "index": index.tolist(), "distance": dist.tolist(),
        "predictions": pred,
    }


# ------------------------------------------------------------------ discriminant analysis


def da_fit(X, labels, kind="linear", pooling=0.0, regularization=0.0, priors="empirical", ddof=1):
    classes = sorted_classes(labels)
    labels = np.array(labels)
    n, p = X.shape
    K = len(classes)
    counts = np.array([(labels == c).sum() for c in classes], dtype=float)
    if isinstance(priors, list):
        pri = np.array(priors, dtype=float) / sum(priors)
    elif priors == "uniform":
        pri = np.full(K, 1 / K)
    else:
        pri = counts / n
    means = np.array([X[labels == c].mean(axis=0) for c in classes])
    covs = [np.cov(X[labels == c], rowvar=False, ddof=ddof).reshape(p, p) if counts[k] > 1 else np.zeros((p, p))
            for k, c in enumerate(classes)]
    scatter = sum((counts[k] - 1) * covs[k] for k in range(K))
    pooled = scatter / max(n - K, 1)
    if kind == "linear":
        S, g = shrink(pooled, regularization)
        mats, applied = [S] * K, [g] * K
    else:
        mats, applied = [], []
        for k in range(K):
            S, g = shrink((1 - pooling) * covs[k] + pooling * pooled, regularization, np.trace(pooled) / p)
            mats.append(S)
            applied.append(g)
    return {"classes": classes, "priors": pri, "means": means, "mats": mats, "applied": applied, "kind": kind}


def da_apply(m, X):
    K = len(m["classes"])
    maha = np.zeros((len(X), K))
    logdet = np.zeros(K)
    for k in range(K):
        C = X - m["means"][k]
        maha[:, k] = np.einsum("ij,ij->i", C, np.linalg.solve(m["mats"][k], C.T).T)
        logdet[k] = np.linalg.slogdet(m["mats"][k])[1]
    scores = np.log(m["priors"]) - 0.5 * logdet - 0.5 * maha
    post = scipy.special.softmax(scores, axis=1)
    return scores, post, maha, logdet


def da_case(name, data, prep, Xtrain, labels, Xtest, **options):
    m = da_fit(Xtrain, labels, **options)
    scores, post, maha, logdet = da_apply(m, Xtest)
    # Cross-check: the same log densities from scipy (up to the common constant).
    # (Skipped for a class whose shrunk covariance scipy deems singular:
    # its eigenvalue cut-off is far above PATworks' Cholesky condition.)
    for k in range(len(m["classes"])):
        try:
            frozen = scipy.stats.multivariate_normal(m["means"][k], m["mats"][k], allow_singular=False)
        except np.linalg.LinAlgError:
            continue
        logpdf = frozen.logpdf(Xtest)
        expected = logpdf + np.log(m["priors"][k]) + 0.5 * Xtest.shape[1] * np.log(2 * np.pi)
        assert np.allclose(scores[:, k], expected, rtol=1e-9, atol=1e-9 * max(1, np.abs(expected).max())), name
    out = {
        "name": name, "data": data, "prep": prep,
        "options": {"type": options.get("kind", "linear"), "pooling": options.get("pooling", 0.0),
                    "regularization": options.get("regularization", 0.0),
                    "priors": options.get("priors", "empirical")},
        "classes": m["classes"], "priors": m["priors"].tolist(), "means": m["means"].tolist(),
        "appliedRegularization": m["applied"], "logDeterminants": logdet.tolist(),
        "scores": scores.tolist(), "posteriors": post.tolist(), "mahalanobis": maha.tolist(),
        "labels": [m["classes"][i] for i in np.argmax(post, axis=1)],
    }
    if m["kind"] == "linear":
        Sinv_m = np.linalg.solve(m["mats"][0], m["means"].T)       # p x K
        out["coefficients"] = Sinv_m.tolist()
        out["constants"] = (-0.5 * np.einsum("kp,pk->k", m["means"], Sinv_m) + np.log(m["priors"])).tolist()
    return out


# ------------------------------------------------------------------ cross-validation


def venetian(n, k):
    return np.arange(n) % k


def standard_scale(Xtrain):
    m, s = Xtrain.mean(axis=0), Xtrain.std(axis=0, ddof=1)
    s[s == 0] = 1.0
    return lambda A: (A - m) / s


def class_metrics(truth, predicted):
    truth, predicted = list(truth), list(predicted)
    classes = sorted(set(truth))
    recall = [np.mean([p == c for t, p in zip(truth, predicted) if t == c]) for c in classes]
    return {"accuracy": float(np.mean([t == p for t, p in zip(truth, predicted)])),
            "balancedAccuracy": float(np.mean(recall)),
            "mcc": float(matthews_corrcoef(truth, predicted))}


def cv_case(name, data, model, options, X, labels, folds, prep):
    """prep: "none" or "standardScale" (refitted per fold); X already SNV'd where the data say so."""
    fold = venetian(len(X), folds)
    out = [None] * len(X)
    labels = np.array(labels)
    for f in range(folds):
        train, test = fold != f, fold == f
        apply = standard_scale(X[train]) if prep == "standardScale" else (lambda A: A)
        A, B = apply(X[train]), apply(X[test])
        if model == "simca":
            classes, models = simca_fit(A, list(labels[train]), options["components"], options.get("scale", False),
                                        options.get("confidence", 0.95))
            got = simca_apply(classes, models, B, options.get("rule", "both"))[4]
        elif model == "knn":
            got = knn_case("", "", "", A, list(labels[train]), B, **options)["labels"]
        else:
            got = da_case("", "", "", A, list(labels[train]), B, **options)["labels"]
        for i, v in zip(np.flatnonzero(test), got):
            out[i] = v
    return {"name": name, "data": data, "model": model, "options": options, "prep": prep, "folds": folds,
            "labels": out, **class_metrics(labels, out)}


# ------------------------------------------------------------------ cross-checks against scikit-learn


def sklearn_checks(X, labels, Q, y):
    worst = 0.0
    for weight, sk in [("equal", "uniform"), ("inverse", "distance")]:
        for k in [1, 3, 7]:
            ours = knn_case("", "", "", X, labels, Q, neighbors=k, weight=weight)
            ref = KNeighborsClassifier(n_neighbors=k, weights=sk, algorithm="brute").fit(X, labels).predict_proba(Q)
            worst = max(worst, np.abs(np.array(ours["proba"]) - ref).max())
            ours_r = knn_regression_case("", "", "", X, y, Q, neighbors=k, weight=weight)
            ref_r = KNeighborsRegressor(n_neighbors=k, weights=sk, algorithm="brute").fit(X, y).predict(Q)
            worst = max(worst, np.abs(np.array(ours_r["predictions"]) - ref_r).max() / np.abs(y).max())
    assert worst < 1e-10, worst
    # scikit-learn 1.10's QDA divides by n_k (ddof 0); the same divisor here.
    m = da_fit(X, labels, kind="quadratic", ddof=0)
    post = da_apply(m, Q)[1]
    ref = QuadraticDiscriminantAnalysis(reg_param=0.0, store_covariance=True).fit(X, labels).predict_proba(Q)
    qda = np.abs(post - ref).max()
    assert qda < 1e-10, qda
    return {"knnVoteAndAverage": worst, "qdaPosteriors": qda}


def main() -> None:
    iris = load_iris()
    Xi = iris.data
    names = [str(iris.target_names[t]) for t in iris.target]
    ii, jj = np.meshgrid(np.arange(150), np.arange(4), indexing="ij")
    Qi = Xi + 0.013 * np.sin(7 * ii + 3 * jj)

    rng = np.random.default_rng(2026)
    axis = np.linspace(0, 1, 12)

    def band(centre, rows):
        out = []
        for _ in range(rows):
            h, s = 1 + 0.15 * rng.standard_normal(), 0.015 * rng.standard_normal()
            out.append(h * np.exp(-((axis - centre - s) / 0.18) ** 2) + 0.03 * rng.standard_normal(12))
        return out
    Xs = np.array(band(0.35, 20) + band(0.5, 16) + band(0.65, 12))
    ys = ["c1"] * 20 + ["c2"] * 16 + ["c3"] * 12
    Xst = np.array(band(0.35, 4) + band(0.5, 4) + band(0.65, 4) + band(0.9, 4))
    yst = ["c1"] * 4 + ["c2"] * 4 + ["c3"] * 4 + ["unknown"] * 4

    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    axis_b = np.array(beer["axis"])
    window = (axis_b >= BEER_WINDOW[0]) & (axis_b <= BEER_WINDOW[1])
    Xb, Xbt = np.array(beer["calibration"]["X"])[:, window], np.array(beer["test"]["X"])[:, window]
    Sb, Sbt = snv(Xb), snv(Xbt)
    Xbf, Xbft = np.array(beer["calibration"]["X"]), np.array(beer["test"]["X"])

    def beer_class(v):
        return "low" if v < 10.6 else "medium" if v < 11.5 else "high"
    yb = [beer_class(v) for v in beer["calibration"]["y"]]
    ybt = [beer_class(v) for v in beer["test"]["y"]]

    checks = sklearn_checks(Xi, names, Qi, Xi[:, 3] * 2 + Xi[:, 0])

    # Edge cases: four rows per class (the n - 2 cap binds), one class under
    # two names (exact ties: the first class wins), a class of one row (QDA's
    # fallback target, the pooled trace / p).
    small_rows = [0, 1, 2, 3, 50, 51, 52, 53, 100, 101, 102, 103]
    Xsmall, ysmall = Xi[small_rows], [names[i] for i in small_rows]
    Xtwins = np.vstack([Xi[:50], Xi[:50], Xi[50:100]])
    ytwins = ["a"] * 50 + ["b"] * 50 + ["c"] * 50
    Xlone = np.vstack([Xi, [[7.0, 3.0, 5.0, 1.0]]])
    ylone = names + ["lone"]

    simca = [
        simca_case("iris, 2 PCs, centred", "iris", "none", Xi, names, Qi),
        simca_case("iris, 1 PC, autoscaled, q rule, 99 %", "iris", "none", Xi, names, Qi, components=1, scale=True,
                   confidence=0.99, rule="q"),
        simca_case("iris, [1 2 3] PCs, combined rule", "iris", "none", Xi, names, Qi, components=[1, 2, 3],
                   rule="combined"),
        simca_case("iris, 3 PCs, t2 rule, 90 %", "iris", "none", Xi, names, Qi, components=3, rule="t2",
                   confidence=0.9),
        simca_case("synthetic with an unknown class, 3 PCs", "synthetic", "none", Xs, ys, Xst, components=3),
        simca_case("beer SNV, 2 PCs", "beer", "snv", Sb, yb, Sbt, components=2),
        simca_case("beer SNV, 4 PCs, autoscaled", "beer", "snv", Sb, yb, Sbt, components=4, scale=True),
        simca_case("beer full spectrum, 1 PC, autoscaled (scaled chi-square fallback)", "beerFull", "none",
                   Xbf, yb, Xbft, components=1, scale=True),
        simca_case("iris, 4 rows per class, 3 PCs (capped at n - 2)", "irisSmall", "none", Xsmall, ysmall, Qi,
                   components=3),
        simca_case("iris setosa under two names (ties to the first)", "twins", "none", Xtwins, ytwins, Qi),
    ]
    assert simca[-3]["qLimitMethods"].count("scaled-chi-square-moment-fallback") == 2, simca[-3]["qLimitMethods"]
    assert simca[-2]["numComponents"] == [2, 2, 2], simca[-2]["numComponents"]
    assert "b" not in simca[-1]["nearest"]
    knn = [
        knn_case("iris, k 5", "iris", "none", Xi, names, Qi),
        knn_case("iris, k 4, inverse", "iris", "none", Xi, names, Qi, neighbors=4, weight="inverse"),
        knn_case("iris, k 6, squared inverse, scaled", "iris", "none", Xi, names, Qi, neighbors=6,
                 weight="squaredinverse", scale=True),
        knn_case("iris, k 5, cosine", "iris", "none", Xi, names, Qi, distance="cosine"),
        knn_case("iris, k 3, Mahalanobis", "iris", "none", Xi, names, Qi, neighbors=3, distance="mahalanobis"),
        knn_case("iris, k 3, Mahalanobis, gamma 0.3", "iris", "none", Xi, names, Qi, neighbors=3,
                 distance="mahalanobis", regularization=0.3),
        {**knn_case("iris, k 200 (more than rows)", "iris", "none", Xi, names, Qi[:20], neighbors=200),
         "testRows": 20},
        knn_case("synthetic, k 3, scaled", "synthetic", "none", Xs, ys, Xst, neighbors=3, scale=True),
        knn_case("beer SNV, k 3", "beer", "snv", Sb, yb, Sbt, neighbors=3),
        knn_case("beer SNV, k 3, Mahalanobis (shrunk)", "beer", "snv", Sb, yb, Sbt, neighbors=3,
                 distance="mahalanobis"),
    ]
    knn_regression = [
        knn_regression_case("beer SNV extract, k 3", "beer", "snv", Sb, beer["calibration"]["y"], Sbt, neighbors=3),
        knn_regression_case("beer SNV extract, k 4, inverse, cosine", "beer", "snv", Sb, beer["calibration"]["y"],
                            Sbt, neighbors=4, weight="inverse", distance="cosine"),
        knn_regression_case("iris petal width, k 5, scaled", "iris", "none", Xi[:, :3], Xi[:, 3], Qi[:, :3],
                            scale=True),
    ]
    da = [
        da_case("iris, linear", "iris", "none", Xi, names, Qi),
        da_case("iris, quadratic", "iris", "none", Xi, names, Qi, kind="quadratic"),
        da_case("iris, quadratic, pooling 0.4, gamma 0.2", "iris", "none", Xi, names, Qi, kind="quadratic",
                pooling=0.4, regularization=0.2),
        da_case("iris, linear, uniform priors", "iris", "none", Xi, names, Qi, priors="uniform"),
        da_case("iris, quadratic, priors [1 2 5]", "iris", "none", Xi, names, Qi, kind="quadratic",
                priors=[1, 2, 5]),
        da_case("synthetic, linear", "synthetic", "none", Xs, ys, Xst),
        da_case("synthetic, quadratic (shrunk)", "synthetic", "none", Xs, ys, Xst, kind="quadratic"),
        da_case("beer SNV, linear (shrunk)", "beer", "snv", Sb, yb, Sbt),
        da_case("beer SNV, quadratic, gamma 0.1", "beer", "snv", Sb, yb, Sbt, kind="quadratic", regularization=0.1),
        da_case("iris setosa under two names, linear (ties to the first)", "twins", "none", Xtwins, ytwins, Qi),
        da_case("iris and a class of one row, quadratic", "irisLone", "none", Xlone, ylone, Qi, kind="quadratic"),
    ]
    assert "b" not in da[-2]["labels"] and "a" in da[-2]["labels"]
    cv = [
        cv_case("iris SIMCA 2 PCs, autoscaled in folds", "iris", "simca", {"components": 2}, Xi, names, 5,
                "standardScale"),
        cv_case("iris k-NN 5, autoscaled in folds", "iris", "knn", {"neighbors": 5}, Xi, names, 5, "standardScale"),
        cv_case("iris QDA", "iris", "da", {"kind": "quadratic"}, Xi, names, 5, "none"),
        cv_case("beer SNV SIMCA 2 PCs", "beer", "simca", {"components": 2}, Sb, yb, 5, "none"),
        cv_case("beer SNV k-NN 3", "beer", "knn", {"neighbors": 3}, Sb, yb, 5, "none"),
        cv_case("beer SNV LDA (shrunk)", "beer", "da", {"kind": "linear"}, Sb, yb, 5, "none"),
    ]
    out = {
        "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "sklearn": sklearn.__version__},
        "crossChecks": checks,
        "data": {
            "iris": {"X": Xi.tolist(), "labels": names, "test": Qi.tolist()},
            "irisSmall": {"X": Xsmall.tolist(), "labels": ysmall, "test": Qi.tolist(), "testLabels": names},
            "twins": {"X": Xtwins.tolist(), "labels": ytwins, "test": Qi.tolist(), "testLabels": names},
            "irisLone": {"X": Xlone.tolist(), "labels": ylone, "test": Qi.tolist(), "testLabels": names},
            "synthetic": {"X": Xs.tolist(), "labels": ys, "test": Xst.tolist(), "testLabels": yst},
            "beer": {"window": list(BEER_WINDOW), "columns": np.flatnonzero(window).tolist(), "labels": yb,
                     "testLabels": ybt, "thresholds": [10.6, 11.5]},
            "beerFull": {"window": None, "columns": list(range(len(axis_b))), "labels": yb, "testLabels": ybt},
        },
        "simca": simca,
        "knn": knn,
        "knnRegression": knn_regression,
        "da": da,
        "crossValidation": cv,
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/classifiers_reference.json"
    target.write_text(json.dumps(nan_to_none(out), separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes); scikit-learn cross-checks {checks}")
    for c in simca:
        print(f"  SIMCA {c['name']}: A {c['numComponents']}, Q methods {c['qLimitMethods']}, "
              f"strict {sum(1 for s in c['strict'] if s == '')} unassigned of {len(c['strict'])}")
    for c in knn:
        print(f"  k-NN {c['name']}: near ties in {len(c['nearTies'])} rows, gamma {c['appliedRegularization']}")
    for c in da:
        print(f"  DA {c['name']}: gamma {c['appliedRegularization']}")
    for c in cv:
        print(f"  CV {c['name']}: accuracy {c['accuracy']:.4f}, balanced {c['balancedAccuracy']:.4f}, mcc {c['mcc']:.4f}")


if __name__ == "__main__":
    main()

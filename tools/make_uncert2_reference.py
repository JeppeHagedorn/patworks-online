#!/usr/bin/env python3
"""Independent NumPy / SciPy reference for the wave-8 uncertainty and filter
completions, on beer:

    python3 -I tools/make_uncert2_reference.py

Writes crates/patworks-core/tests/fixtures/uncert2_reference.json, read by
tools/check_uncert2.mjs and crates/patworks-core/tests/uncert2_reference.rs.
Shares no code with the port: it reuses the definitions already written for
the earlier NumPy references (tools/make_orthogonal_reference.py: EPO, GLSW,
OSC; make_classifiers_reference.py: k-NN, SIMCA;
make_plsda_reference.py: PLS-DA; make_uncertainty_reference.py: NIPALS
PLS1, the mt19937ar resamples, alignment, percentile and BCa limits, the
holdout split), composed here as PATworks composes them:

  classifier pipelines  EPO or GLSW (no response learned) fitted on the
                        training rows (the external spectra whole), then the
                        classifier on the filtered rows; out-of-fold labels
                        with the filter refitted in every venetian fold
                        (PATworks' crossValidate refits the whole pipeline).
  bootstrap             every replicate refits the whole pipeline on its
                        rows, repeats included (fitBootstrapModel: template.fit
                        on X(rows,:)): the filter, then PLS1; the jackknife
                        (BCa) refits it on each delete-one set; out-of-bag
                        rows go through the replicate's own filter.
  bootstrapGroups       GroupCenter (GroupCenter.m) before PLS1, refitted on
                        each draw with the groups of its rows; a draw that
                        lacks the group of a row it left out fails whole
                        unless UnseenGroup is "centroid".
  bootstrapGaps         beer with gaps, filled by the mean or the median that
                        each variable has in the rows of the draw, repeats
                        included, then PLS1; one variable is known in three
                        rows alone, and a draw with none of them fails.
  conformal             makeSplits holdout, the model fitted on the proper
                        training rows (CLS: S = lstsq(y, X), c = X pinv(S);
                        k-NN regression), absolute calibration residuals,
                        the ceil((m + 1) c)-th as half-width.

"GLSW from X" (no external spectra: the nuisance covariance is that of the
training rows) is the case where a single fit on every row (fold or
replicate leakage) would give other labels and limits; with external spectra
EPO and GLSW learn nothing from the rows.

Runs in about a minute on one core. BLAS is held to one thread (set below,
before NumPy loads): on a loaded shared machine a threaded BLAS made the
926-variable eigendecompositions some 25 times slower (15 minutes and more).
"""
import json
import math
import os
import pathlib
import sys

for _name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_name, "1")

TOOLS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

import numpy as np  # noqa: E402

import make_classifiers_reference as C  # noqa: E402
import make_orthogonal_reference as O  # noqa: E402
import make_plsda_reference as P  # noqa: E402
import make_uncertainty_reference as U  # noqa: E402

ROOT = TOOLS.parent
OUT = ROOT / "crates/patworks-core/tests/fixtures/uncert2_reference.json"

beer = json.loads((ROOT / "web/data/beer.json").read_text())
AXIS = np.array(beer["axis"], dtype=float)
XC = np.array(beer["calibration"]["X"], dtype=float)
YC = np.array(beer["calibration"]["y"], dtype=float)
XT = np.array(beer["test"]["X"], dtype=float)
YT = np.array(beer["test"]["y"], dtype=float)
N = len(YC)
KEPT = np.arange(0, XC.shape[1], 9)

# Classes by the calibration tertiles (the check builds the same labels).
ORDERED = np.sort(YC)
LO, HI = ORDERED[N // 3], ORDERED[(2 * N) // 3]


def label(v):
    return "low" if v < LO else "medium" if v < HI else "high"


CAL_LABELS = [label(v) for v in YC]
TEST_LABELS = [label(v) for v in YT]

# External nuisance spectra: eight calibration rows with a simulated
# temperature effect tau a + tau^2 b (make_orthogonal_reference's shapes).
SHAPE_A, SHAPE_B, _ = O.temperature_shapes(AXIS)
TAU = np.sin(1.7 * np.arange(1, 9))
EXTERNAL = XC[:8] + np.outer(TAU, SHAPE_A) + np.outer(TAU ** 2, SHAPE_B)


def enc(value):
    if isinstance(value, dict):
        return {k: enc(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [enc(v) for v in value]
    if isinstance(value, np.ndarray):
        return enc(value.tolist())
    if isinstance(value, (np.floating, float)):
        v = float(value)
        return None if math.isnan(v) else ("Infinity" if v == math.inf else "-Infinity" if v == -math.inf else v)
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.bool_):
        return bool(value)
    return value


# The filters as the check builds them: (fit(X, y) -> object with transform).
FILTERS = {
    "epo1": ({"step": "EPO", "numComponents": 1}, lambda X, y: O.epo(X, 1, EXTERNAL, None)),
    "epo2": ({"step": "EPO", "numComponents": 2}, lambda X, y: O.epo(X, 2, EXTERNAL, None)),
    "glsw": ({"step": "GLSW", "alpha": 0.1}, lambda X, y: O.glsw(X, alpha=0.1, external=EXTERNAL)[0]),
    "osc1": ({"step": "OSC", "numComponents": 1}, lambda X, y: O.osc(X, y[:, None], 1)),
    # No external spectra: GLSW learns its nuisance covariance from the rows it is fitted on.
    "glswX": ({"step": "GLSW", "alpha": 0.1, "external": False}, lambda X, y: O.glsw(X, alpha=0.1)[0]),
}


# ------------------------------------------------------------------ classifier pipelines

def classify(model, options, Xtrain, labels, Xtest):
    if model == "knn":
        return C.knn_case("", "", "", Xtrain, labels, Xtest, **options)
    if model == "simca":
        out = C.simca_case("", "", "", Xtrain, labels, Xtest, **options)
        out["labels"] = [v if v != "" else None for v in out["strict"]]
        return out
    if model == "plsda":
        m = P.PLSDA(Xtrain, labels, options["components"], False)
        return {"labels": m.predict(Xtest), "classes": m.classes}
    raise ValueError(model)


def classifier_case(name, filt, model, options, folds=5):
    step, fit = FILTERS[filt]
    f = fit(XC, YC)
    test = classify(model, options, f.transform(XC), CAL_LABELS, f.transform(XT))
    fold = np.arange(N) % folds
    oof = [None] * N
    for k in range(folds):
        train, held = np.flatnonzero(fold != k), np.flatnonzero(fold == k)
        g = fit(XC[train], YC[train])
        got = classify(model, options, g.transform(XC[train]), [CAL_LABELS[i] for i in train], g.transform(XC[held]))["labels"]
        for i, v in zip(held, got):
            oof[i] = v
    out = {"name": name, "filter": step, "model": model, "options": options, "folds": folds,
           "testLabels": test["labels"], "outOfFoldLabels": oof,
           "accuracy": float(np.mean([a == b for a, b in zip(oof, CAL_LABELS)]))}
    for key in ("q", "t2", "distance"):
        if key in test:
            out["test" + key[0].upper() + key[1:]] = test[key]
    return out


# ------------------------------------------------------------------ bootstrap

def bootstrap_case(name, filt, A, B, seed, method, confidence=0.95):
    step, fit = FILTERS[filt]

    def refit(rows, y):
        f = fit(XC[rows], y)
        return f, U.Pls1(f.transform(XC[rows]), y, A)

    all_rows = np.arange(N)
    f0, full = refit(all_rows, YC)
    original = U.pls_values(full)
    rows, _ = U.draws_for(N, B, seed, "samples")
    boot = {k: [] for k in original}
    oob = np.full((N, B), np.nan)
    qt = np.full((len(YT), B), np.nan)
    for b, r in enumerate(rows):
        f, m = refit(r, YC[r])
        for k, v in U.pls_values(m, full, r).items():
            boot[k].append(v)
        out = np.setdiff1d(all_rows, r)
        if len(out):
            oob[out, b] = m.predict(f.transform(XC[out]))
            qt[:, b] = m.predict(f.transform(XT))
    jack = None
    if method == "bca":
        jack = {k: [] for k in original}
        for j in range(N):
            d = np.array([i for i in range(N) if i != j])
            _, m = refit(d, YC[d])
            for k, v in U.pls_values(m, full, d).items():
                jack[k].append(v)
    result = {"name": name, "filter": step, "components": A,
              "options": {"numBootstraps": B, "seed": seed, "method": method, "confidence": confidence},
              "firstResamples": [r.tolist() for r in rows[:3]]}
    for k in original:
        block = U.summarize(original[k], np.array(boot[k]), np.array(jack[k]) if jack else None, confidence, method)
        result[k] = {key: (v if key == "simultaneousCriticalValue" else v[KEPT]) for key, v in block.items()}
    counts = np.sum(np.isfinite(oob), 1)
    mean = np.array([np.mean(row[np.isfinite(row)]) if c else np.nan for row, c in zip(oob, counts)])
    valid = counts >= 1
    result["oob"] = {"counts": counts, "mean": mean, "rmse": math.sqrt(np.mean((YC[valid] - mean[valid]) ** 2))}
    result["queryNominal"] = full.predict(f0.transform(XT))
    return result


class GroupCenter:
    """Offsets by the mean of a row's group, or by the mean of the group means; pooled within-group SD."""

    def __init__(self, X, g, mode, unseen, pooled):
        self.mode, self.unseen = mode, unseen
        self.means = {k: X[g == k].mean(0) for k in np.unique(g)}
        self.centroid = np.mean(list(self.means.values()), 0)
        self.scale = np.ones(X.shape[1])
        if pooled:
            rest = X - np.array([self.means[k] for k in g])
            self.scale = np.sqrt((rest ** 2).sum(0) / (len(X) - len(self.means)))
            self.scale[self.scale == 0] = 1

    def transform(self, X, g):
        if self.mode == "centroid":
            return (X - self.centroid) / self.scale
        if self.unseen == "error" and any(k not in self.means for k in g):
            raise LookupError("a group without a mean")
        return (X - np.array([self.means.get(k, self.centroid) for k in g])) / self.scale


class Fill:
    """The mean or the median of what a variable has, in place of its gaps."""

    def __init__(self, X, strategy):
        if np.isnan(X).all(0).any():
            raise LookupError("a variable without a value")
        self.values = np.nanmean(X, 0) if strategy == "mean" else np.nanmedian(X, 0)

    def transform(self, X):
        return np.where(np.isnan(X), self.values, X)


def with_gaps(X, only=None):
    """Two in a hundred values gone (row 7 i + column 13 j divides by 50); variable 100 known in the rows `only`."""
    i, j = np.indices(X.shape)
    out = np.where((7 * i + 13 * j) % 50 == 0, np.nan, X)
    if only is not None:
        out[np.setdiff1d(np.arange(len(X)), only), 100] = np.nan
        assert np.isfinite(out[only, 100]).all()
    return out


def gap_bootstrap_case(name, strategy, A, B, seed, method, only=None, confidence=0.95):
    X, XQ = with_gaps(XC, only), with_gaps(XT)

    def refit(rows):
        f = Fill(X[rows], strategy)
        return f, U.Pls1(f.transform(X[rows]), YC[rows], A)

    all_rows = np.arange(N)
    f0, full = refit(all_rows)
    original = U.pls_values(full)
    rows, _ = U.draws_for(N, B, seed, "samples")
    boot = {k: [] for k in original}
    oob = np.full((N, B), np.nan)
    failed = []
    for b, r in enumerate(rows):
        try:
            f, m = refit(r)
        except LookupError:
            failed.append(b)
            continue
        out = np.setdiff1d(all_rows, r)
        oob[out, b] = m.predict(f.transform(X[out]))
        for k, v in U.pls_values(m, full, r).items():
            boot[k].append(v)
    jack = None
    if method == "bca":
        jack = {k: [] for k in original}
        for j in range(N):
            d = np.delete(all_rows, j)
            for k, v in U.pls_values(refit(d)[1], full, d).items():
                jack[k].append(v)
    result = {"name": name, "strategy": strategy, "only": only, "components": A,
              "options": {"numBootstraps": B, "seed": seed, "method": method, "confidence": confidence}, "failed": failed}
    for k in original:
        block = U.summarize(original[k], np.array(boot[k]), np.array(jack[k]) if jack else None, confidence, method)
        result[k] = {key: (v if key == "simultaneousCriticalValue" else v[KEPT]) for key, v in block.items()}
    mean = np.nanmean(oob, 1)
    result["oob"] = {"counts": np.sum(np.isfinite(oob), 1), "mean": mean, "rmse": math.sqrt(np.mean((YC - mean) ** 2))}
    result["queryNominal"] = full.predict(f0.transform(XQ))
    return result


def group_bootstrap_case(name, groups, step, A, B, seed, method, query_groups, confidence=0.95):
    g, gq = np.array(groups), np.array(query_groups)
    mode, unseen, pooled = (step.get(k, d) for k, d in (("mode", "within"), ("unseenGroup", "error"), ("pooledScale", False)))

    def refit(rows):
        f = GroupCenter(XC[rows], g[rows], mode, unseen, pooled)
        return f, U.Pls1(f.transform(XC[rows], g[rows]), YC[rows], A)

    all_rows = np.arange(N)
    f0, full = refit(all_rows)
    original = U.pls_values(full)
    rows, _ = U.draws_for(N, B, seed, "samples")
    boot = {k: [] for k in original}
    oob = np.full((N, B), np.nan)
    failed = []
    for b, r in enumerate(rows):
        f, m = refit(r)
        out = np.setdiff1d(all_rows, r)
        try:
            left = m.predict(f.transform(XC[out], g[out]))
            m.predict(f.transform(XT, gq))
        except LookupError:
            failed.append(b)
            continue
        oob[out, b] = left
        for k, v in U.pls_values(m, full, r).items():
            boot[k].append(v)
    jack = None
    if method == "bca":
        jack = {k: [] for k in original}
        for j in range(N):
            d = np.delete(all_rows, j)
            for k, v in U.pls_values(refit(d)[1], full, d).items():
                jack[k].append(v)
    result = {"name": name, "groups": groups, "queryGroups": query_groups, "step": step, "components": A,
              "options": {"numBootstraps": B, "seed": seed, "method": method, "confidence": confidence}, "failed": failed}
    for k in original:
        block = U.summarize(original[k], np.array(boot[k]), np.array(jack[k]) if jack else None, confidence, method)
        result[k] = {key: (v if key == "simultaneousCriticalValue" else v[KEPT]) for key, v in block.items()}
    counts = np.sum(np.isfinite(oob), 1)
    mean = np.array([np.mean(row[np.isfinite(row)]) for row in oob])
    result["oob"] = {"counts": counts, "mean": mean, "rmse": math.sqrt(np.mean((YC - mean) ** 2))}
    result["queryNominal"] = full.predict(f0.transform(XT, gq))
    return result


def pca_case(name, filt, A):
    """bootstrapPCA's original loadings: PCA (centred SVD) of the filtered calibration rows, signs by largest |loading|."""
    _, fit = FILTERS[filt]
    Z = fit(XC, None).transform(XC)
    Zc = Z - Z.mean(0)
    _, _, Vt = np.linalg.svd(Zc, full_matrices=False)
    V = Vt[:A].T
    return {"name": name, "filter": FILTERS[filt][0], "components": A, "loadings": V[KEPT]}


# ------------------------------------------------------------------ conformal

def conformal_case(name, model, fraction, seed, coverages, options=None):
    train, cal = U.holdout(N, fraction, seed)
    Xtr, ytr = XC[train], YC[train]
    if model == "cls":
        S = np.linalg.lstsq(ytr[:, None], Xtr, rcond=None)[0]
        predict = lambda X: (X @ np.linalg.pinv(S)).ravel()
    elif model == "ensemble":
        # Members of PLS, each on its own spectra: their weighted mean or their median.
        kinds = {"snv": U.snv, "raw": lambda X: X}
        members = [(kinds[m["spectra"]], U.Pls1(kinds[m["spectra"]](Xtr), ytr, m["components"])) for m in options["members"]]
        each = lambda X: np.array([m.predict(kind(X)) for kind, m in members])
        w = np.array(options.get("weights", [1] * len(members)), dtype=float)
        predict = (lambda X: np.median(each(X), axis=0)) if options.get("method") == "median" else (lambda X: w @ each(X) / w.sum())
    else:
        predict = lambda X: np.array(C.knn_regression_case("", "", "", Xtr, ytr, X, **options)["predictions"])
    scores = np.sort(np.abs(YC[cal] - predict(XC[cal])))
    m = len(scores)
    widths = []
    for c in coverages:
        rank = math.ceil((m + 1) * c)
        widths.append({"coverage": c, "rank": rank, "width": scores[rank - 1] if rank <= m else math.inf})
    return {"name": name, "model": model, "options": options or {}, "calibrationFraction": fraction, "seed": seed,
            "trainingIds": [f"C{i + 1}" for i in train], "calibrationIds": [f"C{i + 1}" for i in cal],
            "scores": scores, "intervals": widths, "testPrediction": predict(XT)}


def main():
    out = {
        "source": "tools/make_uncert2_reference.py (NumPy " + np.__version__ + ")",
        "classThresholds": [LO, HI],
        "external": EXTERNAL,
        "kept": KEPT,
        "classifiers": [
            classifier_case("knn after EPO(1)", "epo1", "knn", {"neighbors": 3}),
            classifier_case("knn after GLSW", "glsw", "knn", {"neighbors": 3}),
            classifier_case("simca after EPO(2)", "epo2", "simca", {"components": 2}),
            classifier_case("plsda after GLSW", "glsw", "plsda", {"components": 3}),
            classifier_case("knn after GLSW from X", "glswX", "knn", {"neighbors": 3}),
        ],
        "bootstrap": [
            bootstrap_case("EPO(1) + PLS(3), percentile", "epo1", 3, 60, 11, "percentile"),
            bootstrap_case("GLSW + PLS(3), BCa", "glsw", 3, 60, 5, "bca"),
            bootstrap_case("OSC(1) + PLS(2), percentile", "osc1", 2, 50, 3, "percentile"),
            bootstrap_case("GLSW from X + PLS(3), percentile", "glswX", 3, 50, 9, "percentile"),
        ],
        "bootstrapGroups": [
            group_bootstrap_case("GroupCenter within 8 batches of 5 + PLS(3), percentile", [f"b{i // 5}" for i in range(N)], {}, 3, 50, 2,
                                 "percentile", [f"b{i % 8}" for i in range(len(YT))]),
            group_bootstrap_case("GroupCenter within 10 batches of 4, pooled scale, unseen by the centroid + PLS(2), BCa", [f"b{i // 4}" for i in range(N)],
                                 {"unseenGroup": "centroid", "pooledScale": True}, 2, 50, 6, "bca", [f"b{i % 12}" for i in range(len(YT))]),
            group_bootstrap_case("GroupCenter by the centroid of 3 uneven batches + PLS(3), percentile", ["a" if i < 4 else "b" if i < 15 else "c" for i in range(N)],
                                 {"mode": "centroid"}, 3, 50, 4, "percentile", ["new"] * len(YT)),
        ],
        "bootstrapGaps": [
            gap_bootstrap_case("gaps filled by the mean of each draw + PLS(3), BCa", "mean", 3, 50, 12, "bca"),
            gap_bootstrap_case("gaps filled by the median of each draw + PLS(2), one variable known in three rows, percentile", "median", 2, 60, 5, "percentile", [3, 17, 29]),
        ],
        "pca": [pca_case("EPO(1) + PCA(2)", "epo1", 2)],
        "conformal": [
            conformal_case("cls", "cls", 0.3, 5, [0.8, 0.95]),
            conformal_case("knnRegression k=3", "knnRegression", 0.4, 17, [0.8, 0.9], {"neighbors": 3}),
            conformal_case("predictionEnsemble, 3 to 1", "ensemble", 0.4, 8, [0.5, 0.8, 0.95],
                           {"members": [{"spectra": "snv", "components": 3}, {"spectra": "raw", "components": 5}], "weights": [3, 1]}),
            conformal_case("predictionEnsemble, median", "ensemble", 0.5, 21, [0.8, 0.95],
                           {"members": [{"spectra": "snv", "components": 2}, {"spectra": "raw", "components": 4}, {"spectra": "snv", "components": 4}],
                            "method": "median"}),
        ],
    }
    OUT.write_text(json.dumps(enc(out), separators=(",", ":")) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()

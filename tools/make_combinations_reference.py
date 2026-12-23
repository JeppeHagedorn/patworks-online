#!/usr/bin/env python3
"""Independent NumPy reference for combinations of a learned step and a model.

    python3 -I tools/make_combinations_reference.py

Writes crates/patworks-core/tests/fixtures/combinations_reference.json, read
by tools/check_combinations.mjs. Every number is a held-out prediction (or a
class, a score, a transformed spectrum): each training fold goes through the
step and the model written from the papers in the reference scripts beside
this one (make_orthogonal, make_classifiers, make_mixture), which share no
code with the port, and the held-out rows through what the fold learned.

Data: tools/fixtures/contract_data.json (36 made-up spectra of 40 variables in
six groups of six, `external` nuisance spectra, `pure` library), three folds
of whole groups: g0 and g3, g1 and g4, g2 and g5.

  filters   OSC, OPLSFilter, DirectOrthogonalization, EPO and GLSW (nuisance
            spectra, or grouped on the fold's own rows) before k-NN
            regression, CLS and PACLS, with the pure spectra estimated from
            the references and with a fixed library (which is given in the
            space of the filtered spectra, as PATworks takes it).
  classes   three classes by the terciles of y (stable ranks):
            SPASelector, EPO and GLSW before PLS-DA, the labels and the
            decision values of every held-out row; VIPSelector and SRSelector, made of a PLS
            model of folds 2 and 3, before PLS-DA, SIMCA, k-NN and LDA
            fitted on the same rows: what they say of fold 1.
  searches  PLS-DA with 1 to 3 components behind each of those steps, on
            every fold: the pooled balanced accuracy, and the RMSE of the class
            indicators (predicted by least squares on the scores), averaged
            over the classes.
  screens   PLS with one and two components behind EPO, GLSW, GLSW grouped,
            SPASelector, and CARSSelector and MCUVESelector that draw whole
            groups of the rows they are fitted on: RMSEC and pooled RMSECV.
  alone     the steps that need no references, fitted on every other row
            without a model, and what they make of six others: SNIP (50 nm),
            SPASelector, EPO, GLSW, group centring (within, about the
            centroid), the column means for missing values (`gaps`), and
            the selections of `held`.
  intervals steps before an interval search, with rows of every group held
            out (rows 0, 3, 6, ... in the first fold): the pooled RMSECV of
            PLS with one and two components on each half of the spectrum
            after the step.
  mccv      steps before PLS with two components in 20 random splits (29 of
            the 36 rows train; MATLAB's mt19937ar, seed 2300: sorted uniform
            draws), selectors and computed features too: the error of every
            left-out row.
  deletion  the same steps: Cook's distance of every row from the steps and
            the model refitted without it (all 36 rows predicted, over
            3 times the residual variance).
  monitor   the steps that learn no references before a batch monitor with
            two components: Q and T² of 27 rows held out one by one, and of
            the other 9 from the fit on the 27. Behind PCA three components:
            autoscaled scores are uncorrelated with SD 1, so that fewer
            directions of them are not unique.
"""
import json
import pathlib
import sys

import numpy as np

TOOLS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
import make_classifiers_reference as classifiers  # noqa: E402
import make_mixture_reference as mixture  # noqa: E402
import make_orthogonal_reference as orthogonal  # noqa: E402
import make_plsda_reference as plsda  # noqa: E402
import make_selection_reference as scores  # noqa: E402
import make_selectors_reference as selectors  # noqa: E402
import make_smoothers_reference as smoothers  # noqa: E402

DATA = json.loads((TOOLS / "fixtures/contract_data.json").read_text())
X, Y = np.array(DATA["X"], dtype=float), np.array(DATA["y"], dtype=float)
EXTERNAL, PURE = np.array(DATA["external"], dtype=float), np.array(DATA["pure"], dtype=float)
N = len(Y)
GROUPS = np.arange(N) // 6
LABELS = np.array(["low", "middle", "top"])[np.argsort(np.argsort(Y, kind="stable"), kind="stable") * 3 // N].tolist()
CLASSES = sorted(set(LABELS))
FOLDS = [(np.flatnonzero(GROUPS % 3 != f), np.flatnonzero(GROUPS % 3 == f)) for f in range(3)]


# Each step: (training spectra, their references, their rows) -> a function of new spectra.
FILTERS = {
    "OSC": lambda a, y, rows: orthogonal.osc(a, y[:, None], 1).transform,
    "OPLSFilter": lambda a, y, rows: orthogonal.opls(a, y[:, None], 1).transform,
    "DirectOrthogonalization": lambda a, y, rows: orthogonal.direct(a, y[:, None], 1).transform,
    "EPO": lambda a, y, rows: orthogonal.epo(a, 2, EXTERNAL, None).transform,
    "GLSW": lambda a, y, rows: orthogonal.glsw(a, 0.02, external=EXTERNAL)[0].transform,
    "GLSW(grouped)": lambda a, y, rows: orthogonal.glsw(a, 0.02, "grouped", row_groups=GROUPS[rows])[0].transform,
}


def knn_regression(a, y, b):
    return np.array(classifiers.knn_regression_case("", "", "", a, y, b, neighbors=3)["predictions"])


def cls(a, y, b):
    library = np.linalg.pinv(y[:, None]) @ a
    return mixture.ls_rows(library, b)[:, 0]


def pacls(a, y, b):
    library = np.linalg.pinv(y[:, None]) @ a
    shapes = mixture.right_vectors(a - y[:, None] @ library, 1)
    return mixture.pacls_predict(library, [shapes], b)[0][:, 0]


def cls_library(a, y, b):
    return mixture.ls_rows(PURE, b)[:, 0]


def pacls_library(a, y, b):
    """Residual shapes of the filtered training spectra, outside the span of the library."""
    shapes = mixture.right_vectors(mixture.remove_span(a, PURE), 1)
    return mixture.pacls_predict(PURE, [shapes], b)[0][:, 0]


REGRESSORS = {"knnRegression": knn_regression, "cls": cls, "pacls": pacls, "cls(library)": cls_library, "pacls(library)": pacls_library}


def out_of_fold(step, model):
    out = np.zeros(N)
    for train, test in FOLDS:
        apply = step(X[train], Y[train], train)
        out[test] = model(apply(X[train]), Y[train], apply(X[test]))
    return out.tolist()


# ------------------------------------------------------------------ class labels

# The steps that learn from the spectra (and the groups) alone.
UNSUPERVISED = {
    "SPASelector": lambda a, y, rows: columns(sorted(selectors.spa(a, 6)["projectionOrder"])),
    **{name: FILTERS[name] for name in ("EPO", "GLSW", "GLSW(grouped)")},
}


def columns(kept):
    return lambda b: b[:, kept]


def classes_out_of_fold(step):
    """PLS-DA with two components: labels and decision values of every held-out row."""
    labels, decision = [""] * N, np.zeros((N, len(CLASSES)))
    for train, test in FOLDS:
        apply = step(X[train], None, train)
        model = plsda.PLSDA(apply(X[train]), [LABELS[i] for i in train], 2, False)
        decision[test] = model.decision(apply(X[test]))
        for i, label in zip(test, model.predict(apply(X[test]))):
            labels[i] = label
    return {"labels": labels, "decision": decision.tolist()}


def search(step, counts=(1, 2, 3)):
    """One preprocessing candidate and three counts, refitted on every fold."""
    truth = plsda.indicator(LABELS, CLASSES)
    out = []
    for count in counts:
        labels, values = [""] * N, np.zeros((N, len(CLASSES)))
        for train, test in FOLDS:
            apply = step(X[train], None, train)
            model = plsda.PLSDA(apply(X[train]), [LABELS[i] for i in train], count, False)
            mean = truth[train].mean(0)
            values[test] = mean + model.scores(apply(X[test])) @ (np.linalg.pinv(model.T) @ (truth[train] - mean))
            for i, label in zip(test, model.predict(apply(X[test]))):
                labels[i] = label
        score = plsda.class_scores(LABELS, labels)["balancedAccuracy"]
        out.append({"balancedAccuracy": score, "labels": labels, "rmsecv": float(np.sqrt(((values - truth) ** 2).mean(0)).mean())})
    return out


SCREENED = {
    **UNSUPERVISED,
    "CARSSelector(groups)": lambda a, y, rows: columns(selectors.cars(a, y, N=8, A=2, groups=GROUPS[rows].tolist())["selected"]),
    "MCUVESelector(groups)": lambda a, y, rows: columns(selectors.mcuve(a, y, top_k=9, A=2, R=20, groups=GROUPS[rows].tolist())["selected"]),
}


def screen(step, counts=(1, 2)):
    """What screenPLS says of one pipeline: [RMSEC, RMSECV] per count."""
    everything = np.arange(N)
    calibration, held = np.zeros((len(counts), N)), np.zeros((len(counts), N))
    for train, test, out in [(everything, everything, calibration)] + [(a, b, held) for a, b in FOLDS]:
        apply = step(X[train], Y[train], train)
        model = selectors.Nipals(apply(X[train]), Y[train], max(counts))
        for k, count in enumerate(counts):
            out[k, test] = model.predict(apply(X[test]), count)
    return [[float(np.sqrt(((v[k] - Y) ** 2).mean())) for v in (calibration, held)] for k in range(len(counts))]


def held_selectors():
    """VIP > 0.9 and selectivity ratio > 2 of a two-component PLS model of folds 2 and 3."""
    train, _ = FOLDS[0]
    w, t, q, b = scores.nipals_pls1(X[train], Y[train], 2)
    return {"VIPSelector": np.flatnonzero(scores.vip(w, t, q) > 0.9).tolist(),
            "SRSelector": np.flatnonzero(scores.selectivity_ratio(X[train], b, True) > 2).tolist()}


def held_classifiers(kept):
    train, test = FOLDS[0]
    a, b, labels = X[np.ix_(train, kept)], X[np.ix_(test, kept)], [LABELS[i] for i in train]
    _, models = classifiers.simca_fit(a, labels, 2, False, 0.95)
    q, t2, *_ = classifiers.simca_apply(CLASSES, models, b, "both")
    return {
        "columns": kept,
        "plsda": plsda.PLSDA(a, labels, 2, False).decision(b).tolist(),
        "simca": q.tolist(),
        "knn": classifiers.knn_case("", "", "", a, labels, b, neighbors=5, weight="inverse")["proba"],
        "discriminantAnalysis": classifiers.da_apply(classifiers.da_fit(a, labels, regularization=0.5), b)[1].tolist(),
    }


def group_center(centroid):
    def fit(a, y, rows):
        means = {g: a[GROUPS[rows] == g].mean(0) for g in np.unique(GROUPS[rows])}
        middle = np.mean(list(means.values()), 0)
        return lambda b, new: b - (middle if centroid else np.array([means[g] for g in GROUPS[new]]))
    return fit


# ------------------------------------------------- routes with a loop of their own

def rowwise(transform):
    """A step that reads nothing of the rows but their spectra, as one that may."""
    return lambda a, y, rows: (lambda fitted: lambda b, new: fitted(b))(transform(a, y, rows))


# Each step: (training spectra, their references, their rows) -> a function of new spectra and their rows.
REFITTED = {
    "SNIPBaseline": rowwise(lambda a, y, rows: lambda b: b - smoothers.snip(b, 5)),
    "EISC": rowwise(lambda a, y, rows: smoothers.eisc_fit(a, y, 2)),
    **{name: rowwise(FILTERS[name]) for name in ("OSC", "EPO", "GLSW(grouped)")},
    "GroupCenter(within)": group_center(False),
}
ROW_FOLDS = [(np.flatnonzero(np.arange(N) % 3 != f), np.flatnonzero(np.arange(N) % 3 == f)) for f in range(3)]


def intervals(step, windows=(slice(0, 20), slice(20, 40)), counts=(1, 2)):
    """The step on whole spectra, PLS on each window: pooled RMSECV, window by window."""
    held = np.zeros((len(windows), len(counts), N))
    for train, test in ROW_FOLDS:
        apply = step(X[train], Y[train], train)
        a, b = apply(X[train], train), apply(X[test], test)
        for w, window in enumerate(windows):
            model = selectors.Nipals(a[:, window], Y[train], max(counts))
            for k, count in enumerate(counts):
                held[w, k, test] = model.predict(b[:, window], count)
    return np.sqrt(((held - Y) ** 2).mean(2)).ravel().tolist()


def pca_scores(a, count):
    mean = a.mean(0)
    axes = np.linalg.svd(a - mean, full_matrices=False)[2][:count]
    return lambda b: (b - mean) @ axes.T


def snv(b):
    return (b - b.mean(1, keepdims=True)) / b.std(1, keepdims=True)


def spectra_and_scores(a, y, rows):
    scores_ = pca_scores(a, 3)
    return lambda b: np.hstack([snv(b), scores_(b)])


# Those that change the variables, before the routes that let them.
RESHAPED = {
    "SPASelector": rowwise(SCREENED["SPASelector"]),
    "CARSSelector(groups)": rowwise(SCREENED["CARSSelector(groups)"]),
    "PCA": rowwise(lambda a, y, rows: pca_scores(a, 3)),
    "FeatureUnion": rowwise(spectra_and_scores),
}


# Those that learn from the spectra and groups alone.
MONITORED = ["SNIPBaseline", "EPO", "GLSW(grouped)", "GroupCenter(within)", "SPASelector", "PCA", "FeatureUnion"]


def mccv(step, splits=20, trained=29):
    stream = np.random.RandomState(2300)
    out = []
    for _ in range(splits):
        order = np.argsort(stream.random_sample(N), kind="stable")
        train, test = np.sort(order[:trained]), np.sort(order[trained:])
        apply = step(X[train], Y[train], train)
        model = selectors.Nipals(apply(X[train], train), Y[train], 2)
        out.append((model.predict(apply(X[test], test), 2) - Y[test]).tolist())
    return out


def deletion(step, components=2):
    """Cook's distance by deletion: the steps and the model without each row."""
    rows = np.arange(N)

    def predictions(kept):
        apply = step(X[kept], Y[kept], kept)
        model = selectors.Nipals(apply(X[kept], kept), Y[kept], components)
        return model.predict(apply(X, rows), components)

    full = predictions(rows)
    rank = components + 1
    variance = ((full - Y) ** 2).sum() / (N - rank)
    return [((full - predictions(np.delete(rows, i))) ** 2).sum() / (rank * variance) for i in rows]


def monitor(step, components=2):
    """Q and T² of autoscaled PCA after the steps: of each calibration row from
    a fit without it, of the later rows (every fourth) from the fit on all."""
    rows = np.arange(N)
    late = rows[rows % 4 == 3]
    known = rows[rows % 4 != 3]

    def distances(kept, others):
        apply = step(X[kept], None, kept)
        a, b = apply(X[kept], kept), apply(X[others], others)
        mean, scale = a.mean(0), a.std(0, ddof=1)
        scale[scale == 0] = 1
        z, w = (a - mean) / scale, (b - mean) / scale
        singular, axes = np.linalg.svd(z, full_matrices=False)[1:]
        scores = w @ axes[:components].T
        q = ((w - scores @ axes[:components]) ** 2).sum(1)
        t2 = (scores**2 / (singular[:components] ** 2 / (len(kept) - 1))).sum(1)
        return np.column_stack([q, t2])

    held = np.vstack([distances(known[known != i], np.array([i])) for i in known])
    return {"held": held.tolist(), "late": distances(known, late).tolist()}


def alone(kept):
    """Fitted on the even rows, applied to one other row of each group."""
    train, test = np.arange(0, N, 2), np.arange(1, N, 6)
    gappy = X.copy()
    gappy[tuple(np.array(DATA["gaps"]).T)] = np.nan
    out = {step: make(X[train], None, train)(X[test]) for step, make in UNSUPERVISED.items()}
    out |= {step: X[np.ix_(test, columns_)] for step, columns_ in kept.items()}
    out |= {f"GroupCenter({mode})": group_center(mode == "centroid")(X[train], None, train)(X[test], test) for mode in ("within", "centroid")}
    out["SNIPBaseline"] = X[test] - smoothers.snip(X[test], 5)  # variables, 10 nm apart
    out["FittedImputer"] = np.where(np.isnan(gappy[test]), np.nanmean(gappy[train], 0), gappy[test])
    return {step: v.ravel().tolist() for step, v in out.items()}


def main():
    out = {
        "source": "tools/make_combinations_reference.py (NumPy, SciPy)",
        "filters": {f"{step} | {name}": out_of_fold(FILTERS[step], model) for step in FILTERS for name, model in REGRESSORS.items()},
        "classes": {step: classes_out_of_fold(make) for step, make in UNSUPERVISED.items()},
        "searches": {step: search(make) for step, make in UNSUPERVISED.items()},
        "screens": {step: screen(make) for step, make in SCREENED.items()},
        "held": {step: held_classifiers(kept) for step, kept in held_selectors().items()},
        "alone": alone(held_selectors()),
        "intervals": {step: intervals(make) for step, make in REFITTED.items()},
        "deletion": {step: deletion(make) for step, make in (REFITTED | RESHAPED).items()},
        "monitor": {step: monitor((REFITTED | RESHAPED)[step], 3 if step == "PCA" else 2) for step in MONITORED},
        "mccv": {step: mccv(make) for step, make in (REFITTED | RESHAPED).items()},
    }
    path = TOOLS.parent / "crates/patworks-core/tests/fixtures/combinations_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False) + "\n")
    print(f"{path.name}: {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()

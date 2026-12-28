#!/usr/bin/env python3
"""An independent reference (NumPy) for PLS with several responses.

    python3 -I tools/make_responses_reference.py

Writes crates/patworks-core/tests/fixtures/responses_reference.json, read by
tools/check_responses.mjs. Written from the definitions, sharing no route with
the engine: the spectra are deflated by every score (Wold's PLS2; the engine
deflates X'Y only), the weight of a component is the first left singular
vector of E'F, the coefficients are W (P'W)^-1 Q'.

The data are drawn with a fixed seed: 26 calibration and 9 test rows of four
bands on 34 channels, with an offset and noise; three responses whose sizes
differ by five decades, the third with a part that the spectra do not have.
For the centred and the scaled model, and for SNV before the model:

- the coefficients and the predictions of the test rows with 1 to 6 components;
- Hotelling's T² (squared scores over their calibration variance) and Q
  (squared residual spectrum, in the units of the spectra as PATworks'
  X - inverseTransform(scores)) of the test rows with 6;
- R² of the test rows, the mean over the responses, plain and weighted.

And for test rows with gaps, with 1 to 6 components of the centred and the
scaled model: PMP (Nelson et al. 1996), the scores by least squares on the
observed loadings, and TSR (Arteaga & Ferrer 2002) from its normal equations
with the covariance S of the calibration spectra,
t = R'S(:,O)R* (R*'S(O,O)R*)^-1 R*'x*.

And for calibration rows that lack a reference (PATworks' MissingY="omit",
after a standard scaler): the scaler has the means and the standard deviations
of all rows, the model learns from those with every reference. The two orders
give other predictions, and the generator says by how much.

Last a cross-validation in five folds, with the scaler fitted in each: the
held-out predictions of every row with 1 to 5 components, with the references
above missing, and their RMSE per response over the rows that have all. And its
scores where the third fold has no row with every reference and one response is
constant in the first (its R² is 0 there, 1 for exact predictions, by the rule
of regressionMetric.m): of each fold, averaged over the responses and then over
the folds that have a number, and of all held-out rows, plain and weighted; and the mean absolute error of all responses together, which
a scoring function gives.

And two procedures around it, on the complete references. A nested validation:
in each of four outer folds, 1 to 5 components are compared in three folds of
the training rows, by the RMSE or the R² of all their held-out predictions, the
mean over the responses, and the best predicts the outer rows. And a permutation
test: that RMSE and R² in five folds for whole rows of references in four given
orders.

And of each model, what it says of the variables and of small contents:

- VIP pooled over the responses (Wold, Johansson & Cocchi 1993) with 1, 2, 3 and
  6 components, and the selectivity ratio of the calibration spectra, centred and
  not: least squares of every channel on an orthonormal basis of the predictions,
  which have as many directions as there are responses or components;
- the detection limits of each response (Allegrini & Olivieri 2014) with 6, 2 and
  1 components. The leverages of a blank are found by geometry, in the space of
  the whitened scores: the plane on which the prediction is zero, its foot (h0min)
  and the calibration rows projected on it (h0max), not by the formula with the
  norms of the responses. The line of the pseudounivariate limit is numpy.polyfit's.
  With the defaults; k from the normal quantiles; var_x from blanks (the test
  spectra stand in) with a test set; var_y given for each response; var_y from
  predictions of held-out rows (made up); and the older conventions.
"""
import json
import pathlib

import numpy as np
from scipy import stats

OUT = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/responses_reference.json"
COMPONENTS = 6
NAMES = ["Glucose", "Lactate", "Cells"]
UNITS = ["g/L", "mM", "1/mL"]


def draw(rng, rows, channels):
    axis = np.linspace(0, 1, channels)
    bands = np.array([np.exp(-(((axis - centre) / width) ** 2)) for centre, width in ((0.2, 0.08), (0.45, 0.12), (0.62, 0.05), (0.85, 0.1))])
    C = rng.uniform(0.2, 2.0, (rows, len(bands)))
    X = C @ bands + rng.normal(0.4, 0.05, (rows, 1)) + rng.normal(0, 0.02, (rows, channels))
    Y = np.column_stack([
        5 * C[:, 0] + C[:, 1] + rng.normal(0, 0.1, rows),
        0.03 * C[:, 1] - 0.01 * C[:, 2] + rng.normal(0, 5e-4, rows),
        1e3 * C[:, 3] + 400 * rng.normal(0, 1, rows),
    ])
    return X, Y


def snv(X):
    return (X - X.mean(1, keepdims=True)) / X.std(1, keepdims=True)


class PLS2:
    def __init__(self, X, Y, scale):
        self.xm, self.ym = X.mean(0), Y.mean(0)
        self.xs = X.std(0, ddof=1) if scale else np.ones(X.shape[1])
        ys = Y.std(0, ddof=1) if scale else np.ones(Y.shape[1])
        Z = (X - self.xm) / self.xs
        E, F = Z.copy(), (Y - self.ym) / ys
        W, P, Q = [], [], []
        for _ in range(COMPONENTS):
            w = np.linalg.svd(E.T @ F, full_matrices=False)[0][:, 0]
            t = E @ w
            p, q = E.T @ t / (t @ t), F.T @ t / (t @ t)
            E -= np.outer(t, p)
            W.append(w), P.append(p), Q.append(q)
        W, self.P, self.Q = np.array(W).T, np.array(P).T, np.array(Q).T * ys[:, None]
        self.W, self.explained = W, (self.Q / ys[:, None]) ** 2 * ((Z @ W @ np.linalg.inv(self.P.T @ W)) ** 2).sum(0)  # responses x components
        # Coefficients and rotations of each number of components by itself.
        self.R = [W[:, :a] @ np.linalg.inv(self.P[:, :a].T @ W[:, :a]) for a in range(1, COMPONENTS + 1)]
        self.B = [(R @ self.Q[:, : R.shape[1]].T) / self.xs[:, None] for R in self.R]
        self.S = np.cov(Z, rowvar=False)
        self.variances = (Z @ self.R[-1]).var(0, ddof=1)

    def path(self, X):
        return [(X - self.xm) @ B + self.ym for B in self.B]

    def statistics(self, X):
        Z = (X - self.xm) / self.xs
        T = Z @ self.R[-1]
        return (T**2 / self.variances).sum(1), (((Z - T @ self.P.T) * self.xs) ** 2).sum(1)

    def gapped(self, row, method):
        """The predictions of a row with NaN, for each number of components."""
        z = (row - self.xm) / self.xs
        seen = ~np.isnan(z)
        out = []
        for a in range(1, COMPONENTS + 1):
            if method == "pmp":
                t = np.linalg.lstsq(self.P[seen, :a], z[seen], rcond=None)[0]
            else:
                R = self.R[a - 1]
                key = R[seen]
                t = R.T @ self.S[:, seen] @ key @ np.linalg.solve(key.T @ self.S[np.ix_(seen, seen)] @ key, key.T @ z[seen])
            out.append(self.Q[:, :a] @ t + self.ym)
        return out


def mean_r2(Y, P, weights):
    w = weights / weights.sum()
    return float(np.mean(1 - (w @ (Y - P) ** 2) / (w @ (Y - w @ Y) ** 2)))


def scaler(X):
    """StandardScaler: the mean and the population standard deviation of its rows."""
    m, s = X.mean(0), X.std(0)
    return lambda Z: (Z - m) / s


def omitted(X, Y, XT, missing):
    """The path of XT by the model of the rows with every reference, after a scaler that saw all rows, and of only those."""
    known = np.ones(len(X), bool)
    known[[row for row, _ in missing]] = False
    paths = []
    for seen in (X, X[known]):
        scale = scaler(seen)
        paths.append(np.array(PLS2(scale(X[known]), Y[known], False).path(scale(XT))))
    return paths[0], float(np.abs(paths[0] / paths[1] - 1).max())


def held_out(X, Y, folds, components):
    """The held-out predictions, components x rows x responses: the scaler from every training row, the model from those with every reference."""
    known = ~np.isnan(Y).any(1)
    out = np.empty((components, *Y.shape))
    for k in np.unique(folds):
        train, test = folds != k, folds == k
        scale = scaler(X[train])
        out[:, test] = PLS2(scale(X[train & known]), Y[train & known], False).path(scale(X[test]))[:components]
    return out


def together(y, p, w):
    return float(w @ np.abs(y - p).sum(1) / w.sum())


def r2(y, p, w):
    """Of each response; a constant one has 1 where every prediction is exact, else 0, and a single row none."""
    if len(y) < 2:
        return np.full(y.shape[1], np.nan)
    constant = np.ptp(y, axis=0) == 0
    spread = np.where(constant, 1.0, w @ (y - w @ y / w.sum()) ** 2)
    return np.where(constant, (y == p).all(0).astype(float), 1 - w @ (y - p) ** 2 / spread)


METRICS = {
    "rmse": lambda y, p, w: np.sqrt(w @ (y - p) ** 2 / w.sum()),
    "mae": lambda y, p, w: w @ np.abs(y - p) / w.sum(),
    "r2": r2,
}


def mean_of_responses(metric):
    return lambda y, p, w: float(METRICS[metric](y, p, w).mean())


def scores(score, Y, P, folds, weights):
    """PATworks' order: the rows of a fold with every reference, the mean over the responses, then the mean over the folds with a number."""
    known = ~np.isnan(Y).any(1)
    rows = [np.flatnonzero((folds == k) & known) for k in np.unique(folds)]
    each = [score(Y[r], P[r], weights[r]) if len(r) else np.nan for r in rows]
    order = np.concatenate(rows)
    number = lambda v: None if np.isnan(v) else v
    return {"foldScores": [number(v) for v in each], "meanScore": float(np.nanmean(each)), "pooledScore": score(Y[order], P[order], weights[order])}


def importance(model, X, count):
    """VIP and the selectivity ratios with `count` components."""
    ssy = model.explained[:, :count].sum(0)
    rank = min(count, len(NAMES))
    ratios = []
    for data in (X - X.mean(0), X):
        # (each response on a scale of its own: the directions are the same)
        S = data @ (model.B[count - 1] / np.linalg.norm(model.B[count - 1], axis=0))
        basis, values, _ = np.linalg.svd(S, full_matrices=False)
        assert values[rank - 1] > 1e-8 * values[0] and (values[rank:] < 1e-13 * values[0]).all(), "the rank is not the one stated"
        fitted = basis[:, :rank] @ np.linalg.lstsq(basis[:, :rank], data, rcond=None)[0]
        ratios.append(((fitted**2).sum(0) / ((data - fitted) ** 2).sum(0)).tolist())
    return {"components": count, "vip": np.sqrt(model.W.shape[0] * (model.W[:, :count] ** 2 @ ssy) / ssy.sum()).tolist(), "sr": ratios[0], "srUncentred": ratios[1]}


def line(y, p, k, legacy, h0):
    """The pseudounivariate limit, the variance about the line and its slope."""
    n = len(y)
    slope, start = np.polyfit(p, y, 1) if legacy else np.polyfit(y, p, 1)
    variance = np.var(y - p, ddof=1) if legacy else ((p - start - slope * y) ** 2).sum() / (n - 2)
    h0 = h0 if legacy else y.mean() ** 2 / ((y - y.mean()) ** 2).sum()
    return k / slope * np.sqrt((1 + h0 + 1 / n) * variance), variance, slope, h0


def limits(model, X, Y, count, k=3.3, vy=None, cv=None, blank=None, test=None, legacy=False):
    """The detection limits of each response with `count` components."""
    n, p = X.shape
    R, B = model.R[count - 1], model.B[count - 1]
    scores = lambda rows: (rows - model.xm) / model.xs @ R
    residuals = lambda rows: rows - model.xm - scores(rows) @ model.P[:, :count].T * model.xs
    predict = lambda rows: (rows - model.xm) @ B + model.ym
    P = predict(X)
    white = np.linalg.qr(scores(X) - scores(X).mean(0))[0]
    leverage = (white**2).sum(1)
    if legacy:
        vx, vy = residuals(blank).var(0, ddof=1).mean(), (test[1] - predict(test[0])).var(0, ddof=1)
    else:
        vx = (residuals(X) ** 2).sum() / ((n - 1 - count) * (p - count)) if blank is None else (residuals(blank) ** 2).mean()
        vy = vy if vy is not None else ((Y - P) ** 2).sum(0) / (n - 1 - count) if cv is None else ((Y - cv) ** 2).mean(0)
    each = []
    for j in range(Y.shape[1]):
        y, f = Y[:, j], P[:, j]
        normal = white.T @ (f - f.mean())
        if legacy:
            low = y.mean() ** 2 / ((y - y.mean()) ** 2).sum()
            high = low + leverage.mean()
        else:
            foot = -f.mean() * normal / (normal @ normal)
            on_plane = white - np.outer(white @ normal + f.mean(), normal) / (normal @ normal)
            low, high = foot @ foot, max(foot @ foot, (on_plane**2).sum(1).max())
        b = np.linalg.norm(B[:, j])
        lod = [k * np.sqrt(b**2 * vx * (1 + h) + h * vy[j]) for h in (low + 1 / n, high + 1 / n)]
        one, variance, slope, h0 = line(y, f, k, legacy, low)
        each.append({
            "lodMin": lod[0], "lodMax": lod[1], "loqMin": lod[0] * 10 / 3.3, "loqMax": lod[1] * 10 / 3.3, "h0Min": low, "h0Max": high,
            "sensitivity": 1 / b, "analyticalSensitivity": 1 / (b * np.sqrt(vx)), "responseVariance": float(vy[j]),
            "pseudounivariateLod": one, "pseudounivariateLoq": one * 10 / 3.3, "pseudoVariance": variance, "pseudoSlope": slope, "pseudoH0": h0,
            **({"testPseudounivariateLod": line(test[1][:, j], predict(test[0])[:, j], k, legacy, low)[0]} if test else {}),
        })
    return {"multiplier": k, "spectralVariance": vx, "geometryRank": count, "leverage": leverage.tolist(), "perResponse": each}


def detection(model, X, Y, XT, YT):
    apart = np.where(np.arange(len(X)) % 3 == 0, 1.02, 0.99)[:, None]
    calls = [
        ("defaults", COMPONENTS, {}, {}),
        ("defaults", 2, {}, {}),
        ("defaults", 1, {}, {}),
        ("k from alpha and beta", 3, {"multiplier": None, "alpha": 0.01, "beta": 0.1}, {"k": stats.norm.isf(0.01) + stats.norm.isf(0.1)}),
        ("blanks and a test set", 3, {"blankSpectra": True, "test": True}, {"blank": XT, "test": (XT, YT)}),
        ("a variance for each response", 3, {"responseVariance": [0.04, 1e-6, 900.0]}, {"vy": np.array([0.04, 1e-6, 900.0])}),
        ("predictions of held-out rows", 3, {"cvPredictions": True}, {"cv": Y * apart}),
        ("the older conventions", 3, {"blankSpectra": True, "test": True, "legacy": True}, {"blank": XT, "test": (XT, YT), "legacy": True}),
    ]
    return [{"name": name, "components": count, "options": options, "expect": limits(model, X, Y, count, **given)} for name, count, options, given in calls]


def cross_validation(X, Y, missing):
    folds = np.arange(len(X)) % 5
    lacking = Y.copy()
    for row, response in missing:
        lacking[row, response] = np.nan
    path = held_out(X, lacking, folds, 5)
    known = ~np.isnan(lacking).any(1)
    # A fold without a row that has every reference, and a response that is constant in another.
    gone = [[2, 0], [7, 1], [12, 2], [17, 0], [22, 1], [9, 1]]
    hard = Y.copy()
    hard[folds == 0, 1] = 0.03
    for row, response in gone:
        hard[row, response] = np.nan
    P = held_out(X, hard, folds, 3)[-1]
    weights = 1.0 + np.arange(len(X)) % 3
    ones = np.ones(len(X))
    rules = {**{metric: mean_of_responses(metric) for metric in METRICS}, "function": together}
    return {
        "foldIds": folds.tolist(),
        "path": [Z.ravel().tolist() for Z in path],
        "rmsePerResponse": np.sqrt(((path[:, known] - lacking[known]) ** 2).mean(1)).T.tolist(),  # responses x components
        "hard": {
            "components": 3,
            "missing": gone,
            "constant": {"fold": 0, "response": 1, "value": 0.03},
            "predictions": P.ravel().tolist(),
            "weights": weights.tolist(),
            "scores": {name: {"plain": scores(rule, hard, P, folds, ones), "weighted": scores(rule, hard, P, folds, weights)} for name, rule in rules.items()},
        },
    }


def nested(X, Y, name):
    """The counts that the inner folds choose, the predictions of the outer rows by them, and the scores of these."""
    outer = np.arange(len(X)) % 4
    rule = mean_of_responses(name)
    P = np.empty_like(Y)
    chosen = []
    for k in range(4):
        train, test = outer != k, outer == k
        n = train.sum()
        curve = [rule(Y[train], Z, np.ones(n)) for Z in held_out(X[train], Y[train], np.arange(n) % 3, 5)]
        chosen.append(int(np.argmax(curve) if name == "r2" else np.argmin(curve)) + 1)
        scale = scaler(X[train])
        P[test] = PLS2(scale(X[train]), Y[train], False).path(scale(X[test]))[chosen[-1] - 1]
    return {"chosen": chosen, "predictions": P.ravel().tolist(), **scores(rule, Y, P, outer, np.ones(len(X)))}


def permutations(X, Y):
    """The scores of a cross-validation with whole rows of references in other orders; the first is the given one."""
    rng = np.random.default_rng(7)
    orders = [rng.permutation(len(X)) for _ in range(4)]
    folds = np.arange(len(X)) % 5
    shuffled = [Y, *(Y[order] for order in orders)]
    path = [held_out(X, Z, folds, 3)[-1] for Z in shuffled]
    return {
        "components": 3,
        "orders": [order.tolist() for order in orders],
        **{name: [mean_of_responses(name)(Z, P, np.ones(len(X))) for Z, P in zip(shuffled, path)] for name in ("rmse", "r2")},
    }


def main():
    rng = np.random.default_rng(20261226)
    X, Y = draw(rng, 26, 34)
    XT, YT = draw(rng, 9, 34)
    weights = rng.integers(0, 4, 9).astype(float)
    gaps = [[0, 3], [0, 4], [0, 5], [2, 20], [2, 33], [5, 0], [5, 11], [5, 12], [5, 27]]
    holes = XT.copy()
    for row, channel in gaps:
        holes[row, channel] = np.nan
    cases = []
    for name, scale, before in (("centred", False, None), ("scaled", True, None), ("snv", False, snv)):
        Z, ZT = (X, XT) if before is None else (before(X), before(XT))
        model = PLS2(Z, Y, scale)
        path = model.path(ZT)
        t2, q = model.statistics(ZT)
        case = {
            "name": name,
            "scale": scale,
            "coefficients": [B.T.ravel().tolist() for B in model.B],  # responses x channels
            "path": [P.ravel().tolist() for P in path],  # rows x responses
            "t2": t2.tolist(),
            "q": q.tolist(),
            "score": mean_r2(YT, path[-1], np.ones(9)),
            "weightedScore": mean_r2(YT, path[-1], weights),
        }
        if before is None:
            rows = sorted({row for row, _ in gaps})
            case["gapped"] = {
                method: [np.array([model.gapped(holes[row], method)[a] for row in rows]).ravel().tolist() for a in range(COMPONENTS)]
                for method in ("pmp", "tsr")
            }
        case["importance"] = [importance(model, Z, count) for count in (1, 2, 3, COMPONENTS)]
        case["detection"] = detection(model, Z, Y, ZT, YT)
        cases.append(case)
    missing = [[3, 1], [17, 0], [17, 2]]
    path, other = omitted(X, Y, XT, missing)
    assert other > 1e-3, "the check could not tell the two orders apart"
    out = {
        "description": "Spectra and three responses drawn with a fixed seed, and what textbook PLS2 gives for them (see the generator's docstring).",
        "generator": "tools/make_responses_reference.py",
        "tolerance": 1e-12,
        "components": COMPONENTS,
        "responseNames": NAMES,
        "responseUnits": UNITS,
        "channels": X.shape[1],
        "X": X.ravel().tolist(),
        "Y": Y.ravel().tolist(),
        "XTest": XT.ravel().tolist(),
        "YTest": YT.ravel().tolist(),
        "sampleWeights": weights.tolist(),
        "gaps": gaps,
        "cases": cases,
        "missingReferences": missing,
        "omitted": [P.ravel().tolist() for P in path],
        "crossValidation": cross_validation(X, Y, missing),
        "nested": {name: nested(X, Y, name) for name in ("rmse", "r2")},
        "permutations": permutations(X, Y),
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"wrote {OUT.name}: {len(cases)} models of {len(NAMES)} responses, {len(gaps)} gaps; a scaler of the complete rows alone would give predictions other by {other:.1e}")


if __name__ == "__main__":
    main()

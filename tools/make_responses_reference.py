#!/usr/bin/env python3
"""An independent reference (NumPy) for the models of several responses.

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
- R² of the test rows, the mean over the responses, plain and weighted;
- the latent variables with 6: weights, rotations, loadings of both blocks (those
  of the scaled responses), scores of the calibration rows, shares of the variance;
- the inner relations of the test rows (plsInnerRelations.m): t, the four kinds of
  u and the sums of squares that each component leaves. The response residuals are
  Y less a prediction by a regression on the scores so far; "projection" is the
  least-squares solution of least length of U Q' = Y;
- the influence of the calibration rows with 6 (Cook 1977) for each response, on
  the least-squares fit of [1 T], from the fits without each row, and the
  internally studentized residuals of both sets (Cook & Weisberg 1982).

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

And of each of these models, what it says of the variables and of small contents:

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

- Q and T² of the test rows with 1 to 6 components, from the rotations and
  loadings of each number by itself, with the 95th percentile of the calibration
  rows, and both with 6 split over the channels: the residual spectrum, and the
  scores in standard deviations times (P'P)^-1/2 P', whose rows are the
  orthonormal ones nearest to the loadings (of all, a sum of squares gives back
  Q and T²); these also for scores of length one, as those of DSPLS.

And the models that take each response by itself, and the neighbours, for the
test rows: PCR with 1 to 6 components, from the singular vectors of Z and a
regression on the scores; MLR by the pseudo-inverse, on five channels and on
all of them, which outnumber the rows; LS-SVM from its bordered system
(Suykens & Vandewalle 1999), its leave-one-out residuals from the same system
without each row; and the weighted means of the four nearest rows. And the
detection limits of the first two, as of PLS2.

And the steps that learn from all responses, with H the projector onto the
centred references and E the centred spectra, each followed by a PLS2 of the
corrected spectra or the kept channels, whose predictions of the test rows show
what the step did to them:

- OSC (Wold et al. 1998): the first principal component score of E less its
  part in H, as X w by the pseudo-inverse; as Sjoblom et al. (1998) published
  it, the leading eigenvector of E'(I - H)E, where their iteration ends; and
  after Fearn (2000), the eigenvectors of E'E among the directions without
  covariance with any response;
- OPLS (Trygg & Wold 2002), and direct orthogonalisation (Andersson 1999), the
  leading eigenvectors of ((I - H)E)'(I - H)E;
- CovSel (Roger et al. 2011): the squared covariances of what a least-squares
  fit on the channels chosen so far leaves of the others;
- MC-UVE (Cai et al. 2008): mean and standard deviation of the coefficients of
  PLS2 models of drawn rows (the first of an argsort of uniform numbers, the
  stated substitute for MATLAB's randperm).

And with these steps: Cook's distances from fits without each row, step and
model both, the predictions of a cross-validation that fits both in each fold,
and the rows that Kennard & Stone (1969) and DUPLEX (Snee 1977) choose by the
distances between the references.

And two more of these steps:

- EISC (Pedersen et al. 2002): each spectrum by one least-squares fit of
  m = b x + polynomial - K h, whose K is the regression of the spectra corrected
  without it on the references;
- the selection by a PLS2 of the rows (FoldPLSSelector): VIP with the sum of
  squares of a component over all responses, the selectivity ratio of the
  projection on as many directions as the model has, and the length of the
  coefficients of a channel, each in standard deviations. And how often it takes
  a channel on given subsets of the rows.

And the models that learn all responses together another way than PLS2:

- kernel PLS (Rosipal & Trejo 2001) by the NIPALS iteration itself, run until the
  score stands still, with the leverages and studentized residuals of the
  projection on [1 T];
- locally weighted PLS (Kim et al. 2011): for each test row a PLS2 of the rows
  multiplied by the square root of their weights;
- SIMPLS (de Jong 1993): the direction of a component is the first left singular
  vector of X'Y less its part in the span of the loadings so far (a projector made
  anew each time), the weights are the directions orthonormalised in order. With
  the VIP, the selectivity ratios, the detection limits and Q and T² over the
  components, as of PLS2.

And the searches over PLS2 models: windows of eight channels (the last has two),
each cut from the spectra after a preprocessing that saw the whole of the training
rows, with 1 to 3 components in five folds, by the RMSE and by the R² of all
held-out rows, the mean over the responses; which windows go together best when
one is added or taken away at a time; the windows that such a search inside a
pipeline keeps; and a screen of four pipelines with 1 to 4 components, whose
statistics are means over the responses (R², slope and Syx of those whose
references differ), with the fold errors behind the limit of one standard error.
"""
import json
import pathlib
from types import SimpleNamespace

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
        ys = self.ys = Y.std(0, ddof=1) if scale else np.ones(Y.shape[1])
        Z = (X - self.xm) / self.xs
        self.total = (Z**2).sum(), (((Y - self.ym) / ys) ** 2).sum()
        E, F = Z.copy(), (Y - self.ym) / ys
        W, P, Q = [], [], []
        most = min(COMPONENTS, X.shape[1])
        for _ in range(most):
            w = np.linalg.svd(E.T @ F, full_matrices=False)[0][:, 0]
            t = E @ w
            p, q = E.T @ t / (t @ t), F.T @ t / (t @ t)
            E -= np.outer(t, p)
            W.append(w), P.append(p), Q.append(q)
        W, self.P, self.Q = np.array(W).T, np.array(P).T, np.array(Q).T * ys[:, None]
        self.W, self.explained = W, (self.Q / ys[:, None]) ** 2 * ((Z @ W @ np.linalg.inv(self.P.T @ W)) ** 2).sum(0)  # responses x components
        # Coefficients and rotations of each number of components by itself.
        self.R = [W[:, :a] @ np.linalg.inv(self.P[:, :a].T @ W[:, :a]) for a in range(1, most + 1)]
        self.B = [(R @ self.Q[:, : R.shape[1]].T) / self.xs[:, None] for R in self.R]
        self.S = np.cov(Z, rowvar=False)
        self.variances = (Z @ self.R[-1]).var(0, ddof=1)

    def path(self, X):
        return [(X - self.xm) @ B + self.ym for B in self.B]

    def statistics(self, X):
        Z = (X - self.xm) / self.xs
        T = Z @ self.R[-1]
        return (T**2 / self.variances).sum(1), (((Z - T @ self.P.T) * self.xs) ** 2).sum(1)

    def latents(self, X):
        T, L = self.scores(X), self.Q / self.ys[:, None]
        size = (T**2).sum(0)
        rows = {"xWeights": self.W, "xRotations": self.R[-1], "xLoadings": self.P, "yLoadings": L, "xScores": T}
        shares = {"explainedXVarianceRatio": size * (self.P**2).sum(0) / self.total[0], "explainedYVarianceRatio": size * (L**2).sum(0) / self.total[1]}
        return {name: M.ravel().tolist() for name, M in (rows | shares).items()}

    def scores(self, X):
        return (X - self.xm) / self.xs @ self.R[-1]

    def relations(self, X, Y, XC):
        """plsInnerRelations of the rows X, Y; XC: the calibration rows."""
        T, L, F = self.scores(X), self.Q / self.ys[:, None], (Y - self.ym) / self.ys
        # What a components leave: the responses less the prediction with a.
        left = [F] + [(Y - P) / self.ys for P in self.path(X)]
        length = np.sqrt((L**2).sum(0))
        unit = np.column_stack([left[a] @ (L[:, a] / length[a]) for a in range(COMPONENTS)])
        energy = np.column_stack([(E**2).sum(1) for E in left])
        out = {
            "t": T, "tDirect": T / np.linalg.norm(self.scores(XC), axis=0), "deflated": unit / length, "unit-direction": unit,
            "projection": np.linalg.lstsq(L, F.T, rcond=None)[0].T, "before": energy[:, :-1], "after": energy[:, 1:],
        }
        return {name: M.ravel().tolist() for name, M in out.items()}

    def influence(self, X, Y, XT, YT):
        n, p = len(X), COMPONENTS + 1
        D, DT = (np.column_stack([np.ones(len(A)), self.scores(A)]) for A in (X, XT))
        fit = lambda keep: np.linalg.lstsq(D[keep], Y[keep], rcond=None)[0]
        B = fit(slice(None))
        E = Y - D @ B
        s2 = (E**2).sum(0) / (n - p)
        cook = np.array([((D @ (B - fit(np.arange(n) != i))) ** 2).sum(0) / (p * s2) for i in range(n)])
        inverse = np.linalg.inv(D.T @ D)
        h, new = (np.einsum("ij,jk,ik->i", A, inverse, A) for A in (D, DT))
        own = E / np.sqrt(s2 * (1 - h)[:, None])
        out = {"cook": cook, "leverage": h, "newLeverage": new, "studentized": own, "newStudentized": (YT - DT @ B) / np.sqrt(s2 * (1 + new)[:, None]), "limit": np.percentile(own, 95)}
        return {name: np.ravel(M).tolist() for name, M in out.items()}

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


def limits(model, X, Y, count, k=3.3, vx=None, vy=None, cv=None, blank=None, test=None, legacy=False):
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
        vx = vx if vx is not None else (residuals(X) ** 2).sum() / ((n - 1 - count) * (p - count)) if blank is None else (residuals(blank) ** 2).mean()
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


def over_components(model, X, XT):
    """Q and T² of the test rows with 1, 2, ... components, the 95th percentile of the calibration rows, and both split over the channels with all."""
    Z, ZT = ((A - model.xm) / model.xs for A in (X, XT))
    out = {"components": list(range(1, COMPONENTS + 1)), "q": [], "t2": [], "qLimit": [], "t2Limit": []}
    for R in model.R:
        variances, P = (Z @ R).var(0, ddof=1), model.P[:, : R.shape[1]]
        (q, t2), (own_q, own_t2) = (((((A - A @ R @ P.T) * model.xs) ** 2).sum(1), ((A @ R) ** 2 / variances).sum(1)) for A in (ZT, Z))
        out["q"].append(q.tolist()), out["t2"].append(t2.tolist())
        out["qLimit"].append(float(np.percentile(own_q, 95))), out["t2Limit"].append(float(np.percentile(own_t2, 95)))
    flat = lambda M: np.ravel(M).tolist()

    def amplitudes(P):
        # The orthonormal rows nearest to P': (P'P)^-1/2 P'.
        values, vectors = np.linalg.eigh(P.T @ P)
        return flat(ZT @ R / np.sqrt(variances) @ (vectors / np.sqrt(values) @ vectors.T @ P.T))

    # (Which rows are nearest depends on how long the loadings are, and so on the length of the scores: 1 in DSPLS.)
    return {**out, "qAmplitude": flat((ZT - ZT @ R @ P.T) * model.xs), "t2Amplitude": amplitudes(P), "t2AmplitudeOfUnitScores": amplitudes(P * np.linalg.norm(Z @ R, axis=0))}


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


def bordered(K, KT, Y, ridge):
    """The LS-SVM system [0 1'; 1 K+ridge I][b; alpha] = [0; Y] as one: alpha, b, and the predictions by the rows KT."""
    n = len(K)
    H = np.block([[np.zeros((1, 1)), np.ones((1, n))], [np.ones((n, 1)), K + ridge * np.eye(n)]])
    solution = np.linalg.solve(H, np.vstack([np.zeros(Y.shape[1]), Y]))
    return solution[1:], solution[0], KT @ solution[1:] + solution[0]


def separate(X, Y, XT, YT):
    """The models that take each response by itself, and the neighbours, from their definitions."""
    flat = lambda M: np.ravel(M).tolist()
    out = {"pcr": [], "mlr": [], "lssvm": [], "knn": []}
    for intercept, scale in ((True, False), (True, True), (False, True)):
        # The components are right singular vectors of Z, the responses are regressed on the scores.
        m, ym = (X.mean(0), Y.mean(0)) if intercept else (np.zeros(X.shape[1]), np.zeros(Y.shape[1]))
        s = X.std(0, ddof=1) if scale else np.ones(X.shape[1])
        Z, ZT = (X - m) / s, (XT - m) / s
        _, sizes, Vt = np.linalg.svd(Z, full_matrices=False)
        values, V = sizes**2, Vt[:COMPONENTS].T
        T = Z @ V
        paths = [np.linalg.lstsq(T[:, :a], Y - ym, rcond=None)[0] for a in range(1, COMPONENTS + 1)]
        B = V @ paths[-1] / s[:, None]
        counts = range(1, COMPONENTS + 1)
        model = SimpleNamespace(xm=m, ym=ym, xs=s, P=V, R=[V[:, :a] for a in counts], B=[V[:, :a] @ Q / s[:, None] for a, Q in zip(counts, paths)])
        out["pcr"].append({
            **({"detection": detection(model, X, Y, XT, YT)} if intercept else {}),
            "fitIntercept": intercept, "scale": scale, "path": [flat(ZT @ V[:, : len(Q)] @ Q + ym) for Q in paths],
            "coefficients": flat(B.T), "intercept": flat(ym - m @ B), "explainedVarianceRatio": flat(values[:COMPONENTS] / values.sum()),
        })
    for channels, intercept, scale in (([2, 9, 17, 24, 30], True, False), ([2, 9, 17, 24, 30], False, True), (list(range(X.shape[1])), True, False)):
        # Least squares, of least length where the channels outnumber the rows.
        few, fewT = X[:, channels], XT[:, channels]
        m, ym = (few.mean(0), Y.mean(0)) if intercept else (np.zeros(len(channels)), np.zeros(Y.shape[1]))
        s = few.std(0, ddof=1) if scale else np.ones(len(channels))
        B = np.linalg.pinv((few - m) / s) @ (Y - ym) / s[:, None]
        rank = int(np.linalg.matrix_rank(few - m))
        # (The scores of its detection limits are the spectra, so the noise must be given.)
        model = SimpleNamespace(xm=m, ym=ym, xs=s, P=np.eye(len(m)), R=[np.eye(len(m))], B=[B])
        given = {"spectralVariance": 1e-4, "responseVariance": [0.04, 1e-6, 900.0]}
        out["mlr"].append({**({"detection": [{"name": "given variances", "components": 1, "options": given, "expect": {**limits(model, few, Y, 1, vx=1e-4, vy=np.array(given["responseVariance"])), "geometryRank": rank}}]} if intercept and rank == len(m) else {}), "channels": channels, "fitIntercept": intercept, "scale": scale, "rank": rank, "coefficients": flat(B.T), "intercept": flat(ym - m @ B), "predictions": flat((fewT - m) @ B + ym)})
    m, s = X.mean(0), X.std(0, ddof=1)
    apart = lambda A, B: np.sqrt(((A[:, None] - B[None]) ** 2).sum(2))
    for kernel, gamma, width, scale in (("rbf", 10, "auto", True), ("rbf", 3, 1.1, False), ("polynomial", 2, 6, True), ("linear", 50, "auto", True)):
        Z, ZT = ((X - m) / s, (XT - m) / s) if scale else (X, XT)
        # "auto": the median distance between two rows over the square root of 2.
        size = float(np.median(apart(Z, Z)[np.triu_indices(len(Z), 1)]) / np.sqrt(2)) if width == "auto" else width
        k = {"rbf": lambda A, B: np.exp(-apart(A, B) ** 2 / (2 * size**2)), "polynomial": lambda A, B: (A @ B.T / size**2 + 1) ** 2, "linear": lambda A, B: A @ B.T}[kernel]
        K, KT = k(Z, Z), k(ZT, Z)
        alpha, bias, predicted = bordered(K, KT, Y, 1 / gamma)
        # The residual of a row from the model that never saw it (its scaling did).
        left = []
        for i in range(len(Z)):
            keep = np.arange(len(Z)) != i
            left.append(Y[i] - bordered(K[np.ix_(keep, keep)], K[i : i + 1, keep], Y[keep], 1 / gamma)[2][0])
        case = {"kernel": kernel, "gamma": gamma, "kernelScale": width, "scale": scale, "degree": 2, "fittedKernelScale": None if kernel == "linear" else size, "alpha": flat(alpha), "bias": flat(bias), "predictions": flat(predicted), "looResiduals": flat(left)}
        if kernel == "linear":
            # The same model as a ridge regression with a free intercept, which needs no alpha.
            C = Z - Z.mean(0)
            B = np.linalg.solve(C.T @ C + np.eye(C.shape[1]) / gamma, C.T @ (Y - Y.mean(0))) / s[:, None]
            case["coefficients"] = flat(B.T)
        out["lssvm"].append(case)
    for distance, weight, scale in (("euclidean", "equal", False), ("euclidean", "inverse", True), ("cosine", "squaredinverse", False)):
        Z, ZT = (X / s, XT / s) if scale else (X, XT)
        unit = lambda A: A / np.linalg.norm(A, axis=1, keepdims=True)
        D = 1 - unit(ZT) @ unit(Z).T if distance == "cosine" else apart(ZT, Z)
        near = np.argsort(D, axis=1, kind="stable")[:, :4]
        W = {"equal": np.ones_like, "inverse": np.reciprocal, "squaredinverse": lambda d: d**-2.0}[weight](np.take_along_axis(D, near, 1))
        out["knn"].append({"distance": distance, "distanceWeight": weight, "scale": scale, "neighbors": 4, "nearest": near.tolist(), "predictions": flat((W[:, :, None] * Y[near]).sum(1) / W.sum(1)[:, None])})
    return out


def projector(Y):
    Q = np.linalg.qr(Y - Y.mean(0))[0]
    return Q @ Q.T


def leading(M):
    """The eigenvectors of a symmetric matrix, that of the largest eigenvalue first."""
    return np.linalg.eigh(M)[1][:, ::-1]


def orthogonal(kind, X, Y, count):
    """The filter `kind` as a function of rows, and the directions it removes (channels x count)."""
    mean = X.mean(0)
    E = X - mean
    left = np.eye(len(X)) - projector(Y)
    if kind == "do":
        V = leading((left @ E).T @ (left @ E))[:, :count]
        return lambda Z: Z - (Z - mean) @ V @ V.T, V
    if kind == "fearn":
        free = np.linalg.svd((E.T @ (Y - Y.mean(0))).T)[2][Y.shape[1] :].T  # no covariance with any response
        V = free @ leading(free.T @ E.T @ E @ free)[:, :count]
    removed = []
    for k in range(count):
        if kind == "wold":
            t = E @ np.linalg.svd(E)[2][0]
            w = np.linalg.pinv(E, rcond=1e-11) @ (left @ t)
        elif kind == "sjoblom":
            w = leading(E.T @ left @ E)[:, 0]
        elif kind == "fearn":
            w = V[:, k]
        else:
            u = np.linalg.svd(E.T @ (Y - Y.mean(0)))[0][:, 0]
            p = np.linalg.pinv((E @ u)[:, None])[0] @ E
            w = p - (u @ p) * u
        w = w / np.linalg.norm(w)
        p = np.linalg.pinv((E @ w)[:, None])[0] @ E
        E = E - np.outer(E @ w, p)
        removed.append((w, p))

    def apply(Z):
        Z = Z - mean
        for w, p in removed:
            Z = Z - np.outer(Z @ w, p)
        return Z + mean

    return apply, np.array([w for w, _ in removed]).T


def covsel(X, Y, count, weights=(1, 1, 1), scale=True):
    E, F = X - X.mean(0), Y - Y.mean(0)
    size = Y.std(0, ddof=1) if scale else np.ones(Y.shape[1])
    F = F / size * np.sqrt(weights)
    order, shares = [], []
    for _ in range(count):
        left = E - E[:, order] @ np.linalg.lstsq(E[:, order], E, rcond=None)[0] if order else E
        covariance = (left.T @ F / (len(X) - 1)) ** 2
        order.append(int(covariance.sum(1).argmax()))
        shares.append(covariance[order[-1]])
    return order, np.ravel(shares).tolist(), size.tolist()


def mcuve(X, Y, resamples, fraction, seed, top):
    rng = np.random.RandomState(seed)
    n = len(X)
    B = []
    for _ in range(resamples):
        rows = np.sort(np.argsort(rng.random_sample(n), kind="stable")[: int(n * fraction + 0.5)])
        B.append(PLS2(X[rows], Y[rows], False).B[1].T)
    mean, sd = np.mean(B, 0), np.std(B, 0, ddof=1)
    scores = np.abs(mean) / sd
    return {"mean": mean.ravel().tolist(), "sd": sd.ravel().tolist(), "scores": scores.ravel().tolist(), "kept": np.sort(np.argsort(-scores.max(0), kind="stable")[:top]).tolist()}


def cook_of_refits(step, X, Y, components):
    """Cook's distances of a PLS2 behind `step`, a function that is fitted on rows and gives what it makes of others."""
    def predicted(keep):
        f = step(X[keep], Y[keep])
        return PLS2(f(X[keep]), Y[keep], False).path(f(X))[components - 1]
    n, p = len(X), components + 1
    P = predicted(np.arange(n))
    s2 = ((Y - P) ** 2).sum(0) / (n - p)
    return np.ravel([((P - predicted(np.arange(n) != i)) ** 2).sum(0) / (p * s2) for i in range(n)]).tolist()


def covers(Y, count, scale, duplex):
    """The rows by Kennard-Stone or DUPLEX, in the order they are picked."""
    Z = (Y - Y.mean(0)) / (Y.std(0, ddof=1) if scale else 1)
    D = np.linalg.norm(Z[:, None] - Z[None], axis=2)
    free = list(range(len(Y)))
    sets = [[], []] if duplex else [[]]
    sizes = [count, len(Y) - count]
    for own in sets:
        _, i, j = max((D[i, j], i, j) for i in free for j in free)
        own += sorted((i, j))
        free = [k for k in free if k not in own]
    while len(sets[0]) < count or (duplex and free):
        for own, size in zip(sets, sizes):
            if len(own) < size:
                own.append(max(free, key=lambda k: D[k, own].min()))
                free.remove(own[-1])
    return sets[0]


def eisc(X, Y, order, middle):
    """EISC fitted on X, Y: the constituent spectra, and what it makes of rows with the numbers of each row."""
    m = np.median(X, 0) if middle == "median" else X.mean(0)
    P = np.linspace(-1, 1, X.shape[1])[:, None] ** np.arange(order + 1)

    def corrected(Z, K):
        c = np.array([np.linalg.lstsq(np.column_stack([z, P, -K.T]), m, rcond=None)[0] for z in Z])
        return c[:, :1] * Z + c[:, 1 : order + 2] @ P.T, c

    Z = corrected(X, np.empty((0, X.shape[1])))[0]
    K = np.linalg.lstsq(Y - Y.mean(0), Z - Z.mean(0), rcond=None)[0]
    return K, lambda R: corrected(R, K)


def channel_scores(X, Y, method, count, scale):
    """FoldPLSSelector's score of each channel."""
    model = PLS2(X, Y, scale)
    B, E = model.B[count - 1], X - X.mean(0)
    if method == "vip":
        share = (model.scores(X)[:, :count] ** 2).sum(0) * ((model.Q / model.ys[:, None])[:, :count] ** 2).sum(0)
        return np.sqrt(X.shape[1] * model.W[:, :count] ** 2 @ share / share.sum())
    if method == "sr":
        U = np.linalg.svd(E @ B, full_matrices=False)[0][:, : min(count, Y.shape[1])]
        explained, total = ((U.T @ E) ** 2).sum(0), (E**2).sum(0)
        return explained / (total - explained)
    return np.linalg.norm(B * X.std(0, ddof=1)[:, None] / Y.std(0, ddof=1), axis=1)


def best(score, count):
    return np.sort(np.argsort(-score, kind="stable")[:count])


def more_steps(X, Y, XT):
    flat = lambda M: np.ravel(M).tolist()
    after = lambda Z, ZT: flat(PLS2(Z, Y, False).path(ZT)[2])
    out = {"eisc": [], "foldPLS": []}
    for order, middle in ((2, "mean"), (1, "median")):
        K, apply = eisc(X, Y, order, middle)
        Z, numbers = apply(XT)
        out["eisc"].append({"order": order, "method": middle, "constituents": flat(K), "corrected": flat(Z), "multiplicative": flat(numbers[:, 0]), "polynomial": flat(numbers[:, 1 : order + 2]), "constituent": flat(numbers[:, order + 2 :]), "predictions": after(apply(X)[0], Z)})
    for method, count, scale, top in (("vip", 2, False, None), ("vip", 3, True, 9), ("sr", 4, False, 9), ("sr", 2, True, 9), ("coefficient", 3, False, 9), ("coefficient", 2, True, 9)):
        score = channel_scores(X, Y, method, count, scale)
        kept = np.flatnonzero(score > 1) if top is None else best(score, top)
        out["foldPLS"].append({"method": method, "components": count, "scale": scale, "topK": top, "scores": flat(score), "kept": kept.tolist(), "predictions": after(X[:, kept], XT[:, kept])})
    rng = np.random.default_rng(5)
    subsets = [np.sort(rng.permutation(len(X))[:18]) for _ in range(8)]
    chosen = np.array([np.isin(np.arange(X.shape[1]), best(channel_scores(X[rows], Y[rows], "vip", 2, False), 9)) for rows in subsets])
    out["stability"] = {"numComponents": 2, "topK": 9, "resamples": [rows.tolist() for rows in subsets], "frequency": flat(chosen.mean(0))}
    return out


def kernel_pls(X, Y, XT, YT, kernel, width, scale, count):
    m, s = X.mean(0), X.std(0, ddof=1) if scale else np.ones(X.shape[1])
    Z, ZT = (X - m) / s, (XT - m) / s
    apart = lambda A, B: np.sqrt(((A[:, None] - B[None]) ** 2).sum(2))
    if kernel == "linear":
        size = 1.0
    elif width != "auto":
        size = width
    elif kernel == "rbf":
        size = float(np.median(apart(Z, Z)[np.triu_indices(len(Z), 1)]) / np.sqrt(2))
    else:
        size = float(np.sqrt((Z**2).sum(1).mean()))
    k = {"rbf": lambda A, B: np.exp(-apart(A, B) ** 2 / (2 * size**2)), "polynomial": lambda A, B: (A @ B.T / size**2 + 1) ** 2, "linear": lambda A, B: A @ B.T}[kernel]
    n = len(Z)
    H = np.eye(n) - 1 / n
    K = H @ k(Z, Z) @ H
    KT = (k(ZT, Z) - k(Z, Z).mean(0)) @ H
    F = Y - Y.mean(0)
    left, G = K.copy(), F.copy()
    T, U = [], []
    for _ in range(count):
        u = G[:, (G**2).sum(0).argmax()]
        t = np.zeros(n)
        for _ in range(200000):
            before, t = t, left @ (u / np.linalg.norm(u))
            t = t / np.linalg.norm(t)
            u = G @ (G.T @ t)
            if np.abs(t - before).max() < 1e-15:
                break
        D = np.eye(n) - np.outer(t, t)
        T.append(t), U.append(u)
        left, G = D @ left @ D, D @ G
    T, U = np.array(T).T, np.array(U).T
    R = U @ np.linalg.inv(T.T @ K @ U)
    dual = R @ T.T @ F
    fitted, predicted = K @ dual + Y.mean(0), KT @ dual + Y.mean(0)
    Q = np.linalg.qr(np.column_stack([np.ones(n), T]))[0]
    h, hT = (Q**2).sum(1), 1 / n + ((KT @ R) ** 2).sum(1)
    s2 = ((Y - fitted) ** 2).sum(0) / (n - count - 1)
    flat = lambda M: np.ravel(M).tolist()
    return {
        "kernel": kernel, "kernelScale": width, "scale": scale, "components": count, "fittedKernelScale": size, "xScores": flat(T), "dualCoefficients": flat(dual.T), "newScores": flat(KT @ R), "predictions": flat(predicted),
        "leverage": flat(np.concatenate([h, hT])), "studentized": flat(np.vstack([(Y - fitted) / np.sqrt(s2 * (1 - h)[:, None]), (YT - predicted) / np.sqrt(s2 * (1 + hT)[:, None])])),
    }


def local_pls(X, Y, XT, count, neighbors, phi, space, distance, of_space, scale):
    m, s = X.mean(0), X.std(0, ddof=1) if scale else np.ones(X.shape[1])
    Z, ZT = (X - m) / s, (XT - m) / s
    if space == "scores":
        model = PLS2(X, Y, scale)
        A, B = model.scores(X)[:, :of_space], model.scores(XT)[:, :of_space]
    else:
        A, B = Z, ZT
    M = np.linalg.inv(np.cov(A, rowvar=False)) if distance == "mahalanobis" else np.eye(A.shape[1])
    near, weights, P = [], [], []
    for b, z in zip(B, ZT):
        d = np.sqrt(np.einsum("ij,jk,ik->i", A - b, M, A - b))
        rows = np.argsort(d, kind="stable")[: neighbors or len(X)]
        d = d[rows]
        w = np.exp(-(d - d.min()) / (d.std(ddof=1) * phi)) if phi else np.ones(len(d))
        root = np.sqrt(w)[:, None]
        xm, ym = w @ Z[rows] / w.sum(), w @ Y[rows] / w.sum()
        E, F = root * (Z[rows] - xm), root * (Y[rows] - ym)
        W, L, Q = [], [], []
        for _ in range(count):
            v = np.linalg.svd(E.T @ F, full_matrices=False)[0][:, 0]
            t = E @ v
            W.append(v), L.append(E.T @ t / (t @ t)), Q.append(F.T @ t / (t @ t))
            E = E - np.outer(t, L[-1])
        W, L, Q = np.array(W).T, np.array(L).T, np.array(Q).T
        near.append(rows.tolist()), weights.append(w), P.append((z - xm) @ W @ np.linalg.inv(L.T @ W) @ Q.T + ym)
    flat = lambda M: np.ravel(M).tolist()
    return {"components": count, "numNeighbors": neighbors, "localization": phi, "distanceSpace": space, "distance": distance, "numGlobalComponents": of_space, "scale": scale, "neighbors": near, "weights": flat(weights), "predictions": flat(P)}


def simpls(X, Y, XT, YT, scale):
    m, ym = X.mean(0), Y.mean(0)
    s, ys = (X.std(0, ddof=1), Y.std(0, ddof=1)) if scale else (np.ones(X.shape[1]), np.ones(Y.shape[1]))
    Z, F = (X - m) / s, (Y - ym) / ys
    R, P, Q, T = (np.empty((size, 0)) for size in (X.shape[1], X.shape[1], Y.shape[1], len(X)))
    path = []
    for _ in range(COMPONENTS):
        free = np.eye(len(m)) - P @ np.linalg.pinv(P)
        r = np.linalg.svd(free @ Z.T @ F, full_matrices=False)[0][:, 0]
        r = r / np.linalg.norm(Z @ r)
        t = Z @ r
        R, P, Q, T = (np.column_stack([M, v]) for M, v in ((R, r), (P, Z.T @ t), (Q, F.T @ t), (T, t)))
        path.append((XT - m) / s @ R @ Q.T * ys + ym)
    W, upper = np.linalg.qr(R)
    W = W * np.sign(np.diag(upper))
    flat = lambda M: np.ravel(M).tolist()
    latents = {"xWeights": W, "xRotations": R, "xLoadings": P, "yLoadings": Q, "xScores": T, "explainedXVarianceRatio": (P**2).sum(0) / (Z**2).sum(), "explainedYVarianceRatio": (Q**2).sum(0) / (F**2).sum()}
    other = PLS2(X, Y, scale).path(XT)
    counts = range(1, COMPONENTS + 1)
    model = SimpleNamespace(xm=m, ym=ym, xs=s, P=P, W=W, explained=Q**2, R=[R[:, :a] for a in counts], B=[(R[:, :a] @ Q[:, :a].T * ys) / s[:, None] for a in counts])
    return {"scale": scale, "path": [flat(M) for M in path], "coefficients": flat((R @ Q.T / s[:, None] * ys).T), "latents": {name: flat(M) for name, M in latents.items()}, "fromPLS2": [float(np.abs((a - b) / Y.std(0)).max()) for a, b in zip(path, other)],
            "importance": [importance(model, X, count) for count in (1, 2, 3, COMPONENTS)], "detection": detection(model, X, Y, XT, YT), "overComponents": over_components(model, X, XT)}


def joint(X, Y, XT, YT):
    return {
        "kernelPls": [kernel_pls(X, Y, XT, YT, *of) for of in (("rbf", "auto", False, 4), ("rbf", 9.0, True, 3), ("polynomial", "auto", True, 3), ("linear", "auto", True, 5))],
        "locallyWeightedPls": [local_pls(X, Y, XT, *of) for of in ((3, None, 1, "scores", "euclidean", 3, False), (2, 12, 0.5, "x", "euclidean", None, True), (2, 15, None, "scores", "mahalanobis", 4, False))],
        "simpls": [simpls(X, Y, XT, YT, scale) for scale in (False, True)],
    }


def learning_steps(X, Y, XT):
    flat = lambda M: np.ravel(M).tolist()
    after = lambda f, count=3: flat(PLS2(f(X), Y, False).path(f(XT))[count - 1])
    filters = []
    for kind, count in (("wold", 2), ("sjoblom", 2), ("fearn", 2), ("opls", 2), ("do", 2)):
        f, W = orthogonal(kind, X, Y, count)
        filters.append({"kind": kind, "numComponents": count, "weights": flat(W), "removed": float(1 - ((f(X) - X.mean(0)) ** 2).sum() / ((X - X.mean(0)) ** 2).sum()), "predictions": after(f)})
    selections = []
    for options in ({}, {"weights": (1, 0, 3)}, {"scale": False}):
        order, shares, size = covsel(X, Y, 5, **options)
        selections.append({"topK": 5, "responseWeights": options.get("weights"), "scaleResponses": options.get("scale", True), "order": order, "contributions": shares, "responseScale": size, "predictions": after(lambda Z: Z[:, sorted(order)])})
    uve = mcuve(X, Y, 30, 0.75, 11, 12)
    kept = uve["kept"]
    direct = lambda x, y: orthogonal("do", x, y, 1)[0]

    def chosen(x, y):
        order = sorted(covsel(x, y, 5)[0])
        return lambda Z: Z[:, order]

    folds = np.arange(len(X)) % 5
    held = {}
    for name, step in (("directOrthogonalization", direct), ("covSelSelector", chosen)):
        P = np.empty_like(Y)
        for k in range(5):
            f = step(X[folds != k], Y[folds != k])
            P[folds == k] = PLS2(f(X[folds != k]), Y[folds != k], False).path(f(X[folds == k]))[2]
        held[name] = flat(P)
    return {
        "components": 3,
        "filters": filters,
        "covSel": selections,
        "mcuve": {"numResamples": 30, "sampleFraction": 0.75, "seed": 11, "topK": 12, "numComponents": 2, **uve, "predictions": after(lambda Z: Z[:, kept])},
        "cook": {"directOrthogonalization": cook_of_refits(direct, X, Y, 3), "covSelSelector": cook_of_refits(chosen, X, Y, 3)},
        "heldOut": held,
        "samples": [{"count": 8, "scale": scale, "method": method, "order": covers(Y, 8, scale, method == "duplex")} for scale in (False, True) for method in ("kennard-stone", "duplex")],
    }


class SIMPLS:
    """De Jong's SIMPLS as simpls() above has it, for the searches: each direction free of the loadings before it."""

    def __init__(self, X, Y, scale):
        self.xm, self.ym, Z, F = X.mean(0), Y.mean(0), X - X.mean(0), Y - Y.mean(0)
        assert not scale
        R, P, Q, self.B = [], np.empty((X.shape[1], 0)), [], []
        for _ in range(min(COMPONENTS, X.shape[1])):
            r = np.linalg.svd((np.eye(X.shape[1]) - P @ np.linalg.pinv(P)) @ Z.T @ F, full_matrices=False)[0][:, 0]
            r = r / np.linalg.norm(Z @ r)
            P = np.column_stack([P, Z.T @ (Z @ r)])
            R.append(r), Q.append(F.T @ (Z @ r))
            self.B.append(np.array(R).T @ np.array(Q))

    def path(self, X):
        return [(X - self.xm) @ B + self.ym for B in self.B]


def windows_of(X, width):
    return [list(range(start, min(start + width, X.shape[1]))) for start in range(0, X.shape[1], width)]


def pooled_path(X, Y, channels, count, before=None, pls=PLS2):
    """Held-out predictions in five venetian folds, 1 to count components, of these channels of the spectra after `before` (fitted on the training rows)."""
    folds = np.arange(len(X)) % 5
    out = np.empty((count, *Y.shape))
    for k in range(5):
        train, test = folds != k, folds == k
        apply = before(X[train]) if before else lambda Z: Z
        out[:, test] = pls(apply(X[train])[:, channels], Y[train], False).path(apply(X[test])[:, channels])[:count]
    return out


def windows(X, Y, metric, pls=PLS2):
    """The scores of every window, preprocessing and count; the best; and the combinations of windows."""
    ones, better = np.ones(len(X)), (min if metric == "rmse" else max)
    cut = windows_of(X, 8)
    of = lambda channels, before: [mean_of_responses(metric)(Y, P, ones) for P in pooled_path(X, Y, channels, min(3, len(channels)), before, pls)]
    table = [[of(channels, before) for before in (None, scaler)] for channels in cut]
    every = [(score, w, r, a + 1) for w, rows in enumerate(table) for r, row in enumerate(rows) for a, score in enumerate(row)]
    top = better(every, key=lambda row: row[0])
    known = {}

    def subset(chosen):
        chosen = tuple(sorted(chosen))
        if chosen not in known:
            known[chosen] = better(of([j for w in chosen for j in cut[w]], None))
        return known[chosen]

    def forward(most):
        chosen, last = [], None
        while len(chosen) < most:
            step = better(((subset([*chosen, w]), sorted([*chosen, w])) for w in range(len(cut)) if w not in chosen), key=lambda row: row[0])
            if last is not None and better(step[0], last) == last:
                break
            last, chosen = step
        return {"windows": chosen, "score": last}

    def backward(most):
        chosen = list(range(len(cut)))
        seen = [(subset(chosen), chosen)]
        while len(chosen) > 1:
            score, chosen = better(((subset([v for v in chosen if v != w]), [v for v in chosen if v != w]) for w in chosen), key=lambda row: row[0])
            seen.append((score, chosen))
        # (every combination that was tried counts, not only those the path went through)
        score, chosen = better(((score, list(of)) for of, score in known.items() if len(of) <= most), key=lambda row: row[0])
        return {"windows": chosen, "score": score}

    out = {"scores": table, "best": {"score": top[0], "window": top[1], "recipe": top[2], "components": top[3]}, "forward": forward(3)}
    known.clear()
    return {**out, "backward": backward(3)}


def line_of(y, p):
    """Slope and residual standard deviation of the predictions on the references."""
    slope, at = np.polyfit(y, p, 1)
    return slope, np.sqrt(((p - at - slope * y) ** 2).sum() / (len(y) - 2))


def screened(X, Y, weights, pls=PLS2):
    """Four pipelines with 1 to 4 components: the statistics of all rows and of those held out."""
    folds, rows = np.arange(len(X)) % 5, []
    w = np.ones(len(X)) if weights is None else weights
    differs = np.ptp(Y, axis=0) > 0
    for scale in (None, scaler):
        for Z in (X, snv(X)):
            calibration = pls(scale(Z)(Z) if scale else Z, Y, False).path(scale(Z)(Z) if scale else Z)
            for a, P in enumerate(pooled_path(Z, Y, list(range(Z.shape[1])), 4, scale, pls)):
                E = P - Y
                rmsec, rmsecv = METRICS["rmse"](Y, calibration[a], w).mean(), METRICS["rmse"](Y, P, w).mean()
                row = {"components": a + 1, "rmsec": rmsec, "rmsecv": rmsecv, "ratio": rmsecv / rmsec, "biasCV": (w @ E / w.sum()).mean(), "r2Cal": r2(Y, calibration[a], w)[differs].mean(), "r2CV": r2(Y, P, w)[differs].mean()}
                if weights is None:
                    lines = np.array([line_of(Y[:, k], P[:, k]) for k in np.flatnonzero(differs)])
                    row |= {"sepCV": E.std(0, ddof=1).mean(), "slopeCV": lines[:, 0].mean(), "syxCV": lines[:, 1].mean()}
                row["foldRmse"] = [float(METRICS["rmse"](Y[folds == k], P[folds == k], w[folds == k]).mean()) for k in range(5)]
                rows.append({name: v if isinstance(v, (int, list)) else float(v) for name, v in row.items()})
    lowest = min(rows, key=lambda row: row["rmsecv"])
    return {"models": rows, "standardError": float(np.std(lowest["foldRmse"], ddof=1) / np.sqrt(5))}


def searches(X, Y, XT):
    known = windows(X, Y, "rmse")
    kept = [j for w in known["forward"]["windows"] for j in windows_of(X, 8)[w]]
    other = windows(X, Y, "rmse", SIMPLS)
    constant = Y.copy()
    constant[:, 1] = 0.02
    weights = np.arange(len(X)) % 4 + 0.5
    return {
        "windows": {"rmse": known, "r2": windows(X, Y, "r2")},
        "selector": {"kept": kept, "predictions": PLS2(X[:, kept], Y, False).path(XT[:, kept])[1].ravel().tolist()},
        "weights": weights.tolist(),
        "screens": {"plain": screened(X, Y, None), "weighted": screened(X, Y, weights), "constant": screened(X, constant, None)},
        "simpls": {"windows": other, "screen": screened(X, Y, None, SIMPLS)},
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
            "latents": model.latents(Z),
            "relations": model.relations(ZT, YT, Z),
            "influence": model.influence(Z, Y, ZT, YT),
        }
        if before is None:
            rows = sorted({row for row, _ in gaps})
            case["gapped"] = {
                method: [np.array([model.gapped(holes[row], method)[a] for row in rows]).ravel().tolist() for a in range(COMPONENTS)]
                for method in ("pmp", "tsr")
            }
        case["importance"] = [importance(model, Z, count) for count in (1, 2, 3, COMPONENTS)]
        case["detection"] = detection(model, Z, Y, ZT, YT)
        case["overComponents"] = over_components(model, Z, ZT)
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
        "separate": separate(X, Y, XT, YT),
        "steps": learning_steps(X, Y, XT),
        "moreSteps": more_steps(X, Y, XT),
        "joint": joint(X, Y, XT, YT),
        "searches": searches(X, Y, XT),
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"wrote {OUT.name}: {len(cases)} models of {len(NAMES)} responses, {len(gaps)} gaps; a scaler of the complete rows alone would give predictions other by {other:.1e}")


if __name__ == "__main__":
    main()

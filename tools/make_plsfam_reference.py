#!/usr/bin/env python3
"""Independent NumPy reference for the PLS-family completion: slope/bias
correction, FoldPLSSelector, interval PLS (one window and combinations),
IntervalPLSSelector and intervalSteps, on beer.

    python3 -I tools/make_plsfam_reference.py

Writes crates/patworks-core/tests/fixtures/plsfam_reference.json, read by
crates/patworks-core/tests/plsfam_reference.rs and tools/check_plsfam.mjs.
Nothing here shares code with the Rust port; it is written from the
definitions (papers cited) and from the semantics of the PATworks .m files
(which candidate wins a tie, how windows are cut, the order of a forward
search), not from the Rust:

  data   web/data/beer.json: 40 calibration and 20 test rows, 926 variables.
  SNV    (x - mean(x)) / std(x) per row, population standard deviation.
  MSC    per training fold: reference = mean of the training rows; each row
         x = a + b ref by numpy.linalg.lstsq, corrected to (x - a) / b.
  PLS1   NIPALS deflating X and y (Wold et al. 2001), coefficients
         B = W (P'W)^-1 q per component count, mean-centred (optionally
         autoscaled, n - 1); a different algorithm from the port's IKPLS.
  folds  venetian: row i in fold i mod K.
  CV     per fold the deepest feasible model, every count from it; pooled
         RMSE (sqrt of the mean squared out-of-fold error over all rows),
         pooled R² (1 - SS_res/SS_tot about the mean), mean-fold: the mean of
         the fold scores. The best candidate is the first, in (window,
         recipe, count) order, with a strictly better score.
  windows start 0, step, 2 step, ...; each width long, the last shorter;
         physical ranges by the axis values inside [low, high].
  multi  forward (best single window, then add one window at a time while
         the score improves by more than 1e-12; ties within the tolerance go
         to fewer windows), backward (all windows, remove one at a time down
         to MinIntervals, then the best permitted combination), exhaustive
         (every combination of 1..MaxIntervals windows in nchoosek order).
  VIP    Wold, Johansson & Cocchi (1993) from the NIPALS weights and the
         y variance each component explains.
  SR     Rajalahti et al. (2009): target projection of the column-centred X
         on the regression vector; explained over residual sum of squares
         (the residual formed explicitly).
  coefficient |b_j| sd(x_j) / sd(y), sample standard deviations.
  bias   least squares: numpy.polyfit(reference, prediction, 1); bias only:
         mean(prediction - reference); robust: Tukey bisquare IRLS (c =
         4.685, scale MAD/0.6745 about the median of the residuals) from the
         least-squares line, written from Holland & Welsch (1977) with
         BiasCorrectedRegressor.m's stopping rule; corrected = (raw - a) / b.
"""
import itertools
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
EPS = np.finfo(float).eps


def snv(A):
    return (A - A.mean(axis=1, keepdims=True)) / A.std(axis=1, keepdims=True)


def msc_fit(train):
    ref = train.mean(axis=0)
    design = np.column_stack([np.ones_like(ref), ref])

    def apply(A):
        coef = np.linalg.lstsq(design, A.T, rcond=None)[0]
        return (A - coef[0][:, None]) / coef[1][:, None]

    return apply


class NipalsPLS1:
    """PLS1 by NIPALS, deflating X and y; per-count coefficients."""

    def __init__(self, X, y, A, scale=False):
        self.xm = X.mean(axis=0)
        self.ym = y.mean()
        self.xs = np.ones(X.shape[1])
        self.ys = 1.0
        if scale:
            self.xs = X.std(axis=0, ddof=1)
            self.xs[self.xs <= EPS] = 1.0
            ys = y.std(ddof=1)
            self.ys = ys if ys > EPS else 1.0
        E = (X - self.xm) / self.xs
        f = (y - self.ym) / self.ys
        W, P, T, q = [], [], [], []
        for _ in range(A):
            w = E.T @ f
            w = w / np.linalg.norm(w)
            t = E @ w
            tt = t @ t
            p = E.T @ t / tt
            qa = f @ t / tt
            E = E - np.outer(t, p)
            f = f - qa * t
            W.append(w), P.append(p), T.append(t), q.append(qa)
        self.W, self.P, self.T, self.q = (np.array(W).T, np.array(P).T, np.array(T).T, np.array(q))
        self.coefs = []
        for a in range(1, A + 1):
            Wa, Pa = self.W[:, :a], self.P[:, :a]
            b = Wa @ np.linalg.solve(Pa.T @ Wa, self.q[:a])
            coef = b / self.xs * self.ys
            self.coefs.append((coef, self.ym - self.xm @ coef))

    def predict(self, X, a):
        coef, b0 = self.coefs[a - 1]
        return X @ coef + b0

    def vip(self):
        ssy = self.q ** 2 * (self.T ** 2).sum(axis=0)
        p = self.W.shape[0]
        return np.sqrt(p * (self.W ** 2 @ ssy) / ssy.sum())

    def selectivity_ratio(self, X):
        b = self.coefs[-1][0]
        Xc = X - X.mean(axis=0)
        t = Xc @ b / np.linalg.norm(b)
        p = Xc.T @ t / (t @ t)
        explained = (t @ t) * p ** 2
        residual = ((Xc - np.outer(t, p)) ** 2).sum(axis=0)
        return explained / residual


def splits_of(folds):
    folds = np.asarray(folds)
    return [(np.flatnonzero(folds != v), np.flatnonzero(folds == v)) for v in np.unique(folds)]


def rmse(t, p):
    return float(np.sqrt(np.mean((np.asarray(p) - np.asarray(t)) ** 2)))


def r2(t, p):
    t, p = np.asarray(t), np.asarray(p)
    if len(t) < 2:
        return float("nan")
    return float(1 - ((t - p) ** 2).sum() / ((t - t.mean()) ** 2).sum())


METRIC = {"rmse": (rmse, "minimize"), "r2": (r2, "maximize")}


def prepare(X, splits, recipe):
    """Per fold the transformed training and test rows of the full spectrum."""
    out = []
    for train, test in splits:
        if recipe == "none":
            out.append((X[train], X[test]))
        elif recipe == "snv":
            out.append((snv(X[train]), snv(X[test])))
        elif recipe == "msc":
            apply = msc_fit(X[train])
            out.append((apply(X[train]), apply(X[test])))
        else:
            raise ValueError(recipe)
    return out


def path_cv(prepared, y, splits, features, components, scale=False, scoring="rmse", aggregation="pooled"):
    """Per count: (selection score, pooled, mean-fold, out-of-fold predictions) or None."""
    metric, _ = METRIC[scoring]
    n = len(y)
    active = {a: True for a in components}
    fold_scores = {a: [] for a in components}
    oof = {a: np.full(n, np.nan) for a in components}
    for (train, test), (Xtr, Xte) in zip(splits, prepared):
        limit = min(len(train), len(features))
        for a in components:
            if a > limit:
                active[a] = False
        wanted = [a for a in components if active[a]]
        if not wanted:
            break
        model = NipalsPLS1(Xtr[:, features], y[train], max(wanted), scale)
        for a in wanted:
            pred = model.predict(Xte[:, features], a)
            oof[a][test] = pred
            fold_scores[a].append(metric(y[test], pred))
    order = np.concatenate([test for _, test in splits])
    out = {}
    for a in components:
        if not active[a]:
            out[a] = None
            continue
        pooled = metric(y[order], oof[a][order])
        mean = float(np.mean(fold_scores[a]))
        out[a] = ((pooled if aggregation == "pooled" else mean), pooled, mean, oof[a])
    return out


def better(a, b, direction):
    return a < b if direction == "minimize" else a > b


def windows_of(p, width, step=None):
    step = step or width
    return [list(range(s, min(p, s + width))) for s in range(0, p, step)]


def ipls(X, y, folds, windows, components, recipe="none", scale=False, scoring="rmse",
         aggregation="pooled"):
    splits = splits_of(folds)
    prepared = prepare(X, splits, recipe)
    direction = METRIC[scoring][1]
    table, best = [], None
    for k, w in enumerate(windows):
        if not w:
            continue
        res = path_cv(prepared, y, splits, w, components, scale, scoring, aggregation)
        curve = []
        for a in components:
            r = res[a]
            curve.append(None if r is None else r[0])
            if r is not None and (best is None or better(r[0], best[0], direction)):
                best = (r[0], k, a, r[3])
        table.append({"window": k, "scores": curve})
    return {"table": table, "bestScore": best[0], "bestWindow": best[1], "bestComponents": best[2],
            "bestPredictions": best[3].tolist()}


def multi(X, y, folds, windows, components, strategy, min_k=1, max_k=None, recipe="none",
          stop=True, tol=1e-12, budget=200):
    splits = splits_of(folds)
    prepared = prepare(X, splits, recipe)
    usable = [k for k, w in enumerate(windows) if w]
    max_k = max_k if max_k is not None else min(3, len(usable))
    records = {}
    order = []

    def evaluate(sets):
        for s in sets:
            if s in records:
                continue
            feats = sorted(set(itertools.chain.from_iterable(windows[k] for k in s)))
            res = path_cv(prepared, y, splits, feats, components)
            best = None
            for a in components:
                if res[a] is not None and (best is None or res[a][0] < best[0]):
                    best = (res[a][0], a)
            records[s] = best
            order.append(s)
        return list(sets)

    def select(ids, bounds):
        chosen = None
        for s in ids:
            rec = records[s]
            if rec is None or (bounds and not (min_k <= len(s) <= max_k)):
                continue
            if chosen is None:
                chosen = s
                continue
            cb = records[chosen][0]
            tied_smaller = abs(rec[0] - cb) <= tol and len(s) < len(chosen)
            if rec[0] < cb - tol or tied_smaller:
                chosen = s
        return chosen

    if strategy == "exhaustive":
        evaluate([c for k in range(min_k, max_k + 1) for c in itertools.combinations(usable, k)])
    elif strategy == "forward":
        current, previous = (), None
        for k in range(min_k, max_k + 1):
            if not current:
                cands = list(itertools.combinations(usable, k))
            else:
                cands = [tuple(sorted(current + (w,))) for w in usable if w not in current]
            if len(records) + len(cands) > budget:
                break
            chosen = select(evaluate(cands), False)
            if chosen is None:
                continue
            if stop and k > min_k and previous is not None and not (records[chosen][0] < records[previous][0] - tol):
                break
            current, previous = chosen, chosen
    elif strategy == "backward":
        current = tuple(usable)
        evaluate([current])
        if select([current], False) is not None:
            for k in range(len(usable) - 1, min_k - 1, -1):
                cands = [current[:i] + current[i + 1:] for i in range(len(current))]
                chosen = select(evaluate(cands), False)
                if chosen is None:
                    break
                current = chosen
    chosen = select(order, True)
    feats = sorted(set(itertools.chain.from_iterable(windows[k] for k in chosen)))
    return {"selectedIntervals": list(chosen), "selected": feats, "bestScore": records[chosen][0],
            "bestComponents": records[chosen][1], "evaluated": len(order),
            "records": [{"intervals": list(s), "bestScore": None if records[s] is None else records[s][0],
                         "bestComponents": None if records[s] is None else records[s][1]} for s in order]}


# ------------------------------------------------------------------ bias

def bisquare(residual, roundoff, min_support):
    centered = np.abs(residual - np.median(residual))
    spread = np.median(centered) / 0.6744897501960817
    if spread <= roundoff:
        w = (centered <= roundoff).astype(float)
        return np.ones_like(residual) if np.count_nonzero(w) < min_support else w
    u = residual / (4.685 * spread)
    return np.where(np.abs(u) < 1, (1 - u ** 2) ** 2, 0.0)


def robust_line(x, y, max_iter=100, tol=1e-10):
    """Bisquare IRLS of y = a + b x from the least-squares fit."""
    xm, ym = x.mean(), y.mean()
    xc, yc = x - xm, y - ym
    scale = np.linalg.norm(xc)
    D = np.column_stack([np.ones_like(x), xc / scale])
    coef = np.linalg.lstsq(D, yc, rcond=None)[0]
    roundoff = 32 * np.spacing(np.max(np.abs(y)))
    w = np.ones_like(x)
    for it in range(1, max_iter + 1):
        w = bisquare(yc - D @ coef, roundoff, 2)
        if np.count_nonzero(w) <= 1:
            break
        s = np.sqrt(w)
        nxt = np.linalg.lstsq(D * s[:, None], yc * s, rcond=None)[0]
        done = np.linalg.norm(nxt - coef) <= tol * max(np.linalg.norm(coef), np.finfo(float).tiny)
        coef = nxt
        if done:
            break
    b = coef[1] / scale
    return ym + coef[0] - b * xm, b, w, it


def robust_location(v, max_iter=100, tol=1e-10):
    loc = np.median(v)
    roundoff = 32 * np.spacing(np.max(np.abs(v)))
    w = np.ones_like(v)
    for it in range(1, max_iter + 1):
        r = v - loc
        w = bisquare(r, roundoff, 0)
        if w.sum() == 0:
            break
        change = (w * r).sum() / w.sum()
        nxt = loc + change
        if abs(change) <= tol * max(abs(loc), np.finfo(float).tiny) or nxt == loc:
            loc = nxt
            break
        loc = nxt
    return loc, w, it


def bias_case(name, pred, ref, new_raw, use_slope=True, method="least-squares"):
    if use_slope and method == "least-squares":
        b, a = np.polyfit(ref, pred, 1)
        w = np.ones_like(ref)
    elif use_slope:
        a, b, w, _ = robust_line(ref, pred)
    elif method == "robust":
        a, w, _ = robust_location(pred - ref)
        b = 1.0
    else:
        a, b, w = float(np.mean(pred - ref)), 1.0, np.ones_like(ref)
    corrected = (pred - a) / b
    return {"name": name, "useSlope": use_slope, "method": method, "prediction": pred.tolist(),
            "reference": ref.tolist(), "intercept": float(a), "slope": float(b), "weights": w.tolist(),
            "rmseBefore": rmse(ref, pred), "rmseAfter": rmse(ref, corrected),
            "newRaw": new_raw.tolist(), "newCorrected": ((new_raw - a) / b).tolist()}


def main():
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    axis = np.array(beer["axis"])
    Xc, yc = np.array(beer["calibration"]["X"]), np.array(beer["calibration"]["y"])
    Xt, yt = np.array(beer["test"]["X"]), np.array(beer["test"]["y"])
    n, p = Xc.shape
    venetian5 = [i % 5 for i in range(n)]
    out = {"note": __doc__.split("\n\n")[0], "numpy": np.__version__}

    # Bias: an SNV + PLS(4) model from the calibration rows, corrected on the
    # test rows (as transfer samples), applied to the calibration rows.
    model = NipalsPLS1(snv(Xc), yc, 4)
    pred_t = model.predict(snv(Xt), 4)
    pred_c = model.predict(snv(Xc), 4)
    shifted = 1.2 * pred_t + 0.7          # a slope and bias the correction undoes
    outlier = yt.copy()
    outlier[2] += 3.0                     # one wrong reference value
    out["bias"] = {
        "model": {"steps": "snv", "components": 4},
        "cases": [
            bias_case("least squares on the test rows", pred_t, yt, pred_c),
            bias_case("bias only", pred_t, yt, pred_c, use_slope=False),
            bias_case("robust", pred_t, yt, pred_c, method="robust"),
            bias_case("robust with a wrong reference", pred_t, outlier, pred_c, method="robust"),
            bias_case("robust bias only with a wrong reference", pred_t, outlier, pred_c, use_slope=False,
                      method="robust"),
            bias_case("slope 1.2, bias 0.7", shifted, yt, 1.2 * pred_c + 0.7),
        ],
    }

    # FoldPLSSelector scores on SNV beer with a 3-LV supporting PLS.
    S = snv(Xc)
    sup = NipalsPLS1(S, yc, 3)
    coef = np.abs(sup.coefs[-1][0]) * S.std(axis=0, ddof=1) / yc.std(ddof=1)
    vip, sr = sup.vip(), sup.selectivity_ratio(S)

    def topk(scores, k):
        order = sorted(range(len(scores)), key=lambda j: (-scores[j], j))
        return sorted(order[:k])

    out["foldPls"] = {
        "steps": "snv", "components": 3,
        "vip": vip.tolist(), "sr": sr.tolist(), "coefficient": coef.tolist(),
        "vipAbove1": np.flatnonzero(vip > 1).tolist(), "srTop50": topk(sr, 50),
        "coefficientTop20": topk(coef, 20),
    }
    # In a pipeline: SNV -> FoldPLSSelector(vip, PLS 3) -> PLS(3), refitted per fold.
    oof = np.full(n, np.nan)
    for train, test in splits_of(venetian5):
        St, Se = snv(Xc[train]), snv(Xc[test])
        keep = NipalsPLS1(St, yc[train], 3).vip() > 1
        oof[test] = NipalsPLS1(St[:, keep], yc[train], 3).predict(Se[:, keep], 3)
    full_keep = NipalsPLS1(S, yc, 3).vip() > 1
    final = NipalsPLS1(S[:, full_keep], yc, 3)
    out["foldPlsPipeline"] = {"folds": venetian5, "predictions": oof.tolist(), "rmsecv": rmse(yc, oof),
                              "kept": np.flatnonzero(full_keep).tolist(),
                              "testPredictions": final.predict(snv(Xt)[:, full_keep], 3).tolist()}

    # intervalPLSSearch on beer.
    comps = list(range(1, 9))
    w100 = windows_of(p, 100)
    searches = []
    for label, recipe, kw in [("raw, width 100", "none", {}), ("SNV, width 100", "snv", {}),
                              ("MSC per fold, width 100", "msc", {}),
                              ("SNV, width 100, autoscaled", "snv", {"scale": True}),
                              ("SNV, width 100, R2", "snv", {"scoring": "r2"}),
                              ("SNV, width 100, mean-fold", "snv", {"aggregation": "mean-fold"})]:
        r = ipls(Xc, yc, venetian5, w100, comps, recipe, **kw)
        sel = w100[r["bestWindow"]]
        prep = (snv if recipe == "snv" else (lambda A: A))
        if recipe == "msc":
            apply = msc_fit(Xc)
            fit_rows, test_rows = apply(Xc), apply(Xt)
        else:
            fit_rows, test_rows = prep(Xc), prep(Xt)
        refit = NipalsPLS1(fit_rows[:, sel], yc, r["bestComponents"], kw.get("scale", False))
        searches.append({"name": label, "recipe": recipe, "width": 100, "components": comps,
                         "scale": kw.get("scale", False), "scoring": kw.get("scoring", "rmse"),
                         "aggregation": kw.get("aggregation", "pooled"), "folds": venetian5, **r,
                         "selected": sel,
                         "testPredictions": refit.predict(test_rows[:, sel], r["bestComponents"]).tolist()})
    # Overlapping windows and physical ranges.
    r = ipls(Xc, yc, venetian5, windows_of(p, 60, 40), comps, "snv")
    searches.append({"name": "SNV, width 60, step 40", "recipe": "snv", "width": 60, "step": 40,
                     "components": comps, "folds": venetian5, **r})
    ranges = [[1100, 1328], [1330, 1600], [1600, 2250], [400, 1098]]
    phys = [list(np.flatnonzero((axis >= lo) & (axis <= hi))) for lo, hi in ranges]
    r = ipls(Xc, yc, venetian5, phys, comps, "snv")
    searches.append({"name": "SNV, physical ranges", "recipe": "snv", "ranges": ranges,
                     "components": comps, "folds": venetian5, **r, "windows": [list(map(int, w)) for w in phys]})
    out["intervalSearch"] = searches

    # multiIntervalPLSSearch on SNV beer, windows of 100.
    mcomps = list(range(1, 7))
    out["multiSearch"] = [
        {"name": "forward, up to 3", "strategy": "forward", "maxIntervals": 3, "width": 100,
         "components": mcomps, "folds": venetian5, **multi(Xc, yc, venetian5, w100, mcomps, "forward", 1, 3, "snv")},
        {"name": "forward from 2, up to 3, without stopping", "strategy": "forward", "minIntervals": 2,
         "maxIntervals": 3, "stopOnNoImprovement": False, "width": 100, "components": mcomps, "folds": venetian5,
         **multi(Xc, yc, venetian5, w100, mcomps, "forward", 2, 3, "snv", stop=False, budget=400)},
        {"name": "backward to 2", "strategy": "backward", "maxIntervals": 2, "width": 100,
         "components": mcomps, "folds": venetian5, **multi(Xc, yc, venetian5, w100, mcomps, "backward", 1, 2, "snv")},
        {"name": "exhaustive up to 2", "strategy": "exhaustive", "maxIntervals": 2, "width": 100,
         "components": mcomps, "folds": venetian5,
         **multi(Xc, yc, venetian5, w100, mcomps, "exhaustive", 1, 2, "snv")},
    ]

    # IntervalPLSSelector in a pipeline: SNV -> selector -> PLS(3), outer
    # venetian 4 folds; the inner search uses venetian min(5, rows) folds
    # of the training rows and components 1..5.
    venetian4 = [i % 4 for i in range(n)]
    selector_cases = []
    for strategy in ["single", "forward"]:
        oof = np.full(n, np.nan)
        chosen = []
        for train, test in splits_of(venetian4):
            St, Se = snv(Xc[train]), snv(Xc[test])
            inner = [i % min(5, len(train)) for i in range(len(train))]
            wins = windows_of(p, 100)
            if strategy == "single":
                r = ipls(St, yc[train], inner, wins, list(range(1, 6)))
                sel = wins[r["bestWindow"]]
                chosen.append([r["bestWindow"]])
            else:
                r = multi(St, yc[train], inner, wins, list(range(1, 6)), "forward", 1, 3)
                sel = r["selected"]
                chosen.append(r["selectedIntervals"])
            oof[test] = NipalsPLS1(St[:, sel], yc[train], 3).predict(Se[:, sel], 3)
        selector_cases.append({"strategy": strategy, "width": 100, "components": [1, 2, 3, 4, 5],
                               "folds": venetian4, "chosen": chosen, "predictions": oof.tolist(),
                               "rmsecv": rmse(yc, oof)})
    out["intervalSelector"] = selector_cases

    # A selection narrower on all rows than in every training fold: the
    # cross-validation fits the folds only (as PATworks' crossValidate), so
    # PLS(3) after a VIP threshold that keeps >= 3 variables in every fold but
    # 2 on all rows is cross-validated. Synthetic data (numpy default_rng),
    # the first seed with that property; supporting PLS(1).
    for seed in range(2000):
        rng = np.random.default_rng(seed)
        Xs = rng.normal(size=(20, 8))
        ys = Xs[:, :4] @ np.array([1, 1, 1, 0.3]) + 0.5 * rng.normal(size=20)
        folds5 = [i % 5 for i in range(20)]
        third = lambda A, b: np.sort(NipalsPLS1(A, b, 1).vip())[::-1][2]
        full3 = third(Xs, ys)
        fold3 = min(third(Xs[tr], ys[tr]) for tr, _ in splits_of(folds5))
        if fold3 > full3 + 1e-3:
            break
    threshold = (full3 + fold3) / 2
    oof = np.full(20, np.nan)
    kept = []
    for train, test in splits_of(folds5):
        keep = NipalsPLS1(Xs[train], ys[train], 1).vip() > threshold
        kept.append(np.flatnonzero(keep).tolist())
        oof[test] = NipalsPLS1(Xs[train][:, keep], ys[train], 3).predict(Xs[test][:, keep], 3)
    out["foldWidthCase"] = {"seed": seed, "X": Xs.tolist(), "y": ys.tolist(), "threshold": threshold,
                            "folds": folds5, "foldKept": kept,
                            "allRowsKept": np.flatnonzero(NipalsPLS1(Xs, ys, 1).vip() > threshold).tolist(),
                            "predictions": oof.tolist(), "rmsecv": rmse(ys, oof)}

    # intervalSteps on beer: widths 100 and 300, default steps.
    steps = [w for width in (100, 300) for w in windows_of(p, width)]
    out["intervalSteps"] = {"p": p, "widths": [100, 300], "windows": steps}

    target = ROOT / "crates/patworks-core/tests/fixtures/plsfam_reference.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['bias']['cases'])} bias cases, {len(searches)} interval searches, "
          f"{len(out['multiSearch'])} multi-interval searches, {len(selector_cases)} selector pipelines")


if __name__ == "__main__":
    main()

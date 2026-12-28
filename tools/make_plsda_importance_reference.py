#!/usr/bin/env python3
"""Independent NumPy reference for VIP and the selectivity ratio of PLS-DA and
of PLS with several responses (patworks_core::feature_selection::pooled_vip
and pooled_selectivity_ratios), and for the outlier statistics of PLS-DA
(fitted.diagnostics() of a plsda() pipeline).

    pip install numpy scipy
    python3 -I tools/make_plsda_importance_reference.py

Writes crates/patworks-core/tests/fixtures/plsda_importance_reference.json,
read by crates/patworks-core/tests/plsda_importance.rs and
tools/check_plsda.mjs.

Written from the published definitions, not from the Rust port:

  PLS2   unit weights w_a, the dominant left singular vector of X_a' Y with X
         deflated by t p'; q_a = Y' t_a / t_a't_a; B = W (P'W)^-1 Q', brought
         back to the original units.
  VIP    Wold, Johansson & Cocchi (1993), one value per variable, pooled over
         the responses: VIP_j^2 = p sum_a SSY_a w_ja^2 / sum_a SSY_a with
         SSY_a = ||q_a||^2 t_a't_a.
  SR     Rajalahti et al. (2009) with the target projection on all regression
         vectors together: X is regressed (numpy.linalg.lstsq) on an
         orthonormal basis of the scores X B, which have rank min(classes - 1,
         components); explained over residual sum of squares, per variable.
  T2, Q, DModX and their limits: as in make_outlier_reference.py (Tracy, Young
         and Mason 1992; Jackson and Mudholkar 1979; Box; SIMCA's F limit), from
         the scores and residuals of the PLS2 above, in the original units.

Models: iris, the synthetic set and the beer classes of plsda_reference.json
(three classes), beer in two classes, and the data of PATworks'
FoldPLSSelectorTest (regressionData, two classes, 2 components), each with
several numbers of components; one PLS of two responses on made-up data of the
shape of PATworks' PLSVIPAlgorithmTest (24 x 10; MATLAB's randn is not
reproduced), with the VIP of each response beside the pooled one.
"""
import json
import pathlib

import numpy as np
import scipy
from scipy import stats

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "crates/patworks-core/tests/fixtures"


def pls2(X, Y, count, scale):
    xm, ym = X.mean(axis=0), Y.mean(axis=0)
    xs = X.std(axis=0, ddof=1) if scale else np.ones(X.shape[1])
    ys = Y.std(axis=0, ddof=1) if scale else np.ones(Y.shape[1])
    Xa, Yc = (X - xm) / xs, (Y - ym) / ys
    total = (Yc**2).sum()
    W, T, P, Q = [], [], [], []
    for _ in range(count):
        w = np.linalg.svd(Xa.T @ Yc, full_matrices=False)[0][:, 0]
        t = Xa @ w
        p, q = Xa.T @ t / (t @ t), Yc.T @ t / (t @ t)
        Xa = Xa - np.outer(t, p)
        for held, value in zip((W, T, P, Q), (w, t, p, q)):
            held.append(value)
    W, T, P, Q = (np.array(held).T for held in (W, T, P, Q))
    B = W @ np.linalg.solve(P.T @ W, Q.T)  # p x q, scaled units
    return {"W": W, "T": T, "P": P, "Q": Q, "B": B / xs[:, None] * ys, "mean": xm, "scale": xs,
            "explainedY": (Q**2).sum(axis=0) * (T**2).sum(axis=0) / total}


def vip(model):
    ssy = (model["Q"] ** 2).sum(axis=0) * (model["T"] ** 2).sum(axis=0)
    return np.sqrt(len(model["W"]) * (model["W"] ** 2 @ ssy) / ssy.sum())


def vip_per_response(model):
    ssy = model["Q"] ** 2 * (model["T"] ** 2).sum(axis=0)  # q x A
    return np.sqrt(len(model["W"]) * (model["W"] ** 2 @ ssy.T) / ssy.sum(axis=1))


def selectivity_ratio(X, B, center, rank):
    X = X - X.mean(axis=0) if center else X
    S = X @ B
    values = np.linalg.svd(S, compute_uv=False)
    assert values[rank - 1] > 1e-6 * values[0], "a true direction near the rounding"
    assert (values[rank:] < 1e-12 * values[0]).all(), "the rank is not the one stated"
    basis = np.linalg.svd(S, full_matrices=False)[0][:, :rank]
    fitted = basis @ np.linalg.lstsq(basis, X, rcond=None)[0]
    return (fitted**2).sum(axis=0) / ((X - fitted) ** 2).sum(axis=0)


def outliers(model, X, new, confidence):
    """Statistics of the calibration rows X as such, of the rows `new` as new, and the limits."""
    n, k = X.shape
    a = model["T"].shape[1]
    turn = model["W"] @ np.linalg.inv(model["P"].T @ model["W"])

    def scored(rows):
        t = (rows - model["mean"]) / model["scale"] @ turn
        return t, rows - (t @ model["P"].T * model["scale"] + model["mean"])

    (t, e), (t_new, e_new) = scored(X), scored(new)
    variances = t.var(axis=0, ddof=1)
    q, q_new = (e**2).sum(axis=1), (e_new**2).sum(axis=1)
    centred = e - e.mean(axis=0)
    eig = np.linalg.eigvalsh(centred @ centred.T / (n - 1))
    eig = eig[eig > 1e-12 * X.var(axis=0, ddof=1).sum()]
    t1, t2, t3 = (np.sum(eig**power) for power in (1, 2, 3))
    h0 = 1 - 2 * t1 * t3 / (3 * t2**2)
    base = 1 + stats.norm.ppf(confidence) * h0 * np.sqrt(2 * t2) / t1 + t2 * h0 * (h0 - 1) / t1**2
    dof = n - a - 1
    usual = q.sum() / (dof * (k - a))
    return {
        "confidence": confidence,
        "own": {"t2": (t**2 / variances).sum(axis=1).tolist(), "q": q.tolist(),
                "dmodx": np.sqrt(q / (k - a) / usual * n / dof).tolist()},
        "new": {"t2": (t_new**2 / variances).sum(axis=1).tolist(), "q": q_new.tolist(),
                "dmodx": np.sqrt(q_new / (k - a) / usual).tolist()},
        "limits": {
            "t2": a * (n * n - 1) / (n * (n - a)) * stats.f.ppf(confidence, a, n - a),
            "t2Calibration": (n - 1) ** 2 / n * stats.beta.ppf(confidence, a / 2, (n - a - 1) / 2),
            "q": t1 * base ** (1 / h0),
            "qChiSquare": t2 / t1 * stats.chi2.ppf(confidence, t1 * t1 / t2),
            "qPercentile": np.percentile(q, 100 * confidence),
            "dmodx": np.sqrt(stats.f.ppf(confidence, k - a, dof * (k - a))),
        },
    }


def model_case(name, data, X, labels, count, scale):
    classes = sorted(set(labels))
    Y = np.array([[float(label == c) for c in classes] for label in labels])
    model = pls2(X, Y, count, scale)
    rank = min(len(classes) - 1, count)
    return {"name": f"{name}, {count} LV{', autoscaled' if scale else ''}", "data": data,
            "numComponents": count, "scale": scale, "rank": rank,
            "vip": vip(model).tolist(), "explainedY": model["explainedY"].tolist(),
            "sr": selectivity_ratio(X, model["B"], True, rank).tolist(),
            "srUncentred": selectivity_ratio(X, model["B"], False, rank).tolist()}


def main() -> None:
    known = json.loads((FIXTURES / "plsda_reference.json").read_text())
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    raw = np.array(beer["calibration"]["X"])[:, known["beer"]["columns"]]
    snv = (raw - raw.mean(axis=1, keepdims=True)) / raw.std(axis=1, ddof=0, keepdims=True)
    three = known["beer"]["calibrationLabels"]
    iris, made = known["iris"], known["synthetic"]

    # FoldPLSSelectorTest.m, regressionData() and supportsClassificationSupportingModels.
    at = np.arange(1, 25.0)
    Xr = np.column_stack([np.sin(at / 3), np.cos(at / 4), np.sin(at / 7), np.cos(at / 2), np.sin(at / 5), at / 24])
    yr = 2 * Xr[:, 0] - Xr[:, 1] + 0.25 * Xr[:, 2]
    fold = ["high" if v > np.median(yr) else "low" for v in yr]

    cases = []
    for name, data, X, labels, counts in [
        ("iris", "iris", np.array(iris["X"]), iris["labels"], [1, 2, 3]),
        ("synthetic", "synthetic", np.array(made["X"]), made["labels"], [1, 2, 3]),
        ("beer SNV", "beer", snv, three, [1, 2, 3, 5]),
        ("beer SNV, two classes", "beerTwo", snv, ["low" if v == "low" else "other" for v in three], [1, 3]),
    ]:
        for count in counts:
            cases += [model_case(name, data, X, labels, count, scale) for scale in (False, True)]
    cases.append(model_case("FoldPLSSelectorTest", "foldTest", Xr, fold, 2, False))

    raw_test = np.array(beer["test"]["X"])[:, known["beer"]["columns"]]
    snv_test = (raw_test - raw_test.mean(axis=1, keepdims=True)) / raw_test.std(axis=1, ddof=0, keepdims=True)
    diagnosed = []
    for data, labels in (("beer", three), ("beerTwo", ["low" if v == "low" else "other" for v in three])):
        Y = np.array([[float(label == c) for c in sorted(set(labels))] for label in labels])
        for count, scale, confidence in ((1, False, 0.95), (3, False, 0.95), (3, True, 0.99), (5, False, 0.9)):
            diagnosed.append({"data": data, "numComponents": count, "scale": scale,
                              **outliers(pls2(snv, Y, count, scale), snv, snv_test, confidence)})

    rng = np.random.default_rng(4712)
    X2 = rng.standard_normal((24, 10))
    Y2 = X2[:, [0, 3, 6]] @ np.array([[1, 0.2], [-0.6, 1], [0.3, -0.8]]) + 0.1 * rng.standard_normal((24, 2))
    two = pls2(X2, Y2, 3, False)
    assert np.abs(vip_per_response(two) - vip(two)[:, None]).max(axis=0).min() > 1e-3
    # Fat, protein and their sum: three responses of rank two.
    Y3 = np.column_stack([Y2, Y2.sum(axis=1)])
    sums = pls2(X2, Y3, 3, False)
    out = {
        "versions": {"numpy": np.__version__, "scipy": scipy.__version__},
        "models": cases,
        "outliers": diagnosed,
        "foldTest": {"X": Xr.tolist(), "labels": fold},
        "responses": {"X": X2.tolist(), "Y": Y2.tolist(), "numComponents": 3, "vip": vip(two).tolist(),
                      "vipPerResponse": vip_per_response(two).tolist(),
                      "sr": selectivity_ratio(X2, two["B"], True, 2).tolist(),
                      "dependent": {"Y": Y3.tolist(), "vip": vip(sums).tolist(),
                                    "sr": selectivity_ratio(X2, sums["B"], True, 2).tolist()}},
    }
    target = FIXTURES / "plsda_importance_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

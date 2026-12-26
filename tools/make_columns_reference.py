#!/usr/bin/env python3
"""Independent NumPy reference for the steps that read columns about the samples.

    python3 -I tools/make_columns_reference.py

Written from the definitions, with other routes than the Rust and JavaScript
code. The spectra are those of PATworks' LoadingSpaceStandardizationTest
(three bands whose loadings are quadratic in temperature) with a small
deterministic disturbance, so that a fold, a setting or a row's temperature
that is used wrongly shows; tools/check_columns.mjs makes the same ones.

  LSS   (Chen, Morris and Martin 2005) scores of the level-averaged design by
        np.linalg.svd, loadings per level by lstsq, polynomials by polyfit;
        a spectrum's scores by pinv of the loadings at its temperature. The
        engine takes normalised left vectors and QR.
  PLS   by NIPALS with X deflated.

Cases of LSS, each cross-validated with LSS fitted anew in every fold:
  external   the designed set beside 24 calibration spectra, whole in every
             fold; two settings; 12 new spectra at their own temperatures
  window     the variables 10 to 44 (0-based) are chosen before it, of the
             designed set too
  scaled     standard normal variate before it, of the data alone: PATworks'
             pipeline does not apply earlier steps to Metadata.XExternal
  own        8 samples at 4 temperatures are data and designed set in one;
             folds hold out whole samples

Writes crates/patworks-core/tests/fixtures/columns_reference.json, read by
tools/check_columns.mjs.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
W = np.linspace(0, 1, 60)
rmse = lambda a, b: float(np.sqrt(np.mean((a - b) ** 2)))


def g(c, s):
    return np.exp(-(((W - c) / s) ** 2))


P0 = np.array([g(0.25, 0.10), g(0.55, 0.14), g(0.80, 0.08)])
P1 = 0.15 * np.array([g(0.30, 0.08) - g(0.20, 0.08), g(0.62, 0.10) - g(0.48, 0.10), g(0.84, 0.06) - g(0.76, 0.06)])
P2 = 0.05 * np.array([g(0.25, 0.20), -g(0.55, 0.25), g(0.80, 0.15)])


def spectra(S, t, disturbed):
    u = (np.asarray(t, float)[:, None] - 40) / 20
    X = S @ P0 + (u * S) @ P1 + (u**2 * S) @ P2
    i, j = np.meshgrid(np.arange(len(X)) + 1, np.arange(W.size) + 1, indexing="ij")
    return X + disturbed * np.sin(1.7 * i * j + 0.3 * i + 0.9 * j)


def scores(count, phase):
    i = np.arange(1, count + 1)[:, None]
    k = np.arange(1, 4)
    return 0.6 + 0.35 * np.sin(1.3 * i * k + 0.7 * k + phase)


def designed(samples, levels, phase):
    ids = np.repeat(np.arange(samples), len(levels))
    return ids, np.tile(np.asarray(levels, float), samples), scores(samples, phase)


def lss(design, ids, t, A, order, reference=None):
    """The correction learned from a designed set, as a function of spectra and temperatures."""
    levels, samples = np.unique(t), np.unique(ids)
    cells = np.array([[design[(ids == s) & (t == v)].mean(axis=0) for v in levels] for s in samples])
    U, sv, _ = np.linalg.svd(cells.mean(axis=1), full_matrices=False)
    T = U[:, :A] * sv[:A]
    centre, half = (levels[0] + levels[-1]) / 2, (levels[-1] - levels[0]) / 2
    loads = np.array([np.linalg.lstsq(T, cells[:, k], rcond=None)[0].ravel() for k in range(len(levels))])
    coef = np.polynomial.polynomial.polyfit((levels - centre) / half, loads, order)
    at = lambda v: np.polynomial.polynomial.polyval((v - centre) / half, coef).reshape(A, -1)
    target = at(np.median(levels) if reference is None else reference)

    def correct(X, temperature):
        return np.array([x + x @ np.linalg.pinv(at(v)) @ (target - at(v)) for x, v in zip(X, temperature)])

    return correct


def pls(X, y, k):
    mean, level = X.mean(axis=0), y.mean()
    E, f = X - mean, y - level
    W_, P, q = [], [], []
    for _ in range(k):
        w = E.T @ f
        w = w / np.linalg.norm(w)
        t = E @ w
        p = E.T @ t / (t @ t)
        q.append(f @ t / (t @ t))
        E = E - np.outer(t, p)
        W_.append(w)
        P.append(p)
    W_, P = np.array(W_).T, np.array(P).T
    b = W_ @ np.linalg.solve(P.T @ W_, np.array(q))
    return lambda new: level + (new - mean) @ b


def crossvalidate(rows, folds, fit_predict):
    out = np.empty(rows)
    for f in np.unique(folds):
        out[folds == f] = fit_predict(folds != f, folds == f)
    return out


def lss_cases():
    disturbed = 2e-3
    ids, levels, S = designed(6, [20, 30, 45, 60], 1.1)
    design = spectra(S[ids], levels, disturbed)
    C, t = scores(24, 0), 20 + 40 * (0.5 + 0.5 * np.sin(2.1 * np.arange(1, 25)))
    X, y = spectra(C, t, disturbed), C[:, 0]
    N, tn = scores(12, 0.4), 20 + 40 * (0.5 + 0.5 * np.cos(1.7 * np.arange(1, 13)))
    new = spectra(N, tn, disturbed)
    folds = np.tile(np.arange(4), 6)
    snv = lambda Z: (Z - Z.mean(axis=1, keepdims=True)) / Z.std(axis=1, ddof=0, keepdims=True)
    same = lambda Z: Z
    out = {"disturbed": disturbed, "plsComponents": 3, "cases": []}

    def case(name, options, before=same, chosen=slice(None)):
        o = {"A": 3, "order": 2, "reference": None, **options}
        correct = lss(design[:, chosen], ids, levels, o["A"], o["order"], o["reference"])

        def run(train, Z, temperature):
            model = pls(correct(before(X)[train][:, chosen], t[train]), y[train], 3)
            return model(correct(before(Z)[:, chosen], temperature))

        cv = crossvalidate(24, folds, lambda train, test: run(train, X[test], t[test]))
        predicted = run(np.ones(24, bool), new, tn)
        out["cases"].append({
            "name": name, "options": {"numComponents": o["A"], "polynomialOrder": o["order"], "referenceTemperature": o["reference"]},
            "corrected": correct(before(new)[:, chosen], tn)[[0, 7]].tolist(), "crossValidated": cv.tolist(), "rmsecv": rmse(cv, y), "predicted": predicted.tolist(), "rmsep": rmse(predicted, N[:, 0]),
        })

    case("external", {})
    case("external, other settings", {"A": 2, "order": 1, "reference": 25.0})
    case("window", {}, chosen=slice(10, 45))
    case("scaled", {"A": 2}, before=snv)
    raw = crossvalidate(24, folds, lambda train, test: pls(X[train], y[train], 3)(X[test]))
    out["uncorrected"] = {"rmsecv": rmse(raw, y), "rmsep": rmse(pls(X, y, 3)(new), N[:, 0])}

    ids, levels, S = designed(8, [20, 30, 45, 60], 0.2)
    D, v = spectra(S[ids], levels, disturbed), S[ids, 0]

    def own(train, test):
        correct = lss(D[train], ids[train], levels[train], 3, 2)
        return pls(correct(D[train], levels[train]), v[train], 3)(correct(D[test], levels[test]))

    cv = crossvalidate(32, ids % 4, own)
    raw = crossvalidate(32, ids % 4, lambda train, test: pls(D[train], v[train], 3)(D[test]))
    out["own"] = {"options": {"numComponents": 3}, "crossValidated": cv.tolist(), "rmsecv": rmse(cv, v), "uncorrected": rmse(raw, v)}
    return out


def main() -> None:
    out = {"note": "Independent NumPy calculation; tools/make_columns_reference.py", "lss": lss_cases()}
    target = ROOT / "crates/patworks-core/tests/fixtures/columns_reference.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    for c in out["lss"]["cases"]:
        print(c["name"], c["rmsecv"], c["rmsep"])
    print("uncorrected", out["lss"]["uncorrected"], "own", out["lss"]["own"]["rmsecv"], out["lss"]["own"]["uncorrected"])


if __name__ == "__main__":
    main()

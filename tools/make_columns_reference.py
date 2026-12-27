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

Cases of a function of one's own (MetadataFunctionTransformer), on the same
spectra with a gain, an optical path and one of two cells per row:
  corrected  (spectrum - blank of its cell) / path
  bands      the ratios of three band means to a fourth, which no path changes
Cases of GroupCenter with a column of its own: the spectra of four instruments,
the fourth seen in new rows only, centred by the mean of each instrument's
training rows, or by the mean of those means.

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


def metadata_cases():
    C, t = scores(24, 0), np.full(24, 40.0)
    pure, y = spectra(C, t, 2e-3), C[:, 0]
    N = scores(12, 0.4)
    clean = spectra(N, np.full(12, 40.0), 2e-3)
    path = lambda n: 0.8 + 0.05 * ((np.arange(n) * 7) % 9)
    cell = lambda n: np.arange(n) // 2 % 2  # A, A, B, B, A, ...
    blank = np.array([0.05 + 0.1 * W, 0.2 - 0.15 * W**2])
    X, new = pure * path(24)[:, None] + blank[cell(24)], clean * path(12)[:, None] + blank[cell(12)]
    corrected = lambda Z: (Z - blank[cell(len(Z))]) / path(len(Z))[:, None]
    bands = [slice(5, 15), slice(25, 35), slice(44, 54), slice(35, 44)]

    def ratios(Z):
        means = np.array([Z[:, b].mean(axis=1) for b in bands]).T
        return means[:, :3] / means[:, 3:]

    folds, out = np.tile(np.arange(4), 6), {"disturbed": 2e-3, "cases": []}
    for name, A, B, k in [("corrected", corrected(X), corrected(new), 3), ("bands", ratios(corrected(X)), ratios(corrected(new)), 2)]:
        cv = crossvalidate(24, folds, lambda train, test: pls(A[train], y[train], k)(A[test]))
        predicted = pls(A, y, k)(B)
        out["cases"].append({"name": name, "plsComponents": k, "crossValidated": cv.tolist(), "rmsecv": rmse(cv, y), "predicted": predicted.tolist()})
    raw = crossvalidate(24, folds, lambda train, test: pls(X[train], y[train], 3)(X[test]))
    out["uncorrected"] = rmse(raw, y)
    return out


def group_cases():
    C = scores(24, 0)
    pure, y = spectra(C, np.full(24, 40.0), 2e-3), C[:, 0]
    clean = spectra(scores(12, 0.4), np.full(12, 40.0), 2e-3)
    offset = np.array([0.0 * W, 0.3 + 0.2 * W, 0.5 * np.exp(-(((W - 0.4) / 0.3) ** 2)), -0.2 + 0.3 * W**2])
    of, new_of = np.arange(24) // 2 % 3, np.arange(12) % 3  # A, A, B, B, C, C, A, ...
    X, new = pure + offset[of], clean + offset[new_of]
    strange = clean[:4] + offset[3]
    folds, out = np.tile(np.arange(4), 6), {"disturbed": 2e-3, "cases": []}

    def centre(A, groups, mode, pooled):
        means = {g: A[groups == g].mean(axis=0) for g in np.unique(groups)}
        centroid = np.mean(list(means.values()), axis=0)
        scale = np.ones(A.shape[1])
        if pooled:
            scale = np.sqrt(((A - np.array([means[g] for g in groups])) ** 2).sum(axis=0) / (len(A) - len(means)))
        return lambda Z, gs: (Z - np.array([means.get(g, centroid) if mode == "within" else centroid for g in gs])) / scale, centroid, scale

    for mode, pooled in [("within", False), ("within", True), ("centroid", True)]:
        def fold(train, test):
            f = centre(X[train], of[train], mode, pooled)[0]
            return pls(f(X[train], of[train]), y[train], 3)(f(X[test], of[test]))

        cv = crossvalidate(24, folds, fold)
        f, centroid, scale = centre(X, of, mode, pooled)
        model = pls(f(X, of), y, 3)
        out["cases"].append({"mode": mode, "pooledScale": pooled, "crossValidated": cv.tolist(), "rmsecv": rmse(cv, y), "predicted": model(f(new, new_of)).tolist(),
                             "ofAFourth": model(f(strange, np.full(4, 9))).tolist(), "centroid": centroid.tolist(), "scale": scale.tolist()})
    out["uncorrected"] = rmse(crossvalidate(24, folds, lambda train, test: pls(X[train], y[train], 3)(X[test])), y)
    return out


def main() -> None:
    out = {"note": "Independent NumPy calculation; tools/make_columns_reference.py", "lss": lss_cases(), "metadata": metadata_cases(), "groups": group_cases()}
    target = ROOT / "crates/patworks-core/tests/fixtures/columns_reference.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    for c in out["lss"]["cases"]:
        print(c["name"], c["rmsecv"], c["rmsep"])
    print("uncorrected", out["lss"]["uncorrected"], "own", out["lss"]["own"]["rmsecv"], out["lss"]["own"]["uncorrected"])
    print({c["name"]: c["rmsecv"] for c in out["metadata"]["cases"]}, out["metadata"]["uncorrected"])
    print([c["rmsecv"] for c in out["groups"]["cases"]], out["groups"]["uncorrected"])


if __name__ == "__main__":
    main()

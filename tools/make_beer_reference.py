#!/usr/bin/env python3
"""Independent Python reference for the beer study.

    pip install numpy scikit-learn ikpls==6.1.2
    python3 tools/make_beer_reference.py

Writes crates/patworks-core/tests/fixtures/beer_reference.json, which the Rust
tests (native) and tools/check_wasm.mjs (WebAssembly) compare against.

Nothing here shares code with the Rust port:
  SNV   NumPy, population standard deviation (as chemotools and PATworks)
  PLS   IKPLS 6.1.2 NumPy implementation, algorithm 1, centred, unscaled:
        the upstream that PATworks' fitIKPLS.m was adapted from
        (scikit-learn's NIPALS PLSRegression is stored as a second opinion)
  PCA   scikit-learn PCA(svd_solver="full"): LAPACK SVD
  CV    plain loop over folds; fold of row i is defined as in PATworks
        makeSplits ("venetian": i mod K, "contiguous": K blocks, "loo")
"""
import json
import pathlib

import ikpls
import numpy as np
from scipy.signal import savgol_filter
import sklearn
from ikpls.numpy import PLS
from sklearn.cross_decomposition import PLSRegression
from sklearn.decomposition import PCA

ROOT = pathlib.Path(__file__).resolve().parents[1]
MAX_COMPONENTS = 10
PCA_COMPONENTS = 6


def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)


def fit_preprocess(token, X):
    """The page's preprocessing token, fitted on X: a function of new rows.
    MSC learns its reference (the mean spectrum) from X alone; SNV and the
    Savitzky-Golay derivative are row-wise (scipy.signal.savgol_filter)."""
    steps = [] if token == "none" else token.split(">")
    reference = None
    for part in steps:
        if part == "msc":
            reference = X.mean(axis=0)

    def apply(A):
        for part in steps:
            if part == "snv":
                A = snv(A)
            elif part == "msc":
                design = np.column_stack([reference, np.ones_like(reference)])
                coef = np.linalg.lstsq(design, A.T, rcond=None)[0]
                A = (A - coef[1][:, None]) / coef[0][:, None]
            else:
                window, order, deriv = map(int, part[3:-1].split(","))
                A = savgol_filter(A, window, order, deriv=deriv, mode="nearest", axis=1)
        return A
    return apply


def fit_pls(X, y, count):
    model = PLS(algorithm=1, center_X=True, center_Y=True, scale_X=False, scale_Y=False, dtype=np.float64)
    model.fit(X, y.reshape(-1, 1), count)
    return model


def rmse(y, prediction):
    return np.sqrt(((prediction - y) ** 2).mean(axis=-1))


def fold_ids(n, method, k):
    if method == "venetian":
        return np.arange(n) % k
    if method == "contiguous":
        sizes = n // k + (np.arange(k) < n % k)
        return np.repeat(np.arange(k), sizes)
    if method == "loo":
        return np.arange(n)
    raise ValueError(method)


def cross_validate(X, y, folds, count, preprocess="none"):
    """Out-of-fold predictions; the preprocessing is fitted on each training fold."""
    oof = np.zeros((count, len(y)))
    for fold in np.unique(folds):
        held = folds == fold
        prepare = fit_preprocess(preprocess, X[~held])
        oof[:, held] = fit_pls(prepare(X[~held]), y[~held], count).predict(prepare(X[held]))[:, :, 0]
    return oof


def case(name, X, y, Xt, yt, preprocess, window, axis, cv_designs):
    keep = (axis >= window[0]) & (axis <= window[1])
    first, last = int(np.flatnonzero(keep)[0]), int(np.flatnonzero(keep)[-1]) + 1
    X, Xt = X[:, first:last], Xt[:, first:last]
    raw = X
    prepare = fit_preprocess(preprocess, X)
    X, Xt = prepare(X), prepare(Xt)

    model = fit_pls(X, y, MAX_COMPONENTS)
    fitted = model.predict(X)[:, :, 0]
    predicted = model.predict(Xt)[:, :, 0]
    out = {
        "name": name,
        "preprocess": preprocess,
        "window": list(window),
        "columns": [first, last],
        "maxComponents": MAX_COMPONENTS,
        "pls": {
            "scores": model.T.tolist(),
            "yLoadings": model.Q.ravel().tolist(),
            "fitted": fitted.tolist(),
            "testPredictions": predicted.tolist(),
            "rmsec": rmse(y, fitted).tolist(),
            "rmsep": rmse(yt, predicted).tolist(),
            # Coefficients for 2 and 6 LVs (all ten would triple the file).
            "coef2": model.B[1, :, 0].tolist(),
            "coef6": model.B[5, :, 0].tolist(),
        },
        "cv": [],
    }
    nipals = []
    for count in range(1, 7):
        reference = PLSRegression(n_components=count, scale=False, max_iter=1000, tol=1e-14).fit(X, y)
        nipals.append(np.ravel(reference.predict(Xt)).tolist())
    out["pls"]["sklearnTestPredictions"] = nipals

    for method, k in cv_designs:
        folds = fold_ids(len(y), method, k)
        oof = cross_validate(raw, y, folds, MAX_COMPONENTS, preprocess)
        rmsecv = rmse(y, oof)
        out["cv"].append({
            "method": method,
            "numFolds": int(folds.max()) + 1,
            "foldIds": folds.tolist(),
            "outOfFoldPredictions": oof.tolist(),
            "rmsecv": rmsecv.tolist(),
            "bestNumComponents": int(np.argmin(rmsecv)) + 1,
        })

    pca = PCA(n_components=PCA_COMPONENTS, svd_solver="full").fit(X)
    scores_test = pca.transform(Xt)
    residual = Xt - pca.inverse_transform(scores_test)
    out["pca"] = {
        "numComponents": PCA_COMPONENTS,
        "scores": pca.transform(X).tolist(),
        "testScores": scores_test.tolist(),
        "explainedVariance": pca.explained_variance_.tolist(),
        "explainedVarianceRatio": pca.explained_variance_ratio_.tolist(),
        "firstComponent": pca.components_[0].tolist(),
        "testHotellingT2": ((scores_test ** 2) / pca.explained_variance_).sum(axis=1).tolist(),
        "testQResiduals": (residual ** 2).sum(axis=1).tolist(),
    }
    return out


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text(encoding="utf-8"))
    axis = np.array(beer["axis"])
    X, y = np.array(beer["calibration"]["X"]), np.array(beer["calibration"]["y"])
    Xt, yt = np.array(beer["test"]["X"]), np.array(beer["test"]["y"])
    venetian, contiguous, loo = ("venetian", 5), ("contiguous", 5), ("loo", 0)
    cases = [
        case("raw, 400-2250 nm", X, y, Xt, yt, "none", (400, 2250), axis, [venetian]),
        case("SNV, 400-2250 nm", X, y, Xt, yt, "snv", (400, 2250), axis, [venetian]),
        case("SNV, 1100-1328 nm", X, y, Xt, yt, "snv", (1100, 1328), axis, [venetian, contiguous, loo]),
        # MSC learns from the calibration rows: refitted inside every fold.
        case("MSC, 400-2250 nm", X, y, Xt, yt, "msc", (400, 2250), axis, [venetian, contiguous]),
        case("SNV, 1st derivative (SG 15, order 2), 400-2250 nm", X, y, Xt, yt, "snv>sg(15,2,1)", (400, 2250), axis, [venetian]),
        case("MSC, 2nd derivative (SG 21, order 2), 1100-1600 nm", X, y, Xt, yt, "msc>sg(21,2,2)", (1100, 1600), axis, [venetian]),
    ]
    out = {
        "generator": "tools/make_beer_reference.py",
        "versions": {"numpy": np.__version__, "scikit-learn": sklearn.__version__, "ikpls": ikpls.__version__},
        "data": "web/data/beer.json",
        "cases": cases,
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/beer_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes)")
    for entry in cases:
        cv = entry["cv"][0]
        best = cv["bestNumComponents"]
        print(f"  {entry['name']}: best {best} LV, RMSECV {cv['rmsecv'][best - 1]:.4f}, "
              f"RMSEP {entry['pls']['rmsep'][best - 1]:.4f}")


if __name__ == "__main__":
    main()

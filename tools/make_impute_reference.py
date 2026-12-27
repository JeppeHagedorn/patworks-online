#!/usr/bin/env python3
"""Independent NumPy reference for the imputer of gaps from a PCA.

    python3 -I tools/make_impute_reference.py

Written from the definitions and from what the help text of PATworks'
PCAImputer fixes, sharing no route with the Rust code:

  iteration  (Walczak and Massart 2001) gaps start at the column means and
             are replaced by the reconstruction from the first A eigenvectors
             of the p x p covariance (small data) or of the n x n matrix of
             inner products (beer) of the completed rows, centred anew every
             time, until ||new - old|| / ||new|| <= Tolerance or
             MaxIterations. The engine takes singular vectors of the centred
             rows instead.
  new rows   (trimmed score regression, Arteaga and Ferrer 2002) the scores of
             the completed calibration rows are regressed by least squares on
             the scores that the observed variables alone give,
             T ~ (Xo - mo) Po, once per row, as PATworks' own test writes it.
             The engine solves with a factor of the covariance.
  after it   standard normal variate and PLS by NIPALS with X deflated.

Cases:
  small    36 x 9: two factors and noise 0.1, y and the gaps as in gappedData
           of PATworks' PCAImputerTest (its numbers come from MATLAB's randn
           stream, these from NumPy's, rounded to 6 decimals). One iteration;
           to the end; new rows without variables 1, 3 and 4; three folds.
  beer     web/data/beer.json, 100 of 926 channels missing in every third
           calibration spectrum and 120 others in every fourth test spectrum,
           with 1 to 4 components: imputer, SNV, PLS with 4 components. The
           errors of cross-validation (5 folds, i mod 5) and of the test
           spectra, and the same with the column means in the place of the
           imputer: what the Library entry and the README say.
  stopped  8 components on beer, which do not settle in 40 iterations.

Beer is stored thinned: every `every`-th value.

Writes crates/patworks-core/tests/fixtures/impute_reference.json, read by
crates/patworks-core/tests/impute.rs and tools/check_impute.mjs.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]


def eigenvectors(Z, k):
    """The first k loadings (p x k) of the rows Z, and their mean."""
    mean = Z.mean(axis=0)
    C = Z - mean
    n, p = C.shape
    if p <= n:
        values, vectors = np.linalg.eigh(C.T @ C)
        return mean, vectors[:, np.argsort(-values)[:k]]
    values, vectors = np.linalg.eigh(C @ C.T)
    order = np.argsort(-values)[:k]
    return mean, C.T @ vectors[:, order] / np.sqrt(values[order])


def iterate(X, k, most=500, tolerance=1e-8):
    gaps = np.isnan(X)
    Z = np.where(gaps, np.nanmean(X, axis=0), X)
    old, count, change = Z[gaps], 0, np.inf
    while count < most and change > tolerance:
        mean, P = eigenvectors(Z, k)
        new = (mean + (Z - mean) @ P @ P.T)[gaps]
        change = np.linalg.norm(new - old) / np.linalg.norm(new)
        Z, old, count = Z.copy(), new, count + 1
        Z[gaps] = new
    return Z, {"numIterations": count, "lastRelativeChange": change, "converged": bool(change <= tolerance)}


def fill(Z, k, rows):
    """New rows filled from the completed calibration rows Z."""
    mean, P = eigenvectors(Z, k)
    C, out = Z - mean, rows.copy()
    for i, row in enumerate(rows):
        seen = ~np.isnan(row)
        if seen.all():
            continue
        to_all, *_ = np.linalg.lstsq(C[:, seen] @ P[seen], C @ P, rcond=None)
        scores = (row[seen] - mean[seen]) @ P[seen] @ to_all
        out[i, ~seen] = mean[~seen] + P[~seen] @ scores
    return out


def snv(X):
    return (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, ddof=0, keepdims=True)


def pls(X, y, k):
    mean, level = X.mean(axis=0), y.mean()
    E, f = X - mean, y - level
    W, P, q = [], [], []
    for _ in range(k):
        w = E.T @ f
        w = w / np.linalg.norm(w)
        t = E @ w
        p = E.T @ t / (t @ t)
        q.append(f @ t / (t @ t))
        E = E - np.outer(t, p)
        W.append(w)
        P.append(p)
    W, P = np.array(W).T, np.array(P).T
    b = W @ np.linalg.solve(P.T @ W, np.array(q))
    return lambda new: level + (new - mean) @ b


def means(X, new):
    centre = np.nanmean(X, axis=0)
    return np.where(np.isnan(X), centre, X), np.where(np.isnan(new), centre, new)


def imputer(k, most=500):
    def run(X, new):
        Z, report = iterate(X, k, most)
        reports.append(report)
        return Z, fill(Z, k, new)

    return run


def predict(X, y, new, filled, prep, components):
    Z, N = filled(X, new)
    return pls(prep(Z), y, components)(prep(N))


def crossvalidate(X, y, folds, *rest):
    out = np.empty(len(y))
    for f in range(folds.max() + 1):
        out[folds == f] = predict(X[folds != f], y[folds != f], X[folds == f], *rest)
    return out


rmse = lambda a, b: float(np.sqrt(np.mean((a - b) ** 2)))
reports = []


def small():
    rng = np.random.RandomState(81014)
    full = np.round(rng.randn(36, 2) @ rng.randn(2, 9) + 0.1 * rng.randn(36, 9), 6)
    y = full[:, 2] - 0.25 * full[:, 4]
    X = full.copy()
    X[0::4, 2] = np.nan
    X[3::5, 5] = np.nan
    gaps = np.isnan(X)
    once, first = iterate(X, 2, 1, 1e-14)
    done, report = iterate(X, 2)
    query = 1.15 * full[:4] + 0.01
    query[:, [1, 3, 4]] = np.nan
    folds = np.arange(36) % 3
    reports.clear()
    predicted = crossvalidate(X, y, folds, imputer(2), lambda Z: Z, 2)
    return {
        "full": full.tolist(), "y": y.tolist(),
        "once": {**first, "filled": once[gaps].tolist(), "mean": once.mean(axis=0).tolist()},
        "settled": {**report, "filled": done[gaps].tolist(), "mean": done.mean(axis=0).tolist(), "again": fill(done, 2, X)[gaps].tolist()},
        "newRows": {"filled": fill(full, 2, query).tolist()},
        "folds": {"predicted": predicted.tolist(), "rmse": rmse(predicted, y), "numIterations": [r["numIterations"] for r in reports]},
    }


def beer():
    data = json.loads((ROOT / "web/data/beer.json").read_text())
    X, y = np.array(data["calibration"]["X"], float), np.array(data["calibration"]["y"], float)
    T, u = np.array(data["test"]["X"], float), np.array(data["test"]["y"], float)
    removed = X.copy()
    bands = [{"from": 1, "every": 3, "columns": [300, 400]}, {"from": 0, "every": 4, "columns": [500, 620]}]
    for rows, band in zip((X, T), bands):
        rows[band["from"] :: band["every"], slice(*band["columns"])] = np.nan
    folds, every = np.arange(len(y)) % 5, 37
    out = {"bands": bands, "plsComponents": 4, "every": every, "cases": []}
    for k in (1, 2, 3, 4):
        reports.clear()
        cv = crossvalidate(X, y, folds, imputer(k), snv, 4)
        inner = [r["numIterations"] for r in reports]
        assert all(r["converged"] for r in reports), k
        Z, report = iterate(X, k)
        predicted = predict(X, y, T, imputer(k), snv, 4)
        out["cases"].append({
            "numComponents": k, **report, "filled": Z[np.isnan(X)][::every].tolist(), "newRows": fill(Z, k, T)[np.isnan(T)][::every].tolist(),
            "foldIterations": inner, "crossValidated": cv.tolist(), "rmsecv": rmse(cv, y), "predicted": predicted.tolist(), "rmsep": rmse(predicted, u),
            "fromRemoved": rmse(Z[np.isnan(X)], removed[np.isnan(X)]),
        })
    filled, gaps = means(X, T)[0], np.isnan(X)
    out["columnMeans"] = {"fromRemoved": rmse(filled[gaps], removed[gaps]), "rmsecv": rmse(crossvalidate(X, y, folds, means, snv, 4), y), "rmsep": rmse(predict(X, y, T, means, snv, 4), u)}
    Z, report = iterate(X, 8, 40)
    out["stopped"] = {"numComponents": 8, "maxIterations": 40, **report, "filled": Z[np.isnan(X)][::every].tolist()}
    assert not report["converged"]
    return out


def main() -> None:
    out = {"note": "Independent NumPy calculation; tools/make_impute_reference.py", "small": small(), "beer": beer()}
    target = ROOT / "crates/patworks-core/tests/fixtures/impute_reference.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    for c in out["beer"]["cases"]:
        print({k: v for k, v in c.items() if not isinstance(v, list)}, c["foldIterations"])
    print(out["beer"]["columnMeans"], {k: v for k, v in out["beer"]["stopped"].items() if not isinstance(v, list)})
    print(out["small"]["settled"]["numIterations"], out["small"]["folds"]["numIterations"], out["small"]["folds"]["rmse"])
    print(f"wrote {target.name}, {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

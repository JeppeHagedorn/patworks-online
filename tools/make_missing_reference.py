#!/usr/bin/env python3
"""Independent NumPy reference for missing values in PLS and PLS-DA.

    python3 -I tools/make_missing_reference.py

Written from the definitions, sharing no route with the Rust code:
- PLS: NIPALS with X and Y deflated by every score (Wold), the weight from
  an SVD of E'F, rotations W (P'W)^-1; the engine deflates X'Y only.
- MissingX="em" (Walczak & Massart 2001): gaps start at the column means
  and are replaced by T P' .* std + mean, the centre and scale
  re-estimated every time, until ||new - old|| / ||new|| <= Tolerance; one
  more fit to the completed data gives the model.
- TSR (Arteaga & Ferrer 2002) from its normal equations with the full
  covariance S of the completed, centred and scaled data,
  t = R'S(:,O)R* (R*'S(O,O)R*)^-1 R*'x*; the engine solves by QR with a
  factor of S and never forms S. PMP (Nelson et al. 1996) by
  numpy.linalg.lstsq on the observed loadings.

Cases:
- synthetic, 30 x 12 of rank 3 with 10 % random gaps (numpy RandomState): no
  noise at Tolerance 1e-13, noise 0.05, class indicators, two responses,
  columns over four decades with Scale=true, and "stopped": 20 rows with 2
  components whose imputation has not converged after 500 iterations and
  has left the range of the data (it stands in for the non-converging folds
  of MissingDataFitTest, whose data come from MATLAB's randn);
- beer (web/data/beer.json, raw absorbances): a band missing in five rows,
  the scattered gaps of PATworks' lesson beerImputationCheck,
  mod(7i + j, 19) == 0, on the full axis with 1 to 6 components, the 5
  training folds of i mod 5, and class indicators.

The beer cases store every k-th imputed value and coefficient. Scores are
stored for one response only, where their signs are defined (w = X'y/|X'y|).
Each case records the iteration counts, which must be equal, and tolerances
relative to the largest value: 1e-12 for imputed values, coefficients,
scores and predictions. The largest difference found is 4.5e-14
(coefficients); the rest is room for the rounding of another BLAS in the
SVD, the inverse and the normal equations here.

Writes crates/patworks-core/tests/fixtures/missing_reference.json, read by
crates/patworks-core/tests/missing_reference.rs.
"""
import json
import pathlib

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]


def standardise(M, scale):
    mean = M.mean(axis=0)
    std = M.std(axis=0, ddof=1) if scale else np.ones(M.shape[1])
    return mean, np.where(std == 0, 1.0, std)


def nipals(X, Y, A, scale):
    xm, xs = standardise(X, scale)
    ym, ys = standardise(Y, scale)
    E, F = (X - xm) / xs, (Y - ym) / ys
    W, P, Q, T = [], [], [], []
    for _ in range(A):
        U, _, Vt = np.linalg.svd(E.T @ F, full_matrices=False)
        w = U[:, 0]
        if Vt.shape[1] == 1 and w @ (E.T @ F[:, 0]) < 0:
            w = -w
        t = E @ w
        tt = t @ t
        p, q = E.T @ t / tt, F.T @ t / tt
        E, F = E - np.outer(t, p), F - np.outer(t, q)
        W.append(w), P.append(p), Q.append(q), T.append(t)
    W, P, Q, T = (np.array(v).T for v in (W, P, Q, T))
    R = W @ np.linalg.inv(P.T @ W)
    return {"xm": xm, "xs": xs, "ym": ym, "ys": ys, "P": P, "Q": Q, "T": T, "R": R}


def fit_em(X, Y, A, scale, limit, tol):
    gaps = np.isnan(X)
    Z = np.where(gaps, np.nanmean(X, axis=0), X)
    c, r = np.nonzero(gaps.T)  # column-major order
    old, converged = Z[r, c], False
    for iterations in range(1, limit + 1):
        m = nipals(Z, Y, A, scale)
        new = ((m["T"] @ m["P"].T) * m["xs"] + m["xm"])[r, c]
        change = np.linalg.norm(new - old) / np.linalg.norm(new)
        Z[r, c] = old = new
        if change <= tol:
            converged = True
            break
    m = nipals(Z, Y, A, scale)
    Zc = (Z - m["xm"]) / m["xs"]
    m.update(S=Zc.T @ Zc / (len(Z) - 1), entries=np.stack([r, c], axis=1), imputed=old,
             iterations=iterations, converged=converged, change=change,
             observed=np.nanmax(np.abs(X[:, gaps.any(axis=0)])))
    return m


def scores(m, X, method):
    R, P, S = m["R"], m["P"], m["S"]
    out = []
    for x in (X - m["xm"]) / m["xs"]:
        o = ~np.isnan(x)
        if o.all():
            out.append(x @ R)
        elif method == "pmp":
            out.append(np.linalg.lstsq(P[o], x[o], rcond=None)[0])
        else:
            Ro = R[o]
            out.append(R.T @ S[:, o] @ Ro @ np.linalg.solve(Ro.T @ S[np.ix_(o, o)] @ Ro, Ro.T @ x[o]))
    return np.array(out)


def rows(M):
    """Nested lists with null for NaN."""
    return [[None if np.isnan(v) else float(v) for v in row] for row in np.atleast_2d(M)]


def case(name, data, X, Y, A, Xnew, scale=False, limit=500, tol=1e-8, every=1):
    Y = Y.reshape(len(X), -1)
    m = fit_em(X, Y, A, scale, limit, tol)
    coef = (m["R"] @ m["Q"].T / m["xs"][:, None] * m["ys"]).T  # q x p
    out = {
        "name": name, "data": data, "components": A, "scale": scale, "maxIterations": limit, "tolerance": tol,
        "iterations": m["iterations"], "converged": m["converged"], "numMissing": len(m["imputed"]),
        "maxAbsImputed": float(np.abs(m["imputed"]).max()), "maxAbsObserved": float(m["observed"]),
        "every": every, "entries": m["entries"][::every].tolist(), "imputed": m["imputed"][::every].tolist(),
        "coef": rows(coef[:, ::every]), "tol": 1e-12,
    }
    if m["converged"]:
        out["lastRelativeChange"] = float(m["change"])
    for method in ("tsr", "pmp"):
        T = scores(m, Xnew, method)
        out[method] = {"predictions": rows(T @ m["Q"].T * m["ys"] + m["ym"])}
        if Y.shape[1] == 1:
            out[method]["scores"] = rows(T)
    print(f"{name:14s} {m['iterations']:4d} iterations, converged {m['converged']}, "
          f"largest imputed {out['maxAbsImputed']:.4g}, observed {out['maxAbsObserved']:.4g}")
    return out


def low_rank(seed, noise, n=30, p=12):
    """MissingDataTest's lowRankData, from NumPy's generator."""
    r = np.random.RandomState(seed)
    loadings, offset, size = r.randn(p, 3), 10 + r.randn(p), np.array([5.0, 3, 2])
    T, Tnew = r.randn(n, 3) * size, r.randn(6, 3) * size
    X = T @ loadings.T + offset + noise * r.randn(n, p)
    Xnew = Tnew @ loadings.T + offset + noise * r.randn(6, p)
    return X, Xnew, T @ [1, -0.5, 0.25] + noise * r.randn(n)


def random_gaps(X, fraction, seed):
    """MissingDataFitTest's mcarMask."""
    g = np.random.RandomState(seed).random_sample(X.shape[::-1]).T < fraction
    g[g.all(axis=1), 0] = False
    g[0, g.all(axis=0)] = False
    return np.where(g, np.nan, X)


def synthetic():
    sets, cases = {}, []

    def add(name, X, Y, A, Xnew, **options):
        key = f"synthetic:{name}"
        sets[name] = {"X": rows(X), "Y": rows(Y.reshape(len(X), -1)), "Xnew": rows(Xnew)}
        cases.append(case(name, key, X, Y, A, Xnew, **options))

    def two_gaps(Xnew):
        q = Xnew.copy()
        q[0, [1, 4]] = q[1, 8:11] = np.nan
        return q

    X, Xnew, y = low_rank(42, 0.0)
    add("exact", random_gaps(X, 0.1, 11), y, 3, two_gaps(Xnew), limit=20000, tol=1e-13)
    sets["exact"]["complete"] = rows(X)
    X, Xnew, y = low_rank(42, 0.05)
    G, Q = random_gaps(X, 0.1, 3), two_gaps(Xnew)
    add("noisy", G, y, 3, Q)
    add("indicators", G, np.eye(2)[(X[:, 0] > np.median(X[:, 0])).astype(int)], 3, Q)
    add("two", G, np.stack([y, X[:, 3] - 2 * X[:, 7]], axis=1), 3, Q)
    decades = 10.0 ** (np.arange(12) % 5 - 2)
    add("scaled2", G * decades, y, 2, Q * decades, scale=True)
    add("scaled3", G * decades, y, 3, Q * decades, scale=True)
    add("scaledTwo", G * decades, np.stack([y, 100 * X[:, 3]], axis=1), 2, Q * decades, scale=True)
    X, _, y = low_rank(1, 0.05)
    G, fold = random_gaps(X, 0.1, 3), np.arange(30) % 3
    add("stopped", G[fold != 1], y[fold != 1], 2, G[fold == 1])
    return sets, cases


def beer():
    data = json.loads((ROOT / "web/data/beer.json").read_text())
    X, y = np.array(data["calibration"]["X"], float), np.array(data["calibration"]["y"], float)
    T = np.array(data["test"]["X"], float)
    out = []
    band, new = X.copy(), T.copy()
    band[1:6, 199:230] = np.nan
    new[:3, 99:140] = np.nan
    out.append(case("beer_band", "beer:band", band, y, 4, new, every=11))
    i, j = np.indices(X.shape)
    G, new = np.where((7 * (i + 1) + j + 1) % 19 == 0, np.nan, X), T.copy()
    new[::2, ::17] = np.nan
    for A in (1, 2, 3, 4, 6):
        out.append(case(f"beer_lesson{A}", "beer:lesson", G, y, A, new, every=11))
    fold = np.arange(40) % 5
    for k in range(5):
        out.append(case(f"beer_fold{k}", f"beer:fold{k}", G[fold != k], y[fold != k], 3, G[fold == k], every=11))
    out.append(case("beer_classes", "beer:classes", G, np.eye(2)[(y > np.median(y)).astype(int)], 3, new, every=11))
    return out


def main():
    sets, cases = synthetic()
    out = {"generator": "tools/make_missing_reference.py", "numpy": np.__version__,
           "synthetic": sets, "cases": cases + beer()}
    target = ROOT / "crates/patworks-core/tests/fixtures/missing_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

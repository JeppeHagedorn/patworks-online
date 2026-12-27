#!/usr/bin/env python3
"""Maximum likelihood PCA calculated again in NumPy and SciPy, from its definition.

    python3 -I tools/make_mlpca_reference.py
    python3 -I tools/make_mlpca_reference.py --how-often    how often two starts miss the best (100 matrices, prints only)

Written from Wentzell, Andrews, Hamilton, Faber and Kowalski (1997), not from
this repository's code or PATworks':

* the model T V' of rank R minimises sum(((X - T V') / S)^2). Here that sum is
  minimised over all entries of T and V at once, by SciPy's Levenberg-Marquardt
  from 16 random starts; the least one counts;
* where S is one number per row times one per column, X / S is an ordinary
  matrix with equal errors, and its truncated singular value decomposition,
  multiplied by S again, is the optimum itself (Eckart and Young);
* the loadings and the lengths of the scores are the singular vectors and
  values of the model matrix;
* scores of new rows: numpy.linalg.lstsq of every row by itself;
* the sum after every iteration, and how many there are, from an own loop of
  the alternation with one QR per row and per column, from the
  start and with the stopping rule of PATworks' help text; and the same from
  the second start, the singular vectors of X / S.

Three matrices of 16 x 7: errors that grow with the signal; errors that are
one number per row times one per column; and errors over two and a half
decades, where the first start ends in a poorer place than the second, and the
second in the best one.
Writes crates/patworks-core/tests/fixtures/mlpca_reference.json, read by
crates/patworks-core/tests/mlpca_models.rs and tools/check_multiway.mjs.
"""
import json
import pathlib
import sys

import numpy as np
import scipy
from scipy.optimize import least_squares


def squares(x, s, model):
    return float((((x - model) / s) ** 2).sum())


def direct(x, s, rank, r, starts=16):
    """The least sum of squares over T and V, and its model matrix."""
    n, p = x.shape

    def parts(theta):
        return theta[: n * rank].reshape(n, rank), theta[n * rank :].reshape(p, rank)

    def residuals(theta):
        t, v = parts(theta)
        return ((t @ v.T - x) / s).ravel()

    def jacobian(theta):
        t, v = parts(theta)
        out = np.zeros((n, p, theta.size))
        for i in range(n):
            out[i, :, i * rank : (i + 1) * rank] = v / s[i][:, None]
        for j in range(p):
            out[:, j, n * rank + j * rank : n * rank + (j + 1) * rank] = t / s[:, j][:, None]
        return out.reshape(n * p, -1)

    found = []
    for _ in range(starts):
        start = r.standard_normal((n + p) * rank) * np.sqrt(np.abs(x).max())
        fit = least_squares(residuals, start, jac=jacobian, method="lm", x_scale="jac", xtol=1e-15, ftol=1e-15, gtol=1e-15, max_nfev=1500)
        t, v = parts(fit.x)
        found.append((squares(x, s, t @ v.T), t @ v.T))
    found.sort(key=lambda f: f[0])
    return found


def project(y, b, s):
    """Every row of y on the columns of b, with its own weights."""
    return np.array([np.linalg.lstsq(b / e[:, None], row / e, rcond=None)[0] for row, e in zip(y, s)])


def together(y, b, s):
    """The same as project() by one QR per row, all at once."""
    q, r = np.linalg.qr(b[None] / s[:, :, None])
    return np.linalg.solve(r, np.einsum("ijk,ij->ik", q, y / s)[:, :, None])[:, :, 0]


def alternate(x, s, v, tolerance=1e-10, limit=1000):
    t = together(x, v, s)
    history = [squares(x, s, t @ v.T)]
    for _ in range(limit):
        v = np.linalg.qr(together(x.T, t, s.T))[0]
        t = together(x, v, s)
        history.append(squares(x, s, t @ v.T))
        if history[-1] >= history[-2] * (1 - tolerance):
            break
    return history, t @ v.T


def parts_of(model, rank):
    """Loadings (the largest of each positive) and singular values."""
    v, d = np.linalg.svd(model)[2][:rank].T, np.linalg.svd(model)[1][:rank]
    return v * np.sign(v[np.argmax(np.abs(v), axis=0), range(rank)]), d


def problem(name, x, s, rank, r, new, new_s):
    v = np.linalg.svd(x)[2][:rank].T
    w = np.linalg.svd(x / s)[2][:rank].T
    first, end = alternate(x, s, v)
    second, other = alternate(x, s, w)
    # PATworks runs the second start only if it begins below where the first ended.
    ran = second[0] < first[-1]
    found = direct(x, s, rank, r)
    best, model = found[0]
    loadings, values = parts_of(model, rank)
    pca = squares(x, s, project(x, v, s) @ v.T)
    print(f"{name}: least {best:.10g} (found {sum(f[0] < best * (1 + 1e-9) for f in found)} of {len(found)} times), "
          f"alternation {first[-1]:.10g} in {len(first) - 1}, second start {'' if ran else 'not run, would be '}{second[-1]:.10g} in {len(second) - 1}, PCA's loadings {pca:.6g}")
    return {
        "name": name, "x": x.tolist(), "s": s.tolist(), "numComponents": rank,
        "objective": best, "model": model.tolist(), "loadings": loadings.tolist(), "singularValues": values.tolist(),
        "new": new.tolist(), "newS": new_s.tolist(), "newScores": project(new, loadings, new_s).tolist(),
        "firstStart": first, "secondStart": second if ran else None, "pcaLoadings": pca,
    }


def how_often():
    """The rule of PATworks' help text (the start from X, and from X / S if
    that begins below where the first ended) against eight random starts."""
    r = np.random.default_rng(7)
    n, p = 16, 7
    channel = np.linspace(0, 1, p)
    spectra = np.exp(-(((channel[:, None] - [0.25, 0.6, 0.8]) / [0.2, 0.25, 0.15]) ** 2))
    kinds = {
        "0.01 + 0.08 x the signal": lambda clean: 0.01 + 0.08 * clean,
        "within a factor of 10": lambda clean: 10 ** r.uniform(-1.5, -0.5, (n, p)),
        "within a factor of 300": lambda clean: 10 ** r.uniform(-1.5, 1, (n, p)),
        "within a factor of 3000": lambda clean: 10 ** r.uniform(-2, 1.5, (n, p)),
    }
    for name, errors in kinds.items():
        missed = 0
        for _ in range(25):
            clean = r.uniform(0.2, 2, (n, 3)) @ (spectra * [3, 1.5, 1]).T
            s = errors(clean)
            x = clean + s * r.standard_normal((n, p))
            first = alternate(x, s, np.linalg.svd(x)[2][:2].T)[0]
            second = alternate(x, s, np.linalg.svd(x / s)[2][:2].T)[0]
            end = min(first[-1], second[-1]) if second[0] < first[-1] else first[-1]
            missed += end > direct(x, s, 2, r, starts=8)[0][0] * (1 + 1e-6)
        print(f"standard deviations {name}: the best was missed {missed} times of 25")


def main():
    if "--how-often" in sys.argv:
        return how_often()
    r = np.random.default_rng(20261226)
    n, p = 16, 7
    channel = np.linspace(0, 1, p)
    spectra = np.exp(-(((channel[:, None] - [0.25, 0.6, 0.8]) / [0.2, 0.25, 0.15]) ** 2))
    clean = r.uniform(0.2, 2, (n, 3)) @ (spectra * [3, 1.5, 1]).T
    out = []

    growing = 0.01 + 0.08 * clean
    x = clean + growing * r.standard_normal((n, p))
    new = r.uniform(0.2, 2, (4, 3)) @ (spectra * [3, 1.5, 1]).T
    out.append(problem("errors that grow with the signal", x, growing, 2, r, new, 0.02 + 0.1 * r.random((4, p))))

    product = np.outer(np.geomspace(0.05, 0.5, n), 0.2 + 2 * channel**2)
    x = clean + product * r.standard_normal((n, p))
    out.append(problem("one error per row times one per column", x, product, 3, r, new, 0.02 + 0.1 * r.random((4, p))))
    u, d, v = np.linalg.svd(x / product)
    closed = product * ((u[:, :3] * d[:3]) @ v[:3])
    assert abs(squares(x, product, closed) / out[-1]["objective"] - 1) < 1e-11
    assert np.abs(closed - np.array(out[-1]["model"])).max() < 1e-7
    out[-1]["model"], out[-1]["objective"] = closed.tolist(), float((d[3:] ** 2).sum())
    loadings, values = parts_of(closed, 3)
    out[-1].update(loadings=loadings.tolist(), singularValues=values.tolist(), newScores=project(new, loadings, np.array(out[-1]["newS"])).tolist())

    # Errors of wild sizes: draw until the second start wins, and wins for good.
    for tries in range(1, 1000):
        wild = 10 ** r.uniform(-1.5, 1, (n, p))
        x = clean + wild * r.standard_normal((n, p))
        first = alternate(x, wild, np.linalg.svd(x)[2][:2].T)[0]
        second = alternate(x, wild, np.linalg.svd(x / wild)[2][:2].T)[0]
        if len(first) < 900 and len(second) < 900 and second[0] < first[-1] and second[-1] < 0.98 * first[-1]:
            if direct(x, wild, 2, r)[0][0] > second[-1] * (1 - 1e-6):
                break
    else:
        raise SystemExit("no such matrix")
    print(f"errors of wild sizes: draw {tries}")
    out.append(problem("errors of wild sizes", x, wild, 2, r, new, 0.02 + 0.1 * r.random((4, p))))

    path = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/mlpca_reference.json"
    made = f"tools/make_mlpca_reference.py, NumPy {np.__version__}, SciPy {scipy.__version__}"
    path.write_text(json.dumps({"madeBy": made, "problems": out}, separators=(",", ":")) + "\n")
    print(f"wrote {path.name} ({path.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()

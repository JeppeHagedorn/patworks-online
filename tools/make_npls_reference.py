#!/usr/bin/env python3
"""N-PLS calculated again in NumPy and SciPy, from its definitions.

    python3 -I tools/make_npls_reference.py

Written from Bro (1996), de Jong (1998) and Bro, Smilde and de Jong (2001),
not from this repository's code or PATworks':

* the weights of a component maximise the sum over the responses of the
  squared covariances between the score and what is left of the responses,
  over all products of one unit profile per mode. Here that maximum is
  searched for directly, by BFGS over all profiles at once from 20 random
  starts, and the best one is sharpened. (For one response and two modes a
  second calculation, the singular value decomposition of the covariances,
  must agree.);
* the responses that are left are the residuals of a least-squares regression
  on all scores so far (numpy.linalg.lstsq);
* the core is the least-squares solution of vec(X) = (T x W1 x W2 ...) vec(G)
  with the whole Kronecker product written out, and the sum of squares left
  after each component is that of the same regression on the first ones;
* the number of rounds of the alternation between scores and responses is
  counted by an own loop with the stopping rule of PATworks' help text;
* with a mode of size one: PLS2 by NIPALS with deflation of X (Wold);
* cross-validation: a refit without each fold.

The array is an emission by excitation landscape of three fluorescing
compounds in 14 samples with a little noise, two responses; a second array has
four modes. Signs: the largest entry of every profile but the last is positive,
and so is the covariance with the response that has the most left.
Writes crates/patworks-core/tests/fixtures/npls_reference.json, read by
crates/patworks-core/tests/npls_models.rs and tools/check_multiway.mjs.
"""
import json
import pathlib

import numpy as np
import scipy
from scipy.optimize import minimize

LETTERS = "jklm"


def product(profiles):
    """The outer product of one profile per mode."""
    out = np.ones(())
    for p in profiles:
        out = np.multiply.outer(out, p)
    return out


def signed(profiles):
    profiles = [p / np.linalg.norm(p) for p in profiles]
    return [p * np.sign(p[np.argmax(np.abs(p))]) for p in profiles[:-1]] + [profiles[-1]]


def best_weights(z, largest, r):
    """z: responses x modes; the profiles of the largest sum of squared
    covariances; `largest` is the response with the most left."""
    shape = z.shape[1:]
    modes = LETTERS[: len(shape)]
    cuts = np.cumsum(shape)[:-1]

    def loss(theta):
        raw = np.split(theta, cuts)
        lengths = [np.linalg.norm(p) for p in raw]
        w = [p / s for p, s in zip(raw, lengths)]
        each = np.einsum(f"q{modes}," + ",".join(modes) + "->q", z, *w)
        gradient = []
        for m, letter in enumerate(modes):
            rest = [c for c in modes if c != letter]
            g = np.einsum(f"q,q{modes}," + ",".join(rest) + f"->{letter}", each, z, *[w[modes.index(c)] for c in rest])
            gradient.append(-2 * (g - w[m] * (w[m] @ g)) / lengths[m])
        return -(each @ each), np.concatenate(gradient)

    size = (z**2).sum()
    found = []
    for _ in range(20):
        start = np.concatenate([(lambda v: v / np.linalg.norm(v))(r.standard_normal(s)) for s in shape])
        fit = minimize(lambda t: tuple(v / size for v in loss(t)), start, jac=True, method="BFGS", options={"maxiter": 500, "gtol": 1e-8})
        found.append((fit.fun, fit.x))
    lowest = min(found, key=lambda f: f[0])
    w = signed(np.split(lowest[1], cuts))
    # With the others fixed the best profile is an eigenvector.
    for _ in range(300):
        for m, letter in enumerate(modes):
            rest = [c for c in modes if c != letter]
            a = np.einsum(f"q{modes}," + ",".join(rest) + f"->q{letter}", z, *[w[modes.index(c)] for c in rest])
            w[m] = np.linalg.eigh(a.T @ a)[1][:, -1]
    w = signed(w)
    each = np.einsum(f"q{modes}," + ",".join(modes) + "->q", z, *w)
    if each[largest] < 0:
        w[-1] = -w[-1]
    if len(shape) == 2 and z.shape[0] == 1:
        assert abs(np.linalg.svd(z[0])[1][0] - np.linalg.norm(each)) < 1e-12 * np.linalg.norm(each)
    assert each @ each >= -lowest[0] * size * (1 - 1e-12)
    return w


def fit(x, y, components, center, r):
    """x: samples first. Predictions etc. of a model of `components`."""
    mean = x.mean(axis=0) if center else np.zeros(x.shape[1:])
    y_mean = y.mean(axis=0) if center else np.zeros(y.shape[1])
    xc, yc = x - mean, y - y_mean
    residual, weights, left = yc, [], []
    for _ in range(components):
        z = np.tensordot(residual, xc, (0, 0))
        w = best_weights(z, np.argmax((residual**2).sum(axis=0)), r)
        weights.append(w)
        t = np.column_stack([np.tensordot(xc, product(v), x.ndim - 1) for v in weights])
        residual = yc - t @ np.linalg.lstsq(t, yc, rcond=None)[0]
        left.append(float((residual**2).sum()))
    b = np.linalg.lstsq(t, yc, rcond=None)[0]
    return {"mean": mean, "yMean": y_mean, "weights": weights, "scores": t, "b": b, "yLeft": left, "xc": xc}


def predict(model, x):
    t = np.column_stack([np.tensordot(x - model["mean"], product(w), x.ndim - 1) for w in model["weights"]])
    return t, t @ model["b"] + model["yMean"]


def core(model):
    """The least-squares core, and the sum of squares after each component."""
    xc, t = model["xc"], model["scores"]
    left = []
    for a in range(1, t.shape[1] + 1):
        design = t[:, :a]
        for m in range(xc.ndim - 1):
            design = np.kron(design, np.column_stack([w[m] for w in model["weights"][:a]]))
        g = np.linalg.lstsq(design, xc.ravel(), rcond=None)[0]
        left.append(float(((xc.ravel() - design @ g) ** 2).sum()))
    return g.reshape((t.shape[1],) * xc.ndim), left


def rounds(x, y, components, tolerance=1e-8, limit=200):
    """How often each component goes round, by the stopping rule: the score
    moves by at most `tolerance` of its length. Two feature modes."""
    xc, yc = x - x.mean(axis=0), y - y.mean(axis=0)
    residual, scores, counts = yc, [], []
    for _ in range(components):
        u, before = residual[:, np.argmax((residual**2).sum(axis=0))], None
        for count in range(1, limit + 1):
            a, _, b = np.linalg.svd(np.tensordot(u, xc, (0, 0)))
            t = np.einsum("ijk,j,k->i", xc, a[:, 0], b[0])
            if before is not None and min(np.linalg.norm(t - before), np.linalg.norm(t + before)) <= tolerance * np.linalg.norm(t):
                break
            before = t
            u = residual @ (residual.T @ t)
        counts.append(count)
        scores.append(t)
        s = np.column_stack(scores)
        residual = yc - s @ np.linalg.lstsq(s, yc, rcond=None)[0]
    return counts


def pls2(x, y, components, new):
    """NIPALS with deflation of X; the first weights from an SVD."""
    mx, my = x.mean(axis=0), y.mean(axis=0)
    e, f = x - mx, y - my
    w, p, q = [], [], []
    for _ in range(components):
        a = np.linalg.svd(e.T @ f)[0][:, 0]
        t = e @ a
        w.append(a)
        p.append(e.T @ t / (t @ t))
        q.append(f.T @ t / (t @ t))
        e, f = e - np.outer(t, p[-1]), f - np.outer(t, q[-1])
    w, p, q = (np.column_stack(v) for v in (w, p, q))
    return (new - mx) @ w @ np.linalg.solve(p.T @ w, q.T) + my


def compounds(r, samples):
    j, k = np.arange(9.0), np.arange(7.0)
    emission = np.column_stack([np.exp(-((j - c) ** 2) / s) for c, s in ((2, 5), (4, 8), (6.5, 4))])
    excitation = np.column_stack([np.exp(-((k - c) ** 2) / s) for c, s in ((1, 4), (3, 3), (5, 6))])
    amounts = r.uniform(0.5, 3, (samples, 3))
    x = np.einsum("ir,jr,kr->ijk", amounts, emission, excitation) + 0.4 + 0.02 * r.standard_normal((samples, 9, 7))
    y = np.column_stack([amounts @ [1, 0.2, 0], amounts @ [0, -0.5, 1.5]]) + 0.03 * r.standard_normal((samples, 2))
    return x, y


def main() -> None:
    r = np.random.RandomState(1996)
    x, y = compounds(r, 14)
    new, _ = compounds(r, 5)
    a, b, c = np.linspace(-1, 1, 5), np.linspace(0, 1, 4), np.array([1, 0.4, -0.7])
    amounts, more = r.uniform(-1, 2, (12, 2)), r.uniform(-1, 2, (3, 2))
    pair = lambda t: (np.einsum("i,j,k,l->ijkl", t[:, 0], np.exp(-(a**2)), 1 + b, c)
                      + np.einsum("i,j,k,l->ijkl", t[:, 1], np.sin(2 * a), np.cos(3 * b), c[::-1] + 1))
    x4 = pair(amounts) + 0.05 * r.standard_normal((12, 5, 4, 3))
    new4 = pair(more) + 0.05 * r.standard_normal((3, 5, 4, 3))
    y4 = (amounts @ [1.0, -2.0] + 0.02 * r.standard_normal(12))[:, None]

    def array(v):
        return {"data": v.ravel().tolist(), "shape": list(v.shape)}

    models = []
    for name, xs, ys, news, components, center in (
        ("one response", x, y[:, :1], new, 3, True),
        ("two responses", x, y, new, 3, True),
        ("two responses, not centered", x, y, new, 2, False),
        ("four modes", x4, y4, new4, 2, True),
    ):
        m = fit(xs, ys, components, center, r)
        t, p = predict(m, news)
        g, left = core(m)
        models.append({
            "name": name, "array": "x4" if xs is x4 else "x", "new": "new4" if xs is x4 else "new", "responses": ys.shape[1],
            "options": {"numComponents": components, "center": center},
            "weights": [np.column_stack([w[mode] for w in m["weights"]]).tolist() for mode in range(xs.ndim - 1)],
            "scores": m["scores"].tolist(), "newScores": t.tolist(), "predictions": p.tolist(), "fitted": predict(m, xs)[1].tolist(),
            "yResidualSumSquares": m["yLeft"], "xResidualSumSquares": left, "core": array(g),
        })
    folds = np.arange(14) % 4
    held = np.empty_like(y)
    for f in range(4):
        held[folds == f] = predict(fit(x[folds != f], y[folds != f], 2, True, r), x[folds == f])[1]
    flat = x[:, :, 3]
    out = {
        "note": f"tools/make_npls_reference.py, NumPy {np.__version__}, SciPy {scipy.__version__}",
        "x": array(x), "y": y.tolist(), "new": array(new), "x4": array(x4), "y4": y4.tolist(), "new4": array(new4),
        "models": models,
        "rounds": {"numComponents": 3, "counts": rounds(x, y, 3)},
        "pls2": {"x": array(flat), "new": array(new[:, :, 3]), "predictions": {str(k): pls2(flat, y, k, new[:, :, 3]).tolist() for k in (1, 2, 4)}},
        "crossValidation": {"numComponents": 2, "foldIds": folds.tolist(), "predictions": held.tolist(),
                            "rmse": np.sqrt(((held - y) ** 2).mean(axis=0)).tolist(),
                            "foldRmse": [np.sqrt(((held - y)[folds == f] ** 2).mean(axis=0)).mean().item() for f in range(4)]},
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/npls_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")).replace('{"name"', '\n{"name"') + "\n")
    print(f"wrote {target.name}: {len(models)} models, rounds {out['rounds']['counts']}")


if __name__ == "__main__":
    main()

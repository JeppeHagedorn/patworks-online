#!/usr/bin/env python3
"""Independent reference for the predictor envelope, in 40-digit arithmetic.

    python3 -I tools/make_envelope_reference.py      (about a minute)

Writes crates/patworks-core/tests/fixtures/envelope_reference.json, read by
crates/patworks-core/tests/envelope.rs and tools/check_envelope.mjs. Nothing
here shares code with the Rust port. It is written from the definition (Cook,
Helland and Su 2013) and from what the help text of PATworks'
PredictorEnvelope fixes: the cosine basis, the n divisor, the ridge, the two
starts, the step rule and the stopping rule.

  search   in the coordinates of the cosine coefficients, with the dense
           covariances S_X and S_X|Y and an explicit inverse, by mpmath with
           40 digits. (The port turns to the coordinates in which S_X is
           diagonal, and works with 16.) The descent does not depend on that
           turn, so the path of the objective, the regression vector and the
           predictions must be the same. The digits are needed: the eigenvalues
           of S_X on beer span eight to nine decades and the steps carry
           rounding on, so that the same descent in NumPy's doubles is up to
           3e-5 off in the objective, by another amount in every rotation of
           the coordinates.
  optimum  scipy.optimize.minimize (BFGS) goes on from where the descent ends,
           over all matrices A with G = qr(A). On the small data of PATworks'
           test (three variables) the descent settles, and there must be no
           lower point nearby. On beer it does not settle in the steps it is
           given, and how much lower BFGS comes is recorded: that is what the
           warning of the port is about.
  beer     web/data/beer.json: 40 calibration and 20 test rows, 926 variables.
  small    x = [sin(a), cos(2a), mod(a, 5)], y = x * [2, -0.4, 1]' + 0.1 cos(a)
           for a = 1..32, as example() in PATworks' Calibration016Test.
"""
import json
import pathlib

import mpmath as mp
import numpy as np
import scipy.optimize

ROOT = pathlib.Path(__file__).resolve().parent.parent
mp.mp.dps = 40


def cosine_basis(p, k):
    """The orthonormal DCT-II functions 0..k-1 on p points; all of them when k = p."""
    return mp.matrix([[mp.sqrt(mp.mpf(1 if j == 0 else 2) / p) * mp.cos((2 * i + 1) * mp.pi * j / (2 * p)) for j in range(k)] for i in range(p)])


def covariances(X, y, k):
    n, p = len(X), len(X[0])
    mean = [mp.fsum(row[j] for row in X) / n for j in range(p)]
    functions = cosine_basis(p, k)
    Z = mp.matrix([[mp.fdot((row[j] - mean[j], functions[j, c]) for j in range(p)) for c in range(k)] for row in X])
    level = mp.fsum(y) / n
    e = mp.matrix([v - level for v in y])
    S = Z.T * Z / n
    c = Z.T * e / n
    values, vectors = mp.eigsy(S)
    order = sorted(range(k), key=lambda i: -values[i])
    assert values[order[-1]] > max(n, k) * mp.mpf(2) ** -52 * values[order[0]], "a direction would be left out"
    given = S - c * c.T / (mp.fsum(v * v for v in e) / n)
    for i in range(k):
        given[i, i] += values[order[0]] * mp.mpf("1e-12")
    principal = mp.matrix(k, k)
    for a, b in enumerate(order):
        for i in range(k):
            principal[i, a] = vectors[i, b]
    return {"mean": mean, "level": level, "functions": functions, "S": S, "given": given, "inverse": mp.inverse(S), "c": c, "principal": principal}


def log_det(A):
    L = mp.cholesky((A + A.T) / 2)
    return 2 * mp.fsum(mp.log(L[i, i]) for i in range(A.rows))


def objective(G, given, inverse):
    return log_det(G.T * given * G) + log_det(G.T * inverse * G)


def orthonormal(A):
    """Gram-Schmidt: the columns of qr(A) but for their signs, on which nothing depends."""
    Q = A.copy()
    for a in range(A.cols):
        for b in range(a):
            along = mp.fdot((Q[i, b], Q[i, a]) for i in range(A.rows))
            for i in range(A.rows):
                Q[i, a] -= along * Q[i, b]
        size = mp.sqrt(mp.fsum(Q[i, a] ** 2 for i in range(A.rows)))
        for i in range(A.rows):
            Q[i, a] /= size
    return Q


def descent(model, u, iterations):
    given, inverse, k = model["given"], model["inverse"], model["S"].rows
    best = None
    for start in (mp.lu_solve(model["S"], model["c"]), model["c"]):
        A = mp.matrix(k, u)
        for i in range(k):
            A[i, 0] = start[i]
            for a in range(1, u):
                A[i, a] = model["principal"][i, a - 1]
        G = orthonormal(A)
        loss = objective(G, given, inverse)
        if best is None or loss < best[1]:
            best = (G, loss)
    G, loss = best
    path = [loss]
    for _ in range(iterations):
        D = 2 * (given * G * mp.inverse(G.T * given * G) + inverse * G * mp.inverse(G.T * inverse * G))
        D = D - G * (G.T * D)
        size = mp.sqrt(mp.fsum(D[i, j] ** 2 for i in range(k) for j in range(u)))
        if size < mp.mpf("1e-8"):
            return G, path, True
        step = min(mp.mpf(1), 1 / size)
        for _ in range(32):
            there = orthonormal(G - step * D)
            value = objective(there, given, inverse)
            if value < loss - mp.mpf("1e-4") * step * size**2:
                break
            step /= 2
        else:
            return G, path, True
        G, loss = there, value
        path.append(loss)
    return G, path, False


def lower(G, given, inverse):
    """The objective after SciPy's BFGS from G, in doubles."""
    G, given, inverse = (np.array(m.tolist(), dtype=float) for m in (G, given, inverse))

    def value(a):
        A = a.reshape(G.shape)
        # f(qr(A)) = log|A'MA| + log|A'NA| - 2 log|A'A|, and its gradient.
        parts = [(1, given), (1, inverse), (-2, np.eye(len(G)))]
        loss = sum(sign * np.linalg.slogdet(A.T @ S @ A)[1] for sign, S in parts)
        gradient = sum(sign * 2 * S @ A @ np.linalg.inv(A.T @ S @ A) for sign, S in parts)
        return loss, gradient.ravel()

    return float(scipy.optimize.minimize(value, G.ravel(), jac=True, method="BFGS", options={"gtol": 1e-9, "maxiter": 2000}).fun)


def case(data, X, y, new, truth, u, k, iterations, models):
    model = models.setdefault((data, k), None) or covariances(X, y, k)
    models[data, k] = model
    G, path, settled = descent(model, u, iterations)
    slope = G * mp.lu_solve(G.T * model["S"] * G, G.T * model["c"])
    coefficients = [mp.fdot((model["functions"][j, c], slope[c]) for c in range(k)) for j in range(len(X[0]))]
    predicted = [model["level"] + mp.fdot((row[j] - model["mean"][j], coefficients[j]) for j in range(len(row))) for row in new]
    further = lower(G, model["given"], model["inverse"])
    rmse = np.sqrt(np.mean([float(a - b) ** 2 for a, b in zip(predicted, truth)]))
    print(f"{data}: dimension {u}, {k} functions, {len(path) - 1} of {iterations} steps, settled {settled}, objective {float(path[-1]):.6f}, BFGS from there {further:.6f}, RMSE {rmse:.4f}", flush=True)
    steps = sorted({*range(min(20, len(path))), *range(0, len(path), max(1, len(path) // 20)), len(path) - 1})
    return {
        "data": data, "dimension": u, "numBasis": k, "maxIterations": iterations, "steps": len(path) - 1, "converged": settled,
        "objectiveSteps": steps, "objective": [float(path[i]) for i in steps], "objectiveBFGS": further,
        "coefficients": [float(v) for v in coefficients], "predicted": [float(v) for v in predicted],
    }


def exact(rows):
    """The doubles the port reads, as they are."""
    return [[mp.mpf(float(v)) for v in row] for row in rows]


def main():
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X, new = exact(beer["calibration"]["X"]), exact(beer["test"]["X"])
    [y], [truth] = exact([beer["calibration"]["y"]]), exact([beer["test"]["y"]])
    a = np.arange(1.0, 33.0)
    small = np.column_stack([np.sin(a), np.cos(2 * a), np.mod(a, 5)])
    [answer] = exact([small @ np.array([2, -0.4, 1]) + 0.1 * np.cos(a)])
    small = exact(small)
    models = {}
    cases = [case("beer", X, y, new, truth, *sizes, models) for sizes in [(1, 24, 100), (2, 24, 100), (3, 24, 100), (5, 24, 100), (2, 8, 100), (1, 8, 1000)]]
    cases += [case("small", small, answer, small, answer, u, 3, 1000, models) for u in (1, 2)]
    out = ROOT / "crates/patworks-core/tests/fixtures/envelope_reference.json"
    out.write_text(json.dumps({"_": "Written by tools/make_envelope_reference.py: the predictor envelope in 40-digit arithmetic, by another way than the port.", "cases": cases}) + "\n")
    print(out.relative_to(ROOT), out.stat().st_size, "bytes")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Independent reference for the support vector machines: libsvm, by scikit-learn.

    python3 -I tools/make_svm_reference.py      (some seconds)

Writes crates/patworks-core/tests/fixtures/svm_reference.json, read by
crates/patworks-core/tests/svm.rs and tools/check_svm.mjs. Nothing here shares
code with the Rust port. scikit-learn's SVC, NuSVC, SVR, NuSVR and OneClassSVM
(the C++ code of libsvm) solve the same problems at a tolerance of 1e-10. What
the port does around the solver (standardising, the response in standard
deviations, the automatic width, the tube of nu-SVR in the units of the
response) is written here anew from the help text of PATworks, with NumPy.

  digits     libsvm keeps its kernel matrix in single precision, so its
             multipliers are good to about 1e-6. Which of them are 0, at the
             bound and between is settled well before that; those between
             then follow from linear equations (`exact`), here in double
             precision.

  objective  the value of the dual problem at libsvm's multipliers, from a
             kernel matrix of our own. The dual problem is convex, so its
             optimum is one number, whatever path a solver takes.
  optimality each solution is held to the optimality conditions of its
             problem, to 1e-8, before it is written.
  widths     PATworks: exp(-|x-z|^2 / (2 s^2)), (x'z / s^2 + c)^d and
             tanh(x'z / s^2 + c); libsvm: exp(-g |x-z|^2), (g x'z + c)^d, so
             g = 1/(2 s^2) or 1/s^2. "auto": the median distance between
             calibration rows divided by sqrt(2).
  classes    each pair of classes is a problem of its own; then votes, the
             tie-break and the labels by the formulas of the help text.
             scikit-learn's SVC on all classes at once (one machine per pair,
             class_weight) must give the same decision values and labels.
  chances    the inner folds are drawn as the port says it does, from NumPy's
             MT19937 (the port's draws are not MATLAB's). Platt's sigmoid is
             the minimum of its loss, found by SciPy. The probabilities of
             three classes are the solution of the linear equations of Wu, Lin
             and Weng (2004), and also what their iteration has when it stops
             at 0.005 / classes, as PATworks' does.
  data       beer (web/data/beer.json: 40 calibration and 20 test rows, 926
             variables) and data drawn here with NumPy's default_rng, in the
             shapes of PATworks' tests (two clouds, three clouds, a noisy sine, one cloud).
"""
import json
import pathlib

import numpy as np
from scipy.optimize import minimize
from scipy.spatial.distance import cdist, pdist
from sklearn import __version__ as sklearn_version
from sklearn.svm import SVC, SVR, NuSVC, NuSVR, OneClassSVM

ROOT = pathlib.Path(__file__).resolve().parent.parent
TOLERANCE = 1e-10
CLOSE = 1e-8
SINGLE = 1e-4  # libsvm's own multipliers against the exact ones


def kernel(A, B, kind, s=None, degree=3, coef0=1.0):
    if kind == "linear":
        return A @ B.T
    if kind == "rbf":
        return np.exp(-cdist(A, B, "sqeuclidean") / (2 * s**2))
    return (A @ B.T / s**2 + coef0) ** degree


def libsvm(kind, s=None, degree=3, coef0=1.0):
    """The same kernel as scikit-learn's options."""
    shared = {"tol": TOLERANCE, "cache_size": 500, "shrinking": False}
    if kind == "linear":
        return shared | {"kernel": "linear"}
    if kind == "rbf":
        return shared | {"kernel": "rbf", "gamma": 1 / (2 * s**2)}
    return shared | {"kernel": "poly", "gamma": 1 / s**2, "degree": degree, "coef0": coef0}


def median_width(Z):
    return np.median(pdist(Z)) / np.sqrt(2)


def standardised(X, scale):
    if not scale:
        return np.zeros(X.shape[1]), np.ones(X.shape[1])
    return X.mean(axis=0), X.std(axis=0, ddof=1)


def full(n, places, values):
    out = np.zeros(n)
    out[places] = values
    return out


def in_box(value, lower, upper, slack=1e-9):
    return (value > lower + slack * (upper - lower)) & (value < upper - slack * (upper - lower))


def exact(K, b, limit, target, sides=None, size=None):
    """The signed multipliers b with those inside the box recomputed: K b + bias = target on
    their rows (minus h * sides, where h is unknown too) with the sum of b (and that of |b|, `size`) kept."""
    n = len(b)
    free = np.flatnonzero(in_box(np.abs(b), 0, limit))
    held = np.where(in_box(np.abs(b), 0, limit), 0, np.where(np.abs(b) < np.asarray(limit) / 2, 0, np.sign(b) * limit))
    k = len(free)
    unknown = [np.ones(k)] + ([] if sides is None else [sides[free]])
    A = np.block([[K[np.ix_(free, free)], np.array(unknown).T], [np.array(unknown), np.zeros((len(unknown), len(unknown)))]])
    known = [target[free] - K[free] @ held, [round(b.sum(), 6) - held.sum()]] + ([] if sides is None else [[size - np.abs(held).sum()]])
    solution = np.linalg.lstsq(A, np.concatenate(known), rcond=None)[0]
    out = held.copy()
    out[free] = solution[:k]
    assert np.abs(out - b).max() < SINGLE * max(1, np.max(limit)), "the exact multipliers are not those of libsvm"
    return out, solution[k], solution[k + 1] if sides is not None else None


# ---------------------------------------------------------------- two classes


def c_solution(X, y, C, options):
    """min 0.5 a'Qa - sum(a), 0 <= a <= C (one per row), y'a = 0: a y, the offset and the objective."""
    cost = np.ones(len(y)) * C
    model = SVC(C=1.0, **libsvm(**options)).fit(X, y, sample_weight=cost)
    signed = full(len(y), model.support_, model.dual_coef_[0])
    K = kernel(X, X, **options)
    signed, bias, _ = exact(K, signed, cost, y)
    a = signed * y
    if not in_box(a, 0, cost).any():
        # Every multiplier at an end of its box: any offset between two values is optimal. libsvm takes the middle.
        ends = y - K @ signed
        lower, upper = ((y > 0) == (a <= 0)), ((y > 0) != (a <= 0))
        assert ends[lower].max() < ends[upper].min()
        bias = (ends[lower].max() + ends[upper].min()) / 2
    f = K @ signed + bias
    margin = y * f
    assert abs(signed.sum()) < 1e-9 and (a >= 0).all() and (a <= cost).all()
    assert (margin[a <= 0] > 1 - CLOSE).all() and (margin[a >= cost] < 1 + CLOSE).all()
    assert np.abs(margin[in_box(a, 0, cost)] - 1).max(initial=0) < CLOSE
    return signed, bias, 0.5 * signed @ K @ signed - a.sum()


def c_classifier(X, y, C, options):
    signed, bias, objective = c_solution(X, y, C, options)
    return {"objective": objective, "decision": (kernel(X, X, **options) @ signed + bias).tolist(), "bias": bias}


def nu_solution(X, y, nu, options):
    """As libsvm: min 0.5 a'Qa, 0 <= a <= 1, sum = nu n / 2 in each class: a y, the offset, the objective and the margin."""
    model = NuSVC(nu=nu, **libsvm(**options)).fit(X, y)
    signed = full(len(y), model.support_, model.dual_coef_[0])
    a = signed * y
    r = nu * len(y) / 2 / a[y > 0].sum()  # the multipliers sum to nu n / 2 before the division
    K = kernel(X, X, **options)
    signed = exact(K, r * signed, 1.0, np.zeros(len(y)), y, nu * len(y))[0]
    a = signed * y
    # The margin less the offset in one class and plus the offset in the other: where the class has a
    # multiplier inside its box, that is its level; else half way between what the others allow.
    level = {}
    for side in (1, -1):
        m, inside = (y * (K @ signed))[y == side], a[y == side]
        level[side] = m[in_box(inside, 0, 1)].mean() if in_box(inside, 0, 1).any() else (m[inside >= 1].max() + m[inside <= 0].min()) / 2
    r, bias = (level[1] + level[-1]) / 2, (level[-1] - level[1]) / 2
    f = K @ signed + bias
    margin = y * f
    assert abs(signed.sum()) < 1e-9 and abs(a.sum() - nu * len(y)) < 1e-9
    assert np.abs(margin[in_box(a, 0, 1)] - r).max() < CLOSE and (margin[a <= 0] > r - CLOSE).all() and (margin[a >= 1] < r + CLOSE).all()
    return signed, bias, 0.5 * signed @ K @ signed, r


def nu_classifier(X, y, nu, options):
    signed, bias, objective, r = nu_solution(X, y, nu, options)
    return {"objective": objective, "margin": r, "decision": ((kernel(X, X, **options) @ signed + bias) / r).tolist()}


# --------------------------------------------------------------- more classes


def machine(X, y, cost, nu, options):
    """One pair of classes: a y, the offset, the dual objective (to be maximised) and the margin, of the function with margin 1."""
    if nu is None:
        signed, bias, objective = c_solution(X, y, cost, options)
        return signed, bias, -objective, None
    signed, bias, objective, r = nu_solution(X, y, nu, options)
    return signed / r, bias / r, -objective / r**2, r


def shuffled(draws, count):
    """The order that sorts `count` uniform draws, as the port reads MATLAB's randperm."""
    return np.argsort(draws.random_sample(count), kind="stable")


def inner_folds(codes, pairs, seed):
    """At most five folds for each pair: the rows of either class shuffled and dealt out in turn."""
    draws = np.random.RandomState(seed or 5489)  # MATLAB's seed 0
    out = []
    for pair in pairs:
        sides = codes[np.isin(codes, pair)]
        folds, dealt = np.zeros(len(sides), int), 0
        for side in pair:
            members = np.flatnonzero(sides == side)[shuffled(draws, (sides == side).sum())]
            folds[members] = (dealt + np.arange(len(members))) % min(5, len(sides))
            dealt += len(members)
        out.append(folds)
    return out


def held_out(X, y, cost, nu, options, folds):
    """The decision values, and whether every machine has one optimal offset only (a multiplier inside its box)."""
    f, one = np.zeros(len(y)), True
    for fold in range(folds.max() + 1):
        held, kept = folds == fold, folds != fold
        sizes = (y[kept] > 0).sum(), (y[kept] < 0).sum()
        if min(sizes) == 0:
            f[held] = -1 if sizes[0] == 0 else 1
            continue
        most = None if nu is None else min(nu, 2 * min(sizes) / sum(sizes))
        signed, bias, _, margin = machine(X[kept], y[kept], cost[kept], most, options)
        one &= bool(in_box(np.abs(signed), 0, cost[kept] if nu is None else 1 / margin).any())
        f[held] = kernel(X[held], X[kept], **options) @ signed + bias
    return f, one


def sigmoid(f, y):
    """(A, B) of least -sum(t log p + (1 - t) log(1 - p)), p = 1 / (1 + exp(A f + B)), for Platt's targets t."""
    n, m = (y > 0).sum(), (y < 0).sum()
    target = np.where(y > 0, (n + 1) / (n + 2), 1 / (m + 2))
    log1pexp = lambda v: np.logaddexp(0, v)
    loss = lambda ab: (target * log1pexp(ab[0] * f + ab[1]) + (1 - target) * log1pexp(-ab[0] * f - ab[1])).sum()
    p = lambda ab: 1 / (1 + np.exp(ab[0] * f + ab[1]))
    slope = lambda ab: np.array([((target - p(ab)) * f).sum(), (target - p(ab)).sum()])
    bend = lambda ab: np.array([[(f * f * p(ab) * (1 - p(ab))).sum(), (f * p(ab) * (1 - p(ab))).sum()], [(f * p(ab) * (1 - p(ab))).sum(), (p(ab) * (1 - p(ab))).sum()]])
    ab = minimize(loss, [0, np.log((m + 1) / (n + 1))], jac=slope, hess=bend, method="trust-exact", options={"gtol": 1e-7}).x
    for _ in range(3):  # Newton, down to rounding
        ab = ab - np.linalg.solve(bend(ab), slope(ab))
    assert np.abs(slope(ab)).max() < 1e-10
    return ab


def coupled(r, pairs, count):
    """One row's class probabilities from r = P(first | pair): of the linear equations, and of the iteration (Wu, Lin and Weng 2004, Algorithm 2)."""
    R = np.zeros((count, count))
    for value, (i, j) in zip(np.clip(r, 1e-7, 1 - 1e-7), pairs):
        R[i, j], R[j, i] = value, 1 - value
    if count == 2:
        return [R[0, 1], R[1, 0]], [R[0, 1], R[1, 0]]
    Q = np.where(np.eye(count, dtype=bool), (R**2).sum(axis=0), -R.T * R)
    border = np.block([[Q, np.ones((count, 1))], [np.ones((1, count)), np.zeros((1, 1))]])
    exact = np.linalg.solve(border, np.r_[np.zeros(count), 1])[:count]
    p = np.full(count, 1 / count)
    for _ in range(max(100, count)):
        if np.abs(Q @ p - p @ Q @ p).max() < 0.005 / count:
            break
        for t in range(count):
            p[t] = (p @ Q @ p - (Q[t] @ p - Q[t, t] * p[t])) / Q[t, t]
            p /= p.sum()
    return exact.tolist(), p.tolist()


def vector_classifier(X, labels, Xnew, C=1.0, weights=None, nu=None, kind="linear", scale=True, width="auto", degree=3, coef0=1.0, seed=None):
    mean, sd = standardised(X, scale)
    Z, Znew = (X - mean) / sd, (Xnew - mean) / sd
    names, codes = np.unique(labels, return_inverse=True)
    count, sizes = len(names), np.bincount(codes)
    s = None if kind == "linear" else median_width(Z) if width == "auto" else width
    options = {"kind": kind, "s": s, "degree": degree, "coef0": coef0}
    given = np.ones(count) if weights is None else len(codes) / (count * sizes) if isinstance(weights, str) else np.array(weights, float)
    pairs = [(i, j) for i in range(count) for j in range(i + 1, count)]
    machines, columns, chances = [], [], []
    folds = inner_folds(codes, pairs, seed) if seed is not None else None
    for t, pair in enumerate(pairs):
        rows = np.flatnonzero(np.isin(codes, pair))
        y = np.where(codes[rows] == pair[0], 1.0, -1.0)
        cost = C * given[codes[rows]]
        signed, bias, dual, margin = machine(Z[rows], y, cost, nu, options)
        bound = cost if nu is None else np.full(len(rows), 1 / margin)
        f = kernel(Znew, Z[rows], **options) @ signed + bias
        columns.append(f)
        one = {"dualObjective": dual, "oneOffset": bool(in_box(np.abs(signed), 0, bound).any()), "coefficients": full(len(codes), rows, signed).tolist(), "bias": bias, "bounded": int((np.abs(signed) >= bound * (1 - 1e-12)).sum())}
        one |= {} if nu is None else {"margin": margin}
        if seed is not None:
            out_of_fold, certain = held_out(Z[rows], y, cost, nu, options, folds[t])
            a, b = sigmoid(out_of_fold, y)
            one |= {"sigmoid": [a, b], "folds": folds[t].tolist(), "oneOffsetInFolds": certain}
            chances.append(1 / (1 + np.exp(a * f + b)))
        machines.append(one)
    f = np.array(columns).T
    votes, ties = np.zeros((len(Xnew), count)), np.zeros((len(Xnew), count))
    for t, (i, j) in enumerate(pairs):
        votes[:, i] += f[:, t] >= 0
        votes[:, j] += f[:, t] < 0
        ties[:, i] += f[:, t] / (1 + np.abs(f[:, t]))
        ties[:, j] -= f[:, t] / (1 + np.abs(f[:, t]))
    scores = votes + ties / (3 * len(pairs))
    # All classes at once by libsvm. (Of equal votes it takes the first class, so those rows are left out.)
    shared = {"decision_function_shape": "ovo"} | libsvm(**options)
    whole = SVC(C=C, class_weight=dict(enumerate(given)), **shared) if nu is None else NuSVC(nu=nu, **shared)
    whole.fit(Z, codes)
    theirs = whole.decision_function(Znew)
    theirs = -theirs[:, None] if count == 2 else theirs
    assert np.abs(theirs - f).max() < 20 * SINGLE * max(1, np.abs(f).max()), "one machine per pair is not what libsvm does"
    single = np.sort(votes, axis=1)[:, -1] > np.sort(votes, axis=1)[:, -2]
    assert single.sum() > len(single) / 2 and (whole.predict(Znew) == scores.argmax(axis=1))[single].all()
    out = {
        "options": {"kernel": kind, "scale": scale} | ({"boxConstraint": C} if nu is None else {"type": "nu", "nu": nu})
        | ({} if weights is None else {"classWeights": weights}) | ({} if width == "auto" else {"kernelScale": width})
        | ({"degree": degree, "coef0": coef0} if kind == "polynomial" else {}) | ({} if seed is None else {"probability": True, "seed": seed}),
        "kernelScale": s, "weights": given.tolist(), "machines": machines,
        "margins": f.tolist(), "votes": votes.tolist(), "scores": scores.tolist(), "labels": names[scores.argmax(axis=1)].tolist(),
    }
    if seed is not None:
        both = [coupled(row, pairs, count) for row in np.array(chances).T]
        out |= {"equations": [a for a, _ in both], "probabilities": [b for _, b in both]}
    return out


# ----------------------------------------------------------------- regression


def regression(X, y, Xnew, kind="rbf", type="epsilon", C=1.0, epsilon=0.1, nu=0.5, scale=True, width="auto", degree=3, coef0=1.0):
    mean, sd = standardised(X, scale)
    Z, Znew = (X - mean) / sd, (Xnew - mean) / sd
    level, unit = y.mean(), y.std(ddof=1)
    z = (y - level) / unit
    s = None if kind == "linear" else median_width(Z) if width == "auto" else width
    options = {"kind": kind, "s": s, "degree": degree, "coef0": coef0}
    if type == "epsilon":
        model = SVR(C=C, epsilon=epsilon, **libsvm(**options)).fit(Z, z)
    else:
        model = NuSVR(C=C, nu=nu, **libsvm(**options)).fit(Z, z)
    b = full(len(y), model.support_, model.dual_coef_[0])
    K = kernel(Z, Z, **options)
    if type == "epsilon":
        b, bias, _ = exact(K, b, C, z - epsilon * np.sign(b))
    else:  # the half-width that the free multipliers sit on is found with them
        b, bias, epsilon = exact(K, b, C, z, np.sign(b), C * nu * len(y))
        # Both sums are C nu n / 2; a pair (a, a*) above 0 for one row (an epsilon of 0) does not occur here.
        assert epsilon > 1e-6 and abs(np.abs(b).sum() - C * nu * len(y)) < 1e-8
    r = z - K @ b - bias
    assert abs(b.sum()) < 1e-9
    assert (np.abs(r[b == 0]) < epsilon + CLOSE).all()
    assert np.abs(r[in_box(b, 0, C)] - epsilon).max(initial=0) < CLOSE and np.abs(r[in_box(-b, 0, C)] + epsilon).max(initial=0) < CLOSE
    assert (r[b >= C] > epsilon - CLOSE).all() and (r[b <= -C] < -epsilon + CLOSE).all()
    # PATworks' DualObjective, to be maximised: the term of the tube belongs to epsilon-SVR alone.
    dual = z @ b - 0.5 * b @ K @ b - (epsilon * np.abs(b).sum() if type == "epsilon" else 0)
    out = {
        "options": {"kernel": kind, "type": type, "boxConstraint": C, "scale": scale}
        | ({"epsilon": epsilon} if type == "epsilon" else {"nu": nu})
        | ({} if width == "auto" else {"kernelScale": width})
        | ({"degree": degree, "coef0": coef0} if kind == "polynomial" else {}),
        "kernelScale": s, "dualObjective": dual, "coefficients": b.tolist(), "bias": bias,
        "fittedEpsilon": epsilon * unit, "bounded": int((np.abs(b) >= C).sum()),
        "fitted": (level + unit * (K @ b + bias)).tolist(),
        "predictions": (level + unit * (kernel(Znew, Z, **options) @ b + bias)).tolist(),
    }
    if kind == "linear":
        w = (Z.T @ b) / sd * unit
        out |= {"slopeNorm": float(np.linalg.norm(w)), "intercept": level + unit * bias - mean @ w}
    return out


# ------------------------------------------------------------------ one class


def one_class(X, Xnew, nu, kind="rbf", scale=True, width="auto", degree=3, coef0=1.0):
    mean, sd = standardised(X, scale)
    Z, Znew = (X - mean) / sd, (Xnew - mean) / sd
    s = None if kind == "linear" else median_width(Z) if width == "auto" else width
    options = {"kind": kind, "s": s, "degree": degree, "coef0": coef0}
    model = OneClassSVM(nu=nu, **libsvm(**options)).fit(Z)
    a = full(len(X), model.support_, model.dual_coef_[0])
    K = kernel(Z, Z, **options)
    a, minus_rho, _ = exact(K, a, 1.0, np.zeros(len(X)))
    rho = -minus_rho
    f = K @ a - rho
    assert abs(a.sum() - nu * len(X)) < 1e-9
    assert (f[a <= 0] > -CLOSE).all() and (f[a >= 1] < CLOSE).all() and np.abs(f[in_box(a, 0, 1)]).max() < CLOSE
    return {
        "options": {"kernel": kind, "nu": nu, "scale": scale} | ({} if width == "auto" else {"kernelScale": width})
        | ({"degree": degree, "coef0": coef0} if kind == "polynomial" else {}),
        "kernelScale": s, "dualObjective": -0.5 * a @ K @ a, "coefficients": a.tolist(), "rho": rho, "bounded": int((a >= 1).sum()),
        "fitted": f.tolist(), "decision": (kernel(Znew, Z, **options) @ a - rho).tolist(),
    }


def main() -> None:
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X, y = (np.array(beer["calibration"][k]) for k in ("X", "y"))
    Xnew = np.array(beer["test"]["X"])
    rng = np.random.default_rng(11)
    clouds = np.vstack([0.6 * rng.standard_normal((30, 2)) + [-1, -0.5], 0.6 * rng.standard_normal((30, 2)) + [1, 0.5]]).round(6)
    labels = np.repeat([1.0, -1.0], 30)
    x = np.linspace(-1, 1, 40)[:, None]
    wave = (np.sin(3 * x[:, 0]) + 0.1 * rng.standard_normal(40)).round(6)
    grid = np.linspace(-1.2, 1.2, 25)[:, None]
    cloud = rng.standard_normal((200, 2)).round(6)
    around = np.array([[0, 0], [1, 1], [3, 3], [-4, 1], [0.5, -2]], float)

    # Three clouds of unequal size, their rows mixed; and beer in three classes by extract.
    centres = np.array([[-2, 0], [2, 0], [0, 2.5]])
    among = rng.permutation(np.repeat([0, 1, 2], [10, 20, 15]))
    three = (0.9 * rng.standard_normal((45, 2)) + centres[among]).round(6)
    named3 = np.array(["a", "b", "c"])[among]
    between = (1.6 * rng.standard_normal((12, 2)) + [0, 0.8]).round(6)
    extract = np.where(y < 10.6, "low", np.where(y < 11.5, "medium", "high"))
    in_two = named3 != "c"

    rbf = {"kind": "rbf", "s": 1.0}
    machines = [("rbf", rbf, 1.0), ("linear", {"kind": "linear"}, 2.0), ("a cubic polynomial", {"kind": "polynomial", "s": 2.0, "degree": 3, "coef0": 1.0}, 1.0)]
    costs = np.where(labels > 0, 0.4, 2.0) * np.tile([1.0, 0.5, 1.5], 20)
    named = lambda options: {"kernel": options["kind"], "scale": options.get("s", 1.0), "degree": options.get("degree", 3), "coef0": options.get("coef0", 1.0)}
    out = {
        "generator": "tools/make_svm_reference.py", "scikit-learn": sklearn_version, "tolerance": TOLERANCE,
        "clouds": {
            "X": clouds.tolist(), "y": labels.tolist(),
            "cost": [{"name": name, "kernel": named(o), "bound": [C] * 60, **c_classifier(clouds, labels, C, o)} for name, o, C in machines]
            + [{"name": "rbf, a bound for each row", "kernel": named(rbf), "bound": costs.tolist(), **c_classifier(clouds, labels, costs, rbf)}],
            "nu": [{"nu": nu, "kernel": named(rbf), **nu_classifier(clouds, labels, nu, rbf)} for nu in (0.2, 0.4, 0.6)],
        },
        "threeClouds": {
            "X": three.tolist(), "labels": named3.tolist(), "Xnew": between.tolist(),
            "cases": [
                vector_classifier(three, named3, between),
                vector_classifier(three, named3, between, kind="rbf", C=2.0, weights="balanced", seed=2300),
                vector_classifier(three, named3, between, kind="rbf", width=1.5, scale=False, weights=[2.0, 0.5, 1.0]),
                vector_classifier(three, named3, between, kind="polynomial", degree=2, C=0.5),
                vector_classifier(three, named3, between, kind="rbf", nu=0.3, seed=7),
                vector_classifier(three, named3, between, nu=0.5),
            ],
        },
        "twoClouds": {
            "X": three[in_two].tolist(), "labels": named3[in_two].tolist(), "Xnew": between.tolist(),
            "cases": [vector_classifier(three[in_two], named3[in_two], between, C=0.3, seed=0)],
        },
        "wave": {
            "X": x.tolist(), "y": wave.tolist(), "Xnew": grid.tolist(),
            "cases": [
                regression(x, wave, grid, C=5.0, epsilon=0.2, width=0.5, scale=False),
                regression(x, wave, grid, type="nu", nu=0.2, width=0.5, scale=False),
                regression(x, wave, grid, type="nu", nu=0.5, width=0.5, scale=False),
                regression(x, wave, grid, kind="polynomial", degree=2, coef0=0.5, C=2.0),
                regression(x, wave, grid),
            ],
        },
        "beer": {
            "regression": [
                regression(X, y, Xnew),
                regression(X, y, Xnew, C=10.0, epsilon=0.05),
                regression(X, y, Xnew, type="nu", nu=0.3),
                regression(X, y, Xnew, kind="linear", C=0.01),
            ],
            "extract": extract.tolist(),
            "classes": [vector_classifier(X, extract, Xnew, C=0.05), vector_classifier(X, extract, Xnew, kind="rbf", C=5.0, seed=2300)],
            "oneClass": [one_class(X, Xnew, 0.1), one_class(X, Xnew, 0.25, scale=False)],
        },
        "cloud": {
            "X": cloud.tolist(), "Xnew": around.tolist(),
            "cases": [one_class(cloud, around, nu) for nu in (0.05, 0.1, 0.2)]
            + [one_class(cloud, around, 0.123, width=0.7, scale=False), one_class(cloud, around, 0.1, kind="polynomial", degree=2, coef0=1.0, width=1.5)],
        },
    }
    target = ROOT / "crates/patworks-core/tests/fixtures/svm_reference.json"
    target.write_text(json.dumps(out, indent=None, separators=(",", ":")) + "\n")
    print(f"wrote {target.name}: {target.stat().st_size} bytes, scikit-learn {sklearn_version}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Independent reference for the regressors of the family `regression`.

    python3 -I tools/make_regression_reference.py      (under a minute)

Writes crates/patworks-core/tests/fixtures/regression_reference.json, read by
crates/patworks-core/tests/regression.rs and tools/check_regression.mjs.
Nothing here shares code with the Rust port: it is written from the textbook
(Rasmussen and Williams 2006) and from what the help text of PATworks fixes
(standardised variables and response, the starting values, the bounds).

GaussianProcess
  fixed    predictions, their SD and the log marginal likelihood for given
           kernel settings, by a dense inverse and a determinant in 40-digit
           arithmetic (mpmath) on small data, and by eigenvalues in NumPy's
           doubles on beer. Where scikit-learn is there, its
           GaussianProcessRegressor must agree too, or this script stops.
  gradient of the negative log marginal likelihood by central differences with
           a step of 1e-15 in 60-digit arithmetic: exact to all the digits kept.
  search   scipy.optimize (L-BFGS-B, then BFGS without bounds where it ends
           inside them) from the same starts, which NumPy's RandomState draws
           as the port does; and the starts of a second response, which are the
           draws after those.
  beer     web/data/beer.json: 40 calibration and 20 test rows, 926 variables;
           `scores` are the first four principal components after SNV.

ConsistencyRegressor
  cases    predictions of both views, the offset of the second and the pairs
           taken in every round: the objectives in the help text of PATworks
           as stacked least-squares problems in all variables, solved by QR.
           "counts": in mpmath, the spectra times a million as whole numbers.
           Beer, whole or every fourth channel, with the second view of
           other_instrument(); every third of its 40 pairs has a reference.
  pairs    the pairs made up by the network: written from the two losses of
           Goodfellow et al. (2014), differentiated by a complex step instead
           of by hand, with the draws of NumPy's RandomState.

PairedBarlowRegressor
  gradient of the loss at given encoders: the loss written from Zbontar et al.
           (2021), with the correlations of standardised columns and the ridge
           regression solved anew for every encoder, by a complex step: exact
           to rounding, without one line of calculus.
  cases    the descent of the help text (steps of 1/|gradient| at most, halved
           until the loss falls) with that gradient: the loss of every step,
           the coefficients' size and the predictions of both views.
"""
import json
import pathlib

import mpmath as mp
import numpy as np
import scipy.optimize

ROOT = pathlib.Path(__file__).resolve().parent.parent
KERNELS = ["squaredexponential", "matern32", "matern52"]


def smooth(n, seed):
    """The formula of smoothData() in PATworks' GaussianProcessTest, with NumPy's draws."""
    draw = np.random.RandomState(seed)
    x = 2 * draw.random_sample((n, 2)) - 1
    return x, np.sin(2 * x[:, 0]) + 0.5 * x[:, 1] ** 2 + 0.05 * draw.standard_normal(n)


def beer():
    study = json.loads((ROOT / "web/data/beer.json").read_text())
    return [np.array(study[role][name]) for role in ("calibration", "test") for name in ("X", "y")]


def beer_scores():
    X, y, Xt, yt = beer()
    snv = lambda A: (A - A.mean(1, keepdims=True)) / A.std(1, ddof=1, keepdims=True)
    A, B = snv(X), snv(Xt)
    mean = A.mean(0)
    vectors = np.linalg.svd(A - mean, full_matrices=False)[2][:4]
    return (A - mean) @ vectors.T, y, (B - mean) @ vectors.T, yt


# ---------------------------------------------------------- GaussianProcess


def correlation(kind, r, exp=np.exp, sqrt=np.sqrt):
    """Rasmussen and Williams (2006), equations 4.9 and 4.17, at the scaled distance r."""
    if kind == "squaredexponential":
        return exp(-r * r / 2)
    if kind == "matern32":
        return (1 + sqrt(3) * r) * exp(-sqrt(3) * r)
    return (1 + sqrt(5) * r + 5 * r * r / 3) * exp(-sqrt(5) * r)


def covariance(kind, A, B, length):
    A, B = A / length, B / length
    return correlation(kind, np.sqrt(((A[:, None, :] - B[None, :, :]) ** 2).sum(2)))


def exact_likelihood(kind, X, z, theta):
    """-log p(z) in mpmath, by the inverse and the determinant of the covariance."""
    n, p = X.shape
    *length, signal, noise = [mp.exp(t) for t in theta]
    length = length if len(length) > 1 else length * p
    K = mp.matrix(n, n)
    for i in range(n):
        for j in range(n):
            r = mp.sqrt(mp.fsum(((mp.mpf(X[i, d]) - mp.mpf(X[j, d])) / length[d]) ** 2 for d in range(p)))
            K[i, j] = signal**2 * correlation(kind, r, mp.exp, mp.sqrt) + (noise**2 if i == j else 0)
    v = mp.matrix([mp.mpf(a) for a in z])
    return (v.T * mp.inverse(K) * v)[0] / 2 + mp.log(mp.det(K)) / 2 + mp.mpf(n) / 2 * mp.log(2 * mp.pi)


def exact_gradient(kind, X, z, theta):
    h = mp.mpf("1e-15")
    out = []
    for k in range(len(theta)):
        up, down = [mp.mpf(t) for t in theta], [mp.mpf(t) for t in theta]
        up[k] += h
        down[k] -= h
        out.append(float((exact_likelihood(kind, X, z, up) - exact_likelihood(kind, X, z, down)) / (2 * h)))
    return out


def standard(X, Xt, scale):
    mean, sd = (X.mean(0), X.std(0, ddof=1)) if scale else (0, 1)
    return (X - mean) / sd, (Xt - mean) / sd


def median_length(A):
    """The start of the length scale: the median distance between two rows, over the root of 2."""
    distance = np.sqrt(((A[:, None, :] - A[None, :, :]) ** 2).sum(2))
    return float(np.median(distance[np.triu_indices(len(A), 1)]) / np.sqrt(2))


def fixed(kind, X, y, Xt, length, signal, noise, scale):
    """Predictions, SD with and without the noise, log marginal likelihood in response units."""
    A, B = standard(X, Xt, scale)
    mean, sd = y.mean(), y.std(ddof=1)
    z = (y - mean) / sd
    length = median_length(A) if length is None else np.array(length, float)
    values, vectors = np.linalg.eigh(signal**2 * covariance(kind, A, A, length) + noise**2 * np.eye(len(z)))
    K = signal**2 * covariance(kind, B, A, length)
    turned = K @ vectors
    level = mean + sd * (turned @ (vectors.T @ z / values))
    latent = np.maximum(signal**2 - (turned**2 / values).sum(1), 0)
    evidence = -0.5 * ((vectors.T @ z) ** 2 / values).sum() - 0.5 * np.log(values).sum() - len(z) / 2 * np.log(2 * np.pi) - len(z) * np.log(sd)
    return {
        "lengthScale": np.atleast_1d(length).tolist(),
        "predicted": level.tolist(),
        "sd": (sd * np.sqrt(latent + noise**2)).tolist(),
        "sdLatent": (sd * np.sqrt(latent)).tolist(),
        "logMarginalLikelihood": float(evidence),
    }


def with_sklearn(kind, X, y, Xt, found, signal, noise, scale):
    try:
        from sklearn.gaussian_process import GaussianProcessRegressor
        from sklearn.gaussian_process.kernels import RBF, ConstantKernel, Matern, WhiteKernel
    except ImportError:
        return "scikit-learn is not here"
    A, B = standard(X, Xt, scale)
    mean, sd = y.mean(), y.std(ddof=1)
    length = np.array(found["lengthScale"])
    shape = RBF(length) if kind == "squaredexponential" else Matern(length, nu=1.5 if kind == "matern32" else 2.5)
    model = GaussianProcessRegressor(ConstantKernel(signal**2) * shape + WhiteKernel(noise**2), alpha=0, optimizer=None).fit(A, (y - mean) / sd)
    level, spread = model.predict(B, return_std=True)
    evidence = model.log_marginal_likelihood_value_ - len(y) * np.log(sd)
    worst = max(np.abs(mean + sd * level - found["predicted"]).max(), np.abs(sd * spread - found["sd"]).max(), abs(evidence - found["logMarginalLikelihood"]))
    assert worst < 1e-8 * max(1, np.abs(y).max()), (kind, worst)
    return worst


def likelihood(kind, A, z):
    """The function SciPy minimises, with its gradient (eq. 5.9) from the inverse."""
    squares = (A[:, None, :] - A[None, :, :]) ** 2

    def of(theta):
        length, signal, noise = np.exp(theta[:-2]), np.exp(theta[-2]), np.exp(theta[-1])
        scaled = squares / (length if len(length) > 1 else np.repeat(length, A.shape[1])) ** 2
        r = np.sqrt(scaled.sum(2))
        K = signal**2 * correlation(kind, r)
        slope = signal**2 * {"squaredexponential": lambda: np.exp(-r * r / 2), "matern32": lambda: 3 * np.exp(-np.sqrt(3) * r), "matern52": lambda: 5 / 3 * (1 + np.sqrt(5) * r) * np.exp(-np.sqrt(5) * r)}[kind]()
        full = K + noise**2 * np.eye(len(z))
        try:
            np.linalg.cholesky(full)
        except np.linalg.LinAlgError:
            return 1e25, np.zeros(len(theta))
        inverse = np.linalg.inv(full)
        a = inverse @ z
        W = np.outer(a, a) - inverse
        along = [(W * slope * scaled[:, :, d]).sum() for d in range(A.shape[1])]
        along = along if len(length) > 1 else [sum(along)]
        gradient = -0.5 * np.array(along + [2 * (W * K).sum(), 2 * noise**2 * np.trace(W)])
        return 0.5 * z @ a + 0.5 * np.linalg.slogdet(full)[1] + len(z) / 2 * np.log(2 * np.pi), gradient

    return of


def search(kind, X, y, ard, restarts, seed):
    """Each start of the search and the value where SciPy ends from it, and the random starts of a second response (they depend on the spectra and the draws alone)."""
    A, _ = standard(X, X, True)
    z = (y - y.mean()) / y.std(ddof=1)
    count = A.shape[1] if ard else 1
    first = np.log([median_length(A)] * count + [1, 0.1])
    lower = np.concatenate([first[:count] - 7, np.log([1e-3, 1e-4])])
    upper = np.concatenate([first[:count] + 7, np.log([1e3, 10])])
    draw = np.random.RandomState(seed)
    spread = np.array([1.0] * count + [0.5, 1])
    drawn = lambda: [np.clip(first + spread * draw.standard_normal(len(first)), lower, upper) for _ in range(restarts)]
    starts = [np.clip(first, lower, upper)] + drawn()
    of = likelihood(kind, A, z)
    ends = []
    for start in starts:
        end = scipy.optimize.minimize(of, start, jac=True, method="L-BFGS-B", bounds=list(zip(lower, upper)), options={"maxiter": 2000, "ftol": 1e-15, "gtol": 1e-9})
        best = end
        if np.all(end.x > lower + 1e-6) and np.all(end.x < upper - 1e-6):
            more = scipy.optimize.minimize(of, end.x, jac=True, method="BFGS", options={"gtol": 1e-10})
            if more.fun < end.fun and np.all(more.x >= lower) and np.all(more.x <= upper):
                best = more
        ends.append({"start": start.tolist(), "value": float(best.fun), "theta": best.x.tolist()})
    return ends, [start.tolist() for start in drawn()]


def gaussian_process():
    mp.mp.dps = 60
    small, smally = smooth(15, 21)
    query = np.array([[0.1, -0.3], [0.7, 0.2], [-0.9, 0.9], [3.0, -2.0]])
    scores, y, new, _ = beer_scores()
    X, _, Xt, _ = beer()
    out = {"data": {"small": {"X": small.tolist(), "y": smally.tolist(), "new": query.tolist()}, "scores": {"X": scores.tolist(), "y": y.tolist(), "new": new.tolist()}}, "fixed": [], "gradient": [], "search": []}
    data = {"small": (small, smally, query), "scores": (scores, y, new), "beer": (X, y, Xt)}
    cases = [("small", kind, length, 1.3, 0.2, False) for kind in KERNELS for length in ([0.4], [0.7, 1.4])]
    cases += [("scores", kind, length, 1.1, 0.15, True) for kind in KERNELS for length in ([1.5], [0.8, 2, 3, 5])]
    cases += [("beer", kind, None, 1, 0.1, True) for kind in KERNELS]
    for name, kind, length, signal, noise, scale in cases:
        found = fixed(kind, *data[name], length, signal, noise, scale)
        apart = with_sklearn(kind, *data[name], found, signal, noise, scale)
        if name == "small":
            z = (smally - smally.mean()) / smally.std(ddof=1)
            exact = exact_likelihood(kind, small, z, [mp.log(v) for v in [*length, signal, noise]])
            assert abs(-exact - len(z) * mp.log(smally.std(ddof=1)) - found["logMarginalLikelihood"]) < 1e-11
        print(f"fixed {name} {kind} {length}: scikit-learn within {apart}")
        out["fixed"].append({"data": name, "kernel": kind, "ard": length is not None and len(length) > 1, "given": length, "signalSD": signal, "noiseSD": noise, "scale": scale, **found})
    few, fewy = smooth(12, 5)
    z = (fewy - fewy.mean()) / fewy.std(ddof=1)
    out["data"]["few"] = {"X": few.tolist(), "z": z.tolist()}
    for kind in KERNELS:
        for values in ([0.8, 1.1, 0.3], [0.7, 1.4, 1.1, 0.3]):
            theta = [float(np.log(v)) for v in values]
            out["gradient"].append({"kernel": kind, "ard": len(values) > 3, "theta": theta, "value": float(exact_likelihood(kind, few, z, theta)), "gradient": exact_gradient(kind, few, z, theta)})
    for name, kind, ard in [("small", "squaredexponential", False), ("small", "matern52", True), ("scores", "squaredexponential", False), ("scores", "squaredexponential", True), ("scores", "matern32", True), ("scores", "matern52", False)]:
        ends, second = search(kind, *data[name][:2], ard, 2, 2300)
        print(f"search {name} {kind} {'ARD' if ard else 'one length'}: {[round(e['value'], 6) for e in ends]}")
        out["search"].append({"data": name, "kernel": kind, "ard": ard, "ends": ends, "secondStarts": second})
    return out


# ----------------------------------------------------- ConsistencyRegressor


def centred(x, v, y):
    k = np.isfinite(y)
    center = x[k].mean(0)
    return x - center, v - center, y - y[k].mean(), k


def stacked_ridge(parts, penalty, width):
    """The minimiser of sum w |A b - t|^2 + penalty |b|^2 as one least-squares problem, by QR."""
    A = np.vstack([np.sqrt(w) * a for w, a, _ in parts] + [np.sqrt(penalty) * np.eye(width)])
    t = np.concatenate([np.sqrt(w) * t for w, _, t in parts] + [np.zeros(width)])
    Q, R = np.linalg.qr(A)
    return np.linalg.solve(R, Q.T @ t)


def fit_pairs(x, v, y, method="paired", regularization=1e-4, weight=1.0, updates=8, most=np.inf, made=None):
    """The objectives in the help text of PATworks' ConsistencyRegressor, in all variables."""
    a, b, t, k = centred(x, v, y)
    n, p = k.sum(), x.shape[1]
    own = (1 / n, a[k], t[k])
    if method == "paired":
        coef = stacked_ridge([own, (weight / len(x), a - b, np.zeros(len(x)))], regularization, p)
        return coef, 0.0, []
    first, second = a[~k], b[~k]
    if made is not None:
        first, second = np.vstack([first, made[0] - x[k].mean(0)]), np.vstack([second, made[1] - x[k].mean(0)])
    coef, offset, counts = stacked_ridge([own], regularization, p), 0.0, []
    for _ in range(updates):
        label = first @ coef
        take = np.abs(label - (second @ coef + offset)) <= most
        counts.append(int(take.sum()))
        if not take.any() or weight == 0:
            break
        with_offset = np.hstack([second[take], np.ones((take.sum(), 1))])
        both = stacked_ridge([(1 / n, np.hstack([a[k], np.zeros((n, 1))]), t[k]), (weight / take.sum(), with_offset, label[take])], regularization, p + 1)
        coef, offset = both[:p], both[p]
    return coef, float(offset), counts + [0] * (updates - len(counts))


def exact_paired(x, v, y, fresh, regularization=1e-4):
    """fit_pairs(x, v, y) in mpmath, from as many unknowns as rows: b = S'(S S' + l I)^-1 t."""
    k = np.isfinite(y)
    n, pairs = int(k.sum()), len(x)
    mean = [mp.fsum(column) / n for column in x[k].T.tolist()]
    level = mp.fsum(y[k].tolist()) / n
    less = lambda rows: [[mp.mpf(value) - m for value, m in zip(row, mean)] for row in rows.tolist()]
    S = mp.matrix([[value / mp.sqrt(n) for value in row] for row in less(x[k])] + [[mp.mpf(value) / mp.sqrt(pairs) for value in row] for row in (x - v).tolist()])
    t = mp.matrix([(mp.mpf(value) - level) / mp.sqrt(n) for value in y[k].tolist()] + [0] * pairs)
    b = S.T * mp.lu_solve(S * S.T + mp.mpf(regularization) * mp.eye(n + pairs), t)
    return float(mp.norm(b)), [[float(level + mp.fsum(value * c for value, c in zip(row, b))) for row in less(rows)] for rows in fresh]


def slope(loss, at):
    """The gradient of `loss` for every entry of `at`, by a complex step: exact to rounding, without one line of calculus."""
    out = np.zeros_like(at)
    for place in np.ndindex(at.shape):
        moved = at.astype(complex)
        moved[place] += 1e-30j
        out[place] = loss(moved).imag / 1e-30
    return out


def made_pairs(x, v, count, epochs, seed):
    """Pairs of a generative adversarial network (Goodfellow et al. 2014) on standardised PCA
    scores: descent on the two cross-entropies, each differentiated by a complex step."""
    n, p = x.shape
    draw = np.random.RandomState(seed)
    normal = lambda rows, cols: draw.standard_normal(rows * cols).reshape((rows, cols), order="F")
    rows_drawn = lambda k: np.ceil(n * draw.random_sample(k)).astype(int) - 1
    center = x.mean(0)
    u, s, w = np.linalg.svd(x - center, full_matrices=False)
    r = min(8, int((s > max(n, p) * np.spacing(s[0])).sum()))
    signs = np.sign(u[np.abs(u[:, :r]).argmax(0), np.arange(r)])
    scores, decode = u[:, :r] * signs * np.sqrt(n - 1), (s[:r] * signs / np.sqrt(n - 1))[:, None] * w[:r]
    hidden = 2 * r + 4
    g1, g2 = normal(r, hidden) / np.sqrt(r), normal(hidden, r) / np.sqrt(hidden)
    d1, d2 = normal(r, hidden) / np.sqrt(r), normal(hidden, 1) / np.sqrt(hidden)
    logit = lambda z, d1, d2: np.tanh(z @ d1) @ d2
    softplus = lambda z: np.log(1 + np.exp(z))  # -log(1 - sigmoid(z)); -log sigmoid(z) is softplus(-z)
    batch = min(n, 64)
    for _ in range(epochs):
        real, noise = scores[rows_drawn(batch)], normal(batch, r)
        fake = np.tanh(noise @ g1) @ g2
        judge = lambda d1, d2: (softplus(-logit(real, d1, d2)).sum() + softplus(logit(fake, d1, d2)).sum()) / batch
        step1, step2 = slope(lambda d: judge(d, d2), d1), slope(lambda d: judge(d1, d), d2)
        d1, d2 = d1 - 0.025 * step1, d2 - 0.025 * step2
        fool = lambda g1, g2: softplus(-logit(np.tanh(noise @ g1) @ g2, d1, d2)).sum() / batch
        step1, step2 = slope(lambda g: fool(g, g2), g1), slope(lambda g: fool(g1, g), g2)
        g1, g2 = g1 - 0.025 * step1, g2 - 0.025 * step2
    first = center + np.tanh(normal(count, r) @ g1) @ g2 @ decode
    pair = rows_drawn(count)
    return first, first + (v - x)[pair]


def other_instrument(X):
    """A second view of spectra: another gain, a sloping background and a shift by part of a channel."""
    place = np.arange(X.shape[1])
    return 1.02 * X + 0.01 * np.sin(place / 150) + 0.3 * (np.roll(X, 1, axis=1) - X) * (place > 0)


def consistency():
    X, y, Xt, _ = beer()
    few = np.where(np.arange(40) % 3 == 0, y, np.nan)
    second, fresh = other_instrument(X), other_instrument(Xt)
    a = np.arange(1.0, 33)
    small = np.column_stack([np.sin(a), np.cos(2 * a), a % 5])
    smally = np.where(np.arange(32) % 2 == 0, small @ [2, -0.4, 1] + 0.1 * np.cos(a), np.nan)
    moved = small + 0.02 * np.sin(small) + 0.05 * np.sin(np.outer(a, [1, 2, 3]))
    out = {"small": {"X": small.tolist(), "V": moved.tolist(), "y": [None if np.isnan(v) else v for v in smally]}, "cases": [], "pairs": []}
    cases = [
        ("beer", {}),
        ("quarter", {"regularization": 0.01, "consistencyWeight": 100}),
        ("quarter", {"method": "teacher"}),
        ("quarter", {"method": "teacher", "regularization": 0.001, "consistencyWeight": 3, "teacherUpdates": 5, "maxDisagreement": 3.3}),
        ("small", {"regularization": 0.01, "consistencyWeight": 5}),
        ("small", {"method": "teacher", "maxDisagreement": 0.08}),
        ("small", {"method": "teacher", "consistencyWeight": 0}),
        ("small", {"method": "teacher", "syntheticCount": 8, "ganEpochs": 5, "teacherUpdates": 4}),
        ("quarter", {"method": "teacher", "syntheticCount": 20, "ganEpochs": 12, "seed": 7}),
    ]
    for name, o in cases:
        each = 4 if name == "quarter" else 1
        x, v, t = (small, moved, smally) if name == "small" else (X[:, ::each], second[:, ::each], few)
        made = made_pairs(x, v, o["syntheticCount"], o["ganEpochs"], o.get("seed", 271)) if "syntheticCount" in o else None
        coef, offset, counts = fit_pairs(x, v, t, o.get("method", "paired"), o.get("regularization", 1e-4), o.get("consistencyWeight", 1), o.get("teacherUpdates", 8), o.get("maxDisagreement", np.inf), made)
        k = np.isfinite(t)
        level = lambda rows: (t[k].mean() + (rows - x[k].mean(0)) @ coef).tolist()
        one, two = (small, moved) if name == "small" else (Xt[:, ::each], fresh[:, ::each])
        out["cases"].append({"data": name, "options": o, "viewOffset": offset, "pseudoLabelCounts": counts, "norm": float(np.linalg.norm(coef)), "first": level(one), "second": level(two)})
        print(f"consistency {name} {o}: offset {offset:.4f}, accepted {counts}")
        if made is not None and name == "small":
            out["pairs"].append({"options": o, "first": made[0].tolist(), "second": made[1].tolist()})
    # Raw counts: what the penalty adds is lost beside the squares of such numbers.
    counts = lambda rows: np.floor(1e6 * rows[:, ::4] + 0.5)
    norm, (one, two) = exact_paired(counts(X), counts(second), few, [counts(Xt), counts(fresh)])
    coef, _, _ = fit_pairs(counts(X), counts(second), few)
    k = np.isfinite(few)
    apart = np.abs(few[k].mean() + (counts(Xt) - counts(X)[k].mean(0)) @ coef - one).max()
    print(f"consistency counts: the stacked problem within {apart:.1e} of 50 digits")
    out["cases"].append({"data": "counts", "options": {}, "viewOffset": 0.0, "pseudoLabelCounts": [], "norm": norm, "first": one, "second": two})
    return out


# ---------------------------------------------------- PairedBarlowRegressor


def twins(a, b, h, y, redundancy, supervised):
    """The loss as a function of the encoder, for real and complex ones (so no conjugates)."""

    def loss(w):
        za, zb, features = a @ w, b @ w, h @ w
        standard = lambda z: (z - z.mean(0)) / np.sqrt(((z - z.mean(0)) ** 2).sum(0))
        c = standard(za).T @ standard(zb)
        off = ~np.eye(len(c), dtype=bool)
        n = len(y)
        # The least value of |features h - y|^2 / n + 1e-6 |h|^2, written without h's residuals. (Its dual, with n
        # unknowns, has a condition number of 1e6 and was off by 7e-12 in 50 digits; this form by 5e-14.)
        product = features.T @ y / n
        head = np.linalg.solve(features.T @ features / n + 1e-6 * np.eye(len(c)), product)
        return ((1 - np.diag(c)) ** 2).sum() + redundancy * (c[off] ** 2).sum() + supervised * (y @ y / n - product @ head)

    return loss


def fit_twins(x, v, y, dimension=5, basis=24, epochs=80, redundancy=0.05, supervised=1.0):
    n = len(x)
    both = np.vstack([x, v])
    center = both.mean(0)
    u, s, w = np.linalg.svd(both - center, full_matrices=False)
    r = min(basis, int((s > max(both.shape) * np.spacing(s[0])).sum()))
    whitened = u[:, :r] * np.sqrt(2 * n - 1)
    k = np.isfinite(y)
    rows = np.concatenate([np.flatnonzero(k), n + np.flatnonzero(k)])
    labels = np.concatenate([y[k], y[k]])
    mean, sd = labels.mean(), labels.std(ddof=1)
    h = whitened[rows] - whitened[rows].mean(0)
    target = (labels - mean) / sd
    loss = twins(whitened[:n], whitened[n:], h, target, redundancy, supervised)
    encoder = np.eye(r, dimension)
    path = [loss(encoder)]
    for _ in range(epochs):
        g = slope(loss, encoder)
        step = 1 / max(1, np.linalg.norm(g))
        for _ in range(20):
            if loss(encoder - step * g) < path[-1] - 1e-12:
                break
            step /= 2
        else:
            break
        encoder = encoder - step * g
        path.append(loss(encoder))
    features = h @ encoder
    m = len(target)
    head = np.linalg.lstsq(np.vstack([features / np.sqrt(m), 1e-3 * np.eye(dimension)]), np.concatenate([target / np.sqrt(m), np.zeros(dimension)]), rcond=None)[0]
    back = w[:r].T * (np.sqrt(2 * n - 1) / s[:r])
    coef = back @ encoder @ head * sd
    level = lambda new: mean + (new - both[rows].mean(0)) @ coef
    return path, coef, level


def paired_barlow():
    X, y, Xt, _ = beer()
    few = np.where(np.arange(40) % 3 == 0, y, np.nan)
    second, fresh = other_instrument(X), other_instrument(Xt)
    a = np.arange(1.0, 33)
    small = np.column_stack([np.sin(a), np.cos(2 * a), a % 5])
    smally = np.where(np.arange(32) % 2 == 0, small @ [2, -0.4, 1] + 0.1 * np.cos(a), np.nan)
    moved = small + 0.05 * np.sin(small)
    out = {"gradient": [], "small": {"X": small.tolist(), "V": moved.tolist(), "y": [None if np.isnan(v) else v for v in smally]}, "cases": []}
    draw = np.random.RandomState(4)
    for rows, wide, d in [(9, 4, 2), (12, 5, 5), (7, 3, 1)]:
        one, two, h = [draw.standard_normal((n, wide)) for n in (rows, rows, 6)]
        two = one + 0.3 * two
        one, two, h = [z - z.mean(0) for z in (one, two, h)]
        t = draw.standard_normal(6)
        w = draw.standard_normal((wide, d))
        loss = twins(one, two, h, t, 0.05, 0.7)
        out["gradient"].append({"a": one.tolist(), "b": two.tolist(), "h": h.tolist(), "y": t.tolist(), "w": w.tolist(), "redundancy": 0.05, "supervisedWeight": 0.7, "loss": loss(w), "gradient": slope(loss, w).tolist()})
    cases = [
        ("small", {"dimension": 2, "epochs": 20}),
        ("small", {"dimension": 1, "epochs": 400}),
        ("small", {"dimension": 3, "redundancy": 0, "supervisedWeight": 0, "epochs": 10}),
        ("beer", {}),
        ("quarter", {"dimension": 3, "numBasis": 10, "epochs": 40, "redundancy": 0.5, "supervisedWeight": 5}),
        ("quarter", {"dimension": 24, "epochs": 12}),
    ]
    for name, o in cases:
        each = 4 if name == "quarter" else 1
        x, v, t = (small, moved, smally) if name == "small" else (X[:, ::each], second[:, ::each], few)
        path, coef, level = fit_twins(x, v, t, o.get("dimension", 5), o.get("numBasis", 24), o.get("epochs", 80), o.get("redundancy", 0.05), o.get("supervisedWeight", 1))
        one, two = (small, moved) if name == "small" else (Xt[:, ::each], fresh[:, ::each])
        out["cases"].append({"data": name, "options": o, "loss": path, "norm": float(np.linalg.norm(coef)), "first": level(one).tolist(), "second": level(two).tolist()})
        print(f"paired barlow {name} {o}: loss {path[0]:.4f} to {path[-1]:.6f} in {len(path) - 1} steps")
    return out


def main() -> None:
    out = {"note": "Written by tools/make_regression_reference.py (NumPy, SciPy, mpmath).", "gaussianProcess": gaussian_process(), "consistency": consistency(), "pairedBarlow": paired_barlow()}
    target = ROOT / "crates/patworks-core/tests/fixtures/regression_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}, {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

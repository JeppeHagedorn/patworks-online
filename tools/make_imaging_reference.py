#!/usr/bin/env python3
"""Independent reference for the detection functions, with NumPy and SciPy.

    python3 -I tools/make_imaging_reference.py      (half a minute)

Writes crates/patworks-core/tests/fixtures/imaging_reference.json, read by
crates/patworks-core/tests/imaging.rs and tools/check_imaging.mjs. Nothing
here shares code with the Rust port.

  similarity  written from the published definitions, on the covariance itself:
                SAM   cos(angle), the angle as 2 atan2(|u - v|, |u + v|) of the
                      unit vectors (Kruse et al. 1993)
                GSAM  x' W t / sqrt(x' W x * t' W t), W the inverse of
                      S / (its largest eigenvalue) + ridge I, S = numpy.cov
                      of the clutter, solved by Cholesky
                ACE   the same after subtracting the mean of the clutter from x
                      and t (Kraut and Scharf 1999, with its sign)
              (The port takes the directions of the clutter from its SVD and
              forms no covariance.)
              beer    web/data/beer.json: the 20 test spectra against three
                      targets, the 40 calibration spectra as clutter; 926
                      variables, so only the ridge makes S invertible.
              scene   72 made-up pixels of 12 bands: two background materials
                      in changing amounts, noise, and 6 pixels in which 6 % of
                      the light is that of a target. 40 other pixels are the
                      clutter: S has full rank, also without a ridge.
  unmixing    an image of 6 x 8 made-up pixels of 15 bands: three materials in
              known fractions, one pure pixel of each (rows 11, 23 and 38), and
              the same with noise.
                pixels     each pixel's distance from the chosen ones by least
                           squares on their spectra (the port projects on an
                           orthonormal basis)
                fractions  the exact minimum of the constrained least squares:
                           every set of materials in use is solved by its
                           Lagrange equations, and the best without a negative
                           fraction is kept (the port iterates)
                steps      how many steps the accelerated projected gradient of
                           Beck and Teboulle (2009) takes with PATworks' stopping
                           rule, with the projection on the simplex by bisection.
                           Four materials in the noisy image: the fourth is
                           noise, the steps do not settle, and the fractions are
                           those of the last step.
  targetDetection  the whole iteration, from its description in PATworks'
              docs/TARGET_DETECTION.md:
                weights    the covariance of the clutter without its leading
                           directions, from numpy.linalg.eigh, its eigenvalues
                           relative to the largest and not below 1 / MaxCondition,
                           as one bands x bands matrix (the port keeps
                           directions and factors)
                amounts    every set of targets in use, with the background free,
                           by least squares; the best without a negative one
                           (the port projects the background away and takes an
                           active set)
                blanks     the same least squares without the bound
                limit      eigenvalues of the residuals' second moment by SVD,
                           normal and chi-square quantiles of SciPy
              patworks  the scene of PATworks' own tests (imaging_patworks.json).
              image     10 x 14 made-up pixels of 14 bands: two background
                        materials, a sensor band that varies, noise; target A in
                        10 pixels, B in 8, both in 3 of these, another material
                        in 3. A second image, with other pixels, is scored with
                        the model of the first.
              beer      the 40 calibration spectra of web/data/beer.json at every
                        8th wavelength, 5 of them with 4 % of a narrow band: more
                        bands than spectra.
              Calls are one text per target, a figure per pixel: 0 clutter,
              1 possible, 2 detected, 3 no-call. Numbers have 12 digits.
  streaming   16 made-up lines of 12 pixels and 24 bands, whose level drifts from
              line to line; 2 pixels hold something, one of them for 3 lines.
                projection  NumPy's own Mersenne Twister, RandomState(seed)
                background  not updated line by line: the mean and covariance
                            (numpy.cov) of every line that counts, summed with
                            the weight that the later ones leave it
                distance    scipy.spatial.distance.mahalanobis with the inverse
"""
import itertools
import json
import pathlib

import numpy as np
import scipy.linalg
import scipy.spatial.distance
import scipy.stats

ROOT = pathlib.Path(__file__).resolve().parent.parent


def sam(X, T):
    U = X / np.linalg.norm(X, axis=1)[:, None]
    V = T / np.linalg.norm(T, axis=1)[:, None]
    return np.cos([[2 * np.arctan2(np.linalg.norm(u - v), np.linalg.norm(u + v)) for v in V] for u in U])


def whitened(X, T, clutter, ridge, centre):
    S = np.cov(clutter, rowvar=False)
    largest = np.linalg.norm(clutter - clutter.mean(axis=0), 2) ** 2 / (len(clutter) - 1)
    S = S / largest + ridge * np.eye(len(S))
    if centre:
        X, T = X - clutter.mean(axis=0), T - clutter.mean(axis=0)
    factor = scipy.linalg.cho_factor(S)
    WX, WT = scipy.linalg.cho_solve(factor, X.T), scipy.linalg.cho_solve(factor, T.T)
    return (X @ WT) / np.sqrt(np.outer(np.sum(X.T * WX, axis=0), np.sum(T.T * WT, axis=0)))


def scores(X, T, clutter, method, ridge):
    return sam(X, T) if method == "sam" else whitened(X, T, clutter, ridge, method == "ace")


def pixels(rng, count, target=None, planted=()):
    """`count` made-up pixels: two materials in changing amounts, 6 % target in the planted ones."""
    bands = np.linspace(0, 1, 12)
    materials = np.array([0.6 + 0.3 * bands, 0.8 - 0.4 * (bands - 0.5) ** 2 * 4])
    share = rng.uniform(0.2, 0.8, count)
    spectra = share[:, None] * materials[0] + (1 - share[:, None]) * materials[1]
    if target is not None:
        spectra[planted] = 0.94 * spectra[planted] + 0.06 * target
    level = rng.uniform(0.7, 1.3, count)
    return np.round(level[:, None] * (spectra + rng.normal(0, 0.004, spectra.shape)), 5)


def similarity():
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    clutter, X = np.array(beer["calibration"]["X"]), np.array(beer["test"]["X"])
    position = np.linspace(-1, 1, X.shape[1])
    # (The check makes the same three: the mean of the clutter with a band on it, one of the clutter, a slope.)
    T = np.array([clutter.mean(axis=0) + 0.05 * np.exp(-((position - 0.2) / 0.1) ** 2), clutter[7], position])
    out = [{"data": "beer", "targets": "mean of the clutter + 0.05 exp(-((position - 0.2) / 0.1)^2), row 7 of the clutter, position; position from -1 to 1",
            "method": method, "regularization": ridge, "scores": scores(X, T, clutter, method, ridge).tolist()}
           for method, ridge in [("sam", 0), ("gsam", 0.01), ("ace", 0.01), ("ace", 1e-5)]]

    rng = np.random.default_rng(1200)
    target = np.round(np.exp(-((np.linspace(0, 1, 12) - 0.35) / 0.12) ** 2) + 0.2, 5)
    planted = [5, 17, 28, 40, 51, 66]
    X, clutter = pixels(rng, 72, target, planted), pixels(rng, 40)
    T = np.array([target, np.round(np.linspace(1, 0.3, 12), 5)])
    scene = {"X": X.tolist(), "clutter": clutter.tolist(), "targets": T.tolist(), "planted": planted}
    out += [{"data": "scene", "method": method, "regularization": ridge, "scores": scores(X, T, clutter, method, ridge).tolist()}
            for method, ridge in [("sam", 0), ("gsam", 0), ("gsam", 0.01), ("ace", 0), ("ace", 0.01)]]
    for case in out[-5:]:
        first = np.array(case["scores"])[:, 0]
        others = np.delete(first, planted)
        print(f"  {case['method']} ridge {case['regularization']}: planted {first[planted].min():.3f} at least, others {others.max():.3f} at most")
    return scene, out


def farthest(X, count, used):
    """The successive projections among the rows `used`."""
    chosen = []
    for _ in range(count):
        rest = X[used]
        if chosen:
            rest = rest - np.linalg.lstsq(X[chosen].T, X[used].T, rcond=None)[0].T @ X[chosen]
        chosen.append(int(used[np.argmax(np.linalg.norm(rest, axis=1))]))
    return chosen


def fractions(E, z):
    """min |z - a E| with a >= 0 and sum(a) = 1."""
    best = np.inf, None
    for size in range(1, len(E) + 1):
        for use in itertools.combinations(range(len(E)), size):
            F = E[list(use)]
            system = np.block([[F @ F.T, np.ones((size, 1))], [np.ones((1, size)), np.zeros((1, 1))]])
            share = np.linalg.solve(system, np.append(F @ z, 1.0))[:-1]
            misfit = np.linalg.norm(z - share @ F)
            if share.min() >= -1e-12 and misfit < best[0]:
                best = misfit, np.zeros(len(E))
                best[1][list(use)] = share
    return best[1]


def descent(E, Z, limit=500, tolerance=1e-8):
    """(fractions, steps, whether they settled) of the accelerated projected gradient."""
    C, D = E - E.mean(axis=0), Z - E.mean(axis=0)
    H, B = C @ C.T, D @ C.T
    bound = np.linalg.eigvalsh(H)[-1]
    now = ahead = np.full((len(Z), len(E)), 1 / len(E))
    t = 1.0
    for step in range(1, limit + 1):
        point = ahead - (ahead @ H - B) / bound
        low, high = point.max(axis=1) - 1, point.max(axis=1)
        for _ in range(80):
            middle = (low + high) / 2
            over = np.maximum(point - middle[:, None], 0).sum(axis=1) > 1
            low, high = np.where(over, middle, low), np.where(over, high, middle)
        new = np.maximum(point - ((low + high) / 2)[:, None], 0)
        following = (1 + np.sqrt(1 + 4 * t * t)) / 2
        change = np.abs(new - now).max()
        ahead, now, t = new + (t - 1) / following * (new - now), new, following
        if change < tolerance:
            return now, step, True
    return now, limit, False


def unmixing():
    rng = np.random.default_rng(34)
    bands = np.linspace(0, 1, 15)
    pure = np.round([0.3 + np.exp(-((bands - centre) / 0.18) ** 2) for centre in (0.15, 0.5, 0.85)], 3)
    shares = np.round(rng.dirichlet([1, 1, 1], 48), 2)
    shares[:, 2] = np.round(1 - shares[:, 0] - shares[:, 1], 2)
    shares[[11, 23, 38]] = np.eye(3)
    assert shares.min() >= 0
    exact = np.round(shares @ pure, 5)
    noisy = np.round(exact + rng.normal(0, 0.01, exact.shape), 5)
    cases = []
    for what, count, mask, tile in [("one", 1, [], 48), ("two", 2, [], 48), ("three", 3, [], 48), ("three, the pure pixels 11 and 23 left out", 3, [11, 23], 48), ("three, in blocks of 10", 3, [], 10), ("four, one too many", 4, [], 48)]:
        used = np.setdiff1d(np.arange(48), mask)
        chosen = farthest(noisy, count, used)
        E = noisy[chosen]
        blocks = [used[k:k + tile] for k in range(0, len(used), tile)]
        runs = [descent(E, noisy[block]) if count > 2 else (None, 1, True) for block in blocks]
        settled = all(run[2] for run in runs)
        found = np.array([fractions(E, z) for z in noisy[used]]) if settled else np.vstack([run[0] for run in runs])
        case = {"name": what, "count": count, "leftOut": mask, "tileSize": tile, "pixelIndices": chosen, "abundances": found.tolist(),
                "residual": np.linalg.norm(noisy[used] - found @ E, axis=1).tolist(), "iterations": max(run[1] for run in runs), "converged": settled}
        cases.append(case)
        gap = np.abs(np.vstack([run[0] for run in runs]) - np.array([fractions(E, z) for z in noisy[used]])).max() if count > 2 else 0
        print(f"  {what}: pixels {chosen}, {case['iterations']} steps, settled {settled}, {gap:.1e} from the exact minimum")
    return {"height": 6, "width": 8, "exact": exact.tolist(), "noisy": noisy.tolist(), "shares": shares.tolist(), "pure": pure.tolist(), "purePixels": [11, 23, 38]}, cases


def digits(values):
    """Lists of numbers of 12 digits."""
    return [digits(v) for v in values] if np.ndim(values) else float(f"{values:.12g}")


def limit_of(residual, confidence):
    """(upper limit of the squared length, its Jackson-Mudholkar shape) of residual spectra with mean 0."""
    variances = np.linalg.svd(residual, compute_uv=False) ** 2 / len(residual)
    t1, t2, t3 = (np.sum(variances**power) for power in (1, 2, 3))
    shape = 1 - 2 * t1 * t3 / (3 * t2**2)
    if shape > 0:
        z = scipy.stats.norm.ppf(confidence)
        return t1 * (1 + z * shape * np.sqrt(2 * t2) / t1 + t2 * shape * (shape - 1) / t1**2) ** (1 / shape), shape
    return t2 / t1 * scipy.stats.chi2.ppf(confidence, t1**2 / t2), shape


def amounts(X, T, P, W):
    """(amounts of at least 0, squared length of what is left, amounts without the bound) in the weighted spectra; the background is free."""
    Y, S, B = X @ W, T @ W, P @ W
    free = np.linalg.lstsq(np.vstack([S, B]).T, Y.T, rcond=None)[0][: len(T)].T
    best, out = np.sum((Y - (np.linalg.lstsq(B.T, Y.T, rcond=None)[0]).T @ B) ** 2, axis=1), np.zeros((len(X), len(T)))
    for size in range(1, len(T) + 1):
        for use in map(list, itertools.combinations(range(len(T)), size)):
            design = np.vstack([S[use], B])
            share = np.linalg.lstsq(design.T, Y.T, rcond=None)[0].T
            left = np.sum((Y - share @ design) ** 2, axis=1)
            better = (share[:, :size] >= 0).all(axis=1) & (left < best)
            best[better], out[better] = left[better], 0
            out[np.ix_(better, use)] = share[better, :size]
    return out, best, free


def detected(X, T, k=1, weighted=True, condition=10, low=2.5, high=5, confidence=0.999, limit=10, fresh=None):
    unit = lambda rows: rows / np.abs(rows).sum(axis=1)[:, None]
    X, T = unit(X), unit(T)

    def pass_over(clutter):
        C = X[clutter]
        P = np.linalg.svd(C, full_matrices=False)[2][:k]
        W = np.eye(X.shape[1])
        if weighted:
            beside = C - C @ P.T @ P
            values, vectors = np.linalg.eigh(beside.T @ beside)
            W = vectors @ np.diag(1 / np.sqrt(condition * np.maximum(values / values[-1], 1 / condition))) @ vectors.T
        c, q, free = amounts(X, T, P, W)
        left = X @ W - np.linalg.lstsq((P @ W).T, (X @ W).T, rcond=None)[0].T @ (P @ W)
        S = T @ W - np.linalg.lstsq((P @ W).T, (T @ W).T, rcond=None)[0].T @ (P @ W)
        q_limit, shape = limit_of((left - c @ S)[clutter], confidence)
        mean, sd = free[clutter].mean(axis=0), free[clutter].std(axis=0, ddof=1)
        return {"P": P, "W": W, "mean": mean, "sd": sd, "q": q, "limit": q_limit, "shape": shape, "amounts": c, "scores": (c - mean) / sd}

    clutter = np.ones(len(X), bool)
    possible, no_call = np.zeros((len(X), len(T)), bool), np.zeros(len(X), bool)
    history, shapes, reason = [], [], "iteration-limit"
    for step in range(limit + 1):
        found = pass_over(clutter)
        possible |= (found["amounts"] > 0) & (found["scores"] > low)
        no_call |= found["q"] > found["limit"]
        shapes.append(found["shape"])
        if step == limit:
            break
        stays = ~no_call & ~possible.any(axis=1)
        history.append([int(clutter.sum()), int(stays.sum()), int(no_call.sum()), found["limit"]])
        if (stays == clutter).all():
            reason = "stable"
            break
        if stays.sum() < k + 2:
            reason = "insufficient-clutter"
            break
        clutter = stays

    def called(amounts, scores, possible, no_call):
        calls = possible.astype(int)
        calls[(amounts > 0) & (scores > high)] = 2
        calls[no_call] = 3
        return ["".join(map(str, column)) for column in calls.T]

    out = {"calls": called(found["amounts"], found["scores"], possible, no_call), "contributions": digits(found["amounts"]), "scores": digits(found["scores"]), "q": digits(found["q"]), "qLimit": found["limit"],
           "clutterMean": found["mean"].tolist(), "clutterSD": found["sd"].tolist(), "clutter": np.flatnonzero(clutter).tolist(), "history": history, "stopReason": reason, "shapes": digits(shapes)}
    if fresh is not None:
        c, q, _ = amounts(unit(fresh), T, found["P"], found["W"])
        scores = (c - found["mean"]) / found["sd"]
        out["fresh"] = {"calls": called(c, scores, (c > 0) & (scores > low), q > found["limit"]), "contributions": digits(c), "scores": digits(scores), "q": digits(q)}
    return out


def target_images():
    """Two made-up images of 10 x 14 pixels, and the pixels of each that hold something."""
    rng = np.random.default_rng(61)
    bands = np.linspace(0, 1, 14)
    band = lambda centre, width: np.exp(-(((bands - centre) / width) ** 2))
    background = np.array([0.7 - 0.3 * bands, 0.5 + 0.25 * band(0.7, 0.3)])
    targets = np.array([0.3 + 0.6 * band(0.3, 0.07), 0.3 + 0.6 * band(0.42, 0.08)])
    other = 0.3 + 0.7 * band(0.85, 0.05)
    images = []
    for _ in range(2):
        places = rng.permutation(140)
        A, B, unknown = np.sort(places[:10]), np.sort(places[7:15]), np.sort(places[15:18])
        share = np.zeros((140, 3))
        share[A, 0], share[B, 1], share[unknown, 2] = rng.uniform(0.1, 0.35, 10), rng.uniform(0.1, 0.35, 8), rng.uniform(0.2, 0.4, 3)
        mix = rng.uniform(0.3, 0.7, 140)[:, None]
        spectra = (1 - share.sum(axis=1))[:, None] * (mix * background[0] + (1 - mix) * background[1]) + share @ np.vstack([targets, other])
        spectra = spectra + 0.008 * rng.normal(size=140)[:, None] * band(0.55, 0.04) + rng.normal(0, 0.003, spectra.shape)
        images.append({"X": np.round(rng.uniform(0.8, 1.2, 140)[:, None] * spectra, 5), "A": A, "B": B, "other": unknown})
    return np.round(targets, 5), images


def target_detection():
    scene = json.loads((ROOT / "crates/patworks-core/tests/fixtures/imaging_patworks.json").read_text())["targetDetection"]["scene"]
    X, T = np.array(scene["X"]), np.array(scene["targets"])
    targets, images = target_images()
    beer = np.array(json.loads((ROOT / "web/data/beer.json").read_text())["calibration"]["X"])[:, ::8]
    position = np.linspace(-1, 1, beer.shape[1])
    narrow = np.exp(-(((position - 0.2) / 0.03) ** 2))
    planted = [3, 11, 18, 26, 37]
    # (The checks make the same: a share of the total of each of these spectra, in the shape of the band.)
    beer[planted] += 0.04 * beer[planted].sum(axis=1)[:, None] * narrow / narrow.sum()
    cases = []
    for data, name, x, t, options in [
        ("patworks", "one pass", X, T, {"limit": 1}),
        ("patworks", "one pass, equal weights", X, T, {"limit": 1, "weighted": False}),
        ("patworks", "until it is stable", X, T, {}),
        ("patworks", "a limit that keeps losing pixels", X, T, {"confidence": 0.51, "low": 0.5, "limit": 200, "weighted": False}),
        ("image", "two background directions", images[0]["X"], targets, {"k": 2, "fresh": images[1]["X"]}),
        ("image", "... with equal weights, two passes", images[0]["X"], targets, {"k": 2, "weighted": False, "limit": 2}),
        ("image", "one target, condition 1000", images[0]["X"], targets[:1], {"k": 2, "condition": 1000, "low": 3, "high": 8, "confidence": 0.99, "fresh": images[1]["X"]}),
        ("beer", "more bands than spectra", beer, narrow[None], {}),
    ]:
        found = detected(x, t, **options)
        given = {key: value for key, value in options.items() if key != "fresh"}
        cases.append({"data": data, "name": name, "targets": len(t), "options": given, **found})
        counts = {what: sum(calls.count(str(k)) for calls in found["calls"]) for k, what in enumerate(("clutter", "possible", "detected", "no-call"))}
        print(f"  {data}, {name}: {len(found['history'])} passes, {found['stopReason']}, {len(found['clutter'])} pixels of clutter, calls {counts}, shapes {min(found['shapes']):.2f} to {max(found['shapes']):.2f}")
    named = lambda image: {key: value.tolist() for key, value in image.items()}
    return {"targets": targets.tolist(), "height": 10, "width": 14, "first": named(images[0]), "second": named(images[1]), "planted": planted}, cases


def sparse_projection(bands, count, seed):
    if count >= bands:
        return np.eye(bands)
    stream = np.random.RandomState(seed)
    density = 1 / np.sqrt(bands)
    draw = stream.random_sample((count, bands)).T
    signs = np.where(draw < density / 2, 1.0, np.where(draw >= 1 - density / 2, -1.0, 0.0))
    for column in range(count):
        if not signs[:, column].any():
            signs[int(np.ceil(bands * stream.random_sample())) - 1, column] = 1
    return signs / np.sqrt(count * density)


def stream_of(lines, projections=8, warmup=10, momentum=0.1, ridge=1e-6, seed=380, limit=np.inf):
    R = sparse_projection(lines.shape[2], projections, seed)
    learned, distances = [], np.full(lines.shape[:2], np.nan)

    def background():
        weights = np.array([(1 if k == 0 else momentum) * (1 - momentum) ** (len(learned) - 1 - k) for k in range(len(learned))])
        return sum(w * z.mean(axis=0) for w, z in zip(weights, learned)), sum(w * np.cov(z, rowvar=False) for w, z in zip(weights, learned)).reshape(R.shape[1], -1)

    for number, line in enumerate(lines):
        z = line @ R
        if number >= warmup:
            mean, covariance = background()
            inverse = np.linalg.inv(covariance + ridge * np.eye(len(covariance)))
            distances[number] = [scipy.spatial.distance.mahalanobis(row, mean, inverse) for row in z]
            z = z[distances[number] <= limit]
        if len(z) > 1:
            learned.append(z)
    mean, covariance = background()
    return {"projection": R.tolist(), "distances": [[None if np.isnan(v) else v for v in row] for row in distances], "mean": mean.tolist(), "covariance": covariance.tolist(), "learnedLines": len(learned)}


def streaming():
    rng = np.random.default_rng(1990)
    bands = np.linspace(0, 1, 24)
    shapes = np.array([0.6 + 0.3 * bands, np.exp(-(((bands - 0.4) / 0.2) ** 2))])
    amounts = np.stack([1 + 0.01 * np.arange(16)[:, None] + rng.normal(0, 0.03, (16, 12)), rng.normal(0.5, 0.05, (16, 12))], axis=2)
    lines = amounts @ shapes + rng.normal(0, 0.01, (16, 12, 24))
    odd = 0.4 * np.exp(-(((bands - 0.75) / 0.06) ** 2))
    planted = [[7, 2], [11, 8], [12, 8], [13, 8]]
    for line, pixel in planted:
        lines[line, pixel] += odd
    lines = np.round(lines, 4)
    cases = []
    for name, count, options in [
        ("8 projections", 24, {"warmup": 5}),
        ("every band, a ridge", 24, {"projections": 100, "warmup": 6, "ridge": 1e-4}),
        ("what lies far is not learned from", 24, {"warmup": 5, "limit": 5, "momentum": 0.3}),
        ("lines that are left out whole", 24, {"projections": 4, "warmup": 3, "limit": 1.2, "momentum": 0.5}),
        ("only the last line counts", 24, {"projections": 3, "warmup": 1, "momentum": 1, "seed": 7}),
        ("5 bands, a projection without any at first", 5, {"projections": 3, "warmup": 4, "seed": 13}),
    ]:
        found = stream_of(lines[:, :, :count], **options)
        given = {key: value for key, value in options.items() if value != np.inf}
        cases.append({"name": name, "bands": count, "options": given, **found})
        at = np.array(found["distances"], dtype=float)
        rest = at.copy()
        rest[tuple(np.transpose(planted))] = np.nan
        print(f"  {name}: planted {[round(at[tuple(p)], 1) for p in planted]}, others {np.nanmax(rest):.1f} at most, {found['learnedLines']} of 16 lines learned from")
    return {"lines": lines.tolist(), "planted": planted}, cases


def main():
    scene, cases = similarity()
    image, unmixed = unmixing()
    images, detection = target_detection()
    lines, streams = streaming()
    out = {"note": "Made by tools/make_imaging_reference.py with NumPy and SciPy; no PATworks or port code.", "scene": scene, "similarity": cases, "image": image, "unmixing": unmixed, "images": images, "targetDetection": detection, "scan": lines, "streaming": streams}
    target = ROOT / "crates/patworks-core/tests/fixtures/imaging_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}: {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

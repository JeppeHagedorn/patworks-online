#!/usr/bin/env python3
"""Independent reference for the detection functions, with NumPy and SciPy.

    python3 -I tools/make_imaging_reference.py      (a few seconds)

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
"""
import itertools
import json
import pathlib

import numpy as np
import scipy.linalg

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


def main():
    scene, cases = similarity()
    image, unmixed = unmixing()
    out = {"note": "Made by tools/make_imaging_reference.py with NumPy and SciPy; no PATworks or port code.", "scene": scene, "similarity": cases, "image": image, "unmixing": unmixed}
    target = ROOT / "crates/patworks-core/tests/fixtures/imaging_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}: {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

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
"""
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


def main():
    scene, cases = similarity()
    out = {"note": "Made by tools/make_imaging_reference.py with NumPy and SciPy; no PATworks or port code.", "scene": scene, "similarity": cases}
    target = ROOT / "crates/patworks-core/tests/fixtures/imaging_reference.json"
    target.write_text(json.dumps(out) + "\n")
    print(f"wrote {target.name}: {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

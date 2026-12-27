#!/usr/bin/env python3
"""Independent reference for t-SNE, UMAP and trustworthiness.

    python3 -I tools/make_maps_reference.py      (about three minutes)

Writes crates/patworks-core/tests/fixtures/maps_reference.json, read by
crates/patworks-core/tests/maps.rs and tools/check_maps.mjs. Nothing here
shares code with the Rust port or was written from it: the definitions are the
papers', the settings those of PATworks' help and source.

Data: "clusters", five groups of 30 samples in 10 variables; "curve", 200
samples along a bent curve in 6 variables with a little noise; "beer", the SNV
spectra of all 60 beers (web/data/beer.json). The first two are made here.

  affinities  Each sample's width from scipy's brentq on the entropy of its
              probabilities, where the port halves an interval until 1e-7; the
              joint probabilities from them.
  objective   sklearn.manifold._t_sne._kl_divergence (the KL and its gradient
              of scikit-learn's exact t-SNE) of random coordinates.
  descent     300 steps of the map from the PCA scores, by the rule of van der
              Maaten's tsne.py (momentum, 0.8 after step 250; a gain per
              coordinate; early exaggeration) with matrices of all pairs. The
              early steps are long beside the map and enlarge every difference: with
              the default LearningRate of 200 the last bit reaches the first digit
              within a hundred of them. So the probabilities here are those of
              PATworks' own halving, to the last bits, and LearningRate is small.
  graph       Neighbours of sklearn.neighbors.NearestNeighbors, widths of brentq,
              the fuzzy union as W + W' - W * W'.
  curve       a and b by scipy.optimize.curve_fit, as umap-learn finds them.
  layout      UMAP from a random start and the place of new rows, written with
              NumPy arrays from PATworks' MATLAB source. NumPy's RandomState is
              the same mt19937 and the same normal numbers as the port's, so the
              coordinates must agree until rounding has grown. The weights,
              the start and the seeds are given with the results. Which epoch
              a pair of weight 1 is pulled in hangs on the last bit of it, so
              the weights have 12 decimals, which every reader reads alike.
  trust       sklearn.manifold.trustworthiness, and with the data and the map
              exchanged the continuity, of a PCA map.
  maps        The same two scores, 5 and 10 neighbours, of the maps that
              scikit-learn's exact TSNE (init "pca" and "random") and umap-learn
              make of each data set, with the seeds 0 to 4, the perplexity that
              stands there and otherwise their defaults; TSNE also with PATworks'
              learning rate of 200 (its own is 50 for so few samples). umap-learn
              is optional: without it its numbers are kept from the file (the
              version stands there).
"""
import json
import pathlib

import numpy as np
import sklearn
from scipy.optimize import brentq, curve_fit
from scipy.spatial.distance import squareform
from sklearn.manifold import TSNE, trustworthiness
from sklearn.manifold._t_sne import _kl_divergence
from sklearn.neighbors import NearestNeighbors

ROOT = pathlib.Path(__file__).resolve().parent.parent
TARGET = ROOT / "crates/patworks-core/tests/fixtures/maps_reference.json"
RANDOM = np.random.default_rng(16)
SEEDS = range(5)


def data_sets():
    centres = RANDOM.normal(0, 3, (5, 10))
    clusters = np.repeat(centres, 30, 0) + RANDOM.normal(0, 1, (150, 10))
    t = np.linspace(0, 3 * np.pi, 200)
    curve = np.column_stack([t * np.cos(t), t * np.sin(t), t, np.sin(2 * t), np.cos(3 * t), t**2 / 9]) + RANDOM.normal(0, 0.1, (200, 6))
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    spectra = np.array(beer["calibration"]["X"] + beer["test"]["X"], float)
    snv = (spectra - spectra.mean(1, keepdims=True)) / spectra.std(1, keepdims=True)
    return {"clusters": np.round(clusters, 4), "curve": np.round(curve, 4), "beer": snv}


def squared(A, B):
    return ((A[:, None] - B[None]) ** 2).sum(2)


# ---------------------------------------------------------------- t-SNE


def affinities(X, perplexity, halving=False):
    D, n = squared(X, X), len(X)
    P, widths = np.zeros((n, n)), []
    for i in range(n):
        d = np.delete(D[i], i)
        d = d - d.min()

        def of(log_beta):
            w = np.exp(-np.exp(log_beta) * d)
            return w / w.sum()

        def entropy(log_beta):
            p = of(log_beta)
            p = p[p > 0]
            return -(p * np.log(p)).sum()

        if halving:
            beta, low, high = 1.0, 0.0, np.inf
            while abs(off := entropy(np.log(beta)) - np.log(perplexity)) >= 1e-7:
                low, high = (beta, high) if off > 0 else (low, beta)
                beta = 2 * beta if high == np.inf else (low + high) / 2
            found = np.log(beta)
        else:
            found = brentq(lambda v: entropy(v) - np.log(perplexity), -60, 40, xtol=1e-14, rtol=8.9e-16)
        P[i, np.arange(n) != i] = of(found)
        widths.append(np.sqrt(1 / (2 * np.exp(found))))
    P = (P + P.T) / (2 * n)
    return P / P.sum(), np.array(widths)


def pca_scores(X, k):
    U, s, V = np.linalg.svd(X - X.mean(0), full_matrices=False)
    flip = np.sign(V[np.arange(k), abs(V[:k]).argmax(1)])
    return U[:, :k] * s[:k] * flip


def descent(P, Y, steps, rate, exaggeration=12.0, exaggerated=250):
    def cost(Y, factor):
        num = 1 / (1 + squared(Y, Y))
        np.fill_diagonal(num, 0)
        Q = num / num.sum()
        some = P > 0
        weights = (factor * P - Q) * num
        return (P[some] * np.log(P[some] / Q[some])).sum(), 4 * (np.diag(weights.sum(1)) - weights) @ Y

    Y = 1e-4 * Y / Y[:, 0].std(ddof=1)
    Y = Y - Y.mean(0)
    gain, velocity, history = np.ones_like(Y), np.zeros_like(Y), []
    slope = cost(Y, exaggeration)[1]
    for step in range(1, steps + 1):
        gain = np.maximum(np.where(np.sign(slope) != np.sign(velocity), gain + 0.2, gain * 0.8), 0.01)
        velocity = (0.5 if step <= 250 else 0.8) * velocity - rate * gain * slope
        Y = Y + velocity
        Y = Y - Y.mean(0)
        value, slope = cost(Y, exaggeration if step < exaggerated else 1.0)
        history.append(value)
    return Y, history


def tsne_cases(data):
    out = {}
    for name, perplexity, every, rate, exaggerated in (("clusters", 30, 7, 20, 30), ("beer", 10, 3, 5, 100)):
        X = data[name]
        P, widths = affinities(X, perplexity)
        Y = np.round(RANDOM.normal(0, 3, (len(X), 2)), 4)
        kl, gradient = _kl_divergence(Y.ravel().copy(), squareform(P, checks=False), 1, len(X), 2)
        moved, history = descent(affinities(X, perplexity, halving=True)[0], pca_scores(X, 2), 300, rate, exaggerated=exaggerated)
        print(f"  t-SNE {name}: widths {widths.min():.3g} to {widths.max():.3g}, KL of random coordinates {kl:.6f}, after 300 steps {history[-1]:.6f}")
        out[name] = {
            "perplexity": perplexity, "widths": widths.tolist(), "every": every, "P": P[::every, ::every].tolist(),
            "Y": Y.tolist(), "kl": float(kl), "gradient": gradient.reshape(-1, 2).tolist(),
            "learningRate": rate, "exaggerationIterations": exaggerated, "history": history, "moved": moved.tolist(),
        }
    return out


# ---------------------------------------------------------------- UMAP


def neighbours(X, new, k, own):
    d, i = NearestNeighbors(n_neighbors=k + own, algorithm="brute").fit(X).kneighbors(new)
    return i[:, own:], np.sqrt(((new[:, None] - X[i[:, own:]]) ** 2).sum(2))


def weights_of(distances, connected=1.0):
    k = distances.shape[1]
    out, widths = np.zeros_like(distances), []
    for row, d in enumerate(distances):
        positive = np.concatenate([[0.0], d[d > 0]])
        rho = np.interp(min(connected, len(positive) - 1), np.arange(len(positive)), positive)
        shifted = np.maximum(d - rho, 0)
        total = lambda log_sigma: np.exp(-shifted / np.exp(log_sigma)).sum() - np.log2(k)
        sigma = np.exp(brentq(total, -40, 40, xtol=1e-14, rtol=8.9e-16))
        out[row] = np.exp(-shifted / sigma)
        widths.append(sigma)
    return out, np.array(widths)


def curve_of(minimum, spread):
    x = np.linspace(0, 3 * spread, 300)
    y = np.where(x <= minimum, 1.0, np.exp(-(x - minimum) / spread))
    # (curve_fit may try a negative b on its way, and x is 0 at first)
    with np.errstate(divide="ignore"):
        return curve_fit(lambda x, a, b: 1 / (1 + a * x ** (2 * b)), x, y, xtol=1e-15, ftol=1e-15)[0]


class Stream:
    """MATLAB's integers, and NumPy's normal numbers, from one mt19937."""

    def __init__(self, seed):
        self.mt = np.random.RandomState(seed or 5489)

    def normal(self, rows, columns):
        return self.mt.standard_normal(rows * columns).reshape(columns, rows).T

    def integer(self, top):
        return int(np.ceil(self.mt.random_sample() * top)) - 1


def optimize(Y, reference, pairs, a, b, epochs, rate, negative, stream, fixed):
    """umapOptimize.m; `pairs`: (head, tail, weight) in the order of MATLAB's find()."""
    most = max(w for *_, w in pairs)
    pairs = [p for p in pairs if p[2] >= most / epochs]
    interval = [most / w for *_, w in pairs]
    pull, push = list(interval), [v / negative for v in interval]
    for epoch in range(1, epochs + 1):
        alpha = rate * (1 - (epoch - 1) / epochs)
        for e, (i, j, _) in enumerate(pairs):
            if pull[e] > epoch:
                continue
            delta = Y[i] - (reference if fixed else Y)[j]
            r = delta @ delta
            step = np.clip((-2 * a * b * r ** (b - 1) / (1 + a * r**b) if r > 0 else 0) * delta, -4, 4) * alpha
            Y[i] += step
            if not fixed:
                Y[j] -= step
            pull[e] += interval[e]
            count = max(0, int(np.floor((epoch - push[e]) / (interval[e] / negative))))
            for _ in range(count):
                other = stream.integer(len(reference))
                if not fixed and other == i:
                    continue
                delta = Y[i] - (reference if fixed else Y)[other]
                r = delta @ delta
                if r > 0:
                    Y[i] += np.clip(2 * b / ((0.001 + r) * (1 + a * r**b)) * delta, -4, 4) * alpha
            push[e] += count * (interval[e] / negative)
    return Y


def seed_of(row, seed):
    state = seed
    for word in np.asarray(row, "<f8").view("<u4"):
        state = (((state << 5) | (state >> 27)) & 0xFFFFFFFF) ^ int(word)
    return state


def umap_case(X, new, k, epochs, transform_epochs, seed):
    centre = X.mean(0)
    Z, fresh = X - centre, new - centre
    near, distances = neighbours(Z, Z, k, 1)
    W, widths = weights_of(distances)
    D = np.zeros((len(X), len(X)))
    np.put_along_axis(D, near, W, 1)
    G = np.round(D + D.T - D * D.T, 12)
    a, b = curve_of(0.1, 1)
    stream = Stream(seed)
    start = 10 * stream.normal(len(X), 2)
    columns, rows = np.nonzero(G.T)
    Y = start.copy()
    Y = optimize(Y, Y, list(zip(rows, columns, G[rows, columns])), a, b, epochs, 1.0, 5, stream, False)
    of_new, d_new = neighbours(Z, fresh, k, 0)
    w_new = np.round(weights_of(d_new, 0.0)[0], 12)
    placed = []
    for row in range(len(new)):
        own = seed_of(new[row], seed)
        stream = Stream(own)
        first = w_new[row] / w_new[row].sum() @ Y[of_new[row]] + 1e-4 * stream.normal(1, 2)
        last = optimize(first.copy(), Y, [(0, j, w) for j, w in zip(of_new[row], w_new[row])], a, b, transform_epochs, 0.25, 5, stream, True)
        placed.append({"seed": own, "start": first[0].tolist(), "neighbors": of_new[row].tolist(), "weights": w_new[row].tolist(), "place": last[0].tolist()})
    print(f"  UMAP: widths {widths.min():.3g} to {widths.max():.3g}, {len(rows)} entries, map from {Y.min():.3f} to {Y.max():.3f}")
    return {
        "every": 4, "numNeighbors": k, "epochs": epochs, "transformEpochs": transform_epochs, "seed": seed, "a": a, "b": b, "new": new.tolist(),
        "neighbors": near.tolist(), "widths": widths.tolist(), "graph": {"head": rows.tolist(), "tail": columns.tolist(), "weight": G[rows, columns].tolist()},
        "start": start.tolist(), "map": Y.tolist(), "placed": placed,
    }


# ---------------------------------------------------------------- scores


def scores(X, Y):
    return [[float(trustworthiness(A, B, n_neighbors=k)) for k in (5, 10)] for A, B in ((X, Y), (Y, X))]


def map_scores(data, before):
    out = {"neighbors": [5, 10], "scikit-learn": sklearn.__version__, "perplexity": {"clusters": 30, "curve": 30, "beer": 15}, "tsne": {}, "umap": {}}
    for name, X in data.items():
        out["tsne"][name] = {
            way: [scores(X, TSNE(perplexity=out["perplexity"][name], method="exact", init=init, learning_rate=rate, random_state=seed).fit_transform(X)) for seed in SEEDS]
            for way, init, rate in (("pca", "pca", "auto"), ("random", "random", "auto"), ("pca200", "pca", 200.0), ("random200", "random", 200.0))
        }
        print(f"  scikit-learn {name}: " + "; ".join(f"{way} {np.round([s[0][0] for s in found], 4).tolist()}" for way, found in out["tsne"][name].items()))
    try:
        import umap
    except ImportError:
        print("  umap-learn is not installed: its numbers are kept")
        return out | {key: before[key] for key in ("umap", "umap-learn")}
    out["umap-learn"] = umap.__version__
    for name, X in data.items():
        # (its layout of version 0.5, the default of 0.6 too)
        out["umap"][name] = [scores(X, umap.UMAP(random_state=seed, n_jobs=1, compatibility_layout=True).fit_transform(X)) for seed in SEEDS]
        print(f"  umap-learn {name}: {np.round([s[0][0] for s in out['umap'][name]], 4).tolist()}")
    return out


def main():
    data = data_sets()
    before = json.loads(TARGET.read_text())["maps"] if TARGET.exists() else {}
    some = data["clusters"][::4]
    pca = {name: pca_scores(X, 2) for name, X in data.items()}
    out = {
        "note": "Independent calculations; tools/make_maps_reference.py says how.",
        "data": {name: data[name].tolist() for name in ("clusters", "curve")},
        "tsne": tsne_cases(data),
        "umap": umap_case(some, np.round(some[:4] + 0.25, 4), 8, 12, 10, 3),
        "curves": [{"minDist": m, "spread": s, "a": curve_of(m, s)[0], "b": curve_of(m, s)[1]} for m, s in ((0.1, 1), (0, 1), (0.5, 1), (1, 1), (0.25, 2), (0.05, 0.3))],
        "trust": {name: scores(data[name], pca[name]) for name in data},
        "maps": map_scores(data, before),
    }
    TARGET.write_text(json.dumps(out) + "\n")
    print(f"wrote {TARGET.name}: {TARGET.stat().st_size} bytes")


if __name__ == "__main__":
    main()

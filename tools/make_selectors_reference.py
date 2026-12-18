#!/usr/bin/env python3
"""Independent NumPy reference for the variable selectors CARS, MC-UVE and SPA.

    python3 -I tools/make_selectors_reference.py

Writes crates/patworks-core/tests/fixtures/selectors_reference.json, read by
crates/patworks-core/tests/selectors_reference.rs and tools/check_selectors.mjs.
Nothing here shares code with the Rust port; it follows the papers and the
semantics of PATworks' CARSSelector.m, MCUVESelector.m and SPASelector.m
(which round wins a tie, the order of the random calls), not the Rust:

  stream  MATLAB's RandStream('mt19937ar', 'Seed', s) is the reference
          Mersenne Twister seeded by init_genrand(s), s = 0 read as 5489, and
          rand is genrand_res53. numpy.random.RandomState(s) seeds with
          init_genrand(s) and random_sample is genrand_res53, so
          RandomState(s or 5489) is MATLAB's stream. Checked here against
          MATLAB's published outputs: `rng default; rand(1,5)` = 0.8147
          0.9058 0.1270 0.9134 0.6324 (documentation of rand) and `rng(1);
          rand` = 0.417022004702574; and against Python's own random module
          set to the same init_genrand state (random.Random.setstate with the
          624 words and position 624: random() is genrand_res53 too).
          rand(stream, p, 1) is p draws in order.
  randperm randperm(stream, n, k) is an undocumented MATLAB algorithm,
          different from randperm(stream, n) for every k, k = n included
          (MathWorks: randperm(n, n) is not randperm(n)); the port does not
          reproduce it (see the README). MATLAB's published outputs, none of
          which the Fisher-Yates, Floyd, pool or rejection variants tried
          reproduce: `rng default; r1 = randperm(8, 4)` = 6 4 7 3 and, next
          on the same stream, `r2 = randperm(8, 4)` = 8 7 5 4 (documentation
          of randperm). The port's stated substitute is the first k of the
          order that sorts n draws ascending (stable):
          numpy.argsort(random_sample(n), kind="stable")[:k]. The reference
          uses the same rule, so the rounds can be compared draw for draw.
  PLS1    NIPALS deflating X and y (Wold et al. 2001), mean-centred
          (autoscaled with n - 1 for MC-UVE Scale=true), B = W (P'W)^-1 q for
          each component count, mapped to original units; a different
          algorithm from the port's IKPLS.
  CARS    Li, Liang, Xu & Cao (2009) as CARSSelector.m: per round k of N,
          draw round(units * SampleFraction) units, fit PLS with
          min(A, rows - 1, varying columns) LVs on the surviving columns
          that vary in the draw, rank |b| descending (stable), keep
          round(p (2/p)^((k-1)/(N-1))) of the positive ones, sample p
          columns with numpy.histogram on [0, normalised cumsum of the
          kept |b| / max |b|] (bins [a, b), the last closed). RMSECV:
          venetian folds over units (unit mod min(F, units)), the lowest
          root mean squared out-of-fold error over 1..min(A, columns,
          smallest training fold - 1) LVs; the first round with the lowest
          RMSECV is kept.
  MC-UVE  Cai, Li & Shao (2008) as MCUVESelector.m: NumResamples draws of
          min(units - 1, max(1, round(units * SampleFraction))) units;
          coefficients of PLS on the columns varying in the draw (0 for the
          others); mean and sample SD over the draws (two-pass, not
          Welford); score |mean| / SD, 0 where both are 0; TopK: descending
          score, scores within 1e-10 * max |finite score| tie and keep column
          order; constant columns never kept.
  SPA     Araujo et al. (2001) as SPASelector.m: column-centred X; the start
          column (or the largest norm), then repeatedly the column with the
          largest norm of its residual after projecting out the chosen ones,
          the residual formed explicitly with a QR basis of the chosen
          columns (the port tracks norms instead).
  data    web/data/beer.json calibration rows (40 x 926); a grouped problem
          (80 rows, 40 groups of 2, 12 columns, y = 5 x4 + 4 x9 + noise); a
          problem with a zero column; and three small cases that pin rules
          the larger ones never reach: CARS with more LVs than a draw has
          rows (the rank cap min(A, rows - 1, varying columns): without
          rows - 1 the PLS fit is refused), MC-UVE with SampleFraction 0.95
          of 10 rows (the draw cap units - 1: without it every draw is all
          rows), and MC-UVE on [x, 0] with y = 2x (x small integers, draws
          of 8 rows, so all arithmetic is exact), whose coefficient is
          exactly 2 in every draw (score Infinity). All from RandomState
          draws (MATLAB's randn is not reproduced; these are new data, not
          PATworks').
"""
import json
import pathlib
import random

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
EPS = np.finfo(float).eps


def matlab_round(x):
    """MATLAB round: half away from zero."""
    return int(np.sign(x) * np.floor(abs(x) + 0.5))


def stream(seed):
    return np.random.RandomState(5489 if seed == 0 else seed)


def check_stream():
    s = stream(0).random_sample(5)
    published = [0.8147, 0.9058, 0.1270, 0.9134, 0.6324]
    assert np.allclose(s, published, atol=5e-5), s
    assert stream(1).random_sample() == 0.417022004702574
    # Python's random module on the same init_genrand state.
    mt = [5489]
    for i in range(1, 624):
        mt.append((1812433253 * (mt[-1] ^ (mt[-1] >> 30)) + i) & 0xFFFFFFFF)
    r = random.Random()
    r.setstate((3, tuple(mt) + (624,), None))
    assert [r.random() for _ in range(5)] == list(s)
    return {"rngDefaultRand5": list(s), "rng1Rand": float(stream(1).random_sample())}


def randperm_k(rs, n, k):
    return np.argsort(rs.random_sample(n), kind="stable")[:k]


def sample_rows(rs, units, unit_count, draw_count):
    chosen = set(randperm_k(rs, unit_count, draw_count).tolist())
    return [i for i, u in enumerate(units) if u in chosen]


class Nipals:
    """PLS1 by NIPALS; coefficients for every component count, original units."""

    def __init__(self, X, y, A, scale=False):
        X = np.asarray(X, float)
        y = np.asarray(y, float)
        self.xm, self.ym = X.mean(0), y.mean()
        n = X.shape[0]
        if scale:
            sx = X.std(0, ddof=1)
            sx[sx <= EPS] = 1.0
            sy = y.std(ddof=1)
            sy = 1.0 if sy <= EPS else sy
        else:
            sx, sy = np.ones(X.shape[1]), 1.0
        self.sx, self.sy = sx, sy
        E = (X - self.xm) / sx
        f = (y - self.ym) / sy
        W, P, Q = [], [], []
        for _ in range(A):
            w = E.T @ f
            w /= np.linalg.norm(w)
            t = E @ w
            tt = t @ t
            p = E.T @ t / tt
            q = f @ t / tt
            E = E - np.outer(t, p)
            f = f - q * t
            W.append(w), P.append(p), Q.append(q)
        W, P, Q = np.array(W).T, np.array(P).T, np.array(Q)
        self.B = []
        for a in range(1, A + 1):
            b = W[:, :a] @ np.linalg.solve(P[:, :a].T @ W[:, :a], Q[:a])
            self.B.append(b / sx * sy)
        assert n >= 2

    def coef(self, a=None):
        return self.B[(a or len(self.B)) - 1]

    def predict(self, X, a):
        return (np.asarray(X) - self.xm) @ self.coef(a) + self.ym


def rmsecv(X, y, folds, F, A, columns):
    n = len(y)
    limit = min(A, len(columns))
    for f in range(F):
        limit = min(limit, int(np.sum(folds != f)) - 1)
    if limit < 1:
        return float("inf")
    pred = np.zeros((limit, n))
    for f in range(F):
        tr, te = folds != f, folds == f
        m = Nipals(X[np.ix_(tr, columns)], y[tr], limit)
        for a in range(1, limit + 1):
            pred[a - 1, te] = m.predict(X[np.ix_(te, columns)], a)
    errors = np.sqrt(np.mean((pred - y) ** 2, axis=1))
    errors[~np.isfinite(errors)] = np.inf
    return float(errors.min())


def cars(X, y, N=50, stop=None, A=2, F=5, fraction=0.8, seed=2300, groups=None):
    n, p = X.shape
    units = list(range(n)) if groups is None else codes(groups)
    U = max(units) + 1
    draw = matlab_round(U * fraction)
    rs = stream(seed)
    rounds = stop or N
    active = list(range(p))
    path, rows_drawn = [], []
    for k in range(1, rounds + 1):
        target = matlab_round(p * (2 / p) ** ((k - 1) / (N - 1)))
        rows = sample_rows(rs, units, U, draw)
        block = X[np.ix_(rows, active)]
        varying = np.any(block != block[0], axis=0)
        columns = [c for c, v in zip(active, varying) if v]
        r = y[rows]
        cap = min(A, len(rows) - 1, len(columns))
        if cap == 0 or np.all(r == r[0]):
            if stop is None and k > 1:
                break
            raise ValueError("CARSDraw")
        b = Nipals(X[np.ix_(rows, columns)], r, cap).coef()
        mag = np.abs(b)
        order = np.argsort(-mag, kind="stable")
        slopes = mag[order]
        eligible_count = min(target, int(np.sum(slopes > 0)))
        keep_cols = [columns[j] for j in order[:eligible_count]]
        w = slopes[:eligible_count]
        upper = np.cumsum(w / w.max())
        upper = upper / upper[-1]
        rep = np.diff(np.r_[0.0, upper]) > 0
        edges = np.r_[0.0, upper[rep]]
        cols = [c for c, keep in zip(keep_cols, rep) if keep]
        hits, _ = np.histogram(rs.random_sample(p), bins=edges)
        active = sorted(c for c, h in zip(cols, hits) if h > 0)
        path.append({"iteration": k, "edfTarget": target, "numEligible": eligible_count,
                     "componentsUsed": cap, "selected": active})
        rows_drawn.append(rows)
    if stop is None:
        Fe = min(F, U)
        folds = np.array([u % Fe for u in units])
        for row in path:
            row["rmsecv"] = rmsecv(X, y, folds, Fe, A, row["selected"])
        values = [row["rmsecv"] for row in path]
        best = int(np.argmin(values))
    else:
        for row in path:
            row["rmsecv"] = None
        best = len(path) - 1
    return {"path": path, "bestIteration": best + 1, "selected": path[best]["selected"], "sampleRows": rows_drawn}


def codes(labels):
    seen = {}
    return [seen.setdefault(l, len(seen)) for l in labels]


def support_mask(scores, threshold, top_k, eligible):
    scores = np.asarray(scores, float)
    if top_k is None:
        return [bool(e and s > threshold) for s, e in zip(scores, eligible)]
    idx = [j for j in range(len(scores)) if eligible[j]]
    vals = scores[idx]
    finite = np.abs(vals[np.isfinite(vals)])
    tol = 1e-10 * (finite.max() if finite.size else 0.0)
    order = np.argsort(-vals, kind="stable")
    group, groups = 0, []
    for t, j in enumerate(order):
        if t > 0:
            gap = vals[order[t - 1]] - vals[j]
            if not np.isnan(gap) and gap > tol:
                group += 1
        groups.append((group, idx[j]))
    chosen = [col for _, col in sorted(groups)[:top_k]]
    return [j in chosen for j in range(len(scores))]


def mcuve(X, y, top_k=None, threshold=None, A=2, scale=False, R=100, fraction=0.75, seed=2300, groups=None):
    n, p = X.shape
    units = list(range(n)) if groups is None else codes(groups)
    U = max(units) + 1
    draw = min(U - 1, max(1, matlab_round(U * fraction)))
    rs = stream(seed)
    B = np.zeros((R, p))
    rows_drawn = []
    for run in range(R):
        rows = sample_rows(rs, units, U, draw)
        block = X[rows]
        varying = np.any(block != block[0], axis=0)
        b = Nipals(block[:, varying], y[rows], A, scale).coef()
        B[run, varying] = b
        rows_drawn.append(rows)
    mean = B.mean(0)
    sd = B.std(0, ddof=1)
    with np.errstate(divide="ignore", invalid="ignore"):
        score = np.abs(mean) / sd
    score[(sd == 0) & (mean == 0)] = 0.0
    eligible = np.any(X != X[0], axis=0)
    mask = support_mask(score, 1.0 if threshold is None else threshold, top_k, eligible)
    return {"coefficientMean": mean.tolist(), "coefficientSD": sd.tolist(),
            "featureScores": [float(s) if np.isfinite(s) else ("Infinity" if s > 0 else None) for s in score],
            "selected": [j for j in range(p) if mask[j]], "sampleRows": rows_drawn}


def spa(X, K=2, start=None):
    Xc = X - X.mean(0)
    chosen = []
    norms = []
    for k in range(K):
        if chosen:
            Q, _ = np.linalg.qr(Xc[:, chosen])
            resid = Xc - Q @ (Q.T @ Xc)
        else:
            resid = Xc
        nrm = np.linalg.norm(resid, axis=0)
        nrm[chosen] = -np.inf
        col = start if (k == 0 and start is not None) else int(np.argmax(nrm))
        chosen.append(col)
        norms.append(float(np.linalg.norm(resid[:, col])))
    return {"projectionOrder": chosen, "residualNorms": norms}


def main():
    out = {"note": __doc__.split("\n\n")[0], "numpy": np.__version__, "stream": check_stream()}
    beer = json.loads((ROOT / "web/data/beer.json").read_text())
    X = np.array(beer["calibration"]["X"])
    y = np.array(beer["calibration"]["y"])
    out["beer"] = {
        "cars": [
            {"options": {}, **cars(X, y)},
            {"options": {"numIterations": 30, "stopIteration": 12, "numComponents": 3, "seed": 7},
             **cars(X, y, N=30, stop=12, A=3, seed=7)},
            {"options": {"numIterations": 20, "numComponents": 4, "numFolds": 4, "sampleFraction": 0.6, "seed": 0},
             **cars(X, y, N=20, A=4, F=4, fraction=0.6, seed=0)},
        ],
        "mcuve": [
            {"options": {"topK": 20}, **mcuve(X, y, top_k=20)},
            {"options": {"numComponents": 3, "scale": True, "numResamples": 50, "seed": 11, "threshold": 4},
             **mcuve(X, y, threshold=4, A=3, scale=True, R=50, seed=11)},
        ],
        "spa": [
            {"options": {"numVariables": 8}, **spa(X, 8)},
            {"options": {"numVariables": 5, "startIndex": 100}, **spa(X, 5, 100)},
            {"options": {"numVariables": 39}, **spa(X, 39)},
        ],
    }
    # A grouped problem: 40 specimens scanned twice.
    rs = np.random.RandomState(113)
    G = rs.standard_normal((80, 12))
    yg = 5 * G[:, 3] + 4 * G[:, 8] + 0.05 * rs.standard_normal(80)
    groups = [f"S{i // 2 + 1}" for i in range(80)]
    out["grouped"] = {
        "X": G.tolist(), "y": yg.tolist(), "groups": groups,
        "cars": {"options": {"numIterations": 10, "groupField": "group"}, **cars(G, yg, N=10, groups=groups)},
        "mcuve": {"options": {"topK": 2, "numComponents": 1, "numResamples": 12, "seed": 25, "groupField": "group"},
                  **mcuve(G, yg, top_k=2, A=1, R=12, seed=25, groups=groups)},
    }
    # A zero column and a nonzero coefficient that never varies.
    rs = np.random.RandomState(77)
    Z = np.c_[rs.standard_normal((80, 5)), np.zeros(80)]
    yz = 4 * Z[:, 2] + 0.02 * rs.standard_normal(80)
    out["zero"] = {"X": Z.tolist(), "y": yz.tolist(),
                   "mcuve": {"options": {"topK": 1, "numComponents": 1, "numResamples": 24},
                             **mcuve(Z, yz, top_k=1, A=1, R=24)}}
    # Small cases for rules the larger problems never reach.
    rs = np.random.RandomState(5)
    S = rs.standard_normal((5, 6))
    ys = 3 * S[:, 1] - S[:, 4] + 0.1 * rs.standard_normal(5)
    rs = np.random.RandomState(6)
    C = rs.standard_normal((10, 5))
    yc = 2 * C[:, 0] + C[:, 3] + 0.05 * rs.standard_normal(10)
    # Small integers and draws of 8 rows: every mean, product and sum is
    # exact (dyadic), so the coefficient is exactly 2 in every draw in any
    # summation order, here and in the port.
    x = np.array([3.0, -1, 4, 1, -5, 2, -2, 0, 1, -3])
    K = np.c_[x, np.zeros(10)]
    out["small"] = {
        "rankCap": {"X": S.tolist(), "y": ys.tolist(),
                    "cars": {"options": {"numIterations": 8, "numComponents": 4, "sampleFraction": 0.6, "numFolds": 2},
                             **cars(S, ys, N=8, A=4, F=2, fraction=0.6)}},
        "drawCap": {"X": C.tolist(), "y": yc.tolist(),
                    "mcuve": {"options": {"topK": 2, "numComponents": 1, "numResamples": 6, "sampleFraction": 0.95},
                              **mcuve(C, yc, top_k=2, A=1, R=6, fraction=0.95)}},
        "constantCoefficient": {"X": K.tolist(), "y": (2 * x).tolist(),
                                "mcuve": {"options": {"topK": 1, "numComponents": 1, "numResamples": 5, "sampleFraction": 0.8},
                                          **mcuve(K, 2 * x, top_k=1, A=1, R=5, fraction=0.8)}},
    }
    assert all(len(r) == 9 for r in out["small"]["drawCap"]["mcuve"]["sampleRows"])
    assert out["small"]["constantCoefficient"]["mcuve"]["featureScores"] == ["Infinity", 0.0]
    assert max(p["componentsUsed"] for p in out["small"]["rankCap"]["cars"]["path"]) == 2
    path = ROOT / "crates/patworks-core/tests/fixtures/selectors_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()

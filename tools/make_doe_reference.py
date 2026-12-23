#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for experimental design and the design space.

    python3 -I tools/make_doe_reference.py [--exhaustive]

Writes crates/patworks-core/tests/fixtures/doe_reference.json, read by
crates/patworks-core/tests/doe_reference.rs. Takes about half a minute;
--exhaustive (some ten minutes) also enumerates the 3^3 cases with 10, 14 and
15 runs (8.4, 20.1 and 17.4 million sets), whose optimum is otherwise a stored
constant (from an enumeration in C++) that the search below must reach.

Written from the publications and from the semantics of PATworks' .m files,
not from the Rust port:

- "published": rows MathWorks prints in the documentation of fracfact and
  ccdesign (R2026b pages), copied as they stand.
- "boxBehnken": the rows of Box and Behnken (1960), Technometrics 2, 455-475,
  Table 4, read from the page images a second time, as 0/1 patterns (the
  port's source lists factor numbers), with the pairs the paper prints as
  associates. A pattern row stands for all +-1 combinations of its ones
  (2^5 in 11 factors: the half with product +1; the paper does not print the
  sign).
- "confounding": effects up to two factors grouped by equal columns of the
  2^K table.
- "random": Latin hypercubes and run orders with NumPy's
  RandomState(seed).random_sample, which is MATLAB's rand for mt19937ar (seed
  0 is 5489 there), and randperm(n) as the stable argsort of n of them.
- "dOptimal": the largest log det(X'X + F'F/K). Method "exhaustive": every
  subset (or multiset) of candidates. Method "bound": Hadamard's inequality,
  q ln n, attained by an orthogonal array. Method "search": the best-pair
  exchange (Fedorov 1972: at each step the best of all row x candidate
  pairs, unlike the port's row-by-row exchange) from many random starts; a
  lower bound of the optimum, not a proof.
- "designSpace": the simulation of designSpaceMC with NumPy's
  RandomState(seed).standard_normal in the order the port documents (counts
  must agree exactly), and the exact probabilities: Student t with DFE
  degrees of freedom for one response, multivariate t with DFE - q + 1 for q
  responses of one model (Peterson 2004, J. Qual. Technol. 36, 139-153).
"""
import itertools
import json
import math
import pathlib
import sys

import numpy as np
from scipy.stats import multivariate_t, t as student

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "crates/patworks-core/tests/fixtures/doe_reference.json"
EXHAUSTIVE = "--exhaustive" in sys.argv


# ------------------------------------------------------------ model matrix

def factor(name, kind="continuous", bounds=(-1, 1), levels=None, group="mixture"):
    f = {"name": name, "type": kind, "bounds": list(bounds)}
    if levels:
        f["levels"] = levels
    if kind == "mixture":
        f["group"] = group
    return f


def code(factors, runs):
    """Physical rows (labels as text) to coded columns."""
    out = []
    for k, f in enumerate(factors):
        v = [r[k] for r in runs]
        if f["type"] == "categorical":
            out.append(np.array([f["levels"].index(x) for x in v]))
        elif f["type"] == "mixture":
            out.append(np.array(v, float))
        else:
            lo, hi = f["bounds"]
            out.append(2 * (np.array(v, float) - lo) / (hi - lo) - 1)
    return out


def model_matrix(factors, runs, model):
    """Intercept, basis, products of two, squares; each mixture group without its last part."""
    columns = code(factors, runs)
    basis = []  # (column, factor, is a dummy)
    for k, f in enumerate(factors):
        if f["type"] == "categorical":
            basis += [((columns[k] == j).astype(float), k, True) for j in range(1, len(f["levels"]))]
        elif f["type"] == "mixture" and not any(g["type"] == "mixture" and g["group"] == f["group"] for g in factors[k + 1:]):
            continue
        else:
            basis.append((columns[k], k, False))
    out = [np.ones(len(runs))] + [b[0] for b in basis]
    if model != "linear":
        out += [a[0] * b[0] for a, b in itertools.combinations(basis, 2) if not (a[2] and b[2] and a[1] == b[1])]
    if model == "quadratic":
        out += [b[0] ** 2 for b in basis if not b[2]]
    return np.column_stack(out)


# ------------------------------------------------------------ published rows

FRACFACT = {
    "a b c abc": ["-1 -1 -1 -1", "-1 -1 1 1", "-1 1 -1 1", "-1 1 1 -1", "1 -1 -1 1", "1 -1 1 -1", "1 1 -1 -1", "1 1 1 1"],
    "a b c d bcd acd": [
        "-1 -1 -1 -1 -1 -1", "-1 -1 -1 1 1 1", "-1 -1 1 -1 1 1", "-1 -1 1 1 -1 -1", "-1 1 -1 -1 1 -1",
        "-1 1 -1 1 -1 1", "-1 1 1 -1 -1 1", "-1 1 1 1 1 -1", "1 -1 -1 -1 -1 1", "1 -1 -1 1 1 -1",
        "1 -1 1 -1 1 -1", "1 -1 1 1 -1 1", "1 1 -1 -1 1 1", "1 1 -1 1 -1 -1", "1 1 1 -1 -1 -1"],
}
CCDESIGN3 = ["-1 -1 -1", "-1 -1 1", "-1 1 -1", "-1 1 1", "1 -1 -1", "1 -1 1", "1 1 -1", "1 1 1",
             "-1 0 0", "1 0 0", "0 -1 0", "0 1 0", "0 0 -1", "0 0 1"]


def rows(lines):
    return [[int(v) for v in line.split()] for line in lines]


def published():
    return {
        "fracfact": [{"generators": g, "rows": rows(r), "of": 2 ** len(set(g) - {" "})} for g, r in FRACFACT.items()],
        "ccdesign3faced": rows(CCDESIGN3),
    }


# ------------------------------------------------------------ Box-Behnken

PATTERNS = {
    6: "110100 011010 001101 100110 010011 101001",
    7: "0001110 1000011 0100101 1101000 0011001 1010100 0110010",
    9: "100100100 010010010 001001001 111000000 000111000 000000111 100010001 001100010 010001100 "
       "100001010 010100001 001010100 100100100 010010010 001001001",
    10: "0100011001 1100100001 0110001100 0101010010 1000000111 0011100001 1001001100 0010101010 1010010010 0001110100",
    11: "00100011101 10010001110 01001000111 10100100011 11010010001 11101001000 01110100100 00111010010 "
        "00011101001 10001110100 01000111010",
    12: "110010100000 011001010000 001100101000 000110010100 000011001010 000001100101 100000110010 010000011001 "
        "101000001100 010100000110 001010000011 100101000001",
    16: "1100010010000000 0011000100100000 0000100001001100 0000001000010011 "
        "0110001001000000 1001100000010000 0000010000100110 0000000110001001 "
        "0100110000001000 0001001100000010 1000000011000100 0010000000110001 "
        "0010011000000100 1000100100000001 0100000001100010 0001000010011000 "
        "1010000000001010 0101000000000101 0000101010100000 0000010101010000 "
        "0001010001000001 0010100010000010 1000001000101000 0100000100010100",
}
# Pairs printed in the paper as meeting twice (the others once, or never less).
ASSOCIATES = {
    6: "1 4;2 5;3 6",
    9: "1 4;1 7;4 7;2 5;2 8;5 8;3 6;3 9;6 9",
    10: "1 8;1 9;1 10;2 6;2 7;2 10;3 5;3 7;3 9;4 5;4 6;4 8;5 10;6 9;7 8",
    12: "1 7;2 8;3 9;4 10;5 11;6 12",
    16: "1 5;1 9;1 13;5 9;5 13;9 13;2 6;2 10;2 14;6 10;6 14;10 14;3 7;3 11;3 15;7 11;7 15;11 15;4 8;4 12;4 16;8 12;8 16;12 16",
}
# design.m, boxBehnkenCount
UPSTREAM_COUNTS = {6: 48, 7: 56, 9: 120, 10: 160, 11: 176, 12: 192, 16: 384}


def box_behnken():
    out = []
    for k in range(3, 18):
        if k in PATTERNS:
            blocks = [[j for j, c in enumerate(p) if c == "1"] for p in PATTERNS[k].split()]
        else:
            blocks = list(itertools.combinations(range(k), 2))
        X = []
        for b in blocks:
            for signs in itertools.product((-1, 1), repeat=len(b)):
                if len(b) == 5 and math.prod(signs) < 0:
                    continue
                row = [0] * k
                for j, s in zip(b, signs):
                    row[j] = s
                X.append(row)
        assert len(X) == UPSTREAM_COUNTS.get(k, 2 * k * (k - 1)), k
        meets = {p: 0 for p in itertools.combinations(range(1, k + 1), 2)}
        for b in blocks:
            for p in itertools.combinations(b, 2):
                meets[(p[0] + 1, p[1] + 1)] += 1
        if k in ASSOCIATES:
            printed = {tuple(map(int, p.split())) for p in ASSOCIATES[k].split(";")}
            assert {p for p, c in meets.items() if c == 2} == printed, k
        elif k in PATTERNS:
            assert len(set(meets.values())) == 1, k
        # Full quadratic: one rank short without a centre run, full with one.
        factors = [factor(f"x{j}") for j in range(k)]
        Q = model_matrix(factors, X + [[0] * k], "quadratic")
        q = Q.shape[1]
        assert np.linalg.matrix_rank(Q) == q and np.linalg.matrix_rank(Q[:-1]) == q - 1, k
        out.append({"factors": k, "rows": ["".join("-0+"[v + 1] for v in r) for r in X], "quadraticTerms": q})
    return out


# ------------------------------------------------------------ confounding

def confounding():
    out = []
    for g in ("a b c abc", "a b c d bcd acd", "a b ab", "a b c ab ac", "a b c d abcd", "a b c ab ac bc abc", "a c ac", "b A bA"):
        words = g.split()
        letters = sorted(set(g) - {" "}, key=lambda c: (c.isupper(), c))
        base = np.array(list(itertools.product((-1, 1), repeat=len(letters))))
        X = np.column_stack([np.prod([base[:, letters.index(c)] for c in w], axis=0) for w in words])
        p = len(words)
        effects = [(j,) for j in range(p)] + list(itertools.combinations(range(p), 2))
        groups = {}
        for e, cols in enumerate(effects):
            groups.setdefault(tuple(X[:, cols].prod(axis=1)), []).append(e)
        # Resolution: length of the shortest word of the defining relation.
        resolution = next((r for r in range(1, p + 1) for c in itertools.combinations(range(p), r)
                           if (X[:, c].prod(axis=1) == 1).all()), None)
        out.append({"generators": g, "rows": X, "groups": list(groups.values()), "resolution": resolution})
    return out


# ------------------------------------------------------------ random draws

def state(seed):
    return np.random.RandomState(seed or 5489)


def randperm(rs, n):
    return np.argsort(rs.random_sample(n), kind="stable")


def run_order(rs, codes, blocks, hard):
    order = []
    for b in dict.fromkeys(blocks):
        members = np.array([i for i, x in enumerate(blocks) if x == b])
        if not hard:
            order += list(members[randperm(rs, len(members))])
            continue
        settings = sorted({tuple(codes[i][j] for j in hard) for i in members})
        for u in randperm(rs, len(settings)):
            plot = np.array([i for i in members if tuple(codes[i][j] for j in hard) == settings[u]])
            order += list(plot[randperm(rs, len(plot))])
    return order


def random_cases():
    out = []
    for name, n, p, seed, forced, K in (("upstream", 9, 2, 15, 0, 1), ("seed 0", 12, 3, 0, 0, 1),
                                        ("forced run, two replicates", 40, 4, 77, 1, 2)):
        rs = state(seed)
        X = np.empty((n, p))
        for k in range(p):
            stratum = randperm(rs, n)
            X[:, k] = 2 * (stratum + rs.random_sample(n)) / n - 1
        rows_ = np.vstack([np.full((forced, p), 0.5)] + [X] * K)
        out.append({"name": name, "family": "latin-hypercube", "factors": p, "seed": seed, "forced": forced,
                    "replicates": K, "numRuns": len(rows_), "coded": rows_,
                    "runOrder": run_order(rs, rows_.tolist(), [0] * len(rows_), [])})
    for name, levels, seed, K, blocks, hard in (
            ("plain", 2, 2300, 1, None, []), ("blocks", 3, 5, 2, "aabbbaacc" * 6, []),
            ("whole plots", 3, 9, 2, None, [1]), ("blocks and two hard factors", 3, 41, 2, "xy" * 27, [2, 0])):
        g = np.linspace(-1, 1, levels)
        X = np.array([r[::-1] for r in itertools.product(g, repeat=3)])  # first factor fastest
        X = np.vstack([X] * K)
        labels = list(blocks or "a" * len(X))
        out.append({"name": name, "family": "full-factorial", "factors": 3, "levels": levels, "seed": seed, "replicates": K,
                    "blocks": blocks, "hard": hard, "coded": X, "runOrder": run_order(state(seed), X.tolist(), labels, hard)})
    return out


# ------------------------------------------------------------ D-optimal

def log_det(C, chosen, M0):
    sign, value = np.linalg.slogdet(C[list(chosen)].T @ C[list(chosen)] + M0)
    return value if sign > 0 else -np.inf


def exhaustive(C, n, M0, repeats):
    outer = np.einsum("ij,ik->ijk", C, C)
    best = 0.0
    sets = (itertools.combinations_with_replacement if repeats else itertools.combinations)(range(len(C)), n)
    while True:
        batch = np.array(list(itertools.islice(sets, 50000)))
        if not len(batch):
            return math.log(best)
        M = np.zeros((len(batch),) + M0.shape) + M0
        for j in range(n):
            M += outer[batch[:, j]]
        best = max(best, np.linalg.det(M).max())


def best_pair_search(C, n, starts, seed):
    rng = np.random.default_rng(seed)
    N = len(C)
    best, hits = -np.inf, 0
    for _ in range(starts):
        chosen = list(rng.choice(N, n, replace=False))
        while np.linalg.matrix_rank(C[chosen]) < C.shape[1]:
            chosen = list(rng.choice(N, n, replace=False))
        while True:
            W = C @ np.linalg.inv(C[chosen].T @ C[chosen])
            d = np.einsum("ij,ij->i", W, C)
            gain = (1 - d[chosen])[:, None] * (1 + d)[None, :] + (W[chosen] @ C.T) ** 2
            gain[:, chosen] = 0
            i, j = np.unravel_index(np.argmax(gain), gain.shape)
            if gain[i, j] <= 1 + 1e-9:
                break
            chosen[i] = int(j)
        value = log_det(C, chosen, 0)
        hits = hits + 1 if abs(value - best) < 1e-8 else (1 if value > best else hits)
        best = max(best, value)
    return best, hits


def lattice(degree, parts):
    if parts == 1:
        return [[degree]]
    return [[a] + r for a in range(degree + 1) for r in lattice(degree - a, parts - 1)]


def d_optimal():
    out = []
    grid = lambda levels, k: [list(r) for r in itertools.product(np.linspace(-1, 1, levels), repeat=k)]
    numeric = lambda k: [factor(f"x{j + 1}") for j in range(k)]

    def case(name, factors, candidates, model, n, fixed=(), K=1, repeats=False, method="exhaustive", value=None, starts=0,
             constraint=None, give=False):
        C = model_matrix(factors, candidates, model)
        q = C.shape[1]
        F = model_matrix(factors, list(fixed), model) if fixed else np.zeros((0, q))
        M0 = F.T @ F / K
        count = math.comb(len(C) + (n - 1 if repeats else 0), n)
        note = None
        if method == "stored":
            method = "exhaustive"
            if EXHAUSTIVE:
                again = exhaustive(C, n, M0, repeats)
                assert abs(again - value) < 2e-9, (name, again)
                note = "enumerated in this run"
            else:
                again, hits = best_pair_search(C, n, starts, 7)
                assert abs(again - value) < 2e-9, (name, again)
                note = f"stored value; the best-pair search reaches it in {hits} of {starts} starts"
        elif method == "exhaustive":
            value = exhaustive(C, n, M0, repeats)
        elif method == "bound":
            value = q * math.log(n)
        else:
            again, hits = best_pair_search(C, n, starts, 7)
            if value is not None:
                assert abs(again - value) < 2e-9, (name, again)
            value, note = again, f"{hits} of {starts} starts"
        print(f"  {name}: {value:.9f} ({method}, {count} sets{'; ' + note if note else ''})", flush=True)
        entry = {"name": name, "factors": factors, "model": model, "numRuns": len(fixed) + K * n, "forced": list(fixed),
                 "replicates": K, "avoidDuplicates": not repeats, "method": method, "logDet": value + q * math.log(K),
                 "terms": q, "constraint": constraint}
        if give:
            entry["candidates"] = candidates
        out.append(entry)

    two = numeric(2)
    for n in (6, 7, 8):
        case(f"3^2 quadratic n={n}", two, grid(3, 2), "quadratic", n)
    for n in (9, 12):
        case(f"3^2 quadratic n={n}, repeats", two, grid(3, 2), "quadratic", n, repeats=True)
    # Leaving out the weight 1/K here picks a plan 0.2 lower in log determinant.
    fixed = [[0.5, 1.0], [0.0, 0.5], [1.0, 0.5], [0.5, 0.0]]
    C, F = (model_matrix(two, r, "quadratic") for r in (grid(3, 2), fixed))
    plain, weighted = (max(itertools.combinations(range(9), 4), key=lambda s: log_det(C, s, F.T @ F / w)) for w in (1, 3))
    assert log_det(C, weighted, F.T @ F / 3) - log_det(C, plain, F.T @ F / 3) > 0.2
    case("3^2 quadratic, 4 forced, 3 replicates of 4", two, grid(3, 2), "quadratic", 4, fixed=fixed, K=3)
    abc = [factor(c, "mixture", (0, 1)) for c in "ABC"]
    points = [[v / 3 for v in r] for r in lattice(3, 3)]
    for n in (6, 8):
        case(f"mixture {{3,3}} quadratic n={n}", abc, points, "quadratic", n)
    half = [r for r in grid(3, 2) if sum(r) <= 1]
    case("x1+x2<=1 quadratic n=7", two, half, "quadratic", 7, constraint="sum<=1")
    case("x1+x2<=1 quadratic n=9, repeats", two, half, "quadratic", 9, repeats=True, constraint="sum<=1")
    mixed = [factor("x"), factor("cat", "categorical", (0, 0), ["P", "Q", "R"])]
    case("3 levels x 3 labels linear n=6", mixed, [[a, c] for a in (-1.0, 0.0, 1.0) for c in "PQR"], "linear", 6)
    process = [factor("Temperature", bounds=(20, 80)), factor("pH", bounds=(4, 8))]
    case("DOEDesignTest: 6 candidates, one forced", process, [[a, b] for a in (20.0, 50.0, 80.0) for b in (4.0, 8.0)],
         "linear", 4, fixed=[[35.0, 5.0]], give=True)
    case("3^3 quadratic n=20", numeric(3), grid(3, 3), "quadratic", 20)
    for n, value in ((10, 14.098509683), (14, 18.691257349), (15, 19.304117651)):
        case(f"3^3 quadratic n={n}", numeric(3), grid(3, 3), "quadratic", n, method="stored", value=value, starts=300)
    seven = [dict(factor(f"x{j + 1}"), levels=[-1, 1]) for j in range(11)]
    case("2^7 linear n=8", seven[:7], grid(2, 7), "linear", 8, method="bound")
    case("2^11 linear n=12", seven, grid(2, 11), "linear", 12, method="bound")
    case("3^4 interactions n=16", numeric(4), grid(3, 4), "interactions", 16, method="bound")
    case("3^4 quadratic n=18", numeric(4), grid(3, 4), "quadratic", 18, method="search", value=31.540077460, starts=300)
    case("3^5 quadratic n=26", numeric(5), grid(3, 5), "quadratic", 26, method="search", value=53.114398405, starts=60)
    return out


# ------------------------------------------------------------ design space

def simulate(parts, B, seed, predictive):
    """parts: (X of the feasible grid rows, coefficients, residuals, dfe); see the port's documented order."""
    rs = state(seed)
    n = len(parts[0][0])
    q_all = sum(p[1].shape[1] for p in parts)
    Y = np.empty((B, n, q_all))
    prepared = []
    for X, beta, E, R, dfe in parts:
        q = beta.shape[1]
        S = E.T @ E
        joint = q > 1 and dfe >= q
        prepared.append((X @ np.linalg.inv(R), X @ beta, S, dfe, q, joint, np.linalg.cholesky(S) if joint else None))
    for b in range(B):
        at = 0
        for P, mu, S, dfe, q, joint, L in prepared:
            if joint:
                A = np.diag([math.sqrt((rs.standard_normal(dfe - i) ** 2).sum()) for i in range(q)])
                for j in range(q):
                    for i in range(j + 1, q):
                        A[i, j] = rs.standard_normal()
                K = L @ np.linalg.inv(A.T)
                D = np.zeros((n, q))
                for k in range(q):
                    e = P @ rs.standard_normal(P.shape[1]) + (rs.standard_normal(n) if predictive else 0)
                    D += np.outer(e, K[:, k])
            else:
                D = np.empty((n, q))
                for r in range(q):
                    s = math.sqrt(S[r, r] / (rs.standard_normal(dfe) ** 2).sum())
                    D[:, r] = s * (P @ rs.standard_normal(P.shape[1]) + (rs.standard_normal(n) if predictive else 0))
            Y[b, :, at:at + q] = mu + D
            at += q
    return Y


def exact(parts, specs, predictive):
    """Marginal and, for one model, joint probability of every feasible grid row; and the exact SD (NaN if none)."""
    n = len(parts[0][0])
    marginal, sd, at = [], [], 0
    joint = np.ones(n)
    for X, beta, E, R, dfe in parts:
        q = beta.shape[1]
        S = E.T @ E
        h = np.einsum("ij,jk,ik->i", X, np.linalg.inv(R.T @ R), X) + (1 if predictive else 0)
        together = q > 1 and dfe >= q
        nu = dfe - q + 1 if together else dfe
        mu = X @ beta
        lo, hi = specs[at:at + q, 0], specs[at:at + q, 1]
        for r in range(q):
            scale = np.sqrt(h * S[r, r] / nu)
            marginal.append(student.cdf((hi[r] - mu[:, r]) / scale, nu) - student.cdf((lo[r] - mu[:, r]) / scale, nu))
            sd.append(scale * math.sqrt(nu / (nu - 2)) if nu > 2 else np.full(n, np.nan))
        if together:
            for i in range(n):
                joint[i] *= multivariate_t.cdf(hi, loc=mu[i], shape=h[i] * S / nu, df=nu, lower_limit=lo,
                                               maxpts=200000, random_state=1)
        else:
            for m in marginal[-q:]:
                joint *= m
        at += q
    return np.column_stack(marginal), joint, np.column_stack(sd)


def fit(factors, runs, y, model):
    X = model_matrix(factors, runs, model)
    beta = np.linalg.lstsq(X, y, rcond=None)[0]
    return X, beta, y - X @ beta


def design_space():
    rng = np.random.default_rng(20261222)
    out = []

    def case(name, models, specs, grid, options, B, seed, feasible=None, exact_too=False, warnings=()):
        """grid: physical rows (labels as text) in MATLAB's order, None where the mixture cannot close."""
        ok = [i for i, r in enumerate(grid) if r is not None]
        specs = np.array(specs, float)
        for predictive in (True, False):
            parts = []
            for m in models:
                X, beta, E = fit(m["factors"], m["runs"], np.array(m["y"]), m["model"])
                R = np.linalg.qr(X)[1]
                parts.append((model_matrix(m["factors"], [grid[i] for i in ok], m["model"]), beta, E, R, len(X) - X.shape[1]))
            Y = simulate(parts, B, seed, predictive)
            inside = (Y >= specs[:, 0]) & (Y <= specs[:, 1])
            entry = {"name": name + (", predictive" if predictive else ", mean"), "models": models, "specs": specs,
                     "options": dict(options, mode="predictive" if predictive else "mean", numSimulations=B, seed=seed),
                     "feasible": ok, "points": len(grid), "joint": inside.all(axis=2).sum(axis=0),
                     "marginal": inside.sum(axis=0), "mean": Y.mean(axis=0), "sd": Y.std(axis=0, ddof=1), "warnings": list(warnings)}
            if exact_too:
                m, j, s = exact(parts, specs, predictive)
                entry["exact"] = {"marginal": m, "joint": j, "sd": s, "dfe": parts[0][4]}
            out.append(entry)
            print(f"  {entry['name']}: {len(ok)} of {len(grid)} points", flush=True)

    grid2 = lambda a, b, G: [[x, y] for x in np.linspace(*a, G) for y in np.linspace(*b, G)]
    ts = [factor("Temperature", bounds=(50, 90)), factor("Speed", bounds=(100, 300))]
    T, S = rng.uniform(50, 90, 20), rng.uniform(100, 300, 20)
    y1 = 98 - 0.015 * (T - 70) ** 2 - 0.0004 * (S - 200) ** 2 + 0.6 * rng.standard_normal(20)
    one = {"factors": ts, "runs": np.column_stack([T, S]).tolist(), "y": y1[:, None].tolist(), "model": "quadratic"}
    case("one response, DFE 14", [one], [[95, 98.5]], grid2((50, 90), (100, 300), 7), {"gridSize": 7}, 400, 77, exact_too=True)

    # q = 3 with DFE 6: t with 4, not 6, degrees of freedom.
    T, S = rng.uniform(50, 90, 9), rng.uniform(100, 300, 9)
    mix = np.array([[1, 0, 0], [0.9, 0.44, 0], [-0.5, 0.3, 0.8]])
    Y3 = np.column_stack([10 + 0.1 * T, 5 - 0.02 * S, 0.05 * T + 0.01 * S]) + 0.5 * rng.standard_normal((9, 3)) @ mix.T
    three = {"factors": ts, "runs": np.column_stack([T, S]).tolist(), "y": Y3.tolist(), "model": "linear"}
    case("three joint responses, DFE 6", [three], [[15, 18.5], [-math.inf, 2.2], [4, math.inf]],
         grid2((50, 90), (100, 300), 5), {"gridSize": 5}, 400, 12, exact_too=True)

    # Two models, the second with its labels in another order; one plotted factor.
    a = [factor("T", bounds=(0, 10)), factor("Cat", "categorical", (0, 0), ["P", "Q"]), factor("pH", bounds=(4, 8))]
    b = [a[0], dict(a[1], levels=["Q", "P"]), a[2]]
    n = 16
    runs = [[float(x), "PQ"[k % 2], float(z)] for k, (x, z) in enumerate(zip(rng.uniform(0, 10, n), rng.uniform(4, 8, n)))]
    x = np.array([r[0] for r in runs])
    isq = np.array([r[1] == "Q" for r in runs], float)
    z = rng.standard_normal((n, 3))
    first = {"factors": a, "runs": runs, "y": np.column_stack([1 + 0.5 * x + isq + 0.3 * z[:, 0], 2 - 0.3 * x + 0.3 * (z[:, 0] + z[:, 1])]).tolist(), "model": "linear"}
    second = {"factors": b, "runs": runs, "y": (3 * isq + 0.1 * x + 0.2 * z[:, 2])[:, None].tolist(), "model": "linear"}
    case("two models, label fixed, one axis", [first, second], [[2, 6], [-1.5, 3], [3, math.inf]],
         [[t, "Q", 6.0] for t in np.linspace(0, 10, 9)],
         {"gridSize": 9, "plotFactors": ["T"], "fixedValues": {"Cat": "Q"}}, 300, 5, exact_too=True)

    # Mixture with a bounded pair that closes the sum (AxisAndBugFixesTest).
    m = [factor("A", "mixture", (0, 1)), factor("B", "mixture", (0, 0.3)), factor("C", "mixture", (0, 0.3)), factor("T", bounds=(20, 80))]
    blends = [[1, 0, 0], [0.7, 0.3, 0], [0.7, 0, 0.3], [0.4, 0.3, 0.3], [0.7, 0.15, 0.15], [0.85, 0.15, 0]]
    runs = [blend + [t] for t in (20, 50, 80) for blend in blends]
    r = np.array(runs, float)
    y = r @ np.array([2, 3, 1, 0.01]) + 0.1 * rng.standard_normal(18)
    grid = [[float(p), (1 - p) / 2, (1 - p) / 2, float(t)] if p >= 0.4 - 1e-9 else None
            for p in np.linspace(0, 1, 11) for t in np.linspace(20, 80, 11)]
    case("mixture closed by two parts", [{"factors": m, "runs": runs, "y": y[:, None].tolist(), "model": "linear"}], [[2, 2.7]],
         grid, {"gridSize": 11, "plotFactors": ["A", "T"]}, 200, 3)

    # DFE 2 < q = 3: independent draws, t with 2 degrees of freedom.
    few = {"factors": ts, "runs": three["runs"][:5], "y": three["y"][:5], "model": "linear"}
    case("fallback, DFE 2", [few], [[15, 18.5], [-math.inf, 2.2], [4, math.inf]], grid2((50, 90), (100, 300), 5),
         {"gridSize": 5}, 200, 8, warnings=["patworks:doe:IndependentResponses", "patworks:doe:UndefinedSpread"])
    return out


def enc(value):
    if isinstance(value, dict):
        return {k: enc(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [enc(v) for v in value]
    if isinstance(value, np.ndarray):
        return enc(value.tolist())
    if isinstance(value, (np.floating, float)):
        v = float(value)
        return None if math.isnan(v) else ("Infinity" if v == math.inf else "-Infinity" if v == -math.inf else v)
    if isinstance(value, np.integer):
        return int(value)
    return value


def main():
    out = {
        "source": f"tools/make_doe_reference.py (NumPy {np.__version__})",
        "published": published(),
        "boxBehnken": box_behnken(),
        "confounding": confounding(),
        "random": random_cases(),
        "dOptimal": d_optimal(),
        "designSpace": design_space(),
    }
    OUT.write_text(json.dumps(enc(out), separators=(",", ":")) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main()

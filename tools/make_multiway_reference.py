#!/usr/bin/env python3
"""Independent NumPy/SciPy reference for PARAFAC and Tucker.

    python3 -I tools/make_multiway_reference.py      (two or three minutes)

Written from the definitions (Harshman 1970; Tucker 1966; De Lathauwer et al.
2000; Bro and Kiers 2003; Tomasi and Bro 2005) and from what the help text of
PATworks' PARAFAC and Tucker fixes: the start, the order of the modes (the
samples last), the stopping rule, unit profiles with a positive largest entry,
the size in the scores, components in descending size of the scores. Nothing
here shares code or layout with the Rust port: arrays stay whole (einsum) and
every least-squares problem goes to numpy.linalg.lstsq, not to normal
equations.

  optima   What the models are to find, whatever the way there. PARAFAC:
           alternating least squares from ten random starts, the best one
           polished by scipy.optimize.least_squares over all profiles at once
           until its gradient is gone. Tucker (hooi): alternating eigenvectors
           from ten random starts. With gaps: least_squares over the observed
           cells alone, with the mean sample among the unknowns where the
           model centers, so no imputation is involved.
  paths    The sums of squared residuals after every sweep, from singular
           vectors (numpy.linalg.svd) or from RandomState(seed).standard_normal
           (the polar method on MATLAB's generator, column by column, mode by
           mode), with the default stopping rule.
  core     The core consistency of the profiles of a path, from the core that
           lstsq finds on the whole Kronecker product, every component with the
           same size in all modes (Bro's corcond.m of the N-way toolbox).
  shared   The same of an array that is not quite trilinear, with one weak
           component: there the value depends on how the sizes are shared.
           `oneMode` has what comes out with all of the size in one mode.

The array: 12 samples x 15 emission x 11 excitation channels, three
fluorophores with overlapping bands, noise of 1 % of the largest value.

Writes crates/patworks-core/tests/fixtures/multiway_reference.json, read by
crates/patworks-core/tests/multiway_models.rs and tools/check_multiway.mjs.
"""
import json
import pathlib

import numpy as np
from scipy.optimize import least_squares

LETTERS = "ijk"


def landscapes():
    r = np.random.default_rng(20261226)
    emission, excitation = np.linspace(300, 480, 15), np.linspace(230, 320, 11)
    band = lambda x, at, width: np.exp(-0.5 * ((x - at) / width) ** 2)
    b = np.column_stack([band(emission, 340, 22), band(emission, 375, 28), band(emission, 420, 25)])
    c = np.column_stack([band(excitation, 255, 12), band(excitation, 275, 14), band(excitation, 240, 11) + 0.6 * band(excitation, 295, 12)])
    a = r.uniform(0.2, 2.0, (12, 3)) * [1.5, 1.0, 0.7]
    x = np.einsum("ir,jr,kr->ijk", a, b, c)
    return x + 0.01 * x.max() * r.standard_normal(x.shape), r


def built(factors):
    return np.einsum("ir,jr,kr->ijk", *factors)


def solve_mode(x, factors, mode):
    """The least-squares factor of one mode with the others fixed, by lstsq on the array laid out along it."""
    rest = [m for m in range(3) if m != mode]
    design = np.einsum("jr,kr->jkr", factors[rest[0]], factors[rest[1]]).reshape(-1, factors[0].shape[1])
    rows = np.moveaxis(x, mode, 0).reshape(x.shape[mode], -1)
    return np.linalg.lstsq(design, rows.T, rcond=None)[0].T


def canonical(x, factors, samples):
    """Unit profiles, positive at their largest entry; amounts by least squares; by descending size as the sweep left it."""
    factors = [f.copy() for f in factors]
    size = np.linalg.norm(factors[samples], axis=0)
    for m in range(3):
        if m != samples:
            length = np.linalg.norm(factors[m], axis=0)
            top = factors[m][np.abs(factors[m]).argmax(axis=0), np.arange(len(length))]
            size = size * length
            factors[m] = factors[m] / (length * np.sign(top))
    factors = [f[:, np.argsort(-size, kind="stable")] for f in factors]
    factors[samples] = solve_mode(x, factors, samples)
    return factors


def centered(x, samples, center):
    mean = x.mean(axis=samples, keepdims=True) if center else np.zeros_like(x[:1] if samples == 0 else np.take(x, [0], axis=samples))
    return x - mean, mean


def path(x, rank, samples=0, center=False, start="svd", seed=2300, iterations=200, tolerance=1e-8):
    """PARAFAC as the help text says it: the objective after every sweep, and the end."""
    x, _ = centered(x, samples, center)
    if start == "svd":
        factors = [np.linalg.svd(np.moveaxis(x, m, 0).reshape(x.shape[m], -1), full_matrices=False)[0][:, :rank] for m in range(3)]
    else:
        stream = np.random.RandomState(seed)
        factors = [stream.standard_normal(x.shape[m] * rank).reshape(x.shape[m], rank, order="F") for m in range(3)]
    history = [((x - built(factors)) ** 2).sum()]
    order = [m for m in range(3) if m != samples] + [samples]
    converged = False
    for sweep in range(1, iterations + 1):
        for m in order:
            factors[m] = solve_mode(x, factors, m)
        history.append(((x - built(factors)) ** 2).sum())
        if sweep > 1 and abs(history[-2] - history[-1]) <= tolerance * history[-2]:
            converged = True
            break
    factors = canonical(x, factors, samples)
    return {"history": history, "converged": converged, "factors": [f.tolist() for f in factors], "coreConsistency": consistency(x, factors)}


def shares(factors, holder=None):
    """The same components, each with the same size in every mode, or with all of it in the mode `holder`."""
    size = np.sqrt((np.einsum("ir,jr,kr->rijk", *factors) ** 2).sum(axis=(1, 2, 3)))
    return [f / np.linalg.norm(f, axis=0) * (np.cbrt(size) if holder is None else size if m == holder else 1) for m, f in enumerate(factors)]


def consistency(x, factors, holder=None):
    factors = shares(factors, holder)
    rank = factors[0].shape[1]
    core = np.linalg.lstsq(np.kron(np.kron(factors[0], factors[1]), factors[2]), x.ravel(), rcond=None)[0].reshape(rank, rank, rank)
    ideal = np.zeros((rank, rank, rank))
    ideal[np.arange(rank), np.arange(rank), np.arange(rank)] = 1
    return 100 * (1 - ((core - ideal) ** 2).sum() / rank)


def shaded(seed=0):
    """Landscapes of three fluorophores, the third weak, whose own absorption takes some of the exciting light; four decimals."""
    r = np.random.default_rng(seed)
    a = r.random((12, 3)) * [1, 0.5, 0.1]
    b, c = [np.column_stack([np.exp(-(((np.arange(n) - r.uniform(1, n - 2)) / r.uniform(*width)) ** 2)) for _ in range(3)]) for n, width in ((12, (1.5, 3.5)), (8, (1.2, 3)))]
    x = built([a, b, c]) * np.exp(-0.3 * np.einsum("ir,kr->ik", a, c))[:, None, :]
    x = np.round(x + 0.002 * r.standard_normal(x.shape), 4)
    fitted = path(x, 3, iterations=5000, tolerance=1e-13)
    assert fitted["converged"]
    factors = [np.array(f) for f in fitted["factors"]]
    return {
        "array": {"data": x.ravel().tolist(), "shape": list(x.shape)},
        "options": {"numComponents": 3},
        "objective": fitted["history"][-1],
        "coreConsistency": fitted["coreConsistency"],
        "oneMode": [consistency(x, factors, m) for m in range(3)],
    }


def cut(theta, shape, rank):
    ends = np.cumsum([n * rank for n in shape])
    return [part.reshape(n, rank) for part, n in zip(np.split(theta[: ends[-1]], ends[:-1]), shape)]


def optimum(x, rank, r, samples=0, center=False, seen=None):
    """The least sum of squares over the observed cells: ALS from random starts, then all unknowns at once."""
    shape = x.shape
    seen = np.ones(shape, bool) if seen is None else seen
    gaps = not seen.all()
    fixed, _ = centered(x, samples, center and not gaps)  # (the mean of complete data is no unknown)
    free_mean = center and gaps
    values = np.where(seen, fixed, 0.0)

    def residuals(theta):
        model = built(cut(theta, shape, rank))
        if free_mean:
            model = model + np.expand_dims(theta[sum(shape) * rank :].reshape([n for m, n in enumerate(shape) if m != samples]), samples)
        return (values - model)[seen]

    best = None
    for _ in range(10):
        factors = [r.standard_normal((n, rank)) for n in shape]
        filled = np.where(seen, fixed, np.nanmean(np.where(seen, fixed, np.nan)))
        mean = 0
        for _ in range(150):
            mean = filled.mean(axis=samples, keepdims=True) if free_mean else 0
            for m in range(3):
                factors[m] = solve_mode(filled - mean, factors, m)
            filled = np.where(seen, fixed, built(factors) + mean)
        theta = np.concatenate([f.ravel() for f in factors] + ([np.ravel(mean)] if free_mean else []))
        error = (residuals(theta) ** 2).sum()
        if best is None or error < best[0]:
            best = (error, theta)
    fit = least_squares(residuals, best[1], method="trf", x_scale="jac", ftol=1e-15, xtol=1e-15, gtol=1e-14, max_nfev=400)
    whole = built(cut(fit.x, shape, rank))
    if free_mean:
        mean = fit.x[sum(shape) * rank :].reshape([n for m, n in enumerate(shape) if m != samples])
        whole = whole + np.expand_dims(mean, samples)
    out = {"objective": float(2 * fit.cost), "gradient": float(np.abs(fit.grad).max())}
    assert out["gradient"] < 1e-6, out
    if gaps:
        return out | {"imputed": whole[~seen].tolist()}
    factors = canonical(fixed, cut(fit.x, shape, rank), samples)
    return out | {"factors": [f.tolist() for f in factors], "coreConsistency": consistency(fixed, factors)}


# ---------------------------------------------------------------- Tucker

def projectors(bases):
    return [(u @ u.T).tolist() for u in bases]


def bases_of(x, ranks):
    return [np.linalg.svd(np.moveaxis(x, m, 0).reshape(x.shape[m], -1), full_matrices=False)[0][:, : ranks[m]] for m in range(3)]


def projected(x, bases):
    return np.einsum("abc,ia,jb,kc->ijk", np.einsum("ijk,ia,jb,kc->abc", x, *bases), *bases)


def sweep_of(x, bases, ranks, order):
    for m in order:
        rest = [n for n in range(3) if n != m]
        squeezed = np.einsum("ijk," + LETTERS[rest[0]] + "a," + LETTERS[rest[1]] + "b->" + LETTERS[m] + "ab", x, bases[rest[0]], bases[rest[1]])
        flat = squeezed.reshape(x.shape[m], -1)
        bases[m] = np.linalg.eigh(flat @ flat.T)[1][:, ::-1][:, : ranks[m]]
    return bases


def tucker(x, ranks, r, samples=0, center=True, tolerance=1e-8, sweeps=100):
    x, _ = centered(x, samples, center)
    order = [m for m in range(3) if m != samples] + [samples]
    first = bases_of(x, ranks)
    error = lambda bases: ((x - projected(x, bases)) ** 2).sum()
    history = [error(first)]
    bases = [b.copy() for b in first]
    for sweep in range(1, sweeps + 1):
        bases = sweep_of(x, bases, ranks, order)
        history.append(error(bases))
        if sweep > 1 and abs(history[-2] - history[-1]) <= tolerance * history[-2]:
            break
    best = None
    for _ in range(10):
        bases = [np.linalg.qr(r.standard_normal((n, k)))[0] for n, k in zip(x.shape, ranks)]
        for _ in range(300):
            bases = sweep_of(x, bases, ranks, order)
        if best is None or error(bases) < best[0]:
            best = (error(bases), [b.copy() for b in bases])
    # Scores are least squares on the patterns that core and feature bases make: their fit is a projection of the samples.
    def scored(bases):
        core = np.einsum("ijk,ia,jb,kc->abc", x, *bases)
        lists = {m: bases[m] if m != samples else np.eye(ranks[m]) for m in range(3)}
        patterns = np.moveaxis(np.einsum("abc,ia,jb,kc->ijk", core, lists[0], lists[1], lists[2]), samples, 0).reshape(ranks[samples], -1)
        rows = np.moveaxis(x, samples, 0).reshape(x.shape[samples], -1)
        left = rows - rows @ np.linalg.pinv(patterns) @ patterns
        return (left ** 2).sum(axis=1).tolist()

    return {
        "hosvd": {"objective": history[0], "projectors": projectors(first), "qResiduals": scored(first)},
        "hooi": {"history": history, "objective": best[0], "projectors": projectors(best[1]), "qResiduals": scored(best[1])},
    }


def mean_fill(x, seen, samples=0):
    """Every gap at the mean of its variable over the samples; a variable that no sample has at the mean of all observed cells."""
    counts = seen.sum(axis=samples, keepdims=True)
    own = np.where(seen, x, 0.0).sum(axis=samples, keepdims=True) / np.maximum(counts, 1)
    return np.where(seen, x, np.where(counts > 0, own, x[seen].mean()))


def tucker_gaps(x, seen, ranks, center, algorithm, tolerance=1e-8, rounds=100):
    """Imputation as the help text says it: decompose the completed array, write the model into the gaps, again."""
    filled = mean_fill(x, seen)
    mean = filled.mean(axis=0, keepdims=True) if center else 0.0
    bases = bases_of(filled - mean, ranks)
    model = projected(filled - mean, bases) + mean
    history = [((x - model)[seen] ** 2).sum()]
    order = [1, 2, 0]
    for turn in range(1, rounds + 1):
        filled = np.where(seen, x, model)
        mean = filled.mean(axis=0, keepdims=True) if center else 0.0
        bases = sweep_of(filled - mean, bases, ranks, order) if algorithm == "hooi" else bases_of(filled - mean, ranks)
        model = projected(filled - mean, bases) + mean
        history.append(((x - model)[seen] ** 2).sum())
        if turn > 1 and abs(history[-2] - history[-1]) <= tolerance * history[-2]:
            break
    return {"history": history, "imputed": filled[~seen].tolist()}


def tucker_least(x, seen, ranks):
    """The least sum of squares over the observed cells that core and bases (without a mean) can give."""
    shape, sizes = x.shape, [n * k for n, k in zip(x.shape, ranks)]
    def model(theta):
        parts = np.split(theta, np.cumsum(sizes))
        return np.einsum("abc,ia,jb,kc->ijk", parts[3].reshape(ranks), *[p.reshape(n, k) for p, n, k in zip(parts, shape, ranks)])
    filled = mean_fill(x, seen)
    bases = bases_of(filled, ranks)
    start = np.concatenate([b.ravel() for b in bases] + [np.einsum("ijk,ia,jb,kc->abc", filled, *bases).ravel()])
    fit = least_squares(lambda t: (x - model(t))[seen], start, method="trf", ftol=1e-15, xtol=1e-15, gtol=1e-13, max_nfev=400)
    return {"objective": float(2 * fit.cost), "gradient": float(np.abs(fit.grad).max()), "imputed": model(fit.x)[~seen].tolist()}


def main() -> None:
    x, r = landscapes()
    seen = r.random(x.shape) > 0.12
    seen[:, 4, 5] = False  # one cell that no sample has
    turned = np.transpose(x, (1, 0, 2))  # the samples in the second mode
    out = {
        "note": "make_multiway_reference.py: arrays in C order, gaps null; factors as rows of each mode.",
        "array": {"data": x.ravel().tolist(), "shape": list(x.shape)},
        "gaps": [int(k) for k in np.flatnonzero(~seen.ravel())],
        "parafac": {
            "optima": [{"options": {"numComponents": k, "center": center}, **optimum(x, k, r, center=center)} for k, center in ((2, False), (3, False), (2, True))]
            + [{"turned": True, "options": {"numComponents": 3, "sampleMode": 2}, **optimum(turned, 3, r, samples=1)}],
            "paths": [
                {"options": {"numComponents": 3}, **path(x, 3)},
                {"options": {"numComponents": 2, "center": True}, **path(x, 2, center=True)},
                {"options": {"numComponents": 2, "initialization": "random", "seed": 7}, **path(x, 2, start="random", seed=7)},
                {"options": {"numComponents": 4, "maxIterations": 60}, **path(x, 4, iterations=60)},
                {"turned": True, "options": {"numComponents": 3, "sampleMode": 2, "tolerance": 1e-6}, **path(turned, 3, samples=1, tolerance=1e-6)},
            ],
            "gaps": [{"options": {"numComponents": k, "center": center}, **optimum(x, k, r, center=center, seen=seen)} for k, center in ((3, False), (2, True))],
            "shared": shaded(),
        },
        "tucker": {
            "complete": [
                {"options": {"ranks": ranks, "center": center, "sampleMode": samples + 1}, "turned": samples == 1, **tucker(turned if samples else x, ranks, r, samples, center)}
                for ranks, center, samples in (([2, 3, 2], True, 0), ([3, 3, 3], False, 0), ([4, 2, 3], True, 1))
            ],
            "gaps": [
                {"options": {"ranks": [2, 2, 2], "center": center, "algorithm": algorithm}, **tucker_gaps(np.where(seen, x, 0.0), seen, [2, 2, 2], center, algorithm)}
                for center in (False, True)
                for algorithm in ("hosvd", "hooi")
            ],
            "least": {"options": {"ranks": [2, 2, 2], "center": False, "algorithm": "hooi"}, **tucker_least(np.where(seen, x, 0.0), seen, [2, 2, 2])},
        },
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/multiway_reference.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target.name}")
    for entry in out["parafac"]["optima"]:
        print("  PARAFAC", entry["options"], f"objective {entry['objective']:.6g}, gradient {entry['gradient']:.1e}, core consistency {entry['coreConsistency']:.1f}")
    for entry in out["parafac"]["paths"]:
        print("  path", entry["options"], len(entry["history"]) - 1, "sweeps, core consistency", round(entry["coreConsistency"], 1))
    for entry in out["parafac"]["gaps"]:
        print("  with gaps", entry["options"], f"objective {entry['objective']:.6g}, gradient {entry['gradient']:.1e}")
    print("  sizes shared", round(out["parafac"]["shared"]["coreConsistency"], 1), "and in one mode", [round(v, 1) for v in out["parafac"]["shared"]["oneMode"]])
    for entry in out["tucker"]["complete"]:
        print("  Tucker", entry["options"], f"hosvd {entry['hosvd']['objective']:.8g}, hooi {entry['hooi']['objective']:.8g}, {len(entry['hooi']['history']) - 1} sweeps")
    print("  Tucker with gaps", [len(e["history"]) - 1 for e in out["tucker"]["gaps"]], out["tucker"]["least"]["objective"], out["tucker"]["least"]["gradient"])


if __name__ == "__main__":
    main()

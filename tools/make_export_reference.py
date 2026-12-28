#!/usr/bin/env python3
"""Predictions, T2, Q, leverage and limits of the export cases from the definitions.

    python3 -I tools/make_export_reference.py

An independent NumPy/SciPy implementation that shares no code with the
engine or the generated source: MSC, EMSC and a scaled reference by numpy.linalg.lstsq, polynomial baselines by polyfit, the
smooth curves of Eilers from the second differences by scipy.linalg.solveh_banded with the
weights of each paper, the orthogonal
filters from their papers (SVD, eigenvalues of the covariance), Savitzky-Golay by
scipy.signal.savgol_filter, the gap derivative and the moving mean by
scipy.ndimage.correlate1d, PLS1 by NIPALS with deflation, PCR by the SVD,
the smoothers, baselines and corrections of single spectra as
tools/make_smoothers_reference.py has them from their papers, PCA by the SVD too, the largest loading of each component positive,
LS-SVM as one linear system in the multipliers and the offset, SVR and SVMDA as
tools/make_svm_reference.py solves them (libsvm, its multipliers then made exact),
leverage from the hat matrix of the centred scores (pinv), limits by
numpy.percentile, and the T2 and Q limits of a new sample from the F quantile
(scipy.stats) and Jackson and Mudholkar's formula on the eigenvalues of the
residual covariance (SVD). It also makes the four probes of PATworks'
limitRuleExample, which the two rules judge differently. Data: crates/patworks-core/tests/fixtures/export_patworks.json
and web/data/beer.json. Writes export_reference.json beside the first.

Tolerance (recorded, used by tools/check_export.mjs): 1e-10 absolute plus
1e-10 relative, PATworks' own for a bundle. The two implementations differ
by rounding of well-conditioned fits (1e-13 or so here); T2 squares scores
divided by their variance and stays well inside it.
"""
import importlib.util
import json
import pathlib
from functools import cache

import numpy as np
from scipy.linalg import solveh_banded
from scipy.ndimage import correlate1d, median_filter
from scipy.signal import savgol_filter
from scipy.spatial import ConvexHull
from scipy.stats import f as f_distribution, norm

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "crates/patworks-core/tests/fixtures"
MODES = {"nearest": "nearest", "mirror": "mirror", "wrap": "wrap", "constant": "constant"}


def array(rows):
    return np.array([[np.nan if v is None else v for v in row] for row in rows], dtype=float)


def leading(A, count):
    """The first right singular vectors of A, as columns."""
    return np.linalg.svd(A, full_matrices=False)[2][:count].T


def within(X, labels):
    """The rows of each label about their own mean, one block for each."""
    labels = np.array(labels)
    return [X[labels == k] - X[labels == k].mean(0) for k in np.unique(labels)]


def filter_step(step, X, y):
    """The orthogonal filters, from their papers (one response)."""
    op, mean = step["op"], X.mean(0)
    E, f = X - mean, y - y.mean()
    external = np.array(step["xExternal"]) if "xExternal" in step else None
    if op == "GLSW":
        # (I + C / alpha^2)^(-1/2), C the covariance of the nuisance over its largest eigenvalue.
        D, offset = external, 0
        if step.get("mode") == "paired":
            D = external - np.array(step["xReference"])
            offset = D.mean(0)
        if step.get("mode") == "grouped":
            blocks = within(external, step["externalSampleIDs"])
            C = sum(b.T @ b / (len(b) - 1) for b in blocks) / len(blocks)
        else:
            C = np.cov(D, rowvar=False)
        d, V = np.linalg.eigh(C)
        if step.get("normalization") != "covariance":
            d = d / d.max()
        G = V * (1 + np.maximum(d, 0) / step.get("alpha", 0.02) ** 2) ** -0.5 @ V.T
        return lambda Z: (Z - offset) @ G
    if op in ("EPO", "DirectOrthogonalization"):
        # A projection: every direction at once.
        if op == "DirectOrthogonalization":
            P = leading(E - np.outer(f, f @ E) / (f @ f), step.get("numComponents", 1))
        elif external is None:
            P = np.zeros((X.shape[1], 0))
        else:
            blocks = within(external, step.get("externalSampleIDs", [0] * len(external)))
            P = leading(np.vstack(blocks), step.get("numComponents", 2))
        return lambda Z: Z - (Z - mean) @ P @ P.T
    count, method = step.get("numComponents", 1), step.get("method")
    parts = []
    for _ in range(count):
        if op == "OPLSFilter":
            w = E.T @ f
            w /= np.linalg.norm(w)
            p = E.T @ (E @ w)
            weight = p - (p @ w) * w
        elif method == "fearn":
            c = E.T @ f
            weight = leading(E - np.outer(E @ c, c) / (c @ c), 1)[:, 0]
        else:
            t = E @ leading(E, 1)[:, 0]
            inverse = np.linalg.pinv(E, rcond=1e-12)
            for _ in range(500):
                clean = t - f * (f @ t) / (f @ f)
                weight = inverse @ clean if method == "wold" else E.T @ clean / np.linalg.norm(E.T @ clean)
                new = E @ weight
                done = np.linalg.norm(new - t) < 1e-6 * np.linalg.norm(t)
                if method == "wold" or not done:
                    t = new
                if done:
                    break
            if method == "sjoblom":
                weight = E.T @ (t - f * (f @ t) / (f @ f))
        weight = weight / np.linalg.norm(weight)
        score = E @ weight
        loading = E.T @ score / (score @ score)
        E = E - np.outer(score, loading)
        parts.append((weight, loading))

    def deflate(Z):
        Z = Z - mean
        for weight, loading in parts:
            Z = Z - np.outer(Z @ weight, loading)
        return Z + mean
    return deflate


@cache
def roughness(p):
    """D'D of the second differences D, by its diagonals (the upper form of solveh_banded)."""
    D = np.diff(np.eye(p), 2, axis=0)
    return np.array([np.r_[np.zeros(k), np.diag(D.T @ D, k)] for k in (2, 1, 0)])


def curve(z, w, lam):
    """Eilers (2003): the curve of least sum w (z - c)^2 + lam sum (second difference of c)^2."""
    A = lam * roughness(len(z))
    A[2] += w
    return solveh_banded(A, w * z)


def smoother_step(step, X):
    """A Whittaker smoother, or the row minus an asymmetric curve of its kind."""
    op, lam, rounds = step["op"], step.get("lambda", 1e4), step.get("maxIterations", 100)
    if op == "WhittakerFilter":
        w = np.array(step.get("weights", np.ones(X.shape[1])))
        if lam == "cv":
            # Each channel from the curve of all others; one lambda for all rows.
            def left_out(z, j, candidate):
                return z[j] - curve(z, np.where(np.arange(len(z)) == j, 0, w), candidate)[j]
            total = [sum(np.sqrt(np.mean([left_out(z, j, k) ** 2 for j in range(len(z))])) for z in X) for k in step["lambdaGrid"]]
            lam = step["lambdaGrid"][int(np.argmin(total))]
        return lambda Z: np.array([curve(z, w, lam) for z in Z])

    def above(z):
        w = np.ones(len(z))
        for t in range(rounds):
            d = z - curve(z, w, lam)
            low = d < 0
            if op == "AsLS":
                # Eilers and Boelens (2005)
                new = np.where(low, 1 - step.get("asymmetry", 0.01), step.get("asymmetry", 0.01))
                if np.array_equal(new, w):
                    break
            elif op == "AirPLS":
                # Zhang et al. (2010), t from 0
                total = np.abs(d[low]).sum()
                if total < 0.001 * np.abs(z).sum():
                    break
                new = np.where(low, np.exp(t * np.abs(d) / total), 0)
                new[[0, -1]] = np.exp(t * np.abs(d[low]).max() / total)
            else:
                # Baek et al. (2015)
                m, s = d[low].mean(), d[low].std()
                new = 1 / (1 + np.exp(np.clip(2 * (d - (2 * s - m)) / s, -709, 709)))
                if np.linalg.norm(w - new) < step.get("tolerance", 0.01) * np.linalg.norm(w):
                    break
            w = new
        return d
    return lambda Z: np.array([above(z) for z in Z])


@cache
def beside(name):
    """The module of another reference script, which has these steps from their papers."""
    spec = importlib.util.spec_from_file_location(name, ROOT / f"tools/{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def lower_hull(z):
    """The band under z, from the corners of its convex hull that face down."""
    t = np.arange(len(z))
    hull = ConvexHull(np.column_stack([t, z]))
    down = hull.simplices[hull.equations[:, 1] < 0]
    corners = np.unique(np.r_[0, len(z) - 1, down.ravel()])
    return np.interp(t, corners, z[corners])


def filter_of_one(step, X, axis, y):
    """The steps of tools/make_smoothers_reference.py, or None for another."""
    papers = beside("make_smoothers_reference")
    op, option = step["op"], step.get
    place = np.array(option("axis"), dtype=float) if option("positionUnits") == "axis" else np.arange(X.shape[1], dtype=float)
    if op == "ModifiedSincFilter":
        return lambda Z: papers.sinc_filter(Z, option("window", 21), option("n", 6), option("alpha", 4), option("paddingMode", "interp"))
    if op == "GaussianSmoother":
        return lambda Z: papers.gaussian(Z, place, option("sigma", 2), option("truncate", 4))
    if op == "LOWESSSmoother":
        return lambda Z: papers.lowess(Z, place, option("span", 0.05), 0)
    if op == "SplineBaseline":
        def between(Z):
            out = Z - papers.spline_baseline(Z, step["indices"])
            out[:, step["indices"]] = 0
            return out
        return between
    if op == "PoissonScaler":
        # Keenan and Kotula (2004): the root of the mean, and of a share of the largest mean
        by = 1 if option("dimension") == "samples" else 0
        extra = option("offsetPercent", 3) / 100 * np.abs(X.mean(by)).max()
        return lambda Z: Z / np.sqrt(np.abs(Z.mean(1, keepdims=True) if by else X.mean(0)) + extra)
    if op == "OPLEC":
        direction, _ = papers.oplec_fit(X, y, option("numComponents", 3))
        return lambda Z: Z / (Z @ direction)[:, None]
    if op == "EISC":
        known = np.array(step["constituentSpectra"], dtype=float).reshape(-1, X.shape[1]).T if "constituentSpectra" in step else None
        return papers.eisc_fit(X, y, option("order", 2), np.median(X, axis=0) if option("method") == "median" else None, known)
    if op == "VSN":
        raman = beside("make_raman_reference")
        learned = raman.vsn(X, {k: v for k, v in step.items() if k != "op"})
        return lambda Z: raman.vsn_apply(Z, learned["probability"] ** 2, learned["order"])
    if op == "IModPolyBaseline":
        return lambda Z: Z - papers.imodpoly(Z, option("order", 5), option("tolerance", 0.05), option("maxIterations", 100))
    if op == "BackgroundFit":
        return lambda Z: np.array(beside("make_raman_reference").background_fit(Z, {k: v for k, v in step.items() if k != "op"})["corrected"])
    if op == "WaveletDenoiser":
        low = papers.wavelet_filters()[option("wavelet", "sym8")]
        level = option("level", max(1, int(np.log2(X.shape[1] / (len(low) - 1)))))
        return lambda Z: papers.wavelet_denoise(Z, low, level, option("threshold", "sure"), option("thresholdRule", "soft"), option("extension", "symmetric"), option("noiseEstimate", "finest"))
    if op == "TopHatBaseline":
        return lambda Z: Z - papers.tophat(Z, int(option("halfWidth", 25)), option("smoothBaseline", False))
    if op == "SNIPBaseline":
        return lambda Z: Z - papers.snip(Z, int(option("maxHalfWidth", 20)), option("decreasing", False), option("transform") == "lls")
    if op == "MedianFilter":
        # (scipy's "reflect" repeats the last value, as "reflect" does here)
        return lambda Z: median_filter(Z, (1, step["window"]), mode=option("paddingMode", "nearest"), cval=0)
    if op == "HampelFilter":
        def despike(z):
            out = z.copy()
            for found in beside("make_raman_reference").hampel(z, option("window", 7), option("threshold", 3), option("minDeviation", 0)):
                out[found["column"]] = found["localMedian"]
            return out
        return lambda Z: np.array([despike(z) for z in Z])
    if op == "RubberbandBaseline":
        return lambda Z: np.array([z - lower_hull(z) for z in Z])
    if op == "PSplineSmoother":
        shape = (place, option("numKnots", 101), option("degree", 3), option("order", 2))
        lam = option("lambda", 1)
        if lam == "cv":
            lam = step["lambdaGrid"][int(papers.pspline_search(X, *shape, step["lambdaGrid"], "cv")[2].sum(0).argmin())]
        return lambda Z: papers.pspline(Z, *shape, lam)[0]
    return None


def fit_step(step, X, axis, y):
    """(function of new rows, output axis) of one step learned from X."""
    op = step["op"]
    if op == "SIMCADerivative":
        half = step["window"] // 2
        return (lambda Z: beside("make_smoothers_reference").simca(Z, step["window"])), axis[half:-half]
    if op == "SpectralBandFeatures":
        measures = step.get("measures", ["area", "height", "position"])
        return (lambda Z: beside("make_smoothers_reference").bands(Z, np.array(axis, dtype=float), step["bands"], measures, step.get("baselineCorrection", True))), np.arange(len(step["bands"]) * len(measures))
    known = filter_of_one(step, X, axis, y)
    if known is not None:
        return known, axis
    if op in ("EPO", "GLSW", "DirectOrthogonalization", "OPLSFilter", "OSC"):
        return filter_step(step, X, y), axis
    if op in ("WhittakerFilter", "AsLS", "AirPLS", "ArPLS"):
        return smoother_step(step, X), axis
    if op == "SNV":
        return (lambda Z: (Z - Z.mean(1, keepdims=True)) / Z.std(1, keepdims=True)), axis
    if op == "MSC":
        reference = np.median(X, axis=0) if step.get("method") == "median" else X.mean(0)
        w = np.array(step.get("weights", np.ones(X.shape[1])))
        design = np.column_stack([reference, np.ones_like(reference)]) * w[:, None]

        def msc(Z):
            slope, offset = np.linalg.lstsq(design, (Z * w).T, rcond=None)[0]
            return (Z - offset[:, None]) / slope[:, None]
        return msc, axis
    if op == "EMSC":
        reference = np.median(X, axis=0) if step.get("method") == "median" else X.mean(0)
        w = np.array(step.get("weights", np.ones(X.shape[1])))
        terms = [np.linspace(-1, 1, X.shape[1]) ** k for k in range(step["order"] + 1)] + [np.array(v) for v in step.get("interferences", [])]
        if "interferentSamples" in step:
            terms += list(np.linalg.svd(np.array(step["interferentSamples"]))[2][:step.get("numInterferentComponents", 1)])
        terms = np.array(terms)

        def emsc(Z):
            c = np.linalg.lstsq(np.vstack([reference, terms]).T * w[:, None], (Z * w).T, rcond=None)[0]
            return (Z - c[1:].T @ terms) / c[0][:, None]
        return emsc, axis
    if op == "PolynomialBaseline":
        t = np.linspace(-1, 1, X.shape[1])
        at = np.array(step.get("indices", range(X.shape[1])))
        return (lambda Z: Z - np.polynomial.polynomial.polyval(t, np.polynomial.polynomial.polyfit(t[at], Z[:, at].T, step["order"]))), axis
    if op == "VectorNormalizer":
        return (lambda Z: Z / np.linalg.norm(Z, step.get("lNorm", 2), axis=1, keepdims=True)), axis
    if op == "RangeNormalizer":
        low = np.min if step.get("useMin", True) else (lambda z: 0)
        return (lambda Z: np.array([(z - low(z)) / (z.max() - low(z)) for z in Z])), axis
    if op == "MinMaxScaler":
        low, high = step.get("featureRange", [0, 1])
        a, b = X.min(0), X.max(0)
        inside = (lambda Y: np.clip(Y, low, high)) if step.get("clip") else (lambda Y: Y)
        return (lambda Z: inside(low + (high - low) * (Z - a) / (b - a))), axis
    if op == "PeakNormalizer":
        return (lambda Z: Z / Z[:, [step["point"]]]), axis
    if op == "BandNormalizer":
        at = slice(step["start"], step["end"])
        place = np.arange(X.shape[1], dtype=float)
        if step["positionUnits"] == "axis":
            place = np.array(step["axis"])
            at = np.flatnonzero((place >= step["start"]) & (place <= step["end"]))

        def level(z):
            c, v = place[at], z[at]
            if step.get("baselineCorrection"):
                v = v - (v[0] + (v[-1] - v[0]) * (c - c[0]) / (c[-1] - c[0]))
            up = np.argsort(c)
            return np.trapezoid(v[up], c[up]) if step.get("aggregation") == "area" else v.mean()
        return (lambda Z: np.array([z / level(z) for z in Z])), axis
    if op == "NonNegativeClip":
        return (np.abs if step.get("mode") == "abs" else lambda Z: np.where(Z > 0, Z, 0)), axis
    if op in ("SubsetSNV", "CenteredVectorNormalizer"):
        def scaled(z):
            part = z[step["variables"]]
            return (z - part.mean()) / (part.std(ddof=1) if op == "SubsetSNV" else np.linalg.norm(part - part.mean()))
        return (lambda Z: np.array([scaled(z) for z in Z])), axis
    if op == "PQN":
        at = step.get("variables", list(range(X.shape[1])))
        known = np.atleast_2d(step.get("reference", X))
        if step.get("initialNormalization") != "none":
            known = known / np.abs(known[:, at]).sum(1, keepdims=True)
        middle = np.median(known, axis=0)
        return (lambda Z: Z / np.median(Z[:, at] / middle[at], axis=1, keepdims=True)), axis
    if op == "RNV":
        def robust(z):
            cut = np.percentile(z, step.get("percentile", 25))
            return (z - cut) / (z[z <= cut].std() + step.get("epsilon", 1e-10))
        return (lambda Z: np.array([robust(z) for z in Z])), axis
    if op == "IntensityConverter":
        # Kubelka-Munk's K/S = (1 - R)^2 / 2R, solved for R where it is asked for.
        kind = step.get("outputUnit", "transmittance")
        if step.get("inputUnit") == "kubelka_munk":
            return (lambda Z: 1 / (1 + Z + np.sqrt(Z * (Z + 2)))), axis
        return {"transmittance": lambda Z: np.exp(-Z * np.log(10)), "kubelka_munk": lambda Z: (1 / Z + Z) / 2 - 1}.get(kind, lambda Z: -np.log(Z) / np.log(10)), axis
    if op == "LinearBaseline":
        ends = [0, X.shape[1] - 1]

        def line(Z):
            out = Z - np.array([np.interp(np.arange(X.shape[1]), ends, z[ends]) for z in Z])
            out[:, ends] = 0
            return out
        return line, axis
    if op == "ConstantBaseline":
        at = (axis >= step["start"]) & (axis <= step["end"]) if step.get("positionUnits") == "axis" else slice(step.get("start", 0), step.get("end", 1) + 1)
        return (lambda Z: Z - Z[:, at].mean(1, keepdims=True)), axis
    if op == "ReferenceBaseline":
        reference = np.array(step["reference"])
        if not step.get("scaleReference"):
            return (lambda Z: Z - reference), axis
        at = slice(step.get("start"), step.get("end"))
        return (lambda Z: Z - np.linalg.lstsq(reference[at][:, None], Z[:, at].T, rcond=None)[0].T * reference), axis
    if op == "SavGol":
        return (lambda Z: savgol_filter(Z, step["window"], step["polyOrder"], deriv=step["derivative"], mode=step["paddingMode"], axis=1)), axis
    if op == "NorrisWilliamsDerivative":
        w, g, d = step["window"], step["gapSize"], step["derivative"]
        difference = np.zeros(g)
        difference[0] = 1 / g
        difference[-1] = -1 / g if d == 1 else 1 / g
        if d == 2:
            difference[(g - 1) // 2] = -2 / g
        kernel = np.convolve(np.ones(w) / w, difference)[::-1]
        return window(kernel, (len(kernel) - 1) // 2, step.get("paddingMode", "nearest")), axis
    if op == "MeanFilter":
        w = step["window"]
        return window(np.ones(w) / w, w // 2, step["paddingMode"]), axis
    if op in ("StandardScaler", "ParetoScaler"):
        sd = X.std(0, ddof=STANDARD_DDOF)
        scale = sd if op == "StandardScaler" else np.sqrt(sd)
        return (lambda Z: (Z - X.mean(0)) / scale), axis
    if op == "FittedImputer":
        fill = (np.nanmean if step["strategy"] == "mean" else np.nanmedian)(X, axis=0)
        return (lambda Z: np.where(np.isnan(Z), fill, Z)), axis
    if op == "pca":
        scores = fit_model(step, X, np.zeros(len(X)))[0]
        return scores, np.arange(step["numComponents"])
    if op == "RangeSelector":
        keep = np.flatnonzero(np.any([(axis >= a) & (axis <= b) for a, b in step["ranges"]], axis=0))
    elif op == "IndexSelector":
        keep = np.array(step["features"])
    else:
        raise ValueError(op)
    return (lambda Z: Z[:, keep]), axis[keep]


# PATworks' StandardScaler and ParetoScaler use the population SD (std(X, 1, 1)).
STANDARD_DDOF = 0


def window(kernel, left, mode):
    """Correlate rows with `kernel`, `left` weights before the output's column."""
    size = len(kernel)
    right = size - left - 1

    def apply(Z):
        # An odd symmetric support, so that correlate1d is centred.
        full = np.concatenate([np.zeros(max(right - left, 0)), kernel, np.zeros(max(left - right, 0))])
        return correlate1d(Z, full, axis=1, mode=MODES[mode], cval=0.0)
    return apply


@cache
def solvers():
    """The module of tools/make_svm_reference.py."""
    spec = importlib.util.spec_from_file_location("make_svm_reference", ROOT / "tools/make_svm_reference.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    # libsvm's multipliers are good to about 1e-6: nearer than 1e-5 to an end of its box, one is at that end.
    # (The optimality conditions, which the module tests to 1e-8, would not hold if it were not.)
    module.in_box.__defaults__ = (1e-5,)

    def exact(K, b, limit, target, sides=None, size=None):
        """As the module's own, but the change of libsvm's multipliers is the smallest that does it: with a
        linear kernel and few variables others have the same weights."""
        free = np.flatnonzero(module.in_box(np.abs(b), 0, limit))
        held = np.where(np.abs(b) < np.asarray(limit) / 2, 0, np.sign(b) * limit)
        held[free] = b[free]
        more = [np.ones(len(free))] + ([] if sides is None else [sides[free]])
        A = np.block([[K[np.ix_(free, free)], np.array(more).T], [np.array(more), np.zeros((len(more), len(more)))]])
        # (the offset itself is an unknown, not its change)
        known = np.r_[target[free] - K[free] @ held, round(b.sum(), 6) - held.sum(), [] if sides is None else size - np.abs(held).sum()]
        change = np.linalg.lstsq(A, known, rcond=1e-13)[0]
        held[free] += change[:len(free)]
        # (single precision and a kernel matrix near singular; the optimality conditions decide)
        assert np.abs(held - b).max() < 1e-3 * max(1, np.max(limit)), "the exact multipliers are not those of libsvm"
        return held, change[len(free)], None if sides is None else change[-1]
    module.exact = exact
    return module


def least_squares_machine(X, y, gamma=10, kernel="rbf", kernelScale=None, degree=3, coef0=1):
    """Suykens and Vandewalle (1999): [0 1'; 1 K + I / gamma] [b; a] = [0; y], on autoscaled X."""
    mean, sd = X.mean(0), X.std(0, ddof=1)
    # (a channel that is 0 in every row has no spread, and is left as it is)
    sd = np.where(sd > 1e-12 * np.abs(X).max(), sd, 1)
    Z, n = (X - mean) / sd, len(y)
    if kernel == "rbf" and kernelScale is None:
        kernelScale = solvers().median_width(Z)

    def alike(A):
        if kernel == "rbf":
            return np.exp(-((A[:, None] - Z[None]) ** 2).sum(2) / 2 / kernelScale ** 2)
        inner = A @ Z.T
        if kernel == "linear":
            return inner
        inner = inner / kernelScale ** 2 + coef0
        return np.tanh(inner) if kernel == "sigmoid" else inner ** degree
    system = np.block([[np.zeros((1, 1)), np.ones((1, n))], [np.ones((n, 1)), alike(Z) + np.eye(n) / gamma]])
    b, *a = np.linalg.solve(system, np.r_[0, y])
    return lambda N: alike((N - mean) / sd) @ np.array(a) + b


def machine(step, Z, y):
    options = {k: v for k, v in step.items() if k != "op"}
    if step["op"] == "lssvm":
        return least_squares_machine(Z, y, **options)
    options = {{"kernel": "kind", "kernelScale": "width", "boxConstraint": "C", "classWeights": "weights"}.get(k, k): v for k, v in options.items()}
    if step["op"] == "svr":
        return lambda N: np.array(solvers().regression(Z, y, N, **options)["predictions"])
    # (sd of a channel that is 0 in every row: such a channel is left out, as its weight is 0)
    seen = np.ptp(Z, axis=0) > 0
    return lambda N: np.array(solvers().vector_classifier(Z[:, seen], y, N[:, seen], **options)["scores"])


def fit_model(step, Z, y):
    """predict (the scores of a PCA, the decision values of SVMDA), scores and Q functions of the final model."""
    if step["op"] in ("lssvm", "svr", "svmda"):
        return machine(step, Z, y), None, None
    if step["op"] == "mlr":
        mean, ybar = Z.mean(0), y.mean()
        b = np.linalg.lstsq(Z - mean, y - ybar, rcond=None)[0]
        return (lambda N: (N - mean) @ b + ybar), None, None
    A = step.get("components", step.get("numComponents"))
    if step["op"] == "pls":
        mean, ybar = Z.mean(0), y.mean()
        sx = Z.std(0, ddof=1) if step["scale"] else np.ones(Z.shape[1])
        sy = y.std(ddof=1) if step["scale"] else 1.0
        E, f = (Z - mean) / sx, (y - ybar) / sy
        W, P, q = [], [], []
        for _ in range(A):
            w = E.T @ f
            w /= np.linalg.norm(w)
            t = E @ w
            p = E.T @ t / (t @ t)
            q.append(f @ t / (t @ t))
            E = E - np.outer(t, p)
            W.append(w)
            P.append(p)
        W, P, q = np.array(W).T, np.array(P).T, np.array(q)
        R = W @ np.linalg.inv(P.T @ W)
        b = R @ q
    else:
        centred = step.get("fitIntercept", True)
        mean = Z.mean(0) if centred else np.zeros(Z.shape[1])
        ybar = y.mean() if centred else 0.0
        sx, sy = np.ones(Z.shape[1]), 1.0
        U, s, V = np.linalg.svd(Z - mean, full_matrices=False)
        turn = np.sign(V[np.arange(len(V)), np.abs(V).argmax(1)])
        U, V = U * turn, V * turn[:, None]
        R = P = V[:A].T
        b = R @ (U[:, :A].T @ (y - ybar) / s[:A])

    def scores(N):
        return (N - mean) / sx @ R

    def residual(N):
        return ((N - mean) / sx - scores(N) @ P.T) * sx
    variance = (scores(Z) ** 2).sum(0) / (len(Z) - 1)
    if step["op"] == "pca":
        size = np.sqrt(variance) if step.get("whiten") else 1
        return (lambda N: scores(N) / size), (lambda N: (scores(N) ** 2 / variance).sum(1), scores, P), residual
    return (lambda N: (N - mean) / sx @ b * sy + ybar), (lambda N: (scores(N) ** 2 / variance).sum(1), scores, P * sx[:, None]), residual


def parametric_limits(Z, T, residual, confidence=0.95):
    """The limits of a new sample: Hotelling's T2 (Tracy, Young and Mason) and Jackson and Mudholkar's Q."""
    n, a = T.shape
    t2 = a * (n * n - 1) / (n * (n - a)) * f_distribution.ppf(confidence, a, n - a)
    values = np.linalg.svd(residual - residual.mean(0), compute_uv=False) ** 2 / (n - 1)
    values = values[values > 1e-12 * Z.var(0, ddof=1).sum()]
    one, two, three = ((values ** k).sum() for k in (1, 2, 3))
    h = 1 - 2 * one * three / (3 * two ** 2)
    z = norm.ppf(confidence)
    return [float(t2), float(one * (1 + z * h * np.sqrt(2 * two) / one + two * h * (h - 1) / one ** 2) ** (1 / h))]


def evaluate(steps, X, y, axis, probes, domain, corrected=0):
    Z, N, axis = X, probes, np.asarray(axis, dtype=float)
    first = None
    for step in steps[:-1]:
        apply, axis = fit_step(step, Z, axis, y)
        Z, N = apply(Z), apply(N)
        first = N if first is None else first
    predict, latent, residual = fit_model(steps[-1], Z, y)
    out = {"predictions": predict(N).tolist()}
    if corrected:
        # The probes after the first step, every so many channels.
        out["corrected"] = first[:, ::corrected].tolist()
    if domain:
        t2, scores, _ = latent
        T = scores(Z)

        def q(M):
            return (residual(M) ** 2).sum(1)
        centre = T.mean(0)
        H = np.linalg.pinv(T - centre)

        def leverage(M):
            return 1 / len(T) + (((scores(M) - centre) @ H) ** 2).sum(1)
        percentiles = [float(np.percentile(f(Z), 95)) for f in (t2, q, leverage)]
        out["limits"] = {"percentile": percentiles}
        if steps[-1].get("fitIntercept", True):
            out["limits"]["parametric"] = [*parametric_limits(Z, T, residual(Z)), percentiles[2]]
        out["t2"], out["q"], out["leverage"] = (f(N).tolist() for f in (t2, q, leverage))
    return out


def rule_probes(step, X, y):
    """limitRuleExample: only T2 raised, only Q raised (each halfway between its two limits), the mean, far outside."""
    _, (t2, scores, P), residual = fit_model(step, X, y)
    centre = X.mean(0)
    # A loading times a number moves the first score only, a calibration residual Q only.
    inside, outside = P[:, 0], residual(X[:1])[0]
    middle = [(np.percentile(f, 95) + limit) / 2 for f, limit in zip((t2(X), (residual(X) ** 2).sum(1)), parametric_limits(X, scores(X), residual(X)))]
    a, b = np.sqrt(middle[0] / t2((centre + inside)[None])[0]) * inside, np.sqrt(middle[1] / (residual((centre + outside)[None]) ** 2).sum()) * outside
    return centre + np.array([a, b, 0 * a, 10 * a + 10 * b])


def main():
    patworks = json.loads((FIXTURES / "export_patworks.json").read_text(encoding="utf-8"))
    raw = patworks["raw"]
    cases = {}
    for case in raw["cases"]:
        cases[case["name"]] = evaluate(case["steps"], array(raw[case["data"]]), np.array(raw["y"]), raw["axis"],
                                       array(raw[case["probes"]]), case["domain"])
    beer = json.loads((ROOT / "web/data/beer.json").read_text(encoding="utf-8"))
    cases["BeerPLS"] = evaluate(raw["beer"]["steps"], np.array(beer["calibration"]["X"]), np.array(beer["calibration"]["y"], dtype=float),
                                beer["axis"], np.array(beer["test"]["X"]), True)
    # EMSC on the beers: the default, and with everything it can hold. The last
    # is stored with its steps, as the made-up spectra are options of it.
    calibration, axis = np.array(beer["calibration"]["X"]), np.array(beer["axis"])
    bands = [np.exp(-((axis - centre) / 40) ** 2) for centre in (1450, 1930)]
    full = {"op": "EMSC", "order": 1, "method": "median", "interferences": [bands[0].tolist()],
            "interferentSamples": np.outer([1, 2, -1], bands[1]).tolist(), "numInterferentComponents": 1,
            "weights": np.where(axis < 1150, 0, 1 + (axis > 1800)).tolist()}
    for name, step in (("BeerEMSC", {"op": "EMSC", "order": 2}), ("BeerEMSCFull", full)):
        steps = [step, {"op": "pls", "components": 3, "scale": False}]
        cases[name] = {"steps": steps, **evaluate(steps, calibration, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], np.array(beer["test"]["X"]), True)}
    listed = patworks["catalogue"]
    for name, step in listed["steps"].items():
        if step.get("reference") == "probe":
            step = {**step, "reference": listed["probes"][0]}
        step = {k: listed[v] if k in ("xExternal", "xReference") else v for k, v in step.items()}
        shift = listed["shift"] if name in listed["shifted"] else 0
        cases[f"Catalogue_{name}"] = evaluate([step, {"op": "pls", "components": listed["components"].get(name, 2), "scale": False}], array(listed["X"]), np.array(listed["y"]), listed["axis"], array(listed["probes"]) - shift, True)
    smooth = patworks["adaptive"]
    place = list(range(1, 72))
    for name, step, at in [(name, step, place) for name, step in smooth["steps"].items()] + [(name, step, smooth["bands"]["axis"]) for name, step in smooth["bands"]["steps"].items()]:
        step = {k: smooth[v] if v == "band" else v for k, v in step.items()}
        cases[f"Adaptive_{name}"] = evaluate([step, {"op": "pls", "components": 2, "scale": False}], array(smooth["X"]), np.array(smooth["y"]), at, array(smooth["probes"]), False, corrected=1)
    # Beer spectra, the baseline first as it is used.
    for name, step in (("BeerAsLS", {"op": "AsLS", "lambda": 100, "asymmetry": 0.05}), ("BeerAirPLS", {"op": "AirPLS", "lambda": 100}), ("BeerArPLS", {"op": "ArPLS", "lambda": 100, "tolerance": 0.05})):
        steps = [step, {"op": "SNV"}, {"op": "pls", "components": 3, "scale": False}]
        cases[name] = {"steps": steps, **evaluate(steps, calibration, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], np.array(beer["test"]["X"])[:5], False, corrected=25)}
    steps = [{"op": "PolynomialBaseline", "order": 2}, {"op": "SNV"}, {"op": "pls", "components": 4, "scale": False}]
    cases["BeerDetrend"] = {"steps": steps, **evaluate(steps, calibration, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], np.array(beer["test"]["X"]), True)}
    # The filters that learn from y, behind SNV and before a selection.
    for name, step in (("BeerOPLS", {"op": "OPLSFilter", "numComponents": 2}), ("BeerOSC", {"op": "OSC", "numComponents": 2, "method": "wold"})):
        steps = [{"op": "SNV"}, step, {"op": "RangeSelector", "ranges": [[1200, 1800]]}, {"op": "pls", "components": 2, "scale": False}]
        cases[name] = {"steps": steps, **evaluate(steps, calibration, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], np.array(beer["test"]["X"]), True)}
    # Support vector machines: PATworks' cases, one for each response, and beer.
    for group in ("machines", "zeros"):
        listed = patworks["machines"][group]
        for case in listed["cases"]:
            answers = [np.array(listed["group"])] if case["answer"] == "group" else [np.array(y) for y in listed["y"]]
            for k, answer in enumerate(answers):
                cases[f"{case['name']}{k + 1 if len(answers) > 1 else ''}"] = evaluate(case["steps"], array(listed["X"]), answer, listed["axis"], array(listed["probes"]), False)
    extract = np.array(beer["calibration"]["y"], dtype=float)
    level = np.where(extract < 10.6, "low", np.where(extract < 11.5, "medium", "high"))
    scores = [{"op": "SNV"}, {"op": "pca", "numComponents": 6}]
    for name, steps, answer in (
        ("BeerLSSVM", [{"op": "SNV"}, {"op": "lssvm", "gamma": 100}], extract),
        ("BeerLSSVMPolynomial", [*scores, {"op": "lssvm", "kernel": "polynomial", "kernelScale": 3, "degree": 2, "coef0": 0.5}], extract),
        ("BeerSVR", [*scores, {"op": "svr", "boxConstraint": 5}], extract),
        ("BeerSVRLinear", [{"op": "SNV"}, {"op": "svr", "kernel": "linear", "boxConstraint": 0.01}], extract),
        ("BeerSVMDA", [*scores, {"op": "svmda", "kernel": "rbf", "boxConstraint": 3}], level),
        ("BeerSVMDALinear", [{"op": "SNV"}, {"op": "svmda", "boxConstraint": 0.01, "classWeights": "balanced"}], level),
    ):
        cases[name] = {"steps": steps, **evaluate(steps, calibration, answer, beer["axis"], np.array(beer["test"]["X"]), False)}
    width = patworks["rawWidth"]
    cases["rawWidth"] = evaluate(
        [{"op": "MSC"}, {"op": "SavGol", "window": 7, "polyOrder": 2, "derivative": 1, "paddingMode": "interp"},
         {"op": "RangeSelector", "ranges": [[900, 909], [920, 930]]}, {"op": "pls", "components": 2, "scale": True}],
        array(width["X"]), np.array(width["y"]), width["axis"], array(width["probes"]), True)
    gapped = patworks["gapped"]
    cases["gapped"] = evaluate(
        [{"op": "FittedImputer", "strategy": "median"}, {"op": "SNV"}, {"op": "pls", "components": 2, "scale": False}],
        array(gapped["gapped"]), np.array(gapped["y"]), list(range(1, 13)), array(gapped["probes"]), True)
    limits = patworks["limits"]
    X, y = array(limits["X"]), np.array(limits["y"])
    for op in ("pls", "pcr", "pca"):
        step = {"op": op, "components": 2, "scale": False, "fitIntercept": True}
        probes = rule_probes(step, X, y)
        cases[f"Limits_{op}"] = {"probes": probes.tolist(), **evaluate([step], X, y, list(range(1, 13)), probes, True)}
    train, test = np.array(beer["calibration"]["X"]), np.array(beer["test"]["X"])
    # Scores as the result, and before a regression.
    for name, steps in (("BeerPCA", [{"op": "MSC"}, {"op": "pca", "numComponents": 4}]),
                        ("BeerScoresPLS", [{"op": "SNV"}, {"op": "pca", "numComponents": 6}, {"op": "pls", "components": 3, "scale": False}])):
        cases[name] = {"steps": steps, **evaluate(steps, train, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], test, True)}
    for name, last in (("LimitsBeerPCR", {"op": "pcr", "components": 3, "fitIntercept": True}), ("LimitsBeerPLS", {"op": "pls", "components": 3, "scale": True})):
        cases[name] = evaluate([{"op": "SNV"}, last], train, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], test, True)
    hole = limits["gappedBeer"]
    columns = slice(*hole["columns"])
    train, test = train.copy(), test.copy()
    train[::hole["rowStep"], columns] = test[0, columns] = np.nan
    cases["LimitsGappedPLS"] = evaluate(
        [{"op": "FittedImputer", "strategy": hole["strategy"]}, {"op": "SNV"}, {"op": "pls", "components": hole["components"], "scale": False}],
        train, np.array(beer["calibration"]["y"], dtype=float), beer["axis"], test, True)
    out = {"script": "tools/make_export_reference.py", "absTol": 1e-10, "relTol": 1e-10, "cases": cases}
    path = FIXTURES / "export_reference.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"{path.name}: {len(cases)} cases, {path.stat().st_size} bytes")


main()

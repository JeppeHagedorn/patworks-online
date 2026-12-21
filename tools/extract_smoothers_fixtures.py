#!/usr/bin/env python3
"""Copy PATworks' reference cases of the smoothers group into one JSON.

    python3 -I tools/extract_smoothers_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/smoothers_patworks.json, read by
crates/patworks-core/tests/smoothers_patworks.rs and tools/check_smoothers.mjs.

The group: SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline,
GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter,
WaveletDenoiser, SIMCADerivative, EISC, OPLEC and SpectralBandFeatures.

Two kinds of source in the PATworks repository:

1. tests/fixtures/upstream_reference.json, which tests/ReferenceTest.m holds
   PATworks to (AbsTol per case, RelTol 1e-8): every SplineBaseline and
   ModifiedSincFilter case (numbers from chemotools d6e26c5), fitted on
   Xtrain and applied to Xtrain and Xtest. Indices become 0-based.

2. Hand cases written into the MATLAB tests (RemainingBaselineTest.m,
   RemainingFiltersTest.m, BackgroundRemovalTest.m, SmoothingExtensionsTest.m,
   AuditNumericsFixesTest.m, NativeCatalogPreprocessingTest.m,
   SpectralPreprocessing013Test.m). Each case quotes MATLAB lines that must
   occur verbatim in its test function (line numbers recorded); if one is
   gone the script stops, so a changed upstream test cannot leave a stale
   fixture. Inputs and expected values are the tests' own expressions
   evaluated with NumPy, and the tolerances are the tests' own.
   RandStream("mt19937ar", "Seed", s) is NumPy's RandomState(s); rand(stream,
   m, n) fills column-major. Tests that draw from randn cannot be reproduced
   without MATLAB: where the assertion holds for any input (the Gaussian
   kernel identity) the case is kept with deterministic data in place of the
   noise and says so ("inputNote"); the noise-dependent inequalities (GCV
   lambdas, wavelet and LOWESS noise reduction) are left to
   tools/make_smoothers_reference.py, which checks them on its own noise.

Fixture arrays are row-major nested lists; NaN is written as null. A case:
  {name, source, step (the port's JSON step, 0-based indices),
   fit: {X, axis?, y?}  (no axis: the index axis 0..p-1, which reads as none),
   error?: id, errorAt?: "step" | "fit" | "transform", errorX?,
   properties?: {name: value},
   apply: [{X, axis?, what: "transform" | "baseline" | "details.<Key>",
            expected, absTol, relTol?, columns?: [first, end), relation?:
            "equal" | "atMost" | "above" | "proportional", indices?}]}
  An applied X of "fit" is the fit rows.
"""
import json
import pathlib
import re
import subprocess
import sys

import numpy as np


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines)
                      if re.search(rf"^\s*function\b.*\b{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def encode(array):
    array = np.atleast_2d(np.asarray(array, dtype=float))
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def twister(seed):
    stream = np.random.RandomState(seed)

    def rand(m, n):
        return stream.random_sample(m * n).reshape((m, n), order="F")
    return rand


def apply(X, expected, abs_tol, what="transform", rel_tol=0.0, axis=None, **extra):
    item = {"X": encode(X), "what": what, "expected": encode(expected), "absTol": abs_tol, "relTol": rel_tol}
    if axis is not None:
        item["axis"] = np.asarray(axis, dtype=float).tolist()
    item.update(extra)
    return item


def case(name, source, step, X, applies=(), axis=None, y=None, **extra):
    fit = {"X": encode(X)}
    if axis is not None:
        fit["axis"] = np.asarray(axis, dtype=float).tolist()
    if y is not None:
        fit["y"] = np.asarray(y, dtype=float).ravel().tolist()
    out = {"name": name, "source": source, "step": step, "fit": fit, "apply": list(applies)}
    out.update(extra)
    out["apply"] = [dict(a, X="fit") if a["X"] == fit["X"] else a for a in out["apply"]]
    return out


def peak_spectrum():
    # BackgroundRemovalTest.m: peakSpectrum()
    x = np.arange(1, 601)
    return np.exp(-((x - 200) / 6) ** 2) + 0.6 * np.exp(-((x - 420) / 9) ** 2)


def matlab_linspace(a, b, n):
    k = np.arange(n)
    out = a + (k * (b - a)) / (n - 1)
    out[0], out[-1] = a, b
    return out


# ------------------------------------------------------------------ hand cases

def baseline_cases(root):
    cases = []
    rb = Source(root, "RemainingBaselineTest.m")
    cases.append(case("spline_default_endpoint_line",
                      rb.pin("defaultSplineMatchesEndpointLine", "Y = template.fitTransform([1 4 3; 2 7 4]);",
                             "testCase.verifyEqual(Y, [0 2 0; 0 4 0], AbsTol=1e-12);"),
                      {"step": "SplineBaseline"}, [[1, 4, 3], [2, 7, 4]],
                      [apply([[1, 4, 3], [2, 7, 4]], [[0, 2, 0], [0, 4, 0]], 1e-12)]))
    X = np.arange(7.0) ** 2
    cases.append(case("spline_three_anchors_quadratic",
                      rb.pin("threeSplineAnchorsReproduceQuadraticAndExtrapolate", "X = (0:6).^2;",
                             "SplineBaseline(Indices=[2 4 6]);", "verifyEqual(Y, zeros(1, 7), AbsTol=1e-11);"),
                      {"step": "SplineBaseline", "Indices": [1, 3, 5]}, X, [apply(X, np.zeros(7), 1e-11)]))
    grid = np.arange(9.0)
    X = grid ** 3 + 0.5 * grid ** 2 + 2 * grid + 3
    cases.append(case("spline_four_anchors_cubic",
                      rb.pin("fourSplineAnchorsReproduceCubic", "X = grid.^3 + 0.5*grid.^2 + 2*grid + 3;",
                             "SplineBaseline(Indices=[1 3 6 9]);", "verifyEqual(Y, zeros(1, 9), AbsTol=1e-10);"),
                      {"step": "SplineBaseline", "Indices": [0, 2, 5, 8]}, X, [apply(X, np.zeros(9), 1e-10)]))
    cases.append(case("spline_unordered_anchors",
                      rb.pin("splineRejectsUnorderedAnchors", "SplineBaseline(Indices=[3 2]);",
                             "'patworks:preprocessing:InvalidIndices');"),
                      {"step": "SplineBaseline", "Indices": [2, 1]}, [[1, 2, 3]],
                      error="patworks:preprocessing:InvalidIndices", errorAt="fit"))
    cases.append(case("spline_one_variable",
                      rb.pin("splineRejectsOneVariable", "template.fit(3)", "'patworks:preprocessing:InvalidIndices');"),
                      {"step": "SplineBaseline"}, [[3]],
                      error="patworks:preprocessing:InvalidIndices", errorAt="fit"))

    br = Source(root, "BackgroundRemovalTest.m")
    peaks = peak_spectrum()
    x = np.arange(1, 601)
    cases.append(case("snip_keeps_peaks_flat_baseline",
                      br.pin("snipKeepsPeaksOnFlatBaseline", "SNIPBaseline(MaxHalfWidth=30), peaks);",
                             "verifyEqual(transform(fitted, peaks), peaks, AbsTol=1e-4);",
                             "verifyEqual(fitted.FittedHalfWidth, 30);"),
                      {"step": "SNIPBaseline", "MaxHalfWidth": 30}, peaks, [apply(peaks, peaks, 1e-4)],
                      properties={"FittedHalfWidth": 30}))
    linear = 0.5 + 0.001 * x
    convex = 0.5 + 0.3 * ((x - 300) / 300) ** 2
    both = np.vstack([peaks + linear, peaks + convex])
    cases.append(case("snip_linear_and_convex_baselines",
                      br.pin("snipRemovesLinearAndConvexBaselines",
                             "verifyEqual(baseline(1, :), linear, AbsTol=1e-4);",
                             "verifyEqual(baseline(2, :), convex, AbsTol=0.01);",
                             "verifyLessThanOrEqual(baseline, [peaks + linear; peaks + convex] + 1e-12);"),
                      {"step": "SNIPBaseline", "MaxHalfWidth": 30}, peaks,
                      [apply(both[:1], linear, 1e-4, what="baseline"),
                       apply(both[1:], convex, 0.01, what="baseline"),
                       apply(both, both + 1e-12, 0, what="baseline", relation="atMost")]))
    X = peaks + 0.5 + 0.001 * x
    cases.append(case("snip_axis_units",
                      br.pin("snipOptionsAndAxisUnits", "d = patworks.SpectralData(X, Axis=0.5 * (1:600));",
                             "SNIPBaseline(MaxHalfWidth=15), d);", "verifyEqual(fitted.FittedHalfWidth, 30);"),
                      {"step": "SNIPBaseline", "MaxHalfWidth": 15}, X, axis=0.5 * x,
                      properties={"FittedHalfWidth": 30}, sameAs={"step": "SNIPBaseline", "MaxHalfWidth": 30}))
    cases.append(case("snip_decreasing",
                      br.pin("snipOptionsAndAxisUnits", "SNIPBaseline(MaxHalfWidth=30, Decreasing=true), X);",
                             "verifyEqual(transform(decreasing, X), peaks, AbsTol=1e-3);"),
                      {"step": "SNIPBaseline", "MaxHalfWidth": 30, "Decreasing": True}, X,
                      [apply(X, peaks, 1e-3)]))
    cases.append(case("snip_lls",
                      br.pin("snipOptionsAndAxisUnits", "SNIPBaseline(MaxHalfWidth=30, Transform=\"lls\"), 100 * X);",
                             "verifyEqual(transform(lls, 100 * X), 100 * peaks, AbsTol=1.5);",
                             "verifyError(@() transform(lls, -2 * X), 'patworks:preprocessing:LLSDomain');"),
                      {"step": "SNIPBaseline", "MaxHalfWidth": 30, "Transform": "lls"}, 100 * X,
                      [apply(100 * X, 100 * peaks, 1.5)],
                      error="patworks:preprocessing:LLSDomain", errorAt="transform", errorX=encode(-2 * X)))

    cases.append(case("tophat_keeps_peaks",
                      br.pin("topHatKeepsPeaksAndRemovesLinearBaseline", "TopHatBaseline(HalfWidth=40);",
                             "verifyEqual(transform(fitted, peaks), peaks, AbsTol=1e-8);",
                             "verifyEqual(baseline(41:560), linear(41:560), AbsTol=1e-12);",
                             "verifyEqual(baseline(41:560), linear(41:560), AbsTol=0.001 * 81);",
                             "verifyLessThanOrEqual(baseline, peaks + linear + 1e-12);"),
                      {"step": "TopHatBaseline", "HalfWidth": 40}, peaks,
                      [apply(peaks, peaks, 1e-8),
                       apply(linear, linear, 1e-12, what="baseline", columns=[40, 560]),
                       apply(peaks + linear, linear, 0.001 * 81, what="baseline", columns=[40, 560]),
                       apply(peaks + linear, peaks + linear + 1e-12, 0, what="baseline", relation="atMost")]))
    X = np.vstack([peaks, 2 * peaks]) + 0.3
    cases.append(case("tophat_smoothing_axis_units",
                      br.pin("topHatSmoothingAndSpectralData", "d = patworks.SpectralData(X, Axis=2 * (1:600));",
                             "TopHatBaseline(HalfWidth=80, SmoothBaseline=true);",
                             "verifyEqual(fitted.FittedHalfWidth, 40);",
                             "verifyEqual(out.X(:, 300), [0; 0], AbsTol=1e-8);"),
                      {"step": "TopHatBaseline", "HalfWidth": 80, "SmoothBaseline": True}, X, axis=2 * x,
                      properties={"FittedHalfWidth": 40},
                      sameAs={"step": "TopHatBaseline", "HalfWidth": 40, "SmoothBaseline": True},
                      applies_note="column 299 (0-based) is zero",
                      **{"apply": [apply(X, np.zeros((2, 1)), 1e-8, axis=2 * x, columns=[299, 300])]}))

    xi = matlab_linspace(-1.0, 1.0, 500)
    pk = np.exp(-((xi - 0.1) / 0.02) ** 2) + 0.4 * np.exp(-((xi + 0.5) / 0.03) ** 2)
    base = 2 + xi - 0.8 * xi ** 2 + 0.3 * xi ** 3
    cases.append(case("imodpoly_recovers_polynomial",
                      br.pin("imodpolyRecoversPolynomialBaseline", "IModPolyBaseline(Order=3);",
                             "verifyEqual(fittedBaseline, baseline, AbsTol=1e-8);",
                             "verifyEqual(Z, peaks, AbsTol=1e-8);"),
                      {"step": "IModPolyBaseline", "Order": 3}, pk + base,
                      [apply(pk + base, base, 1e-8, what="baseline"), apply(pk + base, pk, 1e-8)]))
    cases.append(case("imodpoly_too_few_features",
                      br.pin("imodpolyRecoversPolynomialBaseline", "IModPolyBaseline(Order=5), 1:5),",
                             "'patworks:preprocessing:TooFewFeatures');"),
                      {"step": "IModPolyBaseline", "Order": 5}, np.arange(1.0, 6.0),
                      error="patworks:preprocessing:TooFewFeatures", errorAt="fit"))
    return cases


def filter_cases(root):
    cases = []
    rf = Source(root, "RemainingFiltersTest.m")
    for order in (2, 4, 6, 8, 10, 12):
        cases.append(case(f"sinc_kernel_symmetric_N{order}",
                          rf.pin("modifiedSincKernelIsSymmetricAndNormalized",
                                 "verifyEqual(fitted.Kernel,fliplr(fitted.Kernel),AbsTol=1e-14);",
                                 "verifyEqual(sum(fitted.Kernel),1,AbsTol=1e-14);",
                                 "verifySize(fitted.Kernel,[1,21]);"),
                          {"step": "ModifiedSincFilter", "N": order}, np.ones((2, 30)),
                          kernel={"length": 21, "symmetricAbsTol": 1e-14, "sumAbsTol": 1e-14}))
    spectrum = 2 + 3 * np.arange(31.0)
    cases.append(case("sinc_linear_signal",
                      rf.pin("modifiedSincInterpolationPreservesLinearSignal", "spectrum = 2+3*(0:30);",
                             "verifyEqual(actual,spectrum,AbsTol=1e-11);"),
                      {"step": "ModifiedSincFilter"}, spectrum, [apply(spectrum, spectrum, 1e-11)]))
    cases.append(case("sinc_shorter_than_window",
                      rf.pin("modifiedSincHandlesSignalShorterThanWindow", "fitTransform(transformer,[1 3]);",
                             "verifyEqual(actual,[1 3],AbsTol=1e-12);"),
                      {"step": "ModifiedSincFilter"}, [1, 3], [apply([1, 3], [1, 3], 1e-12)]))
    cases.append(case("sinc_corrections_change_kernel",
                      rf.pin("modifiedSincCorrectionsAffectEligibleKernel",
                             "verifyGreaterThan(norm(corrected.Kernel-plain.Kernel),1e-8);"),
                      {"step": "ModifiedSincFilter"}, np.ones((1, 30)),
                      kernelVersus={"step": {"step": "ModifiedSincFilter", "UseCorrections": False},
                                    "minDifference": 1e-8}))
    cases.append(case("sinc_no_table_for_N4",
                      rf.pin("modifiedSincSkipsCorrectionsWithoutTable",
                             "verifyEqual(corrected.Kernel,plain.Kernel,AbsTol=1e-14);"),
                      {"step": "ModifiedSincFilter", "N": 4}, np.ones((1, 30)),
                      kernelVersus={"step": {"step": "ModifiedSincFilter", "N": 4, "UseCorrections": False},
                                    "maxDifference": 1e-14}))
    X = np.arange(1.0, 8.0)[:, None] + np.array([0.0, 10.0, 20.0])
    cases.append(case("sinc_sample_dimension",
                      rf.pin("modifiedSincCanSmoothSampleDimension", "ModifiedSincFilter(Dimension=1);",
                             "X = (1:7).'+[0 10 20];", "verifyEqual(actual,X,AbsTol=1e-12);"),
                      {"step": "ModifiedSincFilter", "Dimension": 1}, X, [apply(X, X, 1e-12)]))
    cases.append(case("sinc_odd_order",
                      rf.pin("modifiedSincRejectsOddSincOrder", "ModifiedSincFilter(N=5)",
                             "'patworks:preprocessing:InvalidSincOrder');"),
                      {"step": "ModifiedSincFilter", "N": 5}, np.ones((1, 30)),
                      error="patworks:preprocessing:InvalidSincOrder", errorAt="step"))
    cases.append(case("sinc_even_window",
                      rf.pin("modifiedSincRejectsEvenWindow", "ModifiedSincFilter(Window=8)",
                             "'patworks:preprocessing:InvalidWindowLength');"),
                      {"step": "ModifiedSincFilter", "Window": 8}, np.ones((1, 30)),
                      error="patworks:preprocessing:InvalidWindowLength", errorAt="step"))

    nc = Source(root, "NativeCatalogPreprocessingTest.m")
    c = np.arange(1.0, 24.0)
    X = np.vstack([c ** 2, 3 + 2 * c + 4 * c ** 2])
    expected = np.vstack([2 * c[2:21], 2 + 8 * c[2:21]])
    cases.append(case("simca_quadratic_derivative",
                      nc.pin("derivativeMatchesAnalyticalQuadraticInsideWindow",
                             "SIMCADerivative(Window=5).fit(X);",
                             "verifyEqual(model.transform(X),expected,AbsTol=3e-12);",
                             "verifyEqual(model.NumFeaturesOut,19);"),
                      {"step": "SIMCADerivative", "Window": 5}, X, [apply(X, expected, 3e-12)],
                      properties={"NumFeaturesOut": 19}))
    squares = np.arange(1.0, 13.0) ** 2
    expected = np.full(12, np.nan)
    expected[2:10] = 2 * np.arange(3.0, 11.0)
    cases.append(case("simca_even_window_nan_ends",
                      nc.pin("derivativeEvenWidthRoundsUpAndLegacyEdgesAreExplicit",
                             "SIMCADerivative(Window=4,PaddingMode=\"nan\").fit(ones(1,12));",
                             "verifyEqual(model.ActualWindow,5);",
                             "verifyTrue(all(isnan(result([1 2 11 12]))));",
                             "verifyEqual(result(3:10),2*(3:10),AbsTol=1e-12);"),
                      {"step": "SIMCADerivative", "Window": 4, "PaddingMode": "nan"}, np.ones(12),
                      [apply(squares, expected, 1e-12)], properties={"ActualWindow": 5}))
    cases.append(case("simca_crop_output_indices",
                      nc.pin("croppedDerivativePropagatesAxesAndFeatureLabels",
                             "SIMCADerivative(Window=5).fit(ones(2,12));",
                             "verifyEqual(result.XAxis,102:109);"),
                      {"step": "SIMCADerivative", "Window": 5}, np.ones((2, 12)),
                      properties={"OutputIndices": list(range(2, 10))}))
    return cases


def smoothing_cases(root):
    cases = []
    se = Source(root, "SmoothingExtensionsTest.m")
    # gaussianMatchesDirectKernelAndAxisUnits: noisySignals(0.1, 2, 50) draws
    # from randn; the identity holds for any X, so deterministic rows stand in.
    t = np.linspace(0, 1, 50)
    X = np.vstack([np.sin(2 * np.pi * t) + np.exp(-((t - 0.5) / 0.05) ** 2) + 0.1 * np.cos(37 * t),
                   np.sin(2 * np.pi * t) + np.exp(-((t - 0.5) / 0.05) ** 2) - 0.1 * np.sin(53 * t)])
    ii, jj = np.meshgrid(np.arange(1, 51), np.arange(1, 51), indexing="ij")
    K = np.exp(-0.5 * ((ii - jj) / 1.5) ** 2) * (np.abs(ii - jj) <= 4.5)
    K = K / K.sum(axis=1, keepdims=True)
    note = "noisySignals() draws from randn: deterministic rows stand in (the identity holds for any X)"
    cases.append(case("gaussian_direct_kernel",
                      se.pin("gaussianMatchesDirectKernelAndAxisUnits",
                             "GaussianSmoother(Sigma=1.5, Truncate=3), X);",
                             "K = exp(-0.5 * ((ii - jj) / 1.5).^2) .* (abs(ii - jj) <= 4.5);",
                             "verifyEqual(transform(fitted, X), X * K.', AbsTol=1e-12);",
                             "verifyEqual(transform(fitted, 7 * ones(1, 50)), 7 * ones(1, 50), AbsTol=1e-12);"),
                      {"step": "GaussianSmoother", "Sigma": 1.5, "Truncate": 3}, X,
                      [apply(X, X @ K.T, 1e-12), apply(7 * np.ones(50), 7 * np.ones(50), 1e-12)], inputNote=note))
    cases.append(case("gaussian_axis_units",
                      se.pin("gaussianMatchesDirectKernelAndAxisUnits",
                             "d = patworks.SpectralData(X, Axis=1000 + 0.5 * (1:50));",
                             "GaussianSmoother(Sigma=0.75, Truncate=3), d), d);",
                             "verifyEqual(inAxisUnits.X, transform(fitted, X), AbsTol=1e-12);"),
                      {"step": "GaussianSmoother", "Sigma": 0.75, "Truncate": 3}, X,
                      axis=1000 + 0.5 * np.arange(1, 51), inputNote=note,
                      **{"apply": [apply(X, X @ K.T, 1e-12, axis=1000 + 0.5 * np.arange(1, 51))]}))

    rand = twister(6)
    xs = np.sort(rand(1, 120), axis=1)[0] * 10
    straight = 3 - 0.4 * xs
    cases.append(case("lowess_reproduces_lines",
                      se.pin("lowessReproducesLinesAndResistsSpikes",
                             "x = sort(rand(stream, 1, 120)) * 10;", "straight = 3 - 0.4 * x;",
                             "LOWESSSmoother(Span=0.1, Axis=x), straight);",
                             "verifyEqual(transform(fitted, straight), straight, AbsTol=1e-10);"),
                      {"step": "LOWESSSmoother", "Span": 0.1, "Axis": xs.tolist()}, straight,
                      [apply(straight, straight, 1e-10)]))
    cases.append(case("lowess_not_monotonic",
                      se.pin("lowessReproducesLinesAndResistsSpikes",
                             "LOWESSSmoother(Axis=[1 3 2 4]), 1:4),", "'patworks:preprocessing:AxisNotMonotonic');"),
                      {"step": "LOWESSSmoother", "Axis": [1, 3, 2, 4]}, np.arange(1.0, 5.0),
                      error="patworks:preprocessing:AxisNotMonotonic", errorAt="fit"))
    au = Source(root, "AuditNumericsFixesTest.m")
    X = 1000 + 3 * np.sin(np.arange(1.0, 101.0))
    X[48:51] += [1000, 400, 900]
    outside = list(range(0, 40)) + list(range(59, 100))
    for iterations in (1, 3):
        cases.append(case(f"lowess_dead_windows_robust{iterations}",
                          au.pin("lowessRobustFitNeverCollapsesToZero",
                                 "X = 1000 + 3*sin(1:100);", "X(49:51) = X(49:51) + [1000 400 900];",
                                 "Span=0.05, RobustIterations=iterations), X);",
                                 "testCase.verifyGreaterThan(min(Y), 900);",
                                 "verifyEqual(Y([1:40 60:100]), X([1:40 60:100]), AbsTol=10);"),
                          {"step": "LOWESSSmoother", "Span": 0.05, "RobustIterations": iterations}, X,
                          [apply(X, np.full_like(X, 900), 0, relation="above"),
                           apply(X, X, 10, indices=outside)]))

    x = matlab_linspace(0.0, 2.0, 200)
    cubic = 1 + 2 * x - 3 * x ** 2 + 0.5 * x ** 3
    cases.append(case("pspline_interpolates_cubic",
                      se.pin("psplineInterpolatesCubicWithoutPenalty",
                             "PSplineSmoother(NumKnots=21, Lambda=0, Axis=x), cubic);",
                             "verifyEqual(transform(fitted, cubic), cubic, AbsTol=1e-9);",
                             "verifyEqual(fitted.NumBasis, 23);"),
                      {"step": "PSplineSmoother", "NumKnots": 21, "Lambda": 0, "Axis": x.tolist()}, cubic,
                      [apply(cubic, cubic, 1e-9)], properties={"NumBasis": 23}))
    x = matlab_linspace(0.0, 1.0, 150)
    y = np.sin(3 * x) + x ** 2
    A = np.column_stack([np.ones(150), x])
    line = A @ np.linalg.lstsq(A, y, rcond=None)[0]
    cases.append(case("pspline_large_lambda_line",
                      se.pin("psplineLargeLambdaGivesLeastSquaresLine",
                             "PSplineSmoother(NumKnots=30, Lambda=1e9, Axis=x), y);",
                             "verifyEqual(transform(fitted, y), straight.', AbsTol=1e-3);"),
                      {"step": "PSplineSmoother", "NumKnots": 30, "Lambda": 1e9, "Axis": x.tolist()}, y,
                      [apply(y, line, 1e-3)]))
    cases.append(case("pspline_bad_lambda",
                      se.pin("whittakerRejectsBadLambda", "Lambda=\"aic\""),
                      {"step": "PSplineSmoother", "Lambda": "aic"}, np.ones((1, 10)),
                      error="patworks:preprocessing:InvalidLambda", errorAt="step",
                      inputNote="the test checks WhittakerFilter; PSplineSmoother shares mustBeSmoothingLambda"))

    steps = np.repeat([1.0, 3.0, 2.0, 5.0], 64)
    cases.append(case("wavelet_haar_piecewise_constant",
                      se.pin("waveletZeroThresholdIsIdentityAndDenoises", "steps = repelem([1 3 2 5], 64);",
                             "WaveletDenoiser(Wavelet=\"haar\", Extension=\"periodic\"), steps);",
                             "verifyEqual(transform(haar, steps), steps, AbsTol=1e-12);"),
                      {"step": "WaveletDenoiser", "Wavelet": "haar", "Extension": "periodic"}, steps,
                      [apply(steps, steps, 1e-12)]))
    cases.append(case("wavelet_unknown",
                      se.pin("waveletZeroThresholdIsIdentityAndDenoises", "WaveletDenoiser(Wavelet=\"coif3\")",
                             "'patworks:preprocessing:UnknownWavelet');"),
                      {"step": "WaveletDenoiser", "Wavelet": "coif3"}, np.ones((1, 16)),
                      error="patworks:preprocessing:UnknownWavelet", errorAt="step"))
    return cases


def correction_cases(root):
    cases = []
    br = Source(root, "BackgroundRemovalTest.m")
    x = matlab_linspace(-1.0, 1.0, 150)
    reference = np.exp(-((x + 0.3) / 0.2) ** 2) + 0.5
    constituent = np.exp(-((x - 0.4) / 0.1) ** 2)
    h = np.array([[0.2], [-0.1], [0.35]])
    b = np.array([[0.7], [1.4], [1.1]])
    poly = np.array([[0.1, 0.05, -0.02], [-0.2, 0.1, 0.03], [0, -0.05, 0.04]])
    P = x[:, None] ** np.arange(3)
    truth = reference + h * constituent
    X = (truth - poly @ P.T) / b
    cases.append(case("eisc_known_constituent",
                      br.pin("eiscRecoversSpectraFromKnownConstituent",
                             "EISC(Order=2, Reference=reference, ConstituentSpectra=constituent);",
                             "verifyEqual(Z, truth, AbsTol=1e-10);",
                             "verifyEqual(details.Multiplicative, b, AbsTol=1e-10);",
                             "verifyEqual(details.Constituent, h, AbsTol=1e-10);"),
                      {"step": "EISC", "Order": 2, "Reference": reference.tolist(),
                       "ConstituentSpectra": [constituent.tolist()]}, X,
                      [apply(X, truth, 1e-10), apply(X, b.T, 1e-10, what="details.Multiplicative"),
                       apply(X, h, 1e-10, what="details.Constituent")]))
    cases.append(case("eisc_needs_responses",
                      br.pin("eiscLearnsConstituentFromResponses", "EISC(Order=1);",
                             "verifyError(@() fit(step, cal.X), 'patworks:preprocessing:MissingResponse');"),
                      {"step": "EISC", "Order": 1}, np.vstack([reference, 2 * reference + 0.1 * x]),
                      error="patworks:preprocessing:MissingResponse", errorAt="fit",
                      inputNote="the test uses the beer calibration rows; any rows without responses raise it"))

    rand = twister(5)
    S = np.exp(-(((np.arange(1, 201)) - np.array([[50], [100], [150]])) / 15) ** 2) + 0.1
    C = rand(30, 3)
    C = C / C.sum(axis=1, keepdims=True)
    bl = 0.6 + rand(30, 1)
    X = bl * (C @ S)
    cases.append(case("oplec_path_lengths",
                      br.pin("oplecRecoversPathLengthsAndLinearizes", "C = rand(stream, 30, 3);",
                             "b = 0.6 + rand(stream, 30, 1);",
                             "verifyEqual(ratio, repmat(mean(ratio), 30, 1), RelTol=1e-8);",
                             "verifyEqual(pathLengths(fitted, X), fitted.PathLengths, AbsTol=1e-10);",
                             "verifyEqual(corrected, (C * S) / mean(ratio), RelTol=1e-7);",
                             "verifyEqual(predict(pipe, X), C(:, 1), AbsTol=1e-7);"),
                      {"step": "OPLEC", "NumComponents": 3}, X, y=C[:, 0],
                      applies_note="PathLengths proportional to b; corrected proportional to C*S",
                      **{"apply": [apply(X, bl.T, 0, what="details.PathLengths", rel_tol=1e-8, relation="proportional"),
                                   apply(X, C @ S, 0, rel_tol=1e-7, relation="proportional")]},
                      pipelinePLS={"components": 3, "expected": C[:, 0].tolist(), "absTol": 1e-7}))
    rand2 = twister(2)
    Xr = rand2(10, 20) + 1
    cases.append(case("oplec_needs_responses",
                      br.pin("oplecNeedsOneResponse", "X = rand(RandStream(\"mt19937ar\", \"Seed\", 2), 10, 20) + 1;",
                             "verifyError(@() fit(step, X), 'patworks:preprocessing:MissingResponse');"),
                      {"step": "OPLEC", "NumComponents": 2}, Xr,
                      error="patworks:preprocessing:MissingResponse", errorAt="fit"))
    return cases


def band_cases(root):
    cases = []
    sp = Source(root, "SpectralPreprocessing013Test.m")
    x = np.array([0, 1, 1.6, 2.2, 3, 4.4, 5, 7])
    X = 2 + .3 * x + 3 * np.maximum(0, 1 - np.abs(x - 3) / 2)
    cases.append(case("bands_triangles",
                      sp.pin("trianglesWithLinearBaselineRecoverAreasAndPositions",
                             "[features,d] = f.extract([X;2*X],Metadata=m);",
                             "verifyEqual(features,[6 3 3;12 6 3],AbsTol=1e-12);",
                             "verifyTrue(all(d.PeakDefined));", "verifyFalse(any(d.AtEdge));",
                             "verifyEqual(f.getFeatureNamesOut(),[\"A_area\",\"A_height\",\"A_position\"]);"),
                      {"step": "SpectralBandFeatures", "Bands": [[1, 5]], "BandNames": ["A"]}, X, axis=x,
                      properties={"OutputNames": ["A_area", "A_height", "A_position"]},
                      **{"apply": [apply(np.vstack([X, 2 * X]), [[6, 3, 3], [12, 6, 3]], 1e-12, axis=x),
                                   apply(np.vstack([X, 2 * X]), [[1], [1]], 0, axis=x, what="details.PeakDefined"),
                                   apply(np.vstack([X, 2 * X]), [[0], [0]], 0, axis=x, what="details.AtEdge")]}))
    axis = np.array([0, 1, 2, 4, 5, 8, 9.0])
    cases.append(case("bands_decreasing_axis",
                      sp.pin("decreasingGridAndBandOrderAreIndependent",
                             "SpectralBandFeatures(Bands=[5 9;0 4], ...",
                             "expected = [9 28 4 8];"),
                      {"step": "SpectralBandFeatures", "Bands": [[5, 9], [0, 4]], "BandNames": ["high", "low"],
                       "Measures": ["height", "area"], "BaselineCorrection": False}, axis[::-1], axis=axis[::-1],
                      properties={"OutputNames": ["high_height", "high_area", "low_height", "low_area"]},
                      **{"apply": [apply(axis[::-1], [9, 28, 4, 8], 1e-12, axis=axis[::-1])]}))
    ax = np.arange(6.0)
    Xp = np.array([[0, 2, 2, 0, 0, 0], [0, 2, 0, 2, 0, 0], np.ones(6), [5, 4, 3, 2, 1, 0]], dtype=float)
    cases.append(case("bands_missing_positions",
                      sp.pin("missingPositionsAndTiedPeaksAreVisible",
                             "BaselineCorrection=false,Measures=\"position\"),X,Metadata=m);",
                             "verifyEqual(p,[1.5;NaN;NaN;0]);", "verifyEqual(d.AtEdge,[false;false;false;true]);",
                             "verifyError(@()f.transform(X,Metadata=m),'patworks:preprocessing:BandPeak');"),
                      {"step": "SpectralBandFeatures", "Bands": [[0, 5]], "BaselineCorrection": False,
                       "Measures": ["position"]}, Xp, axis=ax,
                      error="patworks:preprocessing:BandPeak", errorAt="transform", errorX=encode(Xp),
                      **{"apply": [apply(Xp, [[1.5], [np.nan], [np.nan], [0]], 0, axis=ax, what="details.Features"),
                                   apply(Xp, [[0], [0], [0], [1]], 0, axis=ax, what="details.AtEdge")]}))
    cases.append(case("bands_flat_area_zero",
                      sp.pin("missingPositionsAndTiedPeaksAreVisible",
                             "SpectralBandFeatures(Bands=[0 5],Measures=\"area\"),X,Metadata=m);",
                             "t.verifyEqual(y(3),0);"),
                      {"step": "SpectralBandFeatures", "Bands": [[0, 5]], "Measures": ["area"]}, Xp, axis=ax,
                      **{"apply": [apply(Xp[2:3], [[0]], 0, axis=ax)]}))
    lin = matlab_linspace(1000.0, 1100.0, 77)
    baseline = 400 + .23 * lin
    cases.append(case("bands_linear_baseline_no_peak",
                      sp.pin("missingPositionsAndTiedPeaksAreVisible", "axis = linspace(1000,1100,77);",
                             "baseline = 400+.23*axis;", "SpectralBandFeatures(Bands=[1012.2 1072.3]),baseline,Metadata=m);",
                             "t.verifyFalse(d.PeakDefined);", "t.verifyTrue(isnan(features(3)));"),
                      {"step": "SpectralBandFeatures", "Bands": [[1012.2, 1072.3]]}, baseline, axis=lin,
                      **{"apply": [apply(baseline, [[0]], 0, axis=lin, what="details.PeakDefined"),
                                   apply(baseline, [[np.nan]], 0, axis=lin, what="details.Features",
                                         indices=[2])]}))
    xe = np.array([0, 1.2, 2, 3.5, 5, 8])
    cases.append(case("bands_interpolated_endpoints",
                      sp.pin("bandEndpointsAreInterpolatedAndSupportIsChecked",
                             "SpectralBandFeatures(Bands=[.3 4.5], ...",
                             "verifyEqual(f.transform(x,Metadata=m),(4.5^2-.3^2)/2,AbsTol=1e-12);"),
                      {"step": "SpectralBandFeatures", "Bands": [[0.3, 4.5]], "BaselineCorrection": False,
                       "Measures": ["area"]}, xe, axis=xe,
                      **{"apply": [apply(xe, [[(4.5 ** 2 - .3 ** 2) / 2]], 1e-12, axis=xe)]}))
    cases.append(case("bands_support",
                      sp.pin("bandEndpointsAreInterpolatedAndSupportIsChecked",
                             "bad = patworks.preprocessing.SpectralBandFeatures(Bands=[-1 4]);",
                             "verifyError(@()fit(bad,x,Metadata=m),'patworks:preprocessing:BandSupport');"),
                      {"step": "SpectralBandFeatures", "Bands": [[-1, 4]]}, xe, axis=xe,
                      error="patworks:preprocessing:BandSupport", errorAt="fit"))
    return cases


# ------------------------------------------------------------------ upstream

UPSTREAM = {
    "patworks.preprocessing.SplineBaseline": "SplineBaseline",
    "patworks.preprocessing.ModifiedSincFilter": "ModifiedSincFilter",
}


def upstream_cases(fixture):
    cases = []
    test = "tests/ReferenceTest.m (AbsTol per case, RelTol 1e-8)"
    for c in fixture["cases"]:
        name = UPSTREAM.get(c["matlabClass"])
        if name is None:
            continue
        if c["matlabMetadata"] or c["predictionMetadata"] or c["trainResponse"]:
            sys.exit(f"{c['name']}: unexpected metadata or responses")
        options = dict(c["options"])
        if "Indices" in options:
            options["Indices"] = [i - 1 for i in options["Indices"]]
        Xtrain = np.array(c.get("Xtrain", fixture["Xtrain"]), dtype=float)
        Xtest = np.array(c.get("Xtest", fixture["Xtest"]), dtype=float)
        tol = c.get("absoluteTolerance", 1e-10)
        cases.append(case(c["name"], {"file": "tests/fixtures/upstream_reference.json", "test": test,
                                      "case": c["name"]},
                          {"step": name, **options}, Xtrain,
                          [apply(Xtrain, c["expectedTrain"], tol, rel_tol=1e-8),
                           apply(Xtest, c["expectedTest"], tol, rel_tol=1e-8)]))
    return cases


SKIPPED = [
    {"name": "ReferenceTest contract (fitTransform == fit.transform, row independence)",
     "reason": "a property of every step, checked by tools/check_smoothers.mjs on its own data"},
    {"name": "SmoothingExtensionsTest psplineBasisPartitionsUnity",
     "reason": "an internal helper (uniformBSplineBasis); crates/patworks-core/tests/smoothers_patworks.rs checks the basis"},
    {"name": "SmoothingExtensionsTest psplineGcvAndUnevenAxis, lowessReproducesLinesAndResistsSpikes (spike part), "
             "waveletZeroThresholdIsIdentityAndDenoises (noise part), valueSemanticsAndSpectralData",
     "reason": "they draw from randn; tools/make_smoothers_reference.py checks the same inequalities on its own noise"},
    {"name": "BackgroundRemovalTest oplecNeedsOneResponse (two response columns)",
     "reason": "the port's datasets carry one response column"},
    {"name": "BackgroundRemovalTest eiscLearnsConstituentFromResponses (beer)",
     "reason": "uses the beer dataset: tools/check_smoothers.mjs fits EISC(Order=1) on the port's beer calibration rows"},
    {"name": "NativeCatalogPreprocessingTest derivativeFitsAsFinitePipelineStep",
     "reason": "a pipeline property: tools/check_smoothers.mjs fits SIMCADerivative + MLR"},
    {"name": "SpectralPreprocessing013Test units (FeatureUnits, XAxisUnits mismatch), FeatureSchema pipeline",
     "reason": "the port's datasets carry an axis unit but no intensity unit; output units are the JS API's"},
    {"name": "WaveletDenoiser waveletPerfectReconstruction",
     "reason": "an internal helper pair; the Rust unit tests check reconstruction for every filter and both extensions"},
]


def wavelet_filters(root):
    """The coefficient table of +preprocessing/+internal/waveletFilter.m."""
    text = (root / "+patworks/+preprocessing/+internal/waveletFilter.m").read_text()
    filters = {}
    for match in re.finditer(r"case (\{[^}]*\}|\"\w+\")\s*\n\s*h = \[([^\]]*)\];", text):
        names = re.findall(r"\"(\w+)\"", match.group(1))
        values = [float(v) for v in match.group(2).replace("...", " ").split()]
        for name in names:
            filters[name] = values
    if sorted(filters) != sorted(["haar", "db1", "db2", "sym2", "db3", "sym3", "db4", "sym4", "db5", "sym5",
                                  "db6", "sym6", "db7", "sym7", "db8", "sym8"]):
        sys.exit(f"waveletFilter.m: unexpected table {sorted(filters)}")
    return filters


def main():
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    fixture = json.loads((root / "tests/fixtures/upstream_reference.json").read_text())
    cases = (upstream_cases(fixture) + baseline_cases(root) + filter_cases(root) + smoothing_cases(root)
             + correction_cases(root) + band_cases(root))
    for c in cases:
        c.pop("applies_note", None)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "upstreamGenerator": {k: v for k, v in fixture["metadata"].items() if k != "caseCount"},
        "cases": cases,
        "waveletFilters": {"source": "+patworks/+preprocessing/+internal/waveletFilter.m",
                           "filters": wavelet_filters(root)},
        "skipped": SKIPPED,
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/smoothers_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False))
    upstream = sum(1 for c in cases if c["source"]["file"].endswith("upstream_reference.json"))
    print(f"wrote {target.name} ({target.stat().st_size} bytes), PATworks {commit[:7]}: "
          f"{len(cases)} cases ({upstream} upstream_reference, {len(cases) - upstream} hand); "
          f"{len(SKIPPED)} skipped")


if __name__ == "__main__":
    main()

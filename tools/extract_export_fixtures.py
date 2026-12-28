#!/usr/bin/env python3
"""Copy the cases of PATworks' export tests that the port covers into one fixture.

    python3 -I tools/extract_export_fixtures.py /path/to/patworks

Pinned to PATworks commit 004e1f4: the script stops when the checkout is at
another commit, and every case quotes MATLAB lines that must occur verbatim
in the test it comes from (their line numbers are recorded), so an upstream
change stops the script instead of leaving a stale fixture.

Sources in the PATworks repository (tests/):
  RawSpectrumExportTest.m    examplePCA's data and the T2, Q, leverage and
                             flags the test asserts for four queries (AbsTol
                             1e-12), for its PCA and for a PCR of the same X,
                             which has the same scores and variances. Also
                             the refusal ids and the "raw width" pipeline.
  ExportBundleTest.m         data, probes and assertions (first response:
                             the port's PLS has one), and the files with
                             another header of its two bundles with a
                             FeatureSchema.
  PortableExportTest.m       how a program that checks the axis is called, and
                             a label that would break the source.
  ExportMissingDataTest.m    gappedData, its probes and the refusals.
  +testSupport/exportCases.m the pipelines PortableExportRuntimeTest executes,
                             as far as the port's steps cover them, with
                             their data and probes.
  PortableExportRuntimeTest.m the tolerances (1e-10 + 1e-10 relative), the
                             corrupted and unguarded controls, the flags of
                             both limit rules.
  ExportLimitTest.m, +testSupport/limitRuleExample.m
                             LimitMethod: the example the two rules judge
                             differently with its flags, the flag counts on the
                             20 test beers, the closed form of both parametric
                             limits, the models without one, the rows with gaps.

The MATLAB expressions are evaluated with NumPy. Port conventions: indices
0-based, one response, and an option of the export where PATworks has the
FeatureSchema step (the axis is the dataset's).

Writes crates/patworks-core/tests/fixtures/export_patworks.json, read by
tools/make_export_reference.py and tools/check_export.mjs.
"""
import json
import pathlib
import subprocess
import sys
from statistics import NormalDist

import numpy as np

COMMIT = "004e1f4"
OUT = pathlib.Path(__file__).resolve().parent.parent / "crates/patworks-core/tests/fixtures/export_patworks.json"


def pin(root, name, start, *snippets):
    """The line numbers of `snippets`, verbatim, after the line holding `start`."""
    lines = (root / "tests" / name).read_text(encoding="utf-8").splitlines()
    first = next((k for k, line in enumerate(lines) if start in line), None)
    if first is None:
        sys.exit(f"{name}: {start} not found")
    found = []
    for snippet in snippets:
        hits = [k for k in range(first, len(lines)) if snippet in lines[k]]
        if not hits:
            sys.exit(f"{name}: line not found: {snippet}")
        found.append(hits[0] + 1)
    return {"file": f"tests/{name}", "after": start, "lines": found, "matlab": list(snippets)}


def rows(a):
    return [[None if np.isnan(v) else float(v) for v in row] for row in np.atleast_2d(np.asarray(a, dtype=float))]


def axes_pca(root):
    source = pin(
        root, "RawSpectrumExportTest.m", "function orthogonalAndInPlaneAnomaliesRemainDistinct",
        "query = [0 0 0;10 0 0;0 0 5;10 0 5];",
        "testCase.verifyEqual(values(:,6),[0;35;0;35],AbsTol=1e-12);",
        "testCase.verifyEqual(values(:,7),[0;0;25;25],AbsTol=1e-12);",
        "testCase.verifyEqual(values(:,8),1/8+[0;5;0;5],AbsTol=1e-12);",
        "testCase.verifyEqual(values(:,end-3:end),[0 0 0 0;1 0 1 1;0 1 0 1;1 1 1 1]);",
        "'patworks:io:ExportCalibration');",
        "'patworks:diagnostics:InfluenceCalibrationOnly');",
        "x = [(1:10)' zeros(10,2)];",
        "model = fit(patworks.decomposition.PCA(NumComponents=2),x);",
        "x = [3 0 0;-3 0 0;0 2 0;0 -2 0;0 0 .25;0 0 -.25;1 0 0;-1 0 0];",
        "m = fit(patworks.decomposition.PCA(NumComponents=2,Whiten=true),x);",
    )
    return {
        "source": source,
        "X": rows([[3, 0, 0], [-3, 0, 0], [0, 2, 0], [0, -2, 0], [0, 0, .25], [0, 0, -.25], [1, 0, 0], [-1, 0, 0]]),
        "query": rows([[0, 0, 0], [10, 0, 0], [0, 0, 5], [10, 0, 5]]),
        "t2": [0, 35, 0, 35], "q": [0, 0, 25, 25], "leverage": [1 / 8, 1 / 8 + 5, 1 / 8, 1 / 8 + 5],
        "flags": [[0, 0, 0, 0], [1, 0, 1, 1], [0, 1, 0, 1], [1, 1, 1, 1]],
        "absTol": 1e-12,
    }


def bundle(root):
    source = pin(
        root, "ExportBundleTest.m", "function prepare",
        "k = (1:24)';",
        "testCase.X = sin(k*(1:4)/5)+cos(k/7);",
        "testCase.Y = [k/13,sin(k/5)];",
        "m = fit(patworks.regression.PLS(NumComponents=2),testCase.X,testCase.Y);",
        "probes = [1 0 1 0;0 2 -1 4];",
        "testCase.verifyEqual(values(:,5:6),predict(m,probes),AbsTol=1e-14);",
        "'patworks:io:NoExportSchema');",
    )
    k = np.arange(1, 25.0)
    return {
        "source": source,
        "X": rows(np.sin(np.outer(k, np.arange(1, 5)) / 5) + np.cos(k / 7)[:, None]),
        "y": (k / 13).tolist(), "probes": rows([[1, 0, 1, 0], [0, 2, -1, 4]]),
        "modelID": 'our "batch" α', "absTol": 1e-14,
    }


def alignment(root):
    """The two bundles that check the axis: the files with another header and what refuses each."""
    reorder = pin(
        root, "ExportBundleTest.m", "function schemaKeepsOnlyTheInputContract",
        "m = fit(patworks.Pipeline({patworks.io.FeatureSchema(Alignment=\"reorder\"), ...",
        'testCase.verifyEqual([info.Checks.Rejection],["","FeatureUnits",""]);',
        'testCase.verifyEqual([info.Checks.File],["reference.tsv","invalid-header.tsv","reversed.tsv"]);',
    )
    strict = pin(
        root, "ExportBundleTest.m", "function strictAxisRejectsReversalAndMissingHeader",
        "meta = struct('XAxis',1:4);",
        "m = fit(patworks.Pipeline({patworks.io.FeatureSchema(Alignment=\"strict\"), ...",
        "info = patworks.io.exportBundle(m,folder,[1 0 1 0],Metadata=meta);",
        'testCase.verifyEqual([info.Checks.Rejection],["","MissingFeatureMetadata","FeatureAxis"]);',
    )
    called = pin(
        root, "PortableExportTest.m", "function schemaStepRequiresAnIdentifiedPrediction",
        'm.FeatureNames(1) = "escaped""label"+newline+"second line";',
        'testCase.verifyFalse(contains(py,"escaped""label"));',
        'testCase.verifyTrue(contains(py,"def predict(row, metadata):"));',
        'testCase.verifyFalse(contains(py,"def predict(row):"));',
    )
    return {
        "source": [reorder, strict, called], "probe": rows([[1, 0, 1, 0]]), "axis": [1, 2, 3, 4], "unit": "nm",
        "files": ["reference.tsv", "invalid-header.tsv", "reversed.tsv"],
        "rejection": {"reorder": ["", "FeatureUnits", ""], "strict": ["", "MissingFeatureMetadata", "FeatureAxis"]},
        # A dataset has no channel names, so the label of the test is the unit here.
        "label": 'escaped"label\nsecond line',
    }


def gapped(root):
    source = pin(
        root, "ExportMissingDataTest.m", "function leadingImputerAcceptsRawRowsWithGaps",
        'imputer = patworks.preprocessing.FittedImputer(Strategy="median");',
        "imputer, patworks.preprocessing.SNV(), pls}), gapped, y, Metadata=meta);",
        "probes = X(1:4, :) + .01;", "probes(1, 3) = NaN;", "probes(4, [1 12]) = NaN;",
        "'patworks:io:ExportProbes');", "'patworks:io:ExportCalibrationMissing');",
        "'patworks:io:UnsupportedExport');",
        "X = 1 + sin(i/5)*cos(j/3) + .5*cos(i/7)*sin(j/4) + .01*sin(i*j);",
        "y = sin(i/5) + .3*cos(i/7);",
        "gapped(mod((1:numel(X))*7919, 97) < 8) = NaN;",
        "gapped(:, 1) = X(:, 1);",
    )
    i, j = np.arange(1, 41.0)[:, None], np.arange(1, 13.0)
    X = 1 + np.sin(i / 5) * np.cos(j / 3) + .5 * np.cos(i / 7) * np.sin(j / 4) + .01 * np.sin(i * j)
    holes = X.flatten(order="F")
    holes[np.arange(1, X.size + 1) * 7919 % 97 < 8] = np.nan
    G = holes.reshape(X.shape, order="F")
    G[:, 0] = X[:, 0]
    probes = X[:4] + .01
    probes[0, 2] = np.nan
    probes[3, [0, 11]] = np.nan
    return {"source": source, "X": rows(X), "gapped": rows(G), "y": (np.sin(i / 5) + .3 * np.cos(i / 7)).ravel().tolist(),
            "probes": rows(probes)}


def raw_width(root):
    source = pin(
        root, "RawSpectrumExportTest.m", "function rawWidthSurvivesScatterDerivativeAndSelection",
        "x = 2+sin(i*(1:31)/150)+cos((1:31)/5);",
        'patworks.preprocessing.SavGol(Window=7,PolyOrder=2,Derivative=1,PaddingMode="interp"), ...',
        "patworks.preprocessing.RangeSelector(Ranges=[900 909;920 930]), ...",
        "patworks.regression.PLS(NumComponents=2,Scale=true)});",
        "probes = x(1:3,:)+.01;",
        "testCase.verifyEqual(info.Domain.CalibrationRows,30);",
    )
    i, j = np.arange(1, 31.0)[:, None], np.arange(1, 32.0)
    x = 2 + np.sin(i * j / 150) + np.cos(j / 5)
    return {"source": source, "X": rows(x), "y": i.ravel().tolist(), "axis": [900 + k for k in range(31)], "probes": rows(x[:3] + .01)}


def raw_pipelines(root):
    source = pin(
        root, "+testSupport/exportCases.m", "function cases = rawSpectrumPipelines",
        "X = 2 + cos(5*t) + sin(i/6).*exp(-10*(t - .3).^2) + cos(i/4).*exp(-12*(t + .5).^2) ...",
        "+ 0.01*cos(i*(1:71));",
        "test(9, 8) = test(9, 8) + 1;",
        "test(10, :) = 2 + cos(5*t) + 6*exp(-10*(t - .3).^2);",
        "pls = patworks.regression.PLS(NumComponents=2, Scale=true);",
        'sg = patworks.preprocessing.SavGol(Window=9, PolyOrder=3, Derivative=1, PaddingMode="interp");',
        "select = patworks.preprocessing.RangeSelector(Ranges=[900 927; 940 970]);",
        "raw = fitPipe({identify, patworks.preprocessing.MSC(), sg, select, pls});",
        "w = linspace(.3, 1, 71);", "w(4:6) = 0;",
        'msc = patworks.preprocessing.MSC(Method="median", Weights=w);',
        "emsc = patworks.preprocessing.EMSC(Order=2, Weights=w);",
        "idx = patworks.preprocessing.IndexSelector(Features=[1:3:65, 67:71]);",
        "patworks.preprocessing.NorrisWilliamsDerivative(Window=5, GapSize=5, Derivative=2), ...",
        "patworks.regression.PCR(NumComponents=3)});",
        "m = fitPipe({identify, emsc, patworks.preprocessing.SavGol(Window=8, PolyOrder=3, Derivative=2), ...",
        "patworks.preprocessing.StandardScaler(), pls});",
        "impulses = [eye(71); ones(1, 71); t; t.^2; test(1:2, :)];",
        'filters = {"SavGolNearest", patworks.preprocessing.SavGol(Window=9, PolyOrder=3, PaddingMode="nearest"); ...',
        '"SavGolWrap2", patworks.preprocessing.SavGol(Window=9, PolyOrder=3, Derivative=2, PaddingMode="wrap"); ...',
        '"NorrisWilliamsMirror", patworks.preprocessing.NorrisWilliamsDerivative(Window=4, GapSize=5, ...',
        '"MeanFilterConstant", patworks.preprocessing.MeanFilter(Window=4, PaddingMode="constant")};',
        "gappedCal([7 63 140 333 1210 2004 3020]) = NaN;",
        "gappedTest(1, 5) = NaN;", "gappedTest(3, [20 21 22]) = NaN;", "gappedTest(10, 71) = NaN;",
        "zero = fit(patworks.regression.PCR(NumComponents=3, FitIntercept=false), cal, y);",
        "'LimitMethod', \"percentile\", 'ModelID', \"zero-origin\");   % no parametric limits without an intercept",
        "scores = fit(patworks.Pipeline({sg, patworks.decomposition.PCA(NumComponents=3, Whiten=true)}), cal);",
        'cases = add(cases, "ScoresPCA", scores, test, \'CalibrationX\', cal, \'ModelID\', "raw-pca");',
        'patworks.preprocessing.SavGol(Window=11, PolyOrder=3, Derivative=1, PaddingMode="mirror"), ...',
        "patworks.regression.PLS(NumComponents=3)}), train.X, train.Y);",
    )
    tolerances = pin(
        root, "PortableExportRuntimeTest.m", "classdef PortableExportRuntimeTest",
        "%   MATLAB outputs within the bundle's tolerance (1e-10 absolute plus",
        "%   1e-10 relative) and every expected header rejection must occur. A",
        "1.001*str2double(values(target)) + 1e-3);",
        '["if any(math.isinf(v) for v in x):", "if not all(math.isfinite(x) for x in values):"], ...',
    )
    i, t = np.arange(1, 61.0)[:, None], np.linspace(-1, 1, 71)
    X = (2 + np.cos(5 * t) + np.sin(i / 6) * np.exp(-10 * (t - .3) ** 2) + np.cos(i / 4) * np.exp(-12 * (t + .5) ** 2)
         + .01 * np.cos(i * np.arange(1, 72)))
    cal, test = X[:50].copy(), X[50:].copy()
    test[8, 7] += 1
    test[9] = 2 + np.cos(5 * t) + 6 * np.exp(-10 * (t - .3) ** 2)
    w = np.linspace(.3, 1, 71)
    w[3:6] = 0
    gap = cal.flatten(order="F")
    gap[np.array([7, 63, 140, 333, 1210, 2004, 3020]) - 1] = np.nan
    gapped_cal = gap.reshape(cal.shape, order="F")
    gapped_test = test.copy()
    gapped_test[0, 4] = gapped_test[9, 70] = np.nan
    gapped_test[2, 19:22] = np.nan
    index = [*range(0, 65, 3), *range(66, 71)]
    pls = {"op": "pls", "components": 2, "scale": True}
    small = {"op": "pls", "components": 2, "scale": False}
    select = {"op": "RangeSelector", "ranges": [[900, 927], [940, 970]]}
    savgol = {"op": "SavGol", "window": 9, "polyOrder": 3, "derivative": 1, "paddingMode": "interp"}

    def case(name, steps, data="cal", probes="test", domain=True, **more):
        return {"name": name, "steps": steps, "data": data, "probes": probes, "domain": domain, **more}

    return {
        "source": source, "tolerances": tolerances,
        "axis": list(range(900, 971)), "cal": rows(cal), "y": np.sin(i[:50] / 6).ravel().tolist(), "test": rows(test),
        "impulses": rows(np.vstack([np.eye(71), np.ones(71), t, t ** 2, test[:2]])),
        "gappedCal": rows(gapped_cal), "gappedTest": rows(gapped_test),
        # The filters are stages of their own upstream; here each ends in the
        # same PLS, as the port exports whole pipelines only.
        "cases": [
            case("RawPLS", [{"op": "MSC"}, savgol, select, pls]),
            case("SelectedPCR", [{"op": "IndexSelector", "features": index}, {"op": "SNV"},
                                 {"op": "NorrisWilliamsDerivative", "window": 5, "gapSize": 5, "derivative": 2},
                                 {"op": "pcr", "components": 3, "fitIntercept": True}]),
            case("WeightedMSC", [{"op": "MSC", "method": "median", "weights": w.tolist()}, small]),
            case("ExtendedPLS", [{"op": "EMSC", "order": 2, "weights": w.tolist()},
                                 {"op": "SavGol", "window": 8, "polyOrder": 3, "derivative": 2, "paddingMode": "nearest"},
                                 {"op": "StandardScaler"}, pls]),
            case("WeightedEMSC", [{"op": "EMSC", "order": 2, "weights": w.tolist()}, small]),
            case("ParetoScaler", [{"op": "ParetoScaler"}, small]),
            case("SNV", [{"op": "SNV"}, small]),
            case("StandardScaler", [{"op": "StandardScaler"}, small]),
            case("SavGolNearest", [{**savgol, "derivative": 0, "paddingMode": "nearest"}, small], probes="impulses"),
            case("SavGolWrap2", [{**savgol, "derivative": 2, "paddingMode": "wrap"}, small], probes="impulses"),
            case("SavGolInterp", [savgol, small], probes="impulses"),
            case("NorrisWilliamsMirror", [{"op": "NorrisWilliamsDerivative", "window": 4, "gapSize": 5, "derivative": 1,
                                           "paddingMode": "mirror"}, small], probes="impulses"),
            case("MeanFilterConstant", [{"op": "MeanFilter", "window": 4, "paddingMode": "constant"}, small], probes="impulses"),
            case("GappedImputerPLS", [{"op": "FittedImputer", "strategy": "median"}, {"op": "SNV"}, pls],
                 data="gappedCal", probes="gappedTest"),
            case("ScoresPCA", [savgol, {"op": "pca", "numComponents": 3, "whiten": True}]),
            case("PCRZeroIntercept", [{"op": "pcr", "components": 3, "fitIntercept": False}], limitMethod="percentile"),
            case("MLR", [select, {"op": "IndexSelector", "features": [2, 11, 30, 44]}, {"op": "mlr", "fitIntercept": True}], domain=False),
        ],
        "beer": {"name": "BeerPLS", "steps": [{"op": "MSC"}, {"op": "SavGol", "window": 11, "polyOrder": 3, "derivative": 1,
                                                             "paddingMode": "mirror"}, {"op": "pls", "components": 3, "scale": False}]},
        "absTol": 1e-10, "relTol": 1e-10,
    }


def catalogue(root):
    """The baselines, filters and normalisations of preprocessingCatalogue, each before the same PLS (the port exports whole pipelines)."""
    source = pin(
        root, "+testSupport/exportCases.m", "function cases = preprocessingCatalogue",
        "spectra = .48 + .09*cos(j/6) + .1*sin(i/4).*exp(-((j - 20)/5).^2) + ...",
        ".08*cos(i/6).*exp(-((j - 46)/7).^2) + .003*cos(i*j/3) + .01*sin(i/9);",
        "x = spectra(1:30, :);", "probes = spectra(31:end, :);", "probes(end, 20) = .95;", "y = 2 + sin(i(1:30)/4);",
        '"ConstantBaseline",        feval(p + "ConstantBaseline")',
        '"LinearBaseline",          feval(p + "LinearBaseline")',
        '"ReferenceBaseline",       patworks.preprocessing.ReferenceBaseline(Reference=x(1, :))',
        '"ReferenceScaled",         patworks.preprocessing.ReferenceBaseline(Reference=x(1, :), ScaleReference=true)',
        '"PolynomialBaseline",      patworks.preprocessing.PolynomialBaseline(Order=3)',
        '"WhittakerFilter",         feval(p + "WhittakerFilter")',
        "metadata = struct('XExternal', x + .001*sin(i(1:30)*j), ...",
        '"MinMaxScaler",            feval(p + "MinMaxScaler")',
        '"PoissonScaler",           feval(p + "PoissonScaler")',
        '"PoissonRow",              patworks.preprocessing.PoissonScaler(Dimension="samples")',
        '"OPLEC",                   feval(p + "OPLEC")',
        '"VSN",                     patworks.preprocessing.VSN(NumCouples=50, NumIterations=50, NJobs=1)',
        '"MedianFilter",            patworks.preprocessing.MedianFilter(Window=5, PaddingMode="reflect", NJobs=1)',
        '"HampelFilter",            feval(p + "HampelFilter")',
        '"TopHatBaseline",          feval(p + "TopHatBaseline")',
        '"SoftTopHat",              patworks.preprocessing.TopHatBaseline(SmoothBaseline=true)',
        '"SNIPBaseline",            feval(p + "SNIPBaseline")',
        '"SNIPLog",                 patworks.preprocessing.SNIPBaseline(Transform="lls", Decreasing=true)',
        '"RubberbandBaseline",      patworks.preprocessing.RubberbandBaseline(NJobs=1)',
        '"ModifiedSincFilter",      feval(p + "ModifiedSincFilter")',
        '"HighPassSinc",            patworks.preprocessing.ModifiedSincFilter(PaddingMode="mirror")',
        '"GaussianSmoother",        feval(p + "GaussianSmoother")',
        '"LOWESSSmoother",          feval(p + "LOWESSSmoother")',
        '"SplineBaseline",          patworks.preprocessing.SplineBaseline(Indices=[1 10 31 52 65])',
        '"PSplineSmoother",         patworks.preprocessing.PSplineSmoother(NumKnots=15, Lambda=5)',
        '"MinClip",                 patworks.preprocessing.MinMaxScaler(Clip=true)',
        '"RangeNormalizer",         feval(p + "RangeNormalizer")',
        '"VectorNormalizer",        feval(p + "VectorNormalizer")',
        '"PeakNormalizer",          patworks.preprocessing.PeakNormalizer(Point=19)',
        '"BandNormalizer",          patworks.preprocessing.BandNormalizer(Start=15, End=28)',
        '"BandArea",                patworks.preprocessing.BandNormalizer(Start=15, End=28, ...',
        'Axis=j, PositionUnits="axis", Aggregation="area", BaselineCorrection=true)',
        '"NonNegativeClip",         feval(p + "NonNegativeClip")',
        '"ClipAbs",                 patworks.preprocessing.NonNegativeClip(Mode="abs")',
        '"SubsetSNV",               patworks.preprocessing.SubsetSNV(Variables=10:30)',
        '"CenteredVectorNormalizer", patworks.preprocessing.CenteredVectorNormalizer(Variables=10:30)',
        '"PQN",                     feval(p + "PQN")',
        '"RNV",                     patworks.preprocessing.RNV(NJobs=1)',
        '"IntensityConverter",      feval(p + "IntensityConverter")',
        '"Absorbance",              patworks.preprocessing.IntensityConverter(InputUnit="transmittance", OutputUnit="absorbance")',
        '"KubelkaMunk",             patworks.preprocessing.IntensityConverter(InputUnit="reflectance", OutputUnit="kubelka_munk")',
        '"Reflectance",             patworks.preprocessing.IntensityConverter(InputUnit="kubelka_munk", OutputUnit="reflectance")',
        'shifted = ["ClipAbs" "NonNegativeClip" "ConstantBaseline" "LinearBaseline"];',
        '"EPO",                     feval(p + "EPO")',
        '"DirectOrthogonalization", feval(p + "DirectOrthogonalization")',
        '"OPLSFilter",              feval(p + "OPLSFilter")',
        '"OSC",                     patworks.preprocessing.OSC(NumComponents=1, Method="fearn")',
        '"GLSW",                    feval(p + "GLSW")',
        "rows = probes - .45;   % rows with negative values for the clipping and baselines",
    )
    i, j = np.arange(1, 37.0)[:, None], np.arange(1, 66.0)
    spectra = (.48 + .09 * np.cos(j / 6) + .1 * np.sin(i / 4) * np.exp(-((j - 20) / 5) ** 2)
               + .08 * np.cos(i / 6) * np.exp(-((j - 46) / 7) ** 2) + .003 * np.cos(i * j / 3) + .01 * np.sin(i / 9))
    x, probes = spectra[:30], spectra[30:].copy()
    probes[-1, 19] = .95
    reference = {"op": "ReferenceBaseline", "reference": x[0].tolist()}
    # (its SampleIDs, one for each row of x, are not taken for those of XExternal)
    external = x + .001 * np.sin(i[:30] * j)
    # A step names these spectra by their place in this fixture.
    pairs = {"xExternal": "external", "xReference": "X"}
    uneven = (100 + j + .3 * np.sin(j)).tolist()
    triples = [int(k) for k in np.repeat(np.arange(1, 11), 3)]
    steps = {
        "ConstantBaseline": {"op": "ConstantBaseline"},
        "LinearBaseline": {"op": "LinearBaseline"},
        "ReferenceBaseline": reference,
        "ReferenceScaled": {**reference, "scaleReference": True},
        "PolynomialBaseline": {"op": "PolynomialBaseline", "order": 3},
        "WhittakerFilter": {"op": "WhittakerFilter"},
        # Not in PATworks' list: an interval of the axis, a part of the
        # reference, and anchor channels of which one is given twice.
        "ConstantInterval": {"op": "ConstantBaseline", "start": 40, "end": 52, "positionUnits": "axis"},
        "ReferenceInterval": {**reference, "scaleReference": True, "start": 30, "end": 60, "positionUnits": "index"},
        "PolynomialAnchors": {"op": "PolynomialBaseline", "order": 2, "indices": [0, 0, 5, 31, 40, 58, 64]},
        "EPO": {"op": "EPO", "xExternal": "external"},
        "DirectOrthogonalization": {"op": "DirectOrthogonalization"},
        "OPLSFilter": {"op": "OPLSFilter"},
        "OSC": {"op": "OSC", "numComponents": 1, "method": "fearn"},
        "GLSW": {"op": "GLSW", "xExternal": "external"},
        "MinMaxScaler": {"op": "MinMaxScaler"},
        "MinClip": {"op": "MinMaxScaler", "clip": True},
        "RangeNormalizer": {"op": "RangeNormalizer"},
        "VectorNormalizer": {"op": "VectorNormalizer"},
        # (without an axis in the fit these are positions, here from 0)
        "PeakNormalizer": {"op": "PeakNormalizer", "point": 18, "positionUnits": "index"},
        "BandNormalizer": {"op": "BandNormalizer", "start": 14, "end": 27, "positionUnits": "index"},
        "BandArea": {"op": "BandNormalizer", "start": 15, "end": 28, "axis": j.tolist(), "positionUnits": "axis", "aggregation": "area", "baselineCorrection": True},
        "NonNegativeClip": {"op": "NonNegativeClip"},
        "ClipAbs": {"op": "NonNegativeClip", "mode": "abs"},
        "SubsetSNV": {"op": "SubsetSNV", "variables": list(range(9, 30))},
        "CenteredVectorNormalizer": {"op": "CenteredVectorNormalizer", "variables": list(range(9, 30))},
        "PQN": {"op": "PQN"},
        "RNV": {"op": "RNV"},
        "IntensityConverter": {"op": "IntensityConverter"},
        "Absorbance": {"op": "IntensityConverter", "inputUnit": "transmittance", "outputUnit": "absorbance"},
        "KubelkaMunk": {"op": "IntensityConverter", "inputUnit": "reflectance", "outputUnit": "kubelka_munk"},
        "Reflectance": {"op": "IntensityConverter", "inputUnit": "kubelka_munk", "outputUnit": "reflectance"},
        "PQNReference": {"op": "PQN", "initialNormalization": "none", "variables": list(range(20, 52)), "reference": "probe"},
        "RNVPercentile": {"op": "RNV", "percentile": 40, "epsilon": 0.01},
        "SubsetSNVZero": {"op": "SubsetSNV", "variables": list(range(9, 30)), "zeroScale": "zero"},
        "Pseudoabsorbance": {"op": "IntensityConverter", "inputUnit": "reflectance", "outputUnit": "pseudoabsorbance"},
        # Not in PATworks' list: the other options of these, and an axis that descends.
        "MinMaxWide": {"op": "MinMaxScaler", "featureRange": [-2, 3]},
        "RangeLargest": {"op": "RangeNormalizer", "useMin": False},
        "VectorOne": {"op": "VectorNormalizer", "lNorm": 1},
        "VectorHigh": {"op": "VectorNormalizer", "lNorm": 60},
        "BandDescending": {"op": "BandNormalizer", "start": 20, "end": 33, "axis": j[::-1].tolist(), "positionUnits": "axis", "aggregation": "area"},
        "BandAboveLine": {"op": "BandNormalizer", "start": 10, "end": 30, "positionUnits": "index", "baselineCorrection": True},
        "PoissonScaler": {"op": "PoissonScaler"},
        "PoissonRow": {"op": "PoissonScaler", "dimension": "samples"},
        "OPLEC": {"op": "OPLEC"},
        # (the port's own draws: other weights than PATworks')
        "VSN": {"op": "VSN", "numCouples": 50, "numIterations": 50},
        # Not in PATworks' list.
        "PoissonRowOffset": {"op": "PoissonScaler", "dimension": "samples", "offsetPercent": 40},
        "OPLECOne": {"op": "OPLEC", "numComponents": 1},
        "VSNScale": {"op": "VSN", "numCouples": 30, "numIterations": 40, "numParameters": 1, "residualTolerance": 0.02, "zeroScale": "zero"},
        "VSNSlope": {"op": "VSN", "numCouples": 30, "numIterations": 60, "numParameters": 3, "seed": 7},
        # The filters that choose: a median, an extreme, a line under the row.
        "MedianFilter": {"op": "MedianFilter", "window": 5, "paddingMode": "reflect"},
        "HampelFilter": {"op": "HampelFilter"},
        "TopHatBaseline": {"op": "TopHatBaseline"},
        "SoftTopHat": {"op": "TopHatBaseline", "smoothBaseline": True},
        "SNIPBaseline": {"op": "SNIPBaseline"},
        "SNIPLog": {"op": "SNIPBaseline", "transform": "lls", "decreasing": True},
        "RubberbandBaseline": {"op": "RubberbandBaseline"},
        # Not in PATworks' list.
        "MedianZeros": {"op": "MedianFilter", "window": 7, "paddingMode": "constant"},
        "HampelStrict": {"op": "HampelFilter", "window": 9, "threshold": 1, "minDeviation": 0.004},
        "TopHatNarrow": {"op": "TopHatBaseline", "halfWidth": 6, "positionUnits": "axis"},
        "SNIPNarrow": {"op": "SNIPBaseline", "maxHalfWidth": 7, "decreasing": True, "positionUnits": "index"},
        # The smoothers and filters whose weights are the same for every spectrum.
        "ModifiedSincFilter": {"op": "ModifiedSincFilter"},
        "HighPassSinc": {"op": "ModifiedSincFilter", "paddingMode": "mirror"},
        "GaussianSmoother": {"op": "GaussianSmoother"},
        "LOWESSSmoother": {"op": "LOWESSSmoother"},
        "SplineBaseline": {"op": "SplineBaseline", "indices": [0, 9, 30, 51, 64]},
        "PSplineSmoother": {"op": "PSplineSmoother", "numKnots": 15, "lambda": 5},
        # Not in PATworks' list: a wide kernel beyond both ends, other paddings, uneven axes, a lambda
        # chosen for all spectra, and the derivative that drops both ends.
        "SincWide": {"op": "ModifiedSincFilter", "window": 41, "n": 8, "paddingMode": "wrap"},
        "SincZeros": {"op": "ModifiedSincFilter", "window": 15, "n": 4, "alpha": 3, "paddingMode": "constant"},
        "SincLong": {"op": "ModifiedSincFilter", "window": 81, "n": 2},
        "GaussianUneven": {"op": "GaussianSmoother", "sigma": 2.5, "truncate": 3, "positionUnits": "axis", "axis": uneven},
        "LOWESSUneven": {"op": "LOWESSSmoother", "span": 0.2, "positionUnits": "axis", "axis": uneven[::-1]},
        "PSplineUneven": {"op": "PSplineSmoother", "numKnots": 12, "degree": 2, "order": 3, "lambda": 50, "positionUnits": "axis", "axis": uneven},
        "PSplineCV": {"op": "PSplineSmoother", "numKnots": 20, "lambda": "cv", "lambdaScope": "calibration", "lambdaGrid": [0.1, 1, 10, 100]},
        "SIMCADerivative": {"op": "SIMCADerivative", "window": 10},
        # Not in PATworks' list: more components, which OPLS and OSC take one
        # after the other, and the other modes of EPO and GLSW.
        "OPLSTwo": {"op": "OPLSFilter", "numComponents": 2},
        "OSCWold": {"op": "OSC", "numComponents": 2, "method": "wold"},
        "OSCSjoblom": {"op": "OSC", "numComponents": 2, "method": "sjoblom"},
        "DirectTwo": {"op": "DirectOrthogonalization", "numComponents": 2},
        "EPOGroups": {"op": "EPO", "numComponents": 3, "xExternal": "external", "externalSampleIDs": triples},
        "EPONothing": {"op": "EPO"},
        "GLSWPaired": {"op": "GLSW", "mode": "paired", "applyMean": True, "alpha": 0.1, **pairs},
        "GLSWGrouped": {"op": "GLSW", "mode": "grouped", "normalization": "covariance", "alpha": 0.5, "xExternal": "external", "externalSampleIDs": triples},
    }
    return {
        "source": source, "axis": j.tolist(), "X": rows(x), "external": rows(external), "y": (2 + np.sin(i[:30] / 4)).ravel().tolist(), "probes": rows(probes),
        "steps": steps, "shifted": ["ClipAbs", "NonNegativeClip", "ConstantBaseline", "LinearBaseline"], "shift": .45,
        # The PLS behind each has 2 components, and 1 where the filter leaves of y nothing but rounding for a second.
        "components": {"OSCWold": 1},
    }


def adaptive(root):
    """The reweighted baselines of adaptiveCorrections, each before the same PLS, and the smoother that has no program."""
    source = pin(
        root, "+testSupport/exportCases.m", "function cases = adaptiveCorrections",
        "x = 1 + t/20 + .07*sin(3*i).*cos(5*t) + .002*cos(i*(1:71)) ...",
        "+ .7*exp(-95*(t - .3).^2) + .9*exp(-47*(t + .5).^2);",
        "z = x(6:12, :) + .015;",
        '"AsLS",            patworks.preprocessing.AsLS(NJobs=1)',
        '"AirPLS",          patworks.preprocessing.AirPLS(NJobs=1)',
        '"ArPLS",           patworks.preprocessing.ArPLS(NJobs=1)',
        "band = exp(-95*(t - .3).^2);",
        '"EISC",            patworks.preprocessing.EISC(ConstituentSpectra=band)',
        '"WaveletDenoiser", patworks.preprocessing.WaveletDenoiser()',
        '"WaveletPeriodic", patworks.preprocessing.WaveletDenoiser(Wavelet="db4", Extension="periodic", ...',
        'Level=3, ThresholdRule="hard", Threshold="visu", NoiseEstimate="level")',
        '"IModPoly",        patworks.preprocessing.IModPolyBaseline()',
        '"BackgroundFit",   patworks.preprocessing.BackgroundFit(Background=band)',
        '"BackgroundOnly",  patworks.preprocessing.BackgroundFit(Background=band, Baseline="none", NonNegativeScale=false)',
        'm = struct("XAxis", 970:-1:900, "XAxisUnits", "nm");',
        'bands = fit(patworks.Pipeline({patworks.io.FeatureSchema(Alignment="reorder"), ...',
        "patworks.preprocessing.SpectralBandFeatures(Bands=[913.5 934.1; 939.5 963])}), x, [], Metadata=m);",
    )
    spectrum = pin(
        root, "RawSpectrumExportTest.m", "function adaptiveLambdaCannotBecomeAFixedMatrix",
        "x = 1+sin(i*(1:16)/30);",
        'm = fit(patworks.preprocessing.WhittakerFilter(Lambda="gcv",LambdaScope="spectrum",NJobs=1),x);',
        "testCase.verifyError(@() patworks.io.exportModel(m,file),'patworks:io:UnsupportedExport');",
    )
    i, t = np.arange(1, 13.0)[:, None], np.linspace(-1, 1, 71)
    x = (1 + t / 20 + .07 * np.sin(3 * i) * np.cos(5 * t) + .002 * np.cos(i * np.arange(1, 72))
         + .7 * np.exp(-95 * (t - .3) ** 2) + .9 * np.exp(-47 * (t + .5) ** 2))
    weights = np.ones(71)
    weights[30:34], weights[60:] = 0, 2
    return {
        "source": [source, spectrum], "X": rows(x), "y": (np.sin(3 * i) + .1 * np.cos(i)).ravel().tolist(), "probes": rows(x[5:] + .015),
        "steps": {
            "AsLS": {"op": "AsLS"}, "AirPLS": {"op": "AirPLS"}, "ArPLS": {"op": "ArPLS"},
            # (a step names the band by its place in this fixture)
            "EISC": {"op": "EISC", "constituentSpectra": "band"},
            "EISCLearned": {"op": "EISC", "order": 1, "method": "median"},
            "WaveletDenoiser": {"op": "WaveletDenoiser"},
            "WaveletPeriodic": {"op": "WaveletDenoiser", "wavelet": "db4", "extension": "periodic", "level": 3, "thresholdRule": "hard", "threshold": "visu", "noiseEstimate": "level"},
            "IModPoly": {"op": "IModPolyBaseline"},
            "BackgroundFit": {"op": "BackgroundFit", "background": "band"},
            "BackgroundOnly": {"op": "BackgroundFit", "background": "band", "baseline": "none", "nonNegativeScale": False},
            "WaveletSoft": {"op": "WaveletDenoiser", "wavelet": "haar", "level": 5, "noiseEstimate": "level"},
            "IModPolyTight": {"op": "IModPolyBaseline", "order": 2, "tolerance": 0.001, "maxIterations": 30},
            "BackgroundKept": {"op": "BackgroundFit", "background": "band", "order": 3, "asymmetry": 0.2, "removeBaseline": False},
            "BackgroundTwoRounds": {"op": "BackgroundFit", "background": "band", "maxIterations": 2},
            # Not in PATworks' list: the other options, and rounds that end at their limit.
            "AsLSSlight": {"op": "AsLS", "lambda": 3e3, "asymmetry": 0.001}, "AsLSTwoRounds": {"op": "AsLS", "lambda": 50, "asymmetry": 0.2, "maxIterations": 2},
            "AirPLSLoose": {"op": "AirPLS", "lambda": 30, "maxIterations": 5}, "ArPLSLoose": {"op": "ArPLS", "lambda": 100, "tolerance": 0.3},
            "Smooth": {"op": "WhittakerFilter", "lambda": 200}, "SmoothWeights": {"op": "WhittakerFilter", "lambda": 5, "weights": weights.tolist()},
            "SmoothCV": {"op": "WhittakerFilter", "lambda": "cv", "lambdaScope": "calibration", "lambdaGrid": [0.1, 1, 10, 100]},
        },
        "band": np.exp(-95 * (t - .3) ** 2).tolist(),
        "bands": {
            "axis": list(range(970, 899, -1)),
            "steps": {
                "BandFeatures": {"op": "SpectralBandFeatures", "bands": [[913.5, 934.1], [939.5, 963]]},
                # Not in PATworks' list.
                "BandsAsTheyAre": {"op": "SpectralBandFeatures", "bands": [[905, 925.25], [913.5, 934.1], [939.5, 970]], "measures": ["height", "area"], "baselineCorrection": False},
            },
        },
        "perSpectrum": {"X": rows(1 + np.sin(np.arange(1, 9.0)[:, None] * np.arange(1, 17.0) / 30)), "step": {"op": "WhittakerFilter", "lambda": "gcv"}},
    }


def machines(root):
    """supportVectorMachines and scaledExactZeros of exportCases, and the two tests of RawSpectrumExportTest."""
    source = pin(
        root, "+testSupport/exportCases.m", "function cases = supportVectorMachines",
        "i = (1:42)';",
        "x = .4 + .1*sin(i/8).*(1:8) + .4*cos(i/3).*(.1:.1:.8) + .07*sin(i*(1:8));",
        "y = [sin(i/8) cos(i/3)];",
        'labels = ["alpha", "β", "gamma"];',
        "group = labels(mod(floor((i - 1)/14), 3) + 1).';",
        "test = x(3:6:42, :) + .015;",
        "meta = struct('XAxis', 101:108, 'XAxisUnits', \"nm\");",
        '"SVRrbf",          patworks.regression.SVR(Kernel="rbf", KernelScale=4, NJobs=1),                 y',
        '"NuSVRpolynomial", patworks.regression.SVR(Kernel="polynomial", KernelScale=4, Coef0=.1, ...',
        'Degree=2, Type="nu", NJobs=1),                                              y',
        '"LSSVMsigmoid",    patworks.regression.LSSVM(Kernel="sigmoid", KernelScale=4, Coef0=.1),           y',
        '"LSSVMlinear",     patworks.regression.LSSVM(Kernel="linear"),                                     y',
        '"SVMDArbf",        patworks.classification.SVMDA(Kernel="rbf", KernelScale=4, NJobs=1),            group',
        '"SVMDAlinear",     patworks.classification.SVMDA(Kernel="linear", NJobs=1),                        group};',
        'fitted = fit(patworks.Pipeline({patworks.io.FeatureSchema(Alignment="reorder"), ...',
        "patworks.preprocessing.SNV(), machines{k, 2}}), x, machines{k, 3}, Metadata=meta);",
    )
    zeros = pin(
        root, "+testSupport/exportCases.m", "function cases = scaledExactZeros",
        "x = 2 + cos(5*t) + sin(i/6).*exp(-10*(t - .3).^2) + cos(i/4).*exp(-12*(t + .5).^2) ...",
        "+ 0.01*cos(i*(1:71));",
        "y = sin(i(1:50)/6);",
        "group = levels(1 + (y > 0));",
        "sg = @(mode) patworks.preprocessing.SavGol(Window=9, PolyOrder=3, Derivative=1, PaddingMode=mode);",
        '"MirrorDerivativeLSSVM", {sg("mirror"), patworks.regression.LSSVM(Kernel="linear")},               y',
        '"MirrorGapLSSVMrbf",     {patworks.preprocessing.NorrisWilliamsDerivative(Window=5, GapSize=5, ...',
        'PaddingMode="mirror"), patworks.regression.LSSVM(Kernel="rbf", KernelScale=4)}, y',
        '"LinearBaselineSVMDA",   {sg("nearest"), patworks.preprocessing.LinearBaseline(), ...',
        'patworks.classification.SVMDA(Kernel="linear", NJobs=1)},              group};',
    )
    disclosed = pin(
        root, "RawSpectrumExportTest.m", "function linearAndNonlinearSvmDiscloseDifferentParameters",
        "i = (1:20)';", "x = [sin(i/7),cos(i/4),i/20];",
        'a = fit(patworks.regression.LSSVM(Kernel="linear"),x,i);',
        'b = fit(patworks.regression.LSSVM(Kernel="rbf"),x,i);',
        "'patworks:io:TrainingDataExport');",
        "testCase.verifyFalse(first.SVM.ContainsFittedSpectra);",
        "testCase.verifyTrue(second.SVM.ContainsFittedSpectra);",
        'testCase.verifyEqual(second.SVM.DataIncluded,"all standardized training spectra");',
    )
    decided = pin(
        root, "RawSpectrumExportTest.m", "function classDecisionAndLabelOrderAreExplicit",
        "i = (1:24)';", "x = [sin(i),cos(i/2),i/3];", 'y = repelem(["alpha";"beta";"gamma"],8);',
        'model = fit(patworks.classification.SVMDA(Kernel="rbf",NJobs=1),x,y);',
        'testCase.verifyEqual(info.Operation,"decision");',
        "testCase.verifyEqual(info.SVM.Classes,reshape(string(model.Classes),1,[]));",
        "testCase.verifyEqual(info.NumOutputs,3);",
        "testCase.verifyEqual(values(:,4:6),decisionFunction(model,x(1:3,:)),AbsTol=1e-12);",
    )
    i = np.arange(1, 43.0)[:, None]
    j = np.arange(1, 9.0)
    x = .4 + .1 * np.sin(i / 8) * j + .4 * np.cos(i / 3) * (j / 10) + .07 * np.sin(i * j)
    k, twenty, many = (np.arange(1, n + 1.0)[:, None] for n in (24, 20, 60))
    t = np.linspace(-1, 1, 71)
    z = (2 + np.cos(5 * t) + np.sin(many / 6) * np.exp(-10 * (t - .3) ** 2) + np.cos(many / 4) * np.exp(-12 * (t + .5) ** 2)
         + .01 * np.cos(many * np.arange(1, 72)))
    level = np.sin(many[:50] / 6).ravel()
    savgol = {"op": "SavGol", "window": 9, "polyOrder": 3, "derivative": 1}
    snv = {"op": "SNV"}
    return {
        "source": [source, zeros, disclosed, decided],
        # `answer`: "y" stands for both responses, one model for each here.
        "machines": {
            "axis": list(range(101, 109)), "axisUnit": "nm", "alignment": "reorder",
            "X": rows(x), "y": [np.sin(i / 8).ravel().tolist(), np.cos(i / 3).ravel().tolist()],
            "group": np.repeat(["alpha", "β", "gamma"], 14).tolist(), "probes": rows(x[2::6] + .015),
            "cases": [
                {"name": "SVRrbf", "answer": "y", "steps": [snv, {"op": "svr", "kernel": "rbf", "kernelScale": 4}]},
                {"name": "NuSVRpolynomial", "answer": "y", "steps": [snv, {"op": "svr", "kernel": "polynomial", "kernelScale": 4, "coef0": .1, "degree": 2, "type": "nu"}]},
                {"name": "LSSVMsigmoid", "answer": "y", "steps": [snv, {"op": "lssvm", "kernel": "sigmoid", "kernelScale": 4, "coef0": .1}]},
                {"name": "LSSVMlinear", "answer": "y", "steps": [snv, {"op": "lssvm", "kernel": "linear"}]},
                {"name": "SVMDArbf", "answer": "group", "steps": [snv, {"op": "svmda", "kernel": "rbf", "kernelScale": 4}]},
                {"name": "SVMDAlinear", "answer": "group", "steps": [snv, {"op": "svmda", "kernel": "linear"}]},
            ],
        },
        "zeros": {
            "axis": list(range(1, 72)), "axisUnit": "", "alignment": "positional",
            "X": rows(z[:50]), "y": [level.tolist()], "group": np.where(level > 0, "high", "low").tolist(), "probes": rows(z[50:]),
            "cases": [
                {"name": "MirrorDerivativeLSSVM", "answer": "y", "steps": [{**savgol, "paddingMode": "mirror"}, {"op": "lssvm", "kernel": "linear"}]},
                {"name": "MirrorGapLSSVMrbf", "answer": "y", "steps": [{"op": "NorrisWilliamsDerivative", "window": 5, "gapSize": 5, "derivative": 1, "paddingMode": "mirror"}, {"op": "lssvm", "kernel": "rbf", "kernelScale": 4}]},
                {"name": "LinearBaselineSVMDA", "answer": "group", "steps": [{**savgol, "paddingMode": "nearest"}, {"op": "LinearBaseline"}, {"op": "svmda", "kernel": "linear"}]},
            ],
        },
        "disclosed": {"X": rows(np.hstack([np.sin(twenty / 7), np.cos(twenty / 4), twenty / 20])), "y": twenty.ravel().tolist(), "dataIncluded": "all standardized training spectra"},
        "decided": {"X": rows(np.hstack([np.sin(k), np.cos(k / 2), k / 3])), "labels": np.repeat(["alpha", "beta", "gamma"], 8).tolist(), "probes": 3, "outputs": 3, "absTol": 1e-12},
    }


def limits(root):
    source = pin(
        root, "ExportLimitTest.m", "function theTwoRulesJudgeTheseSamplesDifferently",
        "testCase.verifyEqual(domain.T2Limit, t2.Limit, RelTol=1e-13);",
        "testCase.verifyEqual([t2.Flags, q.Flags], logical([0 0; 0 0; 0 0; 1 1]));",
        "testCase.verifyEqual([strict.T2Flag, strict.QFlag], logical([1 0; 0 1; 0 0; 1 1]));",
        "final = patworks.regression.PLS(NumComponents=3, Scale=true);",
        "final = patworks.regression.PCR(NumComponents=3);",
        "for confidence = [0.95 0.99]",
        "testCase.verifyEqual(sum([strict.T2Flag, values.T2Flag, strict.QFlag, values.QFlag], 1), [0 1 6 4]);",
        "x = [3 0 0; -3 0 0; 0 2 0; 0 -2 0; 0 0 .25; 0 0 -.25; 1 0 0; -1 0 0];",
        "z = sqrt(2)*erfinv(0.9);",
        "testCase.verifyEqual(info.Domain.T2Limit, 2*63/(8*6)*3*(0.05^(-1/3) - 1), RelTol=1e-10);",
        "testCase.verifyEqual(info.Domain.QLimit, 0.125/7*(1 + z*sqrt(2)/3 - 2/9)^3, RelTol=1e-10);",
        '["F-prediction", "Jackson-Mudholkar", "calibration-percentile"]);',
        "testCase.verifySubstring(python, \"LIMIT_METHOD = 'parametric'\");",
        'testCase.verifySubstring(text, "Limit rule differs from the exported one");',
        "gapped([3 50 101 177]) = NaN;",
        "for model = {fit(patworks.decomposition.PCA(NumComponents=3), x), ...",
        "i = (1:12)';",
        "x = [sin(i), cos(2*i), sin(3*i + 1)];",
        "fit(patworks.regression.PLS(NumComponents=3), x, x*[1; 2; 3] + .1*cos(5*i)), ...",
        "fit(patworks.regression.PCR(NumComponents=3), x, sin(i/2))}",
        "LimitMethod=\"parametric\"), 'patworks:io:ExportLimit');",
    )
    example = pin(
        root, "+testSupport/limitRuleExample.m", "function [model, X, y, probes] = limitRuleExample(kind)",
        "X = 1 + sin(i/3)*cos(j/3) + .5*cos(1.7*i)*sin(j/4) + .05*sin(i*j);",
        "y = sin(i/3) + .3*cos(1.7*i);",
        "inside = double(model.XLoadings(:, 1)).';         % moves the first score only",
        "outside = X(1, :) - centre - scores(1, :)*P.';",
        "middle = (percentile + parametric)/2;",
        "probes = centre + [steps(1)*inside; steps(2)*outside; zeros(1, 12); 10*steps(1)*inside + 10*steps(2)*outside];",
    )
    gapped = pin(
        root, "+testSupport/exportCases.m", "function cases = limitRules(cases)",
        "X(1:6:end, 101:108) = NaN;", "probes(1, 101:108) = NaN;",
        'patworks.preprocessing.FittedImputer(Strategy="mean"), patworks.preprocessing.SNV(), ...',
        "patworks.regression.PLS(NumComponents=3)}), X, train.Y, Metadata=meta);",
    )
    i, j = np.arange(1, 25.0)[:, None], np.arange(1, 13.0)
    X = 1 + np.sin(i / 3) * np.cos(j / 3) + .5 * np.cos(1.7 * i) * np.sin(j / 4) + .05 * np.sin(i * j)
    holes = X.flatten(order="F")
    holes[np.array([3, 50, 101, 177]) - 1] = np.nan
    t = np.arange(1, 13.0)
    x = np.column_stack([np.sin(t), np.cos(2 * t), np.sin(3 * t + 1)])
    z = NormalDist().inv_cdf(0.95)
    return {
        "source": source, "exampleSource": example, "gappedSource": gapped,
        "X": rows(X), "y": (np.sin(i / 3) + .3 * np.cos(1.7 * i)).ravel().tolist(), "gapped": rows(holes.reshape(X.shape, order="F")),
        "flags": {"parametric": [[0, 0], [0, 0], [0, 0], [1, 1]], "percentile": [[1, 0], [0, 1], [0, 0], [1, 1]]},
        # On the 20 test beers after SNV + PCR(3) at 0.95.
        "beerFlags": {"percentile": [0, 6], "parametric": [1, 4]},
        "axes": {"t2": 2 * 63 / (8 * 6) * 3 * (0.05 ** (-1 / 3) - 1), "q": 0.125 / 7 * (1 + z * 2 ** .5 / 3 - 2 / 9) ** 3, "relTol": 1e-10},
        "undefined": {"X": rows(x), "yPLS": (x @ [1, 2, 3] + .1 * np.cos(5 * t)).tolist(), "yPCR": np.sin(t / 2).tolist()},
        "gappedBeer": {"rowStep": 6, "columns": [100, 108], "strategy": "mean", "components": 3},
    }


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    if not head.startswith(COMMIT):
        sys.exit(f"PATworks is at {head[:7]}; this script is pinned to {COMMIT}")
    fixture = {
        "patworks": head, "script": "tools/extract_export_fixtures.py",
        "axes": axes_pca(root), "bundle": bundle(root), "alignment": alignment(root), "gapped": gapped(root),
        "rawWidth": raw_width(root), "raw": raw_pipelines(root), "catalogue": catalogue(root), "adaptive": adaptive(root), "machines": machines(root), "limits": limits(root),
    }
    OUT.write_text(json.dumps(fixture, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{OUT.name}: {OUT.stat().st_size} bytes")


main()

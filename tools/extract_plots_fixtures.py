#!/usr/bin/env python3
"""Copy what PATworks' tests state of its plots into one fixture.

    python3 -I tools/extract_plots_fixtures.py /path/to/patworks

Two sources:

  tests     PlotApiTest, PlotApiGroupATest, PlotLoadingViewsTest,
            PlotApiGroupBTest, PlotApiGroupCTest, PlotApiGroupDTest, PlotApiGroupETest, PlotApiPipelineTest,
            ExplainPlotTest, TargetDetectionPlotTest, MethodPerformanceTest,
            PlotApiReviewFixesTest, AuditPlotFixesTest and PlottingTest: labels, legends, the numbers of a plot's Data and
            Info, errors; ScoreEllipseTest is with the diagnostics
            (extract_diagnostics_fixtures.py). Every case quotes MATLAB lines that must occur
            verbatim (their line numbers are recorded), so an upstream change
            stops this script instead of leaving a stale fixture. Their
            spectra are a formula plus MATLAB's randn, which is not
            available: here the noise is NumPy's, and what a test compares
            with numbers of its own data (a mean) is computed from these data
            by NumPy.
  drawn     tests/fixtures/plotting_reference.json and
            plotting_diagnostics_reference.json: the lines, the points, the
            ellipses and the legends that Matplotlib drew for the source PATworks was ported from,
            which PlottingReferenceTest holds PATworks to. Copied for the
            classes named in CLASSES.

Writes crates/patworks-core/tests/fixtures/plots_patworks.json, read by
tools/check_plots.mjs. PATworks is under the MIT licence.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np
from scipy.special import betaincinv

CLASSES = ["SpectraPlot", "ScoresPlot", "PredictedVsActualPlot", "LoadingsPlot", "ExplainedVariancePlot", "FeatureSelectionPlot"]


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if test in line and "function" in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def spectra_cases(root):
    """Data, and what the tests of patworks.plot.spectra state about them."""
    api, fixes, audit, old = (Source(root, f"{name}.m") for name in ("PlotApiTest", "PlotApiReviewFixesTest", "AuditPlotFixesTest", "PlottingTest"))
    made = api.pin("function setup", "n = 30; axis = 1000:10:1490;", "concentration = linspace(1, 10, n).' + 0.2*randn(stream, n, 1);",
                   "peak = exp(-((axis - 1250)/40).^2);", "X = concentration * peak + 0.5 + 0.05*randn(stream, n, numel(axis));",
                   'role = repmat("calibration", n, 1); role(21:end) = "test";', 'samples = table("S" + string(1:n).\', role, mod((1:n).\', 3) + 1, ...',
                   'AxisUnits="nm", Y=concentration, ResponseNames="API", ResponseUnits="mg", ...', 'Samples=samples, Name="synthetic");')
    noise = np.random.default_rng(3)
    n = 30
    axis = np.arange(1000.0, 1491.0, 10.0)
    y = np.linspace(1, 10, n) + 0.2 * noise.standard_normal(n)
    X = np.round(np.outer(y, np.exp(-(((axis - 1250) / 40) ** 2))) + 0.5 + 0.05 * noise.standard_normal((n, len(axis))), 6)
    data = {
        "source": made, "name": "synthetic", "axis": axis.tolist(), "axisName": "Wavelength", "axisUnit": "nm", "responseName": "API", "responseUnit": "mg",
        "y": y.tolist(), "ids": [f"S{k}" for k in range(1, n + 1)], "roles": ["calibration"] * 20 + ["test"] * 10, "Batch": [k % 3 + 1 for k in range(1, n + 1)], "X": X.tolist(),
    }
    first = "spectraReturnTheStandardPlot"
    colours = "spectraColourByResponseRoleAndColumn"
    constant = [2.5] * n
    constant[3] = constant[21] = None
    cases = [
        {"name": "every spectrum over the axis", "options": {},
         "source": api.pin(first, "testCase.verifyEqual(height(h.Data), d.NumSamples);", "testCase.verifyEqual(h.Data.SampleID, d.SampleID);",
                           'testCase.verifyEqual(string(h.Axes.XLabel.String), "Wavelength (nm)");', "testCase.verifyEqual(numel(h.Graphics.Lines), d.NumSamples);",
                           'testCase.verifyEqual(string(h.Axes.Title.String), "Spectra");', 'testCase.verifyTrue(contains(string(h.Axes.Subtitle.String), "synthetic"));',
                           "testCase.verifyEqual(h.Info.AxisRange, [1000 1490]);"),
         "expect": {"samples": data["ids"], "xLabel": "Wavelength (nm)", "lines": 30, "title": "Spectra", "subtitleHas": "synthetic", "axisRange": [1000, 1490]}},
        {"name": "coloured by the response", "options": {"colorBy": "API"},
         "source": api.pin(colours, 'testCase.verifyEqual(byResponse.Info.ColorKind, "continuous");', 'testCase.verifyEqual(string(byResponse.Graphics.Colorbar.Label.String), "API (mg)");'),
         "expect": {"colorKind": "continuous", "scaleLabel": "API (mg)"}},
        {"name": "coloured by role", "options": {"colorBy": "role"},
         "source": api.pin(colours, 'testCase.verifyEqual(byRole.Info.ColorKind, "categorical");', 'testCase.verifyEqual(string(byRole.Graphics.Legend.String), ["calibration" "test"]);',
                           "blue = patworks.plotting.internal.colorRgb(patworks.plotting.Style.DatasetColors.train);", "testCase.verifyEqual(byRole.Graphics.Lines(1).Color(1:3), blue, AbsTol=1e-12);"),
         "expect": {"colorKind": "categorical", "legend": ["calibration", "test"], "firstLineIs": "calibration"}},
        {"name": "coloured by a column of whole numbers", "options": {"colorBy": "Batch"},
         "source": api.pin(colours, 'byBatch = patworks.plot.spectra(d, ColorBy="Batch", Visible="off");', "testCase.verifyEqual(numel(byBatch.Graphics.Legend.String), 3);"),
         "expect": {"legendCount": 3}},
        {"name": "a name that is nowhere", "options": {"colorBy": "Nope"},
         "source": api.pin(colours, 'testCase.verifyError(@() patworks.plot.spectra(d, ColorBy="Nope", Visible="off"), ...', "'patworks:plot:ColorBy');"),
         "error": "patworks:plot:ColorBy"},
        {"name": "the mean of each group, and a shaded range", "options": {"colorBy": "role", "summary": "mean", "exclude": [1400, 1490]},
         "source": api.pin("spectraMeanSummaryAndExcludedRegions", 'testCase.verifyEqual(h.Data.Group, ["calibration"; "test"]);', "testCase.verifyEqual(h.Data.N, [20; 10]);",
                           'testCase.verifyEqual(h.Data.Mean(1, :), mean(d.role("calibration").X, 1), AbsTol=1e-12);', "testCase.verifyEqual(numel(h.Graphics.Excluded), 1);",
                           'testCase.verifyTrue(contains(string(h.Axes.Subtitle.String), "mean"));'),
         "expect": {"groups": ["calibration", "test"], "n": [20, 10], "firstMean": X[:20].mean(axis=0).tolist(), "meanTol": 1e-12, "regions": 1, "subtitleHas": "mean"}},
        {"name": "samples without an entry are a grey group of their own", "options": {"colorBy": "Batch"}, "change": {"Batch": {"rows": [5, 7], "text": True}},
         "source": fixes.pin("missingCategoricalColorByIsDrawnGrey", 'samples.Batch(5) = "";', "samples.Batch(7) = missing;", "testCase.verifyEqual(find(h.Data.ColorMissing), [5; 7]);",
                             'testCase.verifyEqual(h.Data.Color([5 7]), ["(missing)"; "(missing)"]);', 'lines = patworks.plot.spectra(d, ColorBy="Batch", Visible="off");',
                             'testCase.verifyTrue(any(string(lines.Graphics.Legend.String) == "(missing)"));'),
         "expect": {"missing": [5, 7], "missingGroup": "(missing)", "legendHas": "(missing)"}},
        {"name": "samples without a value are grey, not the lowest on the scale", "options": {"colorBy": "API"}, "change": {"y": {"rows": [3, 8]}},
         "source": fixes.pin("missingContinuousColorByIsGreyNotTheMinimum", "Y = d.Y; Y([3 8], 1) = NaN;", "testCase.verifyEqual(h.Graphics.Lines(3).Color(1:3), grey, AbsTol=1e-12);",
                             "testCase.verifyGreaterThan(norm(h.Graphics.Lines(3).Color(1:3) - viridis(1, :)), 0.1);", "testCase.verifyEqual(find(h.Data.ColorMissing), [3; 8]);"),
         "expect": {"missing": [3, 8], "grey": [3, 8]}},
        {"name": "... also where all the others are equal, which are then the lowest", "options": {"colorBy": constant},
         "source": audit.pin("missingValuesOfAConstantColorByAreGrey", "colorBy = repmat(2.5, d.NumSamples, 1);", "colorBy([4 22]) = NaN;", "testCase.verifyEqual(rgb(1:3), grey, AbsTol=1e-12);",
                             "testCase.verifyEqual(rgb(1:3), viridisMap(1, :), AbsTol=1e-12);", "testCase.verifyEqual(find(h.Data.ColorMissing), [4; 22]);"),
         "expect": {"missing": [4, 22], "grey": [4, 22], "lowest": [1]}},
        {"name": "the signal has no name where the data give none", "options": {},
         "source": fixes.pin("minorConsistencyFixes", 'testCase.verifyEqual(string(plain.Axes.YLabel.String), "Signal");'),
         "expect": {"yLabel": "Signal"}},
        {"name": "... and theirs where they do", "options": {}, "signal": "absorbance",
         "source": fixes.pin("minorConsistencyFixes", "Info=struct('Signal', \"absorbance\"));", 'testCase.verifyEqual(string(labelled.Axes.YLabel.String), "Absorbance");'),
         "expect": {"yLabel": "Absorbance"}},
    ]
    refused = {"axis": [1, 2, 3], "X": [[1] * 4] * 2, "error": "patworks:plotting:InvalidDimensions",
               "source": old.pin("rejectsInvalidComponentsAndDimensions", "testCase.verifyError(@() patworks.plotting.SpectraPlot( ...", "1:3,ones(2,4)),'patworks:plotting:InvalidDimensions');")}
    return {"data": data, "cases": cases, "refused": refused}


def new_limit(n, k, confidence=0.95):
    """The T2 limit of a new sample as the tests write it: with betaincinv, not with an F distribution."""
    x = betaincinv(k / 2, (n - k) / 2, confidence)
    return k * (n**2 - 1) / (n * (n - k)) * ((n - k) / k) * x / (1 - x)


def scores_cases(root):
    """What the tests state of patworks.plot.scores, ScoresPlot and addConfidenceEllipse. The data are those of spectra_cases."""
    api, fixes, audit, old = (Source(root, f"{name}.m") for name in ("PlotApiTest", "PlotApiReviewFixesTest", "AuditPlotFixesTest", "PlottingTest"))
    model = api.pin("function setup", "pipe = patworks.Pipeline({patworks.preprocessing.MeanCenter(), ...", "patworks.regression.PLS(NumComponents=2)});", 'testCase.Model = pipe.fit(testCase.Data.role("calibration"));')
    first, whitened = "scoresUseTheModelAndMarkTheLimit", "scoresOfAWhitenedPCAAreOnTheScaleOfTheLimit"
    limit = new_limit(20, 2)
    # The spectra of the whitened test are a formula, so all of it can be computed.
    t = np.arange(1.0, 21.0)
    X = np.column_stack([10 * np.sin(0.7 * t), 8 * np.cos(1.3 * t), 3 * np.sin(2.1 * t + 1), t / 4])
    X[6] += [40, 30, 0, 0]
    centred = X - X.mean(axis=0)
    T = centred @ np.linalg.svd(centred, full_matrices=False)[2][:2].T
    closed = (20**2 - 1) / 20 * ((1 - 0.95) ** (-2 / 18) - 1)
    outside = np.einsum("ij,ij->i", T @ np.linalg.inv(np.cov(T.T)), T) > closed
    if np.flatnonzero(outside).tolist() != [6]:
        sys.exit("the seventh sample alone should be outside, as the test asserts")
    return {
        "model": model,
        "limit": {
            "source": api.pin(first, "testCase.verifyEqual(height(h.Data), d.NumSamples);", "testCase.verifyEqual(h.Data.LV1, T(:, 1), AbsTol=1e-12);", 'testCase.verifyTrue(startsWith(string(h.Axes.XLabel.String), "LV1 ("));',
                              'testCase.verifyTrue(contains(string(h.Axes.XLabel.String), "% Y"));', "x = betaincinv(0.95, 1, (n - 2)/2);", "limit = 2*(n^2 - 1)/(n*(n - 2)) * ((n - 2)/2) * x/(1 - x);",
                              "testCase.verifyEqual(h.Info.T2Limit, limit, RelTol=1e-10);", "testCase.verifyEqual(h.Info.EllipseRadii(1), expected, RelTol=1e-10);", "testCase.verifyEqual(h.Info.NumOutside, nnz(h.Data.OutsideLimit));",
                              'testCase.verifyTrue(contains(string(h.Axes.Subtitle.String), "PLS  ·  2 LV  ·  MC"));'),
            "t2Limit": limit, "relTol": 1e-10, "scoreTol": 1e-12, "subtitleHas": "PLS  ·  2 LV  ·  MC", "xLabelStarts": "LV1 (", "xLabelHas": "% Y"},
        "calibration": {"source": api.pin("scoresWithoutDataShowCalibration", 'h = patworks.plot.scores(testCase.Model, Visible="off", Ellipse=false);', "testCase.verifyEqual(height(h.Data), 20);", "testCase.verifyEmpty(h.Graphics.Ellipse);"), "rows": 20},
        "pca": {"source": api.pin("pcaScoresReportExplainedVariance", "model = patworks.decomposition.PCA(NumComponents=3).fit(testCase.Data);", "Components=[1 3]", 'testCase.verifyEqual(string(h.Axes.YLabel.String), sprintf("PC3 (%.1f %%)", ratio(3)));'), "components": [1, 3]},
        "covariance": {"source": fixes.pin("scoresEllipseUsesTheScoreCovarianceAndFLimit", "S = cov(T);", "projected = transform(testCase.PLS2, testCase.Data) - mean(T, 1);", "outside = sum((projected / S) .* projected, 2) > limit;",
                                           "testCase.verifyEqual(h.Data.OutsideLimit, outside);", "testCase.verifyEqual(h.Info.Covariance, S, AbsTol=1e-12);"), "tol": 1e-12},
        "missing": {"source": fixes.pin("missingContinuousColorByIsGreyNotTheMinimum", "Y = d.Y; Y([3 8], 1) = NaN;", 'map = patworks.plot.scores(testCase.PLS2, d, ColorBy=values, Visible="off");', "testCase.verifyEqual(sum(drawn), d.NumSamples);"), "rows": [3, 8]},
        "single": {"source": fixes.pin("oneComponentModelsPlot", "one = fit(patworks.regression.PLS(NumComponents=1), cal);", "testCase.verifyEqual(h.Data.SampleIndex, (1:cal.NumSamples).');", "testCase.verifyEqual(h.Data.LV1, transform(one, cal), AbsTol=1e-12);",
                                       "x = betaincinv(0.95, 0.5, (n - 1)/2);", "limit = (n^2 - 1)/(n*(n - 1)) * (n - 1) * x/(1 - x);", "testCase.verifyEqual(h.Info.T2Limit, limit, RelTol=1e-10);"),
                   "t2Limit": new_limit(20, 1), "relTol": 1e-10},
        "whitened": {"source": audit.pin(whitened, "X = [10*sin(0.7*t), 8*cos(1.3*t), 3*sin(2.1*t + 1), t/4];", "X(7, :) = X(7, :) + [40 30 0 0];", "PCA(NumComponents=2, Whiten=true)", "t2Limit = (n^2 - 1)/n * ((1 - 0.95)^(-2/(n - 2)) - 1);",
                                         "testCase.assertEqual(find(expectedOutside), 7);", "testCase.verifyEqual(abs(h.Data.PC1), abs(T(:, 1)), AbsTol=1e-9);", "testCase.verifyEqual(h.Info.T2Limit, t2Limit, RelTol=1e-8);", "testCase.verifyEqual(h.Info.NumOutside, 1);"),
                     "X": X.tolist(), "absScores": np.abs(T).tolist(), "tol": 1e-9, "t2Limit": closed, "relTol": 1e-8, "outside": [7]},
        "ellipse": {"source": old.pin("ellipseMatchesKnownSampleCovariance", "ax,[-1 0 1 0],[0 -1 0 1],NStd=2,Alpha=0.4);", "testCase.verifyEqual(geometry.Center,[0 0]);", "testCase.verifyEqual(geometry.Covariance,eye(2)*2/3,AbsTol=1e-15);",
                                      "testCase.verifyEqual(geometry.Width,4*sqrt(2/3),AbsTol=1e-14);", "testCase.verifyEqual(geometry.Height,geometry.Width,AbsTol=1e-14);", "ax,[1 2],[3 4]),'patworks:plotting:InvalidEllipse');"),
                    "x": [-1, 0, 1, 0], "y": [0, -1, 0, 1], "numStd": 2, "center": [0, 0], "covariance": [[2 / 3, 0], [0, 2 / 3]], "width": 4 * np.sqrt(2 / 3), "tol": 1e-14, "tooFew": {"x": [1, 2], "y": [3, 4], "error": "patworks:plotting:InvalidEllipse"}},
        "components": {"source": old.pin("rejectsInvalidComponentsAndDimensions", "'patworks:plotting:InvalidComponents');"), "error": "patworks:plotting:InvalidComponents"},
        "variance": {"source": old.pin("scoresAndParityPlotsAnnotateVarianceAndModelSpecs", "ExplainedVariance=[0.584 0.193], ...", "ExplainedYVariance=[0.712 0.165]);", 'testCase.verifyEqual(string(sAx.XLabel.String),"LV1 (58.4% X, 71.2% Y)");',
                                       'testCase.verifyEqual(string(sAx.YLabel.String),"LV2 (19.3% X, 16.5% Y)");'), "x": [0.584, 0.193], "y": [0.712, 0.165], "labels": ["LV1 (58.4% X, 71.2% Y)", "LV2 (19.3% X, 16.5% Y)"]},
    }


def predicted_cases(root):
    """What the tests state of patworks.plot.predicted and of the numbers on its card. The data are those of spectra_cases."""
    api, fixes, audit, old = (Source(root, f"{name}.m") for name in ("PlotApiTest", "PlotApiReviewFixesTest", "AuditPlotFixesTest", "PlottingDiagnosticsTest"))
    three, never = "formatValueUsesThreeSignificantFigures", "formatValueNeverReturnsAMissingString"
    undefined = "predictedSaysNotAvailableForUndefinedStatistics"
    return {
        "roles": {"source": api.pin("predictedReportsRoleNamedMetrics", "h = patworks.plot.predicted(testCase.Model, cal, test, Visible=\"off\");", 'testCase.verifyEqual(h.Info.Metrics.Metric, ["RMSEC"; "RMSEP"]);',
                                    "sqrt(mean((yhat - test.Y).^2)), RelTol=1e-12);", "mean(yhat - test.Y), AbsTol=1e-12);", "std(residual), RelTol=1e-12);", "line(1), RelTol=1e-10);", "sqrt(sum((yhat - fitted).^2) / (numel(yhat) - 2)), RelTol=1e-10);",
                                    "testCase.verifyEqual(numel(splitlines(string(h.Graphics.Metrics.String))), 4);", "testCase.verifyEqual(height(h.Data), d.NumSamples);", "testCase.verifyEqual(h.Axes.XLim, h.Axes.YLim);",
                                    'testCase.verifyEqual(string(h.Axes.XLabel.String), "Reference API (mg)");', 'any(contains(card, "RMSEP")) && any(contains(card, "mg")));', 'any(contains(card, "SEP")) && any(contains(card, "Slope")) && any(contains(card, "Syx")));'),
                  "metric": ["RMSEC", "RMSEP"], "relTol": 1e-12, "slopeTol": 1e-10, "cardLines": 4, "rows": 30, "xLabel": "Reference API (mg)", "cardHas": ["RMSEP", "mg", "SEP", "Slope", "Syx"]},
        "card": {"source": api.pin("metricsCardIsTransparentAndOptional", "testCase.verifyEqual(numel(splitlines(string(compact.Graphics.Metrics.String))), 1);", "testCase.verifyEmpty(none.Graphics.Metrics);", "testCase.verifyEqual(height(none.Info.Metrics), 1);"), "lines": {"compact": 1, "none": 0}, "sets": 1},
        "given": {"source": api.pin("predictedAcceptsPrecomputedPredictions", "outOfFold = cal.Y + 0.1 * (-1).^(1:cal.NumSamples).';", 'Names=["calibration" "cross-validation"]', 'testCase.verifyEqual(h.Info.Metrics.Metric, ["RMSEC"; "RMSECV"]);', "testCase.verifyEqual(h.Info.Metrics.RMSE(2), 0.1, RelTol=1e-12);",
                                    'only = patworks.plot.predicted(outOfFold, cal, Names="cv", Visible="off");', 'testCase.verifyEqual(only.Info.Metrics.Metric, "RMSECV");', 'testCase.verifyFalse(startsWith(string(only.Axes.Subtitle.String), "  ·"));',
                                    "'patworks:plot:NoModel');", "patworks.plot.predicted(outOfFold(1:3), cal, Visible=\"off\"), ...", "'patworks:plot:Prediction');"),
                  "shift": 0.1, "rmse": 0.1, "relTol": 1e-12, "metric": ["RMSEC", "RMSECV"], "errors": {"two": "patworks:plot:NoModel", "short": "patworks:plot:Prediction"}},
        "unassayed": {"source": api.pin("predictedSkipsMissingReferences", "Y = d.Y; Y(1:3) = NaN;", "testCase.verifyEqual(height(h.Data), 7);", "testCase.verifyEqual(h.Info.Metrics.N, 7);"), "missing": 3, "rows": 7},
        "none": {"source": fixes.pin("minorConsistencyFixes", 'patworks.plot.predicted(NaN(10, 1), test, Visible="off"), ...', "'patworks:plot:NoReference');"), "error": "patworks:plot:NoReference"},
        "response": {"source": fixes.pin("fewerResponseColumnsThanResponseErrors", "'patworks:plot:ResponseMismatch');", "testCase.verifyEqual(h.Data.Reference, test.Y(:, 1));"), "error": "patworks:plot:ResponseMismatch"},
        "numbered": {"source": audit.pin("duplicateSetNamesAreNumbered", "reference1 = [1; 2; 3; 4; 5];", "reference2 = [2; 4; 6; 8];", "predicted1 = reference1 + [0.5; -0.5; 0.5; -0.5; 0.5];", "predicted2 = reference2 + [1; -1; 1; -1];",
                                         'testCase.verifyEqual(h.Info.Metrics.Set, ["test (1)"; "test (2)"]);', 'testCase.verifyEqual(h.Info.Metrics.Metric, ["RMSEP"; "RMSEP"]);', "testCase.verifyEqual(h.Info.Metrics.N, [5; 4]);", "testCase.verifyEqual(h.Info.Metrics.RMSE, [0.5; 1], AbsTol=1e-12);"),
                     "reference": [[1, 2, 3, 4, 5], [2, 4, 6, 8]], "residual": [[0.5, -0.5, 0.5, -0.5, 0.5], [1, -1, 1, -1]], "set": ["test (1)", "test (2)"], "metric": ["RMSEP", "RMSEP"], "n": [5, 4], "rmse": [0.5, 1], "absTol": 1e-12},
        "undefined": {"source": api.pin(undefined, "sets = {test.rows(1), test.rows(1:2), constant};", 'absent = {["SEP", "R2", "Slope", "Syx"], "Syx", ["Slope", "Syx"]};', '["RMSE", "Bias", "SEP", "R2"]};', "Y=5 * ones(test.NumSamples, 1)", 'testCase.verifySubstring(card, "Syx n/a");',
                                        'testCase.verifyFalse(contains(card, ["missing", "NaN", "n/a mg"]), ...', 'testCase.verifySubstring(card, "SEP n/a");', 'testCase.verifySubstring(card, "Slope n/a");', "testCase.verifyLessThan(alone.Axes.XLim(1), alone.Axes.XLim(2));"),
                      "constant": 5, "sets": ["one", "two", "constant"], "absent": [["SEP", "R2", "Slope", "Syx"], ["Syx"], ["Slope", "Syx"]], "present": [["RMSE", "Bias"], ["RMSE", "Bias", "SEP", "R2", "Slope"], ["RMSE", "Bias", "SEP", "R2"]], "never": ["missing", "NaN", "n/a mg"]},
        # Each is the bias of predictions that are off by so much; what is infinite, or not defined, comes of the predictions themselves.
        "numbers": {"source": [api.pin(three, 'formatValue(1.8434), "1.84");', 'formatValue(1834.2), "1834");', 'formatValue(-0.0312), char(8722) + "0.0312");'), api.pin(never, 'testCase.verifyEqual(notDefined, "n/a");', "formatValue(Inf), string(char(8734)));"),
                                   fixes.pin("minorConsistencyFixes", 'formatValue(999.7), "1000");', 'formatValue(0.9996), "0.9996");', 'formatValue(0.5), "0.5");')],
                    "values": [[1.8434, "1.84"], [1834.2, "1834"], [-0.0312, "\u22120.0312"], [999.7, "1000"], [0.9996, "0.9996"], [0.5, "0.5"]], "infinite": "\u221e", "notDefined": "n/a"},
        "range": {"source": old.pin("predictedRangeIncludesBothObservedAndPredictedExtremes", "[-1;1;2],[-3;0;5]);", "testCase.verifyEqual(data.IdealX,[-3;5]);"), "reference": [-1, 1, 2], "predicted": [-3, 0, 5], "extremes": [-3, 5]},
        "shape": {"source": old.pin("rejectsMismatchedPredictorPointsAndTooFewQuantiles", "[1;2;3],[1;2]),'patworks:plotting:ShapeMismatch');"), "reference": [1, 2, 3], "predicted": [1, 2]},
    }


def correlation_cases(root, spectra):
    """What the tests of patworks.plot.correlation state, for the made-up spectra of spectra_cases (those of PlotApiGroupATest have one band more)."""
    api, fixes = (Source(root, f"{name}.m") for name in ("PlotApiGroupATest", "PlotApiReviewFixesTest"))
    X, y = np.array(spectra["X"]), np.array(spectra["y"])
    r = lambda rows, j: float(np.corrcoef(X[rows, j], y[rows])[0, 1])
    every = slice(None)
    return {
        "pearson": {"source": api.pin("correlationMatchesPearson", "h = patworks.plot.correlation(d, Exclude=[1400 1490], Visible=\"off\");", "testCase.verifyEqual(h.Data.r, expected, AbsTol=1e-12);", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Wavelength (nm)");',
                                          'testCase.verifyEqual(string(h.Axes.YLabel.String), "Correlation r with API");', "testCase.verifyEqual(numel(h.Graphics.Excluded), 1);", "testCase.verifyEqual(h.Info.AxisAtMaxAbsR, d.Axis(at));"),
                    "exclude": [1400, 1490], "r": [r(every, j) for j in range(X.shape[1])], "absTol": 1e-12, "xLabel": "Wavelength (nm)", "yLabel": "Correlation r with API"},
        "missing": {"source": api.pin("correlationHandlesMissingReferencesAndFlatColumns", "X = d.X; X(:, 1) = 2;", "y = d.Y; y(1:2) = NaN;", "testCase.verifyTrue(isnan(h.Data.r(1)));", "testCase.verifyEqual(h.Info.N, d.NumSamples - 2);", "testCase.verifyEqual(h.Data.r(5), R(1, 2), AbsTol=1e-12);"),
                    "flat": 1, "without": [1, 2], "n": 28, "column": 5, "r": r(slice(2, None), 4), "absTol": 1e-12},
        "pairwise": {"source": fixes.pin("correlationIsPairwiseComplete", "X = d.X; X(6, 3) = NaN;", "testCase.verifyEqual(h.Info.N, d.NumSamples);", "testCase.verifyEqual(h.Data.r(10), R(1, 2), AbsTol=1e-10);", "testCase.verifyEqual(h.Data.r(3), R(1, 2), AbsTol=1e-10);", "testCase.verifyEqual(h.Data.N(3), d.NumSamples - 1);"),
                     "gap": [6, 3], "n": 30, "columns": {"10": r(every, 9), "3": r(np.arange(30) != 5, 2)}, "nOfGap": 29, "absTol": 1e-10},
    }


def loading_cases(root):
    """What the tests of plot.loadings, loadingsHeatmap, biplot, correlationLoadings and scree state."""
    api, views, old = (Source(root, f"{name}.m") for name in ("PlotApiGroupATest", "PlotLoadingViewsTest", "PlottingTest"))
    made = views.pin("function setup", "axis = linspace(1000, 1390, 40);", "bands = [exp(-((axis - 1100) / 40).^2); exp(-((axis - 1250) / 60).^2); ...", "exp(-((axis - 1330) / 30).^2)];", "concentrations = 0.2 + rand(stream, 30, 3);", "testCase.X = concentrations * bands + 0.01 * randn(stream, 30, 40);", "testCase.Y = concentrations(:, 1);", "testCase.PCA = fit(patworks.decomposition.PCA(NumComponents=4), testCase.X);")
    noise = np.random.default_rng(11)
    axis = np.linspace(1000, 1390, 40)
    bands = np.exp(-(((axis - np.array([[1100], [1250], [1330]])) / np.array([[40], [60], [30]])) ** 2))
    amounts = 0.2 + noise.random((30, 3))
    X = np.round(amounts @ bands + 0.01 * noise.standard_normal((30, 40)), 6)
    U, S, Vt = np.linalg.svd(X - X.mean(axis=0), full_matrices=False)
    scores = U * S
    norms = np.sqrt(np.sum((Vt[:2].T * np.sqrt(S[:2])) ** 2, axis=1))
    r = np.array([[np.corrcoef(X[:, j], scores[:, a])[0, 1] for a in (0, 2)] for j in range(40)])
    # Exactly two components, and one variable that is the first component.
    two = noise.random((25, 2)) @ noise.random((2, 12))
    B = noise.standard_normal((25, 5))
    B -= B.mean(axis=0)
    z = noise.standard_normal(25)
    z -= z.mean()
    z -= B @ np.linalg.lstsq(B, z, rcond=None)[0]
    z *= 100 * np.linalg.norm(B) / np.linalg.norm(z)
    biplot, correlation = "biplotReproducesTheRankTwoApproximation", "correlationLoadingsAreIndependentCorrelations"
    return {
        "data": {"source": made, "name": "bands", "axis": axis.tolist(), "axisName": "Wavenumber", "axisUnit": "cm-1", "responseName": "A", "y": amounts[:, 0].tolist(), "X": X.tolist()},
        "lines": {"source": api.pin("loadingsFollowTheAxisWithExplainedVariance", "testCase.verifyEqual(numel(h.Graphics.Lines), 3);", "testCase.verifyEqual(h.Graphics.Lines(2).XData, d.Axis);", 'sprintf("PC1 (%.1f %%)", ratio(1)));', 'testCase.verifyEqual(string(h.Axes.Title.String), "Loadings");', "'patworks:plot:NoWeights');", "testCase.verifyError(@() patworks.plot.loadings(model, Components=4, Visible=\"off\"), ...", "'patworks:plot:Components');"),
                  "numComponents": 3, "lines": 3, "title": "Loadings", "noWeights": "patworks:plot:NoWeights", "beyond": 4, "components": "patworks:plot:Components", "absTol": 1e-12},
        "weights": {"source": api.pin("plsWeightsWithoutDataUseVariableIndex", "testCase.verifyEqual(h.Data.Values, pls.XWeights(:, 2).', AbsTol=1e-12);", 'testCase.verifyEqual(string(h.Axes.YLabel.String), "Weight (preprocessed space)");', "testCase.verifyEmpty(h.Graphics.Legend);"), "component": 2, "absTol": 1e-12},
        "scree": {"source": [api.pin("screeShowsXAndYForPLS", "testCase.verifyEqual(h.Info.ExplainedX, x, AbsTol=1e-10);", "testCase.verifyEqual(h.Info.CumulativeY, cumsum(y), AbsTol=1e-10);", 'testCase.verifyEqual(h.Data.Block, ["X"; "X"; "Y"; "Y"]);', "testCase.verifyEqual(numel(h.Graphics.Bars), 2);", "testCase.verifyEqual(numel(h.Graphics.Legend.String), 4);", 'testCase.verifyEqual(string(h.Axes.YLabel.String), "Explained variance (%)");'),
                             api.pin("screeForPCA", "testCase.verifyEqual(height(h.Data), 4);", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Principal component (PC)");')],
                  "blocks": ["X", "X", "Y", "Y"], "bars": 2, "legend": 4, "yLabel": "Explained variance (%)", "xLabel": "Principal component (PC)", "absTol": 1e-10},
        "biplot": {"source": [views.pin(biplot, "approximation = U(:, 1:2) * S(1:2, 1:2) * V(:, 1:2).';", "alphas = struct('symmetric', 0.5, 'scores', 1, 'loadings', 0);", "testCase.verifyEqual(h.Info.Scores * h.Info.Loadings.', approximation, AbsTol=1e-10);", "testCase.verifyEqual(h.Info.SingularValues, diag(S(1:2, 1:2)).', RelTol=1e-10);", "testCase.verifyEqual(h.Info.Scores, testCase.PCA.XScores(:, 1:2), AbsTol=1e-12);", "testCase.verifyEqual(sqrt(sum(h.Info.Scores.^2, 1)), [1 1], AbsTol=1e-12);"),
                              views.pin("biplotOfDataMatchesTheCalibrationScores", "testCase.verifyEqual(projected.Info.Scores, stored.Info.Scores, AbsTol=1e-10);", 'testCase.verifyEqual(projected.Data.Label(n+1), "1000");')],
                   "alphas": {"symmetric": 0.5, "scores": 1, "loadings": 0}, "approximation": ((scores[:, :2]) @ Vt[:2]).tolist(), "singularValues": S[:2].tolist(), "absTol": 1e-10, "firstLabel": "1000"},
        "largest": {"source": views.pin("maxVariablesKeepsTheLargestLoadings", "[~, order] = sort(expectedNorms, 'descend');", "testCase.verifyEqual(h.Info.Selected, sort(order(1:5)));", "testCase.verifyEqual(numel(h.Graphics.Variables.UData), 5);", "h.Info.LoadingDisplayFactor * h.Info.Loadings(h.Info.Selected, 1), AbsTol=1e-12);", "testCase.verifyFalse(every.Info.Arrows);", "testCase.verifyEqual(numel(every.Graphics.Variables.XData), 40);", "'patworks:plot:MaxVariables');"),
                    "count": 5, "selected": sorted((np.argsort(-norms, kind="stable")[:5]).tolist()), "every": 40, "error": "patworks:plot:MaxVariables", "absTol": 1e-12},
        "pls": {"source": views.pin("biplotTakesPlsAndPlsdaXScoresAndLoadings", "h = patworks.plot.biplot(pls, Components=[1 3], Visible=\"off\");", "pls.XScores(:, [1 3]) * pls.XLoadings(:, [1 3]).', AbsTol=1e-10);", 'testCase.verifyTrue(startsWith(string(h.Axes.XLabel.String), "LV1"));', "testCase.verifyEqual(numel(g.Graphics.Legend.String), 4);"), "components": [1, 3], "legend": 4, "absTol": 1e-10},
        "correlationLoadings": {"source": views.pin(correlation, "h = patworks.plot.correlationLoadings(testCase.PCA, testCase.X, Components=[1 3], ...", "testCase.verifyEqual(h.Data.Correlations, expected, AbsTol=1e-12);", "testCase.verifyEqual(h.Data.ExplainedFraction, sum(expected.^2, 2), AbsTol=1e-12);", "testCase.verifyEqual(h.Info.NumOuter, nnz(sum(expected.^2, 2) >= 0.5));", "testCase.verifyEqual(h.Axes.XLim, [-1.05 1.05]);", "testCase.verifyEqual(h.Graphics.Colorbar.Limits, [0 1]);", "testCase.verifyEqual(nnz(labelled), min(20, h.Info.NumOuter));"),
                                "components": [1, 3], "r": r.tolist(), "numOuter": int(np.sum(np.sum(r**2, axis=1) >= 0.5)), "limits": [-1.05, 1.05], "named": 20, "absTol": 1e-12},
        "inTheScores": {"source": views.pin("variablesInTheScoreSpaceLieOnTheOuterCircle", "testCase.verifyEqual(h.Data.ExplainedFraction, ones(12, 1), AbsTol=1e-10);", "testCase.verifyEqual(abs(g.Data.Correlations(1, :)), [1 0], AbsTol=1e-10);"), "two": two.tolist(), "first": np.column_stack([z, B]).tolist(), "absTol": 1e-10},
        "responses": {"source": views.pin("correlationLoadingsShowResponsesAndLabels", "testCase.verifyEqual(h.Info.ResponseCorrelations, expected(1, [2 4]), AbsTol=1e-12);", 'testCase.verifyEqual(h.Info.ResponseNames, "A");', "testCase.verifyEqual(find(h.Data.Highlighted).', [5 10]);", "testCase.verifyEmpty(hidden.Info.ResponseCorrelations);", "'patworks:plot:Highlight');", 'testCase.verifyTrue(all(startsWith(c.Info.ResponseNames, "Class ")));'),
                      "highlighted": [5, 10], "names": ["A"], "error": "patworks:plot:Highlight", "absTol": 1e-12},
        "heatmap": {"source": [views.pin("heatmapDrawsTheLoadingMatrix", "testCase.verifyEqual(h.Graphics.Image.CData, P.', AbsTol=1e-14);", "testCase.verifyEqual(h.Info.ColorLimits, [-m m], AbsTol=1e-14);", 'testCase.verifyEqual(string(h.Axes.YDir), "reverse");', 'testCase.verifyEqual(string(h.Graphics.Colorbar.Label.String), "Loading");', "normalized = patworks.plot.loadingsHeatmap(model, Components=[2 4], ...", "testCase.verifyEqual(max(abs(normalized.Info.Matrix), [], 2), [1; 1], AbsTol=1e-14);", "testCase.verifyEqual(normalized.Data.Scale, max(abs(P(:, [2 4])), [], 1).', AbsTol=1e-14);", "'patworks:plot:NoWeights');"),
                               views.pin("heatmapShowsAtMostTenComponentsByDefault", "testCase.verifyEqual(h.Info.Components, 1:10);")],
                    "label": "Loading", "normalized": [2, 4], "noWeights": "patworks:plot:NoWeights", "of": 12, "most": 10, "absTol": 1e-14},
        "pipeline": {"source": views.pin("pipelineMatchesTheBareModelOnPreprocessedData", "testCase.verifyEqual(viaPipe.Data.Correlations, viaBare.Data.Correlations, AbsTol=1e-12);", "testCase.verifyEqual(b1.Info.Scores, b2.Info.Scores, AbsTol=1e-12);", "testCase.verifyEqual(m1.Info.Matrix, m2.Info.Matrix, AbsTol=1e-14);", "testCase.verifyEqual(m1.Info.Axis, testCase.Cal.Axis);"), "absTol": 1e-12},
        "errors": {"source": [views.pin("errorsAreClear", "'patworks:plot:NotFitted');", "testCase.verifyError(@() patworks.plot.biplot(testCase.PCA, Components=[1 5], ...", "testCase.verifyError(@() patworks.plot.biplot(testCase.PCA, Components=[2 2], ...", "testCase.verifyError(@() patworks.plot.loadingsHeatmap(testCase.PCA, Components=7, ...", "testCase.verifyError(@() patworks.plot.biplot(one, Visible=\"off\"), ...", "'patworks:plot:VariableLabels');"),
                              old.pin("rejectsInvalidComponentsAndDimensions", "ones(4,2),Components=3),'patworks:plotting:InvalidComponents');")],
                   "notFitted": "patworks:plot:NotFitted", "components": "patworks:plot:Components", "variableLabels": "patworks:plot:VariableLabels"},
    }


def uses_cases(root, spectra):
    """What the tests of plot.coefficients, importance, contributions, stability, regions and bootstrap state, for the made-up spectra of spectra_cases: mean-centred PLS with two components on the 20 calibration samples, by a NIPALS written here."""
    a, b, c, d, pipe, fixes, audit, old = (Source(root, f"{name}.m") for name in ("PlotApiGroupATest", "PlotApiGroupBTest", "PlotApiGroupCTest", "PlotApiGroupDTest", "PlotApiPipelineTest", "PlotApiReviewFixesTest", "AuditPlotFixesTest", "PlottingTest"))
    X, y, axis = np.array(spectra["X"]), np.array(spectra["y"]), np.array(spectra["axis"])
    calibration = np.array(spectra["roles"]) == "calibration"
    mean, level = X[calibration].mean(axis=0), y[calibration].mean()
    Xc = X[calibration] - mean
    E, f = Xc.copy(), y[calibration] - level
    W, T, P, q = [], [], [], []
    for _ in range(2):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        p = E.T @ t / (t @ t)
        W.append(w), T.append(t), P.append(p), q.append(f @ t / (t @ t))
        E, f = E - np.outer(t, p), f - q[-1] * t
    W, T, P, q = np.array(W).T, np.array(T).T, np.array(P).T, np.array(q)
    turn = W @ np.linalg.inv(P.T @ W)
    B = turn @ q
    ss = np.sum(T**2, axis=0) * q**2
    vip = np.sqrt(len(axis) * np.sum(W**2 * ss, axis=1) / np.sum(ss))
    t = Xc @ B / np.linalg.norm(B)
    explained = np.outer(t, Xc.T @ t / (t @ t))
    ratio = np.sum(explained**2, axis=0) / np.sum((Xc - explained) ** 2, axis=0)
    # Test sample S25 with a band that the model has never seen.
    spiked = X.copy()
    spiked[24] += 2 * np.exp(-(((axis - 1100) / 20) ** 2))
    scores = (spiked - mean) @ turn
    residual = spiked - mean - scores @ P.T
    spread = np.var(T, axis=0, ddof=1)
    return {
        "coefficients": {"source": [a.pin("coefficientsAreInThePreprocessedSpace", "testCase.verifyEqual(h.Data.Coefficient, double(pls.Coef(1, :)).', AbsTol=1e-12);", "testCase.verifyEqual(h.Data.Axis, d.Axis.');", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Wavelength (nm)");', 'testCase.verifyTrue(contains(string(h.Axes.YLabel.String), "preprocessed space"));', 'testCase.verifyTrue(contains(string(h.Axes.YLabel.String), "API"));', "testCase.verifyEqual(h.Graphics.ZeroLine.Value, 0);", "'patworks:plot:Response');"),
                                    pipe.pin("pipelineAndCoefficientsTakeTheResponseByName", 'Response="API", Visible="off");', "testCase.verifyEqual(coefficientsByName.Data, coefficientsByIndex.Data);", "'patworks:plot:Response');")],
                         "components": 2, "values": B.tolist(), "intercept": float(level - mean @ B), "absTol": 1e-12, "xLabel": "Wavelength (nm)", "response": "API", "other": "Moisture", "error": "patworks:plot:Response"},
        "importance": {"source": [a.pin("vipMatchesTheTextbookFormula", "vip = sqrt(p * sum((W ./ vecnorm(W)).^2 .* ss, 2) / sum(ss));", "testCase.verifyEqual(h.Data.Value, vip, RelTol=1e-10);", "testCase.verifyEqual(sum(h.Data.Value.^2), p, RelTol=1e-10);", "testCase.verifyEqual(h.Info.NumAbove, nnz(vip > 1));", "testCase.verifyEqual(h.Graphics.Threshold.Value, 1);"),
                                  a.pin("selectivityRatioNeedsTheCalibrationData", "sr = sum(Xtp.^2, 1) ./ sum((Xp - Xtp).^2, 1);", "testCase.verifyEqual(h.Data.Value, sr.', RelTol=1e-6);", "testCase.verifyEmpty(h.Graphics.Threshold);")],
                       "vip": vip.tolist(), "vipRelTol": 1e-10, "numAbove": int(np.sum(vip > 1)), "threshold": 1, "sr": ratio.tolist(), "srRelTol": 1e-6},
        "contributions": {"source": [b.pin("function setup", "spiked(25, :) = spiked(25, :) + 2*exp(-((axis - 1100)/20).^2);"),
                                     b.pin("contributionsExplainTheOutlier", "testCase.verifyEqual(h.Info.Row, 25);", "testCase.verifyEqual(sum(h.Data.Contribution), q(25), RelTol=1e-10);", "testCase.verifyEqual(h.Data.Contribution, h.Data.Amplitude.^2, AbsTol=1e-12);", "testCase.verifyEqual(h.Data.CalibrationMean, mean(residual.^2, 1).', AbsTol=1e-12);", "20 * mean(h.Data.CalibrationMean(spike)));", "testCase.verifyNumElements(h.Info.Top5, 5);",
                                           'testCase.verifyEqual(string(h.Graphics.Legend.String), ["Sample S25" "Calibration mean"]);', "testCase.verifyEqual(sum(byRow.Data.Contribution), t2(25), RelTol=1e-8);", "d.rows([1 1 2]), \"S1\", Visible=\"off\"), 'patworks:plot:Sample');", "testCase.verifyError(@() patworks.plot.contributions(testCase.Model, d, \"nope\", ..."),
                                     fixes.pin("contributionsNeverGuessBetweenRowAndSampleID", "numbered = plain.rows(2:2:40);", "'patworks:plot:AmbiguousSample');", "testCase.verifyEqual(byRow.Info.Row, 4);", "testCase.verifyEqual(byID.Info.Row, 20);", "testCase.verifyEqual(onlyRow.Info.Row, 3);")],
                          "sample": "S25", "row": 25, "band": [1100, 20, 2], "q": float(np.sum(residual[24] ** 2)), "contributions": (residual[24] ** 2).tolist(), "amplitude": residual[24].tolist(), "average": np.mean(residual[calibration] ** 2, axis=0).tolist(), "t2": float(np.sum(scores[24] ** 2 / spread)),
                          "relTol": 1e-10, "absTol": 1e-12, "t2RelTol": 1e-8, "times": 20, "numbered": {"every": 2, "ambiguous": 4, "id": [40, 20], "row": 3}, "errors": {"sample": "patworks:plot:Sample", "ambiguous": "patworks:plot:AmbiguousSample"}},
        "stability": {"source": [d.pin("stabilityFromASelectionStabilityResult", "selector = @(X, y, ~) covariance(X, y) >= max(covariance(X, y)) / 2;", "NumResamples=10, Seed=8, Metadata=d.metadata(), NJobs=1);", "testCase.verifyEqual(h.Data.Frequency, result.SelectionFrequency(:), AbsTol=1e-12);", "testCase.verifyEqual(h.Info.Threshold, result.Threshold);", "testCase.verifyEqual(h.Info.StableIndices, result.StableIndices(:).');", "testCase.verifyEqual(h.Info.NumResamples, result.SuccessfulResamples);", "testCase.verifyNotEmpty(h.Graphics.Spectrum);", "testCase.verifyEqual(h.Axes.YLim, [0 1.05]);"),
                                 d.pin("stabilityFromAFrequencyVector", "frequency = [0 0.1 0.6 0.9 1 0.4];", "testCase.verifyEmpty(h.Graphics.Threshold);", "limited = patworks.plot.stability(frequency, Threshold=0.5, Visible=\"off\");", "testCase.verifyEqual(limited.Info.StableIndices, [3 4 5]);", "patworks.plot.stability([0.2 1.4], Visible=\"off\"), ...", "'patworks:plot:StabilityResult');")],
                      "resamples": 10, "seed": 8, "limits": [0, 1.05], "frequency": [0, 0.1, 0.6, 0.9, 1, 0.4], "threshold": 0.5, "stable": [3, 4, 5], "beyond": [0.2, 1.4], "error": "patworks:plot:StabilityResult"},
        "regions": {"source": [c.pin("regionsFromAFittedSelector", "IndexSelector(Features=[1:5, 20:24, 50]).fit(d.X);", "testCase.verifyEqual(h.Data.FirstIndex, [1; 20; 50]);", "testCase.verifyEqual(h.Data.LastIndex, [5; 24; 50]);", "testCase.verifyEqual(h.Data.Low, [1000; 1190; 1490]);", "testCase.verifyEqual(h.Data.High, [1040; 1230; 1490]);", "testCase.verifyEqual(h.Data.NumVariables, [5; 5; 1]);", "testCase.verifyEqual(h.Info.MeanSpectrum, mean(d.X, 1), AbsTol=1e-12);", "testCase.verifyEqual(h.Graphics.Regions(1).Value, [1000 1045], AbsTol=1e-12);", "testCase.verifyEqual(h.Graphics.Regions(3).Value, [1485 1490], AbsTol=1e-12);"),
                               c.pin("regionsComposePipelineSelectorsAndMasks", "pipe = patworks.Pipeline({patworks.preprocessing.IndexSelector(Features=11:40), ...", "patworks.preprocessing.IndexSelector(Features=1:10)}).fit(d);", "testCase.verifyEqual(find(h.Info.SupportMask), 11:20);", "mask = false(1, 50); mask([3 4 30]) = true;", "testCase.verifyEqual(height(fromMask.Data), 2);", "'patworks:plot:SupportSize');", "'patworks:plot:NoSelection');"),
                               c.pin("regionsReadIntervalSearchResults", "mask = false(1, 50); mask(21:30) = true;", "'BestScore', 0.5, 'Scoring', \"rmse\");", 'testCase.verifyTrue(any(contains(card, "RMSECV 0.5 mg")));', 'testCase.verifyTrue(any(contains(card, "2 LV")));', "search = patworks.modelSelection.intervalPLSSearch(cal.X, cal.Y, Width=10, ...", "testCase.verifyEqual(fromSearch.Info.NumSelected, numel(search.SelectedIndices));"),
                               old.pin("excludedIntervalsHandleDecreasingCoordinates", "[10 8 6 4 2],[1 2 3 2 1],[true false false true false]);", "testCase.verifyEqual(obj.getData().ExcludedRegions,[6 8;2 2]);")],
                    "features": [*range(1, 6), *range(20, 25), 50], "first": [1, 20, 50], "last": [5, 24, 50], "low": [1000, 1190, 1490], "high": [1040, 1230, 1490], "count": [5, 5, 1], "shaded": [[1000, 1045], [1185, 1235], [1485, 1490]], "mean": X.mean(axis=0).tolist(), "absTol": 1e-12,
                    "pipeline": {"steps": [[11, 40], [1, 10]], "selected": [11, 20]}, "mask": [3, 4, 30], "size": "patworks:plot:SupportSize", "none": "patworks:plot:NoSelection",
                    "search": {"from": 21, "to": 30, "components": 2, "score": 0.5, "card": "RMSECV 0.5 mg", "width": 10, "most": 2},
                    "falling": {"axis": [10, 8, 6, 4, 2], "spectrum": [1, 2, 3, 2, 1], "support": [True, False, False, True, False], "leftOut": [[6, 8], [2, 2]]}},
        "bootstrap": {"source": [c.pin("bootstrapDrawsPointwiseAndSimultaneousBands", 'Method="percentile", Seed=1, NJobs=1, ...', 'testCase.verifyEqual(h.Info.Quantity, "VIP");', "testCase.verifyEqual(h.Data.Lower, result.VIP.Lower(:, 1), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.SimultaneousUpper, result.VIP.SimultaneousUpper(:, 1), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.Significant, result.VIP.Lower(:, 1) > 1);", "testCase.verifyEqual(h.Graphics.Reference.Value, 1);", "testCase.verifyEqual(numel(h.Graphics.Legend.String), 4);",
                                       "testCase.verifyEmpty(coefficients.Graphics.Pointwise);", "block.SimultaneousLower(:, 1) > 0 | block.SimultaneousUpper(:, 1) < 0);", "'patworks:plot:BootstrapResult');"),
                                 audit.pin("bootstrapIntervalsExcludingZeroAreMarked", "original = [0.5; -0.4; 0.1; 0.0; 0.3; -0.2];", "halfWidth = [0.2; 0.1; 0.3; 0.1; 0.35; 0.5];", "testCase.verifyEqual(points.XData, [1 2]);", "testCase.verifyEqual(points.YData, [0.5 -0.4], AbsTol=1e-12);", "testCase.verifyEmpty(byScore.Markers{1});")],
                      "components": 2, "bootstraps": 50, "seed": 1, "error": "patworks:plot:BootstrapResult", "original": [0.5, -0.4, 0.1, 0.0, 0.3, -0.2], "halfWidth": [0.2, 0.1, 0.3, 0.1, 0.35, 0.5], "marked": [[1, 0.5], [2, -0.4]]},
    }


def plans_cases(root, spectra):
    """What the tests of plot.splits, cvSchemes, cvCurve, candidates, searchPath, tuning, screening, pipeline and preprocessing state, with plotting.plotCVSplits and plotPLSComponentSelection. Rows, options and models are counted from 1, as they stand there."""
    a, c, d, pipe, old, audit, plotting, plan = (Source(root, f"{name}.m") for name in ("PlotApiGroupATest", "PlotApiGroupCTest", "PlotApiGroupDTest", "PlotApiPipelineTest", "CVSplitPlotTest", "AuditPlotFixesTest", "PlottingTest", "ScreeningPlanTest"))
    calibration = np.array(spectra["roles"]) == "calibration"
    X = np.array(spectra["X"])[calibration]
    snv = (X - X.mean(axis=1, keepdims=True)) / X.std(axis=1, keepdims=True)
    return {
        "splits": {"source": [old.pin("explicitRolesPreserveRowOrderAndUnusedSamples", "s(1) = struct('TrainIndices',[1 4],'TestIndices',3);", "s(2) = struct('TrainIndices',[2 3],'TestIndices',[1 6]);", 'groups = ["A" "A" "B" "B" "C" "C" "D"];', "expected = uint8([1 0 2 1 0 0 0;2 1 1 0 0 2 0]);", "testCase.verifyEqual(v.TestCounts,[1;0;1;0;0;1;0]);", "testCase.verifyEqual(v.SplitSummary.SharedGroups,[1;1]);", "testCase.verifyEqual(v.SplitSummary.UnusedCount,[4;3]);"),
                              old.pin("savedGroupedRepeatsShowFoldIdentities", "testCase.verifyEqual(v.SplitSummary.Repeat,[1;1;1;2;2;2]);", "testCase.verifyEqual(v.SplitSummary.SharedGroups,zeros(6,1));", '["R1 / F3";"R2 / F1"]'),
                              old.pin("nestedInnerUsesOriginalRowsAndShowsOuterTestAsUnused", "s = struct('TrainIndices',{[3 5],[5 7]},'TestIndices',{7,3});", "'OuterSplits',struct('TrainIndices',[3 5 7],'TestIndices',[1 2]));", "testCase.verifyEqual(v.RoleCodes,uint8([0 0 1 0 1 0 2 0;0 0 2 0 1 0 1 0]));", "testCase.verifyEqual(v.TestCounts,[0;0;1;0;0;0;1;0]);"),
                              old.pin("timeSplitGapsAndUnusedTailAreVisible", 's = patworks.modelSelection.makeSplits(13,Method="time",NumFolds=3, ...', "InitialTrainSize=3,Gap=1,TestSize=2);", "testCase.verifyEqual(v.RoleCodes(1,:),uint8([1 1 1 0 2 2 0 0 0 0 0 0 0]));", "testCase.verifyEqual(v.TestCounts,[zeros(4,1);ones(6,1);zeros(3,1)]);"),
                              old.pin("legacyFoldIdsCanReconstructComplementMembership", "legacy = struct('TestCounts',ones(4,1),'FoldIDs',[4;5;4;5]);", "testCase.verifyEqual(v.RoleCodes,uint8([2 1 2 1;1 2 1 2]));"),
                              old.pin("largePlanShowsOriginalSplitNumbersAtBothEnds", "n = 113;", "testCase.verifySize(v.RoleCodes,[80 n]);", "testCase.verifyEqual(v.SplitIndices([1 end]),[1 n]);"),
                              a.pin("splitsShowFoldMembership", "testCase.verifyEqual(h.Info.RoleCodes, expected);", "testCase.verifyEqual(h.Data.TestCount, ones(d.NumSamples, 1));", '["Training" "Test"]'),
                              a.pin("splitsGroupByBatchAndReadResults", "testCase.verifyTrue(issorted(h.Data.Group));", "testCase.verifyEqual(numel(h.Graphics.Separators), 2);", "testCase.verifyEqual(h.Info.SplitSummary.SharedGroups, zeros(3, 1));", "testCase.verifyEqual(h.Info.RoleCodes, expected(:, h.Data.RowNumber));")],
                   "explicit": {"splits": [[[1, 4], [3]], [[2, 3], [1, 6]]], "groups": list("AABBCCD"), "ids": ["S7", "S4", "S9", "S3", "S2", "S1", "S8"], "roles": [1, 0, 2, 1, 0, 0, 0, 2, 1, 1, 0, 0, 2, 0], "tested": [1, 0, 1, 0, 0, 1, 0], "shared": [1, 1], "unused": [4, 3]},
                   "repeated": {"samples": 12, "each": 2, "folds": 3, "repeats": 2, "seed": 24, "names": ["R1 / F3", "R2 / F1"]},
                   "inner": {"samples": 8, "outer": [[3, 5, 7], [1, 2]], "splits": [[[3, 5], [7]], [[5, 7], [3]]], "roles": [0, 0, 1, 0, 1, 0, 2, 0, 0, 0, 2, 0, 1, 0, 1, 0], "tested": [0, 0, 1, 0, 0, 0, 1, 0]},
                   "time": {"samples": 13, "options": {"method": "time", "numFolds": 3, "initialTrainSize": 3, "gap": 1, "testSize": 2}, "first": [1, 1, 1, 0, 2, 2, 0, 0, 0, 0, 0, 0, 0], "tested": [0] * 4 + [1] * 6 + [0] * 3},
                   "foldIds": {"ids": [4, 5, 4, 5], "roles": [2, 1, 2, 1, 1, 2, 1, 2]}, "large": {"samples": 113, "drawn": 80}},
        "schemes": {"source": [d.pin("cvSchemesGeneratesAndComparesDesigns", 'designs = ["venetian" "contiguous" "random" "group"];', "testCase.verifyEqual(h.Info.NumSplits, [3; 3; 3; 3]);", "testCase.verifyEqual(h.Info.Coverage, ones(4, 1));", "testCase.verifyEqual(h.Info.FoldCodes(s, :), fold(h.Info.Order));", "testCase.verifyEqual(h.Info.SharedGroups(4), 0);", "testCase.verifyGreaterThan(h.Info.SharedGroups(1), 0);"),
                               d.pin("cvSchemesTakesSplitArraysAndMarksUntested", "testCase.verifyEqual(h.Info.Coverage, [numel(holdout.TestIndices) / n; 1]);", "'patworks:plot:Groups');", "'patworks:plot:Schemes');")],
                    "methods": ["venetian", "contiguous", "random", "group"], "folds": 3, "seed": 9, "each": 3, "samples": 20, "testFraction": 0.25},
        "curve": {"source": [a.pin("cvCurveMarksTheChosenComponentCount", "testCase.verifyEqual(h.Info.Chosen, search.BestNumComponents);", "testCase.verifyEqual(h.Info.RMSECV, search.Results.SelectionScore.', AbsTol=1e-12);", "testCase.verifyEqual(h.Info.RMSEC, rmsec, RelTol=1e-9);", '["RMSEC" "RMSECV"]', '"RMSE (mg)"'),
                             a.pin("cvCurveWithoutDataShowsOnlyCrossValidation", "testCase.verifyTrue(all(isnan(h.Info.RMSEC)));", "'patworks:plot:Search');"),
                             audit.pin("cvCurveMarksTheMaximumOfAMaximisedScore", "[0.60; 0.70; 0.65; 0.55; 0.90; 0.80]", "testCase.verifyEqual(h.Info.Chosen, 2);", "testCase.verifyEqual(h.Info.ChosenScore, 0.70);", "testCase.verifyEqual(lowest.Info.Chosen, 1);", "testCase.verifyEqual(lowest.Info.ChosenScore, 0.60);")],
                  "relTol": 1e-9, "scores": [0.60, 0.70, 0.65, 0.55, 0.90, 0.80], "highest": [2, 0.70], "lowest": [1, 0.60]},
        "candidates": {"source": [d.pin("candidatesFromAComponentPathSearch", "testCase.verifyEqual(h.Info.BestScores, best, AbsTol=1e-12);", "testCase.verifyEqual(h.Info.Ranking, ranking);", "testCase.verifyEqual(h.Info.Shown, ranking(1:2));", '"best 2 of 3 candidates shown"', '"RMSECV (mg), lower is better"', "testCase.verifyEmpty(h.Graphics.Tolerance);"),
                                  d.pin("candidatesMarkTheToleranceRule", "testCase.verifyEqual(h.Graphics.Tolerance.Value, search.OptimalScore + 0.5, AbsTol=1e-12);"),
                                  d.pin("candidatesFromGridSearchWithCompare", "testCase.verifyEqual(h.Info.MaxAbsDifference, gap, AbsTol=1e-12);", "'patworks:plot:ComponentParameter');"),
                                  plotting.pin("loadingsAndComponentSelectionAvoidOccupiedCorners", "[10;6.2;4.8;4.5;4.35;4.28;4.38;4.50]", "'Direction',\"minimize\",'ScoreTolerance',0.15,'Aggregation',\"pooled\");")],
                       "tolerance": 0.5, "elbow": {"scores": [10, 6.2, 4.8, 4.5, 4.35, 4.28, 4.38, 4.5], "best": 5, "optimal": 6, "tolerance": 0.15}},
        "path": {"source": [pipe.pin("function searchPathOnAScreeningResult", 'testCase.verifyEqual(h.Data.Option, ["none"; "SNV"; "MC"; "Autoscale"; "1 LV"; "2 LV"]);', "testCase.verifyEqual(h.Info.ChosenPath, [2 1 2]);", "testCase.verifyEqual(h.Data.OnChosenPath, logical([0; 1; 1; 0; 0; 1]));", "testCase.verifyEqual(h.Info.NumPaths, 3);", "testCase.verifyEqual(other.Info.ChosenPath, [1 1 1]);", "'patworks:plot:Chosen');", "'patworks:plot:SearchResult');"),
                            pipe.pin("function result = screenStub", "choiceMatrix = [1 1; 1 2; 2 1; 2 2];", "rmsecv = [0.60; 0.50; 0.55; 0.45; 0.40; 0.30; 0.42; NaN];"),
                            pipe.pin("searchPathCollapsesLongColumns", "[0.5; 0.4; 0.3; 0.35; 0.6]", "testCase.verifyEqual(stage1.OptionIndex(1:2), [3; 4]);", 'testCase.verifyEqual(stage1.Option(3), "+3 more");', "testCase.verifyEqual(stage1.BestScore(3), 0.4, AbsTol=1e-12);", "testCase.verifyEqual(shown(1:2), [3; 5]);"),
                            pipe.pin("searchPathOnAGridSearch", 'testCase.verifyEqual(h.Info.StageNames, ["Name", "Latent variables"]);'),
                            plan.pin("namedScreenAddsStageColumnsAndMatchesCrossValidate", 'testCase.verifyEqual(h.Info.StageNames, ["Smoothing", "Scatter", "Scaling", "Latent variables"]);')],
                 "rmsecv": [0.60, 0.50, 0.55, 0.45, 0.40, 0.30, 0.42, None], "choices": [[1, 1], [1, 2], [2, 1], [2, 2]], "options": ["none", "SNV", "MC", "Autoscale", "1 LV", "2 LV"], "path": [2, 1, 2], "on": [False, True, True, False, False, True],
                 "long": {"rmsecv": [0.5, 0.4, 0.3, 0.35, 0.6], "best": 4, "shown": [3, 4], "more": "+3 more", "moreScore": 0.4, "other": 5, "othersShown": [3, 5]}},
        "tuning": {"source": [d.pin("tuningOneParameterLine", "struct('NumComponents', {4, 1, 3, 2})", 'testCase.verifyEqual(h.Info.Layout, "line");', "testCase.verifyEqual(h.Info.BestFoldSD, std(result.BestCV.FoldScores), AbsTol=1e-12);", '"RMSECV (mg), lower is better"'),
                              d.pin("tuningSvmHeatmapOnLogAxes", "testCase.verifyEqual(h.Info.LogScale, [true true]);", "testCase.verifyEqual(h.Axes.XLim, [10^-1.5 10^2.5], RelTol=1e-12);"),
                              d.pin("tuningSummarisesTheOtherParameters", 'testCase.verifyEqual(h.Info.Summarised, "Window");', "testCase.verifyEqual(height(h.Data), 6);"),
                              d.pin("tuningRandomSearchScatter", '"random search"'), d.pin("tuningRejectsUnknownInput", "'patworks:plot:Search');", "'patworks:plot:Parameter');")],
                   "order": [4, 1, 3, 2], "decades": [0.1, 1, 10, 100], "ends": [10**-1.5, 10**2.5]},
        "screening": {"source": [c.pin("screeningMarksParetoChosenAndLimits", "testCase.verifyEqual(h.Data.ModelID, [1; 2; 3; 4; 6]);", "testCase.verifyEqual(h.Info.ParetoModelIDs, [2; 1]);", "testCase.verifyEqual(h.Info.NumFailed, 1);", "testCase.verifyEqual(h.Graphics.Limits(1).Value, 0.6);", "testCase.verifyEqual(h.Graphics.Limits(2).Value, 1.25);", '["1 LV", "2 LV", "3 LV", "Chosen (#2)"]', "'patworks:plot:ColorBy');", "'patworks:plot:ScreeningResult');"),
                                 c.pin("function result = screeningResult", "rmsec = [0.40; 0.45; 0.30; 0.50; NaN; 0.35];", "rmsecv = [0.55; 0.50; 0.70; 0.65; NaN; 0.80];")],
                      "rmsec": [0.40, 0.45, 0.30, 0.50, None, 0.35], "rmsecv": [0.55, 0.50, 0.70, 0.65, None, 0.80], "components": [1, 2, 3, 1, 2, 3], "best": 2, "pareto": [2, 1], "limits": [0.6, 1.25], "failed": 5},
        "pipeline": {"source": [pipe.pin("pipelineDrawsOneBoxPerStage", 'testCase.verifyEqual(h.Data.Name(2), "SG 7 · d1 · poly 2");', '"Range 1100" + char(8211) + "1390 nm"', 'testCase.verifyEqual(h.Data.Name(6), "PLS · 2 LV");', 'testCase.verifyTrue(contains(h.Data.Parameters(4), "kept 30 of 50"));', 'testCase.verifyTrue(contains(h.Data.Parameters(5), "mean spectrum"));', "testCase.verifyEqual(h.Info.Metrics.RMSEC, rmsec, AbsTol=1e-10);"),
                                pipe.pin("pipelineCrossValidatedCard", "oof = cal.Y + 0.1;", "testCase.verifyEqual(h.Info.Metrics.RMSECV, 0.1, AbsTol=1e-12);", "'patworks:plot:Predictions');", '"RMSEP"'),
                                pipe.pin("pipelineBareEstimatorParentAndNoData", "testCase.verifyEqual(boxesOnly.Data.WidthOut, [50; 50; 50; 30; 30; 2]);", "'patworks:plot:NotFitted');"),
                                pipe.pin("pipelineSelectorAndClassifier", 'testCase.verifyEqual(h.Data.Name(3), "Select 21 var · 2 regions");', '"kept 21 of 50 (42 %)"', '"2 classes"')],
                     "names": ["synthetic", "SG 7 · d1 · poly 2", "SNV", "Range 1100–1390 nm", "MC", "PLS · 2 LV"], "widths": [50, 50, 50, 30, 30, 2], "range": [1100, 1390], "selected": [*range(1, 11), *range(30, 41)], "selectedName": "Select 21 var · 2 regions", "kept": "kept 21 of 50 (42 %)", "off": 0.1},
        "preprocessing": {"source": [a.pin("preprocessingDrawsOneFigurePerStage", "snv = (cal.X - mean(cal.X, 2)) ./ std(cal.X, 1, 2);", "testCase.verifyEqual(h(2).Graphics.Lines(1).YData, snv(1, :), AbsTol=1e-12);", "testCase.verifyEqual(h(3).Info.AxisRange, [1000 1290]);", "testCase.verifyEqual(h(4).Graphics.Lines(2).YData, centred(2, :), AbsTol=1e-12);"),
                                     a.pin("preprocessingStepsAndParent", 'testCase.verifyEqual(single.Info.StepName, "MC");', "'patworks:plot:Steps');")],
                          "range": [1000, 1290], "snv": snv.tolist(), "centred": (snv[:, :30] - snv[:, :30].mean(axis=0)).tolist(), "absTol": 1e-12},
    }


def later_cases(root):
    """What the tests of plot.shapley, effects, embedding and multiwayLoadings, explain.plotImportance, plotting.plotTargetDetection and validation.plotMethodPerformance state. Columns and rows are counted from 1, as they stand there."""
    e, c, old, detection, performance = (Source(root, f"{name}.m") for name in ("PlotApiGroupETest", "PlotApiGroupCTest", "ExplainPlotTest", "TargetDetectionPlotTest", "MethodPerformanceTest"))
    beta = np.zeros(40)
    beta[4:12], beta[24:30] = 0.5, -0.3
    noise = np.random.default_rng(21)
    X = np.round(noise.standard_normal((16, 40)), 6)
    rows, background = X[12:], X[:12]
    bands = [list(range(k, k + 10)) for k in range(0, 40, 10)]
    parts = np.array([[(row[g] - background[:, g].mean(axis=0)) @ beta[g] for g in bands] for row in rows])
    few = np.round(np.random.default_rng(11).standard_normal((15, 5)), 6)
    weights = np.array([3, -1, 0.2, 2, -0.5])
    ofFew = (few[:3] - few[3:].mean(axis=0)) * weights
    wavelength = np.arange(1000, 1151, 10)
    centres = np.array([np.exp(-(((wavelength - at) / 30) ** 2)) for at in (1030, 1080, 1130)])
    return {
        "shapley": {"source": [e.pin("shapleySummaryAlongTheSpectralAxis", 'testCase.verifyEqual(h.Info.Layout, "axis");', "testCase.verifyEqual(h.Data.Value, mean(abs(analytical), 1).', AbsTol=1e-9);", "testCase.verifyEqual(h.Data.SignedMean, mean(analytical, 1).', AbsTol=1e-9);", "testCase.verifyEqual(h.Data.Low, [1000; 1100; 1200; 1300]);", "testCase.verifyEqual(h.Data.High, [1090; 1190; 1290; 1390]);", "testCase.verifyEqual(h.Data.FirstIndex, [1; 11; 21; 31]);", '"Mean |Shapley value| (mg)"'),
                               e.pin("shapleySampleViewIsSignedAndAddsUp", "testCase.verifyEqual(h.Data.Value, analytical(3, :).', AbsTol=1e-9);", "testCase.verifyLessThan(abs(h.Info.AccountingError), 1e-9);", "'patworks:plot:Sample');"),
                               e.pin("shapleyDrawsSortedBarsForFewFeatures", "weights = [3; -1; 0.2; 2; -0.5];", 'testCase.verifyEqual(h.Info.Layout, "bars");', "[~, order] = sort(values, 'descend');", '"Mean |Shapley value|"'),
                               e.pin("shapleyDrawsPermutationImportance", 'testCase.verifyEqual(h.Info.Kind, "importance");', '"Δ RMSE when permuted (mg)"', "'patworks:plot:View');", "'patworks:plot:ExplanationResult');"),
                               e.pin("function [result, analytical, query] = linearShapley", "background = X(1:12, :);", "rows = X(13:16, :);", "2 + raw * beta")],
                    "absTol": 1e-9, "beta": beta.tolist(), "rows": rows.tolist(), "background": background.tolist(), "parts": parts.tolist(), "axis": list(range(1000, 1391, 10)),
                    "low": [1000, 1100, 1200, 1300], "high": [1090, 1190, 1290, 1390], "first": [1, 11, 21, 31],
                    "few": {"rows": few[:3].tolist(), "background": few[3:].tolist(), "weights": weights.tolist(), "names": ["w", "x", "y", "z", "v"], "mean": np.abs(ofFew).mean(axis=0).tolist()}},
        "importance": {"source": [old.pin("globalShapleyDisplayAveragesAbsoluteValuesOverQueryRows", "testCase.verifyEqual(result.Values,[2.5 -3.5;0.5 -1.5],AbsTol=1e-12);", "testCase.verifyEqual(data.Values,[1.5;2.5],AbsTol=1e-12);", "testCase.verifyEqual(data.Variability,sqrt(2)*[1;1],AbsTol=1e-12);"),
                                  old.pin("manySingletonFeaturesDrawASortedLineWithASpreadBand", "testCase.verifyEqual(data.Values([1 2 4:24]),zeros(23,1));", "testCase.verifyGreaterThan(data.Values(3),0);"),
                                  old.pin("function result=additiveShapley", "[3 4;1 2],[0 0;1 1],NumPermutations=5);")],
                       "values": [[2.5, -3.5], [0.5, -1.5]], "mean": [1.5, 2.5], "sd": [2**0.5, 2**0.5]},
        "effects": {"source": [e.pin("effectsDrawPartialDependenceWithICEAndRug", "testCase.verifyEqual(h.Info.NumICE, size(X, 1));", "testCase.verifyEqual(h.Info.Ranges, abs(beta(3)) * (max(pdp.Grid) - min(pdp.Grid)), ...", '"Value of variable 3 (Wavelength 1020 nm)"', '"Predicted API (mg)"'),
                               e.pin("effectsCentrePDPNextToALE", "testCase.verifyTrue(h.Info.Centered);", "pdp.PartialDependence - mean(pdp.PartialDependence)", "testCase.verifyEqual(h.Data.X(~pdpRows), ale.BinCenters);", "ice(1:end-1, 1), pdp.ICE(1, :).' - mean(pdp.PartialDependence)"),
                               e.pin("effectsRejectBadInput", "'patworks:plot:Features');", "testCase.verifyEqual(twoFeatures.Info.Features, [1 2]);", "'patworks:plot:EffectsResult');"),
                               e.pin("function [f, X, d, beta] = effectModel", "beta(3) = 0.7;", "beta(6) = 0.5;", "f = @(raw) 1 + raw * beta;")],
                    "absTol": 1e-12, "slopes": {"3": 0.7, "6": 0.5}},
        "embedding": {"source": [e.pin("embeddingDrawsTheTrainingMapWithPurity", "testCase.verifyEqual(h.Info.Purity, expected, AbsTol=1e-12);", "testCase.verifyEqual(h.Info.ChancePurity, 3*10*9/(30*29), AbsTol=1e-12);", '"5 neighbours"', '"min dist 0.1"', '"training map, n = 30"'),
                                 e.pin("embeddingPlacesNewRowsOnTheFixedUMAPMap", "testCase.verifyFalse(h.Info.IsTraining);", '["Training map", "New rows"]', "testCase.verifyTrue(fromPipe.Info.IsTraining);"),
                                 e.pin("embeddingOfTSNEIsTrainingOnly", '"perplexity 5"', "'patworks:plot:Transductive');", "'patworks:plot:Components');"),
                                 e.pin("embeddingRejectsOtherInputs", "'patworks:plot:EmbeddingModel');", "'patworks:plot:Embedding');", "'patworks:plot:Data');", "'patworks:plot:Reference');")],
                      "absTol": 1e-12, "axis": wavelength.tolist(), "X": np.round(np.repeat(centres, 10, axis=0) + 0.02 * np.random.default_rng(5).standard_normal((30, 16)), 6).tolist(), "classes": [name for name in "abc" for _ in range(10)], "chance": 3 * 10 * 9 / (30 * 29)},
        "multiway": {"source": [c.pin("multiwayLoadingsShowOneMode", "testCase.verifyEqual(h.Data.Loadings, model.Factors{2}.', AbsTol=1e-12);", '["Component 1" "Component 2"]', '"Emission (nm)"', "testCase.verifyEqual(byDefault.Info.Mode, 1);", '"Scores (mode 3)"', "'patworks:plot:Mode');")], "axis": [300, 320, 340, 360, 380]},
        "detection": {"source": [detection.pin("cubeKeepsPixelOrientationTargetAndMask", "testCase.verifyEqual(score.CData,[2 4 6; 3 5 NaN],AbsTol=1e-14);", "testCase.verifyEqual(decisions.CData,[1 3 1; 2 4 5]);", "testCase.verifyEqual(residual.CData,[1 3 5; 2 4 NaN],AbsTol=1e-14);"),
                                 detection.pin("matrixKeepsRowIndicesAndShowsQThreshold", "testCase.verifyEqual(score.YData(:),[6;5;4;3;2;NaN],AbsTol=1e-14);", "testCase.verifyEqual(decisions.YData(:),[3;1;1;2;4;5]);"),
                                 detection.pin("rejectsMissingTargetAndInvalidSpatialSize", "'patworks:plotting:PlotTarget');", "'patworks:plotting:PlotImageSize');"),
                                 detection.pin("function result = exampleResult", "'QResiduals',(1:6).','QLimit',4.5,'ImageSize',[2 3], ...")],
                      "result": {"scores": [[6, 2], [5, 3], [4, 4], [3, 5], [2, 6], [1, 7]], "targetNames": ["ABS", "PS"], "qResiduals": [1, 2, 3, 4, 5, 6], "qLimit": 4.5, "imageSize": [2, 3],
                                 "classifications": [["detected", "clutter"], ["clutter", "possible"], ["clutter", "detected"], ["possible", "no-call"], ["no-call", "clutter"], ["excluded", "excluded"]]},
                      "maps": {"score": [2, 4, 6, 3, 5, None], "decision": [1, 3, 1, 2, 4, 5], "q": [1, 3, 5, 2, 4, None]}, "rows": {"score": [6, 5, 4, 3, 2, None], "decision": [3, 1, 1, 2, 4, 5]}},
        "performance": {"source": [performance.pin("reportAndPlotUseStoredEstimates", 'a = assess(curvatureStudy(),IndependentUnit="ReportID",BiasLimit=.4);', "t.verifyGreaterThanOrEqual(numel(findall(f,'Type','axes')),2);"),
                                   performance.pin("function d = curvatureStudy", "bias = repelem([.36;-.18;-.36;-.18;.36],4);", "result = reference+bias+repmat([-.06;-.02;.02;.06],5,1);")],
                        "reference": [10, 15, 20, 25, 30], "bias": [0.36, -0.18, -0.36, -0.18, 0.36], "scatter": [-0.06, -0.02, 0.02, 0.06]},
    }


def array(value):
    """A list as MATLAB reads it: a matrix goes down its columns."""
    flat = np.array(value["data"], dtype=float)
    for key, number in (("nanIndices", np.nan), ("positiveInfIndices", np.inf), ("negativeInfIndices", -np.inf)):
        if value[key]:
            sys.exit(f"{key} in the drawn cases: give them a form here ({number})")
    return flat.reshape(value["shape"], order="F").tolist()


def drawn_cases(root):
    files = ["tests/fixtures/plotting_reference.json", "tests/fixtures/plotting_diagnostics_reference.json"]
    fixture, more = (json.loads((root / file).read_text()) for file in files)
    if any(fixture["metadata"][key] != more["metadata"][key] for key in ("sourceCommit", "matplotlibVersion")):
        sys.exit("the two files were drawn from another source")
    names = {"PredictedVsActualPlot": ("X", "Y", "IdealX")}
    cases = [
        {"name": case["name"], "className": case["className"], "inputs": [array(value) for value in case["inputs"]], "options": json.loads(case["optionsJson"]),
         "renderOptions": json.loads(case["renderOptionsJson"]), "legend": case["legend"], **({"excluded": array(case["data"]["ExcludedRegions"])} if case["className"] == "FeatureSelectionPlot" else {}), "lines": [{"label": line["label"], "x": array(line["x"]), "y": array(line["y"])} for line in case["lineData"]],
         "points": [array(points) for points in case["scatterData"]], "ellipses": [{**ellipse, "center": array(ellipse["center"])} for ellipse in case["ellipses"]]}
        for case in fixture["cases"] if case["className"] in CLASSES
    ] + [
        {"name": case["name"], "className": case["className"], "inputs": [array(value) for value in case["inputs"]], "options": json.loads(case["optionsJson"]),
         "legend": case["legend"], "data": {name: array(case["data"][name]) for name in names[case["className"]]}}
        for case in more["cases"] if case["className"] in CLASSES
    ]
    return {"files": files, "sourceCommit": fixture["metadata"]["sourceCommit"], "matplotlib": fixture["metadata"]["matplotlibVersion"], "cases": cases}


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    spectra = spectra_cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks", "patworksCommit": commit, "licence": "MIT, Copyright (c) 2026 JeppeHagedorn",
        "note": "Written by tools/extract_plots_fixtures.py: what PATworks' tests state of its plots. The noise of the data is NumPy's in place of MATLAB's randn.",
        "spectra": spectra, "correlation": correlation_cases(root, spectra["data"]), "loadings": loading_cases(root), "uses": uses_cases(root, spectra["data"]), "plans": plans_cases(root, spectra["data"]), "later": later_cases(root), "scores": scores_cases(root), "predicted": predicted_cases(root), "drawn": drawn_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/plots_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")).replace('{"name":', '\n{"name":') + "\n")
    print(f"wrote {target.name}: {len(out['spectra']['cases'])} cases of spectra, {len(out['correlation'])} of correlation, {len(out['loadings']) - 1} of loadings, {len(out['uses'])} of what a model uses, {len(out['plans'])} of plans and searches, {len(out['later'])} of the later families, {len(out['scores'])} of scores, {len(out['predicted'])} of predicted, {len(out['drawn']['cases'])} drawn; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

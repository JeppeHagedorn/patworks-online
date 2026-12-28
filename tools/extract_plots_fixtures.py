#!/usr/bin/env python3
"""Copy what PATworks' tests state of its plots into one fixture.

    python3 -I tools/extract_plots_fixtures.py /path/to/patworks

Two sources:

  tests     PlotApiTest, PlotApiReviewFixesTest, AuditPlotFixesTest,
            PlottingTest, PlotApiGroupATest, PlotApiGroupBTest,
            PlotApiGroupCTest, PlotApiGroupDTest, PlotApiGroupETest,
            PlotApiPipelineTest, PlotLoadingViewsTest,
            CVSplitPlotTest, ScreeningPlanTest, ExplainPlotTest,
            TargetDetectionPlotTest, MethodPerformanceTest,
            PlottingDiagnosticsTest, InnerRelationsPlotTest,
            RegressionStatisticsTest, SpecimenRegressionTest,
            LatentDiagnosticsPlotTest, RegressionInfluencePlotTest,
            DirectScoresAndTriageTest, InfluenceExplorerTest,
            MonteCarloSuiteTest, PairedWorkflowReportTest, DetectionPerformanceTest,
            PiecewiseRegistrationTest, ModelChallengeTest and SpectralPrecisionTest: labels, legends, the numbers of a plot's Data and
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

CLASSES = ["SpectraPlot", "ScoresPlot", "PredictedVsActualPlot", "LoadingsPlot", "ExplainedVariancePlot", "FeatureSelectionPlot", "YResidualsPlot", "QQPlot", "ResidualDistributionPlot"]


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


def residuals_cases(root):
    """What the tests state of patworks.plot.residuals, YResidualsPlot and plotRegressionResiduals. The data are those of spectra_cases, with the column Time of PlotApiGroupBTest."""
    group, api, fixes, old, stats, specimens = (Source(root, f"{name}.m") for name in ("PlotApiGroupBTest", "PlotApiTest", "PlotApiReviewFixesTest", "PlottingDiagnosticsTest", "RegressionStatisticsTest", "SpecimenRegressionTest"))
    limits, few = "residualsLimitsOrderAndTime", "residualPlotsOfVeryFewSamples"
    return {
        "time": {"source": group.pin("function setup", "mod((1:n).', 3) + 1, 2*(1:n).', ...", "Info=struct('TimeUnits', \"min\"));"), "values": [2 * k for k in range(1, 31)], "unit": "min"},
        "predicted": {"source": group.pin("residualsAgainstPredicted", "testCase.verifyEqual(h.Data.Residual, e, AbsTol=1e-12);", "testCase.verifyEqual(h.Data.X, h.Data.Predicted);", "testCase.verifyEqual(h.Info.RMSE, sqrt(mean(e.^2)), RelTol=1e-12);", "testCase.verifyEqual(h.Info.Bias, mean(e), AbsTol=1e-12);",
                                          'testCase.verifyEqual(string(h.Axes.XLabel.String), "Predicted API (mg)");', 'testCase.verifyEqual(string(h.Axes.YLabel.String), "Residual API (mg)");', "testCase.verifyEqual(h.Graphics.ZeroLine.Value, 0);", "testCase.verifyEmpty(h.Graphics.Limits);", "testCase.verifyEmpty(h.Graphics.Legend);", 'any(contains(card, "RMSE")) && any(contains(card, "mg")));'),
                      "tol": 1e-12, "xLabel": "Predicted API (mg)", "yLabel": "Residual API (mg)", "cardHas": ["RMSE", "mg"]},
        "limits": {"source": group.pin(limits, 'Versus="reference", Limits=true, ...', "testCase.verifyEqual(h.Info.Limits, mean(e) + [-2 2] * std(e), AbsTol=1e-12);", "testCase.verifyEqual(h.Info.NumOutside, nnz(abs(e - mean(e)) > 2*std(e)));", "testCase.verifyEqual(h.Data.X, d.Y);", 'testCase.verifyEqual(string(h.Graphics.Legend.String), ["calibration" "test"]);'),
                   "multiple": 2, "tol": 1e-12, "groups": ["calibration", "test"]},
        "order": {"source": group.pin(limits, "testCase.verifyEqual(byOrder.Data.X, (1:30).');"), "x": list(range(1, 31))},
        "byTime": {"source": group.pin(limits, "testCase.verifyEqual(byTime.Data.X, 2*(1:30).');", 'testCase.verifyEqual(string(byTime.Axes.XLabel.String), "Time (min)");', "'patworks:plot:TimeColumn');"), "xLabel": "Time (min)", "error": "patworks:plot:TimeColumn"},
        "missing": {"source": group.pin("residualsSkipMissingReferences", "Y = d.Y; Y([2 5]) = NaN;", "testCase.verifyEqual(height(h.Data), 8);", "testCase.verifyEqual(h.Data.RowNumber, [1 3 4 6 7 8 9 10].');"), "rows": [2, 5], "left": [1, 3, 4, 6, 7, 8, 9, 10]},
        "subtitle": {"source": fixes.pin("minorConsistencyFixes", "Y = test.Y; Y(1:3, 1) = NaN;", 'contains(string(r.Axes.Subtitle.String), "7 with reference"));'), "missing": 3, "has": "7 with reference"},
        "biased": {"source": fixes.pin("residualLimitsAreCentredOnTheBias", "p = test.Y(:, 1) + 1.5 + 0.2 * randn(stream, test.NumSamples, 1);", "testCase.verifyEqual(h.Info.Limits, mean(e) + [-2 2] * std(e), AbsTol=1e-12);", "testCase.verifyEqual(h.Graphics.Bias.Value, mean(e), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.OutsideLimit, abs(e - mean(e)) > 2 * std(e));",
                                       "testCase.verifyEqual(mean(agreement.Info.Limits), mean(h.Info.Limits), AbsTol=1e-12);"), "shift": (1.5 + 0.2 * np.random.default_rng(5).standard_normal(10)).tolist(), "tol": 1e-12},
        "response": {"source": fixes.pin("fewerResponseColumnsThanResponseErrors", "patworks.plot.residuals(testCase.PLS1, test, Response=2, ...", "patworks.plot.blandAltman(testCase.PLS1, test, Response=2, ..."), "error": "patworks:plot:ResponseMismatch"},
        "given": {"source": api.pin("predictedAcceptsPrecomputedPredictions", 'r = patworks.plot.residuals(outOfFold, cal, Visible="off");', "testCase.verifyEqual(r.Data.Residual, outOfFold - cal.Y, AbsTol=1e-12);"), "shift": 0.1, "tol": 1e-12},
        "few": {"source": api.pin(few, "testCase.verifyEqual(one.Info.N, 1);", "testCase.verifyEqual(one.Info.SD, 0);", "testCase.verifyEqual(one.Info.NumOutside, 0);", "patworks.plot.blandAltman(testCase.Model, test.rows(1), ...", "sets = {test.rows(1:2), constant};", 'testCase.verifyFalse(contains(card, ["missing", "NaN", "n/a"]));', "testCase.verifyTrue(all(isfinite(b.Info.Limits)));"), "constant": 5, "never": ["missing", "NaN", "n/a"], "error": "patworks:plot:NoReference"},
        "band": {"source": old.pin("residualBandsUsePopulationRatherThanSampleDeviation", "testCase.verifyEqual(data.X,[1;2;3]);", "testCase.verifyEqual(data.NStd,2);", "testCase.verifyEqual(data.BandLower,-2*sqrt(2/3),AbsTol=1e-12);"), "residuals": [-1, 0, 1], "x": [1, 2, 3], "limit": 2 * np.sqrt(2 / 3), "tol": 1e-12},
        "short": {"source": old.pin("rejectsMismatchedPredictorPointsAndTooFewQuantiles", "[1;2;3],XValues=[1 2]),'patworks:plotting:ShapeMismatch');"), "error": "patworks:plotting:ShapeMismatch"},
        "cohorts": {"source": stats.pin("plotReturnsOriginalRowIdentitiesAndConsistentBatchColors", "r = patworks.metrics.regressionStatistics([1;2;NaN;4],[0;2;3;6], ...", 'Cohorts=["holdout";"train";"train";"holdout"],Batches=["B";"A";"B";"A"],ResponseNames="mass");', "testCase.verifyEqual(v.OriginalRows,{[1;4];2});", "testCase.verifyEqual(v.Points(1).YData(:),[-1;2]);", "testCase.verifyEqual(v.Points(2).CData,2);", 'testCase.verifyEqual(v.BatchNames,["B";"A"]);'),
                    "reference": [1, 2, None, 4], "predicted": [0, 2, 3, 6], "options": {"cohorts": ["holdout", "train", "train", "holdout"], "batches": ["B", "A", "B", "A"], "responseNames": ["mass"]}, "rows": [[1, 4], [2]], "residuals": [[-1, 2], [0]], "codes": [[1, 2], [2]], "batchNames": ["B", "A"]},
        "specimens": {"source": [specimens.pin("plotKeepsOriginalRowsWithMissingResponses", 'patworks.plotting.plotRegressionResiduals(s,Unit="specimen",Response="y",Visible="off");', "t.verifyEqual(v.OriginalRows,{zeros(0,1);4});"), specimens.pin("missingResponsesAndReusedIDsAcrossCohorts", "t.verifyEqual(s.SpecimenMeans.MeanPrediction,[3;8;NaN;6]);", "t.verifyEqual(s.SpecimenMeans.Observed,[1;8;4;6]);")],
                      "reference": [[1, None], [1, 4], [8, 6], [None, 6]], "predicted": [[2, 100], [4, None], [8, 7], [8, 5]], "options": {"specimenIds": [1, 1, 1, 1], "scanIds": [1, 2, 1, 2], "cohorts": ["A", "A", "B", "B"], "responseNames": ["x", "y"]}, "response": "y", "left": [0, 1]},
    }


def agreement_cases(root):
    group = Source(root, "PlotApiGroupBTest.m")
    return {"limits": {"source": group.pin("blandAltmanBiasAndLimitsOfAgreement", "testCase.verifyEqual(h.Data.Mean, (p + d.Y)/2, AbsTol=1e-12);", "testCase.verifyEqual(h.Data.Difference, difference, AbsTol=1e-12);", "testCase.verifyEqual(h.Info.Bias, mean(difference), AbsTol=1e-12);", "testCase.verifyEqual(h.Info.SD, std(difference), RelTol=1e-12);",
                                                   "testCase.verifyEqual(h.Info.Limits, mean(difference) + [-1.96 1.96]*std(difference), ...", "testCase.verifyEqual(h.Info.N, 10);", 'testCase.verifyTrue(endsWith(string(h.Axes.YLabel.String), "API (mg)"));', 'contains(string(h.Axes.Subtitle.String), "PLS  ·  2 LV  ·  MC"));'),
                       "tol": 1e-12, "multiplier": 1.96, "n": 10, "yLabelEnds": "API (mg)", "subtitleHas": "PLS  ·  2 LV  ·  MC"}}


def qq_cases(root):
    old = Source(root, "PlottingDiagnosticsTest.m")
    band = "qqBandIsTheFoxPointwiseOrderStatisticBand"
    text = " ".join(line.strip().replace("...", "") for line in old.lines)
    numbers = lambda name, start: [float(v) for v in text[text.index(name, start) + len(name):].split("]")[0].split(";")]
    at = text.index(band)
    second = text.index("QQPlot([-1;0;2;3],AddConfidenceBand=true).getData();", at)
    return {
        "three": {"source": old.pin("qqUsesFillibenPositionsAndLeastSquaresReference", "QQPlot([-2;0;2]);", "endpoint = -sqrt(2)*erfcinv(2*0.5^(1/3));", "testCase.verifyEqual(data.X,[-endpoint;0;endpoint],AbsTol=1e-12);", "testCase.verifyEqual(data.Slope,2/endpoint,AbsTol=1e-12);", "testCase.verifyEqual(data.RValue,1,AbsTol=1e-12);"), "residuals": [-2, 0, 2], "tol": 1e-12},
        "band": {"source": old.pin(band, "r = [-1.7;-0.4;0.1;-0.8;0.3;1.4;0.7;-0.2;2.1;-0.6;0.2;0.9];", "testCase.verifyEqual(data.Slope,1.0970025797277223,AbsTol=1e-12);", "testCase.verifyEqual(data.BandLower,lower,AbsTol=1e-12);", "testCase.verifyEqual(data.ConfidenceLevel,0.9);"),
                 "residuals": [-1.7, -0.4, 0.1, -0.8, 0.3, 1.4, 0.7, -0.2, 2.1, -0.6, 0.2, 0.9], "level": 0.9, "slope": 1.0970025797277223, "lower": numbers("lower = [", at), "upper": numbers("upper = [", at), "tol": 1e-12},
        "usual": {"source": old.pin("qqTrueConfidenceBandUsesTheDefaultLevel", "testCase.verifyEqual(data.ConfidenceLevel,0.95);"), "residuals": [-1, 0, 2, 3], "level": 0.95, "lower": numbers("BandLower,[", second), "upper": numbers("BandUpper,[", second), "tol": 1e-12},
        "few": {"source": old.pin("rejectsMismatchedPredictorPointsAndTooFewQuantiles", "QQPlot([1;2]), ...", "'patworks:plotting:TooFewSamples');"), "residuals": [1, 2], "error": "patworks:plotting:TooFewSamples"},
    }


def distribution_cases(root):
    old = Source(root, "PlottingDiagnosticsTest.m")
    return {"moments": {"source": old.pin("distributionUsesSampleSpreadAndBiasedHigherMoments", "[-1;0;1],Bins=[-2 0 2],Density=false);", "testCase.verifyEqual(data.Edges,[-2;0;2]);", "testCase.verifyEqual(data.Counts,[1;2]);", "testCase.verifyEqual(data.Std,1,AbsTol=eps);", "testCase.verifyEqual(data.Kurtosis,-1.5,AbsTol=1e-12);", "testCase.verifyEmpty(data.NormalX);"),
                        "residuals": [-1, 0, 1], "bins": [-2, 0, 2], "counts": [1, 2], "mean": 0, "sd": 1, "skewness": 0, "kurtosis": -1.5, "tol": 1e-12}}


def intervals_cases(root):
    group = Source(root, "PlotApiGroupBTest.m")
    return {
        "model": {"source": group.pin("intervalsFromConformalModel", "patworks.regression.PLS(NumComponents=2), Coverage=0.8);", "testCase.verifyEqual(h.Data.Reference, reference);", "testCase.verifyEqual(h.Data.Predicted, p(order), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.Lower, lo(order), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.Width, hi(order) - lo(order), AbsTol=1e-12);",
                                      "testCase.verifyEqual(h.Info.Coverage, mean(covered), AbsTol=1e-12);", "testCase.verifyEqual(h.Info.NominalCoverage, 0.8);", 'testCase.verifyEqual(h.Info.Source, "model");', "testCase.verifyEqual(h.Axes.XLim, h.Axes.YLim);", 'any(contains(card, "Coverage")) && any(contains(card, "nominal 80")));', 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Reference API (mg)");'),
                  "coverage": 0.8, "tol": 1e-12, "cardHas": ["Coverage", "nominal 80"], "xLabel": "Reference API (mg)"},
        "explicit": {"source": group.pin("intervalsFromExplicitLimits", "Lower=p - 1, Upper=p + 1, ...", "testCase.verifyEqual(h.Data.Width, 2*ones(10, 1), AbsTol=1e-12);", 'testCase.verifyEqual(h.Info.Source, "explicit");', "testCase.verifyTrue(isnan(h.Info.NominalCoverage));", "testCase.verifyEqual(h.Info.Coverage, mean(abs(p - test.Y) <= 1), AbsTol=1e-12);", "Lower=p, Visible=\"off\"), 'patworks:plot:Intervals');"),
                     "half": 1, "tol": 1e-12, "error": "patworks:plot:Intervals"},
    }


def inner_cases(root):
    group, fixes, old = (Source(root, f"{name}.m") for name in ("PlotApiGroupATest", "PlotApiReviewFixesTest", "InnerRelationsPlotTest"))
    first = "innerRelationUsesDeflatedResponseScores"
    return {
        "scores": {"source": group.pin(first, "ys = (cal.Y - pls.YMean) ./ pls.YStd;", "u = ys / pls.YLoadings(1, 1);", "testCase.verifyEqual(h.Data.XScore, T(:, 1), AbsTol=1e-10);", "testCase.verifyEqual(h.Data.YScore, u, AbsTol=1e-10);", "testCase.verifyEqual(h.Info.Slope, line(1), RelTol=1e-8);", "testCase.verifyEqual(h.Info.Intercept, line(2), AbsTol=1e-8);",
                                       'testCase.verifyEqual(string(h.Axes.XLabel.String), "t1 (X score, LV1)");', 'any(contains(string(h.Graphics.Metrics.String), "Slope")));', "u2 = (ys - T(:, 1) * pls.YLoadings(1, 1)) / pls.YLoadings(1, 2);", "testCase.verifyEqual(second.Data.YScore, u2, AbsTol=1e-10);"),
                   "tol": 1e-10, "lineTol": 1e-8, "xLabel": "t1 (X score, LV1)", "cardHas": "Slope"},
        "missing": {"source": group.pin("innerRelationSkipsMissingReferences", "Y = cal.Y; Y(1:3) = NaN;", "testCase.verifyEqual(height(h.Data), 17);", "testCase.verifyEqual(h.Data.RowNumber, (4:20).');", "testCase.verifyEqual(numel(h.Graphics.Legend.String), 3);"), "missing": 3, "rows": 17, "groups": 3},
        "heldOut": {"source": old.pin("heldoutOutliersCannotMoveCalibrationLines", "XTestScores=[8 17;9 19],YTestScores=1e6*ones(2,2));", "testCase.verifyEqual([data.Test.Statistics.Slope],[1.5 -.5],AbsTol=2e-14);", "testCase.verifyGreaterThan(data.Test.Statistics(1).RMSE,9e5);"), "relTol": 1e-12},
        "panels": {"source": old.pin("createsOnePanelPerComponent", "testCase.verifyNumElements(ax,2);"), "count": 2},
        "components": {"source": old.pin("selectionPreservesOriginalComponentNumbers", "Components=[2 1],ComponentNumbers=[3 7]);", "testCase.verifyEqual(data.Components,[7 3]);"), "order": [2, 1]},
        "other": {"source": fixes.pin("innerRelationFiltersOnlyTheModelledResponse", "testCase.verifyEqual(height(h.Data), cal.NumSamples);", "testCase.verifyEqual(h.Data.Color, setdiff(colour, 4));"), "missing": 4},
    }


def outlier_cases(root):
    """What the tests state of the figures of outliers. The data are those of spectra_cases, those of MATLAB formulas without noise made here, and of the two tests with randn with NumPy's noise."""
    group, fixes, audit, latent, linear, direct, explorer, carlo = (Source(root, f"{name}.m") for name in ("PlotApiGroupBTest", "PlotApiReviewFixesTest", "AuditPlotFixesTest", "LatentDiagnosticsPlotTest", "RegressionInfluencePlotTest", "DirectScoresAndTriageTest", "InfluenceExplorerTest", "MonteCarloSuiteTest"))
    count = lambda n: np.arange(1.0, n + 1)[:, None]

    def smooth(n, p, ripple):
        rows, columns = count(n), np.arange(1.0, p + 1)[None, :]
        X = np.sin(rows * columns / 11) + np.cos(rows * columns / 17) + ripple * np.sin(rows**2 * columns / 13)
        return X, X[[2, 7, 12, 17]] + 0.03 * np.cos(count(4) * columns)

    X24, T24 = smooth(24, 7, 0.04)
    X32, T32 = smooth(32, 9, 0.02)
    T32[3, 4] += 2
    t = count(24)[:, 0]
    three = np.column_stack([np.sin(t / 3), np.cos(t / 5), np.sin(t**2 / 29)])

    def triage(at):
        at = np.asarray(at, float)[:, None]
        channel = np.arange(1.0, 11)[None, :]
        c1, c2 = 1 + 0.5 * np.sin(0.9 * at) + at / 24, 2 + np.cos(1.7 * at)
        X = c1 * np.exp(-(((channel - 3) / 2) ** 2)) + c2 * np.exp(-(((channel - 7) / 2) ** 2)) + 0.02 * np.sin(1.3 * at * channel)
        return {"X": X.tolist(), "y": (3 * c1 - c2 + 0.05 * np.cos(2.3 * at))[:, 0].tolist()}

    noise = np.random.default_rng(4104)
    peak = np.exp(-(((np.linspace(1000, 1800, 100) - 1400) / 50) ** 2))
    level = np.linspace(2, 4, 80)
    level[79] = 6.2
    planted = np.outer(level, peak) + 0.008 * noise.standard_normal((80, 100))
    assay = 2 * level + 0.015 * noise.standard_normal(80)
    planted[1], assay[1] = 3.9 * peak, 2 * 3.9 + 1.8
    planted[9, 79:88] += 0.6
    noise = np.random.default_rng(3105)
    normal = noise.standard_normal((45, 50))
    spiked = normal[:, :3] @ [1.8, -1.2, 0.9] + 0.05 * noise.standard_normal(45)
    spiked[1] += 6
    quadrants, colours, triaged, pca = "outlierMapUsesModelLimitsAndQuadrants", "distancesDrawStatisticAndLimit", "outlierTriageSeparatesArchetypesAndSynchronizesWithInnerRelations", "retainsCumulativeGeometryWithoutRefitting"
    return {
        "spike": {"source": group.pin("function setup", "spiked(25, :) = spiked(25, :) + 2*exp(-((axis - 1100)/20).^2);"), "row": 25, "height": 2, "at": 1100, "width": 20},
        "map": {"source": group.pin(quadrants, "testCase.verifyEqual(h.Data.Q, q, RelTol=1e-10);", "testCase.verifyEqual(h.Data.T2, t2, RelTol=1e-10);", "testCase.verifyEqual(h.Info.T2Limit, t2Detector.PredictionLimit, RelTol=1e-12);", "testCase.verifyEqual(h.Info.T2CalibrationLimit, t2Detector.CalibrationLimit, RelTol=1e-12);",
                                    'testCase.verifyTrue(all(h.Data.Quadrant(~highT2 & highQ) == "orthogonal outlier"));', 'testCase.verifyTrue(all(h.Data.Quadrant(highT2 & ~highQ) == "good leverage"));', 'testCase.verifyTrue(all(h.Data.Quadrant(highT2 & highQ) == "bad leverage"));', "testCase.verifyEqual(sum(h.Info.Quadrants.N), 30);", "testCase.verifyTrue(highQ(25));",
                                    "testCase.verifyTrue(any(contains(string(get(h.Graphics.Labels, 'String')), \"S25\")));", 'testCase.verifyTrue(startsWith(string(h.Axes.XLabel.String), "Hotelling T² (2 LV"));', 'testCase.verifyTrue(startsWith(string(h.Axes.YLabel.String), "Q residual"));', "'patworks:plot:UnsupportedModel');"),
                "relTol": 1e-10, "limitTol": 1e-12, "rows": 30, "named": "S25", "xLabelStarts": "Hotelling T\u00b2 (2 LV", "yLabelStarts": "Q residual", "error": "patworks:plot:UnsupportedModel"},
        "missing": {"source": fixes.pin("missingCategoricalColorByIsDrawnGrey", 'h = patworks.plot.outlierMap(testCase.PLS2, d, ColorBy="Batch", Visible="off");', "testCase.verifyEqual(sum(drawn), d.NumSamples, 'A sample without Batch was left out.');", "testCase.verifyEqual(find(h.Data.ColorMissing), [5; 7]);"), "rows": [5, 7]},
        "distances": {"source": group.pin(colours, "testCase.verifyEqual(h.Data.Value, t2, RelTol=1e-10);", 'testCase.verifyEqual(string(h.Axes.Title.String), "Hotelling T²");', "testCase.verifyEqual(qPlot.Data.OutsideLimit, q > qPlot.Info.Limit);", 'testCase.verifyEqual(string(qPlot.Graphics.Legend.String), ["calibration" "test"]);',
                                          "testCase.verifyEqual(numel(qPlot.Graphics.Labels), min(5, qPlot.Info.NumOutside));", 'testCase.verifyEqual(string(qPlot.Axes.XLabel.String), "Sample (row order)");'),
                      "title": "Hotelling T\u00b2", "groups": ["calibration", "test"], "labels": 5, "xLabel": "Sample (row order)"},
        "cooks": {"source": group.pin("distancesCooksUseCalibrationRows", "testCase.verifyEqual(height(h.Data), 20);", "testCase.verifyEqual(h.Data.RowNumber, (1:20).');", "testCase.verifyEqual(h.Data.Value, influence.CooksDistance(:, 1, end), RelTol=1e-10);", "testCase.verifyEqual(h.Info.Limit, 4/20, RelTol=1e-12);", 'testCase.verifyEqual(string(h.Axes.Title.String), "Cook\'s distance");'),
                  "rows": 20, "relTol": 1e-10, "title": "Cook's distance"},
        "grey": {"source": audit.pin("missingValuesOfAConstantColorByAreGrey", 'bars = patworks.plot.distances(model, d, Statistic="t2", ColorBy=colorBy, Visible="off");', "testCase.verifyEqual(find(bars.Data.ColorMissing), [4; 22]);"), "constant": 2.5, "rows": [4, 22]},
        "latent": {"source": latent.pin("function [model,X,T]=fixture()", "X=sin(rows*(1:7)/11)+cos(rows*(1:7)/17)+.04*sin(rows.^2*(1:7)/13);", "model=patworks.decomposition.PCA(NumComponents=3).fit(X);", "T=X([3 8 13 18],:)+.03*cos((1:4).'*(1:7));"),
                   "states": latent.pin(pca, "expectedQ=sum((centered-scores*model.XLoadings(:,1:2).').^2,2);", "expectedT2=sum(scores.^2./reshape(model.ExplainedVariance(1:2),1,[]),2);", "testCase.verifyEqual(data.Test.Q(:,column),expectedQ,AbsTol=2e-12);", "testCase.verifyEqual(viewer.Component,3);"),
                   "one": latent.pin("drawsAllCohortsAndCalibratedLimitsAtSelectedCount", "viewer.setComponent(1);", "testCase.verifyEqual(point.XData(:),data.Test.T2(:,1));", "testCase.verifyEqual(limit.Value,data.QLimit(1));"),
                   "zero": latent.pin("uncenteredPcrLabelsZeroOriginDistance", "y=X*[1;-.4;.2;.7;-.3;.1;.4];", "model=patworks.regression.PCR(NumComponents=2,FitIntercept=false,NJobs=1).fit(X+2,y);", "testCase.verifyFalse(contains(string(ax(3).YLabel.String),'Hotelling'));"),
                   "refused": latent.pin("invalidSelectionIsAtomicAndMappingsAreValidated", "'patworks:plotting:DiagnosticComponent');"),
                   "X": X24.tolist(), "T": T24.tolist(), "components": 3, "tol": 2e-12, "weights": [1, -0.4, 0.2, 0.7, -0.3, 0.1, 0.4], "error": "patworks:plotting:DiagnosticComponent"},
        "influence": {"source": linear.pin("function [model,X,Y]=fixture()", "X=[sin(t/3),cos(t/5),sin(t.^2/29)];", "Y=[2+X*[1.2;-.4;.7]+.15*cos(t*1.7), ...", "model=patworks.regression.MLR(NJobs=1).fit(X,Y);"),
                      "states": linear.pin("fullDesignMatchesIndependentCookEquation", "expected=residual(:,1).^2.*leverage./ ...", "testCase.verifyEqual(selected.CooksDistance,expected([7 2]),AbsTol=2e-11);", "testCase.verifyEqual(selected.Leverage,leverage([7 2]),AbsTol=2e-13);", "testCase.verifyEqual(selected.Threshold,repmat(4/size(X,1),2,1));"),
                      "perfect": linear.pin("perfectFitDisplaysExplicitUndefinedInfluence", "Y=2+X*[1.2;-.4;.7];", "testCase.verifyTrue(contains(string(note.String),'zero residual variance'));", "testCase.verifyTrue(isnan(viewer.exportSelected().CooksDistance));"),
                      "X": three.tolist(), "y": (2 + three @ [1.2, -0.4, 0.7] + 0.15 * np.cos(t * 1.7)).tolist(), "exact": (2 + three @ [1.2, -0.4, 0.7]).tolist(), "tol": 2e-11, "leverageTol": 2e-13},
        "triage": {"source": direct.pin(triaged, "conc(80) = 6.2;", "y(2) = 2.0 * conc(2) + 1.8;", "X(10, 80:88) = X(10, 80:88) + 0.6;", "mdl = patworks.regression.PLS(NumComponents=1, Scale=false).fit(X, y);", 'testCase.verifyEqual(T.Archetype(2), "influential-assay-suspect");', 'testCase.verifyEqual(T.Archetype(10), "spectral-residual");', 'testCase.verifyEqual(T.Archetype(80), "good-leverage");'),
                   "X": np.round(planted, 6).tolist(), "y": np.round(assay, 6).tolist(), "classes": {"2": "influential-assay-suspect", "10": "spectral-residual", "80": "good-leverage"}},
        "heldOut": {"source": audit.pin("triageLeverageOfTestSamplesIsTheHatValue", "[X, y] = triageSpectra(1:24);", "[Xnew, ynew] = triageSpectra(0.5 + (2:4:22));", "expectedStudentized = abs(residual) ./ sqrt(errorVariance * (1 + hatValue));", "testCase.verifyEqual(tbl.AbsStudentizedY(inTest), expectedStudentized, RelTol=1e-8);", "testCase.verifyTrue(all(isnan(tbl.NormalizedCooksD(inTest))));"),
                    "own": triage(range(1, 25)), "test": triage([0.5 + k for k in range(2, 23, 4)]), "relTol": 1e-8},
        "explorer": {"source": explorer.pin("function [model,X,T]=fixture()", "X=sin(rows*(1:9)/11)+cos(rows*(1:9)/17)+.02*sin(rows.^2*(1:9)/13);", "model=patworks.decomposition.PCA(NumComponents=3).fit(X);", "T(4,5)=T(4,5)+2;"),
                     "sums": explorer.pin("startsWithoutInventedThresholdsOrSelection", "testCase.verifyEmpty(data.Thresholds);", "testCase.verifyEmpty(viewer.Selection);", "sum(data.Cohorts.Calibration.QContributions,2),AbsTol=1e-12);"),
                     "chosen": explorer.pin("selectedContributionsEqualPredictionAPI", 'viewer.selectSamples("test",[4 2]);', "testCase.verifyEqual(selected.QAmplitude,expected.QAmplitude,AbsTol=1e-13);"),
                     "once": explorer.pin("supportsClearingAndStableDeduplication", 'viewer.selectSamples("calibration",[4 2 4]);', "testCase.verifyEqual(viewer.exportSelected().OriginalRows,[4;2]);"),
                     "refused": [explorer.pin("failedSelectionLeavesPreviousSelectionIntact", "'patworks:plotting:UnknownInfluenceSample');"), explorer.pin("thresholdConventionCannotBeMixed", "'patworks:plotting:InfluenceThresholds');"), explorer.pin("ambiguousCrossCohortIDsRequireExplicitCohort", "'patworks:plotting:AmbiguousInfluenceSample');")],
                     "selector": explorer.pin("selectorPrefixKeepsPhysicalContributionCoordinates", "patworks.preprocessing.IndexSelector(Features=[8 2 5 1]), ...", "testCase.verifyEqual(selected.ModelInputXAxis,[900 910 940 970]);"),
                     "computed": explorer.pin("propagatesSelectionAxisWithoutPretendingPCAIsWavelengths", "patworks.decomposition.PCA(NumComponents=3), ...", "testCase.verifyEqual(selected.RawXAxis,900:10:980);", "testCase.verifySize(selected.ModelInputSpectra,[1 3]);"),
                     "X": X32.tolist(), "T": T32.tolist(), "axis": list(range(900, 990, 10)), "components": 3, "tol": 1e-12, "kept": [900, 910, 940, 970], "features": [8, 2, 5, 1], "errors": {"unknown": "patworks:plotting:UnknownInfluenceSample", "thresholds": "patworks:plotting:InfluenceThresholds", "ambiguous": "patworks:plotting:AmbiguousInfluenceSample"}},
        "carlo": {"source": carlo.pin("mccvOutlierMapSeparatesYAssaySpikeFromInliers", "y = X(:, 1:3) * [1.8; -1.2; 0.9] + 0.05 * randn(stream, 45, 1);", "y(2) = y(2) + 6.0;", "mccv = patworks.outliers.mccvOutlierMap(3, X, y, NumResamples=120, Seed=55, NJobs=1);", "testCase.verifyTrue(ismember(2, mccv.FlaggedIndices));", 'testCase.verifyTrue(ismember(mccv.Category(2), ["y-error-suspect","joint-outlier"]));', "testCase.verifyTrue(isgraphics(h.MeanCutoffLine));"),
                  "X": np.round(normal, 6).tolist(), "y": np.round(spiked, 6).tolist(), "components": 3, "resamples": 120, "seed": 55, "row": 2, "classes": ["y-error-suspect", "joint-outlier"]},
    }


def comparison_cases(root):
    """What the tests state of patworks.plot.comparison, plotPairedModelComparison and patworks.plot.permutation, and of DetectionPerformancePlot."""
    group, report, models, detection = (Source(root, f"{name}.m") for name in ("PlotApiGroupCTest", "PairedWorkflowReportTest", "PlotApiGroupDTest", "DetectionPerformanceTest"))
    noise = np.random.default_rng(5)
    n = 24
    observed = np.linspace(1, 10, n)
    paired, view, rule, real, linked = "comparisonUsesThePairedSummary", "plotsAndCSVDescribeTheSamePairs", "permutationCriticalValueMatchesThePValueRule", "permutationFromARealTest", "selectionLinksAcrossViewsAndClickPicksCorrectSpectrum"
    return {
        "paired": {"source": [group.pin("function [a, b] = pairedTables()", "observed = linspace(1, 10, n).';", 'batch = "B" + string(repelem((1:4).\', 6));', "observed + 0.4*randn(stream, n, 1)", "b.Predicted = observed + 0.25*randn(stream, n, 1);"),
                              group.pin(paired, 'ModelNames=["PLS", "SVR"], ...', 'NumBootstraps=200, BootstrapUnit="batch");', "testCase.verifyEqual(h.Data.ErrorA, abs(a.Predicted - a.Observed), AbsTol=1e-12);", "testCase.verifyEqual(h.Info.RMSEA, rmseA, RelTol=1e-12);", "testCase.verifyEqual(h.Info.DeltaRMSE, rmseB - rmseA, RelTol=1e-10);",
                                        "testCase.verifyEqual(h.Info.DeltaRMSELower, result.Intervals.Lower(row));", "testCase.verifyEqual(h.Axes.XLim, h.Axes.YLim);", 'testCase.verifyTrue(any(contains(string(h.Graphics.Metrics.String), "ΔRMSE")));', 'testCase.verifyEqual(groups.Info.Level, "batch");', "testCase.verifyTrue(issorted(groups.Data.DeltaRMSE));",
                                        "testCase.verifyEqual(groups.Data.DeltaRMSE(k), expected, AbsTol=1e-12);", "'patworks:plot:ComparisonResponse');")],
                   "ids": [f"P{k}" for k in range(1, n + 1)], "batch": [f"B{k // 6 + 1}" for k in range(n)], "observed": observed.tolist(), "a": (observed + 0.4 * noise.standard_normal(n)).tolist(), "b": (observed + 0.25 * noise.standard_normal(n)).tolist(),
                   "names": ["PLS", "SVR"], "bootstraps": 200, "tol": 1e-12, "deltaTol": 1e-10, "card": "ΔRMSE", "level": "batch", "error": "patworks:plot:ComparisonResponse"},
        "small": {"source": report.pin(view, 'a=table(["a";"b";"c"],["X";"X";"Y"],[3;4;5],[4;5;5], ...', "b=a; b.Predicted=[3;4;7];", 't.verifyEqual(v.Level,"batch");', "t.verifyEqual(v.DeltaRMSE,[-1;2]);", 't.verifyEqual(v.Labels,["X";"Y"]);'),
                  "ids": ["a", "b", "c"], "batch": ["X", "X", "Y"], "observed": [3, 4, 5], "a": [4, 5, 5], "b": [3, 4, 7], "level": "batch", "delta": [-1, 2], "labels": ["X", "Y"]},
        "permutation": {"source": [models.pin(rule, "nullScores = (1:19).' / 10;", 'for direction = ["maximize" "minimize"]', "for alpha = [0.05 0.1 0.2]", "result = struct('ObservedStatistic', 2.5, 'NullStatistics', nullScores, ...", "p = (1 + nnz(nullScores >= c + 1e-9)) / 20;", "p = (1 + nnz(nullScores <= c - 1e-9)) / 20;", "if p <= alpha + 1e-12", "testCase.verifyEqual(h.Info.CriticalValue, expected, AbsTol=1e-12);"),
                                   models.pin(real, "testCase.verifyEqual(sum(h.Data.Count), 19);", "testCase.verifyEqual(h.Info.CriticalValue, max(result.NullStatistics));", 'testCase.verifyTrue(any(contains(card, "19 permutations")));', "few.NullStatistics = result.NullStatistics(1:9);", "testCase.verifyTrue(isnan(short.Info.CriticalValue));", "testCase.verifyEmpty(short.Graphics.Critical);", "'patworks:plot:PermutationResult');")],
                        "observed": 2.5, "count": 19, "step": 0.1, "alphas": [0.05, 0.1, 0.2], "seed": 4, "few": 9, "error": "patworks:plot:PermutationResult"},
        "detection": {"source": detection.pin(linked, "rows = [12;37;12;18];", 'c = ["calibration";"calibration";"test";"test"];', "r = patworks.metrics.detectionPerformance([0;1;0;1],[0;3;4;1], ...", "Threshold=2,Cohort=c,OriginalRows=rows);", 't.verifyEqual(v.exportSelected().Outcome,"FP");', "t.verifyEqual(w.exportSelected().OriginalRow,12);", 't.verifyEqual(v.exportSelected().Outcome,"FN");'),
                      "truth": [0, 1, 0, 1], "scores": [0, 3, 4, 1], "threshold": 2, "cohort": ["calibration", "calibration", "test", "test"], "rows": [12, 37, 12, 18], "outcomes": {"2": "FP", "3": "FN"}, "error": "patworks:plotting:DetectionReport"},
    }


def class_cases(root):
    """What the tests state of patworks.plot.classScores and patworks.plot.confusion: three classes of ten spectra."""
    group = Source(root, "PlotApiGroupCTest.m")
    noise = np.random.default_rng(3)
    axis = np.arange(1000.0, 1491.0, 10.0)
    centres = np.array([np.exp(-(((axis - at) / 50) ** 2)) for at in (1100, 1250, 1400)])
    X = np.round(np.repeat(centres, 10, axis=0) + 0.03 * noise.standard_normal((30, len(axis))), 6)
    return {
        "source": group.pin("function setup", "centres = [exp(-((axis - 1100)/50).^2); exp(-((axis - 1250)/50).^2); ...", 'labels = repelem(["a"; "b"; "c"], 10);', "classX = centres(index, :) + 0.03*randn(stream, 30, numel(axis));"),
        "axis": axis.tolist(), "X": X.tolist(), "ids": [f"K{k}" for k in range(1, 31)], "classes": [name for name in "abc" for _ in range(10)], "components": 2,
        "simca": {"source": group.pin("classScoresForSIMCAUseTheDecisionRule", "max(diagnostics.ReducedQ(:, 1), diagnostics.ReducedT2(:, 1)), RelTol=1e-12);", "testCase.verifyEqual(h.Data.InB, diagnostics.Membership(:, 2));", "testCase.verifyEqual(h.Info.Limits, [1 1]);", 'testCase.verifyEqual(h.Info.Classes, ["a" "b"]);', "h.Info.NumOnlyA + h.Info.NumOnlyB + h.Info.NumBoth + h.Info.NumNeither, 30);",
                                      "testCase.verifyEqual(numel(h.Graphics.Limits), 2);", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Reduced distance to a");', '\'patworks:plot:Classes\');'), "limits": [1, 1], "pair": ["a", "b"], "xLabel": "Reduced distance to a", "tol": 1e-12, "error": "patworks:plot:Classes"},
        "far": {"source": group.pin("classScoresKeepEverySampleInsideTheAxes", "X(1, :) = 1e200;                    % Q overflows to Inf", 'for scale = ["none" "all" "auto"]', "testCase.verifyTrue(isinf(h.Data.DistanceA(1)), 'The data keeps the true distance.');", "testCase.verifyEqual(h.Info.NumOffScale, 1);", "testCase.verifyTrue(all(isfinite(xy), 'all'));", "testCase.verifyTrue(h.Axes.XLim(1) < 1 && h.Axes.XLim(2) > 1, 'The class limit is shown.');"), "value": 1e200, "scales": ["none", "all", "auto"]},
        "plsda": {"source": group.pin("classScoresForPLSDAUseCentroidDistances", 'h = patworks.plot.classScores(model, d, Classes=["c" "b"], LogScale="none", Visible="off");', "testCase.verifyEqual(h.Data.DistanceA, sqrt(sum((T - centroidC).^2, 2)), AbsTol=1e-10);", 'testCase.verifyEqual(h.Info.Kind, "PLSDA");', "testCase.verifyEmpty(h.Graphics.Limits);", "testCase.verifyEqual(h.Info.NumNearerA + h.Info.NumNearerB, 30);"), "pair": ["c", "b"], "tol": 1e-10, "kind": "PLSDA"},
        "confusion": {"source": [group.pin("confusionCountsPLSDAPredictions", "expected(i, j) = nnz(truth == classes(i) & predicted == classes(j));", "testCase.verifyEqual(h.Info.Accuracy, mean(truth == predicted), AbsTol=1e-12);", "testCase.verifyEqual(height(h.Data), 9);", "testCase.verifyEqual(h.Data.RowPercent(1), 100 * expected(1, 1) / 10, AbsTol=1e-12);", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Predicted class");', 'testCase.verifyEqual(string(h.Graphics.Colorbar.Label.String), "Share of true class (%)");'),
                                 group.pin("confusionKeepsClassesAbsentFromTheData", 'testCase.verifyEqual(h.Info.TrueClasses, "a");', 'testCase.verifyEqual(h.Info.PredictedClasses, ["a"; "b"; "c"]);', "testCase.verifyEqual(h.Info.Counts, [nnz(only) 0 0]);"),
                                 group.pin("confusionShowsSamplesSIMCARejects", "testCase.verifyGreaterThanOrEqual(h.Info.NumNotAssigned, 1);", 'testCase.verifyEqual(h.Info.PredictedClasses(end), "Not assigned");', "testCase.verifyEqual(size(h.Info.Counts), [3 4]);", "testCase.verifyEqual(sum(h.Info.Counts, 'all'), 31);", "'patworks:plot:NoClass');")],
                      "xLabel": "Predicted class", "scaleLabel": "Share of true class (%)", "last": "Not assigned", "outlier": 50, "error": "patworks:plot:NoClass"},
    }


def process_cases(root):
    """What the tests state of the figures of a process, of a transfer, of plans and of studies: trajectory, plotResidualControlChart, transfer, plotSpectralRegistration, designSpace, plotDesignSpace, landscape, plotChallenge and plotSpectralPrecision."""
    names = ("PlotApiGroupBTest", "PlotApiGroupCTest", "PlotApiGroupDTest", "PlotApiGroupETest", "PlotApiReviewFixesTest", "AuditPlotFixesTest", "PiecewiseRegistrationTest", "MonteCarloSuiteTest", "ModelChallengeTest", "SpectralPrecisionTest")
    times, group, models, maps, fixes, audit, piecewise, carlo, challenge, precision = (Source(root, f"{name}.m") for name in names)
    noise = np.random.default_rng(8)
    n = 40
    axis = np.arange(1000.0, 1291.0, 10.0)
    C = 0.2 + noise.random((n, 2))
    bands = np.array([np.exp(-(((axis - at) / 30) ** 2)) for at in (1080, 1200)])
    two = C @ bands + 0.01 * noise.standard_normal((n, len(axis)))
    residuals = np.concatenate([0.2 * noise.standard_normal(30), 0.2 * noise.standard_normal(15) + 0.9])
    ends, seen, runs = "trajectoryFollowsTimeAndGroups", "trajectoryShewhartOnPrecomputedResiduals", "trajectoryChartsRunPerGroup"
    joint, legend, drawn, study = "designSpaceMCAndPlotCaptureJointMultiCQACompliance", "plotShowsTheResponseCurveAndAlarmRates", "designSpaceDrawsRunsAndTheSurface", "landscapeReadsAStudyStructAndThreeWayArrays"
    grid = np.stack(np.meshgrid(np.linspace(50, 90, 5), np.linspace(100, 300, 5)), axis=-1).transpose(1, 0, 2).reshape(-1, 2)
    responses = np.column_stack([98 - 0.015 * (grid[:, 0] - 70) ** 2 - 0.0004 * (grid[:, 1] - 200) ** 2 + 0.25 * noise.standard_normal(25), 0.8 + 0.03 * (grid[:, 0] - 50) + 0.08 * noise.standard_normal(25)])
    return {
        "trajectory": {
            "time": {"source": times.pin(ends, "reversed = d.rows(30:-1:1);", "testCase.verifyEqual(h.Data.SampleID, string(d.SampleID));   % sorted by Time again", "testCase.verifyEqual(h.Data.Predicted, predict(testCase.Model, d), AbsTol=1e-12);", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Time (min)");', 'testCase.verifyEqual(string(h.Axes.YLabel.String), "Predicted API (mg)");'),
                     "tol": 1e-12, "xLabel": "Time (min)", "yLabel": "Predicted API (mg)"},
            "groups": {"source": times.pin(ends, 'testCase.verifyEqual(string(grouped.Graphics.Legend.String), ["1" "2" "3" "Reference"]);', "testCase.verifyEqual(first.RowNumber, (3:3:30).');", 'testCase.verifyEqual(string(ordered.Axes.XLabel.String), "Sample order");', "testCase.verifyEmpty(ordered.Graphics.References);"),
                       "legend": ["1", "2", "3"], "first": list(range(3, 31, 3)), "xLabel": "Sample order"},
            "ewma": {"source": times.pin("trajectoryEwmaMatchesClosedForm", "lambda = 0.3;", "width = 3 * sqrt(lambda/(2 - lambda) * (1 - (1 - lambda).^(2*k)));", "testCase.verifyEqual(h.Data.EWMA, target + s*smoothed, AbsTol=1e-10);", "testCase.verifyEqual(h.Data.UpperLimit, target + s*width, AbsTol=1e-10);", "testCase.verifyEqual(h.Data.Alarm, abs(smoothed) > width);"), "lambda": 0.3, "tol": 1e-10},
            "cusum": {"source": times.pin("trajectoryCusumAlarms", "ChartReference=1:10, Visible=\"off\");", "positive = max(0, positive + z - 0.5);", "negative = min(0, negative + z + 0.5);", "testCase.verifyEqual(h.Info.ReferenceCount, 10);", "testCase.verifyEmpty(h.Graphics.Limits);"), "reference": 10},
            "shewhart": {"source": models.pin(seen, "residuals = [0.2*randn(stream, 30, 1); 0.2*randn(stream, 15, 1) + 0.9];", "testCase.verifyEqual(h.Data.UpperLimit, repmat(3*s, 45, 1), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.Alarm, abs(residuals) > 3*s);", "testCase.verifyEqual(h.Graphics.Centre.Value, 0);", "testCase.verifyEqual(numel(h.Graphics.Limits), 2);", 'testCase.verifyEqual(string(counted.Axes.YLabel.String), "Value");'),
                         "residuals": residuals.tolist(), "reference": 30, "target": 0, "tol": 1e-12, "xLabel": "Sample order", "yLabel": "Value"},
            "values": {"source": models.pin("trajectoryPrecomputedPredictionsMatchTheModel", "testCase.verifyEqual(fromValues.Data.EWMA, fromModel.Data.EWMA, AbsTol=1e-12);", 'testCase.verifyEqual(string(fromValues.Axes.Subtitle.String), "synthetic (n = 30)");', "first = p(1:max(2, ceil(numel(p)/2)));", "testCase.verifyError(@() patworks.plot.trajectory(predictions(1:5), d, Visible=\"off\"), ...", "'patworks:plot:Prediction');"), "subtitle": "synthetic (n = 30)", "error": "patworks:plot:Prediction", "specimens": 10},
            "runs": {"source": [fixes.pin("function d = twoResponses()", "C = 0.2 + rand(stream, n, 2);", "Y = [10 * C(:, 1), 5 * C(:, 2)] + 0.02 * randn(stream, n, 2);", 'Y=Y, ResponseNames=["API", "Moisture"], ResponseUnits=["mg", "%"], ...'), fixes.pin(runs, "samples.Time = mod((0:39).', 10);   % time restarts in every batch of 10", "target = mean(p(1:5));     % the first half of the run", "testCase.verifyEqual(h.Data.EWMA(inGroup), target + s * smoothed, AbsTol=1e-10);")],
                     "axis": axis.tolist(), "X": np.round(two, 6).tolist(), "Y": np.round(C * [10, 5] + 0.02 * noise.standard_normal((n, 2)), 6).tolist(), "responseNames": ["API", "Moisture"], "responseUnits": ["mg", "%"], "calibration": 30, "length": 10, "lambda": 0.3, "tol": 1e-10},
            "skipped": {"source": audit.pin("trajectorySkipsGroupsWithoutAReferenceSpread", "p = [1; 2; 3; 4; 5; 6; 5; 5; 5; 7; 8; 9; 4];", 'batchName = [repmat("A", 6, 1); repmat("B", 6, 1); "C"];', 'testCase.verifyEqual(h.Info.SkippedGroups, ["B"; "C"]);', "testCase.verifyEqual(h.Info.Target(1), 2, AbsTol=1e-12);", "testCase.verifyEqual(h.Data.LowerLimit(inA), repmat(-1, 6, 1), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.Alarm(inA), [false; false; false; false; false; true]);", "testCase.verifyEqual(h.Info.NumAlarms, 1);"),
                        "values": [1, 2, 3, 4, 5, 6, 5, 5, 5, 7, 8, 9, 4], "batch": ["A"] * 6 + ["B"] * 6 + ["C"], "names": ["B", "C"], "target": 2, "scale": 1, "limits": [-1, 5], "alarms": [False] * 5 + [True], "tol": 1e-12},
        },
        "transfer": {
            "paired": {"source": [group.pin("function [primary, secondary, transferred, Xp, Xs] = transferSets(d)", "Xs = 1.04 * Xp + 0.02 + 0.002*randn(stream, size(Xp));", "order = [3 1 2 8 7 6 5 4];"),
                                  group.pin("transferPairsBySampleIDAndReportsReduction", 'testCase.verifyEqual(h.Info.Pairing, "SampleID");', "testCase.verifyEqual(h.Data.Mean(1, :), mean(before, 1), AbsTol=1e-12);", "testCase.verifyEqual(h.Data.SD(2, :), std(after, 0, 1), AbsTol=1e-12);", "testCase.verifyEqual(h.Info.RMSBefore, sqrt(mean(before.^2, 'all')), RelTol=1e-12);", 'testCase.verifyEqual(string(h.Axes.YLabel.String), "Signal difference");', "testCase.verifyEqual(height(spectraView.Data), 2 * primary.NumSamples);", "testCase.verifyTrue(isnan(spectraView.Info.RMSAfter));", "'patworks:plot:TransferPairs');")],
                       "rows": 8, "order": [3, 1, 2, 8, 7, 6, 5, 4], "gain": 1.04, "offset": 0.02, "noise": np.round(0.002 * noise.standard_normal((8, 50)), 7).tolist(), "left": np.round(0.002 * noise.standard_normal((8, 50)), 7).tolist(), "tol": 1e-12, "yLabel": "Signal difference", "error": "patworks:plot:TransferPairs"},
            "matrix": {"source": audit.pin("transferredMatrixFollowsTheSampleIDPairing", "A = (1:5).' * (1:8);", "shuffled = [3 1 5 2 4];", "testCase.verifyEqual(h.Info.RMSBefore, 0.5, AbsTol=1e-12);", "testCase.verifyEqual(h.Info.RMSAfter, 0, AbsTol=1e-12);", "testCase.verifyEqual(h.Info.Reduction, 100, AbsTol=1e-9);"), "order": [3, 1, 5, 2, 4], "offset": 0.5, "tol": 1e-12},
        },
        "registration": {"source": piecewise.pin("diagnosticPlotShowsFailedAnchor", "row(m.XAxis>=7 & m.XAxis<=13) = 0;", "t.verifyFalse(d.ValidRows);", "t.verifyNotEmpty(findall(fig,'Type','text','String','missing'));"), "from": 7, "to": 13, "status": "missing"},
        "designSpace": {
            "surface": {"source": group.pin(drawn, 'schema = patworks.doe.FactorSchema(["Temperature", "pH"], Bounds=[20 80; 4 8], ...', "y = 50 + 5*z(:, 1) - 3*z(:, 2);", 'testCase.verifyEqual(h.Data.Replicates(plan.RunTypes == "center"), [3; 3; 3]);', "testCase.verifyEqual(h.Data.Predicted, y, AbsTol=1e-9);", "testCase.verifyEqual(h.Info.ResponseRange, [42 58], AbsTol=1e-9);", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Temperature (degC)");', 'testCase.verifyEqual(string(h.Axes.YLabel.String), "pH");', "testCase.verifyEqual(numel(h.Graphics.Legend.String), 2);", "testCase.verifyEmpty(pointsOnly.Graphics.Surface);", "'patworks:plot:DesignFactors');"),
                        "names": ["Temperature", "pH"], "bounds": [[20, 80], [4, 8]], "units": ["degC", ""], "center": 3, "coefficients": [50, 5, -3], "range": [42, 58], "tol": 1e-9, "xLabel": "Temperature (degC)", "yLabel": "pH", "error": "patworks:plot:DesignFactors"},
            "probability": {"source": carlo.pin(joint, 'Bounds=[50 90; 100 300], Units=["degC","rpm"]);', "y1 = 98 - 0.015*(runs.Temperature - 70).^2 - 0.0004*(runs.Speed - 200).^2 + 0.25*randn(stream, 25, 1);", "ds = patworks.doe.designSpaceMC(rsm, [95 102; 0.5 1.7], ...", "[fig, ax, h] = patworks.plotting.plotDesignSpace(ds, DesignRuns=runs, Visible=\"off\");", "testCase.verifyTrue(isgraphics(h.Boundary));"),
                            "names": ["Temperature", "Speed"], "bounds": [[50, 90], [100, 300]], "units": ["degC", "rpm"], "runs": grid.tolist(), "y": np.round(responses, 6).tolist(), "specs": [[95, 102], [0.5, 1.7]], "options": {"gridSize": 25, "numSimulations": 2000, "minProbability": 0.9, "responseNames": ["Assay", "Impurity"], "seed": 77}},
        },
        "landscape": {
            "image": {"source": maps.pin("landscapeDrawsAPixelMap", "Z = reshape(1:48, 6, 8);", "Z(2, 5) = NaN;", 'testCase.verifyEqual(h.Info.Kind, "image");', "testCase.verifyEqual(h.Info.Range, [1 48]);", "testCase.verifyEqual(h.Data.Y, (1:6).');", 'testCase.verifyEqual(string(h.Axes.YDir), "reverse");', 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Pixel column");', 'testCase.verifyEqual(string(h.Axes.YLabel.String), "Pixel row");', 'testCase.verifyTrue(contains(string(h.Axes.Subtitle.String), "1 missing"));'),
                      "rows": 6, "cols": 8, "gap": [2, 5], "range": [1, 48], "xLabel": "Pixel column", "yLabel": "Pixel row", "subtitleHas": "1 missing"},
            "diverging": {"source": maps.pin("landscapeDivergingMapIsCentredAndUniform", "Z = [-2 1 0.5; 0 1.5 -1];", "h = patworks.plot.landscape(Z, XAxis=[300 310 320], YAxis=[250 255], ...", 'testCase.verifyEqual(h.Info.Kind, "spectral");', "testCase.verifyEqual(h.Info.ColorLimits, [-2 2]);", 'testCase.verifyEqual(string(h.Axes.YDir), "normal");', "testCase.verifyEqual(fixed.Info.ColorLimits, [-5 5]);"), "Z": [[-2, 1, 0.5], [0, 1.5, -1]], "xAxis": [300, 310, 320], "yAxis": [250, 255], "limits": [-2, 2], "fixed": [-5, 5]},
            "mask": {"source": maps.pin("landscapeOutlinesMaskedPixelsInCoral", "mask(2, 3) = true;", "testCase.verifyEqual(nnz(isfinite(x)), 8);          % four edges of one pixel", "testCase.verifyEqual([min(x) max(x)], [2.5 3.5]);", "testCase.verifyEqual([min(y) max(y)], [1.5 2.5]);", "testCase.verifyEqual(nnz(isfinite(pair.Graphics.Mask.XData)), 12);", "'patworks:plot:Mask');"), "size": [4, 5], "at": [2, 3], "x": [2.5, 3.5], "y": [1.5, 2.5], "points": [8, 12], "error": "patworks:plot:Mask"},
            "study": {"source": maps.pin(study, "T = reshape(1:(4*5*4), 4, 5, 4);", "'Axes', {{1:4, 300:10:340, 250:5:265}}, ...", "'AxisUnits', [\"sample code\", \"nm\", \"nm\"], 'SampleIDs', [\"a\"; \"b\"; \"c\"; \"d\"]);", "testCase.verifyEqual(h.Data.Values, reshape(T(3, :, :), 5, 4));", 'testCase.verifyEqual(string(h.Axes.XLabel.String), "Excitation (nm)");', 'testCase.verifyEqual(string(h.Axes.Title.String), "Landscape of sample c");', 'testCase.verifyTrue(contains(string(h.Axes.Subtitle.String), "toy (n = 4)"));', "testCase.verifyTrue(all(levels > h.Info.Range(1) & levels < h.Info.Range(2)));", "moved = patworks.plot.landscape(permute(T, [2 3 1]), Sample=2, SampleMode=3, Visible=\"off\");", "'patworks:plot:Sample');"),
                      "tensor": np.arange(1, 81).reshape(4, 5, 4, order="F").reshape(-1).tolist(), "shape": [4, 5, 4], "axes": [[1, 2, 3, 4], [300, 310, 320, 330, 340], [250, 255, 260, 265]], "modeNames": ["sample", "emission", "excitation"], "axisUnits": ["sample code", "nm", "nm"], "sampleIds": ["a", "b", "c", "d"], "name": "toy",
                      "third": np.arange(1, 81).reshape(4, 5, 4, order="F")[2].tolist(), "second": np.arange(1, 81).reshape(4, 5, 4, order="F")[1].tolist(), "xLabel": "Excitation (nm)", "yLabel": "Emission (nm)", "title": "Landscape of sample c", "subtitleHas": "toy (n = 4)", "colour": "Intensity", "error": "patworks:plot:Sample"},
            "uneven": {"source": maps.pin("landscapeHandlesUnevenAxesAndRejectsBadInput", "Z = magic(4);", "h = patworks.plot.landscape(Z, XAxis=[1 2 4 8], YAxis=1:4, Visible=\"off\");", "testCase.verifyEqual(h.Axes.XLim, [0.5 10]);", "'patworks:plot:Landscape');", "'patworks:plot:Axis');", "'patworks:plot:ColorLimits');"), "Z": [[16, 2, 3, 13], [5, 11, 10, 8], [9, 7, 6, 12], [4, 14, 15, 1]], "xAxis": [1, 2, 4, 8], "xLimits": [0.5, 10], "errors": {"input": "patworks:plot:Landscape", "axis": "patworks:plot:Axis", "limits": "patworks:plot:ColorLimits"}},
        },
        "challenge": {"source": challenge.pin(legend, '["MaxAbsChange" "Limit 0.1" "Failed, silent or partly silent (no alarm)"]);', "testCase.verifyEqual(curve.YData(:), r.Summary.CriterionValue);", "testCase.verifyEqual(r.Summary.FailureRate, [1; 0; 1]);", "testCase.verifyEqual(r.Summary.AlarmRate, [0; 0; 0]);", "testCase.verifyEmpty(findall(response, 'Type', 'constantregion'));", "testCase.verifyEqual(region.Value, [0 0.25]);", "testCase.verifyNumElements(findall(response, 'Type', 'constantregion'), 2);", "testCase.verifyEqual(marker.XData(:), [-3; -2; 2; 3]);", '"MaxAbsChange, 0.95 quantile of 3 repeats (judged)" ...', '\'Visible\', "off"), "patworks:validation:InvalidChallengeResult");'),
                      "failureRate": [1, 0, 1], "alarmRate": [0, 0, 0], "passes": [0, 0.25], "abstained": [-3, -2, 2, 3], "repeats": {"X": [[1, 2, 3, 4], [0, 1, 0, 1], [2, 2, 1, 1]], "b": [1, -1, 2, 0.5], "severity": [0.01, 0.02], "limit": 1, "numRepeats": 3}, "error": "patworks:validation:InvalidChallengeResult"},
        "precision": {"source": [precision.pin("plotShowsSourcesPlanningAndContrast", 'rr = assess([X;X*1.5],[study;other],Model=[1;0],TargetSD=3,NumSimulations=20);', "t.verifyEqual(numel(findall(f,'Type','axes')),3);", "'patworks:validation:PrecisionResult');", "'patworks:validation:Condition');", "t.verifyEqual(numel(findall(h,'Type','axes')),2);"), precision.pin("function [X,study] = nestedStudy", "study"), next_floor(precision)],
                      "gain": 1.5, "model": [[1], [0]], "targetSD": 3, "numSimulations": 20, "errors": {"result": "patworks:validation:PrecisionResult", "condition": "patworks:validation:Condition"}},
    }


def next_floor(source):
    """The test whose figure has no floor: its name stands above the line that says so."""
    line = next(k for k, text in enumerate(source.lines) if "% The plot skips the missing floor." in text)
    test = next(source.lines[k].split("function ")[1].split("(")[0] for k in range(line, 0, -1) if source.lines[k].strip().startswith("function "))
    return source.pin(test, "% The plot skips the missing floor.", "t.verifyEqual(numel(findall(f,'Type','constantline')),1);")


def array(value):
    """A list as MATLAB reads it: a matrix goes down its columns."""
    flat = np.array(value["data"], dtype=object)
    for key in ("positiveInfIndices", "negativeInfIndices"):
        if value[key]:
            sys.exit(f"{key} in the drawn cases: give them a form here")
    flat[[k - 1 for k in value["nanIndices"]]] = None
    return flat.reshape(value["shape"], order="F").tolist()


def drawn_cases(root):
    files = ["tests/fixtures/plotting_reference.json", "tests/fixtures/plotting_diagnostics_reference.json"]
    fixture, more = (json.loads((root / file).read_text()) for file in files)
    if any(fixture["metadata"][key] != more["metadata"][key] for key in ("sourceCommit", "matplotlibVersion")):
        sys.exit("the two files were drawn from another source")
    names = {
        "PredictedVsActualPlot": ("X", "Y", "IdealX"), "YResidualsPlot": ("X", "Y", "BandLower", "BandUpper"), "QQPlot": ("X", "Y", "Slope", "Intercept", "RValue", "ReferenceX", "ReferenceY"),
        "ResidualDistributionPlot": ("Edges", "Counts", "Mean", "Std", "Skewness", "Kurtosis", "NormalX", "NormalY"),
    }
    cases = [
        {"name": case["name"], "className": case["className"], "inputs": [array(value) for value in case["inputs"]], "options": json.loads(case["optionsJson"]),
         "renderOptions": json.loads(case["renderOptionsJson"]), "legend": case["legend"], **({"excluded": array(case["data"]["ExcludedRegions"])} if case["className"] == "FeatureSelectionPlot" else {}), "lines": [{"label": line["label"], "x": array(line["x"]), "y": array(line["y"])} for line in case["lineData"]],
         "points": [array(points) for points in case["scatterData"]], "ellipses": [{**ellipse, "center": array(ellipse["center"])} for ellipse in case["ellipses"]]}
        for case in fixture["cases"] if case["className"] in CLASSES
    ] + [
        {"name": case["name"], "className": case["className"], "inputs": [array(value) for value in case["inputs"]], "options": json.loads(case["optionsJson"]), "renderOptions": json.loads(case["renderOptionsJson"]),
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
        "spectra": spectra, "correlation": correlation_cases(root, spectra["data"]), "loadings": loading_cases(root), "uses": uses_cases(root, spectra["data"]), "plans": plans_cases(root, spectra["data"]), "later": later_cases(root), "scores": scores_cases(root), "predicted": predicted_cases(root),
        "residuals": residuals_cases(root), "agreement": agreement_cases(root), "qq": qq_cases(root), "distribution": distribution_cases(root), "intervals": intervals_cases(root), "inner": inner_cases(root),
        "outliers": outlier_cases(root),
        "compared": comparison_cases(root), "classes": class_cases(root), "process": process_cases(root),
        "drawn": drawn_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/plots_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")).replace('{"name":', '\n{"name":') + "\n")
    print(f"wrote {target.name}: {len(out['spectra']['cases'])} cases of spectra, {len(out['correlation'])} of correlation, {len(out['loadings']) - 1} of loadings, {len(out['uses'])} of what a model uses, {len(out['plans'])} of plans and searches, {len(out['later'])} of the later families, {len(out['scores'])} of scores, {len(out['predicted'])} of predicted, {sum(len(out[name]) for name in ('residuals', 'agreement', 'qq', 'distribution', 'intervals', 'inner'))} of what is made of residuals and scores, {len(out['outliers'])} of outliers, {len(out['compared']) + 5} of comparisons and classes, {sum(len(value) if name in ('trajectory', 'transfer', 'designSpace', 'landscape') else 1 for name, value in out['process'].items())} of processes and studies, {len(out['drawn']['cases'])} drawn; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

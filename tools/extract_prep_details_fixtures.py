#!/usr/bin/env python3
"""Copy what PATworks' tests expect beside the numbers of preprocessing steps
into one fixture: the warnings of a zero divisor, of variables without a scale
and of values below 0, the range that holds no channel, and the lambda of a
WhittakerFilter.

    python3 -I tools/extract_prep_details_fixtures.py /path/to/patworks

The path is a git checkout of PATworks; everything is read from the commit
below. Every case quotes MATLAB lines that must occur verbatim in its test
(their line numbers are recorded), so an upstream change stops the script
instead of leaving a stale fixture. Positions are 0-based here.

Not transcribed: the intensities of 0 and below that become Inf or NaN
(logsWarnForNonpositiveInputs, invalidLogsStayReal): PATworks warns and passes
them on, a chain here refuses them, and `refused` says what for.

Writes crates/patworks-core/tests/fixtures/prep_details_patworks.json, read by
tools/check_prep_details.mjs.
"""
import json
import math
import pathlib
import re
import subprocess
import sys

COMMIT = "004e1f4"
OUT = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/prep_details_patworks.json"


def source(name, test, *snippets):
    """The place of a test whose lines `snippets` are; it stops where one is gone."""
    run = subprocess.run(["git", "-C", sys.argv[1], "show", f"{COMMIT}:tests/{name}"], capture_output=True, text=True)
    if run.returncode:
        sys.exit(run.stderr.strip())
    lines = run.stdout.splitlines()
    heads = [k for k, line in enumerate(lines) if line.strip().startswith("function ")]
    start = next((k for k in heads if re.search(rf"\b{test}\s*(\(|$)", lines[k])), None)
    if start is None:
        sys.exit(f"{name}: {test} not found")
    end = next((k for k in heads if k > start), len(lines))
    found = []
    for snippet in snippets:
        hit = next((k for k in range(start, end) if snippet in lines[k]), None)
        if hit is None:
            sys.exit(f"{name}:{test}: line not found: {snippet}")
        found.append(hit + 1)
    return {"file": f"tests/{name}", "test": test, "lines": found, "matlab": list(snippets)}


ID = "patworks:preprocessing:"
warnings = [
    {
        "source": source("RemainingNormalizationTest.m", "robustMinimumPercentileWarnsForZeroSpread", "RNV(Percentile=0)", "model.fitTransform([1 2 3])", "'patworks:preprocessing:ZeroRobustSpread'"),
        "step": {"op": "RNV", "Percentile": 0}, "X": [[1, 2, 3]], "id": ID + "ZeroRobustSpread", "rows": [0],
    },
    {
        "source": source("RemainingNormalizationTest.m", "zeroBandFactorsWarnInsteadOfScaling", "BandNormalizer(End=-1)", "model.fitTransform([0 0 10])", "'patworks:preprocessing:ZeroBandFactor'"),
        "step": {"op": "BandNormalizer", "End": -1, "PositionUnits": "index"}, "X": [[0, 0, 10]], "id": ID + "ZeroBandFactor", "rows": [0],
    },
    {
        "source": source("AxisAndBugFixesTest.m", "zeroPeakLeavesTheSpectrumUnscaled", "X = [1 0 3; 2 4 6];", "PeakNormalizer(Point=2)", "'patworks:preprocessing:ZeroPeakFactor'", "[1 0 3; 0.5 1 1.5], AbsTol=1e-14"),
        "step": {"op": "PeakNormalizer", "Point": 1, "PositionUnits": "index"}, "X": [[1, 0, 3], [2, 4, 6]], "id": ID + "ZeroPeakFactor", "rows": [0],
        "expected": [[1, 0, 3], [0.5, 1, 1.5]], "absTol": 1e-14,
    },
    {
        "source": source("ScalingTest.m", "paretoWarnsForConstantFeatures", "ParetoScaler()", "model.fit([1 2; 1 4])", "'patworks:preprocessing:ConstantFeatures'"),
        "step": {"op": "ParetoScaler"}, "X": [[1, 2], [1, 4]], "id": ID + "ConstantFeatures", "rows": [],
    },
    {
        "source": source("PhysicsTest.m", "negativeKubelkaMunkFollowsRealNumpyFormula", 'InputUnit="kubelka_munk",OutputUnit="reflectance"', "step.fitTransform([-3 -1 0])", "[-2-sqrt(3) NaN 1],AbsTol=1e-13"),
        "step": {"op": "IntensityConverter", "InputUnit": "kubelka_munk", "OutputUnit": "reflectance"}, "X": [[-3, 0]], "id": ID + "NonPhysicalInput", "rows": [0],
        "expected": [[-2 - math.sqrt(3), 1]], "absTol": 1e-13,
    },
]
refused = [
    {
        "source": source("PhysicsTest.m", "invalidLogsStayReal", 'InputUnit="transmittance",OutputUnit="absorbance"', "step.fitTransform([0 -1 1])", "[Inf NaN 0],AbsTol=1e-14"),
        "step": {"op": "IntensityConverter", "InputUnit": "transmittance", "OutputUnit": "absorbance"}, "X": [[0, -1, 1]], "at": 0, "value": 0,
    },
    {
        "source": source("PhysicsTest.m", "negativeKubelkaMunkFollowsRealNumpyFormula", "step.fitTransform([-3 -1 0])", "[-2-sqrt(3) NaN 1],AbsTol=1e-13"),
        "step": {"op": "IntensityConverter", "InputUnit": "kubelka_munk", "OutputUnit": "reflectance"}, "X": [[-3, -1, 0]], "at": 1, "value": -1,
    },
]
quiet = [
    {
        "source": source("AxisAndBugFixesTest.m", "smallScaleDataIsNormalizedNotSkipped", "X = 1e-6 * (1 + rand(", "BandNormalizer(Start=2, End=6)", "verifyWarningFree(@() fitTransform(band, X))"),
        "step": {"op": "BandNormalizer", "Start": 1, "End": 5, "PositionUnits": "index"}, "scale": 1e-6,
    },
]
window = {
    "source": source("SpectralDataTest.m", "rowAndColumnSubsetsStayAligned", "win = d.window(1100, 1300);", "verifyEqual(win.Axis, [1100 1200 1300])", "verifyEqual(win.X, d.X(:,2:4))", "verifyError(@() d.window(5000, 6000), 'patworks:data:EmptyWindow')"),
    "axis": [1000, 1100, 1200, 1300, 1400], "from": 1100, "to": 1300, "columns": [1, 2, 3], "empty": [5000, 6000], "id": "patworks:data:EmptyWindow",
}
whittaker = {
    "fixed": {
        "source": source("SmoothingExtensionsTest.m", "numericLambdaMatchesClosedForm", "WhittakerFilter(Lambda=100)", "verifyEqual(fitted.FittedLambda, 100)", "verifyEqual(lambdas, [100; 100])", "verifyEmpty(criteria)"),
        "lambda": 100, "lambdas": [100, 100],
    },
    "own": {
        "source": source("SmoothingExtensionsTest.m", "autoLambdaOutputsUseChosenLambda", "verifyTrue(isnan(perSpectrum.FittedLambda))", "transform(fixed, X(row, :)), AbsTol=1e-10", "verifyTrue(ismember(shared.FittedLambda, shared.LambdaGrid))", "verifyEqual(transform(shared, X), transform(fixed, X))"),
        "absTol": 1e-10,
    },
    "noisier": {"source": source("SmoothingExtensionsTest.m", "gcvChoosesLargerLambdaForNoisierData", "noisySignals(0.01, 1, 300)", "noisySignals(0.1, 1, 300)", "verifyGreaterThan(lambdas(2), lambdas(1))", "verifySize(criteria, [1 numel(fitted.LambdaGrid)])"), "noise": [0.01, 0.1]},
}
inverse = {
    "source": source("ScalingTest.m", "paretoInvertsTransformation", "X = [1 2; 3 6; 4 8];", "ParetoScaler(P=0.3)", "verifyEqual(restored, X, AbsTol=1e-13)"),
    "step": {"op": "ParetoScaler", "P": 0.3}, "X": [[1, 2], [3, 6], [4, 8]], "absTol": 1e-13,
}
fitted = {
    "source": source("ScalingTest.m", "paretoUsesPopulationDeviation", "X = [1 2; 3 6];", "verifyEqual(model.Mean, [2 4], AbsTol=1e-14)", "verifyEqual(model.Scale, [1 sqrt(2)], AbsTol=1e-14)"),
    "step": {"op": "ParetoScaler"}, "X": [[1, 2], [3, 6]], "mean": [2, 4], "scale": [1, math.sqrt(2)], "absTol": 1e-14,
}
through = {"source": source("CoreRefactorParityTest.m", "pipelineAndCompositionEndToEndParity", "patworks.preprocessing.MSC()", "SavGol(Window=7, PolyOrder=2, Derivative=1)", "patworks.preprocessing.StandardScaler()", "PLS(NumComponents=3, Scale=false)", "fittedReg.transformThrough(Xtest, 3)"), "components": 3}
OUT.write_text(json.dumps({"commit": COMMIT, "warnings": warnings, "refused": refused, "quiet": quiet, "window": window, "whittaker": whittaker, "inverse": inverse, "fitted": fitted, "through": through}, indent=1) + "\n")
print(f"wrote {OUT.name}")

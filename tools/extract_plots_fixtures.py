#!/usr/bin/env python3
"""Copy what PATworks' tests state of its plots into one fixture.

    python3 -I tools/extract_plots_fixtures.py /path/to/patworks

Two sources:

  tests     PlotApiTest, PlotApiReviewFixesTest, AuditPlotFixesTest and
            PlottingTest: labels, legends, the numbers of a plot's Data and
            Info, errors. Every case quotes MATLAB lines that must occur
            verbatim (their line numbers are recorded), so an upstream change
            stops this script instead of leaving a stale fixture. Their
            spectra are a formula plus MATLAB's randn, which is not
            available: here the noise is NumPy's, and what a test compares
            with numbers of its own data (a mean) is computed from these data
            by NumPy.
  drawn     tests/fixtures/plotting_reference.json: the lines and the legends
            that Matplotlib drew for the source PATworks was ported from,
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

CLASSES = ["SpectraPlot"]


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


def array(value):
    """A list as MATLAB reads it: a matrix goes down its columns."""
    flat = np.array(value["data"], dtype=float)
    for key, number in (("nanIndices", np.nan), ("positiveInfIndices", np.inf), ("negativeInfIndices", -np.inf)):
        if value[key]:
            sys.exit(f"{key} in the drawn cases: give them a form here ({number})")
    return flat.reshape(value["shape"], order="F").tolist()


def drawn_cases(root):
    fixture = json.loads((root / "tests/fixtures/plotting_reference.json").read_text())
    cases = [
        {"name": case["name"], "className": case["className"], "inputs": [array(value) for value in case["inputs"]], "options": json.loads(case["optionsJson"]),
         "renderOptions": json.loads(case["renderOptionsJson"]), "legend": case["legend"], "lines": [{"label": line["label"], "x": array(line["x"]), "y": array(line["y"])} for line in case["lineData"]]}
        for case in fixture["cases"] if case["className"] in CLASSES
    ]
    return {"file": "tests/fixtures/plotting_reference.json", "sourceCommit": fixture["metadata"]["sourceCommit"], "matplotlib": fixture["metadata"]["matplotlibVersion"], "cases": cases}


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks", "patworksCommit": commit, "licence": "MIT, Copyright (c) 2026 JeppeHagedorn",
        "note": "Written by tools/extract_plots_fixtures.py: what PATworks' tests state of its plots. The noise of the data is NumPy's in place of MATLAB's randn.",
        "spectra": spectra_cases(root), "drawn": drawn_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/plots_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")).replace('{"name":', '\n{"name":') + "\n")
    print(f"wrote {target.name}: {len(out['spectra']['cases'])} cases of spectra, {len(out['drawn']['cases'])} drawn; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

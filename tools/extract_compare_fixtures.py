#!/usr/bin/env python3
"""Pin what the page's comparison and van der Voet rule take from PATworks.

    python3 -I tools/extract_compare_fixtures.py /path/to/patworks

PATworks' Compare and Model windows (patworks.app.Compare, patworks.app.Model)
have no numeric oracle: their tests state each leaderboard column as an
expression of the data and the public API's predictions. This script copies
what those expressions need into one JSON fixture and pins every piece to
the MATLAB lines it comes from (which must occur verbatim, so an upstream
change stops the script):

- the default recipes (Compare.defaultRecipes) and the rule (alpha, tail,
  groups) of Compare.candidateSummary;
- the columns' definitions and tolerances (AppCompareTest,
  crossValidationMatchesThePublicApi);
- exampleData(), the tests' 20 deterministic spectra (the formula evaluated
  here), with the replicate SampleIDs and folds of AppModelTest,
  replicateScansStayInOneDefaultSplit;
- the numeric cases of RandomizationTestTest the rule relies on: tails,
  replicates that flip together, random patterns.

Writes crates/patworks-core/tests/fixtures/compare_patworks.json, read by
tools/check_compare.mjs and tools/make_compare_reference.py.
"""
import json
import math
import pathlib
import subprocess
import sys

import numpy as np


def pin(root, path, *snippets):
    """The 1-based lines of `path` where each snippet occurs, in order."""
    lines = (root / path).read_text().splitlines()
    found = []
    start = 0
    for snippet in snippets:
        hit = next((k for k in range(start, len(lines)) if snippet in lines[k]), None)
        if hit is None:
            sys.exit(f"{path}: line not found (in order): {snippet}")
        found.append(hit + 1)
        start = hit
    return {"file": path, "lines": found, "matlab": list(snippets)}


def example_data():
    axis = np.linspace(1100, 2300, 61)
    sample = np.arange(1, 21, dtype=float)[:, None]
    y = 1 + 0.25 * sample + 0.1 * np.sin(sample)
    X = (y * np.exp(-((axis - 1500) / 120) ** 2)
         + (0.5 + 0.3 * np.cos(sample)) * np.exp(-((axis - 1900) / 80) ** 2)
         + 0.02 * sample + 1e-3 * np.sin(3 * sample) * (axis - 1100) / 1200)
    return X, axis, y[:, 0]


def main():
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    compare = "+patworks/+app/Compare.m"
    app_test = "tests/AppCompareTest.m"
    model_test = "tests/AppModelTest.m"
    random_test = "tests/RandomizationTestTest.m"
    X, axis, y = example_data()
    specimens = [math.ceil(k / 2) for k in range(1, 21)]
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB lines named in each source.",
        "rule": {
            "source": pin(root, compare, "VanDerVoetAlpha = 0.05", "[~, best] = min(rmsecv);",
                          "for k = 1:best - 1", 'groupArgs{:}, Tail="left");',
                          "if test.PValue >= obj.VanDerVoetAlpha", "chosen = k;"),
            "defaults": pin(root, "+patworks/+metrics/randomizationTest.m",
                            "mustBeGreaterThanOrEqual(options.NumPermutations, 99)} = 1999",
                            "mustBeLessThanOrEqual(options.Seed, 4294967295)} = 2300"),
            "alpha": 0.05, "tail": "left", "numPermutations": 1999, "seed": 2300,
        },
        "recipes": {
            "source": pin(root, compare, 'names = ["None", "SNV", "MSC", "SG 1st deriv.", "SNV + SG 1st deriv."];',
                          "derivative = patworks.preprocessing.SavGol(Window=15, PolyOrder=2, Derivative=1);"),
            "names": ["None", "SNV", "MSC", "SG 1st deriv.", "SNV + SG 1st deriv."],
            # The same as tokens of the page's preprocessing grammar.
            "tokens": ["none", "snv", "msc", "sg(15,2,1)", "snv>sg(15,2,1)"],
        },
        "columns": {
            "source": pin(root, app_test,
                          "testCase.verifyEqual(board.Rank, (1:5).');",
                          "testCase.verifyTrue(issorted(board.RMSECV));",
                          "testCase.verifyEqual(row.RMSECV, best, RelTol=1e-12);",
                          "testCase.verifyEqual(row.BiasCV, mean(p - y), AbsTol=1e-12);",
                          "testCase.verifyEqual(row.R2CV, 1 - sum((y - p) .^ 2) / sum((y - mean(y)) .^ 2), AbsTol=1e-12);",
                          "testCase.verifyEqual(board.ReferenceSD, repmat(std(y), 5, 1), RelTol=1e-12);",
                          "testCase.verifyEqual(board.RPDCV, std(y) ./ board.RMSECV, RelTol=1e-10);"),
            "tolerances": {"rmsecvRel": 1e-12, "biasCvAbs": 1e-12, "r2cvAbs": 1e-12, "referenceSDRel": 1e-12, "rpdcvRel": 1e-10},
        },
        "exampleData": {
            "source": pin(root, app_test, "axisValues = linspace(1100, 2300, 61);", "y = 1 + 0.25 * sample + 0.1 * sin(sample);",
                          "X = y .* exp(-((axisValues - 1500) / 120) .^ 2) + ...",
                          "(0.5 + 0.3 * cos(sample)) .* exp(-((axisValues - 1900) / 80) .^ 2) + ...",
                          "0.02 * sample + 1e-3 * sin(3 * sample) .* (axisValues - 1100) / 1200;"),
            "X": X.tolist(), "axis": axis.tolist(), "y": y.tolist(),
        },
        "replicates": {
            "source": pin(root, model_test, 'ids = "S" + ceil((1:20).\' / 2);',
                          'makeSplits(20, Method="venetian", NumFolds=5, Groups=ids);',
                          't = patworks.metrics.randomizationTest(y, oof(k), oof(best), Groups=ids, Tail="left");',
                          "if t.PValue >= 0.05"),
            "ids": [f"S{k}" for k in specimens],
            # Venetian blinds over the specimens: both scans of one in the same fold.
            "foldIds": [(k - 1) % 5 for k in specimens],
        },
        "randomization": [
            {
                "source": pin(root, random_test, "function tailsCountOneSideOnly", "predictionB = sqrt([1; 2; 3; 4]);",
                              'swapped = patworks.metrics.randomizationTest(y, predictionB, predictionA, Tail="left");',
                              "testCase.verifyEqual(better.PValue, 1, AbsTol=1e-12);",
                              "testCase.verifyEqual(swapped.PValue, 1/16, AbsTol=1e-12);"),
                "y": [0] * 4, "a": [0] * 4, "b": np.sqrt([1, 2, 3, 4]).tolist(),
                "cases": [{"options": {"tail": "left"}, "pValue": 1, "absTol": 1e-12},
                          {"options": {"tail": "left"}, "swap": True, "pValue": 1 / 16, "absTol": 1e-12}],
            },
            {
                "source": pin(root, random_test, "function groupsFlipReplicatesTogether", "predictionB = sqrt([1; 1; 2; 2; 3; 3]);",
                              'specimen = ["a"; "a"; "b"; "b"; "c"; "c"];', "Groups=[7 7 2 2 5 5]);",
                              "testCase.verifyEqual(grouped.NumUnits, 3);", "testCase.verifyEqual(grouped.PValue, 2/8, AbsTol=1e-12);",
                              "testCase.verifyEqual(numeric.PValue, 2/8, AbsTol=1e-12);"),
                "y": [0] * 6, "a": [0] * 6, "b": np.sqrt([1, 1, 2, 2, 3, 3]).tolist(),
                "cases": [{"options": {"groups": ["a", "a", "b", "b", "c", "c"]}, "numUnits": 3, "pValue": 2 / 8, "absTol": 1e-12},
                          {"options": {"groups": [7, 7, 2, 2, 5, 5]}, "numUnits": 3, "pValue": 2 / 8, "absTol": 1e-12},
                          {"options": {}, "numUnits": 6, "pValue": 2 / 64, "absTol": 1e-12}],
            },
            {
                "source": pin(root, random_test, "function randomPatternsForManyUnits",
                              "R = patworks.metrics.randomizationTest(y, zeros(30, 1), ones(30, 1));",
                              "testCase.verifyEqual(R.PValue, 1/2000, AbsTol=1e-15);"),
                "y": [0] * 30, "a": [0] * 30, "b": [1] * 30,
                "cases": [{"options": {}, "numUnits": 30, "pValue": 1 / 2000, "absTol": 1e-15}],
            },
        ],
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/compare_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

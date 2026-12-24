#!/usr/bin/env python3
"""Transcribe PATworks' tests of exact ranks, distances and limits in extreme cases into one fixture.

    python3 -I tools/extract_ranks_fixtures.py /path/to/patworks

Pinned to PATworks commit b882c28: the script stops when the checkout is at
another commit, and every case quotes MATLAB lines that must occur verbatim
in the test it comes from (their line numbers are recorded), so an upstream
change stops the script instead of leaving a stale fixture.

Sources in the PATworks repository (tests/):
  ConformalExpansionTest.m             a coverage that a rank reaches exactly
                                       gives that rank, not the next
  BatchMonitorTest.m                   the same for a limit from the
                                       monitor's own calibration rows
  PLSModelTest.m                       classes close together, far from the
                                       mean of the scores
  CalibrationTransferDiagnosticsTest.m limitOfDetection with error rates down
                                       to 1e-20
  KNNAndDiscriminantTest.m             neighbours of stored rows and beside a
                                       very distant row
  RandomizationTestTest.m              p-values in units of 1e-200 to 1e200
  AuditNumericsFixesTest.m             Q limits in units of 1e-100 to 1e100
  OutliersTest.m                       limits that are undefined

The jackknife+ ranks of NativeBootstrapTest are in uncertainty_patworks.json
(tools/extract_uncertainty_fixtures.py). The data are the tests' own
formulas, evaluated here; the expected numbers are the values the tests
assert.

Writes crates/patworks-core/tests/fixtures/ranks_patworks.json, read by
crates/patworks-core/tests/ranks_reference.rs and tools/check_ranks.mjs.
"""
import json
import math
import pathlib
import re
import subprocess
import sys

import numpy as np
from scipy.special import erfinv

COMMIT = "b882c28"


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        heads = [k for k, line in enumerate(self.lines) if line.strip().startswith("function ")]
        start = next((k for k in heads if re.search(rf"\b{test}\s*(\(|$)", self.lines[k])), None)
        if start is None:
            sys.exit(f"{self.name}: {test} not found")
        end = next((k for k in heads if k > start), len(self.lines))
        found = []
        for snippet in snippets:
            hit = next((k for k in range(start, end) if snippet in self.lines[k]), None)
            if hit is None:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hit + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1]).resolve()
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "--short=7", "HEAD"],
                          capture_output=True, text=True, check=True).stdout.strip()
    if head != COMMIT:
        sys.exit(f"PATworks checkout is at {head}, this script is pinned to {COMMIT}")
    conformal = Source(root, "ConformalExpansionTest.m")
    monitor = Source(root, "BatchMonitorTest.m")
    pls = Source(root, "PLSModelTest.m")
    transfer = Source(root, "CalibrationTransferDiagnosticsTest.m")
    knn = Source(root, "KNNAndDiscriminantTest.m")
    signs = Source(root, "RandomizationTestTest.m")
    audit = Source(root, "AuditNumericsFixesTest.m")
    outliers = Source(root, "OutliersTest.m")

    t = np.linspace(-1, 1, 20)
    coverage = {
        "source": conformal.pin("attainableCoverageUsesItsOwnRank",
                                "wrapper = patworks.regression.SplitConformalRegressor(template(),Coverage=.55);",
                                "fitted = wrapper.fitCalibration(X,y,zeros(99,size(X,2)),(1:99).');",
                                "[~,~,~,above] = fitted.predictInterval(query,Coverage=.55+eps(.55));",
                                "testCase.verifyEqual(exact.QuantileRank,55);", "testCase.verifyEqual(above.QuantileRank,56);"),
        "data": conformal.pin("data", "t = linspace(-1,1,20).';", "X = [t,t.^2]; y = 2*t;"),
        "X": np.column_stack([t, t ** 2]).tolist(), "y": (2 * t).tolist(), "components": 1, "Xcal": [[0.0, 0.0]] * 99,
        "ycal": list(range(1, 100)), "ranks": [[0.55, 55], [0.55 + math.ulp(0.55), 56]],
    }
    t = np.arange(1.0, 101)
    own_rows = {
        "source": monitor.pin("limitRankIsExactForDecimalConfidence", "t=(1:100).'; X=[sin(t) cos(1.7*t) sin(2.3*t)+.1*t];",
                              "monitor=fit(patworks.monitoring.BatchMonitor(NumComponents=1,Confidence=.55, ...",
                              "LimitMethod=\"resubstitution\"),X);", "testCase.verifyEqual(monitor.QLimit,ordered(55));",
                              "testCase.verifyGreaterThan(ordered(56),ordered(55));"),
        "X": np.column_stack([np.sin(t), np.cos(1.7 * t), np.sin(2.3 * t) + 0.1 * t]).tolist(),
        "numComponents": 1, "confidence": 0.55, "position": 55,
    }
    a = 1e9
    classes = {
        "source": pls.pin("classesCloseTogetherFarFromTheMeanStayApart", "a = 1e9;", "X = [a-1; a+1; a+3; a+5; -2*a; -2*a-8];",
                          "model = fit(patworks.classification.PLSDA(NumComponents=1), X, [1; 1; 2; 2; 3; 3]);",
                          "testCase.verifyEqual(labels, 2);", "testCase.verifyEqual(decisions, [-4, 0, -3*a-8], AbsTol=1e-12);",
                          "testCase.verifyEqual(probabilities, [exp(-4), 1, 0]/(1 + exp(-4)), AbsTol=1e-13);"),
        "X": [[a - 1], [a + 1], [a + 3], [a + 5], [-2 * a], [-2 * a - 8]], "labels": [1, 1, 2, 2, 3, 3], "query": [[a + 4]],
        "label": 2, "decisions": [-4, 0, -3 * a - 8], "decisionTol": 1e-12,
        "probabilities": [math.exp(-4) / (1 + math.exp(-4)), 1 / (1 + math.exp(-4)), 0], "probabilityTol": 1e-13,
    }
    x = np.column_stack([np.arange(-3.0, 4), [1, -2, 1, 0, 1, -2, 1]])
    detection = {
        "source": transfer.pin("lodKeepsSmallErrorProbabilities", "for tail=[.05 1e-12 1e-20]",
                               "SpectralVariance=.04,ResponseVariance=.09,Multiplier=[],Alpha=tail,Beta=tail);",
                               "testCase.verifyEqual(.5*erfc(actual.Multiplier/2/sqrt(2)),tail,RelTol=1e-12);"),
        "data": transfer.pin("calibrationData", "X=[(-3:3)',[1;-2;1;0;1;-2;1]];Y=5+X*[2;.5];"),
        "X": x.tolist(), "y": (5 + x @ np.array([2, 0.5])).tolist(), "spectralVariance": 0.04, "responseVariance": 0.09,
        "tails": [0.05, 1e-12, 1e-20], "relTol": 1e-12,
    }
    t = np.arange(1.0, 61)[:, None]
    stored = np.sin(t * np.arange(1, 10) * 0.37) + np.cos(t * np.arange(1, 10) * 0.11)
    neighbours = {
        "source": knn.pin("identicalAndCloseRowsKeepTheirDistances", "X = sin(t*(1:9)*0.37) + cos(t*(1:9)*0.11);",
                          "model = fit(patworks.regression.KNN(NumNeighbors=3, DistanceWeight=\"inverse\"), X, t);",
                          "testCase.verifyEqual(index(:, 1), t);", "testCase.verifyEqual(distance(:, 1), zeros(60, 1));",
                          "testCase.verifyEqual(model.predict(X), t);", "x = [0; 1; 2; 3; 4; 1e10];",
                          "neighborSearch([3.8; 1.25], x, 2, \"euclidean\");", "testCase.verifyEqual(index, [5 4; 2 3]);",
                          "testCase.verifyEqual(distance, [0.2 0.8; 0.25 0.75], AbsTol=1e-14);"),
        "stored": stored.tolist(), "y": t[:, 0].tolist(), "k": 3,
        "x": [[0], [1], [2], [3], [4], [1e10]], "query": [[3.8], [1.25]],
        "index": [[5, 4], [2, 3]], "distance": [[0.2, 0.8], [0.25, 0.75]], "absTol": 1e-14,
    }
    randomization = {
        "source": signs.pin("pValueDoesNotDependOnTheUnits", "units = [1 1e-200 1e154 1e200];",
                            "R = patworks.metrics.randomizationTest(zero, zero, repmat(units, 6, 1));",
                            "testCase.verifyEqual(R.PValue, repmat(2/64, size(units)));",
                            "testCase.verifyEqual(R.ScoreB, units, RelTol=1e-14);",
                            "testCase.verifyEqual(R.Difference(3), 1e308, RelTol=1e-14);"),
        "units": [1, 1e-200, 1e154, 1e200], "rows": 6, "pValue": 2 / 64, "difference": [2, 1e308], "relTol": 1e-14,
    }
    z95 = 1.6448536269514722
    q_limits = {
        "source": audit.pin("qLimitsStayDefinedInExtremeUnits", "X = [3 0; -3 0; 0 1; 0 -1];",
                            "box = (2/3)*2*erfinv(0.95)^2;", "z95 = 1.6448536269514722;",
                            "jackson = (2/3)*(1 - 2/9 + z95*sqrt(2/9))^3;", "for scale = [1 1e-100 1e-50 1e50 1e100]",
                            "testCase.verifyEqual(a.CriticalValue/scale^2, jackson, RelTol=1e-12);",
                            "testCase.verifyEqual(b.CriticalValue/scale^2, box, RelTol=1e-12);",
                            "testCase.verifyEqual(predict(a, scale*[0 1; 0 5]), [1; -1]);"),
        "X": [[3, 0], [-3, 0], [0, 1], [0, -1]], "components": 1, "units": [1, 1e-100, 1e-50, 1e50, 1e100],
        "box": 2 / 3 * 2 * float(erfinv(0.95)) ** 2, "jackson": 2 / 3 * (1 - 2 / 9 + z95 * math.sqrt(2 / 9)) ** 3,
        "relTol": 1e-12, "rows": [[0, 1], [0, 5]], "beyond": [False, True],
    }
    undefined = {
        "source": outliers.pin("undefinedLimitsWarnInsteadOfAcceptingSilently", "X = [-2 0; -1 0; 1 0; 2 0];",
                               "testCase.verifyEqual(predictResiduals(q, [0 5]), 25, AbsTol=1e-12);",
                               "testCase.verifyWarning(@() predict(q, [0 5]), 'patworks:outliers:UndefinedDecision');",
                               "testCase.verifyWarning(@() predict(distance, [0 0]), 'patworks:outliers:UndefinedDecision');",
                               "testCase.verifyWarningFree(@() predict(q, [0 5]));"),
        "example": outliers.pin("pcaExample", "X = [-2 -1;-2 1;2 -1;2 1];"),
        "line": [[-2, 0], [-1, 0], [1, 0], [2, 0]], "row": [[0, 5]], "q": 25, "absTol": 1e-12,
        "defined": [[-2, -1], [-2, 1], [2, -1], [2, 1]], "id": "patworks:outliers:UndefinedDecision",
    }
    out = {
        "_comment": f"Generated by tools/extract_ranks_fixtures.py from PATworks {COMMIT}; do not edit.",
        "coverage": coverage, "ownRows": own_rows, "classes": classes, "detection": detection,
        "neighbours": neighbours, "randomization": randomization, "qLimits": q_limits, "undefined": undefined,
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/ranks_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

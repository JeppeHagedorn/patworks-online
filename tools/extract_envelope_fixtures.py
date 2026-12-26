#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of PredictorEnvelope into one fixture.

    python3 -I tools/extract_envelope_fixtures.py /path/to/patworks

PATworks has no table of numbers for this model: its tests
(tests/Calibration016Test.m) state data by formula, a closed form
(coefficients 1.5 and -1.5; ordinary least squares at full dimension), a rank,
a falling objective and an error. This script transcribes them. Every case
quotes MATLAB lines that must occur verbatim in the test (their line numbers
are recorded), so an upstream change stops the script instead of leaving a
stale fixture. The least-squares values are recomputed here from the test's
own expression with NumPy.

Not transcribed: PersistenceAndMigrationTest and the like (files of MATLAB).

Writes crates/patworks-core/tests/fixtures/envelope_patworks.json, read by
crates/patworks-core/tests/envelope.rs and tools/check_envelope.mjs.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np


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


def cases(root):
    src = Source(root, "Calibration016Test.m")
    helper = src.pin("function [x,y] = example()", "a=(1:32)'; x=[sin(a),cos(2*a),mod(a,5)]; y=x*[2;-.4;1]+.1*cos(a);")
    a = np.arange(1.0, 33.0)
    x = np.column_stack([np.sin(a), np.cos(2 * a), np.mod(a, 5)])
    y = x @ np.array([2, -0.4, 1]) + 0.1 * np.cos(a)
    design = np.column_stack([np.ones(len(a)), x])
    # ndgrid(-4:4): the first index runs within a column, and (:) takes the columns.
    d, s = (g.ravel() for g in np.meshgrid(np.arange(-4.0, 5.0), np.arange(-4.0, 5.0), indexing="ij"))
    out = [
        {
            "name": "a small signal under a large nuisance",
            "source": src.pin("envelopeFindsSmallSignalUnderLargeNuisance",
                              "a = (-4:4)'; [s,d]=ndgrid(a,a); x = [100*s(:)+d(:),100*s(:)-d(:)];", "y = 7+3*d(:);",
                              "m = patworks.regression.PredictorEnvelope(Dimension=1);",
                              "t.verifyEqual(m.predict(x),y,AbsTol=1e-6);", "t.verifyEqual(m.Coefficients,[1.5;-1.5],AbsTol=1e-6);",
                              "t.verifyEqual(m.Basis'*m.Basis,1,AbsTol=1e-10);"),
            "X": np.column_stack([100 * s + d, 100 * s - d]).tolist(), "y": (7 + 3 * d).tolist(), "options": {"dimension": 1},
            "expect": {"predictions": (7 + 3 * d).tolist(), "predictionsTol": 1e-6, "coefficients": [1.5, -1.5], "coefficientsTol": 1e-6, "basisTol": 1e-10},
        },
        {
            "name": "at full dimension it is ordinary least squares",
            "source": src.pin("fullEnvelopeEqualsLeastSquares",
                              "m = patworks.regression.PredictorEnvelope(Dimension=3,NumBasis=3);",
                              "t.verifyEqual(m.predict(x),[ones(length(y),1) x]*([ones(length(y),1) x]\\y),AbsTol=1e-8);",
                              "t.verifySize(m.transform(x),[length(y) 3]);",
                              "t.verifyEqual(getFeatureNamesOut(m),\"envelope\"+string(0:2));") | {"helper": helper},
            "X": x.tolist(), "y": y.tolist(), "options": {"dimension": 3, "numBasis": 3},
            "expect": {"predictions": (design @ np.linalg.lstsq(design, y, rcond=None)[0]).tolist(), "predictionsTol": 1e-8, "names": ["envelope0", "envelope1", "envelope2"]},
        },
        {
            "name": "directions below the resolution of the covariance are dropped",
            "source": src.pin("envelopeDropsDirectionsBelowCovarianceResolution",
                              "[x,y]=example(); x=[x,1e-12*sin((1:length(y))'*.31)];",
                              "m=patworks.regression.PredictorEnvelope(Dimension=2,NumBasis=4);",
                              "t.verifyEqual(m.TrainingRank,3);", "t.verifyTrue(all(isfinite(m.predict(x))));",
                              "t.verifyLessThanOrEqual(diff(m.ObjectivePath),zeros(numel(m.ObjectivePath)-1,1));") | {"helper": helper},
            "X": np.column_stack([x, 1e-12 * np.sin(a * 0.31)]).tolist(), "y": y.tolist(), "options": {"dimension": 2, "numBasis": 4},
            "expect": {"trainingRank": 3},
        },
        {
            "name": "more dimensions than the spectra have rank",
            "source": src.pin("responseAndRankValidated", "e = patworks.regression.PredictorEnvelope(Dimension=3,NumBasis=3);",
                              "t.verifyError(@()e.fit(x(:,[1 1 1]),y),'patworks:regression:Rank');") | {"helper": helper},
            "X": x[:, [0, 0, 0]].tolist(), "y": y.tolist(), "options": {"dimension": 3, "numBasis": 3}, "error": "patworks:regression:Rank",
        },
    ]
    return out


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "cases": cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/envelope_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['cases'])} cases; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

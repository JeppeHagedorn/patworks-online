#!/usr/bin/env python3
"""Copy the numbers of PATworks' tests of its detection functions into one fixture.

    python3 -I tools/extract_imaging_fixtures.py /path/to/patworks

The tests state small data and closed forms. This script transcribes them;
every case quotes MATLAB lines that must occur verbatim in the test (their
line numbers are recorded), so an upstream change stops the script instead of
leaving a stale fixture. NaN is written as null. Rows of the port are counted
from 0.

Writes crates/patworks-core/tests/fixtures/imaging_patworks.json, read by
crates/patworks-core/tests/imaging.rs and tools/check_imaging.mjs.
"""
import json
import math
import pathlib
import subprocess
import sys


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if test in line and "function" in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        end = next((k for k in range(start + 1, len(self.lines)) if self.lines[k].strip().startswith("function ")), len(self.lines))
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, end) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def similarity(root):
    src = Source(root, "SpectralSimilarityTest.m")
    huge, tiny = sys.float_info.max, sys.float_info.min  # realmax, realmin
    return [
        {
            "name": "SAM: signed cosines, NaN without a direction",
            "source": src.pin("samReturnsSignedSampleByTargetCosines", "X = [1 0; -1 0; 3 4; 0 0];", "targets = [1 0; 0 1; 0 0];",
                              "testCase.verifyEqual(actual,[1 0 NaN;-1 0 NaN;.6 .8 NaN;NaN NaN NaN], ...", "AbsTol=1e-14);",
                              "testCase.verifyEqual(details.UndefinedSamples,[false; false; false; true]);", "testCase.verifyEqual(details.UndefinedTargets,[false; false; true]);"),
            "X": [[1, 0], [-1, 0], [3, 4], [0, 0]], "targets": [[1, 0], [0, 1], [0, 0]],
            "scores": [[1, 0, None], [-1, 0, None], [0.6, 0.8, None], [None, None, None]], "tolerance": 1e-14,
            "undefinedSamples": [False, False, False, True], "undefinedTargets": [False, False, True],
        },
        {
            "name": "GSAM: the covariance of the clutter, spectra through the origin",
            "source": src.pin("gsamUsesClutterCovarianceThroughOrigin", "clutter = [4 8; 0 8; 2 9; 2 7];",
                              "[1 1],[1 0],Method=\"gsam\",Clutter=clutter,Regularization=0);", "testCase.verifyEqual(score,1/sqrt(5),AbsTol=1e-14);", "testCase.verifyEqual(details.Center,[0 0]);"),
            "X": [[1, 1]], "targets": [[1, 0]], "options": {"method": "gsam", "regularization": 0}, "clutter": [[4, 8], [0, 8], [2, 9], [2, 7]],
            "scores": [[1 / math.sqrt(5)]], "tolerance": 1e-14, "center": [0, 0],
        },
        {
            "name": "ACE: both centred on the mean of the clutter, which has no direction itself",
            "source": src.pin("aceCentersBothSpectraAndReportsMeanAsUndefined", "clutter = [6 8; 2 8; 4 9; 4 7];", "[5 9; 3 7; 4 8],[5 8; 4 8], ...",
                              "Method=\"ace\",Clutter=clutter,Regularization=0);", "testCase.verifyEqual(scores,[1/sqrt(5) NaN; -1/sqrt(5) NaN; NaN NaN], ...", "AbsTol=1e-13);",
                              "testCase.verifyEqual(details.Center,[4 8],AbsTol=1e-14);", "testCase.verifyEqual(details.UndefinedSamples,[false; false; true]);",
                              "testCase.verifyEqual(details.UndefinedTargets,[false; true]);"),
            "X": [[5, 9], [3, 7], [4, 8]], "targets": [[5, 8], [4, 8]], "options": {"method": "ace", "regularization": 0}, "clutter": [[6, 8], [2, 8], [4, 9], [4, 7]],
            "scores": [[1 / math.sqrt(5), None], [-1 / math.sqrt(5), None], [None, None]], "tolerance": 1e-13, "center": [4, 8],
            "undefinedSamples": [False, False, True], "undefinedTargets": [False, True],
        },
        {
            "name": "GSAM: the ridge keeps directions the clutter does not show",
            "source": src.pin("regularizationRetainsUnobservedDirections", "clutter = [-2 0 0; 2 0 0];", "X = [1 0 0; 0 1 0; -1 -1 0];",
                              "score = patworks.detection.spectralSimilarity(X,[1 1 0], ...", "Method=\"gsam\",Clutter=clutter,Regularization=.25);",
                              "testCase.verifyEqual(score,[sqrt(1/6);sqrt(5/6);-1],AbsTol=1e-14);"),
            "X": [[1, 0, 0], [0, 1, 0], [-1, -1, 0]], "targets": [[1, 1, 0]], "options": {"method": "gsam", "regularization": 0.25}, "clutter": [[-2, 0, 0], [2, 0, 0]],
            "scores": [[math.sqrt(1 / 6)], [math.sqrt(5 / 6)], [-1]], "tolerance": 1e-14,
        },
        {
            "name": "ACE on a clutter that does not vary: the centred cosine",
            "source": src.pin("regularizedConstantClutterGivesOrdinaryCenteredCosine", "score = patworks.detection.spectralSimilarity([4 5],[3 5], ...",
                              "Method=\"ace\",Clutter=repmat([3 4],3,1));", "testCase.verifyEqual(score,1/sqrt(2),AbsTol=1e-14);"),
            "X": [[4, 5]], "targets": [[3, 5]], "options": {"method": "ace"}, "clutter": [[3, 4]] * 3, "scores": [[1 / math.sqrt(2)]], "tolerance": 1e-14,
        },
        {
            "name": "SAM: the largest and the smallest numbers have a direction",
            "source": src.pin("largeAndSmallAmplitudesHaveTheSameDirection", "[realmax -realmax; realmin -realmin],[1 -1]);", "testCase.verifyEqual(score,[1;1],AbsTol=1e-14);"),
            "X": [[huge, -huge], [tiny, -tiny]], "targets": [[1, -1]], "scores": [[1], [1]], "tolerance": 1e-14,
        },
        {
            "name": "GSAM without a ridge on a clutter of too few directions",
            "source": src.pin("singularUnregularizedCovarianceIsRejected", "call = @() patworks.detection.spectralSimilarity([1 1],[1 -1], ...",
                              "Method=\"gsam\",Clutter=[0 0; 2 2],Regularization=0);", "testCase.verifyError(call,'patworks:detection:SingularClutter');"),
            "X": [[1, 1]], "targets": [[1, -1]], "options": {"method": "gsam", "regularization": 0}, "clutter": [[0, 0], [2, 2]], "error": "patworks:detection:SingularClutter",
        },
        {
            "name": "ACE without a clutter",
            "source": src.pin("weightedComparisonRequiresIndependentClutterInput", "call = @() patworks.detection.spectralSimilarity([1 2],[2 1],Method=\"ace\");",
                              "testCase.verifyError(call,'patworks:detection:SimilarityClutter');"),
            "X": [[1, 2]], "targets": [[2, 1]], "options": {"method": "ace"}, "error": "patworks:detection:SimilarityClutter",
        },
        {
            "name": "targets of another width",
            "source": src.pin("mismatchedSpectralWidthIsRejected", "call = @() patworks.detection.spectralSimilarity([1 2],[2 1 2]);",
                              "testCase.verifyError(call,'patworks:detection:SimilarityWidth');"),
            "X": [[1, 2]], "targets": [[2, 1, 2]], "error": "patworks:detection:SimilarityWidth",
        },
    ]


def unmixing(root):
    # (reshape(x, [h w p]) is a cube whose pixels, column by column, are the rows of x.)
    src = Source(root, "Hyperspectral016Test.m")
    return [
        {
            "name": "pure pixels recovered, mixtures reconstructed",
            "source": src.pin("purePixelsRecoveredAndMixturesReconstructed", "x=[1 0 0;0 1 0;0 0 1;.2 .3 .5;.1 .7 .2;0 .4 .6]; cube=reshape(x,[2 3 3]);",
                              "u=patworks.detection.unmixSuccessiveProjection(cube,3);", "t.verifyEqual(sort(u.PixelIndices(:)),(1:3)');",
                              "t.verifyEqual(c*u.Endmembers,x,AbsTol=1e-7);", "t.verifyEqual(sum(c,2),ones(6,1),AbsTol=1e-9);", "t.verifyGreaterThanOrEqual(min(c,[],'all'),-1e-10);"),
            "X": [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.2, 0.3, 0.5], [0.1, 0.7, 0.2], [0, 0.4, 0.6]], "imageSize": [2, 3], "count": 3,
            "sortedPixels": [0, 1, 2], "reconstructionTol": 1e-7,
        },
        {
            "name": "a pixel outside the mask gets no fractions",
            "source": src.pin("maskAndDegenerateEndmembers", "x=[1 0;0 1;.4 .6;10 10]; mask=logical([1 1;1 0]);",
                              "u=patworks.detection.unmixSuccessiveProjection(reshape(x,[2 2 2]),2,Mask=mask);", "t.verifyTrue(all(isnan(u.Abundances(2,2,:)),'all'));"),
            "X": [[1, 0], [0, 1], [0.4, 0.6], [10, 10]], "imageSize": [2, 2], "count": 2, "mask": [True, True, True, False], "withoutFractions": [3],
        },
        {
            "name": "an image of one spectrum has no two endmembers",
            "source": src.pin("maskAndDegenerateEndmembers", "t.verifyError(@()patworks.detection.unmixSuccessiveProjection(ones(2,3,4),2), ...", "'patworks:detection:Rank');"),
            "X": [[1] * 4] * 6, "imageSize": [2, 3], "count": 2, "error": "patworks:detection:Rank",
        },
        {
            "name": "a large common baseline leaves two fractions as they are",
            "source": src.pin("commonSpectralBaselinePreservesTwoMaterialFractions", "spectra=[101 100;100 101;100.25 100.75;100.8 100.2];",
                              "result=patworks.detection.unmixSuccessiveProjection(reshape(spectra,[2 2 2]),2);", "t.verifyEqual(fractions*result.Endmembers,spectra,AbsTol=1e-9);",
                              "t.verifyTrue(result.Converged);"),
            "X": [[101, 100], [100, 101], [100.25, 100.75], [100.8, 100.2]], "imageSize": [2, 2], "count": 2, "reconstructionTol": 1e-9,
        },
    ]


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "similarity": similarity(root),
        "unmixing": unmixing(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/imaging_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {', '.join(f'{len(v)} {k}' for k, v in out.items() if isinstance(v, list))} cases; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

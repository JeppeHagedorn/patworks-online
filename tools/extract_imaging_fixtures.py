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


def mixture_scene(src):
    """The spectra of the tests' mixtureScene(), which its formulas give: 188 of background, two targets, a mixture of both, and another material."""
    source = src.pin("[X,T] = mixtureScene()", "background = ones(1,10)/10;", "T = [1 2 8 5 1 1 2 2 1 1; 1 2 5 7 2 1 1 2 1 1];", "T = T./sum(T,2);", "unknown = [1 1 1 1 1 1 1 1 7 14];", "unknown = unknown/sum(unknown);",
                     "baseRows = (1:188)';", "a = 0.012*sin(baseRows*0.67);", "b = 0.009*cos(baseRows*0.41);", "noise = 0.0007*sin(baseRows*0.21)*(unknown-background);",
                     "X = background + a.*(T(1,:)-background) + b.*(T(2,:)-background) + noise;", "X = [X;0.54*background+0.46*T(1,:);0.59*background+0.41*T(2,:); ...",
                     "0.49*background+0.29*T(1,:)+0.22*T(2,:);0.48*background+0.52*unknown];")
    level = 1 / 10
    targets = [[1, 2, 8, 5, 1, 1, 2, 2, 1, 1], [1, 2, 5, 7, 2, 1, 1, 2, 1, 1]]
    targets = [[v / sum(row) for v in row] for row in targets]
    unknown = [v / 21 for v in [1, 1, 1, 1, 1, 1, 1, 1, 7, 14]]
    spectra = []
    for r in range(1, 189):
        a, b, noise = 0.012 * math.sin(r * 0.67), 0.009 * math.cos(r * 0.41), 0.0007 * math.sin(r * 0.21)
        spectra.append([level + a * (s - level) + b * (t - level) + noise * (u - level) for s, t, u in zip(*targets, unknown)])
    for own, first, second, other in [(0.54, 0.46, 0, 0), (0.59, 0, 0.41, 0), (0.49, 0.29, 0.22, 0), (0.48, 0, 0, 0.52)]:
        spectra.append([own * level + first * s + second * t + other * u for s, t, u in zip(*targets, unknown)])
    return {"source": source, "X": spectra, "targets": targets}


def target_detection(root):
    """What the tests of iterativeTargetDetection and applyTargetDetection state of that scene. tools/check_imaging.mjs has the calls, by these names; the tolerances are the tests'."""
    src = Source(root, "IterativeTargetDetectionTest.m")
    tests = [
        ("jointContributionsMatchIndependentActiveSetOracle", {"contributions": 2e-8, "q": 5e-11}, "ClutterComponents=1,Method=method,MaxCondition=10,MaxIterations=1);",
         "testCase.verifyEqual(result.Contributions,expected,AbsTol=2e-8);", "testCase.verifyEqual(result.QResiduals,bestResidual,AbsTol=5e-11);"),
        ("scoreAndConcentrationAreInvariantToRowIntensity", {"contributions": 5e-10, "scores": 2e-7}, "scaled = X.*linspace(0.18,3.4,size(X,1))';", "targets.*[3.1;0.27],ClutterComponents=1,Method=\"els\");",
         "testCase.verifyEqual(rescaled.Contributions,original.Contributions,AbsTol=5e-10);", "testCase.verifyEqual(rescaled.Scores,original.Scores,AbsTol=2e-7);",
         "testCase.verifyEqual(rescaled.Classifications,original.Classifications);", "testCase.verifyEqual(rescaled.ModelClutterMask,original.ModelClutterMask);"),
        ("rectangularCubeAndRegionPreserveOriginalRows", {"contributions": 3e-10, "scores": 2e-7}, "cube = reshape(X,12,16,[]);", "mask(2:3:10,2:4:14) = false;",
         "testCase.verifyEqual(image.Contributions(rows,:),subset.Contributions,AbsTol=3e-10);", "testCase.verifyEqual(image.Scores(rows,:),subset.Scores,AbsTol=2e-7);"),
        ("targetLikeAndUnmodeledPixelsTakeDifferentRoutes", {}, "firstTarget = size(X,1)-3;", "testCase.verifyTrue(all(result.Classifications(anomaly,:)==\"no-call\"));",
         "testCase.verifyGreaterThan(nnz(all(result.Classifications==\"clutter\",2)),100);", "testCase.verifyEqual(conservative.ModelClutterMask,result.ModelClutterMask);"),
        ("iterationBudgetBoundsTheReportedHistory", {}, "testCase.verifyEqual(height(one.History),1);", "testCase.verifyFalse(any(two.ModelClutterMask & ~one.ModelClutterMask));"),
        ("collinearTargetLibraryIsRejected", {}, "[targets(1,:);2*targets(1,:)],ClutterComponents=1);", "testCase.verifyError(call,'patworks:detection:UnidentifiableTargets');"),
        ("wrongSpatialMaskIsRejected", {}, "targets,Mask=true(15,12),ClutterComponents=1);", "testCase.verifyError(call,'patworks:detection:InvalidMask');"),
        ("highThresholdBelowLowIsRejected", {}, "LowThreshold=5,HighThreshold=2.5,ClutterComponents=1);", "testCase.verifyError(call,'patworks:detection:InvalidThresholds');"),
        ("exactBlankHasFiniteScoresAndPositiveResidualTolerance", {}, "X = repmat([1 2 3 4 5 6],12,1);", "result = patworks.detection.iterativeTargetDetection(X,[6 1 3 2 1 3]);",
         "testCase.verifyTrue(all(result.ClutterMask));", "testCase.verifyGreaterThan(result.QLimit,0);"),
        ("nullScaleRetainsNegativeBlankVariation", {"all": 2e-12}, "design = [target(:)/norm(target,1),result.Model.ClutterBasis];", "testCase.verifyEqual(result.Model.ClutterSD,std(null),AbsTol=2e-12);",
         "testCase.verifyEqual(result.Contributions,max(0,signed(:,1)),AbsTol=2e-12);"),
        ("GLSWithUnitConditionAgreesWithOrdinaryELS", {"contributions": 1e-13}, "identity = patworks.detection.iterativeTargetDetection(X,targets,MaxCondition=1);", "testCase.verifyEqual(identity.Contributions,ordinary.Contributions,AbsTol=1e-13);"),
        ("rejectFlatLibraryInClutterSubspace", {}, "X = repmat([1 2 3 4 5],10,1);", "testCase.verifyError(call,'patworks:detection:UnidentifiableTargets');"),
        ("maskAllowsInvalidPixelsOutsideTheAnalysis", {}, "mask([1 3]) = false;", "X(3,:) = 0;", "testCase.verifyEqual(result.PixelClass(~mask),[\"excluded\";\"excluded\"]);"),
    ]
    model_tests = [
        ("calibratedModelMatchesJointOracleAndFinalPass", {"contributions": 2e-8, "q": 5e-11, "scores": 1e-9}, "f = patworks.detection.applyTargetDetection(r.Model,X);",
         "testCase.verifyEqual(f.Contributions,C,AbsTol=2e-8);", "testCase.verifyEqual(f.QResiduals,q,AbsTol=5e-11);", "testCase.verifyEqual(f.Scores,r.Scores,AbsTol=1e-9);",
         "testCase.verifyEqual(f.DecisionMode,\"calibrated\");", "testCase.verifyFalse(isfield(f,'ModelClutterMask'));"),
        ("heldOutSpectraScoreIndependentlyOfCompanionRows", {"scores": 2e-9, "q": 1e-13}, "r = patworks.detection.iterativeTargetDetection(X(1:180,:),T,Method=method);", "cube = reshape(holdout(order,:),3,4,[]);",
         "testCase.verifyEqual(reordered.Scores(mask,:),f.Scores(order(mask),:),AbsTol=2e-9);", "testCase.verifyEqual(point.QResiduals,f.QResiduals(row),AbsTol=1e-13);", "testCase.verifyEqual(f.PixelClass(end),\"no-call\");"),
        ("axisValidationAndWhollyExcludedImages", {}, "nm = 1000:-8:928;", "f = patworks.detection.applyTargetDetection(r,nan(2,3,10),Mask=false(2,3), ...", "testCase.verifyEqual(f.PixelClass,repmat(\"excluded\",6,1));",
         "'patworks:detection:SpectralAxisMismatch');", "'patworks:detection:BandMismatch');", "'patworks:detection:SpectralAxis');"),
    ]
    named = lambda tests: [{"name": name, "tolerances": tolerances, "source": src.pin(name, *lines)} for name, tolerances, *lines in tests]
    return {"scene": mixture_scene(src), "tests": named(tests), "modelTests": named(model_tests)}


def tiles(root):
    """The image and the options of the test of scoreTargetTiles; it states that the strips say what the whole image does."""
    src = Source(root, "Hyperspectral016Test.m")
    source = src.pin("calibratedTileMatchesExistingScorer", "n=(1:60)'; x=2+.1*sin(n*(1:6))+.05*cos(n*(1:6)/3);", "library=[1 2 4 2 1 1]; cube=reshape(x,[6 10 6]); mask=true(6,10); mask(2:3,:)=false;",
                     "a=patworks.detection.scoreTargetTiles(model,cube,Mask=mask,TileHeight=2);", "t.verifyEqual(a.PixelClass,reshape(expected.PixelClass,6,10));", "t.verifyEqual(a.QResiduals,reshape(expected.QResiduals,6,10),AbsTol=1e-8);")
    return {"source": source, "X": [[2 + 0.1 * math.sin(n * j) + 0.05 * math.cos(n * j / 3) for j in range(1, 7)] for n in range(1, 61)], "targets": [[1, 2, 4, 2, 1, 1]], "imageSize": [6, 10],
            "mask": [k % 6 not in (1, 2) for k in range(60)], "tileHeight": 2, "tolerances": {"q": 1e-8}}


def streaming(root):
    """The lines of the tests of StreamingRX, one row per pixel, down the first column of each strip."""
    src = Source(root, "Hyperspectral016Test.m")
    wave = [math.sin(k * 0.7) + math.cos(k * 0.13) for k in range(1, 121)]
    spike = [[1.0] * 3 for _ in range(8 * 12)]
    spike[7 + 8 * 3][1] = 12.0
    persistent = [[1.0, 3.0 if k % 10 >= 3 and k // 10 in (2, 3) else 1.0, 1.0] for k in range(10 * 8)]
    return {
        "chunks": {"source": src.pin("streamingInvariantToChunkBoundaries", "cube=reshape(sin((1:120)*.7)+cos((1:120)*.13),[8 5 3]);", "m=patworks.detection.StreamingRX(NumProjections=2,WarmupLines=2);",
                                     "[top,b]=m.score(cube(1:3,:,:)); [bottom,b]=b.score(cube(4:end,:,:));", "t.verifyEqual([top;bottom],full,AbsTol=1e-12);", "t.verifyTrue(all(isnan(full(1:2,:)),'all'));", "t.verifyTrue(all(isfinite(full(3:end,:)),'all'));"),
                   "X": [[wave[k + 40 * j] for j in range(3)] for k in range(40)], "imageSize": [8, 5], "options": {"numProjections": 2, "warmupLines": 2}, "first": 3, "tolerance": 1e-12},
        "spike": {"source": src.pin("singlePixelAnomalyOutranksBackground", "cube=ones(8,12,3); cube(8,4,2)=12;", "m=patworks.detection.StreamingRX(NumProjections=3,WarmupLines=3);", "map(8,4),max(map(8,[1:3 5:12]))"),
                  "X": spike, "imageSize": [8, 12], "options": {"numProjections": 3, "warmupLines": 3}, "line": 7, "pixel": 3},
        "persistent": {"source": src.pin("gatedBackgroundPreservesPersistentMaterial", "x=ones(10,8,3); x(4:end,3:4,2)=3;", "m=patworks.detection.StreamingRX(NumProjections=3,WarmupLines=2,UpdateLimit=5);",
                                         "t.verifyEqual(scores(end,3),scores(4,3),RelTol=1e-10);", "t.verifyEqual(state.Mean,[1 1 1],AbsTol=1e-10);"),
                       "X": persistent, "imageSize": [10, 8], "options": {"numProjections": 3, "warmupLines": 2, "updateLimit": 5}, "first": 3, "pixel": 2, "relativeTolerance": 1e-10, "mean": [1, 1, 1], "meanTolerance": 1e-10},
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "similarity": similarity(root),
        "unmixing": unmixing(root),
        "targetDetection": target_detection(root),
        "tiles": tiles(root),
        "streaming": streaming(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/imaging_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {', '.join(f'{len(v)} {k}' for k, v in out.items() if isinstance(v, list))} cases; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

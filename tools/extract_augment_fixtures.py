#!/usr/bin/env python3
"""Copy the cases of PATworks' augmentation, MultiwayPCA, DOE and FeatureSchema
tests into one JSON fixture.

    python3 -I tools/extract_augment_fixtures.py /path/to/patworks

PATworks checks these functions with hand calculations and statistical
contracts written into its MATLAB tests (no fixtures of its own). This script
transcribes the cases the port can run: inputs, options, expected values,
tolerances and error identifiers. Every case pins its source: it lists MATLAB
lines that must occur verbatim in the test (their line numbers are recorded),
so an upstream change stops the script instead of leaving a stale fixture.
Where a test computes its expectation (MultiwayExpansionTest's direct PCA of
the unfolded array, AugmentationTest's input matrices), the test's own
expression is evaluated here with NumPy as written.

Sources in the PATworks repository (tests/):
  RandomStateTest.m                    the augmentation stream: seeds, shapes,
                                       moments, state round trips, errors
  AugmentationTest.m                   the seven augmenters and stream sharing
  MultiwayExpansionTest.m              MultiwayPCA unfolding contracts
  FeatureSchemaHandoffExpansionTest.m  patworks.io.FeatureSchema
  DOEFactorSchemaTest.m, DOEPhysicalBoundsTest.m   FactorSchema coding
  DOEResponseSurfaceTest.m             modelMatrix, fitResponseSurface,
                                       predict, diagnostics
  DOEDesirabilityTest.m                desirability, optimizeCandidates
  ASCATest.m                           asca
  DOEHandoffTest.m                     joinSpectra, exportPlan
  DOEDesignTest.m                      planRunSheet fields of unrandomised plans
  +doetest/processSchema.m, +doetest/mixtureSchema.m   the schemas they use
Not transcribed: drawsLeaveTheGlobalStreamUntouched (MATLAB's global rng;
JavaScript has none to touch), the PARAFAC/NPLS/Tucker lines of
samplesAreInTheFirstModeByDefault (extract_multiway_fixtures.py has those of
the models that are ported), the Pipeline cases of
FeatureSchema and the augmenters (the port has neither as pipeline steps; the
check runs the same sequence through augment()), exportPlan's refusal to
overwrite files (the port returns text and writes none), and every test of
design itself (only the run-sheet fields of two unrandomised plans). Plans
that the DOE tests build with design() are written out here by hand: the
full factorial of processSchema in standard order (Temperature fastest) and
its run ids RUN-000001..RUN-000004, as design.m documents them.

Writes crates/patworks-core/tests/fixtures/augment_patworks.json (NaN as null),
read by crates/patworks-core/tests/augment_patworks.rs and
tools/check_augment.mjs.
"""
import json
import math
import pathlib
import subprocess
import sys

import numpy as np


class Source:
    """A MATLAB file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines)
                      if f"function {test}(" in line or line.strip().startswith(f"function {test}")
                      or f"function schema={test}(" in line or f"function [tensor,matrix]={test}(" in line or f"function metadata={test}(" in line
                      or line.strip().startswith(f"{test} = ")), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def clean(value):
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return None if math.isnan(value) else float(value)
    return value


# ------------------------------------------------------------ RandomState

def random_state_cases(root):
    s = Source(root, "RandomStateTest.m")
    return {
        "reproducible": {"source": s.pin("sameSeedReproducesAndDifferentSeedsDiffer",
                                         "first = patworks.augmentation.internal.RandomState(42);",
                                         "other = patworks.augmentation.internal.RandomState(43);",
                                         "a = [first.uniform(0,1,[1 5]), first.normal(0,1,[1 5])];"),
                         "seeds": [42, 42, 43], "count": 5},
        "shapes": {"source": s.pin("shapesFollowTheScalarAndMatrixConvention",
                                   "testCase.verifySize(generator.uniform(0,1),[1 1]);",
                                   "testCase.verifySize(generator.uniform(0,1,4),[1 4]);",
                                   "testCase.verifySize(generator.normal(0,1,[3 2]),[3 2]);",
                                   "testCase.verifySize(generator.randint(0,9,[2 5]),[2 5]);",
                                   "testCase.verifySize(generator.exponential(1,[0 3]),[0 3]);"),
                   "seed": 1,
                   "draws": [["uniform", 0, 1, 1], ["uniform", 0, 1, 4], ["normal", 0, 1, 6],
                             ["randint", 0, 9, 10], ["exponential", 1, None, 0]]},
        "uniform": {"source": s.pin("uniformStaysInTheHalfOpenInterval",
                                    "generator = patworks.augmentation.internal.RandomState(3);",
                                    "values = generator.uniform(-2,5,[1 1e5]);",
                                    "testCase.verifyEqual(mean(values),1.5,AbsTol=0.05);"),
                    "seed": 3, "low": -2, "high": 5, "count": 100000, "mean": 1.5, "absTol": 0.05},
        "moments": {"source": s.pin("continuousMomentsMatchTheirDistributions",
                                    "generator = patworks.augmentation.internal.RandomState(7);",
                                    "n = 2e5;", "normal = generator.normal(3,2,[1 n]);",
                                    "testCase.verifyEqual(mean(normal),3,AbsTol=5*2/sqrt(n));",
                                    "testCase.verifyEqual(std(normal),2,RelTol=0.01);",
                                    "exponential = generator.exponential(1.5,[1 n]);",
                                    "testCase.verifyEqual(mean(exponential),1.5,AbsTol=5*1.5/sqrt(n));"),
                    "seed": 7, "n": 200000, "location": 3, "scale": 2, "meanAbsTol": 5 * 2 / math.sqrt(2e5),
                    "stdRelTol": 0.01, "exponentialScale": 1.5, "exponentialAbsTol": 5 * 1.5 / math.sqrt(2e5)},
        "poissonMoments": {"source": s.pin("poissonMomentsHoldOnBothSamplerBranches",
                                           "generator = patworks.augmentation.internal.RandomState(9);",
                                           "n = 4e4;", "for rate = [0.7 4 10 37.5 400]",
                                           "testCase.verifyEqual(mean(counts),rate,AbsTol=5*sqrt(rate/n));",
                                           "testCase.verifyEqual(var(counts),rate,RelTol=0.05);"),
                           "seed": 9, "n": 40000, "rates": [0.7, 4, 10, 37.5, 400], "varRelTol": 0.05},
        "poissonShape": {"source": s.pin("poissonKeepsTheRateMatrixShape",
                                         "generator = patworks.augmentation.internal.RandomState(2);",
                                         "rates = [0 .2 2;10 50 1000];",
                                         "testCase.verifyEqual(counts(1,1),0);"),
                         "seed": 2, "ratesColumnMajor": [0, 10, .2, 50, 2, 1000]},
        "integers": {"source": s.pin("integersCoverTheInclusiveRange",
                                     "generator = patworks.augmentation.internal.RandomState(4);",
                                     "values = generator.randint(-3,4,[1 5000]);",
                                     "testCase.verifyEqual(unique(values),-3:3);",
                                     "picks = generator.choice([-1 1],[1 2000]);"),
                     "seed": 4, "low": -3, "high": 4, "count": 5000, "values": [-3, -2, -1, 0, 1, 2, 3],
                     "choices": [-1, 1], "choiceCount": 2000},
        "singleton": {"source": s.pin("singletonIntegerRangeConsumesNoDraws",
                                      "actual = generator.randint(5,6,[2 3]);",
                                      "testCase.verifyEqual(actual,5*ones(2,3));",
                                      "testCase.verifyEqual(generator.getState(),before);"),
                      "seed": 1, "low": 5, "high": 6, "count": 6},
        "zeroRates": {"source": s.pin("zeroPoissonRatesConsumeNoDraws",
                                      "testCase.verifyEqual(generator.poisson(zeros(2,3)),zeros(2,3));"),
                      "seed": 1, "count": 6},
        "roundTrip": {"source": s.pin("stateRoundtripRestoresTheContinuation",
                                      "generator = patworks.augmentation.internal.RandomState(17);",
                                      "generator.normal(0,1,[1 3]);",
                                      "expected = [generator.uniform(-1,3,[2 3]); generator.normal(0,1,[2 3])];",
                                      "testCase.verifyEqual(checkpoint.Generator,\"mt19937ar\");"),
                      "seed": 17, "warmup": 3, "count": 6},
        "independentState": {"source": s.pin("exportedStateIsAnIndependentValue",
                                             "generator.uniform(0,1,[1 2]);",
                                             "testCase.verifyNotEqual(after.State,before.State);"),
                             "seed": 1},
        "rejects": {"source": s.pin("rejectsInvalidInputsWithoutAdvancing",
                                    "testCase.verifyError(@() generator.normal(0,-1,[1 1]), ...",
                                    "'MATLAB:validators:mustBeNonnegative');",
                                    "testCase.verifyError(@() generator.uniform(2,1), ...",
                                    "testCase.verifyError(@() generator.randint(3,3), ...",
                                    "testCase.verifyError(@() generator.setState(struct('Generator',\"twister\")), ...",
                                    "'patworks:augmentation:InvalidRandomState');"),
                    "seed": 1,
                    "errors": [["normal", 0, -1, "MATLAB:validators:mustBeNonnegative"],
                               ["uniform", 2, 1, "patworks:augmentation:InvalidRandomBounds"],
                               ["randint", 3, 3, "patworks:augmentation:InvalidRandomBounds"]],
                    "stateError": "patworks:augmentation:InvalidRandomState"},
        "savedStream": {"source": s.pin("savedStreamContinuesExactMixedDraws",
                                        "generator = patworks.augmentation.internal.RandomState(2300);",
                                        "rates = [0 .2 2 10 50;1000 5 9.9 0 10];",
                                        "expectedIntegers = generator.randint(-5,8,[2 5]);"),
                        "seed": 2300, "warmup": 3,
                        "ratesColumnMajor": np.array([[0, .2, 2, 10, 50], [1000, 5, 9.9, 0, 10]]).flatten("F"),
                        "low": -5, "high": 8, "count": 10},
    }


# ------------------------------------------------------------ augmenters

def augmentation_cases(root):
    s = Source(root, "AugmentationTest.m")
    X = 5 + np.sin(np.arange(1, 41) / 4)[None, :] + (np.arange(1, 7) / 10)[:, None]
    params = s.pin("augmenter",
                   "'addNoise',{{@patworks.augmentation.AddNoise,{'Scale',0.3}}}, ...",
                   "'poissonNoise',{{@patworks.augmentation.AddNoise,{'Distribution',\"poisson\",'Scale',0.1}}}, ...",
                   "'baseline',{{@patworks.augmentation.BaselineShift,{'Scale',0.5}}}, ...",
                   "'scale',{{@patworks.augmentation.SpectrumScale,{'Scale',0.1}}}, ...",
                   "'scatter',{{@patworks.augmentation.ScatterShift,{'MultiplicativeScale',0.1,'AdditiveScale',0.2}}}, ...",
                   "'indexShift',{{@patworks.augmentation.IndexShift,{'Shift',2}}}, ...",
                   "'fractionalShift',{{@patworks.augmentation.FractionalShift,{'Shift',1.5}}}, ...",
                   "'broadening',{{@patworks.augmentation.GaussianBroadening,{'Sigma',2}}})")
    return {
        "reproducible": {"source": [params, s.pin("seededAugmentersAreReproducibleAndShapePreserving",
                                                  "X = 5+sin((1:40)/4)+(1:6)'/10;",
                                                  "options = [augmenter{2},{'Seed',2300}];",
                                                  "other = fitTransform(augmenter{1}(options{1:end-1},2301),X);")],
                         "X": X, "seed": 2300, "otherSeed": 2301,
                         "augmenters": [["AddNoise", {"scale": 0.3}],
                                        ["AddNoise", {"distribution": "poisson", "scale": 0.1}],
                                        ["BaselineShift", {"scale": 0.5}],
                                        ["SpectrumScale", {"scale": 0.1}],
                                        ["ScatterShift", {"multiplicativeScale": 0.1, "additiveScale": 0.2}],
                                        ["IndexShift", {"shift": 2}],
                                        ["FractionalShift", {"shift": 1.5}],
                                        ["GaussianBroadening", {"sigma": 2}]]},
        "ranges": {"source": s.pin("baselineAndScaleDrawWithinTheirDocumentedRanges",
                                   "X = repmat(1:50,400,1);",
                                   "shifted = fitTransform(patworks.augmentation.BaselineShift(Scale=0.5,Seed=3),X);",
                                   "testCase.verifyEqual(max(offsets,[],2)-min(offsets,[],2),zeros(400,1),AbsTol=1e-12);",
                                   "scaled = fitTransform(patworks.augmentation.SpectrumScale(Scale=0.1,Seed=3),X);"),
                   "rows": 400, "cols": 50, "seed": 3, "baseline": 0.5, "scale": 0.1, "absTol": 1e-12},
        "gaussianSpread": {"source": s.pin("gaussianNoiseHasTheRequestedSpread",
                                           "X = zeros(200,500);",
                                           "noisy = fitTransform(patworks.augmentation.AddNoise(Scale=0.3,Seed=8),X);",
                                           "testCase.verifyEqual(mean(noisy,'all'),0,AbsTol=5*0.3/sqrt(numel(X)));",
                                           "testCase.verifyEqual(std(noisy,0,'all'),0.3,RelTol=0.01);"),
                           "rows": 200, "cols": 500, "scale": 0.3, "seed": 8,
                           "meanAbsTol": 5 * 0.3 / math.sqrt(1e5), "stdRelTol": 0.01},
        "poissonShot": {"source": s.pin("poissonNoiseIsZeroMeanShotNoise",
                                        "X = 4*ones(200,500);",
                                        "Scale=0.05,Seed=8),X) - X;",
                                        "testCase.verifyEqual(mean(noise,'all'),0,AbsTol=5*0.1/sqrt(numel(X)));",
                                        "testCase.verifyEqual(std(noise,0,'all'),0.05*2,RelTol=0.02);",
                                        "testCase.verifyGreaterThanOrEqual(min(noise,[],'all'),-0.05*4 - 1e-12);"),
                        "rows": 200, "cols": 500, "value": 4, "scale": 0.05, "seed": 8,
                        "meanAbsTol": 5 * 0.1 / math.sqrt(1e5), "std": 0.1, "stdRelTol": 0.02, "min": -0.2 - 1e-12},
        "fitDrawsNothing": {"source": s.pin("fittingDoesNotDrawRandomValues",
                                            "template = patworks.augmentation.AddNoise(Scale=0.2,Seed=2300);",
                                            "testCase.verifyEqual(fitted.getRandomState(),initial.getState());"),
                            "seed": 2300, "scale": 0.2},
        "refitRestarts": {"source": s.pin("integerSeedRefittingRestartsTheStream",
                                          "fitted.transform(ones(3,5));",
                                          "testCase.verifyEqual(repeated,first,AbsTol=1e-14);"),
                          "seed": 2300, "scale": 0.2, "absTol": 1e-14},
        "suppliedHandle": {"source": s.pin("suppliedHandleIsReusedWithoutResetting",
                                           "shared = patworks.augmentation.internal.RandomState(1);",
                                           "template = patworks.augmentation.BaselineShift(Scale=1,Seed=shared);",
                                           "testCase.verifyEqual(fitted.getRandomState(),shared.getState());"),
                           "seed": 1, "warmup": 3},
        "copiesShare": {"source": s.pin("fittedValueCopiesShareTheAdvancingStream",
                                        "copied = fitted;",
                                        "expected.uniform(0,1,[2 1]);"),
                        "seed": 1},
        "globalReseed": {"source": s.pin("globalReseedingResetsExistingFittedHandlesInPlace",
                                         "patworks.augmentation.seedGlobalRandomState(42);",
                                         "testCase.verifyEqual(repeated,first,AbsTol=1e-14);"),
                         "seed": 42, "absTol": 1e-14},
        "globalShared": {"source": s.pin("emptyRandomStatesShareOneGlobalSequence",
                                         "patworks.augmentation.seedGlobalRandomState(1);",
                                         "testCase.verifyEqual(firstResult,draws(1)*ones(1,3),AbsTol=1e-14);",
                                         "testCase.verifyEqual(secondResult,draws(2)*ones(1,3),AbsTol=1e-14);"),
                         "seed": 1, "absTol": 1e-14},
        "zeroFractional": {"source": s.pin("zeroFractionalShiftIsIdentity",
                                           "PaddingMode=fractionalBoundary.mode,PadValue=30,Seed=1);",
                                           "actual = fitTransform(template,1:9);",
                                           "testCase.verifyEqual(actual,1:9,AbsTol=1e-12);"),
                           "modes": ["linear", "zeros", "constant", "extend", "mirror"], "padValue": 30,
                           "x": list(range(1, 10)), "absTol": 1e-12},
        "indexZeros": {"source": s.pin("indexConstantModeKeepsGenuineZeros",
                                       "PaddingMode=\"constant\",PadValue=7,Seed=1);",
                                       "actual = fitTransform(template,[0,1,1e-12,-1e-12,2,0]);"),
                       "x": [0, 1, 1e-12, -1e-12, 2, 0], "padValue": 7},
        "indexMirror": {"source": s.pin("indexMirrorZeroShiftIsIdentity",
                                        "template = patworks.augmentation.IndexShift(PaddingMode=\"mirror\",Seed=42);",
                                        "actual = fitTransform(template,[1 2 3 4 5;6 7 8 9 10]);"),
                        "X": [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]]},
        "zeroSigma": {"source": s.pin("zeroGaussianWidthIsIdentity",
                                      "template = patworks.augmentation.GaussianBroadening(Sigma=0,Seed=42);",
                                      "actual = fitted.transform([1 3 2 5 4;2 2 7 1 0]);"),
                      "X": [[1, 3, 2, 5, 4], [2, 2, 7, 1, 0]], "seed": 42, "draws": 2},
        "zeroTruncate": {"source": s.pin("zeroGaussianTruncationIsIdentityWithAdvancingDraws",
                                         "template = patworks.augmentation.GaussianBroadening(Truncate=0,Seed=42);",
                                         "testCase.verifyEqual(actual,[1 3 2 5;4 6 2 1],AbsTol=1e-14);"),
                         "X": [[1, 3, 2, 5], [4, 6, 2, 1]], "absTol": 1e-14},
        "poissonNegative": {"source": s.pin("poissonRejectsNegativeInputBeforeDrawing",
                                            "testCase.verifyError(@() fitted.transform([1 -1 3]), ...",
                                            "'MATLAB:validators:mustBeNonnegative');"),
                            "x": [1, -1, 3], "error": "MATLAB:validators:mustBeNonnegative"},
        "chain": {"source": s.pin("pipelineDrawsEachTrainingAugmentationOnce",
                                  "first = patworks.augmentation.BaselineShift(Scale=0.2,Seed=1);",
                                  "second = patworks.augmentation.SpectrumScale(Scale=0.1,Seed=2);",
                                  "Xtrain = reshape(1:12,3,4);"),
                  "X": np.arange(1, 13, dtype=float).reshape(4, 3).T, "absTol": 1e-14},
        "badSeed": {"source": s.pin("rejectsAnUnrecognizedRandomStreamType",
                                    "testCase.verifyError(@() patworks.augmentation.AddNoise(Seed=\"seed\"), ...",
                                    "'patworks:augmentation:InvalidRandomState');"),
                    "error": "patworks:augmentation:InvalidRandomState"},
    }


# ------------------------------------------------------------ MultiwayPCA

def tensor_fixture(sample_mode):
    """MultiwayExpansionTest's tensorFixture, as written (MATLAB column-major)."""
    n = 16
    t = np.arange(1, n + 1, dtype=float)[:, None]
    j = np.arange(1, 13, dtype=float)[None, :]
    matrix = np.sin(t * j / 9) + np.cos(t * j / 17)
    shape, order = [4, 3, n], [3, 1, 2]
    if sample_mode == 1:
        shape, order = [n, 4, 3], [1, 2, 3]
    others = [shape[k] for k in range(3) if k + 1 != sample_mode]
    arranged = matrix.reshape([n] + others, order="F")
    tensor = np.transpose(arranged, np.argsort(np.array(order) - 1))  # ipermute
    return tensor, matrix


def unfold(tensor, sample_mode):
    order = [sample_mode - 1] + [k for k in range(3) if k != sample_mode - 1]
    return np.transpose(tensor, order).reshape(tensor.shape[sample_mode - 1], -1, order="F")


def pca(matrix, k):
    mean = matrix.mean(axis=0)
    U, S, Vt = np.linalg.svd(matrix - mean, full_matrices=False)
    return mean, U[:, :k] * S[:k], Vt[:k].T, S[:k] ** 2 / (matrix.shape[0] - 1)


def multiway_cases(root):
    s = Source(root, "MultiwayExpansionTest.m")
    fixture = s.pin("tensorFixture", "n=16; t=(1:n).'; matrix=sin(t*(1:12)/9)+cos(t*(1:12)/17);",
                    "shape=[4 3 n]; order=[3 1 2];", "arranged=reshape(matrix,[n shape(setdiff(1:3,sampleMode,'stable'))]);")
    cases = {"fixture": fixture, "modes": []}
    for mode in (1, 3):
        tensor, matrix = tensor_fixture(mode)
        assert np.allclose(unfold(tensor, mode), matrix)
        mean, scores, loadings, variance = pca(matrix, 2)
        cases["modes"].append({
            "sampleMode": mode, "data": tensor.flatten("C"), "shape": list(tensor.shape),
            "unfolded": matrix, "projection": scores @ loadings.T, "explainedVariance": variance,
            "reconstruction": scores @ loadings.T + mean, "mean": mean})
    cases["fit"] = s.pin("tensorFitMatchesTheExplicitNativeUnfolding",
                         "testCase.verifyEqual(actual*multi.Loadings.',expected*direct.XLoadings.',AbsTol=2e-10);",
                         "testCase.verifyEqual(multi.ExplainedVariance,direct.ExplainedVariance,AbsTol=2e-11);")
    cases["fitTol"] = {"projection": 2e-10, "explainedVariance": 2e-11}
    cases["inverse"] = s.pin("inverseFoldingRestoresAxisOrder",
                             "testCase.verifyEqual(unfold(reconstruction,sampleMode),expected,AbsTol=2e-10);",
                             "testCase.verifySize(reconstruction,size(tensor));")
    cases["inverseTol"] = 2e-10
    tensor, matrix = tensor_fixture(3)
    single = tensor[:, :, 1] + .04
    cases["oneBatch"] = {"source": s.pin("oneNewBatchKeepsTheCalibrationShapeAndMean",
                                         "single=tensor(:,:,2)+.04;",
                                         "testCase.verifySize(scores,[1 2]);",
                                         "testCase.verifyEqual(fitted.Mean,mean(unfold(tensor,3),1),AbsTol=2e-13);"),
                         "data": single.flatten("C"), "shape": list(single.shape), "absTol": 2e-13}
    cases["defaultMode"] = {"source": s.pin("samplesAreInTheFirstModeByDefault",
                                            "testCase.verifyEqual(multi.SampleMode,1);",
                                            "testCase.verifyEqual(multi.Mean,mean(unfolded,1),AbsTol=2e-13);"),
                            "absTol": 2e-13}
    cases["shapeMismatch"] = {"source": s.pin("changingANonsampleDimensionIsRejected",
                                              "testCase.verifyError(@() fitted.transform(ones(3,5,2)), ...",
                                              "'patworks:multiway:TensorShapeMismatch');"),
                              "shape": [3, 5, 2], "error": "patworks:multiway:TensorShapeMismatch"}
    return cases


# ------------------------------------------------------------ FeatureSchema

def feature_schema_cases(root):
    s = Source(root, "FeatureSchemaHandoffExpansionTest.m")
    meta = {"featureNames": ["a", "b", "c"], "xAxis": [900, 1000, 1100], "xAxisUnits": "nm"}
    pin_meta = s.pin("schemaMetadata", "metadata=struct('FeatureNames',[\"a\" \"b\" \"c\"], ...",
                     "'XAxis',[900 1000 1100],'XAxisUnits',\"nm\");")
    shifted = lambda d: [v + d for v in meta["xAxis"]]
    return {"metadata": meta, "metadataSource": pin_meta, "cases": [
        {"name": "strict keeps matching spectra", "alignment": "strict", "fit": [[1, 2, 3], [4, 5, 6]], "fitMetadata": meta,
         "x": [[7, 8, 9]], "metadata": meta, "expected": [[7, 8, 9]], "namesOut": ["a", "b", "c"],
         "source": s.pin("strictSchemaPreservesMatchingSpectra", "actual = fitted.transform([7 8 9],Metadata=metadata);",
                         "testCase.verifyEqual(fitted.getFeatureNamesOut(),[\"a\" \"b\" \"c\"]);")},
        {"name": "reorder restores data and metadata", "alignment": "reorder", "fit": [[1, 2, 3], [4, 5, 6]], "fitMetadata": meta,
         "x": [[30, 10, 20]], "metadata": {"featureNames": ["c", "a", "b"], "xAxis": [1100, 900, 1000], "xAxisUnits": "nm"},
         "expected": [[10, 20, 30]], "propagated": meta,
         "source": s.pin("explicitReorderingRestoresDataAndMetadata", "incoming = struct('FeatureNames',[\"c\" \"a\" \"b\"], ...",
                         "'XAxis',[1100 900 1000],'XAxisUnits',\"nm\");", "testCase.verifyEqual(actual,[10 20 30]);")},
        {"name": "strict refuses reordered labels", "alignment": "strict", "fit": [[1, 2, 3]], "fitMetadata": meta,
         "x": [[3, 1, 2]], "metadata": {**meta, "featureNames": ["c", "a", "b"]}, "error": "patworks:io:FeatureOrder",
         "source": s.pin("strictSchemaRejectsReorderedLabels", "incoming = metadata; incoming.FeatureNames = [\"c\" \"a\" \"b\"];",
                         "'patworks:io:FeatureOrder');")},
        {"name": "missing units", "alignment": "strict", "fit": [[1, 2, 3]], "fitMetadata": meta,
         "x": [[1, 2, 3]], "metadata": {"featureNames": meta["featureNames"], "xAxis": meta["xAxis"]}, "error": "patworks:io:MissingFeatureMetadata",
         "source": s.pin("missingUnitsAndWrongUnitsFail", "missing = rmfield(metadata,'XAxisUnits');", "'patworks:io:MissingFeatureMetadata');")},
        {"name": "wrong units", "alignment": "strict", "fit": [[1, 2, 3]], "fitMetadata": meta,
         "x": [[1, 2, 3]], "metadata": {**meta, "xAxisUnits": "cm^-1"}, "error": "patworks:io:FeatureUnits",
         "source": s.pin("missingUnitsAndWrongUnitsFail", "wrong = metadata; wrong.XAxisUnits=\"cm^-1\";", "'patworks:io:FeatureUnits');")},
        {"name": "duplicate labels", "alignment": "reorder", "fit": [[1, 2, 3]], "fitMetadata": meta,
         "x": [[1, 2, 3]], "metadata": {**meta, "featureNames": ["a", "a", "c"]}, "error": "patworks:io:DuplicateFeatures",
         "source": s.pin("duplicateAndMissingLabelsAreNeverInvented", "duplicate = metadata; duplicate.FeatureNames=[\"a\" \"a\" \"c\"];",
                         "'patworks:io:DuplicateFeatures');")},
        {"name": "unknown label", "alignment": "reorder", "fit": [[1, 2, 3]], "fitMetadata": meta,
         "x": [[1, 2, 3]], "metadata": {**meta, "featureNames": ["a", "b", "z"]}, "error": "patworks:io:FeatureIdentity",
         "source": s.pin("duplicateAndMissingLabelsAreNeverInvented", "wrong = metadata; wrong.FeatureNames=[\"a\" \"b\" \"z\"];",
                         "'patworks:io:FeatureIdentity');")},
        {"name": "axis within tolerance", "alignment": "strict", "axisTolerance": .01, "fit": [[1, 2, 3]], "fitMetadata": meta,
         "x": [[7, 8, 9]], "metadata": {**meta, "xAxis": shifted(.001)}, "expected": [[7, 8, 9]],
         "source": s.pin("axisToleranceIsExplicitAndNeverInterpolates", "near = metadata; near.XAxis=metadata.XAxis+.001;",
                         "testCase.verifyEqual(fitted.transform([7 8 9],Metadata=near),[7 8 9]);")},
        {"name": "axis beyond tolerance", "alignment": "strict", "axisTolerance": .01, "fit": [[1, 2, 3]], "fitMetadata": meta,
         "x": [[7, 8, 9]], "metadata": {**meta, "xAxis": shifted(.1)}, "error": "patworks:io:FeatureAxis",
         "source": s.pin("axisToleranceIsExplicitAndNeverInterpolates", "far = metadata; far.XAxis=metadata.XAxis+.1;",
                         "'patworks:io:FeatureAxis');")},
        {"name": "axis-only schema restores a decreasing grid", "alignment": "reorder", "fit": [[1, 2, 3]],
         "fitMetadata": {"xAxis": [1100, 1000, 900], "xAxisUnits": "nm"},
         "x": [[30, 10, 20]], "metadata": {"xAxis": [900, 1100, 1000], "xAxisUnits": "nm"}, "expected": [[10, 20, 30]],
         "source": s.pin("axisOnlySchemaCanExplicitlyRestoreADecreasingGrid", "metadata = struct('XAxis',[1100 1000 900],'XAxisUnits',\"nm\");",
                         "incoming = struct('XAxis',[900 1100 1000],'XAxisUnits',\"nm\");")},
        {"name": "calibration needs an identity", "alignment": "strict", "fit": [[1, 2, 3]], "fitMetadata": {},
         "fitError": "patworks:io:MissingFeatureMetadata",
         "source": s.pin("schemasRequireAnIdentityAtCalibration", "testCase.verifyError(@() fit(patworks.io.FeatureSchema(),[1 2 3]), ...")},
        {"name": "reorder before a model (pipeline case, as a transform)", "alignment": "reorder",
         "fit": [[1, 2, 3], [4, 5, 6], [2, 4, 8], [5, 1, 4]], "fitMetadata": meta,
         "x": [[3, 1, 2], [6, 4, 5], [8, 2, 4], [4, 5, 1]], "metadata": {"featureNames": ["c", "a", "b"], "xAxis": [1100, 900, 1000], "xAxisUnits": "nm"},
         "expected": [[1, 2, 3], [4, 5, 6], [2, 4, 8], [5, 1, 4]],
         "source": s.pin("schemaWorksInsideAFittedPipeline", "X = [1 2 3;4 5 6;2 4 8;5 1 4]; y=[1;2;3;4];",
                         "testCase.verifyEqual(pipeline.predict(X(:,[3 1 2]),Metadata=incoming), ...")},
    ]}


# ------------------------------------------------------------ DOE

PROCESS = {"names": ["Temperature", "pH"], "bounds": [[20, 80], [4, 8]], "units": ["degC", ""]}
MIXTURE = {"names": ["Water", "Ethanol", "Acetone"], "types": ["mixture"] * 3, "bounds": [[0, 1]] * 3,
           "units": ["fraction"] * 3}
# design(processSchema(), Family="full-factorial", Randomize=false): the two
# bounds of each factor crossed, the first factor fastest (standard order).
FACTORIAL = {"Temperature": [20, 80, 20, 80], "pH": [4, 4, 8, 8]}
RUN_IDS = ["RUN-000001", "RUN-000002", "RUN-000003", "RUN-000004"]


def doe_cases(root):
    sch = Source(root, "+doetest/processSchema.m")
    mix = Source(root, "+doetest/mixtureSchema.m")
    schemas = {
        "process": {**PROCESS, "source": sch.pin("processSchema", "schema=patworks.doe.FactorSchema([\"Temperature\",\"pH\"], ...",
                                                 "Bounds=[20 80;4 8],Units=[\"degC\",\"\"]);")},
        "mixture": {**MIXTURE, "source": mix.pin("mixtureSchema", "schema=patworks.doe.FactorSchema([\"Water\",\"Ethanol\",\"Acetone\"], ...",
                                                 "Types=[\"mixture\",\"mixture\",\"mixture\"],Bounds=[0 1;0 1;0 1], ...")},
    }
    f = Source(root, "DOEFactorSchemaTest.m")
    b = Source(root, "DOEPhysicalBoundsTest.m")
    factor = [
        {"name": "bounded continuous coding", "schema": "process", "physical": {"Temperature": [20, 50, 80], "pH": [4, 6, 8]},
         "coded": [[-1, -1], [0, 0], [1, 1]], "absTol": 1e-14, "units": ["degC", ""],
         "source": f.pin("boundedContinuousCodingIsHandSolvable", "testCase.verifyEqual(coded{:,:},[-1 -1;0 0;1 1],AbsTol=1e-14);")},
        {"name": "categorical labels round trip", "schema": {"names": ["Dose", "Catalyst"], "types": ["continuous", "categorical"],
                                                             "bounds": [[1, 3], [None, None]], "levels": [None, ["A", "B", "C"]]},
         "physical": {"Dose": [1, 2, 3], "Catalyst": ["C", "A", "B"]}, "coded": [[-1, 3], [0, 1], [1, 2]], "absTol": 1e-14,
         "source": f.pin("categoricalLabelsRoundTripWithoutNumericCoercion", "testCase.verifyEqual(coded{:,:},[-1 3;0 1;1 2],AbsTol=1e-14);")},
        {"name": "unknown category", "schema": {"names": ["Catalyst"], "types": ["categorical"], "levels": [["A", "B"]]},
         "physical": {"Catalyst": ["C"]}, "error": "patworks:doe:FactorLevel",
         "source": f.pin("unknownCategoricalLevelsAreRejected", "'patworks:doe:FactorLevel');")},
        {"name": "out of bounds", "schema": "process", "physical": {"Temperature": [90], "pH": [6]}, "error": "patworks:doe:FactorBounds",
         "source": f.pin("outOfBoundsAndWrongColumnsAreRejected", "testCase.verifyError(@() schema.encode(table(90,6, ...", "'patworks:doe:FactorBounds');")},
        {"name": "wrong column", "schema": "process", "physical": {"WrongName": [50], "pH": [6]}, "error": "patworks:doe:FactorNames",
         "source": f.pin("outOfBoundsAndWrongColumnsAreRejected", "VariableNames={'WrongName','pH'})), ...", "'patworks:doe:FactorNames');")},
        {"name": "mixture round trip", "schema": "mixture", "physical": {"Water": [1, 0, .2], "Ethanol": [0, 1, .3], "Acetone": [0, 0, .5]},
         "roundTrip": True, "source": f.pin("mixtureSumIsAnExplicitConstraint", "physical=table([1;0;.2],[0;1;.3],[0;0;.5], ...")},
        {"name": "mixture sum", "schema": "mixture", "physical": {"Water": [.2], "Ethanol": [.3], "Acetone": [.4]}, "error": "patworks:doe:MixtureSum",
         "source": f.pin("mixtureSumIsAnExplicitConstraint", "'patworks:doe:MixtureSum');")},
        {"name": "duplicate names", "schema": {"names": ["A", "A"], "bounds": [[0, 1], [0, 1]]}, "schemaError": "patworks:doe:FactorNames",
         "source": f.pin("duplicateNamesAndImpossibleMixturesAreRejected", "testCase.verifyError(@() patworks.doe.FactorSchema([\"A\",\"A\"], ...")},
        {"name": "impossible mixture", "schema": {"names": ["A", "B"], "types": ["mixture", "mixture"], "bounds": [[.6, 1], [.6, 1]]},
         "schemaError": "patworks:doe:MixtureBounds",
         "source": f.pin("duplicateNamesAndImpossibleMixturesAreRejected", "Types=[\"mixture\",\"mixture\"],Bounds=[.6 1;.6 1]), ...")},
        {"name": "categorical codes cannot invent levels", "schema": {"names": ["Catalyst"], "types": ["categorical"], "levels": [["A", "B"]]},
         "decode": {"Catalyst": [1.5]}, "error": "patworks:doe:FactorLevel",
         "source": f.pin("integerCategoricalCodesCannotInventLevels", "testCase.verifyError(@() schema.decode(table(1.5, ...")},
        {"name": "text bounds", "schema": {"names": ["Dose"], "bounds": "ab"}, "schemaError": "patworks:doe:FactorBounds",
         "source": f.pin("rejectsNonNumericBoundsWithoutConvertingText", "Bounds='ab'),'patworks:doe:FactorBounds');")},
        {"name": "small unit range refuses extrapolation", "schema": {"names": ["Trace"], "bounds": [[0, 1e-15]], "units": ["mol/L"]},
         "physical": {"Trace": [1e-13]}, "error": "patworks:doe:FactorBounds",
         "source": b.pin("smallUnitRangesCannotAdmitLargeRelativeExtrapolation", "outside=table(1e-13,VariableNames={'Trace'});")},
        {"name": "small unit endpoints", "schema": {"names": ["Trace"], "bounds": [[0, 1e-15]], "units": ["mol/L"]},
         "physical": {"Trace": [0, 5e-16, 1e-15]}, "coded": [[-1], [0], [1]], "absTol": 1e-14, "roundTrip": True, "roundTripAbsTol": 1e-29,
         "source": b.pin("smallUnitEndpointsKeepTheirExactPhysicalMeanings", "testCase.verifyEqual(coded.Trace,[-1;0;1],AbsTol=1e-14);",
                         "testCase.verifyEqual(restored.Trace,physical.Trace,AbsTol=1e-29);")},
    ]
    r = Source(root, "DOEResponseSurfaceTest.m")
    z1 = np.array([-1, 1, -1, 1] * 2, dtype=float)
    z2 = np.array([-1, -1, 1, 1] * 2, dtype=float)
    surface = [
        {"name": "interactions model matrix", "kind": "modelMatrix", "schema": "process", "model": "interactions",
         "runs": {"Temperature": [20, 20, 80, 80], "pH": [4, 8, 4, 8]},
         "expected": [[1, -1, -1, 1], [1, -1, 1, -1], [1, 1, -1, -1], [1, 1, 1, 1]], "absTol": 1e-14,
         "termNames": ["Intercept", "Temperature", "pH", "Temperature:pH"],
         "source": r.pin("interactionsMatchIndependentKnownColumns", "expected=[ones(4,1),[-1;-1;1;1],[-1;1;-1;1],[1;-1;-1;1]];")},
        {"name": "mixture model matrix", "kind": "modelMatrix", "schema": "mixture", "model": "linear",
         "runs": {"Water": [1, 0, 0], "Ethanol": [0, 1, 0], "Acetone": [0, 0, 1]}, "rank": 3, "cols": 3, "dropped": ["Acetone"],
         "source": r.pin("compositionUsesIndependentCoordinatesWithoutInterceptAlias", "testCase.verifyEqual(info.DroppedMixtureFactors,\"Acetone\");")},
        {"name": "categorical treatment indicators", "kind": "modelMatrix",
         "schema": {"names": ["Catalyst"], "types": ["categorical"], "levels": [["A", "B", "C"]]}, "model": "linear",
         "runs": {"Catalyst": ["A", "B", "C"]}, "expected": [[1, 0, 0], [1, 1, 0], [1, 0, 1]], "absTol": 1e-14,
         "basisNames": ["Catalyst=B", "Catalyst=C"],
         "source": r.pin("categoryModelUsesTreatmentIndicators", "testCase.verifyEqual(matrix,[1 0 0;1 1 0;1 0 1],AbsTol=1e-14);")},
        {"name": "exact interaction model", "kind": "fit", "schema": "process", "model": "interactions",
         "runs": {"Temperature": FACTORIAL["Temperature"] * 2, "pH": FACTORIAL["pH"] * 2},
         "y": 2 + 3 * z1 - 4 * z2 + 5 * z1 * z2, "coefficients": [2, 3, -4, 5], "dfe": 4, "absTol": 1e-12,
         "source": r.pin("exactInteractionModelRecoversIndependentCoefficients", "y=2+3*z(:,1)-4*z(:,2)+5*z(:,1).*z(:,2);",
                         "testCase.verifyEqual(model.Coefficients,[2;3;-4;5],AbsTol=1e-12);", "testCase.verifyEqual(model.DFE,4);")},
        {"name": "Student t intervals", "kind": "interval", "schema": {"names": ["Dose"], "bounds": [[-1, 1]]},
         "runs": {"Dose": [-1, -1, 0, 0, 1, 1]}, "y": [-2, 0, 0, 2, 2, 4], "at": {"Dose": [0]}, "prediction": 1,
         "halfWidth": 2.7764451051977987 * math.sqrt(1.5 / 6), "absTol": 1e-10,
         "source": r.pin("meanAndPredictionIntervalsUseStudentTAndResidualDof", "expectedHalfWidth=2.7764451051977987*sqrt(1.5/6);",
                         "testCase.verifyEqual([lo hi],[1-expectedHalfWidth 1+expectedHalfWidth],AbsTol=1e-10);")},
        {"name": "rank and prediction variance", "kind": "diagnostics", "schema": "process", "model": "linear",
         "runs": FACTORIAL, "at": {"Temperature": [50], "pH": [6]}, "rank": 3, "numTerms": 3, "predictionVariance": .25, "absTol": 1e-12,
         "source": r.pin("rankAndPredictionVarianceAreExplicit", "testCase.verifyEqual(info.PredictionVariance,.25,AbsTol=1e-12);",
                         "testCase.verifyEmpty(info.AliasDirections);")},
        {"name": "aliased model refused", "kind": "fitError", "schema": "process", "model": "linear",
         "runs": {"Temperature": [20, 50, 80], "pH": [4, 6, 8]}, "y": [1, 2, 3], "error": "patworks:doe:RankDeficient",
         "source": r.pin("aliasedModelIsReportedAndCannotBeFitSilently", "schema,runs,[1;2;3]),'patworks:doe:RankDeficient');")},
        {"name": "saturated fit", "kind": "saturated", "schema": {"names": ["Dose"], "bounds": [[0, 1]]},
         "runs": {"Dose": [0, 1]}, "y": [2, 4], "at": {"Dose": [.5]}, "prediction": 3, "absTol": 1e-12,
         "source": r.pin("saturatedFitHasNoFabricatedUncertainty", "testCase.verifyTrue(isnan(lo) && isnan(hi));")},
    ]
    d = Source(root, "DOEDesirabilityTest.m")
    desirability = [
        {"name": "maximize and minimize", "prediction": [[0, 0], [5, 5], [10, 10]], "options": {"goals": ["maximize", "minimize"], "bounds": [[0, 10], [0, 10]]},
         "overall": [0, .5, 0], "individual": [[0, 1], [.5, .5], [1, 0]], "absTol": 1e-14,
         "source": d.pin("maximizeAndMinimizeUseKnownBoundedGeometricMean", "testCase.verifyEqual(score,[0;.5;0],AbsTol=1e-14);")},
        {"name": "target and importance", "prediction": [[2, 5], [4, 5], [6, 5]],
         "options": {"goals": ["target", "maximize"], "bounds": [[2, 6], [0, 10]], "targets": [4, None], "importance": [1, 3]},
         "overall": [0, .5 ** .75, 0], "individual": [[0, .5], [1, .5], [0, .5]], "absTol": 1e-14,
         "source": d.pin("targetAndImportanceHaveExplicitMeaning", "testCase.verifyEqual(score,[0;.5^.75;0],AbsTol=1e-14);")},
        {"name": "target outside bounds", "prediction": [[5]], "options": {"goals": "target", "bounds": [[0, 10]], "targets": [12]},
         "error": "patworks:doe:DesirabilitySettings",
         "source": d.pin("targetOutsideBoundsIsRejected", "'patworks:doe:DesirabilitySettings');")},
    ]
    optimize = [
        {"name": "ranking with stable ties", "schema": {"names": ["Dose"], "bounds": [[0, 10]]}, "runs": {"Dose": [0, 5, 10]},
         "y": [[0, 10], [5, 5], [10, 0]], "options": {"goals": ["maximize", "maximize"], "bounds": [[0, 10], [0, 10]], "topK": 2},
         "selected": [2, 1], "desirability": [.5, 0], "absTol": 1e-12,
         "source": d.pin("candidateRankingUsesModelPredictionsAndStableTies", "testCase.verifyEqual(result.SelectedIndices,[2;1]);",
                         "testCase.verifyEqual(result.Desirability,[.5;0],AbsTol=1e-12);")},
        {"name": "constraint", "schema": {"names": ["Dose"], "bounds": [[0, 10]]}, "runs": {"Dose": [0, 5, 10]}, "y": [0, 5, 10],
         "options": {"goals": "maximize", "bounds": [[0, 10]]}, "constraintMax": 5, "selected": [2],
         "source": d.pin("constraintsAndCandidateBudgetAreEnforced", "ConstraintFcn=@(r) r.Dose<=5);", "testCase.verifyEqual(result.SelectedIndices,2);")},
        {"name": "candidate budget", "schema": {"names": ["Dose"], "bounds": [[0, 10]]}, "runs": {"Dose": [0, 5, 10]}, "y": [0, 5, 10],
         "options": {"goals": "maximize", "bounds": [[0, 10]], "maxCandidates": 2}, "error": "patworks:doe:CandidateBudget",
         "source": d.pin("constraintsAndCandidateBudgetAreEnforced", "'patworks:doe:CandidateBudget');")},
    ]
    a = Source(root, "ASCATest.m")
    av = np.repeat([-1.0, 1.0], 4)
    bv = np.tile([-1.0, -1.0, 1.0, 1.0], 2)
    rep = np.tile([-1.0, 1.0], 4)
    asca = [
        {"name": "known crossed effects", "X": np.column_stack([3 + av, 7 + 2 * bv, 6 + 3 * av * bv, .5 * rep]),
         "design": {"Instrument": av, "Temperature": bv}, "options": {},
         "sumSquares": [8, 32, 72, 2], "df": [1, 1, 1, 4], "numComponents": [1, 1, 1, 1], "absTol": 1e-12,
         "source": a.pin("knownCrossedEffectsRecoverEverySpectrum", "X=[3+a,7+2*b,6+3*a.*b,.5*replicate];",
                         "t.verifyEqual(r.Summary.SumSquares,[8;32;72;2],AbsTol=1e-12);",
                         "t.verifyEqual(sum(cat(3,r.Effects.Matrix),3).*r.Scale+r.GrandMean,X,AbsTol=1e-12);")},
        {"name": "unequal cells", "X": [[1], [2], [3], [4]], "design": {"Var1": [1, 1, 2, 2], "Var2": [1, 1, 2, 2]}, "options": {},
         "error": "patworks:doe:ASCABalance",
         "source": a.pin("equalReplicationIsCheckedAtCellLevel", "d=table([1;1;2;2],[1;1;2;2]);")},
        {"name": "unequal one factor", "X": [[1], [2], [3]], "design": {"Batch": ["a", "a", "b"]}, "options": {},
         "error": "patworks:doe:ASCABalance",
         "source": a.pin("equalReplicationIsCheckedAtCellLevel", "d=table([\"a\";\"a\";\"b\"],'VariableNames',{'Batch'});")},
        {"name": "constant channel after scaling", "X": [[1, 8], [4, 8], [3, 8], [6, 8]], "design": {"Setting": ["low", "high", "low", "high"]},
         "options": {"scale": True, "numComponents": 1}, "scale2": 1, "replicatesPerCell": 2, "absTol": 1e-14,
         "source": a.pin("constantChannelAndSingleFactorReconstructAfterScaling", "X=[1 8;4 8;3 8;6 8];",
                         "t.verifyEqual(r.Effects(1).Matrix+r.Effects(2).Matrix,(X-r.GrandMean)./r.Scale,AbsTol=1e-14);")},
        {"name": "zero effect, unreplicated", "X": [[2, 2], [2, 2]], "design": {"Level": [0, 1]}, "options": {},
         "allFractionsNaN": True, "numComponents": [0, 0], "residualDF": 0,
         "source": a.pin("zeroEffectAndUnreplicatedDesignRemainDefined", "r=patworks.doe.asca([2 2;2 2],d);",
                         "t.verifyEqual(r.Summary.NumComponents,[0;0]);")},
        {"name": "constant data scaled", "X": np.full((30, 3), .1), "design": {"Level": np.repeat([0.0, 1.0], 15)}, "options": {"scale": True},
         "totalSumSquares": 0, "scale": [1, 1, 1],
         "source": a.pin("zeroEffectAndUnreplicatedDesignRemainDefined", "repeated=patworks.doe.asca(repmat(.1,30,3),design,Scale=true);",
                         "t.verifyEqual(repeated.TotalSumSquares,0);")},
    ]
    h = Source(root, "DOEHandoffTest.m")
    join = [
        {"name": "join by id", "runIds": [RUN_IDS[k] for k in (2, 0, 3, 1)], "X": [[30, 31], [10, 11], [40, 41], [20, 21]],
         "expected": [[10, 11], [20, 21], [30, 31], [40, 41]], "counts": [1, 1, 1, 1], "absTol": 1e-14,
         "source": h.pin("spectraJoinByIDRatherThanInputRowPosition", "plan.RunIDs([3 1 4 2]),[30 31;10 11;40 41;20 21]);")},
        {"name": "duplicates need a policy", "runIds": RUN_IDS + [RUN_IDS[0]], "X": [[10], [20], [30], [40], [14]],
         "error": "patworks:doe:DuplicateRunID",
         "source": h.pin("duplicateIDsRequireExplicitReplicatePolicy", "'patworks:doe:DuplicateRunID');")},
        {"name": "duplicates averaged", "runIds": RUN_IDS + [RUN_IDS[0]], "X": [[10], [20], [30], [40], [14]], "replicates": "mean",
         "expected": [[12], [20], [30], [40]], "counts": [2, 1, 1, 1], "absTol": 1e-14,
         "source": h.pin("duplicateIDsRequireExplicitReplicatePolicy", "testCase.verifyEqual(actual,[12;20;30;40],AbsTol=1e-14);")},
        {"name": "missing run", "runIds": RUN_IDS[:3], "X": [[1], [2], [3]], "error": "patworks:doe:MissingRunID",
         "source": h.pin("missingAndExtraRunIDsFailExplicitly", "plan.RunIDs(1:3),[1;2;3]),'patworks:doe:MissingRunID');")},
        {"name": "extra run", "runIds": RUN_IDS + ["unknown"], "X": [[1], [2], [3], [4], [5]], "error": "patworks:doe:ExtraRunID",
         "source": h.pin("missingAndExtraRunIDsFailExplicitly", "[plan.RunIDs;\"unknown\"],(1:5).'),'patworks:doe:ExtraRunID');")},
    ]
    d = Source(root, "DOEDesignTest.m")
    # Plans of design() written out: the full factorial of processSchema in
    # standard order; design(Seed=2) randomises the order, which these
    # assertions do not depend on, so a fixed permutation stands in for it.
    sheets = [
        {"name": "unrandomised full factorial", "schema": "process", "physicalRuns": FACTORIAL,
         "runOrder": [1, 2, 3, 4], "expectedRunOrder": [1, 2, 3, 4], "uniqueRunIds": 4,
         "source": d.pin("fullFactorialContainsEveryKnownCorner", "testCase.verifyEqual(plan.RunOrder,(1:4).');",
                         "testCase.verifyEqual(numel(unique(plan.RunIDs)),4);")},
        {"name": "categorical replicates", "schema": {"names": ["Dose", "Catalyst"], "types": ["continuous", "categorical"],
                                                      "bounds": [[1, 3], [None, None]], "levels": [[1, 2, 3], ["A", "B"]]},
         "physicalRuns": {"Dose": [1, 2, 3, 1, 2, 3] * 2, "Catalyst": ["A"] * 3 + ["B"] * 3 + ["A"] * 3 + ["B"] * 3},
         "height": 12, "replicateGroups": 6, "sortedReplicateIndex": [1] * 6 + [2] * 6,
         "source": d.pin("levelsCategoricalFactorsAndReplicatesAreExplicit", "testCase.verifyEqual(height(plan.PhysicalRuns),12);",
                         "testCase.verifyEqual(numel(unique(plan.ReplicateGroup)),6);",
                         "testCase.verifyEqual(sort(plan.ReplicateIndex),[ones(6,1);2*ones(6,1)]);")},
    ]
    export = {"schema": "process", "physicalRuns": FACTORIAL, "runOrder": [3, 1, 4, 2], "runIds": RUN_IDS,
              "height": 4, "formatVersion": "1.0", "runs": 4,
              "source": h.pin("csvAndJsonExportWithoutOverwriting", "plan=patworks.doe.design(doetest.processSchema(),Seed=2);",
                              "testCase.verifyEqual(height(sheet),4);", "testCase.verifyEqual(sort(sheet.RunID),sort(plan.RunIDs));",
                              "testCase.verifyEqual(string(saved.FormatVersion),\"1.0\");", "testCase.verifyEqual(numel(saved.Runs),4);")}
    return {"schemas": schemas, "factorSchema": factor, "surface": surface, "desirability": desirability,
            "optimize": optimize, "asca": asca, "join": join, "sheets": sheets, "export": export,
            "plan": {"runIds": RUN_IDS, "factorial": FACTORIAL}}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    out = {
        "_comment": "Transcribed by tools/extract_augment_fixtures.py from PATworks' tests; see its docstring.",
        "randomState": random_state_cases(root),
        "augmentation": augmentation_cases(root),
        "multiway": multiway_cases(root),
        "featureSchema": feature_schema_cases(root),
        "doe": doe_cases(root),
    }
    out["patworksCommit"] = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"],
                                           capture_output=True, text=True).stdout.strip() or None
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/augment_patworks.json"
    target.write_text(json.dumps(clean(out), separators=(",", ":")) + "\n")
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

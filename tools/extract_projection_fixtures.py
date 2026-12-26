#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of rotated, sparse and kernel PCA into one fixture.

    python3 -I tools/extract_projection_fixtures.py /path/to/patworks

PATworks has no table of numbers for these functions: its tests
(tests/SubspaceRotationModelsTest.m and, for the kernel PCA,
tests/LocalKernelModelsTest.m) state loadings, options, closed forms and
what must hold, with tolerances. This script transcribes them. Every case
quotes MATLAB lines that must occur verbatim in the test (their line numbers
are recorded), so an upstream change stops the script instead of leaving a
stale fixture.

"spectra" stands in for the tests' pcaFixture(): scores of three components
on loadingFixture(), noise of 0.01 and the offsets 1 to 6, 45 samples by 6
variables. The formula is PATworks'; the normal numbers in it are NumPy's
(seed 103), as MATLAB's randn is not to be had here. What the tests state of
the data holds for any such draw. "linearData" is the other test's data, a
formula without random numbers.

Writes crates/patworks-core/tests/fixtures/projection_patworks.json, read by
crates/patworks-core/tests/projection.rs and tools/check_projection.mjs.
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


LOADINGS = np.array([[.8, .1, .2], [.7, .2, -.1], [.1, .8, .2], [.2, .7, -.1], [-.1, .2, .8], [.2, -.1, .7]])


def spectra():
    """pcaFixture() with NumPy's normal numbers."""
    random = np.random.default_rng(103)
    score = random.standard_normal((45, 3)) * [4, 1.5, .3]
    return score @ LOADINGS.T + .01 * random.standard_normal((45, 6)) + np.arange(1.0, 7.0)


def angle_oracle(a, gamma):
    """angleOracle(): the best criterion of two columns over 40001 angles."""
    angle = np.linspace(-np.pi / 2, np.pi / 2, 40001)
    first = np.outer(a[:, 0], np.cos(angle)) + np.outer(a[:, 1], np.sin(angle))
    second = -np.outer(a[:, 0], np.sin(angle)) + np.outer(a[:, 1], np.cos(angle))
    value = (first**4 + second**4).sum(0) - gamma / len(a) * ((first**2).sum(0) ** 2 + (second**2).sum(0) ** 2)
    return float(value.max())


def rotations(src):
    fixture = src.pin("function A=loadingFixture()", "A=[.8 .1 .2;.7 .2 -.1;.1 .8 .2;.2 .7 -.1;-.1 .2 .8;.2 -.1 .7];")
    a = LOADINGS
    return [
        {
            "name": "the rotation is orthogonal and the criterion never falls",
            "source": src.pin("orthomaxPreservesOrthogonalityAndCriterion", "[rotated,R,history,info]=patworks.decomposition.orthomax(A,Tolerance=1e-11);",
                              "testCase.verifyEqual(R.'*R,eye(3),AbsTol=2e-12);", "testCase.verifyEqual(rotated,A*R,AbsTol=1e-13);",
                              "testCase.verifyGreaterThanOrEqual(diff(history),-1e-11);", "testCase.verifyEqual(history(end),criterion(rotated,1),AbsTol=1e-11);",
                              "testCase.verifyTrue(info.Converged);") | {"helper": fixture},
            "loadings": a.tolist(), "options": {"tolerance": 1e-11}, "gamma": 1,
        },
        {
            "name": "two factors under quartimax reach the best of all angles",
            "source": src.pin("twoFactorQuartimaxMatchesDenseAngleOracle", 'orthomax(A,Method="quartimax",Tolerance=1e-12);',
                              "testCase.verifyGreaterThanOrEqual(history(end),expected-1e-8);", "testCase.verifyEqual(history(end),criterion(rotated,0),AbsTol=1e-12);") | {"helper": fixture},
            "loadings": a[:, :2].tolist(), "options": {"method": "quartimax", "tolerance": 1e-12}, "gamma": 0, "atLeast": angle_oracle(a[:, :2], 0) - 1e-8,
        },
        {
            "name": "equamax of three factors is the weight 1.5",
            "source": src.pin("namedOrthomaxPresetsMatchTheirNumericGamma", 'orthomax(A,Method="equamax");', "orthomax(A,Gamma=1.5);",
                              "testCase.verifyEqual(named,numeric,AbsTol=1e-12);") | {"helper": fixture},
            "loadings": a.tolist(), "options": {"method": "equamax"}, "gamma": 1.5, "sameAs": {"gamma": 1.5},
        },
        {
            "name": "one row under quartimax",
            "source": src.pin("singleRowQuartimaxImprovesTheCriterion", 'orthomax([1 1],Method="quartimax");', "testCase.verifyEqual(rotated,[sqrt(2) 0],AbsTol=1e-12);",
                              "testCase.verifyEqual(history(end),4,AbsTol=2e-12);", "testCase.verifyGreaterThan(history(end),history(1));"),
            "loadings": [[1, 1]], "options": {"method": "quartimax"}, "gamma": 0, "rotated": [[float(np.sqrt(2)), 0]], "last": 4,
        },
        {
            "name": "normalised, with a row of zeros and at 1e80 times the size",
            "source": src.pin("normalizedRotationHandlesZeroRowsAndScale", "A=[loadingFixture();zeros(1,3)];", "orthomax(A,Normalize=true);", "orthomax(1e80*A,Normalize=true);",
                              "testCase.verifyEqual(second/1e80,first,AbsTol=1e-12);", "testCase.verifyEqual(first(end,:),zeros(1,3));") | {"helper": fixture},
            "loadings": np.vstack([a, np.zeros((1, 3))]).tolist(), "options": {"normalize": True}, "scaled": 1e80,
        },
        {
            "name": "a negative weight",
            "source": src.pin("inputErrorsAreExplicit", "orthomax(ones(3),Gamma=-1),'patworks:decomposition:OrthomaxGamma');"),
            "loadings": np.ones((3, 3)).tolist(), "options": {"gamma": -1}, "error": "patworks:decomposition:OrthomaxGamma",
        },
    ]


def turned_models(src):
    """What the tests say of models turned by 0.6 rad, or by orthomax."""
    c, s = float(np.cos(.6)), float(np.sin(.6))
    return {
        "rotation": [[c, -s], [s, c]],
        "pca": {
            "source": [
                src.pin("rotatedPcaRetainsReconstructionAndFullCovarianceT2", "base=patworks.decomposition.PCA(NumComponents=2).fit(X);", "R=[cos(.6) -sin(.6);sin(.6) cos(.6)];",
                        "probe=X(1:6,:)+.2;", "testCase.verifyEqual(after,before,AbsTol=2e-12);", "testCase.verifyEqual(actual.HotellingT2,expected,AbsTol=2e-11);",
                        "testCase.verifyGreaterThan(abs(rotated.ScoreCovariance(1,2)),.1);"),
                src.pin("orthomaxAcceptsFittedPcaWithoutRefitting", "testCase.verifyEqual(model.Mean,base.Mean);", "testCase.verifyEqual(model.XLoadings,base.XLoadings*R,AbsTol=1e-12);"),
                src.pin("rotatedPcaInspectorAndContributionsUseFullCovariance", "testCase.verifyEqual(actual.T2Contributions,original.T2Contributions,AbsTol=1e-10);",
                        "testCase.verifyEqual(actual.QResiduals,original.QResiduals,AbsTol=1e-12);"),
            ],
            "components": 2, "probe": {"rows": 6, "plus": .2},
            "limits": {"reconstruction": 2e-12, "hotellingT2": 2e-11, "loadings": 1e-12, "t2Contributions": 1e-10, "qResiduals": 1e-12}, "covarianceAbove": .1,
        },
        "predictor": {
            "source": [
                src.pin("rotatedPlsPreservesWholePredictionsAndNativeT2", "X=pcaFixture();y=X(:,1)-.3*X(:,3);", "base=patworks.regression.PLS(NumComponents=2).fit(X,y);", "probe=X(1:8,:)+.1;",
                        "testCase.verifyEqual(model.predict(probe),base.predict(probe));", "testCase.verifyEqual(model.Coef,base.Coef);",
                        "testCase.verifyEqual(after.predictResiduals(probe),before.predictResiduals(probe),AbsTol=1e-10);"),
                src.pin("rotatedPcrPreservesCalibrationRegressionAndReconstruction", "testCase.verifyEqual(model.predict(probe),base.predict(probe));",
                        "(base.transform(probe)*base.XLoadings.').*base.XScale+base.XMean,AbsTol=1e-10);"),
                src.pin("rotatedPlsInspectorLabelsAllocatedVarianceAndCoordinates", "testCase.verifyEqual(inspector.getYScores(),originalY*R,AbsTol=1e-11);"),
                src.pin("rotatedPlsRejectsSequentialInnerRelationsExplicitly", "'patworks:diagnostics:RotatedInnerRelations');"),
                src.pin("rotatedPlsdaPreservesLabelsAndRejectsRegressionInspector", 'labels=repmat("amber",size(X,1),1);labels(X(:,1)>median(X(:,1)))="violet";', "testCase.verifyEqual(model.predict(X),base.predict(X));"),
                src.pin("rotatingFittedPipelineRetainsPrefixAndPrediction", "pipeline=patworks.Pipeline({patworks.preprocessing.StandardScaler(), ...", "testCase.verifyEqual(model.predict(X),pipeline.predict(X));",
                        "pipeline.transform(X)*model.Steps{end}.RotationMatrix,AbsTol=1e-11);", 'testCase.verifyEqual(metadata.FeatureNames,["rotatedlv0" "rotatedlv1"]);'),
            ],
            "components": 2, "response": [1, 0, -.3, 0, 0, 0], "probe": {"rows": 8, "plus": .1},
            "limits": {"hotellingT2": 1e-10, "reconstruction": 1e-10, "yScores": 1e-11, "scores": 1e-11}, "names": ["rotatedlv0", "rotatedlv1"],
        },
    }


def sparse_models(src):
    return {
        "relaxed": {
            "source": src.pin("sparseRelaxedBoundRecoversPcaSubspace", "L1Bound=sqrt(size(X,2)),Algorithm=SparseAlgorithm).fit(X);", "base.inverseTransform(base.transform(X)),AbsTol=1e-10);",
                              "testCase.verifyEqual(sum(model.ExplainedVarianceRatio),sum(base.ExplainedVarianceRatio),AbsTol=1e-12);"),
            "options": {"numComponents": 2, "l1Bound": float(np.sqrt(6))}, "algorithms": ["deflation", "als"], "limits": {"reconstruction": 1e-10, "ratio": 1e-12},
        },
        "bounded": {
            "source": src.pin("sparseLoadingsRespectUnitAndL1Constraints", "model=patworks.decomposition.SparsePCA(NumComponents=2,L1Bound=1.4, ...", "Algorithm=SparseAlgorithm,MaxIterations=300).fit(X);",
                              "testCase.verifyEqual(sum(model.XLoadings.^2,1),ones(1,2),AbsTol=1e-10);", "testCase.verifyLessThanOrEqual(sum(abs(model.XLoadings),1),1.4+1e-9);"),
            "options": {"numComponents": 2, "l1Bound": 1.4, "maxIterations": 300}, "algorithms": ["deflation", "als"], "limits": {"length": 1e-10, "sum": 1e-9},
        },
        "algebra": {
            "source": [
                src.pin("sparseProjectionAndT2MatchIndependentLinearAlgebra", "X=pcaFixture();model=patworks.decomposition.SparsePCA(NumComponents=2,L1Bound=1.4).fit(X);", "probe=X(1:5,:)+.1;", "scores=(probe-model.Mean)./model.XScale*pinv(model.XLoadings).';",
                        "expected=sum((centered/model.ScoreCovariance).*centered,2);", "testCase.verifyEqual(model.transform(probe),scores,AbsTol=1e-11);", "testCase.verifyEqual(actual.HotellingT2,expected,AbsTol=1e-10);"),
                src.pin("sparseVarianceTableUsesNestedProjectionFits", "testCase.verifyEqual(cumsum(model.ExplainedVarianceRatio),cumulative(:),AbsTol=1e-10);", "testCase.verifyGreaterThanOrEqual(model.ExplainedVarianceRatio,-1e-12);"),
                src.pin("sparsePcaWorksInInspectorAndPipeline", "testCase.verifyEqual(contributions.HotellingT2,model.diagnostics(X).HotellingT2,AbsTol=1e-10);"),
            ],
            "options": {"numComponents": 2, "l1Bound": 1.4}, "probe": {"rows": 5, "plus": .1}, "limits": {"scores": 1e-11, "hotellingT2": 1e-10, "cumulative": 1e-10, "ratioAbove": -1e-12},
        },
        "nonnegative": {
            "source": src.pin("sparseNonnegativeOrthogonalAlgorithmScoresAreExplicit", "model=patworks.decomposition.SparsePCA(NumComponents=2,L1Bound=1.8, ...", 'Algorithm="als",Nonnegative=true,OrthogonalScores=true,MaxIterations=100).fit(X);',
                              "testCase.verifyGreaterThanOrEqual(model.XLoadings,0);", "testCase.verifyEqual(normalized.'*normalized,eye(2),AbsTol=1e-9);", "testCase.verifyEqual(model.transform(X),model.XScores,AbsTol=1e-12);"),
            "options": {"numComponents": 2, "l1Bound": 1.8, "algorithm": "als", "nonnegative": True, "orthogonalScores": True, "maxIterations": 100}, "limits": {"orthogonal": 1e-9, "scores": 1e-12},
        },
        "refused": {
            "source": src.pin("inputErrorsAreExplicit", "SparsePCA(L1Bound=.5).fit(pcaFixture()),'patworks:decomposition:SparseL1Bound');"),
            "options": {"l1Bound": .5}, "error": "patworks:decomposition:SparseL1Bound",
        },
    }


def kernel_models(src):
    data = src.pin("function [X, y, Xnew] = linearData()", "n = 30; p = 12;", "X = sin(0.37 * t * v / p + 0.2 * v) + 0.3 * cos(0.9 * t + 0.5 * v) + 0.05 * t / n;",
                   "s = (1:6).' + 0.5;", "Xnew = sin(0.37 * s * v / p + 0.2 * v) + 0.3 * cos(0.9 * s + 0.5 * v) + 0.05 * s / n;")
    n, p, v = 30, 12, np.arange(1.0, 13)
    rows = lambda t: np.sin(0.37 * t * v / p + 0.2 * v) + 0.3 * np.cos(0.9 * t + 0.5 * v) + 0.05 * t / n
    return {
        "linearData": {"source": data, "X": rows(np.arange(1.0, n + 1)[:, None]).tolist(), "Xnew": rows(np.arange(1.0, 7)[:, None] + 0.5).tolist()},
        "linear": {
            "source": src.pin("kernelPCAWithLinearKernelIsPCA", 'kpca = fit(patworks.decomposition.KernelPCA(NumComponents=3, Kernel="linear"), X);', "testCase.verifyEqual(actual .* signs, expected, AbsTol=1e-8);",
                              "testCase.verifyEqual(abs(kpca.XScores), abs(pcaModel.XScores), AbsTol=1e-8);", "reshape(pcaModel.ExplainedVariance, [], 1), RelTol=1e-10);"),
            "options": {"numComponents": 3, "kernel": "linear"}, "limits": {"scores": 1e-8, "variance": 1e-10},
        },
        "rbf": {
            "source": src.pin("kernelPCATransformOfCalibrationGivesScores", 'model = fit(patworks.decomposition.KernelPCA(NumComponents=2, Kernel="rbf"), X);', "testCase.verifyEqual(model.transform(X), model.XScores, AbsTol=1e-8);",
                              "testCase.verifyTrue(all(diff(model.Eigenvalues) <= 0));"),
            "options": {"numComponents": 2, "kernel": "rbf"}, "limits": {"scores": 1e-8},
        },
        "refused": {
            "source": src.pin("valueSemanticsAndErrors", "NumComponents=50, Kernel=\"linear\"), X), 'patworks:decomposition:TooManyComponents');"),
            "options": {"numComponents": 50, "kernel": "linear"}, "error": "patworks:decomposition:TooManyComponents",
        },
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    src = Source(root, "SubspaceRotationModelsTest.m")
    data = src.pin("function X=pcaFixture()", "stream=RandStream('mt19937ar','Seed',103);", "score=randn(stream,45,3).*[4 1.5 .3];",
                   "X=score*loadingFixture().'+.01*randn(stream,45,6)+[1 2 3 4 5 6];")
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; the normal numbers of `spectra` are NumPy's.",
        "spectra": {"source": data, "X": spectra().tolist()},
        "rotations": rotations(src),
        "turned": turned_models(src),
        "sparse": sparse_models(src),
        "kernel": kernel_models(Source(root, "LocalKernelModelsTest.m")),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/projection_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {', '.join(f'{len(v)} {k}' for k, v in out.items() if isinstance(v, list))}; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

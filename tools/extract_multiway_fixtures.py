#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of PARAFAC, Tucker, N-PLS and MLPCA into one fixture.

    python3 -I tools/extract_multiway_fixtures.py /path/to/patworks

PATworks has no table of numbers for these models: its tests state arrays by
formula and what must hold of a fit (an exact reconstruction, factors that
match the ones the array was made of, orthonormal bases, a falling objective,
an error). This script transcribes them. Every case quotes MATLAB lines that
must occur verbatim in the test (their line numbers are recorded), so an
upstream change stops the script instead of leaving a stale fixture. The
arrays are evaluated here with NumPy from the test's own expressions. MATLAB's
rand(RandStream("mt19937ar", "Seed", s)) is NumPy's RandomState(s).random_sample
(filled column by column), so the arrays with gaps are the tests' own; the
draws of randn are not to be had outside MATLAB, and the one case that uses
them (multiwayParafacTuckerNplsAndMlpcaParity) has NumPy's.

Sources in the PATworks repository (tests/): MultiwayCPExpansionTest.m,
MultiwayTuckerExpansionTest.m, MultiwayTuckerDenseCoreTest.m,
MultiwayNumericCountsExpansionTest.m, MultiwayExpansionTest.m (its two tests
of these models), MissingDataFitTest.m (parts b, e, f, g),
NativeNPLSTest.m, NativeMLPCATest.m and CoreRefactorParityTest.m. Not transcribed: saving a model
to a MAT-file, the state of MATLAB's global stream, the classes of integer
options, the workers of MLPCA, and the kron oracle's sizes in bytes.

Arrays are in C order, a gap is null. What a case expects:
  reconstructs    reconstruct() gives this array (a name) within reconstructTol
  queries         for each {array, tol}: inverseTransform(transform(q)) = q
  matches         the profiles of a mode are these columns, up to sign and order
  unit, orthonormal, history, converged, reason, iterations, mean, ...  by name
The cases of N-PLS ("npls") also have responses, one row per sample, and what
new arrays are predicted to have (predicts: {array, gives, tol}).
The cases of MLPCA ("mlpca") name matrices of their own: the data, their standard
deviations, and what comes out.
Writes crates/patworks-core/tests/fixtures/multiway_patworks.json, read by
multiway_models.rs, npls_models.rs and mlpca_models.rs in
crates/patworks-core/tests and by tools/check_multiway.mjs.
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


def outer(a, b, c):
    return np.einsum("i,j,k->ijk", np.asarray(a, float), np.asarray(b, float), np.asarray(c, float))


def qr(*columns):
    return np.linalg.qr(np.column_stack(columns))[0]  # LAPACK, as MATLAB's qr(X,0)


def four_way():
    return np.einsum("i,j,k,l->ijkl", [1.0, 2, 3], [1.0, -2, 4, 3], [0.5, 2], np.arange(-2.0, 3))


def trilinear():
    """MissingDataFitTest's trilinearTensor(), exact."""
    r = np.random.RandomState(5)
    draw = lambda rows: r.random_sample(rows * 3).reshape(rows, 3, order="F")
    a, b, c = 1 + draw(8), draw(10), draw(9)
    return np.einsum("ir,jr,kr->ijk", a, b, c)


def mcar(shape, fraction, seed):
    """MissingDataFitTest's mcarMask()."""
    gaps = np.random.RandomState(seed).random_sample(int(np.prod(shape))) < fraction
    rows = gaps.reshape(shape[0], -1, order="F")
    rows[rows.all(axis=1), 0] = False
    rows[0, rows.all(axis=0)] = False
    return rows.reshape(shape, order="F")


def cases(root):
    cp = Source(root, "MultiwayCPExpansionTest.m")
    tucker = Source(root, "MultiwayTuckerExpansionTest.m")
    dense = Source(root, "MultiwayTuckerDenseCoreTest.m")
    counts = Source(root, "MultiwayNumericCountsExpansionTest.m")
    unfolding = Source(root, "MultiwayExpansionTest.m")
    missing = Source(root, "MissingDataFitTest.m")
    parity = Source(root, "CoreRefactorParityTest.m")

    helpers = {
        "rankOne": cp.pin("[X,A,B,C]=rankOne()", "A=[1;-2;3;2;.5]; B=[2;1;-1;3;4;.25]; C=(-4:4).';"),
        "rankTwo": cp.pin("[X,A,B,C]=rankTwo()", "[A,~]=qr([ones(5,1),(-2:2).'],0);", "[B,~]=qr([ones(6,1),cos((0:5).')],0);",
                          "[C,~]=qr([sin((1:9).'/3),cos((1:9).'/5)],0);", "C=C.*[3 1]; X=outer(A(:,1),B(:,1),C(:,1))+outer(A(:,2),B(:,2),C(:,2));"),
        "trilinear": missing.pin("tensor = trilinearTensor(noise)", "stream = RandStream('mt19937ar', 'Seed', 5);", "A = 1 + rand(stream, 8, 3);",
                                 "B = rand(stream, 10, 3);", "C = rand(stream, 9, 3);", "tensor = reshape(A * kr.', 8, 10, 9) + noise * randn(stream, 8, 10, 9);"),
        "mcarMask": missing.pin("gaps = mcarMask(sizes, fraction, seed)", "gaps = rand(stream, sizes) < fraction;", "rows = reshape(gaps, sizes(1), []);",
                                "rows(all(rows, 2), 1) = false;", "rows(1, all(rows, 1)) = false;"),
    }

    arrays = {}

    def keep(name, x):
        x = np.asarray(x, float)
        arrays[name] = {"data": [None if np.isnan(v) else float(v) for v in x.ravel()], "shape": list(x.shape)}
        return name

    out = []

    def case(model, name, source, x, options, **expect):
        out.append({"model": model, "name": name, "source": source, "array": x, "options": options, "expect": expect})

    # ------------------------------------------------------------ PARAFAC
    A1, B1, C1 = np.array([1, -2, 3, 2, 0.5]), np.array([2, 1, -1, 3, 4, 0.25]), np.arange(-4.0, 5)
    one = outer(A1, B1, C1)
    x1 = keep("rankOne", one)
    A, B = qr(np.ones(5), np.arange(-2.0, 3)), qr(np.ones(6), np.cos(np.arange(6.0)))
    t = np.arange(1.0, 10)
    C = qr(np.sin(t / 3), np.cos(t / 5)) * [3, 1]
    two = outer(A[:, 0], B[:, 0], C[:, 0]) + outer(A[:, 1], B[:, 1], C[:, 1])
    x2 = keep("rankTwo", two)
    query1 = keep("rankOneQuery", outer(A1, B1, [3, -2, 7]))
    rank1 = {"numComponents": 1, "center": False, "sampleMode": 3}
    rank2 = {"numComponents": 2, "center": False, "sampleMode": 3}
    fit1 = "fitted=patworks.multiway.PARAFAC(NumComponents=1,Center=false,SampleMode=3).fit(X);"
    fit2 = "fitted=patworks.multiway.PARAFAC(NumComponents=2,Center=false,SampleMode=3).fit(X);"

    case("parafac", "a rank-one array is found exactly",
         cp.pin("rankOneReconstructionIsAnalytical", fit1, "testCase.verifyEqual(fitted.reconstruct(),X,AbsTol=1e-10);",
                "testCase.verifyLessThan(fitted.ObjectiveHistory(end),1e-18);"),
         x1, rank1, reconstructs=x1, reconstructTol=1e-10, objectiveBelow=1e-18)
    case("parafac", "two components are found as they were made",
         cp.pin("rankTwoFactorsRecoverSeparablePatterns", fit2, "testCase.verifyEqual(fitted.reconstruct(),X,AbsTol=2e-7);",
                "testCase.verifyEqual(sort(max(abs(A.'*fitted.Factors{1}),[],1)),[1 1],AbsTol=1e-7);",
                "testCase.verifyEqual(vecnorm(fitted.Factors{1}),[1 1],AbsTol=1e-12);"),
         x2, rank2, reconstructs=x2, reconstructTol=2e-7, matches={"1": A.tolist(), "2": B.tolist()}, matchesTol=1e-7, unit=1e-12)
    transformed = outer(A[:, 1] * 7, B[:, 1] / 2, C[:, 1] * (2 / 7)) + outer(-A[:, 0], B[:, 0] / 3, -C[:, 0] * 3)
    case("parafac", "components in another order, scaled and mirrored, stand for the same array",
         cp.pin("scalingAndPermutationDoNotAlterTheRepresentedTensor", "transformed=outer(A(:,2)*7,B(:,2)/2,C(:,2)*(2/7))+ ...",
                "outer(-A(:,1),B(:,1)/3,-C(:,1)*3);", "testCase.verifyEqual(second.reconstruct(),first.reconstruct(),AbsTol=4e-7);"),
         keep("rankTwoTransformed", transformed), rank2, reconstructs=x2, reconstructTol=4e-7)
    case("parafac", "new batches are scored on the calibration's patterns",
         cp.pin("newCompleteBatchesUseCalibrationFeaturePatterns", "query=outer(A,B,[3;-2;7]);", "testCase.verifySize(scores,[3 1]);",
                "testCase.verifyEqual(fitted.inverseTransform(scores),query,AbsTol=1e-10);"),
         x1, rank1, queries=[{"array": query1, "tol": 1e-10, "samples": 3}])
    case("parafac", "the samples may be the first mode",
         cp.pin("sampleModePermutationIsExplicit", "fitted=patworks.multiway.PARAFAC(NumComponents=1,Center=false,SampleMode=1).fit(permute(X,[3 1 2]));",
                "testCase.verifyEqual(actual,permute(query,[3 1 2]),AbsTol=1e-10);"),
         keep("rankOneFirst", np.transpose(one, [2, 0, 1])), {"numComponents": 1, "center": False, "sampleMode": 1},
         queries=[{"array": keep("rankOneFirstQuery", np.transpose(outer(A1, B1, [3, -2, 7]), [2, 0, 1])), "tol": 1e-10, "samples": 3}])
    shifted = one + outer(A1, B1, np.full(9, 20.0))
    case("parafac", "new batches are centered by the calibration's mean",
         cp.pin("heldoutBatchUsesTrainingCenter", "X=X+outer(A,B,20*ones(size(X,3),1));", "fitted=patworks.multiway.PARAFAC(NumComponents=1,Center=true,SampleMode=3).fit(X);",
                "query=outer(A,B,[20;30]);", "testCase.verifyEqual(actual,query,AbsTol=1e-10);",
                "testCase.verifyEqual(fitted.Mean,mean(reshape(permute(X,[3 1 2]),size(X,3),[]),1),AbsTol=1e-14);"),
         keep("rankOneShifted", shifted), {"numComponents": 1, "center": True, "sampleMode": 3},
         queries=[{"array": keep("rankOneShiftedQuery", outer(A1, B1, [20, 30])), "tol": 1e-10, "samples": 2}],
         mean=shifted.mean(axis=2).ravel().tolist(), meanTol=1e-14)
    x4 = keep("fourWay", four_way())
    case("parafac", "an array of four modes",
         cp.pin("fourWayRankOnePreservesAllModeSizes", "fitted=patworks.multiway.PARAFAC(NumComponents=1,Center=false,SampleMode=4).fit(X);",
                "testCase.verifyEqual(fitted.reconstruct(),X,AbsTol=1e-10);", "testCase.verifySize(fitted.transform(X),[5 1]);"),
         x4, {"numComponents": 1, "center": False, "sampleMode": 4}, reconstructs=x4, reconstructTol=1e-10, queries=[{"array": x4, "tol": 1e-10, "samples": 5}])
    case("parafac", "one new batch may come without its mode",
         cp.pin("singletonNewTrailingSampleModeIsAccepted", "query=2*A*B.';", "testCase.verifyEqual(actual,query,AbsTol=1e-10);"),
         x1, rank1, queries=[{"array": keep("oneBatch", 2 * np.outer(A1, B1)), "tol": 1e-10, "samples": 1}])
    noisy = one.copy()
    noisy[1, 2, 3] += 0.4
    case("parafac", "residuals per sample, and an objective that falls",
         cp.pin("diagnosticsAreSampleResolvedAndObjectiveIsHonest", "noisy=X; noisy(2,3,4)=noisy(2,3,4)+.4;",
                "testCase.verifyEqual(diagnostics.QResiduals,sum(residual.^2,2),AbsTol=1e-12);", "testCase.verifyTrue(all(diff(fitted.ObjectiveHistory)<=1e-10));",
                "testCase.verifyEqual(fitted.NumIterations,numel(fitted.ObjectiveHistory)-1);"),
         x1, rank1, history=1e-10, residualsOf=keep("rankOneNoisy", noisy), residualsTol=1e-12)
    case("parafac", "a limit of the iterations is no convergence",
         cp.pin("iterationLimitIsNotAConvergenceClaim", "Initialization=\"random\",Seed=19,MaxIterations=1,Tolerance=1e-14,SampleMode=3).fit(X);",
                "testCase.verifyFalse(fitted.Converged);", "testCase.verifyEqual(fitted.TerminationReason,\"maximum-iterations\");"),
         x2, rank2 | {"initialization": "random", "seed": 19, "maxIterations": 1, "tolerance": 1e-14}, converged=False, reason="maximum-iterations", iterations=1)
    case("parafac", "what does not fit is refused",
         cp.pin("invalidShapesAndDegenerateInputsFailClearly", "testCase.verifyError(@() fitted.transform(ones(4,6,2)), ...", "'patworks:multiway:ShapeMismatch');",
                "testCase.verifyError(@() fitted.inverseTransform(ones(3,2)), ...", "'patworks:multiway:ScoreShape');"),
         x1, rank1, refusedQuery={"shape": [4, 6, 2], "error": "patworks:multiway:ShapeMismatch"}, refusedScores={"rows": 3, "cols": 2, "error": "patworks:multiway:ScoreShape"})
    case("parafac", "an array of zeros is refused",
         cp.pin("invalidShapesAndDegenerateInputsFailClearly", "testCase.verifyError(@() template.fit(zeros(5,6,7)), ...", "'patworks:multiway:DegenerateTensor');"),
         keep("zeros", np.zeros((5, 6, 7))), rank1, error="patworks:multiway:DegenerateTensor")
    small = keep("small", outer([1, 2, 3], [2, 1, -1, 3], np.arange(-2.0, 3)))
    case("parafac", "two iterations, and three values of the objective",
         counts.pin("cpIntegerControlOptionsHaveDoubleArithmetic", "SampleMode=uint8(3),MaxIterations=uint8(2),Seed=uint32(17),Center=true);",
                    "testCase.verifyEqual(fitted.NumIterations,2);", "testCase.verifyNumElements(fitted.ObjectiveHistory,3);"),
         small, {"numComponents": 1, "sampleMode": 3, "maxIterations": 2, "seed": 17, "center": True}, iterations=2)
    units = np.zeros((4, 2, 2))
    units[:, 0, 0] = [1, -1, 1, -1]
    entry = keep("oneEntry", units)
    query = np.zeros((2, 2, 2))
    query[0, 0, 0], query[1, 1, 1] = 3, 4
    corner = keep("oneEntryQuery", query)
    pinned = unfolding.pin("relativeReconstructionErrorIgnoresDataUnits", "X=zeros(4,2,2); X(:,1,1)=[1;-1;1;-1];", "query=zeros(2,2,2); query(1,1,1)=3; query(2,2,2)=4;",
                           "for unit=[1 1e-9 1e-12]", "testCase.verifyEqual(result.RelativeReconstructionError,0.8,RelTol=1e-13);")
    relative = {"array": corner, "units": [1, 1e-9, 1e-12], "value": 0.8, "relTol": 1e-13}
    case("parafac", "the relative error has no unit", pinned, entry, {"numComponents": 1, "center": False}, relativeError=relative)

    # ------------------------------------------------------------- Tucker
    ranks = {"ranks": [2, 2, 2], "center": False, "sampleMode": 3}
    fixture_noise = np.sin(np.arange(1.0, 271).reshape(two.shape, order="F"))
    slight = keep("rankTwoSlightNoise", two + 0.002 * fixture_noise)
    slow = np.sin(np.arange(1.0, 271).reshape(two.shape, order="F") / 7)
    visible, strong = keep("rankTwoNoise", two + 0.03 * slow), keep("rankTwoStrongNoise", two + 0.1 * slow)
    A3, B3 = A, qr(np.ones(6), np.cos(np.arange(1.0, 7)), np.sin(np.arange(1.0, 7) / 3))
    C3 = qr(np.sin(t / 3), np.cos(t / 5))
    G = np.stack([[[1, .2, .4], [.5, -.3, .1]], [[.2, 1, -.5], [1, .7, .3]]], axis=2)
    expanded = lambda c: np.einsum("abc,ia,jb,kc->ijk", G, A3, B3, c)
    x3, query3 = keep("denseCore", expanded(C3)), keep("denseCoreQuery", expanded(np.array([[2, -1], [-.5, 3], [1.3, .7]])))
    first = np.transpose(two, [2, 0, 1])
    for algorithm in ("hosvd", "hooi"):
        with_ = {"algorithm": algorithm}
        case("tucker", f"{algorithm}: an array of rank 2, 2, 2 is found exactly",
             tucker.pin("multilinearRankTwoTensorReconstructsExactly", "fitted=patworks.multiway.Tucker(Ranks=[2 2 2],Center=false,Algorithm=algorithm,SampleMode=3).fit(X);",
                        "testCase.verifyEqual(fitted.reconstruct(),X,AbsTol=2e-10);", "testCase.verifyEqual(fitted.Factors{1}.'*fitted.Factors{1},eye(2),AbsTol=2e-12);"),
             x2, ranks | with_, reconstructs=x2, reconstructTol=2e-10, orthonormal=2e-12)
        q = outer(A[:, 0], B[:, 0], [3, 2, -1]) + outer(A[:, 1], B[:, 1], [-1, 4, 2])
        case("tucker", f"{algorithm}: new batches are scored on the calibration's patterns",
             tucker.pin("calibratedPatternsProjectNewCompleteBatches", "query=outer(A(:,1),B(:,1),[3;2;-1])+outer(A(:,2),B(:,2),[-1;4;2]);",
                        "testCase.verifyEqual(fitted.inverseTransform(scores),query,AbsTol=2e-10);"),
             x2, ranks | with_, queries=[{"array": keep("rankTwoQuery", q), "tol": 2e-10, "samples": 3}])
        q = np.transpose(outer(A[:, 0], B[:, 0], [8, 13]) + outer(A[:, 1], B[:, 1], [-3, 11]), [2, 0, 1])
        case("tucker", f"{algorithm}: samples first, and the calibration's mean",
             tucker.pin("sampleModePermutationAndCenterAreFixed", "X=permute(X,[3 1 2]);", "fitted=patworks.multiway.Tucker(Ranks=[2 2 2],Center=true, ...",
                        "testCase.verifyEqual(fitted.reconstruct(query),query,AbsTol=3e-10);"),
             keep("rankTwoFirst", first), {"ranks": [2, 2, 2], "center": True, "sampleMode": 1} | with_,
             queries=[{"array": keep("rankTwoFirstQuery", q), "tol": 3e-10, "samples": 2}], mean=first.mean(axis=0).ravel().tolist(), meanTol=1e-14)
        case("tucker", f"{algorithm}: the objective is that of core and bases",
             tucker.pin("objectiveMatchesActualCoreFactorReconstruction", "noisy=X+.002*sin(reshape(1:numel(X),size(X)));",
                        "testCase.verifyEqual(fitted.ObjectiveHistory(end),sum(residual.^2,'all'),AbsTol=1e-10);", "testCase.verifyTrue(all(diff(fitted.ObjectiveHistory)<=1e-10));"),
             slight, ranks | with_, history=1e-10, objectiveIsReconstruction=1e-10)
        case("tucker", f"{algorithm}: the patterns are the core times the bases",
             tucker.pin("calibratedPatternsMatchExplicitSmallKroneckerOracle", "fitted=patworks.multiway.Tucker(Ranks=[5 6 2],Center=false,Algorithm=algorithm,SampleMode=3).fit(X);",
                        "explicitKronecker=kron(fitted.Factors{2},fitted.Factors{1});", "testCase.verifyEqual(fitted.FeatureBasis,expected,AbsTol=3e-12);"),
             x2, {"ranks": [5, 6, 2], "center": False, "sampleMode": 3} | with_, patterns=3e-12, orthonormal=2e-12)
        case("tucker", f"{algorithm}: a dense core, and new samples of it",
             dense.pin("denseCoreRetainsRankThreeModeAndHeldoutPatterns", "[B,~]=qr([ones(6,1),cos((1:6).'),sin((1:6).'/3)],0);", "core=cat(3,[1 .2 .4;.5 -.3 .1],[.2 1 -.5;1 .7 .3]);",
                       "fitted=patworks.multiway.Tucker(Ranks=[2 3 2],Center=false,Algorithm=algorithm,SampleMode=3).fit(X);", "testCase.verifyEqual(independent,X,AbsTol=4e-11);",
                       "testCase.verifyEqual(fitted.reconstruct(query),query,AbsTol=8e-11);"),
             x3, {"ranks": [2, 3, 2], "center": False, "sampleMode": 3} | with_, reconstructs=x3, reconstructTol=4e-11, queries=[{"array": query3, "tol": 8e-11, "samples": 3}])
    case("tucker", "hosvd says that it did not iterate, and scores are projections",
         tucker.pin("projectionDiagnosticsDoNotPretendHOSVDFactorsAreNewScores", "noisy=X+.03*sin(reshape(1:numel(X),size(X))/7);",
                    "testCase.verifyEqual(fitted.TrainingScores,fitted.transform(noisy),AbsTol=1e-12);", "testCase.verifyEqual(fitted.TerminationReason,\"hosvd-completed\");"),
         visible, ranks | {"algorithm": "hosvd"}, converged=False, reason="hosvd-completed", iterations=0, residualsOf=visible, residualsTol=1e-12, ownScores=1e-12)
    case("tucker", "an array of four modes",
         tucker.pin("rankOneFourWayTuckerKeepsTensorStructure", "fitted=patworks.multiway.Tucker(Ranks=[1 1 1 1],Center=false,SampleMode=4).fit(X);",
                    "testCase.verifyEqual(fitted.reconstruct(),X,AbsTol=2e-10);"),
         x4, {"ranks": [1, 1, 1, 1], "center": False, "sampleMode": 4}, reconstructs=x4, reconstructTol=2e-10, queries=[{"array": x4, "tol": 2e-10, "samples": 5}])
    case("tucker", "a limit of the iterations is no convergence",
         tucker.pin("hooiIterationLimitRemainsExplicit", "noisy=X+.1*sin(reshape(1:numel(X),size(X))/7);", "Algorithm=\"hooi\",MaxIterations=1,Tolerance=1e-15,SampleMode=3).fit(noisy);",
                    "testCase.verifyEqual(fitted.TerminationReason,\"maximum-iterations\");"),
         strong, ranks | {"algorithm": "hooi", "maxIterations": 1, "tolerance": 1e-15}, converged=False, reason="maximum-iterations", iterations=1)
    rejects = tucker.pin("rejectsIncompatibleRanksAndTensorShapes", "testCase.verifyError(@() patworks.multiway.Tucker(Ranks=[2 2],Center=false,SampleMode=3).fit(X), ...",
                         "'patworks:multiway:Ranks');", "testCase.verifyError(@() patworks.multiway.Tucker(Ranks=[6 2 2],Center=false,SampleMode=3).fit(X), ...",
                         "testCase.verifyError(@() fitted.transform(ones(4,6,3)),'patworks:multiway:ShapeMismatch');",
                         "testCase.verifyError(@() fitted.inverseTransform(ones(3,3)),'patworks:multiway:ScoreShape');")
    case("tucker", "too few ranks are refused", rejects, x2, ranks | {"ranks": [2, 2]}, error="patworks:multiway:Ranks")
    case("tucker", "a rank above its size is refused", rejects, x2, ranks | {"ranks": [6, 2, 2]}, error="patworks:multiway:Ranks")
    case("tucker", "what does not fit is refused", rejects, x2, ranks, refusedQuery={"shape": [4, 6, 3], "error": "patworks:multiway:ShapeMismatch"},
         refusedScores={"rows": 3, "cols": 3, "error": "patworks:multiway:ScoreShape"})
    case("tucker", "an array of zeros is refused",
         tucker.pin("rejectsZeroInformationInsteadOfInventingFactors", "Ranks=[1 1 1],Center=false,SampleMode=3).fit(zeros(4,5,6)), ...", "'patworks:multiway:DegenerateTensor');"),
         keep("zerosToo", np.zeros((4, 5, 6))), {"ranks": [1, 1, 1], "center": False, "sampleMode": 3}, error="patworks:multiway:DegenerateTensor")
    case("tucker", "two iterations, and three values of the objective",
         counts.pin("tuckerIntegerControlOptionsHaveDoubleArithmetic", "model=patworks.multiway.Tucker(Ranks=uint8([1 1 1]), ...", "testCase.verifyEqual(fitted.NumIterations,2);"),
         small, {"ranks": [1, 1, 1], "sampleMode": 3, "maxIterations": 2, "algorithm": "hooi"}, iterations=2)
    s, j = np.arange(1.0, 17)[:, None], np.arange(1.0, 13)[None, :]
    waves = keep("waves", (np.sin(s * j / 9) + np.cos(s * j / 17)).reshape(16, 4, 3, order="F"))
    first_mode = unfolding.pin("samplesAreInTheFirstModeByDefault", "tucker=patworks.multiway.Tucker(Ranks=[2 2 2]);", "testCase.verifySize(fitted.TrainingScores,[size(tensor,1) 2]);",
                               "testCase.verifyError(@() patworks.multiway.Tucker().fit(tensor), ...", "'patworks:multiway:Ranks');")
    case("tucker", "the samples are the first mode by default", first_mode, waves, {"ranks": [2, 2, 2]}, scores=[16, 2])
    case("tucker", "without ranks it is refused", first_mode, waves, {}, error="patworks:multiway:Ranks")
    case("tucker", "the relative error has no unit", pinned, entry, {"ranks": [1, 1, 1], "center": False}, relativeError=relative)

    # ---------------------------------------------------------- with gaps
    full = trilinear()
    complete = keep("trilinear", full)

    def gapped(name, gaps):
        x = full.copy()
        x[gaps] = np.nan
        return keep(name, x), [int(k) for k in np.flatnonzero(gaps.ravel())], full[gaps].tolist()

    identical = missing.pin("emOnCompleteDataIsBitIdentical", "testCase.verifyEqual(parafacEm.Factors, parafacDefault.Factors);",
                            "testCase.verifyEqual(tuckerEm.Core, tuckerDefault.Core);")
    case("parafac", "without gaps, missingX em changes nothing", identical, complete, {"numComponents": 3}, sameWithEm=True)
    case("tucker", "without gaps, missingX em changes nothing", identical, complete, {"ranks": [3, 3, 3]}, sameWithEm=True)
    x, at, values = gapped("trilinearGaps13", mcar(full.shape, 0.1, 13))
    long_ = {"missingX": "em", "maxIterations": 20000, "tolerance": 1e-12}
    case("parafac", "gaps in an exact array are filled with what was there",
         missing.pin("emParafacRecoversExactTrilinearTensor", "gaps = mcarMask(size(tensor), 0.1, 13);", "MaxIterations=20000, Tolerance=1e-12), gapped);",
                     "testCase.verifyEqual(model.ImputedValues, tensor(gaps), AbsTol=1e-6);", "testCase.verifyEqual(rebuilt, tensor, AbsTol=1e-6);"),
         x, {"numComponents": 3} | long_, missing=at, imputed=values, imputedTol=1e-6, reconstructs=complete, reconstructTol=1e-6)
    gaps = np.zeros(full.shape, bool)
    gaps[:, 1, 2] = True
    gaps[0, 4:6, 6] = True
    x, at, values = gapped("trilinearEmptyVariable", gaps)
    case("parafac", "a cell that no sample has is found by the others",
         missing.pin("emParafacEstimatesVariablesMissingInEverySample", "gapped(:, 2, 3) = NaN;", "gapped(1, 5:6, 7) = NaN;",
                     "testCase.verifyEqual(model.ImputedValues, tensor(isnan(gapped)), AbsTol=1e-5);"),
         x, {"numComponents": 3} | long_, missing=at, imputed=values, imputedTol=1e-5)
    gaps = mcar(full.shape, 0.1, 17)
    x, at, values = gapped("trilinearGaps17", gaps)
    holes = np.where(gaps, np.nan, full)
    start = np.where(gaps, np.nanmean(holes, axis=0, keepdims=True), full)
    case("tucker", "gaps are filled far better than by the mean",
         missing.pin("emTuckerImprovesOnTheMeanFill", "gaps = mcarMask(size(tensor), 0.1, 17);", "MissingX=\"em\", MaxIterations=2000, Tolerance=1e-12), gapped);",
                     "testCase.verifyLessThan(finalError, 1e-2 * initialError);"),
         x, {"ranks": [3, 3, 3], "center": False, "missingX": "em", "maxIterations": 2000, "tolerance": 1e-12},
         missing=at, imputed=values, imputedNorm=1e-2 * float(np.linalg.norm(start[gaps] - full[gaps])))
    gaps = np.zeros(full.shape, bool)
    gaps[0, 0, 0] = True
    x, _, _ = gapped("trilinearOneGap", gaps)
    case("parafac", "a gap is refused without missingX em",
         missing.pin("defaultFitStillRejectsNaN", "testCase.verifyError(@() fit(patworks.multiway.PARAFAC(NumComponents=2), tensor), ...", "'patworks:multiway:TensorShape');"),
         x, {"numComponents": 2}, error="patworks:multiway:TensorShape")
    gaps = np.zeros(full.shape, bool)
    gaps[1] = True
    x, _, _ = gapped("trilinearEmptySample", gaps)
    case("parafac", "a sample without any value is refused",
         missing.pin("allMissingRowOrColumnIsAnError", "tensor(2, :, :) = NaN;", "MissingX=\"em\"), tensor), 'patworks:missing:AllVariablesMissing');"),
         x, {"numComponents": 2, "missingX": "em"}, error="patworks:missing:AllVariablesMissing")
    gaps = np.zeros(full.shape, bool)
    gaps[0, 1, 2] = True
    x, _, _ = gapped("trilinearOneOtherGap", gaps)
    case("parafac", "three iterations with a gap are said not to have settled",
         missing.pin("convergenceIsReported", "short = fit(patworks.multiway.PARAFAC(NumComponents=3, MissingX=\"em\", ...", "testCase.verifyEqual(short.NumIterations, 3);",
                     "testCase.verifyEqual(numel(short.ObjectiveHistory), 4);"),
         x, {"numComponents": 3, "missingX": "em", "maxIterations": 3}, converged=False, reason="maximum-iterations", iterations=3)

    # ------------------------------------- the parity test, other draws
    r = np.random.RandomState(1)
    b = np.column_stack([np.sin(np.linspace(0.2, 2.5, 7)), np.cos(np.linspace(0.1, 2.0, 7))])
    k = np.arange(1.0, 9)
    c = np.column_stack([np.exp(-((k - 3) ** 2) / 5), np.exp(-((k - 6) ** 2) / 5)])
    amounts, new = r.standard_normal((18, 2)), r.standard_normal((6, 2))
    clean, clean_new = np.einsum("jr,kr,ir->jki", b, c, amounts), np.einsum("jr,kr,ir->jki", b, c, new)
    data = keep("parity", clean + 1e-4 * r.standard_normal(clean.shape))
    query = {"array": keep("parityNew", clean_new + 1e-4 * r.standard_normal(clean_new.shape)), "tol": 5e-3, "samples": 6, "gives": keep("parityNewClean", clean_new)}
    exact = keep("parityClean", clean)
    test = "multiwayParafacTuckerNplsAndMlpcaParity"
    case("parafac", "two components under a little noise (other draws than the test's)",
         parity.pin(test, "Btrue = [sin(linspace(0.2, 2.5, J)).', cos(linspace(0.1, 2.0, J)).'];", "Initialization=\"svd\", MaxIterations=200, Tolerance=1e-9);",
                    "testCase.verifyTrue(all(diff(cpFit.ObjectiveHistory) <= 1e-9));", "cpFit.reconstruct(), Xclean, 5e-3);", "cpFit.reconstruct(Xtest), XcleanTest, 5e-3);"),
         data, {"numComponents": 2, "sampleMode": 3, "center": True, "initialization": "svd", "maxIterations": 200, "tolerance": 1e-9},
         reconstructs=exact, reconstructTol=5e-3, history=1e-9, queries=[query])
    for algorithm in ("hosvd", "hooi"):
        case("tucker", f"{algorithm}: ranks 2 under a little noise (other draws than the test's)",
             parity.pin(test, "Ranks=[2, 2, 2], SampleMode=3, Center=true, Algorithm=alg);", "tkFit.reconstruct(), Xclean, 5e-3);"),
             data, {"ranks": [2, 2, 2], "sampleMode": 3, "center": True, "algorithm": algorithm}, reconstructs=exact, reconstructTol=5e-3, queries=[query])
    return helpers, arrays, out, keep


def columns(*given):
    return np.column_stack([np.asarray(c, float) for c in given])


def npls_cases(root, keep):
    """NativeNPLSTest.m, and the N-PLS part of the two tests of all models."""
    own = Source(root, "NativeNPLSTest.m")
    counts = Source(root, "MultiwayNumericCountsExpansionTest.m")
    unfolding = Source(root, "MultiwayExpansionTest.m")
    parity = Source(root, "CoreRefactorParityTest.m")
    out = []

    def case(name, source, x, y, options, **expect):
        y = np.asarray(y, float)
        rows = [[None if np.isnan(v) else float(v) for v in row] for row in y]
        out.append({"name": name, "source": source, "array": x, "y": rows, "options": options, "expect": expect})

    def predicts(array, gives, tol):
        return {"array": array, "gives": np.asarray(gives, float).tolist(), "tol": tol}

    # --------------------------------------------------- rankOneFixture()
    pattern = np.outer([1, 2, -0.5, 3], [2, -0.3, 1, 4, 2])
    t, new = np.arange(1.0, 19) / 4, np.array([1.3, 5.1, -2])
    offset = np.cos(np.arange(1.0, 21)).reshape(4, 5, order="F")
    one = np.einsum("ij,k->ijk", pattern, t) + offset[:, :, None]
    query = np.einsum("ij,k->ijk", pattern, new) + offset[:, :, None]
    y, truth = columns(2 * t + 3, -0.7 * t + 1), columns(2 * new + 3, -0.7 * new + 1)
    fixture = ["a=[1;2;-.5;3];b=[2;-.3;1;4;2];t=(1:18)'/4;", "pattern=a*b';offset=reshape(cos(1:20),4,5);",
               "Y=[2*t+3,-.7*t+1];query=[1.3;5.1;-2];"]
    x1, q1, first = keep("npls one", one), keep("npls one new", query), keep("npls one sample", query[:, :, 0])
    third = {"numComponents": 1, "sampleMode": 3}
    case("one pattern predicts two responses, with the calibration's means",
         own.pin("rankOneTensorPredictsMultipleResponsesWithCalibrationMeans", *fixture, "template=patworks.multiway.NPLS(NumComponents=1,SampleMode=3);",
                 "testCase.verifyEqual(fitted.predict(Q),expected,AbsTol=2e-10);", "testCase.verifyEqual(fitted.YMean,mean(Y,1),AbsTol=1e-13);",
                 "testCase.verifyEqual(fitted.transform(X),fitted.XScores,AbsTol=2e-11);", "testCase.verifyLessThan(norm(reconstruction(:)-X(:)),1e-9);",
                 "testCase.verifyEqual(fitted.predict(Q(:,:,1)),expected(1,:),AbsTol=2e-10);"),
         x1, y, third, predicts=[predicts(q1, truth, 2e-10), predicts(first, truth[:1], 2e-10)], yMeanTol=1e-13, ownScores=2e-11,
         reconstructNorm=1e-9, components=1, converged=True)
    for mode, to, single in ((1, [2, 0, 1], (1, 4, 5)), (2, [0, 2, 1], None)):
        more = [predicts(keep("npls one sample first", query[:, :, 0].reshape(single)), truth[:1], 2e-10)] if single else []
        case(f"the samples in mode {mode}",
             own.pin("arbitrarySampleModeAndOneQueryAreEquivalent",
                     "sampleFirst=patworks.multiway.NPLS(NumComponents=1,SampleMode=1).fit(permute(X,[3 1 2]),Y);" if mode == 1 else
                     "sampleSecond=patworks.multiway.NPLS(NumComponents=1,SampleMode=2).fit(permute(X,[1 3 2]),Y);"),
             keep(f"npls one, samples {mode}", np.transpose(one, to)), y, {"numComponents": 1, "sampleMode": mode},
             predicts=[predicts(keep(f"npls one new, samples {mode}", np.transpose(query, to)), truth, 2e-10), *more],
             **({"factorSizes": [[18, 1], [4, 1], [5, 1]]} if mode == 1 else {}))
    rows = lambda x: np.transpose(x, [2, 0, 1]).reshape(x.shape[2], -1, order="F")
    shaped = {"numComponents": 1, "sampleMode": 3, "featureShape": [4, 5]}
    pins = ["estimator=patworks.multiway.NPLS(NumComponents=1,FeatureShape=[4 5],SampleMode=3);", "FoldIDs=repmat((1:3)',6,1),Scoring=\"rmse\",NJobs=1,ReturnModels=true);",
            "testCase.verifyEqual(fitted.predict(query),expected,AbsTol=3e-10);", "testCase.verifyLessThan(max(cv.FoldScores),1e-9);", "testCase.verifyEqual(cv.OutOfFoldPredictions,Y,AbsTol=1e-9);"]
    case("samples as rows with a feature shape, in a pipeline and cross-validated",
         own.pin("explicitFeatureShapeAllowsNativeMatrixPipelineAndCv", *pins),
         keep("npls one rows", rows(one)), y, shaped, predicts=[predicts(keep("npls one new rows", rows(query)), truth, 3e-10)],
         crossValidation={"foldIds": [0, 1, 2] * 6, "scoring": "rmse", "foldScoresBelow": 1e-9, "predictionsTol": 1e-9})
    case("another scale and offset, and one response",
         own.pin("predictionIsCohortIndependentAndFitIsFresh", "changed=fitted.fit(2*X+5,Y(:,1)-7);", "testCase.verifyEqual(changed.predict(2*Q+5),fresh.predict(2*Q+5),AbsTol=2e-10);",
                 "testCase.verifyEqual(changed.YMean,mean(Y(:,1))-7,AbsTol=1e-13);"),
         keep("npls one scaled", 2 * one + 5), y[:, :1] - 7, third, yMeanTol=1e-13, predicts=[predicts(keep("npls one new scaled", 2 * query + 5), truth[:, :1] - 7, 2e-10)])
    case("with a feature shape an array, one sample of it and its row are the same",
         own.pin("declaredFeatureShapeAlsoAcceptsOneCompleteTensorSample", "single=Q(:,:,1);row=reshape(single,1,[]);", "testCase.verifyEqual(fitted.predict(row),expected(1,:),AbsTol=2e-10);",
                 "testCase.verifyError(@()fitted.predict(ones(4,6)),'patworks:multiway:ShapeMismatch');"),
         x1, y, shaped, predicts=[predicts(first, truth[:1], 2e-10), predicts(keep("npls one sample row", rows(query)[:1]), truth[:1], 2e-10), predicts(q1, truth, 2e-10)],
         refusedQuery={"shape": [4, 6], "error": "patworks:multiway:ShapeMismatch"})
    case("constant responses: the mean, and no component",
         own.pin("constantResponsesBecomeAnExplicitInterceptOnlyFit", "fit(X,repmat([9 -4],18,1));", "testCase.verifyEqual(fitted.predict(Q),repmat([9 -4],3,1));",
                 "testCase.verifyEqual(fitted.TerminationReason,\"no-response-variation\");"),
         x1, np.tile([9.0, -4], (18, 1)), {"numComponents": 2, "sampleMode": 3}, components=0, reason="no-response-variation", predicts=[predicts(q1, np.tile([9.0, -4], (3, 1)), 0)])
    case("no component is made up when one explains everything",
         own.pin("exhaustedPredictiveRankIsReportedWithoutInventedFactors", "fitted=patworks.multiway.NPLS(NumComponents=3,SampleMode=3).fit(X,Y);",
                 "testCase.verifyEqual(fitted.TerminationReason,\"response-residual-tolerance\");"),
         x1, y, {"numComponents": 3, "sampleMode": 3}, components=1, reason="response-residual-tolerance", predicts=[predicts(q1, truth, 2e-10)])
    case("the working memory is refused beforehand",
         own.pin("denseWorkMemoryIsGuardedBeforeModelAllocation", "template=patworks.multiway.NPLS(NumComponents=1,MaxBytes=64,SampleMode=3);", "'patworks:multiway:MemoryLimit'"),
         x1, y, {**third, "maxBytes": 64}, error="patworks:multiway:MemoryLimit")
    test = "invalidInputsAndPrematurePredictionHaveSpecificErrors"
    case("three rows of responses for eighteen samples", own.pin(test, "testCase.verifyError(@()blank.fit(X,Y(1:3,:)),'patworks:multiway:Responses');"),
         x1, y[:3], third, error="patworks:multiway:Responses")
    case("responses that are missing", own.pin(test, "testCase.verifyError(@()blank.fit(X,NaN(18,1)),'patworks:multiway:Responses');"),
         x1, np.full((18, 1), np.nan), third, error="patworks:multiway:Responses")
    case("an array without variation", own.pin(test, "testCase.verifyError(@()blank.fit(ones(size(X)),Y),'patworks:multiway:DegenerateTensor');"),
         keep("npls ones", np.ones(one.shape)), y, third, error="patworks:multiway:DegenerateTensor")
    case("rows without a feature shape", own.pin(test, "testCase.verifyError(@()blank.fit(ones(18,20),Y),'patworks:multiway:TensorShape');"),
         keep("npls ones rows", np.ones((18, 20))), y, third, error="patworks:multiway:TensorShape")
    case("new samples of another size", own.pin(test, "testCase.verifyError(@()fitted.predict(ones(4,6,2)),'patworks:multiway:ShapeMismatch');"),
         x1, y, third, refusedQuery={"shape": [4, 6, 2], "error": "patworks:multiway:ShapeMismatch"})

    # ------------------------------------------------ twoComponentFixture()
    t = columns(np.arange(-9.5, 10), np.sin(np.arange(1.0, 21) * np.pi / 2))
    new = np.array([[-3, 0.2], [4, -0.7], [8, 1.2]])
    offset = (np.arange(1.0, 13) / 10).reshape(3, 4, order="F")
    basis = np.zeros((2, 3, 4))
    basis[0, 0, 0] = basis[1, 1, 1] = 1
    build = lambda amounts: np.einsum("rij,kr->ijk", basis, amounts) + offset[:, :, None]
    slopes = np.array([[2, -0.4], [0.3, 1.7]])
    case("two orthogonal components recover new samples",
         own.pin("twoOrthogonalTensorComponentsRecoverHeldoutTruth", "t=[(-9.5:9.5)',sin((1:20)'*pi/2)];", "query=[-3 .2;4 -.7;8 1.2];", "coefficients=[2 -.4;.3 1.7];Y=t*coefficients+[7 -3];",
                 "testCase.verifyEqual(fitted.predict(Q),expected,AbsTol=1e-9);", "fitted.ScoreCoefficients,AbsTol=2e-10);", "testCase.verifySize(fitted.Factors{3},[20 2]);",
                 "testCase.verifyLessThanOrEqual(max(diff(fitted.YResidualSumSquares)),1e-10);", "testCase.verifyEqual(fitted.score(Q,expected),1,AbsTol=1e-10);"),
         keep("npls two", build(t)), t @ slopes + [7, -3], {"numComponents": 2, "sampleMode": 3}, predicts=[predicts(keep("npls two new", build(new)), new @ slopes + [7, -3], 1e-9)],
         regressionTol=2e-10, factorSizes=[[3, 2], [4, 2], [20, 2]], yFalls=1e-10, r2Tol=1e-10)

    # ------------------------------------------------------------- four modes
    t, new = np.arange(-4.0, 6), np.array([-2.3, 6.2])
    pattern = np.einsum("i,j,k->ijk", [1, 2, -0.5], [2, -0.2], [1, -0.4, 2, 3])
    case("four modes keep three weight profiles apart",
         own.pin("fourWayFitRetainsThreeSeparateFeatureFactors", "t=(-4:5)';query=[-2.3;6.2];",
                 "pattern=reshape([1;2;-.5],3,1,1).*reshape([2;-.2],1,2,1).*reshape([1;-.4;2;3],1,1,4);", "fitted=patworks.multiway.NPLS(NumComponents=1,SampleMode=4,Seed=8).fit(X,[3*t+12,-t+4]);",
                 "testCase.verifyEqual(fitted.predict(Q),[3*query+12,-query+4],AbsTol=1e-9);"),
         keep("npls four", pattern[..., None] * t + 0.7), columns(3 * t + 12, -t + 4), {"numComponents": 1, "sampleMode": 4, "seed": 8}, converged=True,
         predicts=[predicts(keep("npls four new", pattern[..., None] * new + 0.7), columns(3 * new + 12, -new + 4), 1e-9)], factorSizes=[[3, 1], [2, 1], [4, 1], [10, 1]])

    # --------------------------------------------- the covariance's own SVD
    k = np.arange(1.0, 211)
    raw = (np.sin(k / 7) + np.cos(k / 11)).reshape(3, 5, 14, order="F")
    s = np.arange(1.0, 15)
    y1 = np.sin(s / 3) + 0.4 * np.cos(s / 5)
    centered = rows(raw) - rows(raw).mean(axis=0)
    response = y1 - y1.mean()
    left, _, right = np.linalg.svd((centered.T @ response).reshape(3, 5, order="F"), full_matrices=False)
    score = centered @ np.kron(right[0], left[:, 0])
    expected = score * (score @ response) / (score @ score) + y1.mean()
    x3 = keep("npls waves", raw)
    case("one component is the leading singular pair of the covariances",
         own.pin("oneComponentMatchesIndependentCovarianceMatrixSvd", "raw=reshape(sin((1:210)/7)+cos((1:210)/11),[3 5 14]);", "Y=Y(:,1)+.4*Y(:,2);", "[left,~,right]=svd(covariance,'econ');",
                 "expected=score*(score\\response)+mean(Y,1);", "testCase.verifyEqual(fitted.predict(raw),expected,AbsTol=2e-10);"),
         x3, y1[:, None], third, predicts=[predicts(x3, expected[:, None], 2e-10)])
    k, s = np.arange(1.0, 337), np.arange(1.0, 15)
    case("one iteration is not said to have settled",
         own.pin("explicitIterationLimitDoesNotClaimConvergence", "X=reshape(sin((1:336)/5)+cos((1:336)/13),[4 6 14]);", "Y=[sin((1:14)'/3),cos((1:14)'/4)];",
                 "fitted=patworks.multiway.NPLS(NumComponents=1,MaxIterations=1,Tolerance=1e-14,SampleMode=3).fit(X,Y);", "testCase.verifyEqual(fitted.TerminationReason,\"iteration-limit\");"),
         keep("npls longer waves", (np.sin(k / 5) + np.cos(k / 13)).reshape(4, 6, 14, order="F")), columns(np.sin(s / 3), np.cos(s / 4)),
         {**third, "maxIterations": 1, "tolerance": 1e-14}, converged=False, reason="iteration-limit")
    k, s = np.arange(1.0, 241), np.arange(1.0, 21)
    case("the core is the least-squares core of the scores and weights",
         own.pin("interactionCoreIsTheLeastSquaresTuckerCore", "X=reshape(sin((1:240)/7)+cos((1:240).^1.1/5),[3 4 20]);", "Y=[sin((1:20)'/3),cos((1:20)'/4)+(1:20)'/10];",
                 "normal=fitted.XScores'*residual*kron(fitted.Weights{2},fitted.Weights{1});", "testCase.verifyLessThan(max(abs(normal),[],'all'),1e-9);",
                 "testCase.verifyEqual(fitted.XResidualSumSquares(end),sum(residual.^2,'all'),RelTol=1e-8);", "testCase.verifyLessThanOrEqual(max(diff(fitted.XResidualSumSquares)),1e-10);",
                 "testCase.verifyEqual(unitNorms,ones(1,4),AbsTol=1e-12);"),
         keep("npls bent waves", (np.sin(k / 7) + np.cos(k**1.1 / 5)).reshape(3, 4, 20, order="F")), columns(np.sin(s / 3), np.cos(s / 4) + s / 10),
         {"numComponents": 2, "sampleMode": 3}, components=2, coreOrthogonal=1e-9, xResidualRelTol=1e-8, xFalls=1e-10, unit=1e-12, coreSize=[2, 2, 2])

    # ------------------------------------------------------- ordinary PLS
    r, c = np.arange(1.0, 16)[:, None], np.arange(1.0, 7)[None, :]
    x = np.sin(r * c / 5) + np.cos(r * np.sqrt(c) / 3) + 0.05 * r
    yp = x @ np.array([[1], [-0.5], [0.3], [0], [0.2], [-0.1]]) + 0.1 * np.cos(r**1.3)
    r = np.arange(16.0, 20)[:, None]
    case("with a mode of size one it is ordinary PLS",
         own.pin("singletonSecondModeReproducesOrdinaryPLS1", "X=sin(rows*columns/5)+cos(rows*sqrt(columns)/3)+.05*rows;", "y=X*[1;-.5;.3;0;.2;-.1]+.1*cos(rows.^1.3);",
                 "query=sin((16:19)'*columns/4)+cos((16:19)'*sqrt(columns)/2);", "reference=patworks.regression.PLS(NumComponents=3,Scale=false).fit(X,y);",
                 "fitted=patworks.multiway.NPLS(NumComponents=3,FeatureShape=[6 1],SampleMode=3).fit(X,y);", "testCase.verifyEqual(fitted.predict(query),reference.predict(query),AbsTol=1e-8);"),
         keep("npls matrix", x), yp, {"numComponents": 3, "sampleMode": 3, "featureShape": [6, 1]}, components=3,
         samePls={"components": 3, "tol": 1e-8, "query": keep("npls matrix new", np.sin(r * c / 4) + np.cos(r * np.sqrt(c) / 2))})

    # ------------------------------------------------- the tests of all models
    small = keep("npls counts", outer([1, 2, 3], [2, 1, -1, 3], np.arange(-2.0, 3)))
    line = np.arange(-2.0, 3)[:, None]
    case("the options of the test of whole numbers",
         counts.pin("nplsNormalizesNativeControlOptionsBeforeFitting", "MaxIterations=uint8(2),FeatureShape=uint8([3 4]));", "testCase.verifyEqual(fitted.predict(tensor()),(-2:2)',AbsTol=1e-11);"),
         small, line, {"numComponents": 1, "sampleMode": 3, "seed": 17, "maxIterations": 2, "featureShape": [3, 4]}, components=1, predicts=[predicts(small, line, 1e-11)])
    unfolding.pin("samplesAreInTheFirstModeByDefault", "testCase.verifyEqual(npls.SampleMode,1);")

    # ------------------------------------- the parity test, other draws
    r = np.random.RandomState(2)
    b = columns(np.sin(np.linspace(0.2, 2.5, 7)), np.cos(np.linspace(0.1, 2.0, 7)))
    k = np.arange(1.0, 9)
    c = columns(np.exp(-((k - 3) ** 2) / 5), np.exp(-((k - 6) ** 2) / 5))
    amounts, new = r.standard_normal((18, 2)), r.standard_normal((6, 2))
    x = np.einsum("jr,kr,ir->jki", b, c, amounts) + 1e-4 * r.standard_normal((7, 8, 18))
    query = np.einsum("jr,kr,ir->jki", b, c, new) + 1e-4 * r.standard_normal((7, 8, 6))
    truth = lambda a: (2 * a[:, 0] - 1.5 * a[:, 1] + 3)[:, None]
    noisy = truth(amounts) + 1e-3 * r.standard_normal((18, 1))
    for name, change, options in (("an array", lambda a: a, {}), ("rows with a feature shape", rows, {"featureShape": [7, 8]})):
        case(f"two components under a little noise, {name} (other draws than the test's)",
             parity.pin("multiwayParafacTuckerNplsAndMlpcaParity", "y = 2.0 * Atrue(:, 1) - 1.5 * Atrue(:, 2) + 3.0 + 1e-3 * randn(I, 1);", "assertClose(testCase, yhatT, ytest, 2e-2);",
                        "NumComponents=R, SampleMode=3, FeatureShape=[J, K], ..."),
             keep(f"npls parity, {name}", change(x)), noisy, {"numComponents": 2, "sampleMode": 3, "center": True, **options},
             predicts=[predicts(keep(f"npls parity new, {name}", change(query)), truth(new), 2e-2)])
    return out


def mlpca_cases(root):
    """NativeMLPCATest.m, and the MLPCA part of the two tests of all models."""
    own = Source(root, "NativeMLPCATest.m")
    counts = Source(root, "MultiwayNumericCountsExpansionTest.m")
    parity = Source(root, "CoreRefactorParityTest.m")
    matrices, out = {}, []

    def case(name, source, x, s, options, scales=(1, 1), **expect):
        for given in (x, s):
            assert given is None or given in matrices, given
        scaled = {} if scales == (1, 1) else {"xScale": scales[0], "sScale": scales[1]}
        out.append({"name": name, "source": source, "x": x, "s": s, **scaled, "options": options, "expect": expect})

    def keep(name, x):
        matrices[name] = np.asarray(x, float).tolist()
        return name

    # ------------------------------------------ fixture(), twoVariableFixture()
    row, channel = np.arange(1.0, 15)[:, None], np.arange(1.0, 6)[None]
    first = np.sin(row * channel / 13) + np.cos(row * channel / 7) + 0.01 * np.cos(row**2 * channel)
    x, s = keep("x", first), keep("s", 0.4 + 0.03 * row + 0.1 * channel)
    two = np.array([[3, 2], [4, 2], [2, 1], [1, 0.2], [-3, -1.9], [-2, -1], [0.2, 1], [1.5, -0.2]])
    errors = np.array([[0.2, 1], [0.3, 2], [0.4, 0.3], [0.1, 0.7], [0.6, 0.2], [0.5, 0.3], [2, 0.1], [0.5, 1]])
    x2, s2 = keep("x two", two), keep("s two", errors)
    pins = ["row=(1:14).';X=sin(row*(1:5)/13)+cos(row*(1:5)/7)+.01*cos(row.^2*(1:5));", "S=.4+.03*row+.1*(1:5);"]
    pins2 = ["X=[3 2;4 2;2 1;1 .2;-3 -1.9;-2 -1;.2 1;1.5 -.2];", "S=[.2 1;.3 2;.4 .3;.1 .7;.6 .2;.5 .3;2 .1;.5 1];"]
    both = {"numComponents": 2}

    u, d, v = np.linalg.svd(first, full_matrices=False)
    best = (u[:, :2] * d[:2]) @ v[:2]
    case("equal errors are the uncentered singular value decomposition",
         own.pin("equalUncertaintiesMatchTheUncenteredSvdOptimum", "fit(X,StandardDeviations=2*ones(size(X)));", "testCase.verifyEqual(model.reconstruct(),expected,AbsTol=2e-12);",
                 "testCase.verifyEqual(model.Loadings*model.Loadings.',V(:,1:2)*V(:,1:2).',AbsTol=2e-12);", "testCase.verifyEqual(model.Objective,sum((X-expected).^2,'all')/4,AbsTol=2e-12);", "testCase.verifyEqual(model.NumIterations,0);", *pins),
         x, keep("two everywhere", np.full((14, 5), 2.0)), both, reconstructs={"gives": keep("x of rank two", best), "tol": 2e-12}, projector={"gives": keep("its projector", v[:2].T @ v[:2]), "tol": 2e-12},
         objective={"value": float(((first - best) ** 2).sum() / 4), "tol": 2e-12}, iterations=0, converged=True, reason="uniform-uncertainty-SVD")

    angles = np.linspace(0, np.pi, 50001)
    directions, weights = np.array([np.cos(angles), np.sin(angles)]), 1 / errors**2
    scores = ((two * weights) @ directions) / (weights @ directions**2)
    oracle = ((two[:, :1] - scores * directions[0]) ** 2 * weights[:, :1] + (two[:, 1:] - scores * directions[1]) ** 2 * weights[:, 1:]).sum(axis=0).min()
    case("one component of two variables is the best of 50001 angles",
         own.pin("heteroscedasticRankOneMatchesIndependentAngleOracle", "NumComponents=1,Tolerance=1e-12,NJobs=1).fit(X,StandardDeviations=S);", "testCase.verifyEqual(model.Objective,optimum,AbsTol=1e-8);",
                 "testCase.verifyGreaterThan(model.NumIterations,1);", "testCase.verifyLessThanOrEqual(max(diff(model.ObjectiveHistory)),1e-10);", *pins2, "angles=linspace(0,pi,50001);v=[cos(angles);sin(angles)];weights=1./S.^2;"),
         x2, s2, {"numComponents": 1, "tolerance": 1e-12}, objective={"value": float(oracle), "tol": 1e-8}, converged=True, iterationsAbove=1, historyRise=1e-10)

    query, noise = keep("one new row", [[1, -3, 4, 2, 5]]), keep("its errors", [[0.1, 4, 0.2, 3, 0.5]])
    case("a new row counts by its own errors",
         own.pin("newRowsUseTheirOwnEntrywiseUncertainty", "query=[1 -3 4 2 5];noise=[.1 4 .2 3 .5];v=model.Loadings;", "testCase.verifyEqual(actual,expected,AbsTol=2e-11);", "testCase.verifyGreaterThan(abs(actual-query*v),1e-3);",
                 "testCase.verifyEqual(model.inverseTransform(actual),expected*v.',AbsTol=2e-11);"),
         x, s, {"numComponents": 1}, projections=[{"x": query, "s": noise, "tol": 2e-11, "plainFurther": 1e-3}])
    case("the scores and residuals are those of a weighted regression of each row",
         own.pin("trainingScoresAndDiagnosticsMatchIndependentWeightedSolves", "testCase.verifyEqual(model.TrainingScores,expected,AbsTol=2e-10);", "testCase.verifyEqual(data.WeightedResiduals,sum(((X-data.Reconstruction)./S).^2,2),AbsTol=2e-10);",
                 "testCase.verifyEqual(sum(data.WeightedResiduals),model.Objective,AbsTol=2e-9);", "testCase.verifyEqual(model.Loadings.'*model.Loadings,eye(2),AbsTol=2e-12);", "testCase.verifyEqual(model.NumFeaturesOut,2);"),
         x, s, both, ownScores=2e-10, residualSum=2e-9, orthonormal=2e-12)
    for scale in (1e-90, 1e90):
        case(f"errors in other units, times {scale:g}",
             own.pin("globalUncertaintyUnitsPreserveTheFit", "StandardDeviations=UncertaintyScale*S);", "testCase.verifyEqual(changed.reconstruct(),base.reconstruct(),AbsTol=2e-8);", "testCase.verifyEqual(changed.Objective*UncertaintyScale^2,base.Objective,RelTol=2e-7);"),
             x, s, both, scales=(1, scale), sameFit={"tol": 2e-8, "objectiveRelTol": 2e-7})
    case("data and errors in other units, times 1e70",
         own.pin("consistentDataAndNoiseUnitsPreserveWeightedObjective", "fit(1e70*X,StandardDeviations=1e70*S);", "testCase.verifyEqual(changed.reconstruct()/1e70,base.reconstruct(),AbsTol=2e-8);", "testCase.verifyEqual(changed.Objective,base.Objective,RelTol=2e-7);"),
         x, s, both, scales=(1e70, 1e70), sameFit={"tol": 2e-8, "objectiveRelTol": 2e-7})
    case("values and errors 200 powers of ten apart",
         own.pin("objectiveRetainsPhysicalUnitsAfterTinyNormalizedResidual", "X=1e200*eye(2);S=[1 1e200;1e200 1e200];", "testCase.verifyEqual(independent,1,AbsTol=1e-12);", "testCase.verifyEqual(model.LogObjective,0,AbsTol=1e-12);"),
         keep("1e200 on the diagonal", 1e200 * np.eye(2)), keep("one small error", [[1, 1e200], [1e200, 1e200]]), {"numComponents": 1},
         objective={"value": 1, "tol": 1e-12}, sumOfSquares=1e-12, logObjective={"value": 0, "tol": 1e-12})
    huge = np.zeros((3, 4))
    huge[0] = 1e308
    case("scores too large for a number",
         own.pin("unrepresentablePhysicalScoresFailExplicitly", "X=zeros(3,4);X(1,:)=1e308;", "'patworks:multiway:MLPCARange');"),
         keep("1e308 in a row", huge), keep("ones 3 x 4", np.ones((3, 4))), {"numComponents": 1}, error="patworks:multiway:MLPCARange")
    case("one iteration is not said to have settled",
         own.pin("iterationLimitIsReportedWithoutFalseConvergence", "NumComponents=1,MaxIterations=1,Tolerance=1e-14,NJobs=1).fit(X,StandardDeviations=S);", 'testCase.verifyEqual(model.TerminationReason,"maximum-iterations");', "testCase.verifyNumElements(model.ObjectiveHistory,2);"),
         x2, s2, {"numComponents": 1, "maxIterations": 1, "tolerance": 1e-14}, converged=False, iterations=1, reason="maximum-iterations")
    fourth = keep("row 4", first[3:4]), keep("its errors in s", (0.4 + 0.03 * row + 0.1 * channel)[3:4])
    case("a row projects as in company, and with errors in proportion",
         own.pin("calibratedProjectionIsIndependentOfQueryCohort", "one=model.transform(X(4,:),StandardDeviations=S(4,:));", "changed=model.transform(X,StandardDeviations=(1:size(X,1)).'.*S);", "testCase.verifyEqual(one,batch(4,:),AbsTol=2e-11);", "testCase.verifyEqual(changed,batch,AbsTol=2e-10);"),
         x, s, both, sameScores=[{"x": fourth[0], "s": fourth[1], "row": 3, "tol": 2e-11}, {"x": x, "s": keep("s times the row number", row * (0.4 + 0.03 * row + 0.1 * channel)), "row": 0, "tol": 2e-10}])
    case("a tiny row beside a huge one",
         own.pin("projectionScalesEachRowIndependently", "X=[1 0;2 0;3 0];", "batch=model.transform([1e-200 0;1e200 0],StandardDeviations=ones(2));", "testCase.verifyEqual(abs(separate),1e-200,RelTol=1e-12);", "testCase.verifyEqual(abs(batch(2,:)),1e200,RelTol=1e-12);"),
         keep("one direction", [[1, 0], [2, 0], [3, 0]]), keep("ones 3 x 2", np.ones((3, 2))), {"numComponents": 1},
         sizes={"x": keep("tiny and huge", [[1e-200, 0], [1e200, 0]]), "s": keep("ones 2 x 2", np.ones((2, 2))), "gives": [1e-200, 1e200], "relTol": 1e-12})
    case("the same errors in every row are one pattern",
         own.pin("repeatedNoisePatternsUseEquivalentProjection", "S=repmat([.2 1 .4 2 .5],size(X,1),1);", "testCase.verifyEqual(actual,expected,AbsTol=2e-10);", "testCase.verifyEqual(details.PatternCount,1);"),
         x, keep("one pattern", np.tile([0.2, 1, 0.4, 2, 0.5], (14, 1))), both, ownScores=2e-10, patternCount=1)
    case("the sum of squares never rises",
         own.pin("objectiveHistoryNeverIncreases", "NumComponents=2,Tolerance=1e-13,NJobs=1).fit(X,StandardDeviations=S);", "testCase.verifyTrue(all(diff(history)<=0));", "testCase.verifyEqual(model.LogObjectiveHistory,log(history),AbsTol=1e-10);",
                 "testCase.verifyEqual(history(end),model.Objective,RelTol=1e-9);", "testCase.verifyEqual(model.LogObjective,log(model.Objective),AbsTol=1e-12);"),
         x, s, {"numComponents": 2, "tolerance": 1e-13}, historyRise=0, logTol=1e-10, endRelTol=1e-9)
    w = v[:2].T
    start = np.array([np.linalg.solve(w.T @ (w / e[:, None] ** 2), w.T @ (r / e**2)) for r, e in zip(first, 0.4 + 0.03 * row + 0.1 * channel)]) @ w.T
    case("it is better than the start from the singular vectors",
         own.pin("weightedFitImprovesOnTheSvdStart", "startObjective=sum(((X-start)./S).^2,'all');", "testCase.verifyLessThanOrEqual(model.Objective,startObjective*(1+1e-12));", "testCase.verifyLessThanOrEqual(model.ObjectiveHistory(1),startObjective*(1+1e-12));"),
         x, s, both, startAtMost=float((((first - start) / (0.4 + 0.03 * row + 0.1 * channel)) ** 2).sum() * (1 + 1e-12)))
    case("the loadings are the weighted regression of the columns on the scores",
         own.pin("convergedLoadingsSolveTheWeightedColumnProblem", "NumComponents=1,Tolerance=1e-14,MaxIterations=20000,NJobs=1).fit(X,StandardDeviations=S);", "testCase.verifyEqual(columns,model.Loadings,AbsTol=1e-5);"),
         x2, s2, {"numComponents": 1, "tolerance": 1e-14, "maxIterations": 20000}, converged=True, stationary=1e-5)
    case("new rows of another size, or without errors",
         own.pin("newRowsNeedTheFittedFeatureCount", "testCase.verifyError(@()model.transform(X(:,1:4),StandardDeviations=S(:,1:4)), ...", "testCase.verifyError(@()model.transform(X),'patworks:multiway:Uncertainties');"),
         x, s, {"numComponents": 1}, refused=[{"x": keep("four columns of x", first[:, :4]), "s": keep("four columns of s", (0.4 + 0.03 * row + 0.1 * channel)[:, :4]), "error": "patworks:multiway:ShapeMismatch"}, {"x": x, "s": None, "error": "patworks:multiway:Uncertainties"}])
    failures = lambda *lines: own.pin("uncertaintyAndRankFailuresAreRejected", *lines)
    case("errors of zero", failures("fit(X,StandardDeviations=zeros(size(S))),'patworks:multiway:Uncertainties');"), x, keep("zeros", np.zeros((14, 5))), both, error="patworks:multiway:Uncertainties")
    case("errors of one row for a whole matrix", failures("fit(X,StandardDeviations=S(1,:)),'patworks:multiway:Uncertainties');"), x, keep("row 1 of s", (0.4 + 0.03 * row + 0.1 * channel)[:1]), both, error="patworks:multiway:Uncertainties")
    case("a matrix of rank one", failures("fit(ones(size(X)),StandardDeviations=S),'patworks:multiway:MLPCARank');"), keep("ones 14 x 5", np.ones((14, 5))), s, both, error="patworks:multiway:MLPCARank")
    case("as many components as columns", failures("NumComponents=5).fit(X,StandardDeviations=S),'patworks:multiway:Ranks');"), x, s, {"numComponents": 5}, error="patworks:multiway:Ranks")
    case("no errors given", own.pin("unfittedAndMissingUncertaintyContractsAreExplicit", "testCase.verifyError(@()model.fit(reshape(1:12,4,3)), ...", "'patworks:multiway:Uncertainties');"),
         keep("1 to 12", np.arange(1.0, 13).reshape(4, 3, order="F")), None, {"numComponents": 1}, error="patworks:multiway:Uncertainties")
    line = np.arange(1.0, 7)[:, None] * [1, 2, -3]
    case("the options of the test of whole numbers",
         counts.pin("mlpcaNormalizesNativeControlOptionsBeforeFitting", "MLPCA(NumComponents=uint8(1),MaxIterations=uint8(2),NJobs=1);", "X=[(1:6)' 2*(1:6)' -3*(1:6)'];", "testCase.verifyEqual(fitted.reconstruct(),X,AbsTol=1e-11);"),
         keep("a line", line), keep("ones 6 x 3", np.ones((6, 3))), {"numComponents": 1, "maxIterations": 2}, reconstructs={"gives": "a line", "tol": 1e-11})

    # ---------------------------------------------------- CoreRefactorParityTest
    draws = np.random.RandomState(20)
    flat = draws.standard_normal((20, 2)) @ np.linalg.qr(draws.standard_normal((10, 2)))[0].T + 1e-3 * draws.standard_normal((20, 10))
    u, d, v = np.linalg.svd(flat, full_matrices=False)
    said = ["V0 = orth(randn(10, 2));", "Xml = U0 * V0.' + 1e-3 * randn(20, 10);"]
    parity_options = {"numComponents": 2, "maxIterations": 200, "tolerance": 1e-10}
    noisy = keep("two components and noise", flat)
    test = "multiwayParafacTuckerNplsAndMlpcaParity"
    case("equal errors of 0.05 (other draws than the test's)", parity.pin(test, *said, "Suni = 0.05 * ones(size(Xml));", "mlUni.reconstruct(), Xsvd2, 1e-11);"),
         noisy, keep("0.05 everywhere", np.full((20, 10), 0.05)), parity_options, reconstructs={"gives": keep("its best of rank two", (u[:, :2] * d[:2]) @ v[:2]), "tol": 1e-11})
    case("errors of 0.01 to 0.09 (other draws than the test's)", parity.pin(test, *said, "Shet = 0.01 + 0.08 * rand(size(Xml));", "testCase.verifyTrue(all(diff(mlHet.ObjectiveHistory) <= 1e-10));", "mlHet.transform(Xml, StandardDeviations=Shet), Tml, 1e-11);"),
         noisy, keep("0.01 to 0.09", 0.01 + 0.08 * draws.random_sample((20, 10))), parity_options, historyRise=1e-10, sameScores=[{"x": noisy, "s": "0.01 to 0.09", "row": 0, "tol": 1e-11}])
    return {"matrices": matrices, "cases": out}


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    helpers, arrays, listed, keep = cases(root)
    npls = npls_cases(root, keep)
    mlpca = mlpca_cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; arrays in C order, gaps null.",
        "helpers": helpers,
        "arrays": arrays,
        "cases": listed,
        "npls": npls,
        "mlpca": mlpca,
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/multiway_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")).replace('{"model"', '\n{"model"').replace('{"name"', '\n{"name"') + "\n")
    print(f"wrote {target.name}: {len(listed)} cases and {len(npls)} of N-PLS on {len(arrays)} arrays, {len(mlpca['cases'])} of MLPCA; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

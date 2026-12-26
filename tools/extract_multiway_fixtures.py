#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of PARAFAC and Tucker into one fixture.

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
of these models), MissingDataFitTest.m (parts b, e, f, g) and
CoreRefactorParityTest.m. Not transcribed: saving a model to a MAT-file, the
state of MATLAB's global stream, the classes of integer options, and the
kron oracle's sizes in bytes.

Arrays are in C order, a gap is null. What a case expects:
  reconstructs    reconstruct() gives this array (a name) within reconstructTol
  queries         for each {array, tol}: inverseTransform(transform(q)) = q
  matches         the profiles of a mode are these columns, up to sign and order
  unit, orthonormal, history, converged, reason, iterations, mean, ...  by name
Writes crates/patworks-core/tests/fixtures/multiway_patworks.json, read by
crates/patworks-core/tests/multiway_models.rs and tools/check_multiway.mjs.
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
    return helpers, arrays, out


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    helpers, arrays, listed = cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; arrays in C order, gaps null.",
        "helpers": helpers,
        "arrays": arrays,
        "cases": listed,
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/multiway_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")).replace('{"model"', '\n{"model"') + "\n")
    print(f"wrote {target.name}: {len(listed)} cases on {len(arrays)} arrays; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

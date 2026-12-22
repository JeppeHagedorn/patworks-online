#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the wave-8 model completions into one fixture.

    python3 -I tools/extract_models_fixtures.py /path/to/patworks

Pinned to PATworks commit 432f9a3: the script stops when the checkout is at
another commit, and every case quotes MATLAB lines that must occur verbatim
in the test it comes from (their line numbers are recorded), so an upstream
change stops the script instead of leaving a stale fixture.

Sources in the PATworks repository (tests/):
  PLSVIPAlgorithmTest.m      XWeights and VIP of PLS1 for Algorithm "ikpls1",
                             "ikpls2", "simpls", "dspls" against NumPy NIPALS
                             (fixtures/pls_vip_reference.json), AbsTol 1e-10
  DirectScoresAndTriageTest.m, CoreRefactorParityTest.m
                             properties of SIMPLS and DSPLS: orthonormal
                             scores (1e-13), coefficients equal to IKPLS
                             (RelTol 1e-12), DSPLS variance ratios (1e-12)
  EcosystemCompanionTest.m   PCA Solver "full" / "covariance_eigh" with and
                             without Whiten against scikit-learn
                             (fixtures/ecosystem_reference.json, with the
                             test's tolerances), NumComponents=.95, whitening
                             properties, constant data
  SampleDiagnosticsTest.m    sampleDiagnostics of PLSDA against NumPy
                             (fixtures/sample_diagnostics_reference.json,
                             RelTol 1e-8 / AbsTol 1e-12, limits RelTol 1e-10,
                             QCritical RelTol 1e-8), the closed forms of the
                             KernelPLS leverage and studentized residual
  AppDiagnosticsTest.m       modelContributions(SIMCA, X, Class=) against a
                             direct PCA of each class (iris; the test's own
                             expressions evaluated with NumPy, AbsTol 1e-10)
  MissingDataTest.m, MissingDataFitTest.m
                             TSR / PMP / EM-PCA properties (the tests draw
                             their data from MATLAB's randn stream, which the
                             port does not reproduce: the checks apply the
                             same assertions to deterministic data)
  TrimmedScoreRankTest.m     TSR scores of rank-deficient rows (minimum norm
                             without squaring the condition number)
  LearnMissingDataTest.m     the printed results of the lessons
                             beerMissingBands and beerImputationCheck
  ExportMissingDataTest.m    gapped spectra through FeatureSchema, a leading
                             FittedImputer and latentDiagnostics

Port conventions: indices 0-based; PLSDA's test rows at TestPositions
[2 7 11 18] (1-based) are given as 0-based positions.

Writes crates/patworks-core/tests/fixtures/models_patworks.json, read by
crates/patworks-core/tests/models_reference.rs and tools/check_models.mjs.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np
from sklearn.datasets import load_iris

COMMIT = "432f9a3"


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def test_of(self, line):
        """The name of the test function holding `line`."""
        at = next((k for k, text in enumerate(self.lines) if line in text), None)
        if at is None:
            sys.exit(f"{self.name}: line not found: {line}")
        head = next(k for k in range(at, -1, -1) if self.lines[k].strip().startswith("function "))
        return self.lines[head].strip().split("function ")[1].split("(")[0]

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if f"function {test}(" in line or line.strip().endswith(f"= {test}()")), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def rows(a):
    return np.asarray(a, dtype=float).tolist()


def pls_cases(root, fixtures):
    vip = json.loads((fixtures / "pls_vip_reference.json").read_text())
    src = Source(root, "PLSVIPAlgorithmTest.m")
    pin = src.pin("weightsAndVIPMatchNipalsReference",
                  "model = fit(patworks.regression.PLS(NumComponents=ref.NumComponents, ...",
                  "testCase.verifyEqual(model.XWeights, ref.XWeights, AbsTol=1e-10);",
                  "testCase.verifyEqual(selector.FeatureScores, ref.VIP.', AbsTol=1e-10);",
                  "testCase.verifyEqual(mean(selector.FeatureScores.^2), 1, AbsTol=1e-12);")
    algorithms = Source(root, "PLSVIPAlgorithmTest.m")
    algorithms.pin("weightsAndVIPMatchNipalsReference", "model = fit")
    if 'algorithm = {"ikpls1", "ikpls2", "simpls", "dspls"}' not in "\n".join(algorithms.lines):
        sys.exit("PLSVIPAlgorithmTest.m: algorithm parameter list changed")
    ds = Source(root, "DirectScoresAndTriageTest.m")
    props = [
        ds.pin("dsplsMatchesIKPLSWhileProvidingOrthonormalScores",
               "testCase.verifyEqual(ds.XScores.' * ds.XScores, eye(5), AbsTol=1e-13);",
               "testCase.verifyEqual(ds.Coef, ik.Coef, RelTol=1e-12, AbsTol=1e-12);",
               "testCase.verifyEqual(ds.ExplainedXVarianceRatio, ik.ExplainedXVarianceRatio, AbsTol=1e-12);",
               "testCase.verifyEqual(ds.ExplainedYVarianceRatio, ik.ExplainedYVarianceRatio, AbsTol=1e-12);"),
        ds.pin("simplsMatchesPLS1AndProvidesDistinctUndeflatedPLS2Subspace",
               "testCase.verifyEqual(sim1.Coef, ik1.Coef, RelTol=1e-12, AbsTol=1e-12);",
               "testCase.verifyEqual(sim1.XScores.' * sim1.XScores, eye(4), AbsTol=1e-13);"),
        ds.pin("directScoresInnerRelationsReflectComponentYSignalSlope",
               "relDS = patworks.inspector.plsInnerRelations(mdl, X, y, YScoreMode=\"direct-scores\");",
               "testCase.verifyEqual(vecnorm(relDS.XScores, 2, 1), ones(1, 4), AbsTol=1e-12);"),
    ]
    return {
        "source": pin,
        "algorithms": ["ikpls1", "ikpls2", "simpls", "dspls"],
        "X": vip["X"], "y": vip["y"], "numComponents": vip["NumComponents"],
        "xWeights": vip["XWeights"], "vip": vip["VIP"],
        "absTol": 1e-10, "vipMeanSquareTol": 1e-12,
        "properties": {
            "orthonormalScoresTol": 1e-13, "coefRelTol": 1e-12, "coefAbsTol": 1e-12,
            "varianceRatioTol": 1e-12, "directScoresNormTol": 1e-12, "sources": props,
        },
    }


def pca_cases(root, fixtures):
    eco = json.loads((fixtures / "ecosystem_reference.json").read_text())
    src = Source(root, "EcosystemCompanionTest.m")
    pin = src.pin("pcaMatchesActualSklearn",
                  "model = patworks.decomposition.PCA(NumComponents=3, ...",
                  "Solver=string(expected.solver),Whiten=expected.whiten).fit(reference.X);",
                  "testCase.verifyEqual(model.Components,expected.components,AbsTol=3e-12);",
                  "testCase.verifyEqual(model.ExplainedVariance,expected.variance,AbsTol=2e-12);",
                  "testCase.verifyEqual(model.ExplainedVarianceRatio,expected.ratio,AbsTol=2e-12);",
                  "testCase.verifyEqual(model.NoiseVariance,expected.noise,AbsTol=2e-12);",
                  "testCase.verifyEqual(scores,expected.transformed,AbsTol=2e-11);",
                  "expected.reconstructed,AbsTol=2e-11);")
    cases = [{
        "solver": c["solver"], "whiten": c["whiten"], "numComponents": 3,
        "components": c["components"], "variance": c["variance"], "ratio": c["ratio"],
        "noise": c["noise"], "transformed": c["transformed"], "reconstructed": c["reconstructed"],
    } for c in eco["pcaCases"] if c["solver"] in ("full", "covariance_eigh")]
    if len(cases) != 4:
        sys.exit("ecosystem_reference.json: expected four full/covariance_eigh PCA cases")
    fraction = src.pin("varianceFractionMatchesSklearn",
                       "model = patworks.decomposition.PCA(NumComponents=.95).fit(reference.X);",
                       "testCase.verifyEqual(model.NumComponentsFitted,reference.fractionCount);",
                       "testCase.verifyGreaterThan(sum(model.ExplainedVarianceRatio),.95);")
    whitening = src.pin("whiteningPreservesReconstructionAndDiagnostics",
                        "testCase.verifyEqual(var(white.transform(reference.X),0,1),ones(1,3),AbsTol=2e-12);",
                        "testCase.verifyEqual(white.transformLatent(reference.XTest),plain.transform(reference.XTest),AbsTol=2e-13);",
                        "plain.inverseTransform(plain.transform(reference.XTest)),AbsTol=2e-13);",
                        "first.predictResiduals(reference.XTest),AbsTol=2e-12);")
    constant = src.pin("constantWhitenedComponentsStayFinite",
                       "X = repmat([3 5 7],8,1);",
                       "testCase.verifyEqual(scores,zeros(8,3));",
                       "testCase.verifyEqual(model.inverseTransform(scores),X);",
                       "'patworks:decomposition:ZeroVariance');")
    return {
        "source": pin, "X": eco["X"], "XTest": eco["XTest"], "cases": cases,
        "tolerances": {"components": 3e-12, "variance": 2e-12, "ratio": 2e-12, "noise": 2e-12,
                       "transformed": 2e-11, "reconstructed": 2e-11},
        "fraction": {"source": fraction, "numComponents": 0.95, "count": eco["fractionCount"]},
        "whitening": {"source": whitening, "unitVarianceTol": 2e-12, "latentTol": 2e-13,
                      "reconstructionTol": 2e-13, "t2Tol": 2e-12},
        "constant": {"source": constant, "X": [[3, 5, 7]] * 8, "fractionError": "patworks:decomposition:ZeroVariance"},
    }


def sample_diagnostics_cases(root, fixtures):
    ref = json.loads((fixtures / "sample_diagnostics_reference.json").read_text())
    src = Source(root, "SampleDiagnosticsTest.m")
    if "        TestPositions = [2 7 11 18]" not in src.lines:
        sys.exit("SampleDiagnosticsTest.m: TestPositions changed")
    pin = src.pin("plsdaMatchesIndependentReference",
                  "model = fit(patworks.classification.PLSDA(NumComponents=2), d.role(\"calibration\"));",
                  "[T, limits] = patworks.diagnostics.sampleDiagnostics(model, d, Response=ref.PLSDA.Response);",
                  "for name = [\"Reference\" \"Predicted\" \"Leverage\" \"T2\" \"Q\"]",
                  "testCase.verifyEqual(T.(name), expected, 'RelTol', 1e-8, 'AbsTol', 1e-12, name);",
                  "testCase.verifyEqual(limits.QCritical, ref.PLSDA.QCritical, RelTol=1e-8);",
                  "testCase.verifyEqual(limits.T2CalibrationLimit, ref.PLSDA.T2CalibrationLimit, RelTol=1e-10);",
                  "testCase.verifyTrue(all(isnan([T.StudentizedResidual; T.CooksDistance; T.NormalizedCooksD])));")
    kernel = src.pin("kernelPLSLeverageIsExact",
                     "model = fit(patworks.regression.KernelPLS(NumComponents=2, Kernel=\"rbf\"), cal);",
                     "testCase.verifyEqual(T.Predicted(T.Training), fittedCal, AbsTol=1e-9);",
                     "testCase.verifyEqual(T.Leverage(T.Training), hat, AbsTol=1e-12);",
                     "testCase.verifyEqual(T.Leverage(~T.Training), hNew, RelTol=1e-10);",
                     "testCase.verifyEqual(T.StudentizedResidual(T.Training), e ./ sqrt(s2 * (1 - hat)), RelTol=1e-7);",
                     "testCase.verifyEqual(T.Archetype, repmat(\"not-assessed\", 18, 1));",
                     "testCase.verifyEqual(L.Leverage(L.Training), P.Leverage(P.Training), RelTol=1e-8);",
                     "testCase.verifyEqual(L.StudentizedResidual, P.StudentizedResidual, RelTol=1e-7);")
    n_cal = ref["NumCalibration"]
    positions = [1, 6, 10, 17]  # TestPositions, 0-based
    source = [0] * 18
    for k, pos in enumerate(positions):
        source[pos] = n_cal + k
    others = [i for i in range(18) if i not in positions]
    for k, pos in enumerate(others):
        source[pos] = k
    plsda = ref["PLSDA"]
    pick = lambda values: [values[s] for s in source]
    return {
        "source": pin, "axis": ref["Axis"], "testPositions": positions,
        "X": [ref["X"][s] for s in source], "y": pick(ref["y"]),
        "plsda": {
            "numComponents": plsda["NumComponents"], "labels": pick(plsda["Labels"]),
            "classes": plsda["Classes"], "response": plsda["Response"],
            "reference": pick(plsda["Reference"]), "predicted": pick(plsda["Predicted"]),
            "leverage": pick(plsda["Leverage"]), "t2": pick(plsda["T2"]), "q": pick(plsda["Q"]),
            "predictedClass": pick(plsda["PredictedClass"]),
            "t2CalibrationLimit": plsda["T2CalibrationLimit"], "t2PredictionLimit": plsda["T2PredictionLimit"],
            "qCritical": plsda["QCritical"], "relTol": 1e-8, "absTol": 1e-12, "limitRelTol": 1e-10, "qRelTol": 1e-8,
        },
        "kernel": {"source": kernel, "numComponents": 2, "predictedAbsTol": 1e-9, "leverageAbsTol": 1e-12,
                   "newLeverageRelTol": 1e-10, "studentizedRelTol": 1e-7, "linearLeverageRelTol": 1e-8},
    }


def simca_cases(root):
    src = Source(root, "AppDiagnosticsTest.m")
    pin = src.pin("simcaClassContributionsAreThoseOfItsPCA",
                  "simca = fit(patworks.classification.SIMCA(NumComponents=2, Scale=scale), d.X, y);",
                  "Z = (members - centre) ./ spread;",
                  "[~, S, V] = svd(Z, 'econ');",
                  "variances = diag(S(1:2, 1:2)).'.^2 / (size(Z, 1) - 1);",
                  "testCase.verifyEqual(C.QAmplitude, Znew - scores * P.', AbsTol=1e-10);",
                  "testCase.verifyEqual(C.T2Amplitude, (scores ./ sqrt(variances)) * P.', AbsTol=1e-10);",
                  "testCase.verifyEqual(C.QResiduals, info.QResiduals(:, c), RelTol=1e-10, AbsTol=1e-12);",
                  "'patworks:diagnostics:ClassRequired');",
                  "'patworks:diagnostics:UnknownClass');",
                  "'patworks:diagnostics:ClassOption');")
    iris = load_iris()
    X = iris.data.astype(float)
    y = [str(iris.target_names[t]) for t in iris.target]
    out = []
    for scale in (False, True):
        for label in sorted(set(y)):
            members = X[[i for i, l in enumerate(y) if l == label]]
            centre = members.mean(axis=0)
            spread = members.std(axis=0, ddof=1) if scale else np.ones(X.shape[1])
            Z = (members - centre) / spread
            _, S, Vt = np.linalg.svd(Z, full_matrices=False)
            P = Vt[:2].T
            variances = S[:2] ** 2 / (Z.shape[0] - 1)
            Znew = (X - centre) / spread
            scores = Znew @ P
            q_amp = Znew - scores @ P.T
            # The T² amplitude is sign-invariant (P enters twice).
            t_amp = (scores / np.sqrt(variances)) @ P.T
            out.append({"scale": scale, "class": label, "qAmplitude": rows(q_amp), "t2Amplitude": rows(t_amp),
                        "q": rows((q_amp ** 2).sum(axis=1)), "t2": rows((t_amp ** 2).sum(axis=1))})
    return {"source": pin, "X": rows(X), "labels": y, "numComponents": 2, "cases": out,
            "absTol": 1e-10, "sumRelTol": 1e-10, "sumAbsTol": 1e-12,
            "note": "iris from scikit-learn's copy of Fisher's data, as PATworks' iris.mat holds it"}


def missing_cases(root):
    t = Source(root, "MissingDataTest.m")
    f = Source(root, "MissingDataFitTest.m")
    return {
        "note": "Assertions of PATworks' missing-data tests, applied by the checks to deterministic rank-3 data (the tests draw theirs from MATLAB's randn).",
        "sources": [
            t.pin("pcaCompleteRowsAreBitIdentical",
                  "testCase.verifyEqual(transform(model, Xnew, MissingX=\"tsr\"), reference);",
                  "testCase.verifyEqual(transform(model, Xnew, MissingX=\"pmp\"), reference);",
                  "testCase.verifyEqual(scores(complete, :), reference(complete, :));"),
            t.pin("pcaTsrAndPmpRecoverExactLowRankScores",
                  "testCase.verifyEqual(transform(model, gapped, MissingX=\"tsr\"), reference, AbsTol=1e-10);",
                  "testCase.verifyEqual(transform(model, gapped, MissingX=\"pmp\"), reference, AbsTol=1e-10);"),
            t.pin("pcaDiagnosticsUseObservedVariablesOnly",
                  "testCase.verifyEqual(data.Reconstruction, Xnew, AbsTol=1e-9);",
                  "testCase.verifyEqual(data.QResiduals, zeros(size(Xnew, 1), 1), AbsTol=1e-14);",
                  "testCase.verifyEqual(data.HotellingT2, complete.HotellingT2, RelTol=1e-9);",
                  "testCase.verifyEqual(check.QResiduals, sum(residual(~isnan(row)).^2), RelTol=1e-12);"),
            f.pin("emPcaRecoversExactLowRankData",
                  "Tolerance=1e-13, MaxIterations=20000), gapped);",
                  "testCase.verifyEqual(model.ImputedValues, X(gaps), AbsTol=1e-6);",
                  "testCase.verifyEqual(model.ExplainedVariance, reference.ExplainedVariance, RelTol=1e-6);"),
            f.pin("emOnCompleteDataIsBitIdentical",
                  "testCase.verifyEqual(pcaEm.Components, pcaDefault.Components);",
                  "testCase.verifyEqual(transform(pcaEm, Xnew), transform(pcaDefault, Xnew));"),
            f.pin("allComponentsCannotImpute", "'patworks:missing:TooManyComponents');"),
        ],
        "gaps": [[0, [1, 4]], [1, [8, 9, 10]], [3, [0, 11]], [4, [1, 4]]],
        "tolerances": {"scores": 1e-10, "reconstruction": 1e-9, "q": 1e-14, "t2RelTol": 1e-9,
                       "qObservedRelTol": 1e-12, "imputed": 1e-6, "varianceRelTol": 1e-6},
    }


def rank_cases(root):
    t = Source(root, "TrimmedScoreRankTest.m")
    return {
        "sources": [
            t.pin("weakObservedBandStillDeterminesTheSecondContrast",
                  "h = hadamard(8);",
                  "x = [3*h(:,2), 2*h(:,3), h(:,4), 2e-4*h(:,3)];",
                  "pca = fit(patworks.decomposition.PCA(NumComponents=3, StoreCovariance=true), x);",
                  "query = [3 NaN NaN 2e-4];",
                  "expected = [3 2 0 2e-4];",
                  "testCase.verifyEqual(inverseTransform(pca, t), expected, AbsTol=1e-10);"),
            # Their inputs are rotations and factors, not data: run in the unit tests of missing.rs.
            t.pin("dependentObservedRowsDoNotLoseAWeakDirection",
                  "f = diag([1 1e-9 0 1]);",
                  "testCase.verifyEqual(t, [1 2 0], AbsTol=1e-12);"),
            t.pin("fewerObservedThanComponentsSolvesInObservedSpace",
                  "rotations = diag([1 1e-8 1]);", "f = diag([1 1e-8 1]);",
                  "testCase.verifyEqual(t(2), 2e-8, RelTol=1e-12);",
                  "testCase.verifyEqual(t([1 3]), [1 0], AbsTol=1e-14);"),
        ],
        "numComponents": 3, "query": [3, None, None, 2e-4], "expected": [3, 2, 0, 2e-4], "absTol": 1e-10,
        "hadamard": hadamard8().tolist(),
    }


def hadamard8():
    """MATLAB's hadamard(8): Sylvester's construction from [1 1; 1 -1]."""
    h = np.array([[1]])
    for _ in range(3):
        h = np.block([[h, h], [h, -h]])
    return h


def diagnostic_fields(root):
    f = Source(root, "MissingDataFitTest.m")
    return [
        f.pin(f.test_of("testCase.verifyEqual(model.MaxAbsImputed, max(abs(model.ImputedValues)));"),
              "testCase.verifyTrue(model.Converged);",
              "testCase.verifyLessThanOrEqual(model.LastRelativeChange, model.Tolerance);",
              "testCase.verifyEqual(model.MaxAbsImputed, max(abs(model.ImputedValues)));",
              "observed = gapped(:, any(isnan(gapped), 1));",
              "testCase.verifyEqual(model.MaxAbsObserved, max(abs(observed(~isnan(observed)))));",
              "testCase.verifyFalse(limited.Converged);",
              "testCase.verifyGreaterThan(limited.LastRelativeChange, limited.Tolerance);",
              "testCase.verifyTrue(complete.Converged);"),
        f.pin(f.test_of("testCase.verifyFalse(contains(plainFit, \"raise MaxIterations\"));"),
              "\"MaxIterations=500\", \"last relative update of \" + sprintf('%.3g', model.LastRelativeChange), ...",
              "\"Largest imputed |value| \" + sprintf('%.4g', model.MaxAbsImputed), ...",
              "\"largest observed |value| of the variables with gaps \" + sprintf('%.4g', model.MaxAbsObserved), ...",
              "testCase.verifyFalse(contains(plainFit, \"raise MaxIterations\"));"),
    ]


def lesson_cases(root):
    t = Source(root, "LearnMissingDataTest.m")
    return {
        "sources": [
            t.pin("bandResultsMatchTheLessonText",
                  "testCase.verifyEqual(r.Metrics.CompleteRMSE,0.19638,AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Metrics.TrainingRMSE,0.58943,AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Metrics.RotatedRMSE,0.68878,AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Metrics.MeanRMSE,2.71864,AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Comparison.Extract_TSR,[0.22654;0.22642],AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Comparison.Extract_PMP,[0.24130;0.24141],AbsTol=1e-5);"),
            t.pin("imputationResultsMatchTheLessonText",
                  "testCase.verifyEqual(r.Comparison.AbsorbanceRMSE(1:2),[0.038102;0.001850], ...",
                  "RelTol=1e-3);",
                  "testCase.verifyEqual(r.Comparison.ExtractRMSECV,[0.89058;0.93078;0.93490],AbsTol=1e-5);",
                  "testCase.verifyGreaterThanOrEqual(r.Iterations,28);",
                  "testCase.verifyLessThanOrEqual(r.Iterations,62);",
                  "testCase.verifyLessThan(r.ImputedRange(:,1),2*r.ImputedRange(:,2));"),
            t.pin("beerGrid", "x = cal.X(:,ismember(cal.Axis,600:10:1320));"),
        ],
        "note": "Extract_TSR, Extract_PMP and the first two RMSECVs need MissingX of PLS, which the port has not: the script recipes compute them from the definitions and expect these numbers.",
        "completeRmse": 0.19638, "trainingRmse": 0.58943, "rotatedRmse": 0.68878, "meanRmse": 2.71864, "absTol": 1e-5,
        "absorbanceRmse": [0.038102, 0.001850], "absorbanceRelTol": 1e-3, "controlRmsecv": 0.93490,
        "iterations": [28, 62],
    }


def gapped_cases(root):
    t = Source(root, "ExportMissingDataTest.m")
    source = [
        t.pin("schemaThenImputerPipelineAcceptsGaps",
              "testCase.verifyEqual(predict(imputed, gapped, Metadata=meta), predict(bare, gapped), ...",
              "AbsTol=1e-12, RelTol=1e-12);",
              "alone = patworks.diagnostics.latentDiagnostics(bare, gapped, XTest=gapped(1:3, :));",
              "testCase.verifyEqual(withSchema.Calibration.Q, alone.Calibration.Q, AbsTol=1e-12, RelTol=1e-12);",
              "testCase.verifyEqual(withSchema.Test.T2, alone.Test.T2, AbsTol=1e-12, RelTol=1e-12);",
              "testCase.verifyError(@() patworks.diagnostics.latentDiagnostics(plain, gapped, ...",
              "Metadata=meta), 'MATLAB:validators:mustBeFinite');"),
        t.pin("gappedData",
              "X = 1 + sin(i/5)*cos(j/3) + .5*cos(i/7)*sin(j/4) + .01*sin(i*j);",
              "y = sin(i/5) + .3*cos(i/7);",
              "gapped(mod((1:numel(X))*7919, 97) < 8) = NaN;",
              "gapped(:, 1) = X(:, 1);   % one complete channel"),
    ]
    i, j = np.arange(1, 41)[:, None], np.arange(1, 13)[None, :]
    X = 1 + np.sin(i / 5) * np.cos(j / 3) + .5 * np.cos(i / 7) * np.sin(j / 4) + .01 * np.sin(i * j)
    y = np.sin(i / 5) + .3 * np.cos(i / 7)
    linear = (np.arange(1, X.size + 1) * 7919) % 97 < 8  # column-major positions
    gaps = linear.reshape(X.shape, order="F")
    gaps[:, 0] = False
    return {"sources": source, "X": X.tolist(), "y": y[:, 0].tolist(),
            "gaps": np.argwhere(gaps).tolist(), "numComponents": 2, "tol": 1e-12}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1]).resolve()
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "--short=7", "HEAD"],
                          capture_output=True, text=True, check=True).stdout.strip()
    if head != COMMIT:
        sys.exit(f"PATworks checkout is at {head}, this script is pinned to {COMMIT}")
    fixtures = root / "tests" / "fixtures"
    out = {
        "_comment": f"Generated by tools/extract_models_fixtures.py from PATworks {COMMIT}; do not edit.",
        "pls": pls_cases(root, fixtures),
        "pca": pca_cases(root, fixtures),
        "sampleDiagnostics": sample_diagnostics_cases(root, fixtures),
        "simca": simca_cases(root),
        "missing": missing_cases(root),
        "missingRank": rank_cases(root),
        "missingFields": diagnostic_fields(root),
        "missingLessons": lesson_cases(root),
        "missingChain": gapped_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/models_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

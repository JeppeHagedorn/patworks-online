#!/usr/bin/env python3
"""Copy the numeric cases of PATworks' influence and sample-diagnostics tests into one JSON.

    python3 -I tools/extract_diagnostics_fixtures.py /path/to/patworks

Sources in the PATworks repository (tests/):
  fixtures/sample_diagnostics_reference.json
                                  sampleDiagnostics of PLS and PCR (NumPy
                                  NIPALS oracle of PATworks), with the T²
                                  agreement flags at confidence 0.8
  SampleDiagnosticsTest.m         the tolerances and the far-row, missing-
                                  reference and rank-deficient cases
  NativeCooksDistanceTest.m       regressionInfluence and CooksDistance:
                                  deletion oracle, degenerate designs, refits
  OutliersTest.m                  StudentizedResiduals closed forms (OLS)
  ScoreEllipseTest.m              scoreEllipse closed forms and errors
  NativeLatentDiagnosticsTest.m   latentDiagnostics closed forms, invalid
                                  counts and the self-consistency cases

Most expected values are written into the MATLAB tests as expressions
(`deletedCaseOracle([ones(n,1),X],Y)`, `cumsum(centered.^2./variances,2)`,
...). This script transcribes the inputs and evaluates those expressions in
NumPy exactly as written; the oracle functions of NativeCooksDistanceTest are
transcribed with them (`pinv`, `rank`). Where a test's expectation is the
port's own model (PCR or PLS scores, a PLS fitted on fewer components), the
case is marked "consistency": the Rust test computes the expectation from the
port's model the way the MATLAB test does. Every case quotes MATLAB lines
that must occur verbatim in its test (line numbers recorded), so an upstream
change stops this script instead of leaving a stale fixture.

Writes crates/patworks-core/tests/fixtures/diagnostics_patworks.json (NaN as
null), read by crates/patworks-core/tests/diagnostics_patworks.rs and
tools/check_diagnostics.mjs.
"""
import json
import math
import pathlib
import re
import subprocess
import sys

import numpy as np
from scipy import linalg, stats


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        pattern = re.compile(rf"\b{re.escape(test)}\s*(\(|$)")
        start = next((k for k, line in enumerate(self.lines)
                      if line.strip().startswith("function") and pattern.search(line)), None)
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
    """NaN and infinities as null, NumPy values as plain JSON."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return float(value) if math.isfinite(value) else None
    return value


# ---------------------------------------------------------------- NativeCooksDistanceTest

def cook_fixture():
    t = np.arange(1, 33, dtype=float)[:, None]
    X = np.hstack([np.sin(t / 4), np.cos(t / 7), t / 20])
    Y = 1 + X @ np.array([[2, -1], [-.5, 3], [1, .2]]) + np.hstack([.15 * np.sin(t ** 2), .1 * np.cos(t ** 2)])
    return X, Y


def deleted_case_oracle(design, Y):
    """deletedCaseOracle of NativeCooksDistanceTest, as written."""
    n = design.shape[0]
    rank = np.linalg.matrix_rank(design)
    fit = design @ (np.linalg.pinv(design) @ Y)
    variance = ((Y - fit) ** 2).sum(0) / (n - rank)
    distance = np.zeros(Y.shape)
    for row in range(n):
        keep = np.arange(n) != row
        deleted = np.linalg.pinv(design[keep]) @ Y[keep]
        difference = fit - design @ deleted
        distance[row] = (difference ** 2).sum(0) / (rank * variance)
    leverage = np.diag(design @ np.linalg.pinv(design))
    return distance, leverage


def ones(n):
    return np.ones((n, 1))


def cook_cases(root):
    src = Source(root, "NativeCooksDistanceTest.m")
    fx = ["t=(1:32)';X=[sin(t/4),cos(t/7),t/20];",
          "Y=1+X*[2 -1;-.5 3;1 .2]+[.15*sin(t.^2),.1*cos(t.^2)];"]
    X, Y = cook_fixture()
    n = X.shape[0]
    cases = []
    expected, h = deleted_case_oracle(np.hstack([ones(n), X]), Y)
    cases.append({
        "name": "ordinaryLeastSquaresMatchesActualDeletedCaseRefits",
        "source": src.pin("ordinaryLeastSquaresMatchesActualDeletedCaseRefits",
                          "model=fit(patworks.regression.MLR(NJobs=1),X,Y);",
                          "[expected,h]=deletedCaseOracle([ones(size(X,1),1),X],Y);",
                          "testCase.verifyEqual(D.CooksDistance,expected,AbsTol=1e-11);",
                          "testCase.verifyEqual(D.Leverage,h,AbsTol=1e-12);",
                          "testCase.verifyEqual(D.DesignRank,4);",
                          "testCase.verifyEqual(D.ResidualDF,size(X,1)-4);") | {"fixture": src.pin("fixture", *fx)},
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "X": X, "Y": Y,
        "expect": {"cooksDistance": [expected], "cookAbsTol": 1e-11, "leverage": [h], "leverageAbsTol": 1e-12,
                   "designRank": [4], "residualDf": [n - 4], "counts": [1],
                   "definition": "ordinary-least-squares-fixed-design"},
    })
    expected, _ = deleted_case_oracle(X, Y)
    cases.append({
        "name": "throughOriginScaledRegressionMatchesDeletionOracle",
        "source": src.pin("throughOriginScaledRegressionMatchesDeletionOracle",
                          "model=fit(patworks.regression.MLR(FitIntercept=false,Scale=true,NJobs=1),X,Y);",
                          "expected=deletedCaseOracle(X,Y);",
                          "testCase.verifyEqual(D.CooksDistance,expected,AbsTol=1e-11);",
                          "testCase.verifyEqual(D.DesignRank,3);"),
        "model": {"kind": "mlr", "fitIntercept": False, "scale": True},
        "X": X, "Y": Y,
        "expect": {"cooksDistance": [expected], "cookAbsTol": 1e-11, "designRank": [3], "fitIntercept": False},
    })
    Xr = np.hstack([X[:, :2], 2 * X[:, :1], np.ones((n, 1))])
    expected, _ = deleted_case_oracle(np.hstack([ones(n), Xr]), Y)
    cases.append({
        "name": "redundantColumnsAndDuplicateInterceptUseEffectiveRank",
        "source": src.pin("redundantColumnsAndDuplicateInterceptUseEffectiveRank",
                          "X=[X(:,1:2),2*X(:,1),ones(size(X,1),1)];",
                          "expected=deletedCaseOracle([ones(size(X,1),1),X],Y);",
                          "testCase.verifyEqual(D.CooksDistance,expected,AbsTol=1e-11);",
                          "testCase.verifyEqual(D.DesignRank,3);",
                          "testCase.verifyEqual(sum(D.Leverage),3,AbsTol=1e-12);"),
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "X": Xr, "Y": Y,
        "expect": {"cooksDistance": [expected], "cookAbsTol": 1e-11, "designRank": [3], "leverageSum": [3.0],
                   "leverageSumAbsTol": 1e-12},
    })
    cases.append({
        "name": "pcrPathMatchesDeletedCalibrationScoreRegressions",
        "source": src.pin("pcrPathMatchesDeletedCalibrationScoreRegressions",
                          "model=fit(patworks.regression.PCR(NumComponents=3,NJobs=1),X,Y);",
                          "D=patworks.inspector.regressionInfluence(model,X,Y,Components=[3 1]);",
                          "expectedFirst=deletedCaseOracle([ones(size(X,1),1),scores],Y);",
                          "expectedSecond=deletedCaseOracle([ones(size(X,1),1),scores(:,1)],Y);",
                          "testCase.verifyEqual(D.CooksDistance,cat(3,expectedFirst,expectedSecond),AbsTol=1e-10);",
                          "testCase.verifyEqual(D.ComponentCounts,[3 1]);"),
        "consistency": "oracle on [1 scores(:, 1:count)] of the port's PCR scores",
        "model": {"kind": "pcr", "components": 3, "fitIntercept": True, "scale": False},
        "options": {"components": [3, 1]},
        "X": X, "Y": Y,
        "expect": {"cookAbsTol": 1e-10, "counts": [3, 1], "definition": "conditional-fixed-score-basis"},
    })
    cases.append({
        "name": "plsPathMatchesDeletedCalibrationScoreRegressions",
        "source": src.pin("plsPathMatchesDeletedCalibrationScoreRegressions",
                          "model=fit(patworks.regression.PLS(NumComponents=2,Scale=true),X,Y);",
                          "first=deletedCaseOracle([ones(size(X,1),1),T(:,1)],Y);",
                          "second=deletedCaseOracle([ones(size(X,1),1),T],Y);",
                          "testCase.verifyEqual(D.CooksDistance,cat(3,first,second),AbsTol=1e-10);",
                          "testCase.verifyEqual(D.ComponentCounts,[1 2]);",
                          "testCase.verifyEqual(D.Predictions(:,:,2),predict(model,X),AbsTol=1e-10);",
                          "testCase.verifyEqual(D.Threshold,4/size(X,1));"),
        "consistency": "oracle on [1 T(:, 1:count)] of the port's PLS scores",
        "model": {"kind": "pls2", "components": 2, "scale": True},
        "X": X, "Y": Y,
        "expect": {"cookAbsTol": 1e-10, "counts": [1, 2], "threshold": 4 / n, "predictionsAbsTol": 1e-10},
    })
    Xp = np.arange(-8, 9, dtype=float)[:, None]
    cases.append({
        "name": "perfectFitReportsUndefinedInsteadOfInventedZero",
        "source": src.pin("perfectFitReportsUndefinedInsteadOfInventedZero",
                          "X=(-8:8)';Y=2+3*X;model=fit(patworks.regression.MLR(NJobs=1),X,Y);",
                          "testCase.verifyTrue(all(isnan(D.CooksDistance),'all'));",
                          "testCase.verifyTrue(D.PerfectFit);",
                          "testCase.verifyFalse(any(D.Defined,'all'));"),
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "X": Xp, "Y": 2 + 3 * Xp,
        "expect": {"allNaN": True, "perfectFit": [[True]], "anyDefined": False},
    })
    Xu = np.vstack([[1.0], np.zeros((9, 1))])
    Yu = np.vstack([[7.0], np.sin(np.arange(1, 10, dtype=float))[:, None]])
    cases.append({
        "name": "unitLeverageMakesDeletedFitUnidentifiable",
        "source": src.pin("unitLeverageMakesDeletedFitUnidentifiable",
                          "X=[1;zeros(9,1)];Y=[7;sin((1:9)')];",
                          "testCase.verifyTrue(D.HighLeverage(1));",
                          "testCase.verifyTrue(isnan(D.CooksDistance(1)));",
                          "testCase.verifyTrue(all(D.Defined(2:end)));"),
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "X": Xu, "Y": Yu,
        "expect": {"highLeverageRows": [0], "nanRows": [0], "definedRows": list(range(1, 10))},
    })
    cases.append({
        "name": "saturatedModelReportsInvalidResidualDegreesOfFreedom",
        "source": src.pin("saturatedModelReportsInvalidResidualDegreesOfFreedom",
                          "X=eye(4);Y=[1;4;2;7];",
                          "model=fit(patworks.regression.MLR(FitIntercept=false,NJobs=1),X,Y);",
                          "testCase.verifyEqual(D.ResidualDF,0);",
                          "testCase.verifyTrue(all(isnan(D.CooksDistance),'all'));"),
        "model": {"kind": "mlr", "fitIntercept": False, "scale": False},
        "X": np.eye(4), "Y": np.array([[1.0], [4], [2], [7]]),
        "expect": {"residualDf": [0], "allNaN": True},
    })
    Yd = Y.copy()
    Yd[:, 0] = 2 + X @ np.array([1.0, 2, -1])
    cases.append({
        "name": "responseSpecificDegeneracyIsRetained",
        "source": src.pin("responseSpecificDegeneracyIsRetained",
                          "[X,Y]=fixture();Y(:,1)=2+X*[1;2;-1];",
                          "testCase.verifyTrue(D.PerfectFit(1));",
                          "testCase.verifyFalse(D.PerfectFit(2));",
                          "testCase.verifyTrue(all(isnan(D.CooksDistance(:,1))));",
                          "testCase.verifyTrue(all(D.Defined(:,2)));"),
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "X": X, "Y": Yd,
        "expect": {"perfectFit": [[True, False]], "nanColumns": [0], "definedColumns": [1]},
    })
    base, _ = deleted_case_oracle(np.hstack([ones(n), X]), Y)
    for name, factors, tol, lines in [
        ("responseUnitChangesPreservePerResponseInfluence", [1e-12, 1e12], 1e-11,
         ["second=fit(patworks.regression.MLR(NJobs=1),X,Y.*[1e-12 1e12]);",
          "testCase.verifyEqual(scaled.CooksDistance,D.CooksDistance,AbsTol=1e-11);"]),
        ("influenceRemainsDefinedAcrossExtremeResponseUnits", [1e-180, 1e180], 1e-10,
         ["second=fit(patworks.regression.MLR(NJobs=1),X,Y.*[1e-180 1e180]);",
          "testCase.verifyEqual(changed.CooksDistance,D.CooksDistance,AbsTol=1e-10);",
          "testCase.verifyTrue(all(changed.Defined,'all'));"]),
    ]:
        cases.append({
            "name": name, "source": src.pin(name, *lines),
            "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
            "X": X, "Y": Y * np.array(factors),
            "expect": {"cooksDistance": [base], "cookAbsTol": tol, "allDefined": True},
        })
    Yi = np.sin(np.arange(1, 17, dtype=float))[:, None]
    expected, _ = deleted_case_oracle(ones(16), Yi)
    cases.append({
        "name": "interceptOnlyDesignUsesOneCoefficient",
        "source": src.pin("interceptOnlyDesignUsesOneCoefficient",
                          "X=zeros(16,2);Y=sin((1:16)');model=fit(patworks.regression.MLR(NJobs=1),X,Y);",
                          "testCase.verifyEqual(D.DesignRank,1);",
                          "testCase.verifyEqual(D.Leverage,ones(16,1)/16,AbsTol=1e-13);",
                          "testCase.verifyEqual(D.CooksDistance,deletedCaseOracle(ones(16,1),Y),AbsTol=1e-12);"),
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "X": np.zeros((16, 2)), "Y": Yi,
        "expect": {"designRank": [1], "leverage": [np.full(16, 1 / 16)], "leverageAbsTol": 1e-13,
                   "cooksDistance": [expected], "cookAbsTol": 1e-12},
    })
    cases.append({
        "name": "detectorDefaultSelectsFinalPathAndRequiresResponses",
        "source": src.pin("detectorDefaultSelectsFinalPathAndRequiresResponses",
                          "[X,Y]=fixture();model=fit(patworks.regression.PLS(NumComponents=2),X,Y);",
                          "testCase.verifyEqual(predictResiduals(detector,X,Y),D.CooksDistance(:,:,end));",
                          "testCase.verifyEqual(detector.CriticalValue,4/size(X,1));"),
        "detector": True,
        "model": {"kind": "pls2", "components": 2, "scale": False},
        "X": X, "Y": Y,
        "expect": {"criticalValue": 4 / n, "finalPathOf": [1, 2]},
    })
    cases.append({
        "name": "detectorRejectsOtherRowsAndLabelsUndefinedAsNan",
        "source": src.pin("detectorRejectsOtherRowsAndLabelsUndefinedAsNan",
                          "X=(-8:8)';Y=2+3*X;model=fit(patworks.regression.MLR(NJobs=1),X,Y);",
                          "testCase.verifyTrue(all(isnan(predict(detector,X,Y))));"),
        "detector": True,
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "X": Xp, "Y": 2 + 3 * Xp,
        "expect": {"allLabelsNaN": True},
    })
    cases.append({
        "name": "detectorExplicitComponentsRetainResponseAndPathAxes",
        "source": src.pin("detectorExplicitComponentsRetainResponseAndPathAxes",
                          "detector=fit(patworks.outliers.CooksDistance(model,Components=[1 3],Threshold=.2),X,Y);",
                          "testCase.verifyEqual(detector.ComponentCounts,[1 3]);",
                          "testCase.verifyEqual(detector.CriticalValue,.2);"),
        "detector": True,
        "model": {"kind": "pcr", "components": 3, "fitIntercept": True, "scale": False},
        "options": {"components": [1, 3], "threshold": 0.2},
        "X": X, "Y": Y,
        "expect": {"criticalValue": 0.2, "counts": [1, 3]},
    })
    expected, _ = deleted_case_oracle(np.hstack([ones(n), X]), Y)
    cases.append({
        "name": "explicitOlsRefitsMatchIndependentDeletionOracle",
        "source": src.pin("explicitOlsRefitsMatchIndependentDeletionOracle",
                          'D=patworks.inspector.regressionInfluence(model,X,Y,Method="refit",NJobs=1);',
                          "testCase.verifyEqual(D.CooksDistance,deletedCaseOracle([ones(size(X,1),1),X],Y),AbsTol=1e-10);",
                          "testCase.verifyTrue(all(D.RefitStatus==\"ok\",'all'));",
                          "testCase.verifyTrue(D.ExactClassicalCook);"),
        "model": {"kind": "mlr", "fitIntercept": True, "scale": False},
        "options": {"method": "refit"},
        "X": X, "Y": Y,
        "expect": {"cooksDistance": [expected], "cookAbsTol": 1e-10, "allStatus": "ok",
                   "definition": "deleted-case-prediction-influence"},
    })
    cases.append({
        "name": "plsPipelineRefitsMatchIndependentManualPredictions",
        "source": src.pin("plsPipelineRefitsMatchIndependentManualPredictions",
                          "[X,Y]=fixture();template=patworks.Pipeline({patworks.preprocessing.StandardScaler(), ...",
                          "patworks.regression.PLS(NumComponents=2,Scale=false)});",
                          'D=patworks.inspector.regressionInfluence(model,X,Y,Components=2,Method="refit",NJobs=1);',
                          "expected=manualPipelineDeletions(template,X,Y,D.DesignRank,D.ErrorVariance);",
                          "testCase.verifyEqual(D.CooksDistance,expected,AbsTol=1e-10);"),
        "consistency": "manualPipelineDeletions: the port's StandardScaler + PLS refitted without each row",
        "model": {"kind": "pls2", "components": 2, "scale": False},
        "prefix": [{"step": "StandardScaler"}],
        "options": {"components": [2], "method": "refit"},
        "X": X, "Y": Y,
        "expect": {"cookAbsTol": 1e-10, "allStatus": "ok"},
    })
    cases.append({
        "name": "failedDeletedComponentFitIsExplicitlyUndefined",
        "source": src.pin("failedDeletedComponentFitIsExplicitlyUndefined",
                          "X=[1;zeros(9,1)];Y=[7;sin((1:9)')];",
                          "model=fit(patworks.regression.PCR(NumComponents=1,NJobs=1),X,Y);",
                          'testCase.verifyEqual(D.RefitStatus(1),"failed");',
                          "testCase.verifyTrue(isnan(D.CooksDistance(1)));"),
        "model": {"kind": "pcr", "components": 1, "fitIntercept": True, "scale": False},
        "options": {"method": "refit"},
        "X": Xu, "Y": Yu,
        "expect": {"statusRows": {"0": "failed"}, "nanRows": [0]},
    })
    errors = src.pin("differentCohortOrResponseFitIsRejected",
                     "testCase.verifyError(@()patworks.inspector.regressionInfluence(model,X(1:end-1,:),Y(1:end-1,:)), ...",
                     "testCase.verifyError(@()patworks.inspector.regressionInfluence(model,X+1,Y), ...",
                     "testCase.verifyError(@()patworks.inspector.regressionInfluence(model,X,Y+3), ...",
                     "'patworks:diagnostics:InfluenceCalibrationOnly');")
    reorder = src.pin("reorderedCalibrationRowsAreRejectedForLatentModels",
                      "order=size(X,1):-1:1;",
                      "'patworks:diagnostics:InfluenceCalibrationOnly');")
    consistency = src.pin("ordinaryRegressionRequiresLeastSquaresConsistency",
                          "changed=Y+X(:,1)*[2 3];",
                          "'patworks:diagnostics:InfluenceCalibrationOnly');")
    return cases, [errors, reorder, consistency]


# ---------------------------------------------------------------- OutliersTest (StudentizedResiduals)

def ols(x):
    return np.hstack([np.ones((len(x), 1)), x])


def studentized_cases(root):
    src = Source(root, "OutliersTest.m")
    cases = []
    x = np.array([[0.3], [1.1], [1.9], [3.2], [4.0], [5.5], [6.1], [8.4]])
    y = 1.5 - 0.7 * x + np.array([[0.12], [-0.3], [0.05], [0.2], [-0.1], [0.25], [-0.22], [0.08]])
    design = ols(x)
    hat = np.diag(design @ np.linalg.solve(design.T @ design, design.T))[:, None]
    residual = y - design @ np.linalg.lstsq(design, y, rcond=None)[0]
    spread = np.sqrt((residual ** 2).sum() / (len(x) - 2))
    values = residual / (spread * np.sqrt(1 - hat))
    cases.append({
        "name": "studentizedMatchesOrdinaryLeastSquaresWithIntercept",
        "source": src.pin("studentizedMatchesOrdinaryLeastSquaresWithIntercept",
                          "x = [0.3;1.1;1.9;3.2;4.0;5.5;6.1;8.4];",
                          "y = 1.5 - 0.7*x + [0.12;-0.3;0.05;0.2;-0.1;0.25;-0.22;0.08];",
                          "testCase.verifyEqual(values,residual./(spread*sqrt(1-hat)),AbsTol=1e-10);",
                          "residual./(spread*sqrt(1+hat)),AbsTol=1e-10);",
                          "patworks.outliers.internal.linearPercentile(values,0.95),AbsTol=1e-12);"),
        "components": 1, "confidence": 0.95, "X": x, "Y": y,
        "workset": {"X": x, "Y": y, "expected": values.ravel(), "absTol": 1e-10},
        "new": {"X": x, "Y": y, "expected": (residual / (spread * np.sqrt(1 + hat))).ravel(), "absTol": 1e-10},
        "criticalValue": float(np.percentile(values, 95, method="linear")), "criticalAbsTol": 1e-12,
    })
    x = np.arange(1, 7, dtype=float)[:, None]
    y = 2 * x + np.array([[0.2], [-0.1], [0.15], [-0.2], [0.1], [-0.15]])
    future = np.array([[1.0], [2], [4], [5]])
    res = np.array([[-5.0], [-0.1], [0.1], [5]])
    design = ols(x)
    s = np.sqrt(((y - design @ np.linalg.lstsq(design, y, rcond=None)[0]) ** 2).sum() / 4)
    F = ols(future)
    h = (F @ np.linalg.inv(design.T @ design) * F).sum(1)[:, None]
    cases.append({
        "name": "studentizedNewSamplesUsePredictionForm",
        "source": src.pin("studentizedNewSamplesUsePredictionForm",
                          "x = (1:6).';", "y = 2*x+[0.2;-0.1;0.15;-0.2;0.1;-0.15];",
                          "model,Confidence=0.5),x,y);", "future = [1;2;4;5];", "residual = [-5;-0.1;0.1;5];",
                          "testCase.verifyEqual(values,expected,AbsTol=1e-10);",
                          "testCase.verifyEqual(flags(1),1);", "testCase.verifyEqual(flags(end),-1);"),
        "components": 1, "confidence": 0.5, "X": x, "Y": y,
        "new": {"X": future, "residual": res, "expected": (res / (s * np.sqrt(1 + h))).ravel(), "absTol": 1e-10,
                "labels": {"0": 1, "3": -1}},
    })
    x = np.arange(1, 9, dtype=float)[:, None]
    y = 2 * x + np.array([[0.2], [-0.1], [0.15], [-0.2], [0.1], [-0.15], [0.12], [-0.08]])
    future = np.array([[4.0], [5], [20], [4.5]])
    res = np.array([[0.1], [-0.1], [30], [0.05]])
    design = ols(x)
    s = np.sqrt(((y - design @ np.linalg.lstsq(design, y, rcond=None)[0]) ** 2).sum() / 6)
    h3 = np.array([1, 20.0]) @ np.linalg.inv(design.T @ design) @ np.array([1, 20.0])
    cases.append({
        "name": "studentizedFarNewSampleIsFlaggedNotNaN",
        "source": src.pin("studentizedFarNewSampleIsFlaggedNotNaN",
                          "x = (1:8).';", "y = 2*x+[0.2;-0.1;0.15;-0.2;0.1;-0.15;0.12;-0.08];",
                          "future = [4;5;20;4.5];", "ynew = model.predict(future)+[0.1;-0.1;30;0.05];",
                          "testCase.verifyTrue(all(isfinite(values)));", "testCase.verifyEqual(flags(3),-1);",
                          "testCase.verifyEqual(values(3),30/(s*sqrt(1+h3)),RelTol=1e-10);"),
        "components": 1, "confidence": 0.95, "X": x, "Y": y,
        "new": {"X": future, "residual": res, "expectedAt": {"2": 30 / (s * math.sqrt(1 + h3))}, "relTol": 1e-10,
                "labels": {"2": -1}, "allFinite": True},
    })
    X = np.arange(1, 9, dtype=float)[:, None]
    noise = np.array([0.2, -0.1, 0.15, -0.2, 0.1, -0.15, 0.12, -0.08])[:, None]
    y = np.hstack([2 * X + noise, -3 * X + noise[::-1]])
    future = np.array([[1.0], [3], [5], [8]])
    res = np.array([[1, 2], [-1, 0.5], [0.5, -2], [2, -1.0]])
    design = ols(X)
    s = np.sqrt(((y - design @ np.linalg.lstsq(design, y, rcond=None)[0]) ** 2).sum(0) / 6)
    F = ols(future)
    h = (F @ np.linalg.inv(design.T @ design) * F).sum(1)[:, None]
    cases.append({
        "name": "studentizedMultipleResponsesFlattenSampleFirst",
        "source": src.pin("studentizedMultipleResponsesFlattenSampleFirst",
                          "noise = [0.2;-0.1;0.15;-0.2;0.1;-0.15;0.12;-0.08];",
                          "y = [2*X+noise -3*X+flipud(noise)];", "future = [1;3;5;8];",
                          "residual = [1 2;-1 0.5;0.5 -2;2 -1];",
                          "testCase.verifyEqual(values,reshape(expectedMatrix.',[],1),AbsTol=1e-10);"),
        "components": 1, "confidence": 0.95, "X": X, "Y": y,
        "new": {"X": future, "residual": res, "expected": (res / (s * np.sqrt(1 + h))).ravel(), "absTol": 1e-10},
    })
    errors = [src.pin("studentizedRequiresObservedResponses", "'patworks:outliers:MissingResponses');"),
              src.pin("studentizedRejectsPCAAndStringClassificationLabels",
                      "'patworks:outliers:ContinuousPLSRequired');")]
    return cases, errors


# ---------------------------------------------------------------- ScoreEllipseTest

def f_quantile(p, d1, d2):
    return float(stats.f.ppf(p, d1, d2))


def ellipse_cases(root):
    src = Source(root, "ScoreEllipseTest.m")
    scores = np.array([[-2, 0], [-1, 1], [0, -1], [1, 1], [2, -1], [0, 0.0]])
    n = 6
    limit = 2 * (n ** 2 - 1) / (n * (n - 2)) * f_quantile(0.95, 2, n - 2)
    cases = [{
        "name": "limitAndRadiiFollowTheirClosedForm",
        "source": src.pin("limitAndRadiiFollowTheirClosedForm",
                          "scores = [-2 0; -1 1; 0 -1; 1 1; 2 -1; 0 0];",
                          "testCase.verifyEqual(e.Limit, limit, RelTol=1e-14);",
                          "testCase.verifyEqual(e.Center, mean(scores, 1));",
                          "testCase.verifyEqual(e.Covariance, cov(scores));",
                          "testCase.verifyEqual(e.Radii, sqrt(limit * var(scores)), RelTol=1e-14);",
                          "testCase.verifySize(e.Curve, [241 2]);",
                          "repmat(limit, 241, 1), RelTol=1e-10);"),
        "scores": scores, "components": [1, 2], "confidence": 0.95, "numVertices": 241,
        "expect": {"limit": limit, "limitRelTol": 1e-14, "center": scores.mean(0), "covariance": np.cov(scores.T),
                   "radii": np.sqrt(limit * scores.var(0, ddof=1)), "radiiRelTol": 1e-14,
                   "curveRows": 241, "curveOnLimitRelTol": 1e-10, "outside": []},
    }]
    points = np.array([[0, 0], [50, 0], [0, 50.0]])
    cases.append({
        "name": "flagsPointsOutsideAndTakesOneComponent",
        "source": src.pin("flagsPointsOutsideAndTakesOneComponent",
                          "points = [0 0; 50 0; 0 50];",
                          "e = patworks.outliers.scoreEllipse(scores, Points=points, Confidence=0.99, NumVertices=13);",
                          "testCase.verifyEqual(e.Outside, [false; true; true]);",
                          "testCase.verifySize(e.Curve, [13 2]);"),
        "scores": scores, "components": [1, 2], "confidence": 0.99, "numVertices": 13, "points": points,
        "expect": {"outside": [False, True, True], "curveRows": 13},
    })
    one_limit = 1 * (n ** 2 - 1) / (n * (n - 1)) * f_quantile(0.95, 1, n - 1)
    half = math.sqrt(one_limit * scores[:, 1].var(ddof=1))
    cases.append({
        "name": "flagsPointsOutsideAndTakesOneComponent (one component)",
        "source": src.pin("flagsPointsOutsideAndTakesOneComponent",
                          "one = patworks.outliers.scoreEllipse(scores, Components=2, Points=points);",
                          "half = sqrt(one.Limit * var(scores(:, 2)));",
                          "testCase.verifyEqual(one.Curve, mean(scores(:, 2)) + [-half; half], RelTol=1e-14);",
                          "testCase.verifyEqual(one.Outside, [false; false; true]);",
                          "testCase.verifyEqual(one.Radii, half, RelTol=1e-14);"),
        "scores": scores, "components": [2], "confidence": 0.95, "numVertices": 241, "points": points,
        "expect": {"limit": one_limit, "limitRelTol": 1e-14, "curve": [scores[:, 1].mean() - half, scores[:, 1].mean() + half],
                   "curveRelTol": 1e-14, "outside": [False, False, True], "radii": [half], "radiiRelTol": 1e-14},
    })
    short = scores[:4]
    errors = src.pin("rejectsWhatItCannotDraw",
                     "scores = [-2 0; -1 1; 0 -1; 1 1];",
                     "testCase.verifyError(@() patworks.outliers.scoreEllipse(scores, Components=[1 2 2]), ...",
                     "'patworks:outliers:EllipseComponents');",
                     "testCase.verifyError(@() patworks.outliers.scoreEllipse(scores, Components=[1 3]), ...",
                     "'patworks:outliers:Components');",
                     "testCase.verifyError(@() patworks.outliers.scoreEllipse(scores(1:2, :)), ...",
                     "'patworks:outliers:TooFewSamples');",
                     "testCase.verifyError(@() patworks.outliers.scoreEllipse(scores, Points=[1 2 3]'), ...",
                     "'patworks:outliers:PointsSize');")
    error_cases = [
        {"scores": short, "components": [1, 2, 2], "id": "patworks:outliers:EllipseComponents"},
        {"scores": short, "components": [1, 3], "id": "patworks:outliers:Components"},
        {"scores": short[:2], "components": [1, 2], "id": "patworks:outliers:TooFewSamples"},
        {"scores": short, "components": [1, 2], "points": [[1], [2], [3]], "id": "patworks:outliers:PointsSize"},
    ]
    return cases, {"source": errors, "cases": error_cases}


# ---------------------------------------------------------------- NativeLatentDiagnosticsTest

def latent_cases(root):
    src = Source(root, "NativeLatentDiagnosticsTest.m")
    H = linalg.hadamard(8).astype(float)
    X = H[:, 1:4] * np.array([3, 2, 1]) + np.array([5, -2, 11])
    Q = np.array([[7, 2, 14], [4, -3, 9.0]])
    centered = Q - np.array([5, -2, 11])
    variances = (8 / 7) * np.array([9, 4, 1])
    expected_t2 = np.cumsum(centered ** 2 / variances, axis=1)
    increment = centered ** 2 / variances
    expected_q = np.column_stack([(centered[:, 1:3] ** 2).sum(1), centered[:, 2] ** 2, np.zeros(2)])
    order = [2, 0, 1]
    cases = [{
        "name": "diagonalPcaHasAnalyticalCumulativeDistances",
        "source": src.pin("diagonalPcaHasAnalyticalCumulativeDistances",
                          "[X,Q]=diagonalFixture();model=patworks.decomposition.PCA(NumComponents=3).fit(X);",
                          "actual=patworks.inspector.latentDiagnostics(model,X,XTest=Q,Components=[3 1 2]);",
                          "centered=Q-[5 -2 11];variances=(8/7)*[9 4 1];",
                          "testCase.verifyEqual(actual.QLimit,[0 5 1],AbsTol=3e-12);",
                          "testCase.verifyEqual(actual.T2Limit,(7/8)*[3 1 2],AbsTol=3e-12);") | {
            "fixture": src.pin("diagonalFixture", "H=hadamard(8);X=H(:,2:4).*[3 2 1]+[5 -2 11];Q=[7 2 14;4 -3 9];")},
        "model": {"kind": "pca", "components": 3}, "X": X, "test": Q, "options": {"components": [3, 1, 2]},
        "expect": {"components": [3, 1, 2], "testQ": expected_q[:, order], "testT2": expected_t2[:, order],
                   "testT2Increment": increment[:, order], "qLimit": [0, 5, 1], "t2Limit": (7 / 8) * np.array([3, 1, 2]),
                   "absTol": 3e-12, "allValid": True, "kind": "pca", "label": "PC"},
    }]
    Xz = np.column_stack([np.arange(-4, 6, dtype=float), np.zeros((10, 2))])
    cases.append({
        "name": "zeroVariancePcaComponentsAreExplicitlyInvalid",
        "source": src.pin("zeroVariancePcaComponentsAreExplicitlyInvalid",
                          "X=[(-4:5).',zeros(10,2)];model=patworks.decomposition.PCA(NumComponents=3).fit(X);",
                          "testCase.verifyEqual(actual.ValidComponents,[true false false]);",
                          "testCase.verifyTrue(all(isnan(actual.Test.Q(:,2:3)),'all'));",
                          "testCase.verifyTrue(all(isnan(actual.T2Limit(2:3))));"),
        "model": {"kind": "pca", "components": 3}, "X": Xz, "test": np.array([[2.0, 1, 1]]),
        "options": {"components": [1, 2, 3]},
        "expect": {"valid": [True, False, False], "testNaNColumns": [1, 2], "t2LimitNaN": [1, 2]},
    })
    cases.append({
        "name": "defaultComponentListContainsOnlyValidPrefixes",
        "source": src.pin("defaultComponentListContainsOnlyValidPrefixes",
                          "X=[(-4:5).',zeros(10,2)];model=patworks.decomposition.PCA(NumComponents=3).fit(X);",
                          "testCase.verifyEqual(actual.Components,1);"),
        "model": {"kind": "pca", "components": 3}, "X": Xz,
        "expect": {"components": [1], "valid": [True]},
    })
    Xh = np.column_stack([H[:, 1], H[:, 2] * 1e-12])
    cases.append({
        "name": "numericallyZeroPcaEigenvaluesRemainInvalid",
        "source": src.pin("numericallyZeroPcaEigenvaluesRemainInvalid",
                          "H=hadamard(8);X=[H(:,2),H(:,3)*1e-12];",
                          "testCase.verifyEqual(actual.ValidComponents,[true false]);",
                          "testCase.verifyTrue(all(isnan(actual.Calibration.T2(:,2))));"),
        "model": {"kind": "pca", "components": 2}, "X": Xh, "options": {"components": [1, 2]},
        "expect": {"valid": [True, False], "calibrationT2NaNColumns": [1]},
    })
    t = np.arange(-7, 9, dtype=float)[:, None]
    cases.append({
        "name": "exhaustedPlsDoesNotInventExtraLatentVariables",
        "source": src.pin("exhaustedPlsDoesNotInventExtraLatentVariables",
                          "t=(-7:8).';X=t*[1 2 3 4];model=patworks.regression.PLS(NumComponents=3).fit(X,2*t);",
                          "testCase.verifyEqual(actual.ValidComponents,[false true false]);",
                          "testCase.verifyEqual(actual.Geometry.NumStableComponents,1);"),
        "model": {"kind": "pls", "components": 3, "scale": False}, "X": t * np.array([1, 2, 3, 4.0]), "Y": 2 * t,
        "options": {"components": [3, 1, 2]},
        "expect": {"valid": [False, True, False], "calibrationNaNColumns": [0, 2], "stable": 1},
    })
    first = np.array([1, -1, 0, 0, 0, 0, 0, 0.0]) * 2.0 ** -50
    second = np.array([0, 0, 1, -1, 0, 0, 0, 0.0]) * 2.0 ** 50
    third = np.array([0, 0, 0, 0, 1, -1, 0, 0.0])
    cases.append({
        "name": "laterLargePlsVarianceCannotInvalidateAnEarlierPrefix",
        "source": src.pin("laterLargePlsVarianceCannotInvalidateAnEarlierPrefix",
                          "first=[1;-1;zeros(6,1)]*2^-50;", "second=[0;0;1;-1;zeros(4,1)]*2^50;",
                          "third=[zeros(4,1);1;-1;0;0];X=[first,second,third];Y=[first*2^250,second];",
                          "model=patworks.regression.PLS(NumComponents=2,Scale=false).fit(X,Y);",
                          "testCase.verifyEqual(model.MaxStableComponents,2);",
                          "testCase.verifyEqual(actual.ValidComponents,[true true]);",
                          "testCase.verifyEqual(actual.Test.T2,expected,AbsTol=1e-12);"),
        "consistency": "T2 = cumsum(scores.^2./var(XScores,0,1),2) of the port's model",
        "model": {"kind": "pls2", "components": 2, "scale": False},
        "X": np.column_stack([first, second, third]), "Y": np.column_stack([first * 2.0 ** 250, second]),
        "testRows": [0, 1, 2, 3], "options": {"components": [1, 2]},
        "expect": {"valid": [True, True], "maxStable": 2, "t2AbsTol": 1e-12},
    })
    r = np.arange(1, 33, dtype=float)[:, None]
    k = np.arange(1, 6, dtype=float)[None, :]
    Xs = np.sin(r * k / 7) + np.cos(r * k / 13) + .02 * np.cos(r ** 2 * k)
    Ys = np.column_stack([2 * Xs[:, 0] - .4 * Xs[:, 2], Xs[:, 1] + .3 * Xs[:, 3]])
    Qs = Xs[2:8] + .07 * np.cos(np.arange(1, 7, dtype=float)[:, None] * k)
    spectral = src.pin("spectralFixture",
                       "r=(1:32).';X=sin(r*(1:5)/7)+cos(r*(1:5)/13)+.02*cos(r.^2*(1:5));",
                       "Y=[2*X(:,1)-.4*X(:,3),X(:,2)+.3*X(:,4)];Q=X(3:8,:)+.07*cos((1:6).'*(1:5));")
    for algorithm in (1, 2):
        cases.append({
            "name": f"plsPrefixesMatchIndependentFits (Algorithm={algorithm})",
            "source": src.pin("plsPrefixesMatchIndependentFits",
                              "NumComponents=3,Scale=true,Algorithm=PLSAlgorithm).fit(X,Y);",
                              "testCase.verifyEqual(actual.Test.Q,q,AbsTol=2e-10);",
                              "testCase.verifyEqual(actual.Test.T2,t,AbsTol=2e-10);") | {"fixture": spectral},
            "consistency": "Q and T2 of the port's PLS refitted with 1, 2, 3 components",
            "model": {"kind": "pls2", "components": 3, "scale": True, "algorithm": algorithm},
            "X": Xs, "Y": Ys, "test": Qs, "expect": {"absTol": 2e-10, "independentFits": True},
        })
    for intercept in (True, False):
        cases.append({
            "name": f"pcrSupportsItsFittedCenterAndScale (FitIntercept={str(intercept).lower()})",
            "source": src.pin("pcrSupportsItsFittedCenterAndScale",
                              "NumComponents=3,FitIntercept=PCRIntercept,Scale=true,NJobs=1).fit(X,Y);",
                              "testCase.verifyEqual(actual.Test.Q,q,AbsTol=2e-10);",
                              "testCase.verifyEqual(actual.Test.T2,t,AbsTol=2e-10);") | {"fixture": spectral},
            "consistency": "Q and T2 of the port's PCR refitted with 1, 2, 3 components",
            "model": {"kind": "pcr", "components": 3, "fitIntercept": intercept, "scale": True},
            "X": Xs, "Y": Ys[:, :1], "test": Qs, "expect": {"absTol": 2e-10, "independentFits": True},
        })
    cases.append({
        "name": "percentilesAreTakenOnlyFromTheExplicitReference",
        "source": src.pin("percentilesAreTakenOnlyFromTheExplicitReference",
                          "model=patworks.regression.PLS(NumComponents=2).fit(X,Y);",
                          "actual=patworks.inspector.latentDiagnostics(model,X(1:11,:),XTest=Q,Confidence=.73);",
                          "testCase.verifyEqual(actual.QLimit,independentPercentiles(actual.Calibration.Q,.73),AbsTol=2e-12);",
                          "testCase.verifyEqual(actual.T2Limit,independentPercentiles(actual.Calibration.T2,.73),AbsTol=2e-12);") | {"fixture": spectral},
        "consistency": "limits are linear percentiles of the reference rows' own values",
        "model": {"kind": "pls2", "components": 2, "scale": False},
        "X": Xs, "Y": Ys, "reference": 11, "test": Qs, "confidence": 0.73,
        "expect": {"percentileAbsTol": 2e-12},
    })
    errors = src.pin("invalidRequestsAndPrematureUseAreRejected",
                     "model,X,Components=[1 1]),'patworks:diagnostics:InvalidComponent');",
                     "model,X,Components=4),'patworks:diagnostics:InvalidComponent');",
                     "model,X,XTest=Q(:,1:2)),'patworks:estimator:FeatureMismatch');")
    return cases, errors


# ---------------------------------------------------------------- sampleDiagnostics

def sample_cases(root):
    src = Source(root, "SampleDiagnosticsTest.m")
    ref = json.loads((root / "tests/fixtures/sample_diagnostics_reference.json").read_text())
    nan = lambda v: [math.nan if x is None else x for x in v]
    n_cal = ref["NumCalibration"]
    X = np.array(ref["X"])
    y = np.array(ref["y"])
    names = ["Predicted", "Leverage", "StudentizedResidual", "T2", "Q", "CooksDistance"]
    cases = []
    cases.append({
        "name": "matchesIndependentReference",
        "source": src.pin("matchesIndependentReference",
                          'for name = ["Predicted" "Leverage" "StudentizedResidual" "T2" "Q" "CooksDistance"]',
                          "testCase.verifyEqual(T.(name), expected, 'RelTol', 1e-8, 'AbsTol', 1e-12, name);",
                          "testCase.verifyEqual(limits.T2CalibrationLimit, ref.T2CalibrationLimit, RelTol=1e-10);",
                          "testCase.verifyEqual(limits.T2PredictionLimit, ref.T2PredictionLimit, RelTol=1e-10);",
                          "testCase.verifyEqual(limits.QCritical, ref.QCritical, RelTol=1e-8);",
                          "testCase.verifyEqual(limits.CooksDCutoff, 4/14);",
                          "testCase.verifyEqual(limits.StudentizedCutoff, 2);"),
        "model": {"kind": "pls", "components": ref["NumComponents"], "scale": False},
        "numCalibration": n_cal, "X": X, "y": y, "confidence": 0.95,
        "expect": {**{k: nan(ref[k]) for k in names},
                   "T2CalibrationLimit": ref["T2CalibrationLimit"], "T2PredictionLimit": ref["T2PredictionLimit"],
                   "QCritical": ref["QCritical"], "CooksDCutoff": 4 / 14, "StudentizedCutoff": 2},
        "tolerance": {"rel": 1e-8, "abs": 1e-12, "t2LimitRel": 1e-10, "qCriticalRel": 1e-8},
    })
    pcr = ref["PCR"]
    cases.append({
        "name": "pcrMatchesIndependentReference",
        "source": src.pin("pcrMatchesIndependentReference",
                          "model = fit(patworks.regression.PCR(NumComponents=2), cal);",
                          "expected = reshape(ref.PCR.(name)(source), [], 1);",
                          "testCase.verifyEqual(limits.QCritical, ref.PCR.QCritical, RelTol=1e-8);",
                          "testCase.verifyEqual(limits.T2CalibrationLimit, ref.PCR.T2CalibrationLimit, RelTol=1e-10);"),
        "model": {"kind": "pcr", "components": pcr["NumComponents"], "fitIntercept": True, "scale": False},
        "numCalibration": n_cal, "X": X, "y": y, "confidence": 0.95,
        "expect": {**{k: nan(pcr[k]) for k in names},
                   "T2CalibrationLimit": pcr["T2CalibrationLimit"], "T2PredictionLimit": pcr["T2PredictionLimit"],
                   "QCritical": pcr["QCritical"], "CooksDCutoff": 4 / 14, "StudentizedCutoff": 2},
        "tolerance": {"rel": 1e-8, "abs": 1e-12, "t2LimitRel": 1e-10, "qCriticalRel": 1e-8},
    })
    agree = ref["T2Agreement"]
    cases.append({
        "name": "plsT2AgreesAcrossTools",
        "source": src.pin("plsT2AgreesAcrossTools",
                          "agree = ref.T2Agreement;",
                          "testCase.assertEqual(nnz(outside & training), 2);",
                          "testCase.assertEqual(nnz(outside & ~training), 3);",
                          "testCase.verifyEqual(T.ReducedT2 > 1, outside);"),
        "model": {"kind": "pls", "components": ref["NumComponents"], "scale": False},
        "numCalibration": n_cal, "X": X, "y": y, "confidence": agree["Confidence"],
        "expect": {"T2": nan(ref["T2"]), "T2CalibrationLimit": agree["T2CalibrationLimit"],
                   "T2PredictionLimit": agree["T2PredictionLimit"], "outside": agree["Outside"]},
        "tolerance": {"rel": 1e-8, "abs": 0, "t2LimitRel": 1e-10},
    })
    # farTestRowIsFiniteAndFlagged: a row 10 times as far from the mean as
    # calibration row 1, with a reference 5 SD above its prediction. Its
    # expectation uses the port's own PLS (predict, transform).
    cases.append({
        "name": "farTestRowIsFiniteAndFlagged",
        "source": src.pin("farTestRowIsFiniteAndFlagged",
                          "far = cal.X(1, :) + 10 * (cal.X(1, :) - mean(cal.X, 1));",
                          "yFar = predict(model, far) + 5 * std(cal.Y);",
                          "h = 1/14 + (t / (Tcal.' * Tcal)) * t.';",
                          "s2 = sum(e.^2) / (14 - 2 - 1);",
                          "testCase.verifyEqual(T.StudentizedResidual(end), (yFar - predict(model, far)) / sqrt(s2 * (1 + h)), ...",
                          "testCase.verifyGreaterThan(h, 0.95);",
                          'testCase.verifyEqual(T.Archetype(end), "influential-assay-suspect");'),
        "consistency": "closed forms on the port's PLS scores and predictions",
        "model": {"kind": "pls", "components": 2, "scale": False},
        "numCalibration": n_cal, "X": X[:n_cal], "y": y[:n_cal], "confidence": 0.95,
        "expect": {"relTol": 1e-9, "leverageAbove": 0.95, "archetype": "influential-assay-suspect"},
    })
    cases.append({
        "name": "missingTestReferenceGivesNaN",
        "source": src.pin("missingTestReferenceGivesNaN",
                          "gap = SampleDiagnosticsTest.TestPositions(2);",
                          "testCase.verifyTrue(all(isnan([T.Residual(gap) T.StudentizedResidual(gap) T.CooksDistance(gap)])));",
                          "testCase.verifyEqual(T.T2(gap), full.T2(gap));"),
        "model": {"kind": "pls", "components": 2, "scale": False},
        "numCalibration": n_cal, "X": X, "y": y, "confidence": 0.95,
        # TestPositions = [2 7 11 18]: the second test row is the fixture's row 16 (1-based).
        "expect": {"gapTestRow": 1},
    })
    cases.append({
        "name": "rankDeficientPLSUsesItsStableComponentsThroughout",
        "source": src.pin("rankDeficientPLSUsesItsStableComponentsThroughout",
                          "p = numel(d.Axis); keep = [1 ceil(p/2) p];",
                          "patworks.regression.PLS(NumComponents=3)}), cal, cal.Y);",
                          "testCase.verifyEqual(double(pls.MaxStableComponents), 2);",
                          "testCase.verifyEqual(limits.StableComponents, 2);",
                          "(n-1)^2/n * betaincinv(c, A/2, (n-A-1)/2), RelTol=1e-12);",
                          "A*(n^2-1)/(n*(n-A)) * fQuantile, RelTol=1e-10);",
                          "testCase.verifyEqual(T.T2(T.Training), t2, RelTol=1e-10);",
                          "cook = e.^2 / (3 * s2) .* h ./ (1 - h).^2;",
                          "testCase.verifyEqual(T.CooksDistance(T.Training), cook, RelTol=1e-8);",
                          "testCase.verifyEqual(T.Leverage(T.Training), h, RelTol=1e-8);"),
        "consistency": "closed forms on [1 T1 T2] of the port's SNV + PLS",
        "model": {"kind": "pls", "components": 3, "scale": False},
        "prefix": [{"step": "SNV"}],
        "columns": [0, int(math.ceil(X.shape[1] / 2)) - 1, X.shape[1] - 1],
        "numCalibration": n_cal, "X": X, "y": y, "confidence": 0.95,
        "expect": {"maxStable": 2, "stable": 2, "numComponents": 3,
                   "T2CalibrationLimit": (n_cal - 1) ** 2 / n_cal * stats.beta.ppf(0.95, 1, (n_cal - 3) / 2),
                   "T2PredictionLimit": 2 * (n_cal ** 2 - 1) / (n_cal * (n_cal - 2)) * stats.f.ppf(0.95, 2, n_cal - 2),
                   "calRel": 1e-12, "predRel": 1e-10, "t2Rel": 1e-10, "cookRel": 1e-8, "leverageRel": 1e-8},
    })
    return cases


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    cook, cook_errors = cook_cases(root)
    studentized, studentized_errors = studentized_cases(root)
    ellipse, ellipse_errors = ellipse_cases(root)
    latent, latent_errors = latent_cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": ("Transcribed from the MATLAB tests named in each case's source; NaN is null. "
                 "Matrices are row lists. Component counts and score columns are 1-based as in MATLAB; "
                 "row indices in expectations are 0-based."),
        "regressionInfluence": cook,
        "regressionInfluenceErrors": cook_errors,
        "studentizedResiduals": studentized,
        "studentizedErrors": studentized_errors,
        "scoreEllipse": ellipse,
        "scoreEllipseErrors": ellipse_errors,
        "latentDiagnostics": latent,
        "latentDiagnosticsErrors": latent_errors,
        "sampleDiagnostics": sample_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/diagnostics_patworks.json"
    target.write_text(json.dumps(clean(out), separators=(",", ":")) + "\n")
    print(f"wrote {target.name}: {len(cook)} influence, {len(studentized)} studentized, {len(ellipse)} ellipse, "
          f"{len(latent)} latent and {len(out['sampleDiagnostics'])} sampleDiagnostics cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

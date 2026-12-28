#!/usr/bin/env python3
"""Copy the cases of PATworks' MATLAB tests of SplitConformalRegressor,
limitOfDetection, pairedModelComparison and bootstrapPLS / bootstrapPCA
into one JSON fixture.

    python3 -I tools/extract_uncertainty_fixtures.py /path/to/patworks

PATworks ships no JSON oracle for these tools: their expectations are
written into the MATLAB tests. This script transcribes the cases the port
can run (inputs, options, expected values, tolerances, error identifiers)
and pins each to its source: every case lists MATLAB lines that must occur
verbatim in the test file after the test's `function` line (line numbers
recorded), so an upstream change stops the script instead of leaving a
stale fixture. Expected values are the tests' own expressions evaluated
here (`25/112`, `3.3/2*sqrt((1+1/5)*4/3)`, the QR projections of the PCR
zero-plane test, ...). Row positions are 0-based in the fixture.

Sources in the PATworks repository (tests/):
  ConformalExpansionTest.m           order statistic, unbounded intervals,
                                     nested coverages, calibration labels
                                     never refit, disjoint internal split,
                                     group maxima
  CalibrationTransferDiagnosticsTest.m  limitOfDetection: MLR equations,
                                     Gaussian multiplier, unit scaling,
                                     fitted zero plane (MLR, PCR), pipeline
                                     coordinates, CV variance, MLR noise
                                     variance required, pseudounivariate
                                     test limit, multiplier and saturated
                                     fit refusals
  PairedModelComparisonTest.m        external predictions (each response on
                                     its own), missing pairs, cluster
                                     bootstrap on two units, swap symmetry,
                                     repeated, partial and embargoed splits,
                                     refusals
  NativeBootstrapTest.m              degenerate jackknife, rank-deficient
                                     replicates, whole groups, refusals,
                                     jackknife+ ranks
Not transcribed: tests whose data come from MATLAB's randn (the port has no
MATLAB randn; tools/make_uncertainty_reference.py and check_uncertainty.mjs
check the same properties on other data), the multi-response and metadata
cases (the JavaScript models have one response and no metadata), the
row order of a second experiment (CandidateSampleInfo: both runs are of one
dataset here, so B's rows are written in A's order), parallel pools, plots,
persistence and the BadPredictor validation of arbitrary estimators.

Writes crates/patworks-core/tests/fixtures/uncertainty_patworks.json, read by
crates/patworks-core/tests/uncertainty_reference.rs and
tools/check_uncertainty.mjs.
"""
import json
import math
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
        start = next((k for k, line in enumerate(self.lines) if f"function {test}(" in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        # The test's own body: up to the next function line (a test method
        # or a local function), so a line removed from this test cannot be
        # matched by the same text in a later one.
        end = next((k for k in range(start + 1, len(self.lines)) if self.lines[k].lstrip().startswith("function ")), len(self.lines))
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, end) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}

    def helper(self, *snippets):
        found = []
        for snippet in snippets:
            hits = [k for k, line in enumerate(self.lines) if snippet in line]
            if not hits:
                sys.exit(f"{self.name}: helper line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "lines": found, "matlab": list(snippets)}


def clean(value):
    if isinstance(value, float) and not math.isfinite(value):
        return None if math.isnan(value) else ("Infinity" if value > 0 else "-Infinity")
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (np.floating, np.integer)):
        return clean(value.item())
    return value


# ------------------------------------------------------------------ conformal

def conformal_cases(root):
    src = Source(root, "ConformalExpansionTest.m")
    helper = src.helper(
        "model = patworks.regression.PLS(NumComponents=1,Scale=false);",
        "t = linspace(-1,1,20).';",
        "X = [t,t.^2]; y = 2*t;",
        "tc = [-.9;-.4;.1;.5;.95]; Xcal = [tc,tc.^2];",
        "ycal = base.predict(Xcal)+[.1;.2;.4;.8;1.6];",
        "tt = [-.7;.3;.8]; Xtest = [tt,tt.^2];",
    )
    t = np.linspace(-1, 1, 20)
    data = {
        "source": helper,
        "X": np.column_stack([t, t**2]),
        "y": 2 * t,
        "Xcal": np.column_stack([[-.9, -.4, .1, .5, .95], np.array([-.9, -.4, .1, .5, .95]) ** 2]),
        # ycal = (prediction of the PLS fitted on X, y) + offsets.
        "calibrationOffsets": [.1, .2, .4, .8, 1.6],
        "Xtest": np.column_stack([[-.7, .3, .8], np.array([-.7, .3, .8]) ** 2]),
        "components": 1,
    }
    cases = [
        {
            "name": "finiteSampleOrderStatisticSetsTheInterval",
            "source": src.pin("finiteSampleOrderStatisticSetsTheInterval",
                              "wrapper = patworks.regression.SplitConformalRegressor(template(),Coverage=.8);",
                              "testCase.verifyEqual(lower,prediction-1.6,AbsTol=2e-12);",
                              "testCase.verifyEqual(upper,prediction+1.6,AbsTol=2e-12);",
                              "testCase.verifyEqual(info.QuantileRank,5);"),
            "coverage": 0.8, "expect": {"width": 1.6, "quantileRank": 5, "unbounded": False}, "absTol": 2e-12,
        },
        {
            "name": "unattainableFiniteQuantileReturnsUnboundedIntervals",
            "source": src.pin("unattainableFiniteQuantileReturnsUnboundedIntervals",
                              "fitted = patworks.regression.SplitConformalRegressor(template(),Coverage=.99);",
                              "testCase.verifyEqual(lower,-inf(size(prediction)));",
                              "testCase.verifyEqual(upper,inf(size(prediction)));",
                              "testCase.verifyTrue(info.Unbounded);"),
            "coverage": 0.99, "expect": {"width": math.inf, "unbounded": True}, "absTol": 0,
        },
        {
            "name": "coverageRequestsProduceNestedIntervals",
            "source": src.pin("coverageRequestsProduceNestedIntervals",
                              "[lowSmall,highSmall] = fitted.predictInterval(Xtest,Coverage=.5);",
                              "[lowLarge,highLarge] = fitted.predictInterval(Xtest,Coverage=.8);",
                              "testCase.verifyLessThanOrEqual(lowLarge,lowSmall);"),
            "coverages": [0.5, 0.8],
        },
        {
            "name": "calibrationLabelsNeverRefitThePointEstimator",
            "source": src.pin("calibrationLabelsNeverRefitThePointEstimator",
                              "second = wrapper.fitCalibration(X,y,Xcal,ycal+100);",
                              "testCase.verifyEqual(second.predict(Xtest),first.predict(Xtest),AbsTol=1e-12);",
                              "testCase.verifyGreaterThan(secondHigh-secondLow,firstHigh-firstLow);"),
            "coverage": 0.8, "shift": 100, "absTol": 1e-12,
        },
        {
            "name": "internalCalibrationIsDisjointAndTrainOnly",
            "source": src.pin("internalCalibrationIsDisjointAndTrainOnly",
                              "CalibrationFraction=.25,Seed=33);",
                              "testCase.verifyEmpty(intersect(fitted.TrainingIndices,fitted.CalibrationIndices));",
                              "mean(X(fitted.TrainingIndices,:),1),AbsTol=1e-12);"),
            "calibrationFraction": 0.25, "seed": 33,
            # round(.25 * 20) = 5 calibration rows.
            "expect": {"calibrationRows": 5}, "absTol": 1e-12,
        },
    ]
    gsrc = src.pin("groupCalibrationUsesIndependentGroupMaxima",
                   "t = (1:60).'/20;",
                   "X = [t,t.^2]; y = 2*t+.01*cos(t);",
                   "groups = repelem((1:12).',5);",
                   "CalibrationFraction=.25,GroupField=\"Batch\");",
                   "testCase.verifyEqual(fitted.CalibrationCount,numel(unique(groups(fitted.CalibrationIndices))));")
    tg = np.arange(1, 61) / 20
    cases.append({
        "name": "groupCalibrationUsesIndependentGroupMaxima", "source": gsrc,
        "X": np.column_stack([tg, tg**2]), "y": 2 * tg + .01 * np.cos(tg),
        "groups": np.repeat(np.arange(1, 13), 5), "calibrationFraction": 0.25, "seed": 2300,
        # round(.25 * 12) = 3 calibration groups.
        "expect": {"calibrationCount": 3, "calibrationUnit": "groups"},
    })
    return {"data": data, "cases": cases}


# ------------------------------------------------------------------ limit of detection

def lod_cases(root):
    src = Source(root, "CalibrationTransferDiagnosticsTest.m")
    data_src = src.helper("X=[(-3:3)',[1;-2;1;0;1;-2;1]];Y=5+X*[2;.5];")
    X = np.column_stack([np.arange(-3, 4), [1, -2, 1, 0, 1, -2, 1]]).astype(float)
    Y = 5 + X @ np.array([2, .5])
    cases = []
    h = X[:, 0] ** 2 / 28 + X[:, 1] ** 2 / 12
    low = 25 / 115
    high = low + np.max(h - (Y - 5) ** 2 / 115)
    expected = 3.3 * np.sqrt(4.25 * .04 * (1 + np.array([low, high]) + 1 / 7) + (np.array([low, high]) + 1 / 7) * .09)
    cases.append({
        "name": "lodMatchesIndependentMultivariateEquations",
        "source": src.pin("lodMatchesIndependentMultivariateEquations",
                          "model=patworks.regression.MLR().fit(X,Y);",
                          "SpectralVariance=.04,ResponseVariance=.09);",
                          "h=X(:,1).^2/28+X(:,2).^2/12;",
                          "low=25/115;high=low+max(h-(Y-5).^2/115);",
                          "expected=3.3*sqrt(4.25*.04*(1+[low high]+1/7)+([low high]+1/7)*.09);",
                          "testCase.verifyEqual([actual.LODMin actual.LODMax],expected,AbsTol=2e-13);",
                          "testCase.verifyEqual(actual.Sensitivity,1/sqrt(4.25),AbsTol=1e-14);",
                          "testCase.verifyEqual(actual.Leverage,h,AbsTol=2e-14);",
                          "testCase.verifyEqual(actual.LOQMax,actual.LODMax*10/3.3,AbsTol=1e-14);"),
        "data": data_src, "X": X, "y": Y, "model": "mlr",
        "options": {"spectralVariance": .04, "responseVariance": .09},
        "expect": {"lodMin": expected[0], "lodMax": expected[1], "sensitivity": 1 / math.sqrt(4.25),
                   "leverage": h, "loqMaxOverLodMax": 10 / 3.3},
        "absTol": {"lodMin": 2e-13, "lodMax": 2e-13, "sensitivity": 1e-14, "leverage": 2e-14, "loqMaxOverLodMax": 1e-14},
    })
    cases.append({
        "name": "lodUsesGaussianQuantilesWithoutStatistics",
        "source": src.pin("lodUsesGaussianQuantilesWithoutStatistics",
                          "SpectralVariance=.04,ResponseVariance=.09,Multiplier=[],Alpha=.05,Beta=.05);",
                          "testCase.verifyEqual(actual.Multiplier,3.289707253902945,AbsTol=1e-13);"),
        "data": data_src, "X": X, "y": Y, "model": "mlr",
        "options": {"spectralVariance": .04, "responseVariance": .09, "multiplier": None, "alpha": .05, "beta": .05},
        "expect": {"multiplier": 3.289707253902945}, "absTol": {"multiplier": 1e-13},
    })
    cases.append({
        "name": "lodResponseUnitsScaleSensibly",
        "source": src.pin("lodResponseUnitsScaleSensibly",
                          "r2=patworks.metrics.limitOfDetection(b,X,1000*Y,SpectralVariance=.04,ResponseVariance=90000);",
                          "testCase.verifyEqual(r2.LODMin,1000*r1.LODMin,RelTol=2e-13);",
                          "testCase.verifyEqual(r2.Sensitivity,r1.Sensitivity/1000,RelTol=2e-13);"),
        "data": data_src, "X": X, "y": Y, "model": "mlr", "scale": 1000,
        "options": {"spectralVariance": .04, "responseVariance": .09},
        "scaledOptions": {"spectralVariance": .04, "responseVariance": 90000},
        "relTol": 2e-13,
    })
    X1 = np.arange(-3, 4, dtype=float)[:, None]
    err = np.array([1, -2, 1, 0, 1, -2, 1], dtype=float)
    cases.append({
        "name": "lodUsesTheFittedZeroPlaneForAnImperfectOneDimensionalFit",
        "source": src.pin("lodUsesTheFittedZeroPlaneForAnImperfectOneDimensionalFit",
                          "X=(-3:3)';error=[1;-2;1;0;1;-2;1];Y=5+2*X+2*error;",
                          "testCase.verifyEqual(actual.H0Min,25/112,AbsTol=2e-14);",
                          "testCase.verifyEqual(actual.H0Max,25/112,AbsTol=2e-14);",
                          "testCase.verifyEqual(actual.PseudoH0,25/160,AbsTol=2e-14);"),
        "X": X1, "y": 5 + 2 * X1[:, 0] + 2 * err, "model": "mlr",
        "options": {"spectralVariance": .04, "responseVariance": .09},
        "expect": {"h0Min": 25 / 112, "h0Max": 25 / 112, "pseudoH0": 25 / 160}, "absTol": {"h0Min": 2e-14, "h0Max": 2e-14, "pseudoH0": 2e-14},
    })
    # PCR, 2 components: the zero plane from the QR basis of X (the test's
    # own independent computation, evaluated here with the PCR fit written
    # out: centred X, all components, y on the scores = least squares).
    Xp = np.column_stack([np.arange(-3, 4), [1, -2, 1, 0, 1, -2, 1]]).astype(float)
    Yp = 5 + Xp @ np.array([2, .5]) + np.array([.3, -.2, .1, .2, -.3, .1, -.2])
    Xc = Xp - Xp.mean(0)
    beta = np.linalg.lstsq(Xc, Yp - Yp.mean(), rcond=None)[0]
    prediction = Xc @ beta + Yp.mean()
    Z, _ = np.linalg.qr(Xp)
    mu = prediction.mean()
    normal = Z.T @ (prediction - mu)
    foot = -mu * normal / np.sum(normal**2)
    projected = Z - np.outer(Z @ normal + mu, normal) / np.sum(normal**2)
    cases.append({
        "name": "lodZeroPlaneAgreesWithDirectWhitenedScoreProjections",
        "source": src.pin("lodZeroPlaneAgreesWithDirectWhitenedScoreProjections",
                          "X=[(-3:3)',[1;-2;1;0;1;-2;1]];Y=5+X*[2;.5]+[.3;-.2;.1;.2;-.3;.1;-.2];",
                          "model=patworks.regression.PCR(NumComponents=2).fit(X,Y);",
                          "[Z,~]=qr(X,0);prediction=model.predict(X);mu=mean(prediction);",
                          "normal=Z'*(prediction-mu);foot=-mu*normal'/sum(normal.^2);",
                          "projected=Z-(Z*normal+mu)*normal'/sum(normal.^2);",
                          "testCase.verifyEqual(actual.H0Min,sum(foot.^2),AbsTol=3e-14);",
                          "testCase.verifyEqual(actual.H0Max,max(sum(projected.^2,2)),AbsTol=3e-14);"),
        "X": Xp, "y": Yp, "model": "pcr", "components": 2,
        "options": {"spectralVariance": .04, "responseVariance": .09},
        "expect": {"h0Min": float(np.sum(foot**2)), "h0Max": float(np.max(np.sum(projected**2, 1)))},
        "absTol": {"h0Min": 3e-14, "h0Max": 3e-14},
    })
    cases.append({
        "name": "lodPipelineUsesCalibrationEstimatorCoordinates",
        "source": src.pin("lodPipelineUsesCalibrationEstimatorCoordinates",
                          "pipeline=patworks.Pipeline({prefix,patworks.regression.PCR(NumComponents=2)}).fit(X,Y);",
                          "testCase.verifyEqual(actual.LODMax,expected.LODMax,RelTol=1e-13);"),
        "data": data_src, "X": X, "y": Y, "model": "pcr", "components": 2, "steps": [{"step": "StandardScaler"}],
        "options": {"spectralVariance": .04, "responseVariance": .09}, "relTol": 1e-13,
    })
    cases.append({
        "name": "lodUsesExplicitCvPredictions",
        "source": src.pin("lodUsesExplicitCvPredictions",
                          "[X,Y]=calibrationData();model=patworks.regression.PCR(NumComponents=1).fit(X,Y);",
                          "cv=Y+[1;-1;2;-2;1;-1;0];",
                          "testCase.verifyEqual(actual.ResponseVariance,12/7,AbsTol=1e-14);",
                          'testCase.verifyEqual(actual.ResponseVarianceSource,"cv");'),
        "data": data_src, "X": X, "y": Y, "model": "pcr", "components": 1,
        "options": {"spectralVariance": .04}, "cvOffsets": [1, -1, 2, -2, 1, -1, 0],
        "expect": {"responseVariance": 12 / 7, "responseVarianceSource": "cv"}, "absTol": {"responseVariance": 1e-14},
    })
    cases.append({
        "name": "lodMlrRequiresAnInstrumentVariance",
        "source": src.pin("lodMlrRequiresAnInstrumentVariance",
                          "'patworks:metrics:LODInstrumentVariance');"),
        "data": data_src, "X": X, "y": Y, "model": "mlr", "options": {},
        "error": "patworks:metrics:LODInstrumentVariance",
    })
    Xs = np.arange(-5, 6, dtype=float)[:, None]
    cases.append({
        "name": "pseudoDetectionUsesForwardRegressionAndSignalScaleInvariance",
        "source": src.pin("pseudoDetectionUsesForwardRegressionAndSignalScaleInvariance",
                          "X=(-5:5)';model=patworks.regression.MLR().fit(X,X);",
                          "signal=[-3;-3;0;1;5];truth=(-2:2)';",
                          "expected=3.3/2*sqrt((1+1/5)*4/3);",
                          "testCase.verifyEqual(first.TestPseudounivariateLOD,expected,AbsTol=2e-13);",
                          "testCase.verifyEqual(scaled.TestPseudounivariateLOD,expected,AbsTol=2e-13);"),
        "X": Xs, "y": Xs[:, 0], "model": "mlr",
        "options": {"spectralVariance": .04, "responseVariance": .09},
        "testX": [[-3], [-3], [0], [1], [5]], "testY": [-2, -1, 0, 1, 2], "testScales": [1, 10],
        "expect": {"testPseudounivariateLod": 3.3 / 2 * math.sqrt((1 + 1 / 5) * 4 / 3)}, "absTol": {"testPseudounivariateLod": 2e-13},
    })
    cases.append({
        "name": "negativeProbabilityMultiplierRejects",
        "source": src.pin("negativeProbabilityMultiplierRejects",
                          "SpectralVariance=.04,ResponseVariance=.09,Multiplier=[],Alpha=.9,Beta=.9), ...",
                          "'patworks:metrics:LODMultiplier');"),
        "data": data_src, "X": X, "y": Y, "model": "mlr",
        "options": {"spectralVariance": .04, "responseVariance": .09, "multiplier": None, "alpha": .9, "beta": .9},
        "error": "patworks:metrics:LODMultiplier",
    })
    Xsat = np.array([[0, 0], [1, 0], [0, 1]], dtype=float)
    cases.append({
        "name": "lodSaturatedFitNeedsExplicitResponseVariance",
        "source": src.pin("lodSaturatedFitNeedsExplicitResponseVariance",
                          "X=[0 0;1 0;0 1];Y=1+X*[2;3];model=patworks.regression.MLR().fit(X,Y);",
                          "'patworks:metrics:LODResponseVariance');"),
        "X": Xsat, "y": 1 + Xsat @ np.array([2, 3]), "model": "mlr", "options": {"spectralVariance": .01},
        "error": "patworks:metrics:LODResponseVariance",
    })
    return cases


# ------------------------------------------------------------------ paired comparison

def paired_cases(root):
    src = Source(root, "PairedModelComparisonTest.m")
    data_src = src.helper(
        "a=table([\"s1\";\"s2\";\"s3\";\"s4\"],[\"u\";\"u\";\"v\";\"w\"],[\"I\";\"I\";\"II\";\"II\"], ...",
        "zeros(4,2),[2 NaN;2 1;0 3;11 7],[1;2;1;0], ...",
        "b=a; b.Predicted=[1 1;1 -2;2 NaN;8 7];",
    )
    external = {
        "source": data_src,
        "ids": ["s1", "s2", "s3", "s4"], "specimenIds": ["u", "u", "v", "w"], "batches": ["I", "I", "II", "II"],
        "observed": [[0, 0]] * 4, "predictedA": [[2, None], [2, 1], [0, 3], [11, 7]],
        "predictedB": [[1, 1], [1, -2], [2, None], [8, 7]], "weights": [1, 2, 1, 0],
    }
    cases = []
    first = src.pin("externalDataMatchByScanAndUseBothPredictions",
                    "r = patworks.metrics.pairedModelComparison(a,b([3 4 1 2],:), ...",
                    "t.verifyEqual(s.Pairs,[3;1]);",
                    "t.verifyEqual(s.UniqueSamples,[4;4]);",
                    "t.verifyEqual(s.MissingPairs,[0;2]);",
                    "t.verifyEqual(s.ZeroWeightPairs,[1;1]);",
                    "t.verifyEqual(s.WeightSum,[4;2]);",
                    "t.verifyEqual(s.RMSE_A,[sqrt(3);1],AbsTol=1e-12);",
                    "t.verifyEqual(s.RMSE_B,[sqrt(1.75);2],AbsTol=1e-12);",
                    "t.verifyEqual(s.DeltaMAE,[-.25;1],AbsTol=1e-12);",
                    "t.verifyEqual(s.DeltaBias,[-.25;-3],AbsTol=1e-12);",
                    "t.verifyEqual(r.Coverage.OriginalRowB,[3;4;1;2]);",
                    "t.verifyEqual(r.ByBatch.Pairs,[2;1;1;0]);",
                    "t.verifyTrue(isnan(r.BySpecimen.DeltaRMSE(6)));",
                    "t.verifyEmpty(r.Intervals);",
                    "single=patworks.metrics.pairedModelComparison(a(2,:),b(2,:));",
                    "t.verifyEqual(single.Summary.DeltaMAE,[-1;1]);")
    # Each response column on its own (the JavaScript comparison scores one
    # response); B in the order 3 4 1 2. BySpecimen.DeltaRMSE(6) is
    # specimen w of response 2 (rows: u, v, w per response).
    for column, expect in enumerate([
        {"pairs": 3, "uniqueSamples": 4, "missingPairs": 0, "zeroWeightPairs": 1, "weightSum": 4,
         "rmseA": math.sqrt(3), "rmseB": math.sqrt(1.75), "deltaMAE": -.25, "deltaBias": -.25,
         "byBatchPairs": [2, 1], "singleDeltaMAE": -1},
        {"pairs": 1, "uniqueSamples": 4, "missingPairs": 2, "zeroWeightPairs": 1, "weightSum": 2,
         "rmseA": 1, "rmseB": 2, "deltaMAE": 1, "deltaBias": -3,
         "byBatchPairs": [1, 0], "bySpecimenDeltaRMSENaNAt": 2, "singleDeltaMAE": 1},
    ]):
        cases.append({"name": f"externalDataMatchByScanAndUseBothPredictions/response{column + 1}", "source": first,
                      "column": column, "orderB": [2, 3, 0, 1], "expect": {**expect, "rowB": [2, 3, 0, 1]}, "absTol": 1e-12})
    cases.append({
        "name": "completeCaseWithNoCommonValuesKeepsUndefinedRow",
        "source": src.pin("completeCaseWithNoCommonValuesKeepsUndefinedRow",
                          "b.Predicted(:,2) = NaN;",
                          "NumBootstraps=31,BootstrapUnit=\"batch\",Seed=11);",
                          "t.verifyEqual(r.Summary.Pairs(2),0);",
                          "t.verifyEqual(r.Intervals.ValidReplicates([2 4 6]),[0;0;0]);",
                          "t.verifyTrue(all(isnan(r.Intervals.Lower([2 4 6]))));"),
        "column": 1, "predictedBNaN": True, "options": {"numBootstraps": 31, "bootstrapUnit": "batch", "seed": 11},
        "expect": {"pairs": 0, "validReplicates": [0, 0, 0]},
    })
    two = src.pin("bootstrapDrawsWholeUnitsAndIsPaired",
                  "batches=[\"large\";\"large\";\"small\"];",
                  "a=table(ids,batches,zeros(3,1),[1;1;5], ...",
                  "b=a; b.Predicted=[0;0;1];",
                  "NumBootstraps=200,BootstrapUnit=\"batch\",Confidence=.9,Seed=51);",
                  "t.verifyEqual(delta.Clusters,2);",
                  "t.verifyEqual(delta.ValidReplicates,200);",
                  "t.verifyEqual(delta.Estimate,sqrt(1/3)-3,AbsTol=1e-12);",
                  "t.verifyEqual([delta.Lower delta.Upper],[-4 -1],AbsTol=1e-12);",
                  "swapped=patworks.metrics.pairedModelComparison(b([3 2 1],:),a, ...",
                  "t.verifyEqual(swapped.Intervals.Lower,-r.Intervals.Upper,AbsTol=1e-12);")
    cases.append({
        "name": "bootstrapDrawsWholeUnitsAndIsPaired", "source": two,
        "ids": ["s1", "s2", "s3"], "batches": ["large", "large", "small"], "observed": [0, 0, 0],
        "predictedA": [1, 1, 5], "predictedB": [0, 0, 1],
        "options": {"numBootstraps": 200, "bootstrapUnit": "batch", "confidence": .9, "seed": 51},
        "expect": {"clusters": 2, "validReplicates": 200, "estimate": math.sqrt(1 / 3) - 3, "lower": -4, "upper": -1},
        "absTol": 1e-12,
    })
    cases.append({
        "name": "requiresDeclaredIndependentUnits",
        "source": src.pin("requiresDeclaredIndependentUnits",
                          "t.verifyError(@()patworks.metrics.pairedModelComparison(a,b,NumBootstraps=20), ...",
                          "a.Batch(:)=\"only\"; b.Batch(:)=\"only\";",
                          "BootstrapUnit=\"batch\"),'patworks:metrics:PairBootstrap');"),
        "errors": [{"options": {"numBootstraps": 20}, "error": "patworks:metrics:PairBootstrap"},
                   {"options": {"numBootstraps": 20, "bootstrapUnit": "batch"}, "batches": ["only"] * 4,
                    "error": "patworks:metrics:PairBootstrap"}],
    })
    repeated_src = src.helper(
        "s=struct('TrainIndices',{[1;4],1},'TestIndices',{[2;3;6],3},'GapIndices',{5,4});",
        "a=fakeCV(s,6,[4;4;8;5]);",
        "tb=ta([4 6 1 2 3 5],:);",
        "sB=struct('TrainIndices',{3,[1;3]},'TestIndices',{5,[2;5;4]},'GapIndices',{1,6});",
        "b=fakeCV(sB,6,[8;7;4;3]);",
        "b.PooledTruth=[3;6;3;2];",
        "'PooledTruth',rows,'PooledPredictions',p,'Scoring',\"rmse\");",
    )
    # Rows, repeats and folds from 0. B's rows are those of A's experiment (tb's order undone).
    order_b = [3, 5, 0, 1, 2, 4]
    in_a = lambda rows: [order_b[r - 1] for r in rows]
    splits = {
        "source": repeated_src, "rows": 6, "observed": [1, 2, 3, 4, 5, 6],
        "a": {"splits": [{"trainIndices": [0, 3], "testIndices": [1, 2, 5], "gapIndices": [4]},
                         {"trainIndices": [0], "testIndices": [2], "gapIndices": [3]}], "predicted": [4, 4, 8, 5]},
        "b": {"splits": [{"trainIndices": in_a([3]), "testIndices": in_a([5]), "gapIndices": in_a([1])},
                         {"trainIndices": in_a([1, 3]), "testIndices": in_a([2, 5, 4]), "gapIndices": in_a([6])}], "predicted": [8, 7, 4, 3]},
        "expect": {
            "source": src.pin("matchingRepeatAndPartialCoveragePreservesMembership",
                              "t.verifyEqual(r.Coverage.TestAppearances,[0;1;2;0;0;1]);",
                              "t.verifyEqual(r.Appearances.OriginalRowA,[2;3;6;3]);",
                              "t.verifyEqual(r.Appearances.Split,[1;1;1;2]);",
                              "t.verifyEqual(r.Appearances.CandidateSplit,[2;2;2;1]);",
                              "t.verifyEqual(r.Appearances.PredictionB,[3;4;7;8]);",
                              "t.verifyEqual(r.Summary.Pairs,4);",
                              "t.verifyEqual(r.Summary.UniqueSamples,3);",
                              "t.verifyEqual(r.Summary.RMSE_B,sqrt((1+1+1+25)/4),AbsTol=1e-12);"),
            "testAppearances": [0, 1, 2, 0, 0, 1], "rowA": [1, 2, 5, 2], "split": [1, 1, 1, 2], "candidateSplit": [2, 2, 2, 1],
            "predictionB": [3, 4, 7, 8], "pairs": 4, "uniqueSamples": 3, "rmseB": math.sqrt(28 / 4), "absTol": 1e-12,
        },
        "conflicts": {
            "source": src.pin("retainedMembershipAndReferenceConflictsAreRejected",
                              "clash = b; clash.OuterSplits(2).TrainIndices = 1;",
                              "gap = b; gap.OuterSplits(1).GapIndices = 2;",
                              "misordered=a; misordered.PooledSampleIndices=flip(misordered.PooledSampleIndices);",
                              "'patworks:metrics:PairAlignment');"),
            "splits": [{"split": 1, "set": {"trainIndices": in_a([1])}}, {"split": 0, "set": {"gapIndices": in_a([2])}}],
            "error": "patworks:metrics:PairSplits", "misordered": "patworks:metrics:PairAlignment",
        },
        "identical": {
            "source": src.pin("explicitRepeatIDsDisambiguateIdenticalFolds",
                              "s=struct('TrainIndices',{[1;2],[1;2]},'TestIndices',{[3;4],[3;4]}, ...",
                              "'Repeat',{1,2},'Fold',{1,1});",
                              "a=fakeCV(s,4,[5;1;2;6]);",
                              "b=fakeCV(flip(s),4,[2;6;5;1]);",
                              "t.verifyEqual(r.Appearances.CandidateSplit,[2;2;1;1]);",
                              "t.verifyEqual(r.Appearances.Repeat,[1;1;2;2]);",
                              "t.verifyEqual(r.Appearances.PredictionA,r.Appearances.PredictionB);",
                              "a.Splits=rmfield(a.Splits,{'Repeat','Fold'});",
                              "t.verifyError(@()patworks.metrics.pairedModelComparison(a,a),'patworks:metrics:PairSplits');"),
            "rows": 4, "observed": [1, 2, 3, 4],
            "splits": [{"trainIndices": [0, 1], "testIndices": [2, 3], "repeat": r, "fold": 0} for r in (0, 1)],
            "a": [5, 1, 2, 6], "bFlipped": [2, 6, 5, 1],
            "expect": {"candidateSplit": [2, 2, 1, 1], "repeat": [0, 0, 1, 1]}, "error": "patworks:metrics:PairSplits",
        },
        "outOfFold": {
            "source": src.pin("currentCVAndNestedRunHaveTheSameOuterAppearances",
                              "ordinary.OutOfFoldPredictions(1)=ordinary.OutOfFoldPredictions(1)+1;",
                              "t.verifyError(@()patworks.metrics.pairedModelComparison(ordinary,nested),'patworks:metrics:PairAlignment');"),
            "error": "patworks:metrics:PairAlignment",
        },
    }
    return {"external": external, "cases": cases, "splits": splits}


# ------------------------------------------------------------------ bootstrap

def bootstrap_cases(root):
    src = Source(root, "NativeBootstrapTest.m")
    cases = []
    t = np.arange(-8, 10, dtype=float)
    cases.append({
        "name": "degenerateJackknifeAndGlobalScoresAreLabelledHonestly",
        "source": src.pin("degenerateJackknifeAndGlobalScoresAreLabelledHonestly",
                          "t=(-8:9).';X=[t zeros(size(t)) zeros(size(t))];",
                          "Method=\"bca\",KeepBootstraps=true,Seed=3,NJobs=1);",
                          "testCase.verifyTrue(all(result.Loadings.DegenerateJackknife,'all'));",
                          "testCase.verifyEqual(result.Loadings.Acceleration,zeros(3,1));",
                          "testCase.verifyEqual(result.Loadings.Lower,result.Loadings.Original,AbsTol=1e-12);",
                          "testCase.verifyEqual(result.ScoreGlobalLimits.Method,\"pooled-percentile\");"),
        "kind": "pca", "X": np.column_stack([t, 0 * t, 0 * t]), "components": 1,
        "options": {"numBootstraps": 50, "method": "bca", "keepBootstraps": True, "seed": 3},
        "expect": {"degenerateJackknife": True, "acceleration": [0, 0, 0], "lowerEqualsOriginal": True,
                   "scoreGlobalMethod": "pooled-percentile"}, "absTol": 1e-12,
    })
    cases.append({
        "name": "rankDeficientReplicatesAreRecordedAndNotRethrown",
        "source": src.pin("rankDeficientReplicatesAreRecordedAndNotRethrown",
                          "X=[zeros(4,3);ones(4,3)];groups=repelem([\"a\";\"b\"],4);",
                          "Method=\"percentile\",Resample=\"groups\",Groups=groups,Seed=3,NJobs=1);",
                          "testCase.verifyGreaterThan(result.NumFailed,0);",
                          "testCase.verifyGreaterThan(result.NumValid,0);",
                          "testCase.verifyEqual(result.NumValid+result.NumFailed,50);"),
        "kind": "pca", "X": np.vstack([np.zeros((4, 3)), np.ones((4, 3))]), "components": 1,
        "groups": ["a"] * 4 + ["b"] * 4,
        "options": {"numBootstraps": 50, "method": "percentile", "resample": "groups", "seed": 3},
        "expect": {"someFailed": True, "someValid": True, "total": 50},
    })
    cases.append({
        "name": "groupsRemainWholeAndJackknifeDeletesGroups",
        "source": src.pin("groupsRemainWholeAndJackknifeDeletesGroups",
                          "[X,~]=data();groups=repelem([\"A\";\"B\";\"C\";\"D\";\"E\";\"F\"],3);",
                          "Resample=\"groups\",Groups=groups,Method=\"bca\",Seed=7,NJobs=1);",
                          "testCase.verifyEqual(result.Jackknife.NumFits,6);",
                          "testCase.verifyEqual(result.NumGroups,6);"),
        "kind": "pca", "data": "18 x 6 spectra of tools/make_uncertainty_reference.py (MATLAB randn data not portable)",
        "components": 2, "groups": [g for g in "ABCDEF" for _ in range(3)],
        "options": {"numBootstraps": 50, "resample": "groups", "method": "bca", "seed": 7},
        "expect": {"jackknifeNumFits": 6, "numGroups": 6, "wholeGroups": True},
    })
    cases.append({
        "name": "jackknifePlusLimitsAreInfiniteWhenTheRankDoesNotExist",
        "source": src.pin("jackknifePlusLimitsAreInfiniteWhenTheRankDoesNotExist",
                          "Method=\"percentile\",Confidence=0.95,QueryX=query,Seed=21,NJobs=1);",
                          "testCase.verifyEqual(wide.QueryPrediction.Lower,-inf(3,2));",
                          "Method=\"percentile\",Confidence=0.9,QueryX=query,Seed=21,NJobs=1);",
                          "testCase.verifyTrue(all(isfinite(edge.QueryPrediction.Lower),'all'));"),
        "data": "18 and 19 rows (property of the ranks, not of the data)",
        "runs": [{"rows": 18, "confidence": .95, "finite": False}, {"rows": 18, "confidence": .9, "finite": True},
                 {"rows": 19, "confidence": .95, "finite": True}],
        "options": {"numBootstraps": 50, "method": "percentile", "seed": 21}, "components": 2,
    })
    ranks = src.pin("jackknifePlusRanksAreTheExactOrderStatistics",
                    "18 95 0 0; 19 95 1 19; 39 95 2 38; ...",
                    "8 90 0 0; 9 90 1 9; 18 90 1 18; 19 90 2 18; 29 90 3 27; 39 90 4 36; ...",
                    "4 80 1 4; 9 80 2 8; 14 80 3 12; 19 80 4 16; ...",
                    "98 99 0 0; 99 99 1 99; 199 99 2 198; ...", "399 99.75 1 399; 398 99.75 0 0];")
    cases.append({"name": "jackknifePlusRanksAreTheExactOrderStatistics", "source": ranks,
                  "table": [[18, 95, 0, 0], [19, 95, 1, 19], [39, 95, 2, 38], [8, 90, 0, 0], [9, 90, 1, 9],
                            [18, 90, 1, 18], [19, 90, 2, 18], [29, 90, 3, 27], [39, 90, 4, 36], [4, 80, 1, 4],
                            [9, 80, 2, 8], [14, 80, 3, 12], [19, 80, 4, 16], [98, 99, 0, 0], [99, 99, 1, 99],
                            [199, 99, 2, 198], [399, 99.75, 1, 399], [398, 99.75, 0, 0]]})
    cases.append({
        "name": "disabledJackknifeReportsBcFallback",
        "source": src.pin("disabledJackknifeReportsBcFallback",
                          "Method=\"bca\",Jackknife=\"off\",Seed=19,NJobs=1);",
                          "testCase.verifyEqual(result.RequestedMethod,\"bca\");",
                          "testCase.verifyEqual(result.Method,\"bc\");",
                          "testCase.verifyEqual(result.Loadings.Acceleration,zeros(size(result.Loadings.Original)));"),
        "kind": "pca", "components": 2, "options": {"numBootstraps": 50, "method": "bca", "jackknife": "off", "seed": 19},
        "expect": {"requestedMethod": "bca", "method": "bc", "jackknifeUsed": False},
    })
    refusals = src.pin("invalidResamplingAndQuantitiesReject",
                       "testCase.verifyError(@()patworks.modelSelection.bootstrapPLS(2,X,Y,Resample=\"wild\"), ...",
                       "testCase.verifyError(@()patworks.modelSelection.bootstrapPCA(2,X,Quantities=\"vip\"), ...",
                       "testCase.verifyError(@()patworks.modelSelection.bootstrapPCA(2,X,Resample=\"groups\"), ...")
    cases.append({"name": "invalidResamplingAndQuantitiesReject", "source": refusals, "errors": [
        {"kind": "pls", "options": {"resample": "wild"}, "error": "MATLAB:validators:mustBeMember", "code": "INVALID_OPTION"},
        {"kind": "pca", "options": {"quantities": "vip"}, "error": "patworks:modelSelection:Quantities"},
        {"kind": "pca", "options": {"resample": "groups"}, "error": "patworks:modelSelection:Groups"},
    ]})
    cases.append({"name": "fittedTemplatesAreRejected",
                  "source": src.pin("fittedTemplatesAreRejected", "'patworks:modelSelection:FittedTemplate');"),
                  "error": "patworks:modelSelection:FittedTemplate"})
    cases.append({"name": "classificationSubclassIsNotAContinuousPLSBootstrap",
                  "source": src.pin("classificationSubclassIsNotAContinuousPLSBootstrap",
                                    "[X,Y]=data();template=patworks.classification.PLSDA(NumComponents=2);",
                                    "NumBootstraps=50,NJobs=1),'patworks:modelSelection:Template');"),
                  "error": "patworks:modelSelection:Template"})
    return cases


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"],
                            capture_output=True, text=True).stdout.strip()
    out = {
        "_comment": "Generated by tools/extract_uncertainty_fixtures.py from PATworks' MATLAB tests; do not edit.",
        "patworksCommit": commit,
        "conformal": conformal_cases(root),
        "lod": lod_cases(root),
        "paired": paired_cases(root),
        "bootstrap": bootstrap_cases(root),
    }
    path = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/uncertainty_patworks.json"
    path.write_text(json.dumps(clean(out), indent=1) + "\n")
    print(f"wrote {path}")


if __name__ == "__main__":
    main()

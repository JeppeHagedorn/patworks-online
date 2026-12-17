#!/usr/bin/env python3
"""Copy the numeric cases of PATworks' monitoring tests into one JSON fixture.

    python3 -I tools/extract_monitoring_fixtures.py /path/to/patworks

PATworks checks its monitoring functions with hand calculations written into
the MATLAB tests and with two NumPy fixtures of its own (the Kalman filter on
fixed and on irregular steps). This script copies those two fixtures as they
are, and transcribes the cases of the tests that the port can run (inputs,
options, expected values, tolerances, error identifiers). Every case pins its
source: it lists MATLAB lines that must occur verbatim in the test (the line
numbers are recorded), so an upstream change stops the script instead of
leaving a stale fixture. Where a test computes its expectation (the
leave-one-out limits of BatchMonitorTest), the test's own expression is
evaluated here with NumPy as written (svd, mean, std, backslash).

Sources in the PATworks repository (tests/):
  BatchMonitorTest.m          BatchMonitor: shift statistics, PSI, limits,
                              held-out fits, MSC refitted per fold, fallbacks
  ResidualControlChartTest.m  EWMA and CUSUM recurrences, chunks, targets,
                              errors
  KalmanFilterTest.m          kalmanFilter and kalmanModel: hand case, NumPy
                              references, missing channels, restarts, errors
  MeasurementAlignmentTest.m  alignMeasurements: windows, lags, exposures,
                              gaps, exclusions, causal availability, errors
  fixtures/kalman_reference.json, fixtures/kalman_irregular_reference.json
                              (copied unchanged; written by PATworks'
                              make_kalman_fixture.py and
                              make_kalman_irregular_fixture.py)
Not transcribed: the GLSW, stochastic-prefix and feature-schema cases
(steps the port does not have), the false-alarm simulation (MATLAB's
mrg32k3a stream; the Rust test runs the same design on its own stream and
checks the test's bands), plotting, and datetime/duration clocks (checked
through the JavaScript API by tools/check_monitoring.mjs).

Writes crates/patworks-core/tests/fixtures/monitoring_patworks.json (NaN as
null), read by crates/patworks-core/tests/monitoring_patworks.rs and
tools/check_monitoring.mjs.
"""
import json
import math
import pathlib
import subprocess
import sys

import numpy as np

NAN = math.nan


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines)
                      if f"function {test}(" in line or f"function {test} " in line
                      or line.strip().startswith(f"function {test}")), None)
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


# ------------------------------------------------------------ BatchMonitor

def bm_data():
    rows = np.arange(1, 17, dtype=float)[:, None]
    return np.hstack([np.sin(rows), np.cos(rows), rows / 8, np.sin(2 * rows)])


def scatter_data(n=14):
    rows = np.arange(1, n + 1, dtype=float)[:, None]
    j = np.arange(1, 9, dtype=float)[None, :]
    base = np.array([1, 2, 3, 2.5, 1.5, 1, .8, .6])
    band = np.array([0, .5, 1, .5, 0, -.2, -.1, 0])
    second = np.array([.3, .1, 0, -.2, .4, .2, 0, .1])
    return ((1 + .2 * np.cos(rows)) * (base + .3 * np.sin(2.3 * rows) * band + .2 * np.cos(1.7 * rows) * second)
            + .1 * np.sin(rows) + .01 * np.sin(rows * j))


def held_out(X, A, msc=False, per_fold=True):
    """The tests' leave-one-out by hand (svd of the centred standardised rows)."""
    n = X.shape[0]
    q, t2 = np.zeros(n), np.zeros(n)
    reference = X.mean(axis=0)
    for row in range(n):
        keep = [k for k in range(n) if k != row]
        data = X
        if msc:
            if per_fold:
                reference = X[keep].mean(axis=0)
            design = np.column_stack([np.ones_like(reference), reference])
            coef = np.linalg.lstsq(design, X.T, rcond=None)[0]
            data = (X - coef[0][:, None]) / coef[1][:, None]
        train = data[keep]
        center, scale = train.mean(axis=0), train.std(axis=0, ddof=1)
        Z = (train - center) / scale
        _, S, Vt = np.linalg.svd(Z - Z.mean(axis=0), full_matrices=False)
        V = Vt[:A].T
        variance = S[:A] ** 2 / (n - 2)
        z = (data[row] - center) / scale - Z.mean(axis=0)
        t = z @ V
        q[row] = np.sum((z - t @ V.T) ** 2)
        t2[row] = np.sum(t ** 2 / variance)
    return q, t2


def batch_monitor_cases(root):
    src = Source(root, "BatchMonitorTest.m")
    data_pin = src.pin("X=data", "rows=(1:16).'; X=[sin(rows),cos(rows),rows/8,sin(2*rows)];")
    scatter_pin = src.pin("X=scatterData", "base=[1 2 3 2.5 1.5 1 .8 .6];", "band=[0 .5 1 .5 0 -.2 -.1 0];",
                          "second=[.3 .1 0 -.2 .4 .2 0 .1];",
                          "X=(1+.2*cos(rows)).*(base+.3*sin(2.3*rows).*band+.2*cos(1.7*rows).*second) ...",
                          "+.1*sin(rows)+.01*sin(rows.*j);")
    X = bm_data()
    cases = {"data": {"source": data_pin, "X": X}, "scatterData": {"source": scatter_pin, "X": scatter_data()}}
    cases["identical"] = {"source": src.pin(
        "identicalBatchesHaveZeroDistributionAndMeanShift",
        "X=data(); monitor=fit(patworks.monitoring.BatchMonitor(NumComponents=2),X);",
        "testCase.verifyEqual(actual.StandardizedMeanShift,zeros(1,4),AbsTol=1e-14);",
        "testCase.verifyEqual(actual.PSI,zeros(1,4),AbsTol=1e-14);",
        "testCase.verifyEqual(actual.Q,monitor.CalibrationQ,AbsTol=1e-12);",
        "testCase.verifyEqual(actual.T2,monitor.CalibrationT2,AbsTol=1e-12);"),
        "numComponents": 2, "shiftTol": 1e-14, "psiTol": 1e-14, "distanceTol": 1e-12}
    cases["proportions"] = {"source": src.pin(
        "identicalProportionsDoNotDriftWhenBatchSizeChanges",
        "X=[0 0;1 1];", "monitor=fit(patworks.monitoring.BatchMonitor(NumComponents=1,NumBins=10),X);",
        "actual=monitor.compare(repmat(X,100,1));",
        "testCase.verifyEqual(actual.PSI,[0 0],AbsTol=1e-14);", "testCase.verifyFalse(actual.PSIFlag);"),
        "X": [[0, 0], [1, 1]], "repeat": 100, "numComponents": 1, "numBins": 10, "tol": 1e-14}
    cases["future"] = {"source": src.pin(
        "futureBatchesCannotUpdateReferenceStatistics", "shifted=monitor.compare(X+20);",
        "testCase.verifyTrue(shifted.MeanShiftFlag);",
        "testCase.verifyEqual(actual.StandardizedMeanShift,zeros(1,4),AbsTol=1e-14);"),
        "numComponents": 2, "offset": 20, "tol": 1e-14}
    p, qv = np.array([.5, .5]), np.array([.5, 8.5]) / 9
    cases["psiTwoBins"] = {"source": src.pin(
        "psiMatchesSmoothedTwoBinCalculation", "X=(1:8).'; monitor=fit(patworks.monitoring.BatchMonitor( ...",
        "NumComponents=1,NumBins=2,PseudoCount=.5),X);", "actual=monitor.compare(100*ones(8,1));",
        "p=[.5 .5]; q=[.5 8.5]/9;", "testCase.verifyEqual(actual.PSI,sum((q-p).*log(q./p)),AbsTol=1e-12);",
        "testCase.verifyEqual(actual.BatchBinCounts{1},[0 8]);",
        "testCase.verifyEqual(monitor.ReferenceBinCounts{1},[4 4]);"),
        "X": np.arange(1, 9.0)[:, None], "new": np.full((8, 1), 100.0), "numComponents": 1, "numBins": 2,
        "pseudoCount": .5, "psi": float(np.sum((qv - p) * np.log(qv / p))), "tol": 1e-12,
        "batchBinCounts": [0, 8], "referenceBinCounts": [4, 4]}
    cases["constant"] = {"source": src.pin(
        "constantVariablesHaveExplicitUndefinedT2",
        "monitor=fit(patworks.monitoring.BatchMonitor(NumComponents=1),ones(8,2));",
        "actual=monitor.compare(11*ones(3,2));", "testCase.verifyFalse(actual.DefinedT2);",
        "testCase.verifyEqual(actual.StandardizedMeanShift,[10 10]);"),
        "X": np.ones((8, 2)), "new": np.full((3, 2), 11.0), "numComponents": 1, "shift": [10, 10]}
    cases["prefix"] = {"source": src.pin(
        "fittedPrefixPreservesSelectedPhysicalCoordinates",
        "metadata=struct('XAxis',[100 200 300 400],'XAxisUnits',\"nm\");",
        "prefix=patworks.Pipeline({patworks.preprocessing.IndexSelector(Features=[1 3]), ...",
        "patworks.preprocessing.StandardScaler(WithStd=false)});",
        "testCase.verifyEqual(actual.Axis,[100 300]);",
        "testCase.verifyEqual(monitor.Preprocessing.Steps{2}.Mean,mean(X(:,[1 3]),1),AbsTol=1e-12);"),
        "axis": [100, 200, 300, 400], "numComponents": 1,
        # 0-based Features (the port's IndexSelector), same columns 1 and 3.
        "steps": [{"step": "IndexSelector", "Features": [0, 2]}, {"step": "StandardScaler", "WithStd": False}],
        "expectedAxis": [100, 300], "tol": 1e-12}
    cases["resubstitution"] = {"source": src.pin(
        "calibrationThresholdIsStatedOrderStatistic",
        "monitor=fit(patworks.monitoring.BatchMonitor(NumComponents=1,Confidence=.75, ...",
        "LimitMethod=\"resubstitution\"),data());",
        "testCase.verifyEqual(monitor.QLimit,q(ceil(.75*numel(q))));",
        "testCase.verifyEqual(monitor.ThresholdMethod,\"empirical-calibration\");"),
        "numComponents": 1, "confidence": .75, "position": math.ceil(.75 * 16),
        "thresholdMethod": "empirical-calibration"}
    q, t2 = held_out(X, 2)
    position = math.ceil(.8 * 17)
    cases["leaveOneOut"] = {"source": src.pin(
        "crossValidatedLimitsMatchIndependentLeaveOneOut",
        "monitor=fit(patworks.monitoring.BatchMonitor(NumComponents=A,Confidence=.8),X);",
        "Z=(train-center)./scale; [~,S,V]=svd(Z-mean(Z,1),'econ');",
        "V=V(:,1:A); variance=diag(S(1:A,1:A)).^2/(n-2);",
        "z=(X(row,:)-center)./scale-mean(Z,1); t=z*V;",
        "q(row)=sum((z-t*V.').^2); t2(row)=sum(t.^2./variance.');",
        "testCase.verifyEqual(monitor.LimitQ,q,AbsTol=1e-10);",
        "q=sort(q); t2=sort(t2); position=ceil(.8*(n+1));",
        "testCase.verifyEqual(monitor.ThresholdMethod,\"empirical-crossvalidated\");"),
        "numComponents": 2, "confidence": .8, "limitQ": q, "limitT2": t2,
        "qLimit": np.sort(q)[position - 1], "t2Limit": np.sort(t2)[position - 1], "absTol": 1e-10,
        "thresholdMethod": "empirical-crossvalidated"}
    S = scatter_data()
    q, t2 = held_out(S, 2, msc=True)
    q_leak, _ = held_out(S, 2, msc=True, per_fold=False)
    cases["mscPerFold"] = {"source": src.pin(
        "crossValidatedLimitsRefitPreprocessingInEveryFold",
        "Preprocessing=patworks.preprocessing.MSC()),X);", "[q,t2]=heldOutMSC(X,A,true);",
        "testCase.verifyEqual(monitor.LimitQ,q,RelTol=1e-9,AbsTol=1e-12);",
        "testCase.verifyGreaterThan(max(abs(qLeak-monitor.LimitQ)./monitor.LimitQ),5e-4);",
        "testCase.verifyEqual(monitor.Preprocessing.ReferenceSpectrum,mean(X,1),AbsTol=1e-12);")
        | {"helper": src.pin("[q,t2]=heldOutMSC", "if perFold, reference=mean(X(keep,:),1); end",
                             "design=[ones(numel(reference),1) reference(:)];",
                             "coefficients=design\\X.';", "Y=(X-coefficients(1,:).')./coefficients(2,:).';")},
        "numComponents": 2, "confidence": .8, "limitQ": q, "limitT2": t2, "qLimit": np.sort(q)[math.ceil(.8 * 15) - 1],
        "leakQ": q_leak, "relTol": 1e-9, "absTol": 1e-12, "leakAbove": 5e-4}
    degenerate = np.column_stack([np.arange(1, 11) / 3, [1] + [0] * 9])
    cases["degenerate"] = {"source": src.pin(
        "degenerateHeldOutFitDoesNotSwitchOffT2", "X=[(1:10).'/3 [1; zeros(9,1)]];",
        "NumComponents=2,Confidence=.99),X),'patworks:monitoring:LimitFallback');",
        "testCase.verifyEqual(monitor.T2Limit,max(monitor.LimitT2(2:end)));",
        "testCase.verifyTrue(contains(monitor.ThresholdMethod,\"9 of 10\"));",
        "report=monitor.compare([0 0;100 5]);", "testCase.verifyTrue(report.T2Exceeded(2));"),
        "X": degenerate, "numComponents": 2, "confidence": .99, "new": [[0, 0], [100, 5]], "contains": "9 of 10"}
    cases["fallback"] = {"source": src.pin(
        "tooFewRowsFallBackToResubstitution", "X=[0 0;1 1;2 1];",
        "\"empirical-calibration (cross-validation fallback)\");",
        "testCase.verifyEqual(monitor.LimitQ,monitor.CalibrationQ);"),
        "X": [[0, 0], [1, 1], [2, 1]], "numComponents": 2,
        "thresholdMethod": "empirical-calibration (cross-validation fallback)"}
    cases["falseAlarms"] = {"source": src.pin(
        "crossValidatedLimitsHoldNominalFalseAlarmRate", "n=40; p=60; reps=30;",
        "loadings=randn(stream,p,3).*[3 2 1.5];", "draw=@(m) randn(stream,m,3)*loadings.'+randn(stream,m,p);",
        "testCase.verifyGreaterThan(rate(1:2),[.015 .015]);", "testCase.verifyLessThan(rate(1:2),[.08 .08]);",
        "testCase.verifyGreaterThan(rate(3),.15);", "testCase.verifyGreaterThan(rate(4),.07);"),
        "n": 40, "p": 60, "scales": [3, 2, 1.5], "future": 500, "confidence": .95, "numComponents": 3,
        "crossValidatedBand": [.015, .08], "resubstitutionQAbove": .15, "resubstitutionT2Above": .07}
    return cases


# ----------------------------------------------------- ResidualControlChart

def chart_cases(root):
    src = Source(root, "ResidualControlChartTest.m")
    return {
        "recurrences": {"source": src.pin(
            "recurrencesMatchHandCalculation",
            "chart=patworks.monitoring.ResidualControlChart(Lambda=.5,LimitMultiplier=2, ...",
            "Allowance=.5,DecisionInterval=2).fit([-1;0;1]);", "[r,next]=chart.update([1;2;-2;-2]);",
            "t.verifyEqual(r.EWMA,[.5;1.25;-.375;-1.1875]);",
            "t.verifyEqual(r.UpperLimit,2*sqrt([.25;.3125;.328125;.33203125]));",
            "t.verifyEqual(r.CUSUMPositive,[.5;2;0;0]);", "t.verifyEqual(r.CUSUMNegative,[0;0;-1.5;-3]);",
            "t.verifyEqual(r.CUSUMAlarm,[false;false;false;true]);",
            "t.verifyEqual(r.EWMAAlarm,[false;true;false;true]);", "t.verifyEqual(next.RowsSeen,4);",
            "t.verifyEqual(chart.RowsSeen,0);"),
            "options": {"lambda": .5, "limitMultiplier": 2, "allowance": .5, "decisionInterval": 2},
            "reference": [-1, 0, 1], "residuals": [1, 2, -2, -2],
            "ewma": [.5, 1.25, -.375, -1.1875],
            "upperLimit": [2 * math.sqrt(v) for v in [.25, .3125, .328125, .33203125]],
            "cusumPositive": [.5, 2, 0, 0], "cusumNegative": [0, 0, -1.5, -3],
            "cusumAlarm": [False, False, False, True], "ewmaAlarm": [False, True, False, True], "rowsSeen": 4},
        "chunks": {"source": src.pin(
            "chunksAndMissingResponsesHaveIndependentClocks",
            "chart=patworks.monitoring.ResidualControlChart().fit([-1 9;0 10;1 11]);",
            "x=[0 NaN;1 11;NaN 12;2 10];", "t.verifyEqual(tail.Row,[3;4]);",
            "t.verifyEqual(tail.EWMA,full.EWMA(3:4,:));", "t.verifyEqual(continued.ValidCount,[3 3]);",
            "t.verifyEqual(tail.ValidCount(1,:),[2 2]);", "t.verifyFalse(tail.CUSUMAlarm(1,1));"),
            "reference": [[-1, 9], [0, 10], [1, 11]], "residuals": [[0, NAN], [1, 11], [NAN, 12], [2, 10]],
            "split": 2, "tailRows0Based": [2, 3], "validCount": [3, 3], "tailFirstValidCount": [2, 2]},
        "target": {"source": src.pin(
            "targetingZeroExposesBias", "base=[1;2;3];",
            "template=patworks.monitoring.ResidualControlChart(Lambda=1,LimitMultiplier=1);",
            "r=template.fit(base,Target=0).update(2);", "t.verifyEqual(r.EWMA,2);", "t.verifyTrue(r.EWMAAlarm);",
            "t.verifyFalse(template.fit(base).update(2).EWMAAlarm);"),
            "options": {"lambda": 1, "limitMultiplier": 1}, "reference": [1, 2, 3], "residual": 2, "ewma": 2,
            "alarmWithTarget": True, "alarmWithoutTarget": False},
        "errors": {"source": src.pin(
            "invalidBaselinesAndInputsFail",
            "t.verifyError(@()template.fit(ones(5,1)),'patworks:monitoring:ReferenceScale');",
            "t.verifyError(@()template.fit([NaN;repmat(.1,30,1)]),'patworks:monitoring:ReferenceScale');",
            "t.verifyError(@()template.fit([NaN;2]),'patworks:monitoring:ReferenceScale');",
            "t.verifyError(@()template.update(1),'patworks:monitoring:UnfittedChart');",
            "t.verifyError(@()chart.update([1 2]),'patworks:monitoring:ChartWidth');",
            "t.verifyError(@()chart.update(Inf),'patworks:monitoring:Residuals');"),
            "fit": [{"reference": [1] * 5, "id": "patworks:monitoring:ReferenceScale"},
                    {"reference": [NAN] + [.1] * 30, "id": "patworks:monitoring:ReferenceScale"},
                    {"reference": [NAN, 2], "id": "patworks:monitoring:ReferenceScale"}],
            "unfitted": "patworks:monitoring:UnfittedChart",
            "chartReference": [0, 1],
            "update": [{"residuals": [[1, 2]], "id": "patworks:monitoring:ChartWidth"},
                       {"residuals": [["Infinity"]], "id": "patworks:monitoring:Residuals"}]},
    }


# ------------------------------------------------------------------ Kalman

def kalman_cases(root):
    src = Source(root, "KalmanFilterTest.m")
    fixtures = root / "tests" / "fixtures"
    out = {
        "reference": json.loads((fixtures / "kalman_reference.json").read_text()),
        "irregular": json.loads((fixtures / "kalman_irregular_reference.json").read_text()),
    }
    out["scalar"] = {"source": src.pin(
        "scalarHandCalculation", "r = patworks.monitoring.kalmanFilter([4; NaN], 1, 1, 1, 2, 0, 1);",
        "t.verifyEqual(r.PriorState, [0; 2], AbsTol=1e-15);", "t.verifyEqual(squeeze(r.Gain), [0.5; 0], AbsTol=1e-15);",
        "t.verifyEqual(squeeze(r.Covariance), [1; 2], AbsTol=1e-15);"),
        "Z": [[4], [NAN]], "F": 1, "H": 1, "Q": 1, "R": 2, "x0": 0, "P0": 1, "tol": 1e-15,
        "priorState": [0, 2], "priorCovariance": [2, 2], "innovation": [4, NAN], "innovationCovariance": [4, NAN],
        "gain": [.5, 0], "state": [2, 2], "covariance": [1, 2], "updated": [True, False],
        "finalState": 2, "finalCovariance": 2}
    out["fixedReference"] = {"source": src.pin(
        "constantVelocityMatchesNumPyReference",
        "t.verifyEqual(r.PriorState, ref.PriorState, AbsTol=1e-10, RelTol=1e-12);",
        "t.verifyEqual(r.PriorCovariance, reshape(ref.PriorCovariance.', n, n, T), ...",
        "AbsTol=1e-12, RelTol=1e-10);", "t.verifyEqual(find(~r.Updated).', [5 18 19]);",
        "t.verifyEqual(r.FinalState.State, [40.528109408534; 2.049012299484], AbsTol=1e-9);"),
        "stateTol": [1e-10, 1e-12], "covarianceTol": [1e-12, 1e-10], "notUpdated0Based": [4, 17, 18],
        "pinnedFinal": [40.528109408534, 2.049012299484], "pinnedTol": 1e-9}
    out["partial"] = {"source": src.pin(
        "partiallyMissingRowUsesObservedChannelsOnly", "F = [1 1; 0 1];", "H = [1 0; 1 2];",
        "Q = 0.05 * [1/3 1/2; 1/2 1];", "R = [0.5 0.1; 0.1 0.8];", "x0 = [0; 1];", "P0 = diag([4 1]);",
        "both = patworks.monitoring.kalmanFilter([1.7 NaN], F, H, Q, R, x0, P0);",
        "other = patworks.monitoring.kalmanFilter([NaN 3.2], F, H, Q, R, x0, P0);",
        "t.verifyEqual(both.State, one.State, AbsTol=1e-14);"),
        "F": [[1, 1], [0, 1]], "H": [[1, 0], [1, 2]], "Q": (0.05 * np.array([[1 / 3, 1 / 2], [1 / 2, 1]])),
        "R": [[.5, .1], [.1, .8]], "x0": [0, 1], "P0": [[4, 0], [0, 1]], "first": 1.7, "second": 3.2, "tol": 1e-14}
    out["empty"] = {"source": src.pin(
        "emptyObservationsReturnTheInitialState",
        "r = patworks.monitoring.kalmanFilter(zeros(0, 2), [1 1; 0 1], eye(2), ...",
        "0.1 * eye(2), eye(2), [1 2], [2 0.5; 0.5 1]);", "t.verifyEqual(r.FinalState.State, [1; 2]);"),
        "F": [[1, 1], [0, 1]], "H": [[1, 0], [0, 1]], "Q": [[.1, 0], [0, .1]], "R": [[1, 0], [0, 1]],
        "x0": [1, 2], "P0": [[2, .5], [.5, 1]]}
    out["longRun"] = {"source": src.pin(
        "longRunStaysSymmetricPositiveSemidefinite", "F = [0.999 0.05 0; 0 0.98 0.1; 0 0 0.9];",
        "H = [1 0 0; 0 1 1];", "Q = diag([1e-8 1e-4 1e-2]);", "R = [1e-6 0; 0 4];",
        "Z = [sin(k / 50), cos(k / 7)] + [1e-3 * sin(3.1 * k), 2 * sin(1.7 * k)];",
        "Z(mod(k, 37) == 0, :) = NaN;", "Z(mod(k, 11) == 0, 2) = NaN;",
        "r = patworks.monitoring.kalmanFilter(Z, F, H, Q, R, zeros(3, 1), 10 * eye(3));",
        "t.verifyGreaterThanOrEqual(worst, -1e-12);",
        "t.verifyEqual(r.Covariance(:, :, T), r.Covariance(:, :, T - 37 * 11), ...", "RelTol=1e-6, AbsTol=1e-12);"),
        "T": 5000, "F": [[.999, .05, 0], [0, .98, .1], [0, 0, .9]], "H": [[1, 0, 0], [0, 1, 1]],
        "Q": [[1e-8, 0, 0], [0, 1e-4, 0], [0, 0, 1e-2]], "R": [[1e-6, 0], [0, 4]], "P0scale": 10,
        "worstAbove": -1e-12, "settleRelTol": 1e-6, "settleAbsTol": 1e-12, "period": 37 * 11}
    out["tolerance"] = {"source": src.pin(
        "covarianceWithinToleranceIsSymmetrised", "P0 = [2 0.5; 0.5 + 1e-14 1];",
        "zeros(2), 1, [0 0], P0, Tolerance=1e-16), 'patworks:monitoring:KalmanCovariance');"),
        "P0": [[2, .5], [.5 + 1e-14, 1]], "F": [[1, 0], [0, 1]], "H": [[1, 0]], "Q": [[0, 0], [0, 0]], "R": 1,
        "x0": [0, 0], "strict": 1e-16, "id": "patworks:monitoring:KalmanCovariance"}
    dim = "patworks:monitoring:KalmanDimensions"
    e2 = [[1, 0], [0, 1]]
    out["dimensions"] = {"source": src.pin(
        "dimensionErrors",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], eye(2), 1, [0 0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, [1 0], [1 0], eye(2), 1, [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0 0], eye(2), 1, [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), zeros(0, 2), eye(2), 1, [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], eye(3), 1, [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], eye(2), eye(2), [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], eye(2), 1, [0 0], 1), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter([1 2], eye(2), [1 0], eye(2), 1, [0 0], eye(2)), id);"),
        "id": dim, "cases": [
            {"Z": [[1], [2]], "F": e2, "H": [[1, 0]], "Q": e2, "R": [[1]], "x0": [0, 0, 0], "P0": e2},
            {"Z": [[1], [2]], "F": [[1, 0]], "H": [[1, 0]], "Q": e2, "R": [[1]], "x0": [0, 0], "P0": e2},
            {"Z": [[1], [2]], "F": e2, "H": [[1, 0, 0]], "Q": e2, "R": [[1]], "x0": [0, 0], "P0": e2},
            {"Z": [[1], [2]], "F": e2, "H": {"rows": 0, "cols": 2}, "Q": e2, "R": [[1]], "x0": [0, 0], "P0": e2},
            {"Z": [[1], [2]], "F": e2, "H": [[1, 0]], "Q": np.eye(3), "R": [[1]], "x0": [0, 0], "P0": e2},
            {"Z": [[1], [2]], "F": e2, "H": [[1, 0]], "Q": e2, "R": e2, "x0": [0, 0], "P0": e2},
            {"Z": [[1], [2]], "F": e2, "H": [[1, 0]], "Q": e2, "R": [[1]], "x0": [0, 0], "P0": [[1]]},
            {"Z": [[1, 2]], "F": e2, "H": [[1, 0]], "Q": e2, "R": [[1]], "x0": [0, 0], "P0": e2}]}
    cov = "patworks:monitoring:KalmanCovariance"
    out["covariances"] = {"source": src.pin(
        "covarianceErrors",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], [1 0.5; 0 1], 1, [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], [1 2; 2 1], 1, [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], eye(2), -1, [0 0], eye(2)), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, eye(2), [1 0], eye(2), 1, [0 0], diag([1 -1e-3])), id);"),
        "id": cov, "cases": [
            {"Q": [[1, .5], [0, 1]], "R": [[1]], "P0": e2}, {"Q": [[1, 2], [2, 1]], "R": [[1]], "P0": e2},
            {"Q": e2, "R": [[-1]], "P0": e2}, {"Q": e2, "R": [[1]], "P0": [[1, 0], [0, -1e-3]]}]}
    out["inputs"] = {"source": src.pin(
        "observationAndInputErrors",
        "t.verifyError(@() patworks.monitoring.kalmanFilter([1; Inf], 1, 1, 1, 1, 0, 1), ...",
        "'patworks:monitoring:KalmanObservations');",
        "t.verifyError(@() patworks.monitoring.kalmanFilter([1; 2], NaN, 1, 1, 1, 0, 1), ...",
        "'MATLAB:validators:mustBeFinite');", "Tolerance=0), 'MATLAB:validators:mustBePositive');"),
        "observations": "patworks:monitoring:KalmanObservations", "finite": "MATLAB:validators:mustBeFinite",
        "positive": "MATLAB:validators:mustBePositive"}
    out["singular"] = {"source": src.pin(
        "singularInnovationCovarianceIsAnError",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(1, 1, 1, 0, 0, 0, 0), id);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter([1 1], 1, [1; 1], 1, ...", "zeros(2), 0, 1), id);",
        "r = patworks.monitoring.kalmanFilter([1 NaN], 1, [1; 1], 1, zeros(2), 0, 1);",
        "t.verifyEqual(r.State, 1, AbsTol=1e-15);"),
        "id": "patworks:monitoring:KalmanSingularInnovation", "tol": 1e-15}
    out["overflow"] = {"source": src.pin(
        "overflowIsAnError", "t.verifyError(@() patworks.monitoring.kalmanFilter(NaN(3, 1), 1e200, 1, 1, 1, 1, 1), ...",
        "'patworks:monitoring:KalmanNonFinite');"), "F": 1e200, "id": "patworks:monitoring:KalmanNonFinite"}
    out["randomWalk"] = {"source": src.pin(
        "randomWalkOnIrregularTimesMatchesNumPyReference", "t.verifyEqual(find(~r.Updated).', 7);",
        "t.verifyEqual(r.PriorCovariance(11) - r.Covariance(10), 6 * ref.q, RelTol=1e-12);",
        "t.verifyEqual(r.FinalState.State, 1.578512117369249, RelTol=1e-12);",
        "t.verifyEqual(r.FinalState.Covariance, 0.029108283346346464, RelTol=1e-12);",
        "t.verifyEqual(r.FinalState.Time, 23.25);")
        | {"tolerances": src.pin("verifyMatchesReference", "tol = {'AbsTol', 1e-14, 'RelTol', 1e-12};")},
        "notUpdated0Based": [6], "gapRow0Based": 10, "gapRelTol": 1e-12, "finalState": [1.578512117369249],
        "finalCovariance": [0.029108283346346464], "finalTime": 23.25, "relTol": 1e-12, "absTol": 1e-14}
    out["constantVelocity"] = {"source": src.pin(
        "constantVelocityOnIrregularTimesMatchesNumPyReference", "t.verifyEqual(find(~r.Updated).', 6);",
        "t.verifyEqual(r.FinalState.State, [29.490755769701426; 1.8968676066573802], RelTol=1e-12);",
        "t.verifyEqual(r.FinalState.Covariance, [0.09186513374933057 0.02022237485995039; ...",
        "0.020222374859950393 0.045609484429518274], RelTol=1e-12);", "t.verifyEqual(r.FinalState.Time, 19.5);"),
        "notUpdated0Based": [5], "finalState": [29.490755769701426, 1.8968676066573802],
        "finalCovariance": [0.09186513374933057, 0.02022237485995039, 0.020222374859950393, 0.045609484429518274],
        "finalTime": 19.5, "relTol": 1e-12, "absTol": 1e-14}
    out["equallySpaced"] = {"source": src.pin(
        "equallySpacedTimesEqualConstantMatrices", "Q = 0.05 * [1/3 1/2; 1/2 1];",
        "[Ft, Qt] = patworks.monitoring.kalmanModel(\"constantVelocity\", 0.05);",
        "z = sin((1:30).' / 3);", "z(12:14) = NaN;",
        "[Fr, Qr] = patworks.monitoring.kalmanModel(\"randomWalk\", 0.02);",
        "walk = patworks.monitoring.kalmanFilter(z, Fr, 1, Qr, 0.1, 0, 5, ...",
        "Times=(1:30).' + 100, InitialTime=100);"),
        "q": .05, "walkQ": .02, "walkR": .1, "walkX0": 0, "walkP0": 5}
    out["model"] = {"source": src.pin(
        "kalmanModelMatchesClosedForms", "t.verifyEqual(F(0.5), [1 0.5; 0 1]);",
        "t.verifyEqual(Q(0.5), [0.0125 0.0375; 0.0375 0.15], RelTol=1e-15);",
        "t.verifyEqual(F(b) * Q(a) * F(b).' + Q(b), Q(a + b), RelTol=1e-14);", "t.verifyEqual(Q(0.5), 0.15);",
        "t.verifyEqual(Q(a) + Q(b), Q(a + b), RelTol=1e-15);",
        "'MATLAB:validators:mustBeMember');", "'MATLAB:validators:mustBeNonnegative');"),
        "q": .3, "dt": .5, "F": [[1, .5], [0, 1]], "Q": [[.0125, .0375], [.0375, .15]], "a": .75, "b": 1.25,
        "walkQ": .15}
    times = "patworks:monitoring:KalmanTimes"
    order = "patworks:monitoring:KalmanTimeOrder"
    initial = "patworks:monitoring:KalmanInitialTime"
    out["timeErrors"] = {"source": src.pin(
        "timeErrors", "t.verifyError(@() filterAt([1; 2; 2], 'InitialTime', 0), order);",
        "t.verifyError(@() filterAt([1; 3; 2], 'InitialTime', 0), order);",
        "t.verifyError(@() filterAt([1; 2; 3], 'InitialTime', 1), order);",
        "t.verifyError(@() filterAt([1; NaN; 3], 'InitialTime', 0), timesId);",
        "t.verifyError(@() filterAt([1; 2; Inf], 'InitialTime', 0), timesId);",
        "t.verifyError(@() filterAt([1; 2; 3], 'InitialTime', NaN), timesId);",
        "t.verifyError(@() filterAt([1; 2], 'InitialTime', 0), timesId);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, F, 1, Q, 1, 0, 1), timesId);",
        "t.verifyError(@() patworks.monitoring.kalmanFilter(Z, 1, 1, Q, 1, 0, 1), timesId);",
        "'Times', [1; 2; 3], 'InitialTime', 0), timesId);", "t.verifyError(@() filterAt([1; 2; 3]), initial);",
        "'InitialTime', 0), initial);"),
        "q": .1, "Z": [1, 2, 3], "cases": [
            {"times": [1, 2, 2], "initialTime": 0, "id": order}, {"times": [1, 3, 2], "initialTime": 0, "id": order},
            {"times": [1, 2, 3], "initialTime": 1, "id": order}, {"times": [1, NAN, 3], "initialTime": 0, "id": times},
            {"times": [1, 2, "Infinity"], "initialTime": 0, "id": times},
            {"times": [1, 2, 3], "initialTime": NAN, "id": times}, {"times": [1, 2], "initialTime": 0, "id": times},
            {"model": "handlesWithoutTimes", "id": times}, {"model": "handleQWithoutTimes", "id": times},
            {"model": "constantWithTimes", "times": [1, 2, 3], "initialTime": 0, "id": times},
            {"times": [1, 2, 3], "id": initial},
            {"model": "constantWithInitialTime", "initialTime": 0, "id": initial}]}
    out["modelErrors"] = {"source": src.pin(
        "modelFunctionErrors", "times = [0.5; 1; 4];",
        "t.verifyError(@() filterWith(@(dt) [1 dt], 0.1), model);",
        "t.verifyError(@() filterWith(1, @(dt) [dt 0; 0 dt]), model);",
        "t.verifyError(@() filterWith(1, @(dt) NaN * dt), model);",
        "t.verifyError(@() filterWith(1, @(dt) 2 - dt), 'patworks:monitoring:KalmanCovariance');",
        "t.verifyEqual(r.PriorCovariance(:), [2.5; 2.5 / 3.5 + 1.5], RelTol=1e-14);",
        "@(dt) [dt 1; 0 dt], 1, [0 0], eye(2), 'Times', times, 'InitialTime', 0), ..."),
        "times": [.5, 1, 4], "priorCovariance": [2.5, 2.5 / 3.5 + 1.5], "relTol": 1e-14,
        "model": "patworks:monitoring:KalmanModel", "covariance": cov}
    return out


# ------------------------------------------------------- alignMeasurements

def point_scans(run, times, prefix):
    """pointScans: ScanID = prefix + string(time) (MATLAB's shortest form)."""
    def text(t):
        return str(int(t)) if float(t).is_integer() else repr(float(t))
    return {"run": [run] * len(times), "id": [prefix + text(t) for t in times], "time": [float(t) for t in times]}


def cat_scans(*parts):
    out = {}
    for part in parts:
        for key, value in part.items():
            out.setdefault(key, []).extend(value)
    return out


def alignment_cases(root):
    src = Source(root, "MeasurementAlignmentTest.m")
    helper = src.pin("s = pointScans", "s = table(repmat(string(run), n, 1), prefix + string(times), times, ...")
    out = {"helper": helper}
    out["impulse"] = {"source": src.pin(
        "impulseWithKnownLagAndBoundaryTies", "s = pointScans(\"r\", (0:200).', \"s\");",
        "x = double(s.ScanTime == 65);", "a = sampleTable(\"r\", [\"at95\"; \"at100\"; \"at105\"], [95; 100; 105]);",
        "R = patworks.monitoring.alignMeasurements(s, a, 10, Lag=35, Values=x);",
        "t.verifyEqual(m.CorrectedTime, [60; 65; 70]);", "t.verifyEqual(m.WindowStart, [55; 60; 65]);",
        "t.verifyEqual(m.WindowEnd, [65; 70; 75]);", "t.verifyEqual(m.NumScans, [10; 10; 10]);",
        "t.verifyEqual(R.Averaged, [0; 0.1; 0.1], \"impulse weight 1/10\", AbsTol=1e-15);",
        "t.verifyEqual(at100.ScanID, \"s\" + string((60:69).'));", "t.verifyEqual(at100.Weight, repmat(0.1, 10, 1));",
        "t.verifyEqual(full(sum(R.Weights, 2)), ones(3, 1), \"weights sum to 1\", AbsTol=1e-14);",
        "times = (60:130).';", "t.verifyEqual(times(R.Averaged > 0), (96:105).');"),
        "scans": point_scans("r", range(0, 201), "s"), "values": [[1.0 if t == 65 else 0.0] for t in range(201)],
        "samples": {"run": ["r"] * 3, "id": ["at95", "at100", "at105"], "time": [95, 100, 105]},
        "window": 10, "lag": 35, "correctedTime": [60, 65, 70], "windowStart": [55, 60, 65],
        "windowEnd": [65, 70, 75], "numScans": [10, 10, 10], "averaged": [0, .1, .1], "averagedTol": 1e-15,
        "at100": [f"s{t}" for t in range(60, 70)], "at100Weight": .1, "sumTol": 1e-14,
        "sweep": list(range(60, 131)), "sweepPositive": list(range(96, 106))}
    times = [0, 0.7, 1.9, 2, 3.6, 4.1, 6.4, 7, 9.95, 10, 12]
    out["irregular"] = {"source": src.pin(
        "irregularTimestampsAndClockTypesAgree", "times = [0 0.7 1.9 2 3.6 4.1 6.4 7 9.95 10 12].';",
        "R = patworks.monitoring.alignMeasurements(s, a, 4, Values=times);",
        "first = [\"s2\"; \"s3.6\"; \"s4.1\"];", "second = [\"s6.4\"; \"s7\"; \"s9.95\"];",
        "t.verifyEqual(R.Averaged, [9.7; 23.35] / 3, \"mean of scan times\", AbsTol=1e-12);",
        "minutes(4), Lag=minutes(1), TimeUnit=\"minutes\");", "t.verifyEqual(M.Settings.Lag, 1);"),
        "scans": point_scans("r", times, "s"), "values": [[t] for t in times],
        "samples": {"run": ["r", "r"], "id": ["a", "b"], "time": [4, 8]}, "window": 4,
        "first": ["s2", "s3.6", "s4.1"], "second": ["s6.4", "s7", "s9.95"], "averaged": [9.7 / 3, 23.35 / 3],
        "tol": 1e-12, "minutesSamples": [5, 9], "minutesLag": 1}
    r3 = {"run": ["r"] * 3, "id": ["x", "y", "z"]}
    out["clockErrors"] = {"source": src.pin(
        "reversedClockAndDuplicatedTimestampsAreNamedErrors", "dup = table([\"r\"; \"r\"; \"r\"], [\"x\"; \"y\"; \"z\"], [0; 5; 5], ...",
        "'patworks:monitoring:AlignDuplicateTime');", "twoRuns = table([\"r\"; \"q\"], [\"x\"; \"y\"], [5; 5], ...",
        "t.verifyEqual(R.Audit.ScanID, \"x\");",
        "reversed = table([\"r\"; \"r\"; \"r\"], [\"x\"; \"y\"; \"z\"], [0; 10; 5], [1; 2; 3], ...",
        "'patworks:monitoring:AlignReversedClock');", "t.verifyEqual(R.Audit.ScanID, \"z\");",
        "gap = table([\"r\"; \"r\"], [\"x\"; \"y\"], [0; NaN], 'VariableNames', {'RunID', 'ScanID', 'ScanTime'});",
        "sameID = table([\"r\"; \"r\"], [\"x\"; \"x\"], [0; 1], 'VariableNames', {'RunID', 'ScanID', 'ScanTime'});",
        "backwards.ExposureStart = [5; 4];", "backwards.ExposureEnd = [5; 5];"),
        "window": 2, "sample": {"run": ["r"], "id": ["a"], "time": [3]},
        "duplicate": dict(r3, time=[0, 5, 5]), "twoRuns": {"run": ["r", "q"], "id": ["x", "y"], "time": [5, 5]},
        "reversed": dict(r3, time=[0, 10, 5], sequence=[1, 2, 3]), "sample5": {"run": ["r"], "id": ["a"], "time": [5]},
        "gap": {"run": ["r", "r"], "id": ["x", "y"], "time": [0, NAN]},
        "sameId": {"run": ["r", "r"], "id": ["x", "x"], "time": [0, 1]},
        "backwards": {"run": ["r", "q"], "id": ["x", "y"], "time": [5, 5], "start": [5, 4], "end": [5, 5]}}
    out["exposures"] = {"source": src.pin(
        "unequalExposuresGiveOverlapWeights", "[52; 59; 62; 65; 72], [60; 61; 63; 72; 80], ...",
        "v = [10; 20; 30; 40; 50];", "t.verifyEqual(O.Audit.ScanID, [\"e1\"; \"e2\"; \"e3\"]);",
        "t.verifyEqual(O.Audit.Overlap, [1; 1; 5]);",
        "t.verifyEqual(O.Audit.Weight, [1; 1; 5] / 7, \"overlap weights\", AbsTol=1e-15);",
        "t.verifyEqual(O.Matched.Coverage, 0.7, \"(1+1+5)/10\", AbsTol=1e-15);",
        "t.verifyEqual(O.Averaged, 250 / 7, \"(20+30+5*40)/7\", AbsTol=1e-12);",
        "t.verifyEqual(M.Averaged, 30, \"(20+30+40)/3\", AbsTol=1e-12);",
        "t.verifyEqual(F.Matched.Reason, \"coverage below MinCoverage\");"),
        "scans": {"run": ["r"] * 5, "id": ["e0", "e1", "e2", "e3", "e4"], "time": [60, 61, 63, 72, 80],
                  "start": [52, 59, 62, 65, 72], "end": [60, 61, 63, 72, 80]},
        "values": [[10], [20], [30], [40], [50]], "samples": {"run": ["r"], "id": ["a"], "time": [100]},
        "window": 10, "lag": 35, "ids": ["e1", "e2", "e3"], "overlap": [1, 1, 5], "overlapWeight": [1 / 7, 1 / 7, 5 / 7],
        "weightTol": 1e-15, "coverage": .7, "coverageTol": 1e-15, "overlapAveraged": 250 / 7, "meanAveraged": 30,
        "averagedTol": 1e-12, "minCoverage": .8, "reason": "coverage below MinCoverage"}
    gap_times = list(range(0, 21)) + list(range(50, 71))
    scans = point_scans("r", gap_times, "s")
    scans["excluded"] = [t == 58 for t in gap_times]
    out["gaps"] = {"source": src.pin(
        "gapsExclusionsAndUnmatchedSamplesHaveReasons", "times = [(0:20).'; (50:70).'];",
        "s.Excluded = s.ScanTime == 58;", "[35; 25; -10; 100; 3; 60; NaN; 10]);",
        "R = patworks.monitoring.alignMeasurements(s, a, 10, MinScans=3);",
        "t.verifyEqual(m.NumScans, [0; 1; 0; 0; 8; 9; 0; 0]);",
        "t.verifyEqual(ok.Weight(ok.Included), repmat(1/9, 9, 1), \"1/9 each\", AbsTol=1e-15);",
        "t.verifyEqual(gap.Note, \"no scans in window (gap)\");"),
        "scans": scans,
        "samples": {"run": ["r"] * 7 + ["q"], "id": ["gap", "thin", "before", "after", "edge", "ok", "nan", "elsewhere"],
                    "time": [35, 25, -10, 100, 3, 60, NAN, 10]},
        "window": 10, "minScans": 3,
        "status": ["unmatched", "inadequate support", "unmatched", "unmatched", "inadequate support", "matched",
                   "unmatched", "unmatched"],
        "reason": ["no scans in window (gap)", "fewer scans than MinScans", "window before the run's scans",
                   "window after the run's scans", "window extends beyond the run's scans", "",
                   "missing sample time", "run has no scans"],
        "numScans": [0, 1, 0, 0, 8, 9, 0, 0], "adequate": [False] * 5 + [True, False, False],
        "okAudit": 10, "okExcluded": "s58", "okWeight": 1 / 9, "weightTol": 1e-15}
    out["causal"] = {"source": src.pin(
        "unavailableReferencesStayOutOfEarlierPredictions", "s = pointScans(\"r\", (0:10:300).', \"s\");",
        "a = sampleTable(\"r\", [\"a1\"; \"a2\"; \"a3\"; \"a4\"], [100; 150; 160; 200]);",
        "a.AvailableTime = [180; NaN; 170; 200];", "a.Value = [1; 2; 3; 4];",
        "when = table(repmat(\"r\", 5, 1), [120; 180; 181; 200; 201], 'VariableNames', {'RunID', 'Time'});",
        "t.verifyEqual(R.Matched.UsableFrom, [180; NaN; NaN; 200]);",
        "t.verifyEqual(v.NumAvailable, [0; 0; 1; 1; 2]);", "t.verifyEqual(v.NumPending, [1; 2; 1; 2; 1]);",
        "t.verifyEqual(v.LatestValue, [NaN; NaN; 1; 1; 4]);", "far = sampleTable(\"r\", \"a5\", -100);",
        "t.verifyEqual(height(D.Availability), 31);", "B = patworks.monitoring.alignMeasurements(s, b, 20, Lag=-30, Causal=true);",
        "t.verifyEqual(B.Matched.UsableFrom, 130);"),
        "scans": point_scans("r", range(0, 301, 10), "s"),
        "samples": {"run": ["r"] * 4, "id": ["a1", "a2", "a3", "a4"], "time": [100, 150, 160, 200],
                    "available": [180, NAN, 170, 200], "role": ["calibration", "calibration", "evaluation", "calibration"],
                    "value": [1, 2, 3, 4]},
        "far": {"run": "r", "id": "a5", "time": -100, "available": -90, "role": "calibration", "value": 5},
        "window": 20, "when": [120, 180, 181, 200, 201], "usableFrom": [180, NAN, NAN, 200],
        "updateStatus": ["usable", "unknown availability", "evaluation only", "usable"],
        "numAvailable": [0, 0, 1, 1, 2], "available": [[], [], ["a1"], ["a1"], ["a1", "a4"]],
        "pending": [["a1"], ["a1", "a2"], ["a2"], ["a2", "a4"], ["a2"]], "numPending": [1, 2, 1, 2, 1],
        "latest": [None, None, "a1", "a1", "a4"], "latestValue": [NAN, NAN, 1, 1, 4],
        "everyScanRows": 31, "firstScans": ["s0", "s10"], "at180": 0, "at190": 1,
        "downstream": {"sample": {"run": ["r"], "id": ["b1"], "time": [100], "available": [105]}, "lag": -30,
                       "correctedTime": 130, "usableFrom": 130, "at130": 0, "at140": 1}}
    out["future"] = {"source": src.pin(
        "changingFutureAssaysLeavesEarlierCausalOutputsUnchanged", "s = pointScans(\"r\", (0:10:400).', \"s\");",
        "a = sampleTable(\"r\", [\"a1\"; \"a2\"; \"a3\"; \"a4\"; \"a5\"], [100; 150; 220; 300; 350]);",
        "a.AvailableTime = [180; 230; 260; 310; 400];", "cutoff = 200;",
        "changed.Value(future) = -7 * changed.Value(future);",
        "changed.SampleTime(future) = changed.SampleTime(future) + 5;",
        "changed.AvailableTime(future) = changed.AvailableTime(future) + 50;", "extra = sampleTable(\"r\", \"a6\", 205);",
        "t.verifyEqual(nnz(early), 21);", "t.verifyEqual(last.LatestValue, 1);"),
        "scans": point_scans("r", range(0, 401, 10), "s"),
        "samples": {"run": ["r"] * 5, "id": ["a1", "a2", "a3", "a4", "a5"], "time": [100, 150, 220, 300, 350],
                    "available": [180, 230, 260, 310, 400], "value": [1, 2, 3, 4, 5]},
        "extra": {"id": "a6", "time": 205, "available": 206, "value": 99}, "window": 20, "cutoff": 200, "early": 21}
    out["runs"] = {"source": src.pin(
        "runsWithOverlappingLocalTimesNeverCrossMatch",
        "s = [pointScans(\"A\", (0:20).', \"A-\"); pointScans(\"B\", (0.5:1:20.5).', \"B-\")];",
        "v = [ones(21, 1); 100 * ones(21, 1)];", "[\"A-8\"; \"A-9\"; \"A-10\"; \"A-11\"]);",
        "[\"B-8.5\"; \"B-9.5\"; \"B-10.5\"; \"B-11.5\"]);",
        "t.verifyEqual(R.Averaged, [1; 100; NaN], \"no cross-run mixing\", AbsTol=1e-12);"),
        "scans": cat_scans(point_scans("A", range(0, 21), "A-"), point_scans("B", [k + .5 for k in range(21)], "B-")),
        "values": [[1.0]] * 21 + [[100.0]] * 21,
        "samples": {"run": ["A", "B", "C"], "id": ["x", "x", "x"], "time": [10, 10, 10]}, "window": 4,
        "A": ["A-8", "A-9", "A-10", "A-11"], "B": ["B-8.5", "B-9.5", "B-10.5", "B-11.5"],
        "averaged": [1, 100, NAN], "tol": 1e-12, "reason3": "run has no scans"}
    start_a = list(range(0, 61, 3))
    start_b = list(range(1, 62, 3))
    lengths = [k % 3 + 1 for k in range(21)]
    out["permutation"] = {"source": src.pin(
        "rowPermutationPreservesContributorIdentities", "R = patworks.monitoring.alignMeasurements(s, a, 8, Lag=5, ...",
        "Aggregation=\"overlap\", Values=v, MinScans=2);", "cp = [2:2:n, 1:2:n];", "cp = cp(end:-1:1);",
        "sp = [3; 1; 5; 2; 4];", "t.verifyGreaterThan(nnz(R.Weights), 4);")
        | {"fixture": src.pin("[s, a, v] = exposureFixture", "startA = (0:3:60).';", "startB = (1:3:61).';",
                              "lengths = mod((0:20).', 3) + 1;", "v = sin((1:42).') * [1 2];", "[20; 33; 47; 20; 40]);")},
        "scans": {"run": ["r1"] * 21 + ["r2"] * 21,
                  "id": [f"r1-{s}" for s in start_a] + [f"r2-{s}" for s in start_b],
                  "time": [s + l for s, l in zip(start_a, lengths)] + [s + l for s, l in zip(start_b, lengths)],
                  "start": start_a + start_b,
                  "end": [s + l for s, l in zip(start_a, lengths)] + [s + l for s, l in zip(start_b, lengths)]},
        "values": [[math.sin(k), 2 * math.sin(k)] for k in range(1, 43)],
        "samples": {"run": ["r1", "r1", "r1", "r2", "r2"], "id": ["a", "b", "c", "d", "e"], "time": [20, 33, 47, 20, 40]},
        "window": 8, "lag": 5, "minScans": 2,
        "scanPermutation0Based": [k - 1 for k in (list(range(2, 43, 2)) + list(range(1, 43, 2)))[::-1]],
        "samplePermutation0Based": [2, 0, 4, 1, 3], "weightsAbove": 4}
    out["settings"] = {"source": src.pin(
        "invalidSettingsAreNamedErrors", "'patworks:monitoring:AlignExposure');", "'patworks:monitoring:AlignColumns');",
        "'patworks:monitoring:AlignCausal');", "'patworks:monitoring:AlignValues');",
        "t.verifyError(@() patworks.monitoring.alignMeasurements(s, a, 0), ...", "'patworks:monitoring:AlignWindow');",
        "late = a; late.AvailableTime = 4;", "'patworks:monitoring:AlignRole');"),
        "scans": point_scans("r", range(0, 11), "s"), "samples": {"run": ["r"], "id": ["a"], "time": [5]},
        "window": 2, "cases": [
            {"aggregation": "overlap", "id": "patworks:monitoring:AlignExposure"},
            {"minCoverage": .5, "id": "patworks:monitoring:AlignExposure"},
            {"causal": True, "id": "patworks:monitoring:AlignColumns"},
            {"predictionTimes": [["r", 3]], "id": "patworks:monitoring:AlignCausal"},
            {"values": [[1, 1], [1, 1], [1, 1]], "id": "patworks:monitoring:AlignValues"},
            {"window": 0, "id": "patworks:monitoring:AlignWindow"},
            {"lag": NAN, "id": "patworks:monitoring:AlignWindow"},
            {"available": [4], "id": "patworks:monitoring:AlignClock"},
            {"role": ["training"], "id": "patworks:monitoring:AlignRole"}]}
    out["kept"] = {"source": src.pin(
        "sampleColumnsAreKept", "a.Value = 3.5;", "a.Operator = \"JD\";",
        "t.verifyEqual(R.Audit.ScanID, [\"s4\"; \"s5\"]);", "t.verifyEmpty(R.Averaged);"),
        "scans": point_scans("r", range(0, 11), "s"), "samples": {"run": ["r"], "id": ["a"], "time": [5]},
        "window": 2, "audit": ["s4", "s5"]}
    return out


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    out = {
        "_comment": "Transcribed by tools/extract_monitoring_fixtures.py from PATworks' tests; see its docstring.",
        "batchMonitor": batch_monitor_cases(root),
        "controlChart": chart_cases(root),
        "kalman": kalman_cases(root),
        "alignment": alignment_cases(root),
    }
    out["patworksCommit"] = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"],
                                           capture_output=True, text=True).stdout.strip() or None
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/monitoring_patworks.json"
    target.write_text(json.dumps(clean(out), separators=(",", ":")) + "\n")
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

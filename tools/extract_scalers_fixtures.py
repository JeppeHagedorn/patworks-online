#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the wave-7 scalers into one fixture.

    python3 -I tools/extract_scalers_fixtures.py /path/to/patworks

Covers MinMaxScaler, VastScaler, PoissonScaler, BlockScaler,
FeatureModeScaler, PQN, SubsetSNV, CenteredVectorNormalizer,
ConstantBaseline, ReferenceBaseline (pipeline steps), GroupCenter,
FittedImputer and normalizationReport.

Two kinds of source:
- JSON oracles PATworks ships: tests/fixtures/upstream_reference.json (the
  chemotools cases of ConstantBaseline and ReferenceBaseline, read as
  ReferenceTest.m reads them: positions given with an Axis become the
  nearest variable's index, PositionUnits "index") and
  tests/fixtures/ecosystem_reference.json (scikit-learn's MinMaxScaler,
  EcosystemCompanionTest.m), copied with their tolerances;
- the MATLAB tests, whose inputs, options, expected values and error
  identifiers are written in the .m files. Every such case quotes MATLAB
  lines that must occur verbatim in the test (their line numbers are
  recorded), so an upstream change stops the script instead of leaving a
  stale fixture. The data are the tests' own expressions evaluated with
  NumPy (column-major reshapes as MATLAB's).

Port conventions applied here: variable indices are 0-based (PATworks'
`Variables=1:5` is [0..4], `ScalingIndices=[2 3]` is [1, 2]);
ConstantBaseline index positions stay inclusive (Start=3, End=7 is 2..6);
ReferenceBaseline's index End stays exclusive (End=4 is 3), -1 kept.

Expected values: `Y` is a value the test asserts. Where a test asserts the
fitted factors instead of the output (PQN's dilutionFactors, a Poisson
Scale), `Y` is the input divided by them, the documented transform, and the
case says so in `derived`. Property checks (a block's total variance, a zero
column) are listed under `properties`.

Sources in the PATworks repository (tests/):
  CenteringScalingTest.m     VastScaler (every Scaling), PoissonScaler,
                             BlockScaler, GroupCenter, PQN, FeatureModeScaler
  NormalizationReportTest.m  normalizationReport, SubsetSNV,
                             CenteredVectorNormalizer, ZeroScale policies
  BaselineTest.m, RemainingBaselineTest.m, AxisAndBugFixesTest.m,
  AxisFromDataTest.m         ConstantBaseline and ReferenceBaseline
  EcosystemCompanionTest.m   MinMaxScaler (scikit-learn oracle)
  MissingDataExpansionTest.m, MissingDataTest.m
                             FittedImputer
Not transcribed: inverseTransform round trips (not ported), SpectralData
wrapping, feature names, VSN (not ported), cases on MATLAB's rand.

Writes crates/patworks-core/tests/fixtures/scalers_patworks.json, read by
crates/patworks-core/tests/scalers_reference.rs and tools/check_scalers.mjs.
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
        start = next((k for k, line in enumerate(self.lines)
                      if f"function {test}(" in line or (test.startswith("function ") and test in line)
                      or (test.startswith("properties") and test in line)), None)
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
    a = np.asarray(a, dtype=float)
    if a.ndim == 0:
        a = a.reshape(1, 1)
    if a.ndim == 1:
        a = a[None, :]
    return a.tolist()


def column(a):
    return np.asarray(a, dtype=float).reshape(-1).tolist()


def case(name, source, step, X, query=None, Y=None, absTol=1e-12, **extra):
    out = {"name": name, "source": source, "step": step, "X": rows(X)}
    if query is not None:
        out["query"] = rows(query)
    if Y is not None:
        out["Y"] = rows(Y)
    out["absTol"] = absTol
    out.update(extra)
    return out


# ------------------------------------------------------------------ CenteringScalingTest

def centering_cases(root):
    src = Source(root, "CenteringScalingTest.m")
    cases = []
    X = np.array([[1, 5], [2, 1], [4, 4], [9, 2]], float)
    q = np.array([[6, 3], [5, 4]], float)
    expected = {
        "none": [1, 1], "sample-std": X.std(axis=0, ddof=1), "mad": [1.5, 1.5], "iqr": [3.5, 2.5],
        "range": [8, 4], "maxabs": [9, 5], "rms": np.sqrt((X ** 2).sum(axis=0) / 4), "level": [4, 3],
        "vast": X.var(axis=0, ddof=1) / np.array([4, 3]), "log-decay": [1, np.exp(-1 / 0.3)],
    }
    pin = src.pin("variableScaleUsesDeclaredFormula",
                  "X = [1 5;2 1;4 4;9 2];",
                  "expected = struct('none',[1 1],'sample_std',std(X,0,1), ...",
                  "'mad',[1.5 1.5],'iqr',[3.5 2.5],'range',[8 4], ...",
                  "'maxabs',[9 5],'rms',sqrt(sum(X.^2,1)/4), ...",
                  "'level',[4 3],'vast',var(X,0,1)./[4 3], ...",
                  "'log_decay',[1 exp(-1/0.3)]);",
                  "fitted = patworks.preprocessing.VastScaler(Center=\"median\",Scaling=dispersion).fit(X);",
                  "Y = fitted.transform([6 3;5 4]);",
                  "t.verifyEqual(fitted.CenterValues,[3 3]);",
                  "t.verifyEqual(fitted.Scale,scale,AbsTol=1e-12);",
                  "t.verifyEqual(Y,([6 3;5 4]-[3 3])./scale,AbsTol=1e-12);")
    for name, scale in expected.items():
        scale = np.asarray(scale, float)
        cases.append(case(f"VastScaler Scaling={name}", pin,
                          {"step": "VastScaler", "Center": "median", "Scaling": name}, X, q,
                          (q - 3) / scale, 1e-12, state={"center": [3.0, 3.0], "scale": scale.tolist()}))
    cases.append(case("VastScaler: zero MAD divides by 1", src.pin(
        "robustAndZeroScaleKeepPredictionReversible",
        "X = [0 2;0 2;0 2;10 2];",
        "fitted = patworks.preprocessing.VastScaler(Center=\"median\",Scaling=\"mad\").fit(X);",
        "t.verifyEqual(fitted.UnitScaleMask,[true true]);",
        "t.verifyEqual(fitted.transform([100 3]),[100 1]);"),
        {"step": "VastScaler", "Center": "median", "Scaling": "mad"},
        [[0, 2], [0, 2], [0, 2], [10, 2]], [[100, 3]], [[100, 1]], 0.0, state={"scale": [1.0, 1.0]}))
    pin = src.pin("oneCalibrationRowRespectsStatisticRequirements",
                  "t.verifyError(@() patworks.preprocessing.VastScaler(Scaling=\"sample-std\").fit([2 4]), ...",
                  "'patworks:preprocessing:InsufficientRows');",
                  "model = patworks.preprocessing.VastScaler(Scaling=\"rms\").fit([2 4]);",
                  "t.verifyEqual(model.transform([4 8]),[1 1]);")
    cases.append(case("VastScaler sample-std needs two rows", pin, {"step": "VastScaler", "Scaling": "sample-std"},
                      [[2, 4]], error={"id": "patworks:preprocessing:InsufficientRows", "at": "fit"}))
    cases.append(case("VastScaler rms on one row", pin, {"step": "VastScaler", "Scaling": "rms"},
                      [[2, 4]], [[4, 8]], [[1, 1]], 0.0))
    X = np.array([[0, 1, 4], [0, 3, 8], [0, 2, 6]], float)
    tx = np.array([[8, 28, 400], [20, -7, 9]], float)
    scale = np.sqrt(np.array([0, 2, 6]) + 0.3)
    cases.append(case("PoissonScaler per variable", src.pin(
        "columnPoissonUsesCalibratedOffset",
        "X = [0 1 4;0 3 8;0 2 6];",
        "fitted = patworks.preprocessing.PoissonScaler(OffsetPercent=5).fit(X);",
        "expected = sqrt([0 2 6]+0.3);",
        "t.verifyEqual(fitted.Scale,expected,AbsTol=1e-14);",
        "testX = [8 28 400;20 -7 9];",
        "t.verifyEqual(fitted.transform(testX),testX./expected,AbsTol=2e-13);"),
        {"step": "PoissonScaler", "OffsetPercent": 5}, X, tx, tx / scale, 2e-13,
        state={"scale": scale.tolist(), "scaleTol": 1e-14}))
    pin = src.pin("rowPoissonDoesNotUseOtherPredictionRows",
                  "fitted = patworks.preprocessing.PoissonScaler(Dimension=\"samples\",OffsetPercent=5).fit([1 3;2 8]);",
                  "X = [4 8;1e5 3e5];",
                  "t.verifyEqual(fitted.Offset,.25);",
                  "t.verifyEqual(fitted.transform(X(1,:)),X(1,:)/2.5,AbsTol=1e-13);",
                  "t.verifyEqual(fitted.transform(X(1,:)),Y(1,:),AbsTol=1e-13);")
    cases.append(case("PoissonScaler per sample: own mean, calibration offset", pin,
                      {"step": "PoissonScaler", "Dimension": "samples", "OffsetPercent": 5},
                      [[1, 3], [2, 8]], [[4, 8], [1e5, 3e5]], [[4 / 2.5, 8 / 2.5]], 1e-13,
                      rowsChecked=[0], state={"offset": 0.25}))
    cases.append(case("PoissonScaler zero mean, no offset", src.pin(
        "poissonZeroMeanIsUnitWhenUnregularized",
        "f = patworks.preprocessing.PoissonScaler(OffsetPercent=0).fit([-5 -1;5 -3]);",
        "t.verifyEqual(f.Scale,[1 sqrt(2)],AbsTol=1e-12);"),
        {"step": "PoissonScaler", "OffsetPercent": 0}, [[-5, -1], [5, -3]], [[1, 1]],
        [[1, 1 / np.sqrt(2)]], 1e-12, derived="Y = query ./ asserted Scale",
        state={"scale": [1.0, float(np.sqrt(2))]}))
    X = np.array([[1, 2, 8, 4], [7, 2, 6, 9], [3, 2, 4, 8], [9, 2, 2, 3]], float)
    cases.append(case("BlockScaler: noncontiguous blocks", src.pin(
        "blocksRespectNoncontiguousMembership",
        "X = [1 2 8 4;7 2 6 9;3 2 4 8;9 2 2 3];",
        "block = patworks.preprocessing.BlockScaler(VariableGroups=[\"a\",\"b\",\"a\",\"c\"]).fit(X);",
        "t.verifyEqual(sum(var(Y(:,[1 3]),0,1)),1,AbsTol=1e-12);",
        "t.verifyEqual(Y(:,2),zeros(4,1));",
        "t.verifyEqual(var(Y(:,4)),1,AbsTol=1e-12);"),
        {"step": "BlockScaler", "VariableGroups": ["a", "b", "a", "c"]}, X, absTol=1e-12,
        properties=[{"kind": "blockVariance", "columns": [0, 2], "value": 1.0, "absTol": 1e-12},
                    {"kind": "zeroColumn", "column": 1},
                    {"kind": "blockVariance", "columns": [3], "value": 1.0, "absTol": 1e-12}]))
    shape = np.array([1, 2, 4, 8, 16], float)
    X = np.array([[0.5], [2], [7]]) * shape
    query = np.array([[3, 6, 12, 24, 95], [10, 20, 40, 81, 161]], float)
    factors = np.array([3, 10]) * 31.0
    cases.append(case("PQN: median of L1 spectra, dilution factors", src.pin(
        "pqnLearnsMedianOfL1SpectraAndIgnoresDilution",
        "shape = [1 2 4 8 16];",
        "X = [0.5;2;7].*shape;",
        "query = [3 6 12 24 95;10 20 40 81 161];",
        "t.verifyEqual(f.Reference,shape/31,AbsTol=1e-14);",
        "t.verifyEqual(f.dilutionFactors(query),[3;10]*31,AbsTol=1e-12);",
        "t.verifyEqual(f.transform(query(1,:)),query(1,:)/(3*31),AbsTol=1e-13);"),
        {"step": "PQN"}, X, query, query / factors[:, None], 1e-13,
        derived="row 2 = query ./ asserted dilution factor",
        state={"reference": (shape / 31).tolist(), "referenceTol": 1e-14, "factors": factors.tolist(),
               "factorsTol": 1e-12}))
    ref = [0, 1e-14, 3, 4, 5, 500]
    pin = src.pin("pqnMasksReferenceAndPreservesItsUnits",
                  "ref = [0 1e-14 3 4 5 500];",
                  "f = patworks.preprocessing.PQN(Variables=1:5, ...",
                  "InitialNormalization=\"none\",Reference=ref).fit(ones(3,6));",
                  "t.verifyEqual(f.UsableVariables,[3 4 5]);",
                  "X = [14 -10 6 8 18 90];",
                  "t.verifyEqual(f.dilutionFactors(X),2);",
                  "t.verifyEqual(f.transform(X),X/2);",
                  "t.verifyError(@() f.transform(-X),'patworks:preprocessing:InvalidDilution');")
    step = {"step": "PQN", "Variables": [0, 1, 2, 3, 4], "InitialNormalization": "none", "Reference": ref}
    Xq = np.array([[14, -10, 6, 8, 18, 90]], float)
    cases.append(case("PQN: given reference, masked variables", pin, step, np.ones((3, 6)), Xq, Xq / 2, 0.0,
                      state={"usable": [2, 3, 4], "factors": [2.0]}))
    cases.append(case("PQN: negative quotient refused", pin, step, np.ones((3, 6)), -Xq,
                      error={"id": "patworks:preprocessing:InvalidDilution", "at": "transform"}))
    pin = src.pin("pqnPreventsUndefinedCalibration",
                  "t.verifyError(@() patworks.preprocessing.PQN().fit([0 0;1 2]), ...",
                  "'patworks:preprocessing:InvalidPQNCalibration');",
                  "t.verifyError(@() patworks.preprocessing.PQN(InitialNormalization=\"none\").fit(zeros(2)), ...",
                  "'patworks:preprocessing:EmptyPQNReference');")
    cases.append(case("PQN: zero L1 sum refused", pin, {"step": "PQN"}, [[0, 0], [1, 2]],
                      error={"id": "patworks:preprocessing:InvalidPQNCalibration", "at": "fit"}))
    cases.append(case("PQN: empty reference refused", pin, {"step": "PQN", "InitialNormalization": "none"},
                      np.zeros((2, 2)), error={"id": "patworks:preprocessing:EmptyPQNReference", "at": "fit"}))
    # tensorModeUsesFittedLevelScalesAndLocalFiberCenters
    cube = np.arange(1, 25, dtype=float).reshape((4, 3, 2), order="F")
    fit_data = cube.reshape((4, 6), order="F")
    scale = np.sqrt(np.mean(cube.reshape((-1, 2), order="F") ** 2, axis=0))
    query = np.arange(7, 25, dtype=float).reshape((3, 3, 2), order="F")
    Q = query.reshape((3, 6), order="F")
    expected = query / scale.reshape((1, 1, 2))
    center = expected.mean(axis=2)
    Y = (expected - center[:, :, None]).reshape((3, 6), order="F")
    cases.append(case("FeatureModeScaler: level scales and fiber centres", src.pin(
        "tensorModeUsesFittedLevelScalesAndLocalFiberCenters",
        "cube = reshape(1:24,[4 3 2]);",
        "fitData = reshape(cube,4,[]);",
        "model = patworks.preprocessing.FeatureModeScaler(FeatureShape=[3 2], ...",
        "Mode=2,Scaling=\"rms\",Center=\"mean\").fit(fitData);",
        "scale = sqrt(mean(reshape(cube,[],2).^2,1));",
        "query = reshape(7:24,[3 3 2]);",
        "t.verifyEqual(model.Scale,scale',AbsTol=1e-13);",
        "t.verifyEqual(model.transform(Q),reshape(expected-center,3,[]),AbsTol=1e-13);"),
        {"step": "FeatureModeScaler", "FeatureShape": [3, 2], "Mode": 2, "Scaling": "rms", "Center": "mean"},
        fit_data, Q, Y, 1e-13, state={"scale": scale.tolist(), "scaleTol": 1e-13}))
    pin = src.pin("omittedFeatureShapeCentersEachSpectrumIndependently",
                  "X = [9 1 2;2 5 5];",
                  "model = patworks.preprocessing.FeatureModeScaler(Center=\"median\").fit(X);",
                  "t.verifyEqual(model.transform(X),X-[2;5]);",
                  "t.verifyError(@() patworks.preprocessing.FeatureModeScaler(FeatureShape=[2 2]).fit(X), ...",
                  "'patworks:preprocessing:InvalidFeatureShape');")
    X = np.array([[9, 1, 2], [2, 5, 5]], float)
    cases.append(case("FeatureModeScaler: default shape, median centre", pin,
                      {"step": "FeatureModeScaler", "Center": "median"}, X, X, X - np.array([[2], [5]]), 0.0))
    cases.append(case("FeatureModeScaler: shape must match the width", pin,
                      {"step": "FeatureModeScaler", "FeatureShape": [2, 2]}, X,
                      error={"id": "patworks:preprocessing:InvalidFeatureShape", "at": "fit"}))
    return cases


def centering_cv_cases(root):
    """Fold-local fits inside crossValidate (CenteringScalingTest)."""
    src = Source(root, "CenteringScalingTest.m")
    X = np.array([[1, 3, 4], [2, 6, 8], [1, 4, 7], [8, 2, 5], [3, 1, 2], [6, 4, 1]], float)
    y = [1, 2, 4, 3, 6, 5]
    l1 = X / X.sum(axis=1, keepdims=True)
    return [{
        "name": "PQN refitted on each training fold",
        "source": src.pin("crossValidationFitsPqnOnlyOnTheTrainingFold",
                          "X = [1 3 4;2 6 8;1 4 7;8 2 5;3 1 2;6 4 1];",
                          "y = [1;2;4;3;6;5];",
                          "model = patworks.Pipeline({patworks.preprocessing.PQN(), ...",
                          "patworks.regression.PLS(NumComponents=1,Scale=false)});",
                          "t.verifyEqual(r.FittedModels{1}.Steps{1}.Reference,median(X(4:6,:)./sum(X(4:6,:),2),1));",
                          "t.verifyEqual(r.FittedModels{2}.Steps{1}.Reference,median(X(1:3,:)./sum(X(1:3,:),2),1));"),
        "steps": [{"step": "PQN"}], "X": X.tolist(), "y": y, "folds": [0, 0, 0, 1, 1, 1], "components": 1,
        "foldReferences": [np.median(l1[3:6], axis=0).tolist(), np.median(l1[0:3], axis=0).tolist()],
    }]


# ------------------------------------------------------------------ NormalizationReportTest

def report_cases(root):
    src = Source(root, "NormalizationReportTest.m")
    cases = []
    basic = src.pin("matchesNormalTransformOnFutureRows",
                    "f = basic.fit([1 2 4 8; 3 5 7 12]);",
                    "X = [3 8 11 20; 2 6 9 13];",
                    "t.verifyEqual(Y,f.transform(X),AbsTol=1e-12);",
                    "t.verifyFalse(any(r.Scans.NeedsReview));",
                    "t.verifyEqual(r.Scans.Divisor(2),one.Scans.Divisor,AbsTol=1e-12);")
    params = src.pin("properties (TestParameter)",
                     "'l2',patworks.preprocessing.VectorNormalizer(),'range',patworks.preprocessing.RangeNormalizer(), ...",
                     "'subset',patworks.preprocessing.SubsetSNV(Variables=[1 3]), ...",
                     "'centered',patworks.preprocessing.CenteredVectorNormalizer(Variables=[1 3]), ...",
                     "'pqn',patworks.preprocessing.PQN(), ...",
                     "'poisson',patworks.preprocessing.PoissonScaler(Dimension=\"samples\"));")
    steps = {
        "l1": {"step": "VectorNormalizer", "LNorm": 1}, "l2": {"step": "VectorNormalizer"},
        "range": {"step": "RangeNormalizer"}, "maximum": {"step": "RangeNormalizer", "UseMin": False},
        "snv": {"step": "SNV"}, "subset": {"step": "SubsetSNV", "Variables": [0, 2]},
        "centered": {"step": "CenteredVectorNormalizer", "Variables": [0, 2]}, "msc": {"step": "MSC"},
        "emsc": {"step": "EMSC", "Order": 0}, "pqn": {"step": "PQN"},
        "poisson": {"step": "PoissonScaler", "Dimension": "samples"},
    }
    for name, step in steps.items():
        cases.append({"name": f"report = transform: {name}", "source": basic | {"parameters": params},
                      "steps": [step], "fit": [[1, 2, 4, 8], [3, 5, 7, 12]], "X": [[3, 8, 11, 20], [2, 6, 9, 13]],
                      "expect": {"sameAsTransform": True, "needsReview": [False, False], "rowAlone": 1},
                      "absTol": 1e-12})
    X = [[2, 5, 8], [1, 1e-12, 3], [1, 0, 3], [None, 5, 7]]
    cases.append({"name": "PeakNormalizer: small, zero and malformed scans", "source": src.pin(
        "pointDistinguishesSmallZeroAndMalformedScans",
        "X = [2 5 8; 1 1e-12 3; 1 0 3; NaN 5 7];",
        "f = fit(patworks.preprocessing.PeakNormalizer(Point=2),X(1,:));",
        "ScanIDs=[\"A\",\"B\",\"C\",\"D\"],AbsDivisorLimits=[1e-8 Inf]);",
        "t.verifyEqual(r.Scans.Divisor,[5;1e-12;1;NaN]);",
        "t.verifyEqual(r.Scans.RawDivisor(1:3),[5;1e-12;0]);",
        "t.verifyEqual(r.Scans.NeedsReview,[false;true;true;true]);",
        "t.verifyEqual(r.Scans.BandSet,[1;1;1;0]);",
        "t.verifyEqual(r.BandSets.Indices{1},2);",
        "t.verifyEqual(r.Scans.Action(3),\"use unit divisor\");",
        "t.verifyTrue(contains(r.Scans.Reason(3),\"zero\"));",
        "t.verifyEqual(Y(3,:),X(3,:));",
        "t.verifyEqual(r.Scans.Action(4),\"reject\");",
        "t.verifyTrue(all(isnan(Y(4,:))));"),
        "steps": [{"step": "PeakNormalizer", "Point": 1, "PositionUnits": "index"}], "fit": [X[0]], "X": X,
        "options": {"scanIds": ["A", "B", "C", "D"], "absDivisorLimits": [1e-8, None]},
        "expect": {"scanIds": ["A", "B", "C", "D"], "divisor": [5, 1e-12, 1, None], "rawDivisor": [5, 1e-12, 0, None],
                   "rawDivisorRows": [0, 1, 2], "needsReview": [False, True, True, True], "bandSet": [1, 1, 1, 0],
                   "bandSetIndices": [[1]], "action": {"2": "use unit divisor", "3": "reject"},
                   "reasonContains": {"2": "zero"}, "rowsEqualInput": [2], "rowsNaN": [3]},
        "absTol": 0.0})
    axis = [10, 12, 16, 24]
    X = np.array([[1, 5, 1, 9], [1, 2, 4, 8]], float)
    cases.append({"name": "BandNormalizer area with baseline correction", "source": src.pin(
        "baselineCorrectedBandReportsMeasuredAndAppliedDivisors",
        "axis = [10 12 16 24]; X = [1 5 1 9; 1 2 4 8];",
        "f = fit(patworks.preprocessing.BandNormalizer(Axis=axis,Start=10,End=16, ...",
        "Aggregation=\"area\",BaselineCorrection=true),X);",
        "meta = struct('XAxis',axis,'XAxisUnits',\"nm\",'FeatureNames',[\"a\",\"b\",\"c\",\"d\"]);",
        "t.verifyEqual(r.BandSets.Indices{1},1:3);",
        "t.verifyEqual(r.BandSets.Coordinates{1},axis(1:3));",
        "t.verifyEqual(r.BandSets.FeatureNames{1},[\"a\",\"b\",\"c\"]);",
        "t.verifyEqual(r.XAxisUnits,\"nm\");",
        "t.verifyEqual(r.Scans.RawDivisor,[12;0],AbsTol=1e-13);",
        "t.verifyEqual(r.Scans.Divisor,[12;1]);",
        "t.verifyEqual(r.Scans.Action,[\"divide\";\"use unit divisor\"]);",
        "t.verifyEqual(Y,X./[12;1]);"),
        "steps": [{"step": "BandNormalizer", "Axis": axis, "Start": 10, "End": 16, "Aggregation": "area",
                   "BaselineCorrection": True}],
        "fit": X.tolist(), "X": X.tolist(), "axis": axis, "axisUnit": "nm", "featureNames": ["a", "b", "c", "d"],
        "expect": {"bandSetIndices": [[0, 1, 2]], "bandSetCoordinates": [axis[:3]], "bandSetNames": [["a", "b", "c"]],
                   "xAxisUnits": "nm", "rawDivisor": [12, 0], "rawDivisorTol": 1e-13, "divisor": [12, 1],
                   "action": {"0": "divide", "1": "use unit divisor"}, "Y": (X / np.array([[12], [1]])).tolist()},
        "absTol": 0.0})
    X = [[1, 2, 5, 8], [9, 3, 1, 7], [2, 3, 7, 8], [4, 4, 4, 4]]
    cases.append({"name": "RNV: a band set per scan", "source": src.pin(
        "robustLowerTailsHavePerScanBandSets",
        "X = [1 2 5 8;9 3 1 7;2 3 7 8;4 4 4 4];",
        "f = fit(patworks.preprocessing.RNV(Percentile=50,Epsilon=.1),X);",
        "t.verifyEqual(r.BandSets.Indices(r.Scans.BandSet),{[1 2];[2 3];[1 2];1:4});",
        "t.verifyEqual(r.Scans.RawDivisor,[.5;1;.5;0],AbsTol=1e-14);",
        "t.verifyEqual(r.Scans.Divisor,[.6;1.1;.6;.1],AbsTol=1e-14);",
        "t.verifyEqual(r.Scans.NeedsReview,[false;false;false;true]);"),
        "steps": [{"step": "RNV", "Percentile": 50, "Epsilon": 0.1}], "fit": X, "X": X,
        "expect": {"scanBandIndices": [[0, 1], [1, 2], [0, 1], [0, 1, 2, 3]], "rawDivisor": [.5, 1, .5, 0],
                   "divisor": [.6, 1.1, .6, .1], "needsReview": [False, False, False, True]},
        "absTol": 1e-14})
    X = np.array([[99, 6, 12], [1, -2, -4]], float)
    cases.append({"name": "PQN: an invalid quotient leaves other scans inspectable", "source": src.pin(
        "invalidQuotientLeavesOtherScansInspectable",
        "f = fit(patworks.preprocessing.PQN( ...",
        "Reference=[0 2 4],InitialNormalization=\"none\"),[0 2 4]);",
        "X = [99 6 12; 1 -2 -4];",
        "t.verifyEqual(r.BandSets.Indices{1},[2 3]);",
        "t.verifyEqual(r.Scans.RawDivisor,[3;-1]);",
        "t.verifyEqual(r.Scans.Divisor,[3;NaN]);",
        "t.verifyEqual(Y(1,:),X(1,:)/3);",
        "t.verifyTrue(all(isnan(Y(2,:))));",
        "t.verifyError(@()f.transform(X),'patworks:preprocessing:InvalidDilution');"),
        "steps": [{"step": "PQN", "Reference": [0, 2, 4], "InitialNormalization": "none"}], "fit": [[0, 2, 4]],
        "X": X.tolist(),
        "expect": {"bandSetIndices": [[1, 2]], "rawDivisor": [3, -1], "divisor": [3, None],
                   "Yrows": {"0": (X[0] / 3).tolist()}, "rowsNaN": [1],
                   "transformError": "patworks:preprocessing:InvalidDilution"},
        "absTol": 0.0})
    X = np.array([[0, 0, 0], [1, 2, 4]], float)
    pin = src.pin("flatPolicyAndPoissonFallbackRemainDistinct",
                  "X = [0 0 0;1 2 4];",
                  "reject = fit(patworks.preprocessing.CenteredVectorNormalizer(),X);",
                  "fill = fit(patworks.preprocessing.SubsetSNV(ZeroScale=\"zero\"),X);",
                  "pois = fit(patworks.preprocessing.PoissonScaler(Dimension=\"samples\",OffsetPercent=0),X);",
                  "[\"reject\",\"return zeros\",\"use unit divisor\"]);",
                  "t.verifyEqual([a.Scans.Divisor(1) b.Scans.Divisor(1) c.Scans.Divisor(1)],[NaN NaN 1]);",
                  "t.verifyTrue(all(isnan(A(1,:)))); t.verifyEqual(B(1,:),[0 0 0]);",
                  "t.verifyEqual(a.Scans.Divisor(2),norm(X(2,:)-mean(X(2,:))),AbsTol=1e-12);")
    centred = X[1] - X[1].mean()
    cases.append({"name": "CenteredVectorNormalizer: flat scan rejected", "source": pin,
                  "steps": [{"step": "CenteredVectorNormalizer"}], "fit": X.tolist(), "X": X.tolist(),
                  "expect": {"action": {"0": "reject"}, "divisor": [None, float(np.linalg.norm(centred))],
                             "rowsNaN": [0], "transformError": "patworks:preprocessing:ZeroNormalizationScale"},
                  "absTol": 1e-12})
    cases.append({"name": "SubsetSNV ZeroScale=zero: flat scan returns zeros", "source": pin,
                  "steps": [{"step": "SubsetSNV", "ZeroScale": "zero"}], "fit": X.tolist(), "X": X.tolist(),
                  "expect": {"action": {"0": "return zeros"}, "divisor": [None, None], "divisorRows": [0],
                             "Yrows": {"0": [0, 0, 0]}},
                  "absTol": 0.0})
    cases.append({"name": "PoissonScaler per sample: zero divisor becomes 1", "source": pin,
                  "steps": [{"step": "PoissonScaler", "Dimension": "samples", "OffsetPercent": 0}],
                  "fit": X.tolist(), "X": X.tolist(),
                  "expect": {"action": {"0": "use unit divisor"}, "divisor": [1, None], "divisorRows": [0]},
                  "absTol": 0.0})
    ref = np.array([1, 2, 4, 8], float)
    X = np.vstack([2 + 3 * ref, 5 + 7 * ref])
    X[:, 1] = 999
    cases.append({"name": "MSC with weights: fitted support and slope", "source": src.pin(
        "weightedScatterReportsFittedSupportAndSlope",
        "ref = [1 2 4 8];",
        "X = [2+3*ref; 5+7*ref]; X(:,2) = 999;",
        "f = fit(patworks.preprocessing.MSC(Reference=ref,Weights=[1 0 2 1]),X);",
        "t.verifyEqual(r.BandSets.Indices{1},[1 3 4]);",
        "t.verifyEqual(r.BandSets.Weights{1},[1 2 1]);",
        "t.verifyEqual(r.Scans.Divisor,[3;7],AbsTol=1e-13);"),
        "steps": [{"step": "MSC", "Reference": ref.tolist(), "Weights": [1, 0, 2, 1]}], "fit": X.tolist(),
        "X": X.tolist(),
        "expect": {"bandSetIndices": [[0, 2, 3]], "bandSetWeights": [[1, 2, 1]], "divisor": [3, 7]},
        "absTol": 1e-13})
    X = np.array([[1, 4, 9], [3, 8, 12], [5, 9, 15]], float)
    cases.append({"name": "pipeline: the step's own input", "source": src.pin(
        "pipelineUsesActualIntermediateSpectra",
        "X = [1 4 9;3 8 12;5 9 15];",
        "pipe = fit(patworks.Pipeline({patworks.preprocessing.StandardScaler(WithStd=false), ...",
        "patworks.preprocessing.VectorNormalizer(LNorm=1)}),X);",
        "[r,Y] = patworks.preprocessing.normalizationReport(pipe,X,Step=2);",
        "t.verifyEqual(r.Scans.Divisor,sum(abs(X-mean(X,1)),2));",
        "t.verifyEqual(Y,pipe.transform(X));"),
        "steps": [{"step": "StandardScaler", "WithStd": False}, {"step": "VectorNormalizer", "LNorm": 1}],
        "step": 1, "fit": X.tolist(), "X": X.tolist(),
        "expect": {"divisor": np.abs(X - X.mean(axis=0)).sum(axis=1).tolist(), "sameAsTransform": True},
        "absTol": 1e-12})
    pin = src.pin("rejectsAmbiguousLabelsAndMethods",
                  "X = [1 2 3]; f = fit(patworks.preprocessing.PeakNormalizer(Axis=[10 20 30],Point=20),X);",
                  "Metadata=struct('XAxis',[11 20 30])),'patworks:preprocessing:NormalizationAxis');",
                  "t.verifyError(@()patworks.preprocessing.normalizationReport(f,X,ScanIDs=[1 2]), ...",
                  "'patworks:preprocessing:NormalizationIDs');",
                  "t.verifyError(@()patworks.preprocessing.normalizationReport(f,X,AbsDivisorLimits=[2 1]), ...",
                  "'patworks:preprocessing:NormalizationLimits');",
                  "'patworks:preprocessing:NormalizationMethod');")
    peak = [{"step": "PeakNormalizer", "Axis": [10, 20, 30], "Point": 20}]
    cases.append({"name": "an axis other than the fitted one", "source": pin, "steps": peak, "fit": [[1, 2, 3]],
                  "X": [[1, 2, 3]], "axis": [11, 20, 30], "error": "patworks:preprocessing:NormalizationAxis"})
    cases.append({"name": "one scan id per row", "source": pin, "steps": peak, "fit": [[1, 2, 3]], "X": [[1, 2, 3]],
                  "options": {"scanIds": [1, 2]}, "error": "patworks:preprocessing:NormalizationIDs"})
    cases.append({"name": "increasing divisor limits", "source": pin, "steps": peak, "fit": [[1, 2, 3]],
                  "X": [[1, 2, 3]], "options": {"absDivisorLimits": [2, 1]},
                  "error": "patworks:preprocessing:NormalizationLimits"})
    cases.append({"name": "a column scaler is not a normaliser", "source": pin,
                  "steps": [{"step": "StandardScaler"}], "fit": [[1, 2, 3]], "X": [[1, 2, 3]],
                  "error": "patworks:preprocessing:NormalizationMethod"})
    return cases


# ------------------------------------------------------------------ baselines

def baseline_cases(root):
    cases = []
    src = Source(root, "BaselineTest.m")
    cases.append(case("ConstantBaseline default: first two variables", src.pin(
        "constantIntervalIncludesBothEndpoints",
        "Y = fitTransform(patworks.preprocessing.ConstantBaseline(), [1 3 8]);",
        "testCase.verifyEqual(Y, [-1 1 6], AbsTol=1e-13);"),
        {"step": "ConstantBaseline"}, [[1, 3, 8]], None, [[-1, 1, 6]], 1e-13))
    cases.append(case("ConstantBaseline on a descending axis", src.pin(
        "resolvesDescendingSpectralCoordinates",
        "Start=4000, End=3000, Axis=[4000 3000 2000]);",
        "testCase.verifyEqual(step.fitTransform([1 3 8]), [-1 1 6], AbsTol=1e-13);"),
        {"step": "ConstantBaseline", "Start": 4000, "End": 3000, "Axis": [4000, 3000, 2000]},
        [[1, 3, 8]], None, [[-1, 1, 6]], 1e-13))
    cases.append(case("ConstantBaseline reversed interval", src.pin(
        "rejectsReversedInterval",
        "step = patworks.preprocessing.ConstantBaseline(Start=3, End=1);",
        "testCase.verifyError(@() step.fit([1 2 3]), 'patworks:preprocessing:InvalidInterval');"),
        {"step": "ConstantBaseline", "Start": 2, "End": 0}, [[1, 2, 3]],
        error={"id": "patworks:preprocessing:InvalidInterval", "at": "fit"}))

    src = Source(root, "RemainingBaselineTest.m")
    X = np.array([[1, 3, 4], [2, 7, 9]], float)
    cases.append(case("ReferenceBaseline without a reference returns its input", src.pin(
        "missingReferenceReturnsInput", "X = [1 3 4; 2 7 9];",
        "template = patworks.preprocessing.ReferenceBaseline();",
        "testCase.verifyEqual(Y, X, AbsTol=1e-12);"), {"step": "ReferenceBaseline"}, X, None, X, 1e-12))
    cases.append(case("ReferenceBaseline plain subtraction ignores the interval", src.pin(
        "plainSubtractionIgnoresScalingInterval",
        "Reference=[1 2 3], Start=3, End=1, Axis=[100 200]);",
        "Y = template.fitTransform([3 5 7]);",
        "testCase.verifyEqual(Y, [2 3 4], AbsTol=1e-12);"),
        {"step": "ReferenceBaseline", "Reference": [1, 2, 3], "Start": 2, "End": 0, "Axis": [100, 200]},
        [[3, 5, 7]], None, [[2, 3, 4]], 1e-12))
    reference = np.array([1, 2, 4, 8], float)
    X = np.vstack([3 * reference + [5, 0, 0, 7], 2 * reference + [3, 0, 0, 11]])
    cases.append(case("ReferenceBaseline scaling interval has an exclusive end", src.pin(
        "scalingIntervalHasExclusiveEnd",
        "reference = [1 2 4 8];",
        "X = [3*reference + [5 0 0 7]; 2*reference + [3 0 0 11]];",
        "Reference=reference, ScaleReference=true, Start=2, End=4);",
        "testCase.verifyEqual(fitted.ScalingIndices, [2 3]);",
        "testCase.verifyEqual(Y, [5 0 0 7; 3 0 0 11], AbsTol=1e-12);"),
        {"step": "ReferenceBaseline", "Reference": reference.tolist(), "ScaleReference": True, "Start": 1, "End": 3},
        X, None, [[5, 0, 0, 7], [3, 0, 0, 11]], 1e-12, state={"indices": [1, 2]}))
    cases.append(case("ReferenceBaseline default scaling includes the last variable", src.pin(
        "defaultScalingIncludesLastVariable",
        "Reference=reference, ScaleReference=true);",
        "[Y, fitted] = template.fitTransform([2*reference; 3*reference]);",
        "testCase.verifyEqual(fitted.ScalingIndices, 1:4);",
        "testCase.verifyEqual(Y, zeros(2, 4), AbsTol=1e-12);"),
        {"step": "ReferenceBaseline", "Reference": reference.tolist(), "ScaleReference": True},
        np.vstack([2 * reference, 3 * reference]), None, np.zeros((2, 4)), 1e-12, state={"indices": [0, 1, 2, 3]}))
    for test, opts, Xr, Yr, idx, lines in [
        ("scalingAxisIntervalKeepsValuesInside", {"Start": 17, "End": 32, "Axis": [10, 20, 30, 40]},
         [9, 2, 8, 7], [4, -3, 3, 2], [1, 2],
         ["Start=17, End=32, Axis=[10 20 30 40]);", "[Y, fitted] = template.fitTransform([9 2 8 7]);",
          "testCase.verifyEqual(fitted.ScalingIndices, [2 3]);", "testCase.verifyEqual(Y, [4 -3 3 2], AbsTol=1e-12);"]),
        ("explicitZeroStartIsACoordinate", {"Start": 0, "Axis": [-2, -1, 0, 1]}, [9, 9, 2, 2], [7, 7, 0, 0], [2, 3],
         ["Reference=ones(1, 4), ScaleReference=true, Start=0, Axis=[-2 -1 0 1]);",
          "[Y, fitted] = template.fitTransform([9 9 2 2]);", "testCase.verifyEqual(fitted.StartIndex, 3);",
          "testCase.verifyEqual(Y, [7 7 0 0], AbsTol=1e-12);"]),
        ("defaultStartIsTheFirstVariableOnAnAxis", {"Axis": [-2, -1, 0, 1]}, [9, 9, 2, 2], [3.5, 3.5, -3.5, -3.5],
         [0, 1, 2, 3],
         ["Reference=ones(1, 4), ScaleReference=true, Axis=[-2 -1 0 1]);",
          "testCase.verifyEqual(fitted.ScalingIndices, 1:4);",
          "testCase.verifyEqual(Y, [3.5 3.5 -3.5 -3.5], AbsTol=1e-12);"]),
        ("scalingSupportsDescendingAxis", {"Start": 30, "End": 20, "Axis": [40, 30, 20, 10]}, [9, 2, 2, 7],
         [7, 0, 0, 5], [1, 2],
         ["Start=30, End=20, Axis=[40 30 20 10]);", "[Y, fitted] = template.fitTransform([9 2 2 7]);",
          "testCase.verifyEqual(fitted.ScalingIndices, [2 3]);", "testCase.verifyEqual(Y, [7 0 0 5], AbsTol=1e-12);"]),
    ]:
        step = {"step": "ReferenceBaseline", "Reference": [1, 1, 1, 1], "ScaleReference": True} | opts
        cases.append(case(f"ReferenceBaseline {test}", src.pin(test, *lines), step, [Xr], None, [Yr], 1e-12,
                          state={"indices": idx}))
    cases.append(case("ReferenceBaseline zero reference norm", src.pin(
        "scalingRejectsZeroReferenceNormDuringPrediction",
        "Reference=zeros(1, 3), ScaleReference=true);",
        "testCase.verifyError(@() fitted.transform([1 2 3]), ...",
        "'patworks:preprocessing:ZeroReferenceNorm');"),
        {"step": "ReferenceBaseline", "Reference": [0, 0, 0], "ScaleReference": True}, [[1, 2, 3]],
        error={"id": "patworks:preprocessing:ZeroReferenceNorm", "at": "transform"}))
    cases.append(case("ReferenceBaseline wrong reference width", src.pin(
        "subtractionRejectsWrongReferenceWidth",
        "template = patworks.preprocessing.ReferenceBaseline(Reference=[1 2]);",
        "'patworks:preprocessing:ReferenceSize');"),
        {"step": "ReferenceBaseline", "Reference": [1, 2]}, [[1, 2, 3]],
        error={"id": "patworks:preprocessing:ReferenceSize", "at": "fit"}))
    cases.append(case("ReferenceBaseline reversed interval", src.pin(
        "scalingRejectsReversedInterval",
        "Reference=ones(1, 3), ScaleReference=true, Start=3, End=2);",
        "'patworks:preprocessing:InvalidInterval');"),
        {"step": "ReferenceBaseline", "Reference": [1, 1, 1], "ScaleReference": True, "Start": 2, "End": 1},
        [[1, 2, 3]], error={"id": "patworks:preprocessing:InvalidInterval", "at": "fit"}))

    src = Source(root, "AxisAndBugFixesTest.m")
    pin = src.pin("baselinesAcceptEitherOrderOnADescendingAxis",
                  "axisDown = [40 30 20 10];",
                  "constant = fit(patworks.preprocessing.ConstantBaseline(Start=10, End=20, ...",
                  "testCase.verifyEqual(constant.Indices, [3 4]);",
                  "ScaleReference=true, Start=10, End=30, Axis=axisDown), [1 2 3 4]);",
                  "testCase.verifyEqual(reference.ScalingIndices, 2:4);")
    cases.append(case("ConstantBaseline either order on a descending axis", pin,
                      {"step": "ConstantBaseline", "Start": 10, "End": 20, "Axis": [40, 30, 20, 10]}, [[1, 2, 3, 4]],
                      None, [[-2.5, -1.5, -0.5, 0.5]], 1e-13, derived="Y = X - mean of the asserted Indices",
                      state={"indices": [2, 3]}))
    cases.append(case("ReferenceBaseline either order on a descending axis", pin,
                      {"step": "ReferenceBaseline", "Reference": [1, 1, 1, 1], "ScaleReference": True, "Start": 10,
                       "End": 30, "Axis": [40, 30, 20, 10]}, [[1, 2, 3, 4]], state={"indices": [1, 2, 3]}))
    pin = src.pin("positionsOutsideTheAxisError",
                  "ax = 400:2:500;",
                  "testCase.verifyError(@() fit(patworks.preprocessing.ConstantBaseline(Start=390, End=410, Axis=ax), X), ...",
                  "ScaleReference=true, Start=410, End=-1, Axis=ax), X), ...",
                  "'patworks:preprocessing:OutsideAxis');")
    ax = list(range(400, 501, 2))
    cases.append(case("ConstantBaseline outside the axis", pin,
                      {"step": "ConstantBaseline", "Start": 390, "End": 410, "Axis": ax}, np.ones((3, 51)),
                      error={"id": "patworks:preprocessing:OutsideAxis", "at": "fit"}))
    cases.append(case("ReferenceBaseline outside the axis", pin,
                      {"step": "ReferenceBaseline", "Reference": [1] * 51, "ScaleReference": True, "Start": 410,
                       "End": -1, "Axis": ax}, np.ones((3, 51)),
                      error={"id": "patworks:preprocessing:OutsideAxis", "at": "fit"}))
    reference = 1e-6 * np.arange(1, 11)
    cases.append(case("ReferenceBaseline at small scale", src.pin(
        "smallScaleDataIsNormalizedNotSkipped",
        "reference = 1e-6 * (1:10);",
        "step = patworks.preprocessing.ReferenceBaseline(Reference=reference, ScaleReference=true);",
        "Z = fitTransform(step, [3*reference; 5*reference]);",
        "testCase.verifyEqual(Z, zeros(2, 10), AbsTol=1e-18);"),
        {"step": "ReferenceBaseline", "Reference": reference.tolist(), "ScaleReference": True},
        np.vstack([3 * reference, 5 * reference]), None, np.zeros((2, 10)), 1e-18))

    src = Source(root, "AxisFromDataTest.m")
    helper = src.pin("function d = example",
                     "rowsIn = (1:5).';", "columnsIn = 1:20;",
                     "X = 2 + 0.1*rowsIn + 0.5*sin(columnsIn/3) + 0.01*rowsIn*columnsIn;",
                     "d = patworks.SpectralData(X, Axis=1000:10:1190, AxisName=\"Wavelength\", AxisUnits=\"nm\");")
    r = np.arange(1, 6, dtype=float)[:, None]
    c = np.arange(1, 21, dtype=float)[None, :]
    X = 2 + 0.1 * r + 0.5 * np.sin(c / 3) + 0.01 * r * c
    axis = list(range(1000, 1191, 10))
    cases.append(case("ConstantBaseline reads the data's axis", src.pin(
        "constantReadsTheAxisFromSpectralData",
        "step = patworks.preprocessing.ConstantBaseline(Start=1150, End=1190);",
        "testCase.verifyEqual(fitted.Indices, 16:20);",
        "testCase.verifyEqual(out.X, d.X - mean(d.X(:, 16:20), 2), AbsTol=1e-14);") | {"helper": helper},
        {"step": "ConstantBaseline", "Start": 1150, "End": 1190}, X, None,
        X - X[:, 15:20].mean(axis=1, keepdims=True), 1e-14, axis=axis, state={"indices": list(range(15, 20))}))
    pin = src.pin("constantIndexUnitsAndDefault",
                  "out = fitTransform(patworks.preprocessing.ConstantBaseline(Start=2, End=4, PositionUnits=\"index\"), d);",
                  "onData = fit(patworks.preprocessing.ConstantBaseline(), d);",
                  "testCase.verifyEqual(onData.Indices, 1:2);") | {"helper": helper}
    cases.append(case("ConstantBaseline index units on data with an axis", pin,
                      {"step": "ConstantBaseline", "Start": 1, "End": 3, "PositionUnits": "index"}, X, None,
                      X - X[:, 1:4].mean(axis=1, keepdims=True), 1e-14, axis=axis,
                      derived="Y = X - mean over the 1-based indices 2:4", state={"indices": [1, 2, 3]}))
    cases.append(case("ConstantBaseline default on data with an axis", pin, {"step": "ConstantBaseline"}, X, None,
                      X - X[:, 0:2].mean(axis=1, keepdims=True), 1e-14, axis=axis,
                      derived="Y = X - mean over the asserted Indices 1:2", state={"indices": [0, 1]}))
    background = X.mean(axis=0)

    def scaled(Xm, ref, idx):
        f = Xm[:, idx] @ ref[idx] / (ref[idx] @ ref[idx])
        return Xm - f[:, None] * ref[None, :]
    idx = list(range(5, 16))
    cases.append(case("ReferenceBaseline reads the data's axis", src.pin(
        "referenceReadsTheAxisFromSpectralData",
        "background = mean(d.X, 1);",
        "ScaleReference=true, Start=1050, End=1150);",
        "testCase.verifyEqual(fitted.ScalingIndices, 6:16);",
        "testCase.verifyEqual(fitted.ScalingAxis, d.Axis(6:16));") | {"helper": helper},
        {"step": "ReferenceBaseline", "Reference": background.tolist(), "ScaleReference": True, "Start": 1050,
         "End": 1150}, X, None, scaled(X, background, idx), 1e-13, axis=axis,
        derived="Y = the documented scaled subtraction over the asserted ScalingIndices", state={"indices": idx}))
    pin = src.pin("referenceIndexUnitsAndDefault",
                  "ScaleReference=true, Start=2, End=5, PositionUnits=\"index\");",
                  "testCase.verifyEqual(fitted.ScalingIndices, 2:4);",
                  "testCase.verifyEqual(onData.ScalingIndices, 1:p);",
                  "testCase.verifyEqual(transform(plain, d.X), d.X - background, AbsTol=1e-14);") | {"helper": helper}
    cases.append(case("ReferenceBaseline index units on data with an axis", pin,
                      {"step": "ReferenceBaseline", "Reference": background.tolist(), "ScaleReference": True,
                       "Start": 1, "End": 4, "PositionUnits": "index"}, X, None, scaled(X, background, [1, 2, 3]),
                      1e-13, axis=axis, derived="Y = the documented scaled subtraction over the asserted ScalingIndices",
                      state={"indices": [1, 2, 3]}))
    cases.append(case("ReferenceBaseline default interval on data with an axis", pin,
                      {"step": "ReferenceBaseline", "Reference": background.tolist(), "ScaleReference": True}, X,
                      axis=axis, state={"indices": list(range(20))}))
    cases.append(case("ReferenceBaseline without scaling needs no axis", pin,
                      {"step": "ReferenceBaseline", "Reference": background.tolist(), "PositionUnits": "axis"}, X,
                      None, X - background, 1e-14))
    pin = src.pin("axisUnitsWithoutAnAxisError",
                  "constant = patworks.preprocessing.ConstantBaseline(Start=1050, End=1100, PositionUnits=\"axis\");",
                  "testCase.verifyError(@() fit(constant, X), 'patworks:preprocessing:NoAxis');",
                  "ScaleReference=true, PositionUnits=\"axis\");",
                  "testCase.verifyError(@() fit(reference, X), 'patworks:preprocessing:NoAxis');")
    cases.append(case("ConstantBaseline axis units without an axis", pin,
                      {"step": "ConstantBaseline", "Start": 1050, "End": 1100, "PositionUnits": "axis"}, X,
                      error={"id": "patworks:preprocessing:NoAxis", "at": "fit"}))
    cases.append(case("ReferenceBaseline axis units without an axis", pin,
                      {"step": "ReferenceBaseline", "Reference": background.tolist(), "ScaleReference": True,
                       "PositionUnits": "axis"}, X, error={"id": "patworks:preprocessing:NoAxis", "at": "fit"}))
    return cases


def upstream_cases(root):
    """ConstantBaseline / ReferenceBaseline cases of upstream_reference.json."""
    upstream = json.loads((root / "tests" / "fixtures" / "upstream_reference.json").read_text())
    out = []

    def nearest(axis, value):
        return int(np.argmin(np.abs(np.asarray(axis) - value)))
    for c in upstream["cases"]:
        cls = c["matlabClass"].split(".")[-1]
        if cls not in ("ConstantBaseline", "ReferenceBaseline"):
            continue
        opts = dict(c["options"])
        step = {"step": cls}
        axis = opts.get("Axis")
        for key, value in opts.items():
            if key in ("Start", "End"):
                # ReferenceTest chemotoolsPositions: with an Axis the nearest
                # variable (1-based), PositionUnits "index"; 0-based here.
                index = nearest(axis, value) + 1 if axis is not None else value
                step[key] = index - 1 if index > 0 else index
            else:
                step[key] = value
        step["PositionUnits"] = "index"
        out.append(case(f"upstream {c['name']}", {"file": "tests/fixtures/upstream_reference.json", "case": c["name"],
                                                  "pythonClass": c["pythonClass"]},
                        step, c["Xtrain"], c["Xtest"], c["expectedTest"], c["absoluteTolerance"],
                        trainExpected=c["expectedTrain"]))
    return out


def minmax_cases(root):
    eco = json.loads((root / "tests" / "fixtures" / "ecosystem_reference.json").read_text())["scaler"]
    src = Source(root, "EcosystemCompanionTest.m")
    pin = src.pin("scalerKeepsCalibrationLimitsAndConstantColumns",
                  "model = patworks.preprocessing.MinMaxScaler(FeatureRange=[-1 2]).fit(source.X);",
                  "testCase.verifyEqual(result,source.transformed,AbsTol=2e-13);",
                  "testCase.verifyEqual(model.Scale,source.scale.',AbsTol=2e-13);",
                  "testCase.verifyEqual(model.Offset,source.offset.',AbsTol=2e-13);")
    return [
        case("MinMaxScaler FeatureRange=[-1 2] (scikit-learn)", pin | {"fixture": "tests/fixtures/ecosystem_reference.json"},
             {"step": "MinMaxScaler", "FeatureRange": [-1, 2]}, eco["X"], eco["XTest"], eco["transformed"], 2e-13,
             state={"scale": column(eco["scale"]), "offset": column(eco["offset"]), "scaleTol": 2e-13}),
        case("MinMaxScaler clipped (scikit-learn)", src.pin(
            "scalerClippingMatchesSklearn",
            "model = patworks.preprocessing.MinMaxScaler(FeatureRange=[-1 2],Clip=true).fit(source.X);",
            "testCase.verifyEqual(model.transform(source.XTest),source.clipped,AbsTol=2e-13);")
             | {"fixture": "tests/fixtures/ecosystem_reference.json"},
             {"step": "MinMaxScaler", "FeatureRange": [-1, 2], "Clip": True}, eco["X"], eco["XTest"], eco["clipped"],
             2e-13),
        case("MinMaxScaler equal limits refused", src.pin(
            "invalidCompanionOptionsFailClearly",
            "testCase.verifyError(@() patworks.preprocessing.MinMaxScaler(FeatureRange=[1 1]), ...",
            "'patworks:preprocessing:InvalidRange');"),
             {"step": "MinMaxScaler", "FeatureRange": [1, 1]}, [[1, 2]],
             error={"id": "patworks:preprocessing:InvalidRange", "at": "parse"}),
    ]


# ------------------------------------------------------------------ GroupCenter

def group_cases(root):
    src = Source(root, "CenteringScalingTest.m")
    X = np.array([[1, 3], [3, 1], [9, 5], [12, 5], [15, 5]], float)
    scale = np.sqrt(np.array([20, 2]) / 3)
    cases = [{
        "name": "centroid of class means, pooled within-class scale",
        "source": src.pin("centroidWeightsClassesAndPoolsWithinClassVariation",
                          "X = [1 3;3 1;9 5;12 5;15 5];",
                          "labels = struct('GroupLabels',[\"a\";\"a\";\"b\";\"b\";\"b\"]);",
                          "f = patworks.preprocessing.GroupCenter(Mode=\"centroid\",PooledScale=true).fit(X,Metadata=labels);",
                          "expectedScale = sqrt([20 2]/3);",
                          "t.verifyEqual(f.Centroid,[7 3.5]);",
                          "t.verifyEqual(f.Scale,expectedScale,AbsTol=1e-13);",
                          "t.verifyEqual(f.transform([8 2]),[1 -1.5]./expectedScale,AbsTol=1e-12);"),
        "options": {"mode": "centroid", "pooledScale": True}, "X": X.tolist(), "groups": ["a", "a", "b", "b", "b"],
        "query": [[8, 2]], "queryGroups": None, "Y": rows(np.array([1, -1.5]) / scale), "absTol": 1e-12,
        "state": {"centroid": [7, 3.5], "scale": scale.tolist(), "scaleTol": 1e-13},
    }]
    pin = src.pin("withinGroupCenterPreservesKnownOffsets",
                  "X = [1 3;3 1;5 11;7 13];",
                  "labels = struct('Batch',[1;1;3;3]);",
                  "testMetadata = struct('Batch',[3;1]);",
                  "Y = f.transform([7 13;4 1],Metadata=testMetadata);",
                  "t.verifyEqual(Y,[1 1;2 -1]);",
                  "t.verifyError(@() f.transform([8 8],Metadata=struct('Batch',2)),'patworks:preprocessing:UnseenGroup');",
                  "t.verifyError(@() f.transform([8 8]),'patworks:preprocessing:MissingGroupLabels');")
    X = [[1, 3], [3, 1], [5, 11], [7, 13]]
    cases.append({"name": "within: each row minus its group's calibration mean", "source": pin, "options": {},
                  "X": X, "groups": [1, 1, 3, 3], "query": [[7, 13], [4, 1]], "queryGroups": [3, 1],
                  "Y": [[1, 1], [2, -1]], "absTol": 0.0})
    cases.append({"name": "within: an unseen group is refused", "source": pin, "options": {}, "X": X,
                  "groups": [1, 1, 3, 3], "query": [[8, 8]], "queryGroups": [2],
                  "error": "patworks:preprocessing:UnseenGroup"})
    cases.append({"name": "within: labels are needed", "source": pin, "options": {}, "X": X, "groups": [1, 1, 3, 3],
                  "query": [[8, 8]], "queryGroups": None, "error": "patworks:preprocessing:MissingGroupLabels"})
    cases.append({"name": "unseen group falls back to the centroid", "source": src.pin(
        "unseenGroupCanUseAnExplicitCalibrationCentroid",
        "f = patworks.preprocessing.GroupCenter(UnseenGroup=\"centroid\").fit([1 3;3 1;10 10], ...",
        "Metadata=struct('GroupLabels',[1;1;3]));",
        "t.verifyEqual(f.transform([8 9],Metadata=struct('GroupLabels',2)),[2 3]);"),
        "options": {"unseenGroup": "centroid"}, "X": [[1, 3], [3, 1], [10, 10]], "groups": [1, 1, 3],
        "query": [[8, 9]], "queryGroups": [2], "Y": [[2, 3]], "absTol": 0.0})
    instruments = ["A", "B"] * 4
    Xcv = np.column_stack([np.arange(1, 9), np.mod(np.arange(1, 9), 3) + 2]).astype(float)
    cases.append({"name": "fold-local group means", "source": src.pin(
        "crossValidationSlicesGroupMetadataInTrainAndPrediction",
        "instruments = [\"A\";\"B\";\"A\";\"B\";\"A\";\"B\";\"A\";\"B\"];",
        "X = [(1:8)',mod((1:8)',3)+2];",
        "t.verifyEqual(r.FittedModels{1}.Steps{1}.GroupMeans,[mean(X([5 7],:));mean(X([6 8],:))]);",
        "t.verifyEqual(r.FittedModels{2}.Steps{1}.GroupMeans,[mean(X([1 3],:));mean(X([2 4],:))]);"),
        "options": {}, "X": Xcv.tolist(), "groups": instruments, "folds": [0, 0, 0, 0, 1, 1, 1, 1],
        "foldMeans": [[Xcv[[4, 6]].mean(axis=0).tolist(), Xcv[[5, 7]].mean(axis=0).tolist()],
                      [Xcv[[0, 2]].mean(axis=0).tolist(), Xcv[[1, 3]].mean(axis=0).tolist()]]})
    return cases


# ------------------------------------------------------------------ FittedImputer

def imputer_cases(root):
    src = Source(root, "MissingDataExpansionTest.m")
    nan = None
    cases = [
        {"name": "training means fill, observed values kept", "source": src.pin(
            "observedValuesArePreservedAndTrainingMeansAreFixed",
            "fitted=template.fit([1 10;3 NaN;5 30]);",
            "actual=fitted.transform([NaN 1000;100 NaN]);",
            "testCase.verifyEqual(actual,[3 1000;100 20]);",
            "testCase.verifyEqual(fitted.Statistics,[3 20]);"),
         "options": {}, "X": [[1, 10], [3, nan], [5, 30]], "query": [[nan, 1000], [100, nan]],
         "Y": [[3, 1000], [100, 20]], "statistics": [3, 20]},
    ]
    pin = src.pin("medianAndConstantStrategiesHaveIndependentTruth",
                  "[1 2;3 4;100 NaN]);",
                  "constantStep=fit(patworks.preprocessing.FittedImputer(Strategy=\"constant\",FillValue=-1), ...",
                  "testCase.verifyEqual(medianStep.transform([NaN NaN]),[3 3]);",
                  "testCase.verifyEqual(constantStep.transform([NaN NaN]),[-1 -1]);")
    cases.append({"name": "median strategy", "source": pin, "options": {"strategy": "median"},
                  "X": [[1, 2], [3, 4], [100, nan]], "query": [[nan, nan]], "Y": [[3, 3]]})
    cases.append({"name": "constant strategy", "source": pin, "options": {"strategy": "constant", "fillValue": -1},
                  "X": [[1, 2], [3, 4], [100, nan]], "query": [[nan, nan]], "Y": [[-1, -1]]})
    cases.append({"name": "an all-missing column needs a fallback", "source": src.pin(
        "allMissingCalibrationColumnsFailByDefault",
        "testCase.verifyError(@() template.fit([1 NaN;3 NaN]), ...",
        "'patworks:preprocessing:AllMissingColumn');"),
        "options": {}, "X": [[1, nan], [3, nan]], "error": "patworks:preprocessing:AllMissingColumn"})
    cases.append({"name": "explicit constant for an all-missing column", "source": src.pin(
        "explicitEmptyColumnFallbackIsFixed",
        "AllMissing=\"constant\",FillValue=-7),[1 NaN;3 NaN]);",
        "testCase.verifyEqual(fitted.transform([NaN NaN]),[2 -7]);"),
        "options": {"allMissing": "constant", "fillValue": -7}, "X": [[1, nan], [3, nan]], "query": [[nan, nan]],
        "Y": [[2, -7]]})
    cases.append({"name": "infinity is not missing", "source": src.pin(
        "infinityIsNotTreatedAsMissing",
        "testCase.verifyError(@() template.fit([1 Inf;3 5]), ...",
        "'patworks:preprocessing:InvalidMissingData');"),
        "options": {}, "X": [[1, "Infinity"], [3, 5]], "error": "patworks:preprocessing:InvalidMissingData"})
    src = Source(root, "MissingDataTest.m")
    positions = np.array([400, 410, 425, 450, 480, 500, 530, 545], float)
    row = 2 * positions + 1
    gapped = [None if k in (1, 3, 4, 6) else v for k, v in enumerate(row.tolist())]
    pin = src.pin("interpolationRecoversALinearRow",
                  "positions = [400 410 425 450 480 500 530 545];",
                  "row = 2 * positions + 1;",
                  "gapped([2 4 5 7]) = NaN;",
                  "testCase.verifyEqual(filled, row, AbsTol=1e-10);",
                  "uniform = 3 * (1:6) - 2;",
                  "gappedUniform([3 4]) = NaN;",
                  "descending = fliplr(positions);",
                  "fliplr(row), AbsTol=1e-10);")
    cases.append({"name": "interpolate on the axis", "source": pin, "options": {"strategy": "interpolate"},
                  "X": [gapped], "axis": positions.tolist(), "query": [gapped], "Y": [row.tolist()], "absTol": 1e-10})
    uniform = 3 * np.arange(1, 7) - 2.0
    gu = [None if k in (2, 3) else v for k, v in enumerate(uniform.tolist())]
    cases.append({"name": "interpolate on an index axis", "source": pin, "options": {"strategy": "interpolate"},
                  "X": [gu], "query": [gu], "Y": [uniform.tolist()], "absTol": 1e-12})
    cases.append({"name": "interpolate on a descending axis", "source": pin, "options": {"strategy": "interpolate"},
                  "X": [gapped[::-1]], "axis": positions[::-1].tolist(), "query": [gapped[::-1]],
                  "Y": [row[::-1].tolist()], "absTol": 1e-10})
    pin = src.pin("interpolationUsesNearestValueAtTheEnds",
                  "gapped = [NaN NaN 3 4 NaN 8 NaN];",
                  "testCase.verifyEqual(transform(imputer, gapped), [3 3 3 4 6 8 8], AbsTol=1e-12);",
                  "testCase.verifyEqual(transform(imputer, [NaN 5 NaN NaN NaN NaN NaN]), repmat(5, 1, 7));")
    g = [nan, nan, 3, 4, nan, 8, nan]
    cases.append({"name": "interpolate: nearest value at the ends", "source": pin,
                  "options": {"strategy": "interpolate"}, "X": [g],
                  "query": [g, [nan, 5, nan, nan, nan, nan, nan]], "Y": [[3, 3, 3, 4, 6, 8, 8], [5] * 7],
                  "absTol": 1e-12})
    cases.append({"name": "interpolate learns nothing from calibration", "source": src.pin(
        "interpolationLearnsNothingFromCalibration",
        "calibration = [1 NaN 3; 100 200 300];",
        "row = [10 NaN 30];",
        "testCase.verifyEqual(transform(a, row), [10 20 30]);"),
        "options": {"strategy": "interpolate"}, "X": [[1, nan, 3], [100, 200, 300]], "query": [[10, nan, 30]],
        "Y": [[10, 20, 30]]})
    pin = src.pin("interpolationOfAnEmptyRowNeedsAFallback",
                  "imputer = fit(patworks.preprocessing.FittedImputer(Strategy=\"interpolate\"), [1 2 3]);",
                  "'patworks:preprocessing:AllMissingRow');",
                  "AllMissing=\"constant\", FillValue=-1), [1 2 3]);",
                  "testCase.verifyEqual(transform(fallback, [NaN NaN NaN]), [-1 -1 -1]);")
    cases.append({"name": "interpolate: an empty row needs a fallback", "source": pin,
                  "options": {"strategy": "interpolate"}, "X": [[1, 2, 3]], "query": [[nan, nan, nan]],
                  "error": "patworks:preprocessing:AllMissingRow"})
    cases.append({"name": "interpolate: constant fallback", "source": pin,
                  "options": {"strategy": "interpolate", "allMissing": "constant", "fillValue": -1},
                  "X": [[1, 2, 3]], "query": [[nan, nan, nan]], "Y": [[-1, -1, -1]]})
    for c in cases:
        c.setdefault("absTol", 0.0)
    return cases


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "generator": "tools/extract_scalers_fixtures.py",
        "note": "0-based variable indices; see the generator's docstring for the conventions.",
        "steps": centering_cases(root) + baseline_cases(root) + upstream_cases(root) + minmax_cases(root),
        "crossValidation": centering_cv_cases(root),
        "reports": report_cases(root),
        "groupCenter": group_cases(root),
        "imputer": imputer_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parent.parent / "crates/patworks-core/tests/fixtures/scalers_patworks.json"
    text = json.dumps(out, separators=(",", ":"), allow_nan=False)
    target.write_text(text + "\n")
    print(f"wrote {target.name}: {len(out['steps'])} step, {len(out['crossValidation'])} cross-validation, "
          f"{len(out['reports'])} report, {len(out['groupCenter'])} GroupCenter and {len(out['imputer'])} "
          f"FittedImputer cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

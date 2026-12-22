#!/usr/bin/env python3
"""Copy the numeric cases of PATworks' metrics tests into one JSON fixture.

    python3 -I tools/extract_metrics_fixtures.py /path/to/patworks

PATworks has no JSON oracle for its regression metrics: their reference
values are written into the MATLAB tests. This script transcribes the cases
the port can run (inputs, options, expected values, tolerances, error
identifiers) and pins each to its source: every case lists MATLAB lines that
must occur verbatim in the test file (the line numbers are recorded), so an
upstream change to a case stops the script instead of leaving a stale
fixture. Expected values are the tests' own expressions evaluated in Python
(`1-16/5`, `sqrt(1.8)`, ...). Two tests compute their expectation from
MATLAB's `RandStream('mt19937ar', 'Seed', s)`; that stream is NumPy's
`RandomState` (seed 0 read as 5489) and `randi(imax)` is `ceil(imax*rand)`,
so the hand resampling of those tests is redone here exactly as written.

Sources in the PATworks repository (tests/):
  RegressionStatisticsTest.m    regressionStatistics: summary, batches,
                                bootstrap intervals, errors
  SpecimenRegressionTest.m      regressionStatistics: specimens, scans,
                                conditions, repeatability, errors
  SepSyxSlopeReportingTest.m    sep, syx, slope and their agreement with
                                regressionStatistics; edge cases
  MetricsTest.m                 weighted mse/rmse/mae/r2, conventions,
                                invalid weights and responses, definition
  MetricScaleStabilityTest.m    every statistic at extreme units, common and
                                error offsets, shrunk predictions, missing
                                pairs, repeatability, conventions
  NumericalSentinelTest.m       the agreement statistics' two tests
  RPDTest.m, RPDStagesTest.m    rpd and rpdsep: closed forms, details,
                                undefined cases, missing pairs
The sections "agreement" (one data set, the expected value of several
statistics per response) and "rpd" (values and details) hold the last three.
Not transcribed: cases that need MATLAB's randn (the random-scatter and
estimator-diagnostics tests), plots, inspectors, reports and classification.

Writes crates/patworks-core/tests/fixtures/metrics_patworks.json (NaN as
null, infinities as text), read by
crates/patworks-core/tests/metrics_reference.rs, tools/check_wasm.mjs and
tools/check_metrics.mjs.
"""
import json
import math
import pathlib
import re
import subprocess
import sys

import numpy as np

NAN = math.nan
REALMAX = sys.float_info.max


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if re.search(rf"function (\w+ = )?{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def labels(values):
    """MATLAB string() of numeric labels as written in the tests (integers)."""
    return [str(v) if isinstance(v, str) else str(int(v)) for v in values]


def column(values):
    return [[v] for v in values]


def check(table, column_, expected, abs_tol=0.0, where=None, rel_tol=0.0):
    out = {"table": table, "column": column_, "expected": expected, "absTol": abs_tol}
    if rel_tol:
        out["relTol"] = rel_tol
    if where:
        out["where"] = where
    return out


def matlab_stream(seed):
    return np.random.RandomState(5489 if seed == 0 else seed)


def interp_percentile(sorted_values, positions):
    """interp1(1:B, sorted, positions) for 1-based positions."""
    grid = np.arange(1, len(sorted_values) + 1)
    return np.interp(positions, grid, sorted_values).tolist()


def regression_statistics_cases(root):
    src = Source(root, "RegressionStatisticsTest.m")
    spec = Source(root, "SpecimenRegressionTest.m")
    cases = []

    y = np.column_stack([np.arange(1, 5), np.arange(2, 6)]).astype(float)
    p = np.column_stack([y[:, 0] + 2, 3 * y[:, 1] - 4])
    rmse_identity = None  # checked in the runner: RMSE^2 = Bias^2 + (N-1)/N SEP^2
    cases.append({
        "name": "knownOffsetAndSlopeForTwoResponses",
        "source": src.pin("knownOffsetAndSlopeForTwoResponses",
                          "y = [(1:4)',(2:5)'];", "p = [y(:,1)+2,3*y(:,2)-4];",
                          'ResponseNames=["mass","strength"]',
                          "testCase.verifyEqual(t.Slope,[1;3],AbsTol=1e-12);",
                          "testCase.verifyEqual(t.Intercept,[2;-4],AbsTol=1e-12);",
                          "testCase.verifyEqual(t.Bias,[2;3]);",
                          "testCase.verifyEqual(t.SEP(1),0);",
                          "testCase.verifyEqual(t.Syx,[0;0],AbsTol=1e-12);",
                          "testCase.verifyEqual(t.R2(1),1-16/5,AbsTol=1e-12);",
                          "testCase.verifyEqual(t.RMSE.^2,t.Bias.^2+(t.N-1)./t.N.*t.SEP.^2,AbsTol=1e-12);",
                          "testCase.verifyEmpty(r.Intervals);"),
        "observed": y.tolist(), "predicted": p.tolist(),
        "options": {"responseNames": ["mass", "strength"]},
        "checks": [
            check("summary", "response", ["mass", "strength"]),
            check("summary", "slope", [1, 3], 1e-12),
            check("summary", "intercept", [2, -4], 1e-12),
            check("summary", "bias", [2, 3]),
            check("summary", "sep", [0], where={"response": "mass"}),
            check("summary", "syx", [0, 0], 1e-12),
            check("summary", "r2", [1 - 16 / 5], 1e-12, where={"response": "mass"}),
        ],
        "rmseIdentity": 1e-12,
        "rows": {"intervals": 0},
    })
    del rmse_identity

    y = [[1, 2], [2, NAN], [3, 2], [4, 1], [5, NAN]]
    p = [[2, 3], [NAN, 7], [4, 5], [6, 1], [6, NAN]]
    cases.append({
        "name": "missingPairsAndDegenerateCohortsAreExplicit",
        "source": src.pin("missingPairsAndDegenerateCohortsAreExplicit",
                          "y = [1 2;2 NaN;3 2;4 1;5 NaN];", "p = [2 3;NaN 7;4 5;6 1;6 NaN];",
                          'cohorts = ["train";"train";"train";"test";"blank"];',
                          "Cohorts=cohorts,Batches=[1;1;2;1;1]",
                          "testCase.verifyEqual(train.N,[2;2]);",
                          "testCase.verifyEqual(train.MissingPairs,[1;1]);",
                          "testCase.verifyEqual(train.NumBatches,[2;2]);",
                          "isnan(train.Slope(2)) && isnan(train.Intercept(2)) && isnan(train.R2(2))",
                          'testCase.verifyTrue(all(isnan(t.SEP(t.Cohort=="test"))));',
                          "testCase.verifyEqual(missing.N,0);",
                          "testCase.verifyEqual(height(r.ByBatch),8);"),
        "observed": y, "predicted": p,
        "options": {"cohorts": ["train", "train", "train", "test", "blank"], "batches": labels([1, 1, 2, 1, 1])},
        "checks": [
            check("summary", "n", [2, 2], where={"cohort": "train"}),
            check("summary", "missingPairs", [1, 1], where={"cohort": "train"}),
            check("summary", "numBatches", [2, 2], where={"cohort": "train"}),
            check("summary", "slope", [NAN], where={"cohort": "train", "response": "Response 2"}),
            check("summary", "intercept", [NAN], where={"cohort": "train", "response": "Response 2"}),
            check("summary", "r2", [NAN], where={"cohort": "train", "response": "Response 2"}),
            check("summary", "sep", [NAN, NAN], where={"cohort": "test"}),
            check("summary", "n", [0], where={"cohort": "blank", "response": "Response 2"}),
        ] + [check("summary", m, [NAN], where={"cohort": "blank", "response": "Response 2"})
             for m in ["rmse", "mae", "bias", "sep", "syx", "r2", "slope", "intercept"]],
        "rows": {"byBatch": 8},
    })

    # wholeBatchBootstrapMatchesHandResamplingAndPreservesRNG, redone with the stream.
    seed, replicates = 10, 99
    draws = np.ceil(2 * matlab_stream(seed).random_sample(2 * replicates)).reshape(replicates, 2)
    picked_b = (draws == 2).sum(axis=1)
    possible = np.array([0, 36 / 5, 12])
    sampled = np.sort(possible[picked_b])
    bounds = interp_percentile(sampled, 1 + (replicates - 1) * np.array([0.1, 0.9]))
    cases.append({
        "name": "wholeBatchBootstrapMatchesHandResamplingAndPreservesRNG",
        "source": src.pin("wholeBatchBootstrapMatchesHandResamplingAndPreservesRNG",
                          "y = (1:5)';", "p = y+[0;0;12;12;12];", "seed = 10;", "B = 99;",
                          'Batches=["A";"A";"B";"B";"B"]', "NumBootstraps=B,Confidence=.80,Seed=seed);",
                          "draws = randi(local,2,2,B);", "pickedB = sum(draws==2,1);",
                          "possible = [0,36/5,12];",
                          "testCase.verifyEqual(interval.Estimate,36/5,AbsTol=1e-12);",
                          "interp1(1:B,sampled,1+(B-1)*[.1 .9]),AbsTol=1e-12);",
                          "testCase.verifyEqual(interval.ValidReplicates,B);",
                          "testCase.verifyEqual(r.ByBatch.Bias,[0;12]);",
                          "testCase.verifyEqual(r.ByBatch.N,[2;3]);"),
        "observed": column([1, 2, 3, 4, 5]), "predicted": column([1, 2, 15, 16, 17]),
        "options": {"batches": ["A", "A", "B", "B", "B"], "numBootstraps": replicates, "confidence": 0.8, "seed": seed},
        "checks": [
            check("intervals", "estimate", [36 / 5], 1e-12, where={"metric": "bias"}),
            check("intervals", "lower", [bounds[0]], 1e-12, where={"metric": "bias"}),
            check("intervals", "upper", [bounds[1]], 1e-12, where={"metric": "bias"}),
            check("intervals", "validReplicates", [replicates], where={"metric": "bias"}),
            check("byBatch", "bias", [0, 12]),
            check("byBatch", "n", [2, 3]),
        ],
    })

    cases.append({
        "name": "oneContributingBatchCannotSupplyAnInterval",
        "source": src.pin("oneContributingBatchCannotSupplyAnInterval",
                          "regressionStatistics([1;2;3;4],[0;3;NaN;NaN], ...",
                          "Batches=[1;1;2;2],NumBootstraps=5);",
                          "testCase.verifyEqual(r.Summary.NumBatches,1);",
                          "testCase.verifyEqual(r.Intervals.ValidReplicates,zeros(9,1));",
                          "testCase.verifyTrue(all(isnan(r.Intervals.Lower)));"),
        "observed": column([1, 2, 3, 4]), "predicted": column([0, 3, NAN, NAN]),
        "options": {"batches": labels([1, 1, 2, 2]), "numBootstraps": 5},
        "checks": [
            check("summary", "numBatches", [1]),
            check("intervals", "validReplicates", [0] * 9),
            check("intervals", "lower", [NAN] * 9),
        ],
    })

    # singularResamplesAreCountedPerStatistic: a replicate drawing one batch
    # twice has a constant reference, so its slope is undefined.
    seed, replicates = 71, 75
    draws = np.ceil(2 * matlab_stream(seed).random_sample(2 * replicates)).reshape(replicates, 2)
    mixed = int(np.sum(draws[:, 0] != draws[:, 1]))
    cases.append({
        "name": "singularResamplesAreCountedPerStatistic",
        "source": src.pin("singularResamplesAreCountedPerStatistic",
                          "y = [0;0;1;1];", "regressionStatistics(y,2*y+1,Batches=[1;1;2;2], ...",
                          "NumBootstraps=75,Seed=71);",
                          "testCase.verifyGreaterThan(slope.ValidReplicates,2);",
                          "testCase.verifyLessThan(slope.ValidReplicates,75);",
                          "testCase.verifyEqual([slope.Estimate slope.Lower slope.Upper],[2 2 2],AbsTol=1e-12);",
                          'testCase.verifyEqual(r.Intervals.ValidReplicates(r.Intervals.Metric=="Bias"),75);'),
        "observed": column([0, 0, 1, 1]), "predicted": column([1, 1, 3, 3]),
        "options": {"batches": labels([1, 1, 2, 2]), "numBootstraps": replicates, "seed": seed},
        "checks": [
            check("intervals", "estimate", [2], 1e-12, where={"metric": "slope"}),
            check("intervals", "lower", [2], 1e-12, where={"metric": "slope"}),
            check("intervals", "upper", [2], 1e-12, where={"metric": "slope"}),
            # The test asserts 2 < count < 75; the stream gives this count.
            check("intervals", "validReplicates", [mixed], where={"metric": "slope"}),
            check("intervals", "validReplicates", [replicates], where={"metric": "bias"}),
        ],
        "derived": f"slope ValidReplicates = {mixed}: replicates whose two draws differ (MATLAB stream, seed 71)",
    })

    cases.append({
        "name": "bootstrapRequiresBatches",
        "source": src.pin("bootstrapRequiresBatchesAndMatchingRows",
                          "regressionStatistics((1:4)',(1:4)',NumBootstraps=5), ...",
                          "'patworks:metrics:ValidationBootstrap');"),
        "observed": column([1, 2, 3, 4]), "predicted": column([1, 2, 3, 4]),
        "options": {"numBootstraps": 5}, "error": "patworks:metrics:ValidationBootstrap",
    })
    cases.append({
        "name": "bootstrapRequiresMatchingRows",
        "source": src.pin("bootstrapRequiresBatchesAndMatchingRows",
                          'regressionStatistics((1:4)\',(1:4)\',Batches=["A","B"]), ...',
                          "'patworks:metrics:ValidationLabels');"),
        "observed": column([1, 2, 3, 4]), "predicted": column([1, 2, 3, 4]),
        "options": {"batches": ["A", "B"]}, "error": "patworks:metrics:ValidationLabels",
    })
    cases.append({
        "name": "plotReturnsOriginalRowIdentities (residuals and ByBatch)",
        "source": src.pin("plotReturnsOriginalRowIdentitiesAndConsistentBatchColors",
                          "regressionStatistics([1;2;NaN;4],[0;2;3;6], ...",
                          'Cohorts=["holdout";"train";"train";"holdout"],Batches=["B";"A";"B";"A"],ResponseNames="mass");',
                          "testCase.verifyEqual(v.Points(1).YData(:),[-1;2]);"),
        "observed": column([1, 2, NAN, 4]), "predicted": column([0, 2, 3, 6]),
        "options": {"cohorts": ["holdout", "train", "train", "holdout"], "batches": ["B", "A", "B", "A"],
                    "responseNames": ["mass"]},
        "residuals": [-1, 0, NAN, 2],
        "checks": [check("summary", "cohort", ["holdout", "train"])],
    })

    # SpecimenRegressionTest
    ids = labels([1] * 9 + [2])
    y = [5] * 9 + [8]
    p = [6] * 9 + [11]
    cases.append({
        "name": "unequalScanCountsHaveEqualSpecimenWeights",
        "source": spec.pin("unequalScanCountsHaveEqualSpecimenWeights",
                           "id=[ones(9,1);2]; y=[5*ones(9,1);8]; p=y+[ones(9,1);3];",
                           "t.verifyEqual(s.Summary.RMSE,sqrt(1.8),AbsTol=1e-12);",
                           "t.verifyEqual(s.SpecimenSummary.RMSE,sqrt(5),AbsTol=1e-12);",
                           "t.verifyEqual(s.SpecimenSummary.Bias,2);",
                           "t.verifyEqual(s.SpecimenMeans.Scans,[9;1]);",
                           "t.verifyEqual(s.SpecimenMeans.MeanPrediction,[6;11]);",
                           "t.verifyEqual(s.Repeatability.PooledSD,0);",
                           "t.verifyEqual(s.Repeatability.DegreesOfFreedom,8);"),
        "observed": column(y), "predicted": column(p), "options": {"specimenIds": ids},
        "checks": [
            check("summary", "rmse", [math.sqrt(1.8)], 1e-12),
            check("specimenSummary", "rmse", [math.sqrt(5)], 1e-12),
            check("specimenSummary", "bias", [2]),
            check("specimenMeans", "scans", [9, 1]),
            check("specimenMeans", "meanPrediction", [6, 11]),
            check("repeatability", "pooledSd", [0]),
            check("repeatability", "degreesOfFreedom", [8]),
        ],
    })
    extra = [10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 2, 3, 4, 5, 6, 7, 8, 9]
    cases.append({
        "name": "unequalScanCountsHaveEqualSpecimenWeights (reordered, rows repeated)",
        "source": spec.pin("unequalScanCountsHaveEqualSpecimenWeights",
                           "extra=[10;1;2;3;4;5;6;7;8;9;1;2;3;4;5;6;7;8;9];",
                           "t.verifyEqual(r.SpecimenSummary,s.SpecimenSummary);"),
        "observed": column([y[k - 1] for k in extra]), "predicted": column([p[k - 1] for k in extra]),
        "options": {"specimenIds": [ids[k - 1] for k in extra]},
        "checks": [
            check("specimenSummary", "rmse", [math.sqrt(5)], 1e-12),
            check("specimenSummary", "bias", [2]),
            check("specimenSummary", "n", [2]),
        ],
    })
    cases.append({
        "name": "repeatabilitySeparatesBatchesAndConditions",
        "source": spec.pin("repeatabilitySeparatesBatchesAndConditions",
                           "y=ones(8,1);", "p=[1;3;7;7;5;9;4;12];", "SpecimenIDs=[1;1;1;1;2;2;2;3], ...",
                           "Batches=[1;1;2;2;1;1;1;2], ...",
                           'Conditions=["static";"static";"static";"static";"static";"static";"moving";"moving"]);',
                           't.verifyEqual(s.Repeatability.Condition,["static";"moving"]);',
                           "t.verifyEqual(s.Repeatability.DegreesOfFreedom,[3;0]);",
                           "t.verifyEqual(s.Repeatability.WithinSumSquares,[10;0]);",
                           "t.verifyEqual(s.Repeatability.ReplicatedSets,[3;0]);",
                           "t.verifyEqual(s.Repeatability.PooledSD(1),sqrt(10/3),AbsTol=1e-12);",
                           "t.verifyTrue(isnan(s.Repeatability.PooledSD(2)));"),
        "observed": column([1] * 8), "predicted": column([1, 3, 7, 7, 5, 9, 4, 12]),
        "options": {"specimenIds": labels([1, 1, 1, 1, 2, 2, 2, 3]), "batches": labels([1, 1, 2, 2, 1, 1, 1, 2]),
                    "conditions": ["static"] * 6 + ["moving"] * 2},
        "checks": [
            check("repeatability", "condition", ["static", "moving"]),
            check("repeatability", "degreesOfFreedom", [3, 0]),
            check("repeatability", "withinSumSquares", [10, 0]),
            check("repeatability", "replicatedSets", [3, 0]),
            check("repeatability", "pooledSd", [math.sqrt(10 / 3), NAN], 1e-12),
        ],
    })
    cases.append({
        "name": "missingResponsesAndReusedIDsAcrossCohorts",
        "source": spec.pin("missingResponsesAndReusedIDsAcrossCohorts",
                           "y=[1 NaN;1 4;8 6;NaN 6]; p=[2 100;4 NaN;8 7;8 5];",
                           "SpecimenIDs=ones(4,1), ...",
                           'ScanIDs=[1;2;1;2],Cohorts=["A";"A";"B";"B"],ResponseNames=["x","y"]);',
                           "t.verifyEqual(s.SpecimenMeans.ValidPairs,[2;1;0;2]);",
                           "t.verifyEqual(s.SpecimenMeans.MeanPrediction,[3;8;NaN;6]);",
                           "t.verifyEqual(s.SpecimenMeans.Observed,[1;8;4;6]);",
                           "t.verifyEqual(s.SpecimenSummary.N,[1;0;1;1]);"),
        "observed": [[1, NAN], [1, 4], [8, 6], [NAN, 6]], "predicted": [[2, 100], [4, NAN], [8, 7], [8, 5]],
        "options": {"specimenIds": labels([1] * 4), "scanIds": labels([1, 2, 1, 2]), "cohorts": ["A", "A", "B", "B"],
                    "responseNames": ["x", "y"]},
        "checks": [
            check("specimenMeans", "validPairs", [2, 1, 0, 2]),
            check("specimenMeans", "meanPrediction", [3, 8, NAN, 6]),
            check("specimenMeans", "observed", [1, 8, 4, 6]),
            check("specimenSummary", "n", [1, 0, 1, 1]),
        ],
    })
    cases.append({
        "name": "rejectsInconsistentReferencesEvenWhenAPredictionIsMissing",
        "source": spec.pin("rejectsInconsistentReferencesEvenWhenAPredictionIsMissing",
                           "regressionStatistics([1;2],[NaN;2],SpecimenIDs=[1;1])",
                           "'patworks:metrics:SpecimenReference');"),
        "observed": column([1, 2]), "predicted": column([NAN, 2]),
        "options": {"specimenIds": labels([1, 1])}, "error": "patworks:metrics:SpecimenReference",
    })
    cases.append({
        "name": "rejectsRepeatedPhysicalScanInOneCohort",
        "source": spec.pin("rejectsRepeatedPhysicalScanInOneCohort",
                           "regressionStatistics([1;1],[1;2], ...",
                           'SpecimenIDs=["A";"A"],ScanIDs=[7;7]),\'patworks:metrics:DuplicateScans\');'),
        "observed": column([1, 1]), "predicted": column([1, 2]),
        "options": {"specimenIds": ["A", "A"], "scanIds": labels([7, 7])}, "error": "patworks:metrics:DuplicateScans",
    })
    cases.append({
        "name": "conditionsRequireSpecimens",
        "source": spec.pin("rejectsRepeatedPhysicalScanInOneCohort",
                           "Conditions=[1;2]),'patworks:metrics:ValidationSpecimens');"),
        "observed": column([1, 1]), "predicted": column([1, 2]),
        "options": {"conditions": labels([1, 2])}, "error": "patworks:metrics:ValidationSpecimens",
    })

    sep = Source(root, "SepSyxSlopeReportingTest.m")
    cases.append({
        "name": "pureOffsetSeparatesBiasFromSEPSyxAndSlope (regressionStatistics)",
        "source": sep.pin("pureOffsetSeparatesBiasFromSEPSyxAndSlope",
                          "y = [1; 2; 3; 4; 5];", "p = y + 0.5;",
                          "testCase.verifyEqual(stats.Summary.Bias, 0.5, AbsTol=1e-15);",
                          "testCase.verifyEqual(stats.Summary.SEP, 0, AbsTol=1e-15);",
                          "testCase.verifyEqual(stats.Summary.Syx, 0, AbsTol=1e-15);",
                          "testCase.verifyEqual(stats.Summary.Slope, 1, AbsTol=1e-15);",
                          "testCase.verifyEqual(stats.Summary.Intercept, 0.5, AbsTol=1e-15);"),
        "observed": column([1, 2, 3, 4, 5]), "predicted": column([1.5, 2.5, 3.5, 4.5, 5.5]), "options": {},
        "checks": [check("summary", m, [v], 1e-15) for m, v in
                   [("bias", 0.5), ("sep", 0), ("syx", 0), ("slope", 1), ("intercept", 0.5)]],
    })

    scale = Source(root, "MetricScaleStabilityTest.m")
    x, p = FIXTURE
    unit = np.array([1e-170, 1e160, 1e-12])
    y, q = np.outer(x, unit), np.outer(p, unit)
    y[1, 0] = NAN
    q[4, 1] = NAN
    full = closed_forms(1.0)
    r = math.sqrt
    wanted = {
        "rmse": [r(7 / 6), r(4 / 3), full["rmse"]], "mae": [5 / 6, 1, full["mae"]],
        "bias": [1 / 2, 1 / 3, full["bias"]], "sep": [r(11 / 10), r(22 / 15), full["sep"]],
        "syx": [r(179 / 140), r(295 / 161), full["syx"]], "intercept": [19 / 35, 54 / 161, full["intercept"]],
    }
    cases.append({
        "name": "missingPairsUseSeparateMasksPerResponse",
        "source": scale.pin("missingPairsUseSeparateMasksPerResponse",
                            "unit = [1e-170 1e160 1e-12];", "y(2,1) = NaN;", "q(5,2) = NaN;",
                            "testCase.verifyEqual(s.N,[6;6;7]);", "testCase.verifyEqual(s.MissingPairs,[1;1;0]);",
                            "rmse = [sqrt(7/6); sqrt(4/3); full.rmse];", "mae = [5/6; 1; full.mae];",
                            "bias = [1/2; 1/3; full.bias];", "sep = [sqrt(11/10); sqrt(22/15); full.sep];",
                            "syx = [sqrt(179/140); sqrt(295/161); full.syx];",
                            "intercept = [19/35; 54/161; full.intercept];",
                            "[rmse mae bias sep syx intercept],RelTol=1e-13);",
                            "testCase.verifyEqual(s.R2,[7/10; 113/161; full.r2],AbsTol=1e-13);",
                            "testCase.verifyEqual(s.Slope,[61/70; 163/161; full.slope],AbsTol=1e-13);"),
        "observed": y.tolist(), "predicted": q.tolist(), "options": {},
        "checks": [check("summary", "n", [6, 6, 7]), check("summary", "missingPairs", [1, 1, 0])]
        + [check("summary", k, (np.array(v) * unit).tolist(), rel_tol=1e-13) for k, v in wanted.items()]
        + [check("summary", "r2", [7 / 10, 113 / 161, 5 / 7], 1e-13),
           check("summary", "slope", [61 / 70, 163 / 161, 1], 1e-13)],
    })
    src = scale.pin("repeatabilityPoolsWithoutOverflow", "y = [1;1;2;2];", "p = [1.125;0.875;2.25;1.75];",
                    "id = [1;1;2;2];", "for s = [1 1e-170 1e160]",
                    "testCase.verifyEqual(r.DegreesOfFreedom,2);",
                    "testCase.verifyEqual(r.PooledSD,s*sqrt(5/64),sprintf('multiplier %g',s),RelTol=1e-13);")
    for s in [1, 1e-170, 1e160]:
        cases.append({
            "name": f"repeatabilityPoolsWithoutOverflow (multiplier {s:g})", "source": src,
            "observed": column([s * v for v in [1, 1, 2, 2]]),
            "predicted": column([s * v for v in [1.125, 0.875, 2.25, 1.75]]),
            "options": {"specimenIds": labels([1, 1, 2, 2])},
            "checks": [check("repeatability", "degreesOfFreedom", [2]),
                       check("repeatability", "pooledSd", [s * math.sqrt(5 / 64)], rel_tol=1e-13)],
        })
    c = 1e12
    scans = c + np.array([1.13, 0.91, 1.02, 2.27, 1.71, 2.05])
    shifted = scans - c
    ss = float(sum(np.sum((g - g.mean()) ** 2) for g in (shifted[:3], shifted[3:])))
    cases.append({
        "name": "repeatabilityPoolsWithoutOverflow (offset 1e12)",
        "source": scale.pin("repeatabilityPoolsWithoutOverflow", "c = 1e12;", "reference = c+[1;1;1;2;2;2];",
                            "scans = c+[1.13;0.91;1.02;2.27;1.71;2.05];", "shifted = scans-c;",
                            "testCase.verifyEqual(r.DegreesOfFreedom,4);",
                            "testCase.verifyEqual(r.WithinSumSquares,ss,RelTol=1e-12);",
                            "testCase.verifyEqual(r.PooledSD,sqrt(ss/4),RelTol=1e-12);"),
        "observed": column((c + np.array([1.0, 1, 1, 2, 2, 2])).tolist()), "predicted": column(scans.tolist()),
        "options": {"specimenIds": labels([1, 1, 1, 2, 2, 2])},
        "checks": [check("repeatability", "degreesOfFreedom", [4]),
                   check("repeatability", "withinSumSquares", [ss], rel_tol=1e-12),
                   check("repeatability", "pooledSd", [math.sqrt(ss / 4)], rel_tol=1e-12)],
    })

    stages = Source(root, "RPDStagesTest.m")
    cases.append({
        "name": "missingPairsAreRemovedPerResponseBeforeComputingBothTerms",
        "source": stages.pin("missingPairsAreRemovedPerResponseBeforeComputingBothTerms",
                             "y=[1 NaN;2 20;3 30;99 40];", "p=[2 5;3 21;4 31;NaN 41];",
                             "testCase.verifyEqual(r.Summary.N,[3;3]);",
                             "testCase.verifyEqual(r.Summary.RPD,[1;10],AbsTol=1e-12);",
                             "testCase.verifyEqual(r.Summary.ReferenceSD,[1;10],AbsTol=1e-12);"),
        "observed": [[1, NAN], [2, 20], [3, 30], [99, 40]], "predicted": [[2, 5], [3, 21], [4, 31], [NAN, 41]],
        "options": {},
        "checks": [check("summary", "n", [3, 3]), check("summary", "rpd", [1, 10], 1e-12),
                   check("summary", "referenceSD", [1, 10], 1e-12)],
    })
    return cases


# MetricScaleStabilityTest.fixture and its closed forms.
FIXTURE = (np.arange(-3.0, 4), np.arange(-3.0, 4) + [1, -1, 0, 2, 0, -1, 1])


def closed_forms(s):
    """MetricScaleStabilityTest.exact(s)."""
    return {"rmse": s * math.sqrt(8 / 7), "mse": (s * s) * (8 / 7), "mae": s * 6 / 7, "bias": s * 2 / 7,
            "sep": s * math.sqrt(26 / 21), "r2": 5 / 7, "slope": 1, "intercept": s * 2 / 7,
            "syx": s * math.sqrt(52 / 35)}


def closed_forms_weighted(s):
    """MetricScaleStabilityTest.exactWeighted(s)."""
    return {"rmse": s * math.sqrt(9 / 5), "mse": (s * s) * (9 / 5), "mae": s * 6 / 5,
            "sep": s * math.sqrt(29 / 20), "r2": 269 / 449, "slope": 441 / 449, "syx": s * math.sqrt(867 / 449)}


def textbook(y, q):
    """MetricScaleStabilityTest.textbook(y, q)."""
    dy, dp = y - np.mean(y), q - np.mean(q)
    b = np.sum(dy * dp) / np.sum(dy ** 2)
    return {"r2": 1 - np.sum((q - y) ** 2) / np.sum(dy ** 2), "slope": b,
            "syx": np.sqrt(np.sum((dp - b * dy) ** 2) / (len(y) - 2)), "intercept": np.mean(q) - b * np.mean(y)}


def agreement_cases(root):
    """Statistics of one data set: expected[metric] per response, with the
    test's tolerances (a value passes within absTol or relTol, as in
    verifyEqual). Bias and intercept are the report's (regressionStatistics,
    predictionMetrics); without weights the runners also check the report."""
    scale = Source(root, "MetricScaleStabilityTest.m")
    sentinel = Source(root, "NumericalSentinelTest.m")
    cases = []

    def case(name, source, y, q, expected, weights=None, report_only=(), **tolerances):
        y, q = np.asarray(y, float), np.asarray(q, float)
        y, q = (m.reshape(len(m), -1).tolist() for m in (y, q))
        checks = {}
        for metric, value in expected.items():
            abs_tol, rel_tol = tolerances[metric] if metric in tolerances else tolerances["default"]
            checks[metric] = {"expected": np.atleast_1d(value).tolist(), "absTol": abs_tol, "relTol": rel_tol}
        entry = {"name": name, "source": source, "truth": y, "prediction": q, "weights": weights, "checks": checks}
        if report_only:
            entry["reportOnly"] = True
        cases.append(entry)

    x, p = FIXTURE
    unit_free = {"r2": (1e-13, 0), "slope": (1e-13, 0), "default": (0, 1e-13)}
    multipliers = "multiplier = struct('one',1,'micro',1e-12,'tera',1e12,'tiny',1e-170,'huge',1e160)"
    if multipliers not in "\n".join(scale.lines):
        sys.exit("MetricScaleStabilityTest: the multipliers changed")
    src = scale.pin("exact", "v = struct('rmse',s*sqrt(8/7),'mse',(s^2)*(8/7),'mae',s*6/7,'bias',s*2/7, ...",
                    "'sep',s*sqrt(26/21),'r2',5/7,'slope',1,'intercept',s*2/7,'syx',s*sqrt(52/35));",
                    "testCase.verifyEqual(actual,expected,label,AbsTol=1e-13);",
                    "testCase.verifyEqual(actual,expected,label,RelTol=1e-13);", "SampleWeights=3*ones(7,1)),want,name, ...")
    weighted = scale.pin("exactWeighted", "v = struct('rmse',s*sqrt(9/5),'mse',(s^2)*(9/5),'mae',s*6/5, ...",
                         "'sep',s*sqrt(29/20),'r2',269/449,'slope',441/449,'syx',s*sqrt(867/449));",
                         "w = [2;1;0;3;1;1;2];")
    for s in [1, 1e-12, 1e12, 1e-170, 1e160]:
        case(f"units {s:g}", src, s * x, s * p, closed_forms(s), **unit_free)
        case(f"units {s:g}, equal weights", src, s * x, s * p, closed_forms(s), weights=[3] * 7, **unit_free)
        case(f"units {s:g}, weighted", weighted, s * x, s * p, closed_forms_weighted(s),
             weights=[2, 1, 0, 3, 1, 1, 2], **unit_free)

    design = np.column_stack([np.ones(7), x])
    coefficients = np.linalg.lstsq(design, p, rcond=None)[0]
    qr = {"rmse": np.linalg.norm(p - x) / math.sqrt(7), "r2": 1 - np.linalg.norm(p - x) ** 2 / np.linalg.norm(x) ** 2,
          "slope": coefficients[1], "syx": np.linalg.norm(p - design @ coefficients) / math.sqrt(5),
          "sep": np.std(p - x, ddof=1)}
    src = sentinel.pin("agreementLineIgnoresACommonOffset", "expected = norm(p-design*(design\\p))/sqrt(5);",
                       "for offset = [1e8 1e12 1e15]", "sprintf('syx, offset %g',offset),AbsTol=1e-10);")
    for offset in [1e8, 1e12, 1e15]:
        case(f"sentinel, common offset {offset:g}", src, x + offset, p + offset, {"syx": qr["syx"]}, default=(1e-10, 0))
    src = sentinel.pin("agreementStatisticsFollowTheUnits", "x = (-3:3)';", "p = x+[1;-1;0;2;0;-1;1];",
                       "testCase.verifyEqual(actual,expected,AbsTol=1e-11);",
                       "testCase.verifyEqual(reported,expected,AbsTol=1e-11);")
    for s in [1e-170, 1e160]:
        # The test divides by s before its AbsTol: here the tolerance times s.
        scaled = {k: (1e-11 * s, 0) for k in ["rmse", "syx", "sep"]}
        case(f"sentinel, units {s:g}", src, s * x, s * p, {k: v * s if k in scaled else v for k, v in qr.items()},
             default=(1e-11, 0), **scaled)

    x = np.array([-0.31, -0.17, -0.05, 0.02, 0.13, 0.22, 0.36])
    e = np.array([0.11, -0.07, 0.03, 0.19, -0.02, -0.13, 0.08])
    data = ["x = [-0.31;-0.17;-0.05;0.02;0.13;0.22;0.36];", "e = [0.11;-0.07;0.03;0.19;-0.02;-0.13;0.08];"]
    src = scale.pin("commonOffsetDoesNotCancel", *data, "y = offset+x;", "q = offset+(x+e);",
                    "want = MetricScaleStabilityTest.textbook(y-offset,q-offset);",
                    "sprintf('%s at offset %g',name,offset),AbsTol=1e-13);",
                    "sprintf('syx at offset %g',offset),RelTol=1e-12);")
    for offset in [1e12, 1e15]:
        y, q = offset + x, offset + (x + e)
        want = textbook(y - offset, q - offset)
        case(f"common offset {offset:g}", src, y, q, {k: want[k] for k in ["r2", "slope", "syx"]},
             syx=(0, 1e-12), default=(1e-13, 0))
    src = scale.pin("offsetErrorsKeepTheirSpread", *data, "q = offset+(gain*x+e);", "errors = q-x;",
                    "want = std(errors-offset);", "testCase.verifyEqual(patworks.metrics.sep(x,q),want,RelTol=1e-12);",
                    "expected = MetricScaleStabilityTest.textbook(x,q-offset);", "interceptTol = 4*eps(offset);",
                    "testCase.verifyEqual(patworks.metrics.slope(x,q),expected.slope,RelTol=1e-12);",
                    "testCase.verifyEqual(patworks.metrics.syx(x,q),expected.syx,RelTol=1e-12);",
                    "testCase.verifyEqual(s.Intercept,offset+expected.intercept,AbsTol=interceptTol);")
    for offset in [1e12, 1e15]:
        for gain in [0.8, 1]:
            q = offset + (gain * x + e)
            want = textbook(x, q - offset)
            case(f"error offset {offset:g}, gain {gain:g}", src, x, q,
                 {"sep": np.std((q - x) - offset, ddof=1), "slope": want["slope"], "syx": want["syx"],
                  "intercept": offset + want["intercept"]},
                 intercept=(4 * math.ulp(offset), 0), default=(0, 1e-12))
    x, p = FIXTURE
    src = scale.pin("shrunkPredictionsKeepTheirSlope", "y = x+shift;", "q = shrink*p;",
                    "testCase.verifyEqual(patworks.metrics.slope(y,q),shrink,RelTol=1e-12);",
                    "testCase.verifyEqual(patworks.metrics.syx(y,q),shrink*sqrt(52/35),RelTol=1e-12);",
                    "testCase.verifyEqual(s.Intercept,shrink*2/7-shrink*shift,RelTol=1e-10);",
                    "testCase.verifyEqual(patworks.metrics.r2(y,q),1-(sum((q-y).^2))/28,RelTol=1e-12);")
    for shrink in [1e-9, 1e-12]:
        for shift in [0, 1e12]:
            y, q = x + shift, shrink * p
            case(f"shrunk {shrink:g}, shift {shift:g}", src, y, q,
                 {"slope": shrink, "syx": shrink * math.sqrt(52 / 35), "intercept": shrink * 2 / 7 - shrink * shift,
                  "r2": 1 - np.sum((q - y) ** 2) / 28}, intercept=(0, 1e-10), default=(0, 1e-12))

    src = scale.pin("standardDeviationsAreNeverComplex", "y = [1;2;4];", "p = [1.5;1;5];",
                    "w = [10;1;1];", "testCase.verifyTrue(isreal(m.LineSD) && isnan(m.LineSD));",
                    "sd = sqrt(sum(wn.*(err-sum(wn.*err)).^2)*nEff/(nEff-1));",
                    "testCase.verifyEqual(m.ErrorSD,sd,RelTol=1e-13);", "SampleWeights=[100;1;1]);",
                    "testCase.verifyTrue(isreal(value) && isnan(value));")
    y, p2, w = np.array([1.0, 2, 4]), np.array([1.5, 1, 5]), np.array([10.0, 1, 1])
    wn = w / np.sum(w)
    n_eff = 1 / np.sum(wn ** 2)
    err = p2 - y
    sd = np.sqrt(np.sum(wn * (err - np.sum(wn * err)) ** 2) * n_eff / (n_eff - 1))
    case("nEff between 1 and 2", src, y, p2, {"syx": NAN, "sep": sd}, weights=[10, 1, 1], default=(0, 1e-13))
    case("nEff just above 1", src, y, p2, {"syx": NAN}, weights=[100, 1, 1], default=(0, 0))

    src = scale.pin("responsesOfDifferentScalesKeepTheirOwnExponent", "scales = [1e-170 1e160 1 1e-12];",
                    "y = [x*scales(1), x*scales(2), x+1e15, x*scales(4)];",
                    "q = [p*scales(1), p*scales(2), p+1e15, p*scales(4)];",
                    "testCase.verifyEqual(d.PerOutput./unit,repmat(want.(name),1,4),char(name),RelTol=1e-13);",
                    "testCase.verifyEqual(d.PerOutput,repmat(want.(name),1,4),char(name),AbsTol=1e-13);")
    unit = np.array([1e-170, 1e160, 1, 1e-12])
    y = np.column_stack([x * unit[0], x * unit[1], x + 1e15, x * unit[3]])
    q = np.column_stack([p * unit[0], p * unit[1], p + 1e15, p * unit[3]])
    want = closed_forms(1.0)
    case("responses of different scales", src, y, q,
         {**{k: want[k] * unit for k in ["rmse", "mae", "sep", "syx"]},
          **{k: [want[k]] * 4 for k in ["r2", "slope"]}}, **unit_free)

    src = scale.pin("conventionsSurviveTheRescale", "for s = [1 1e-170 1e160]",
                    "testCase.verifyEqual(patworks.metrics.r2(s*[5;5;5],s*[5;5;5]),1);",
                    "testCase.verifyEqual(patworks.metrics.r2(s*[5;5;5],s*[4;5;6]),0);",
                    "testCase.verifyTrue(isnan(patworks.metrics.slope(s*[5;5;5],s*[4;5;6])));",
                    "testCase.verifyTrue(isnan(patworks.metrics.syx(s*[1;2],s*[1;3])));",
                    "testCase.verifyTrue(isnan(patworks.metrics.sep(s,2*s)));",
                    "testCase.verifyEqual(patworks.metrics.sep(s*[1;2;3],s*[2;3;4]),0,AbsTol=1e-14*s);",
                    "testCase.verifyEqual(patworks.metrics.syx(s*[1;2;3],s*[3;5;7]),0,AbsTol=1e-14*s);",
                    "testCase.verifyEqual(patworks.metrics.slope(s*[1;2;3],s*[3;5;7]),2,AbsTol=1e-15);",
                    "testCase.verifyTrue(isnan(t.R2) && isnan(t.Slope) && isnan(t.Intercept) && isnan(t.Syx));",
                    "testCase.verifyEqual(t.Bias,0,AbsTol=1e-14*s);")
    for s in [1, 1e-170, 1e160]:
        def v(*values):
            return s * np.array(values, float)
        tiny = (1e-14 * s, 0)
        # R2 of a constant reference is 1 or 0 in evaluate, NaN in the report.
        case(f"constant exact, units {s:g}", src, v(5, 5, 5), v(5, 5, 5), {"r2": 1}, default=(0, 0))
        case(f"constant, units {s:g}", src, v(5, 5, 5), v(4, 5, 6), {"r2": 0, "slope": NAN}, default=(0, 0))
        case(f"constant report, units {s:g}", src, v(5, 5, 5), v(4, 5, 6),
             {"r2": NAN, "slope": NAN, "intercept": NAN, "syx": NAN, "bias": 0}, report_only=True, bias=tiny,
             default=(0, 0))
        case(f"n = 2, units {s:g}", src, v(1, 2), v(1, 3), {"syx": NAN}, default=(0, 0))
        case(f"n = 1, units {s:g}", src, v(1), v(2), {"sep": NAN}, default=(0, 0))
        case(f"pure offset, units {s:g}", src, v(1, 2, 3), v(2, 3, 4), {"sep": 0}, default=tiny)
        case(f"exact line, units {s:g}", src, v(1, 2, 3), v(3, 5, 7), {"syx": 0, "slope": 2}, syx=tiny,
             default=(1e-15, 0))
    return cases


def rpd_cases(root):
    """patworks.metrics.rpd and evaluate(Metric="rpd...") with details."""
    test = Source(root, "RPDTest.m")
    stages = Source(root, "RPDStagesTest.m")
    cases = []

    def case(name, source, y, p, metric="rpd", weights=None, error=None, tol=(0, 0), **expected):
        y, p = np.asarray(y, float), np.asarray(p, float)
        y, p = (m.reshape(len(m), -1).tolist() for m in (y, p))
        entry = {"name": name, "source": source, "metric": metric, "truth": y, "prediction": p, "weights": weights}
        if error:
            entry["error"] = error
        else:
            entry.update({"expected": expected, "absTol": tol[0], "relTol": tol[1]})
        cases.append(entry)

    i = np.arange(1.0, 41)
    y = 3 + np.sin(i / 3) + 0.1 * i
    p = y + 0.05 * np.cos(7 * i) + 0.01
    sd, rmse = np.std(y, ddof=1), np.sqrt(np.mean((p - y) ** 2))
    src = test.pin("ordinaryDataEqualsStdOverRmse", "i = (1:40)';", "y = 3+sin(i/3)+0.1*i;",
                   "p = y+0.05*cos(7*i)+0.01;",
                   "testCase.verifyEqual(value,std(y)/sqrt(mean((p-y).^2)),RelTol=1e-15);",
                   "std(y)/std(p-y),RelTol=1e-15);")
    # sin and cos are the platform's here, so inputs (stored as decimals)
    # are the same for both sides; the expectation is NumPy's.
    case("std over rmse", src, y, p, tol=(0, 1e-15), value=sd / rmse, referenceSD=[sd], predictionError=[rmse])
    case("std over sep", src, y, p, "rpdsep", tol=(0, 1e-15), value=sd / np.std(p - y, ddof=1))
    i = np.arange(1.0, 31)
    y = np.round(1024 * np.sin(i / 5)) / 1024
    p = y + np.round(10 * np.cos(i)) / 1024
    base = np.std(y, ddof=1) / np.sqrt(np.mean((p - y) ** 2))
    src = test.pin("largeCommonOffsetDoesNotCancel", "y = round(1024*sin(i/5))/1024;",
                   "p = y+round(10*cos(i))/1024;",
                   "testCase.verifyEqual(patworks.metrics.rpd(y+2^30,p+2^30),base,RelTol=1e-14);",
                   "testCase.verifyEqual(patworks.metrics.rpd(y*2^-600,p*2^-600),base,RelTol=1e-14);")
    case("offset 2^30", src, y + 2.0 ** 30, p + 2.0 ** 30, tol=(0, 1e-14), value=base)
    case("units 2^-600", src, y * 2.0 ** -600, p * 2.0 ** -600, tol=(0, 1e-14), value=base)
    src = test.pin("spreadAndBiasAreDistinguishable", "y = [1 2 3];", "p = [2 3 4];",
                   "testCase.verifyEqual(r,1,AbsTol=1e-14);", "testCase.verifyEqual(d.ReferenceSD,1,AbsTol=1e-14);",
                   "testCase.verifyEqual(d.PredictionError,1,AbsTol=1e-14);",
                   'testCase.verifyEqual(d.Direction,"maximize");', 'testCase.verifyEqual(d.Denominator,"rmse");',
                   'testCase.verifyEqual(patworks.metrics.rpd(y,p,Denominator="sep"),Inf);')
    case("pure bias", src, [1, 2, 3], [2, 3, 4], tol=(1e-14, 0), value=1, referenceSD=[1], predictionError=[1],
         direction="maximize", denominator="rmse")
    case("pure bias, sep", src, [1, 2, 3], [2, 3, 4], "rpdsep", value=math.inf, denominator="sep")
    src = test.pin("weightsAndOutputsHaveIndependentUnits", "y = [1;2;4;8];", "p = y+[1;0;-1;2];", "w = [1;2;0;3];",
                   "mu = (1+2*2+3*8)/6;", "sd = sqrt(((1-mu)^2+2*(2-mu)^2+3*(8-mu)^2)/(6-14/6));",
                   "goal = sd/sqrt(13/6);", "patworks.metrics.rpd([y,10*y],[p,10*y+20*(p-y)],SampleWeights=w);",
                   "testCase.verifyEqual(d.PerOutput,[goal,goal/2],RelTol=1e-13);",
                   "testCase.verifyEqual(r,0.75*goal,RelTol=1e-13);",
                   "testCase.verifyEqual(d.PositiveWeightCount,3);")
    y = np.array([1.0, 2, 4, 8])
    p = y + [1, 0, -1, 2]
    mu = (1 + 2 * 2 + 3 * 8) / 6
    goal = math.sqrt(((1 - mu) ** 2 + 2 * (2 - mu) ** 2 + 3 * (8 - mu) ** 2) / (6 - 14 / 6)) / math.sqrt(13 / 6)
    case("weighted, two responses", src, np.column_stack([y, 10 * y]), np.column_stack([p, 10 * y + 20 * (p - y)]),
         weights=[1, 2, 0, 3], tol=(0, 1e-13), value=0.75 * goal, perOutput=[goal, goal / 2], positiveWeightCount=3)
    case("rpdsep", src, y, p, "rpdsep", tol=(0, 1e-13), value=np.std(y, ddof=1) / np.std(p - y, ddof=1))
    src = test.pin("rescalingByLargeAndSmallFactorsPreservesRPD", "y = [1;2;3]*[1e200 1e-200];",
                   "p = [2;3;4]*[1e200 1e-200];", "testCase.verifyEqual(d.PerOutput,[1 1],AbsTol=1e-14);")
    case("units 1e200 and 1e-200", src, np.outer([1, 2, 3], [1e200, 1e-200]), np.outer([2, 3, 4], [1e200, 1e-200]),
         tol=(1e-14, 0), perOutput=[1, 1])
    src = test.pin("zeroAndUndefinedCasesAreExplicit",
                   "testCase.verifyTrue(isnan(patworks.metrics.rpd(2,2)));",
                   "testCase.verifyTrue(isnan(patworks.metrics.rpd([2;2],[2;2])));",
                   "testCase.verifyEqual(patworks.metrics.rpd([1;2],[1;2]),Inf);",
                   "testCase.verifyEqual(patworks.metrics.rpd([2;2],[1;3]),0);",
                   "testCase.verifyTrue(isnan(patworks.metrics.rpd([1;2],[2;3],SampleWeights=[1;0])));",
                   "testCase.verifyError(@() patworks.metrics.rpd([1;NaN],[2;3]), ...")
    case("one sample", src, [2], [2], value=NAN)
    case("constant, exact", src, [2, 2], [2, 2], value=NAN)
    case("zero error", src, [1, 2], [1, 2], value=math.inf)
    case("constant with errors", src, [2, 2], [1, 3], value=0)
    case("one positive weight", src, [1, 2], [2, 3], weights=[1, 0], value=NAN)
    case("missing value", src, [1, NAN], [2, 3], error="patworks:metrics:InvalidResponses")
    src = stages.pin("sampleSDUsesNMinusOneWhileRMSEUsesN", "y = [1;2;3];", "p = y+1;",
                     '[r,d] = patworks.metrics.evaluate(y,p,Metric="RPDP");',
                     "testCase.verifyEqual(r,1,AbsTol=1e-14);", 'testCase.verifyEqual(d.Label,"RPDP");',
                     'testCase.verifyEqual(patworks.metrics.evaluate(y,p,Metric="RPDC"),r);',
                     'testCase.verifyEqual(patworks.metrics.evaluate(y,p,Metric="RPDCV"),r);')
    for name in ["RPDP", "RPDC", "RPDCV"]:
        case(f"label {name}", src, [1, 2, 3], [2, 3, 4], name, tol=(1e-14, 0), value=1, referenceSD=[1],
             predictionError=[1], label=name)
    return cases


def evaluate_cases(root):
    sep = Source(root, "SepSyxSlopeReportingTest.m")
    met = Source(root, "MetricsTest.m")
    cases = []

    def case(name, source, metric, truth, prediction, expected=None, abs_tol=0.0, rel_tol=0.0, weights=None,
             error=None, **extra):
        entry = {"name": name, "source": source, "metric": metric, "truth": truth, "prediction": prediction,
                 "weights": weights}
        if error:
            entry["error"] = error
        else:
            entry.update({"expected": expected, "absTol": abs_tol, "relTol": rel_tol})
        entry.update(extra)
        cases.append(entry)

    y, offset, scaled = column([1, 2, 3, 4, 5]), column([1.5, 2.5, 3.5, 4.5, 5.5]), column([1.2, 2.4, 3.6, 4.8, 6.0])
    src = sep.pin("pureOffsetSeparatesBiasFromSEPSyxAndSlope", "y = [1; 2; 3; 4; 5];", "p = y + 0.5;",
                  "testCase.verifyEqual(patworks.metrics.rmse(y, p), 0.5, AbsTol=1e-15);",
                  "testCase.verifyEqual(patworks.metrics.sep(y, p), 0, AbsTol=1e-15);",
                  "testCase.verifyEqual(patworks.metrics.syx(y, p), 0, AbsTol=1e-15);",
                  "testCase.verifyEqual(patworks.metrics.slope(y, p), 1, AbsTol=1e-15);")
    for metric, value in [("rmse", 0.5), ("sep", 0), ("syx", 0), ("slope", 1)]:
        case(f"pure offset: {metric}", src, metric, y, offset, value, 1e-15)
    src = sep.pin("pureMultiplicativeSlopeHasZeroSyxAndNonzeroSEP", "p = 1.2 * y;",
                  "testCase.verifyEqual(patworks.metrics.slope(y, p), 1.2, AbsTol=1e-15);",
                  "testCase.verifyEqual(patworks.metrics.syx(y, p), 0, AbsTol=1e-14);")
    case("pure slope: slope", src, "slope", y, scaled, 1.2, 1e-15)
    case("pure slope: syx", src, "syx", y, scaled, 0, 1e-14)
    src = sep.pin("randomScatterMultiResponseAndEdgeCasesMatchDefinitions",
                  "testCase.verifyTrue(isnan(patworks.metrics.sep(1, 2)));",
                  "testCase.verifyTrue(isnan(patworks.metrics.slope(1, 2)));",
                  "testCase.verifyTrue(isnan(patworks.metrics.syx([1; 2], [1.1; 2.2])));",
                  "testCase.verifyEqual(patworks.metrics.sep([1; 2], [1.1; 2.3]), std([0.1; 0.3], 0), AbsTol=1e-15);",
                  "testCase.verifyTrue(isnan(patworks.metrics.slope([5; 5; 5], [4; 5; 6])));",
                  "testCase.verifyTrue(isnan(patworks.metrics.syx([5; 5; 5], [4; 5; 6])));",
                  "testCase.verifyTrue(isnan(patworks.metrics.sep([1 2], [1 3], VectorAsSamples=false)));")
    case("n = 1: sep", src, "sep", [[1]], [[2]], NAN)
    case("n = 1: slope", src, "slope", [[1]], [[2]], NAN)
    case("n = 2: syx", src, "syx", column([1, 2]), column([1.1, 2.2]), NAN)
    case("n = 2: sep", src, "sep", column([1, 2]), column([1.1, 2.3]), float(np.std([0.1, 0.3], ddof=1)), 1e-15)
    case("constant y: slope", src, "slope", column([5, 5, 5]), column([4, 5, 6]), NAN)
    case("constant y: syx", src, "syx", column([5, 5, 5]), column([4, 5, 6]), NAN)
    case("one sample, two responses: sep", src, "sep", [[1, 2]], [[1, 3]], NAN)

    src = met.pin("weightedMultiresponseErrorsUseDocumentedAveraging",
                  "truth = [1 2;3 4;5 8];", "prediction = truth+[1 4;2 0;3 -2];", "weights = [1;2;1];",
                  "truth,prediction,SampleWeights=weights),4.75,AbsTol=1e-14);",
                  "testCase.verifyEqual(rmse,mean(sqrt([4.5 5])),AbsTol=1e-14);",
                  "testCase.verifyEqual(details.PerOutput,sqrt([4.5 5]),AbsTol=1e-14);",
                  "truth,prediction,SampleWeights=weights),1.75,AbsTol=1e-14);",
                  "testCase.verifyEqual(details.TotalWeight,4,AbsTol=1e-14);")
    truth = [[1, 2], [3, 4], [5, 8]]
    prediction = (np.array(truth) + [[1, 4], [2, 0], [3, -2]]).tolist()
    w = [1, 2, 1]
    case("weighted two responses: mse", src, "mse", truth, prediction, 4.75, 1e-14, weights=w)
    case("weighted two responses: rmse", src, "rmse", truth, prediction, float(np.mean(np.sqrt([4.5, 5]))), 1e-14,
         weights=w, perOutput=np.sqrt([4.5, 5]).tolist(), totalWeight=4)
    case("weighted two responses: mae", src, "mae", truth, prediction, 1.75, 1e-14, weights=w)
    src = met.pin("vectorsIgnoreOrientationAndCalculateInDouble",
                  "value = patworks.metrics.rmse(single([1 3 5]),single([2;4;4]));",
                  "testCase.verifyEqual(value,1,AbsTol=1e-14);")
    case("vectors as one response: rmse", src, "rmse", column([1, 3, 5]), column([2, 4, 4]), 1, 1e-14)
    src = met.pin("rmseAvoidsOverflowOfIntermediateSquaredErrors",
                  "value = patworks.metrics.rmse([0;0],[1e200;1e200]);",
                  "testCase.verifyEqual(value,1e200,RelTol=5e-15,AbsTol=0);")
    case("rmse without overflow", src, "rmse", column([0, 0]), column([1e200, 1e200]), 1e200, 0, 5e-15)
    src = met.pin("weightedR2UsesWeightedTargetMean", "value = patworks.metrics.r2([1;3;5],[2;4;4], ...",
                  "SampleWeights=[1;2;1]);", "testCase.verifyEqual(value,.5,AbsTol=1e-14);")
    case("weighted r2", src, "r2", column([1, 3, 5]), column([2, 4, 4]), 0.5, 1e-14, weights=[1, 2, 1])
    src = met.pin("constantTargetsHaveFiniteExplicitConvention", "[1 5;2 5;3 5],[1 4;2 4;3 4]);",
                  "testCase.verifyEqual(value,.5,AbsTol=1e-14);",
                  "testCase.verifyEqual(details.PerOutput,[1 0],AbsTol=1e-14);",
                  "testCase.verifyEqual(patworks.metrics.r2([5;5],[5;5]), ...")
    case("constant reference: r2 1 and 0", src, "r2", [[1, 5], [2, 5], [3, 5]], [[1, 4], [2, 4], [3, 4]], 0.5, 1e-14,
         perOutput=[1, 0])
    case("constant reference, exact: r2", src, "r2", column([5, 5]), column([5, 5]), 1, 1e-14)
    src = met.pin("singleEffectiveSampleHasUndefinedR2",
                  "value = patworks.metrics.r2([1;2],[1;2],SampleWeights=[1;0]);",
                  "testCase.verifyTrue(isnan(value));")
    case("one positive weight: r2", src, "r2", column([1, 2]), column([1, 2]), NAN, weights=[1, 0])
    src = met.pin("zeroWeightsExcludeRowsFromNumericErrors", "value = patworks.metrics.mae([0;0;0],[0;100;0], ...",
                  "SampleWeights=[1;0;1]);", "testCase.verifyEqual(value,0,AbsTol=1e-14);")
    case("zero weight excludes a row: mae", src, "mae", column([0, 0, 0]), column([0, 100, 0]), 0, 1e-14,
         weights=[1, 0, 1])
    src = met.pin("zeroWeightRowsCannotOverflowAnOtherwiseFiniteMetric",
                  "value = patworks.metrics.mse([0;-realmax;0],[0;realmax;0], ...",
                  "SampleWeights=[1;0;1]);", "testCase.verifyEqual(value,0,AbsTol=1e-14);")
    case("zero weight row cannot overflow: mse", src, "mse", column([0, -REALMAX, 0]), column([0, REALMAX, 0]), 0,
         1e-14, weights=[1, 0, 1])
    src = met.pin("constantDetectionIsIndependentOfWeightedMeanRounding",
                  "value = patworks.metrics.r2(repmat(.1,3,1),zeros(3,1), ...", "SampleWeights=[1;2;4]);",
                  "testCase.verifyEqual(value,0,AbsTol=1e-14);")
    case("constant 0.1 under weights: r2", src, "r2", column([0.1] * 3), column([0] * 3), 0, 1e-14,
         weights=[1, 2, 4])
    src = met.pin("matrixOrientationPreservesOneRowMultipleResponses",
                  "[value,details] = patworks.metrics.rmse([0 0],[1 3], ...",
                  "testCase.verifyEqual(value,2,AbsTol=1e-14);",
                  "testCase.verifyEqual(details.PerOutput,[1 3],AbsTol=1e-14);",
                  "testCase.verifyEqual(details.SampleCount,1);",
                  "testCase.verifyTrue(isnan(patworks.metrics.r2([1 2],[1 2], ...")
    case("one sample, two responses: rmse", src, "rmse", [[0, 0]], [[1, 3]], 2, 1e-14, perOutput=[1, 3],
         sampleCount=1)
    case("one sample, two responses: r2", src, "r2", [[1, 2]], [[1, 2]], NAN)
    src = met.pin("rejectsInvalidWeights", "[1;2;3],[1;2;3],SampleWeights=invalidWeights), ...",
                  "'patworks:metrics:InvalidWeights');")
    for label, weights in [("negative", [1, -1, 1]), ("allZero", [0, 0, 0]), ("wrongCount", [1, 2])]:
        case(f"invalid weights ({label})", src, "rmse", column([1, 2, 3]), column([1, 2, 3]), weights=weights,
             error="patworks:metrics:InvalidWeights")
    src = met.pin("rejectsNonfiniteAndMisalignedRegressionResponses",
                  "testCase.verifyError(@() patworks.metrics.rmse([1;NaN],[1;2]), ...",
                  "'patworks:metrics:InvalidResponses');",
                  "testCase.verifyError(@() patworks.metrics.mae(ones(3,2),ones(3,1)), ...",
                  "'patworks:metrics:PredictionSize');")
    case("NaN reference", src, "rmse", column([1, NAN]), column([1, 2]), error="patworks:metrics:InvalidResponses")
    case("sizes differ", src, "mae", [[1, 1]] * 3, column([1, 1, 1]), error="patworks:metrics:PredictionSize")
    return cases


def definition_cases(root):
    met = Source(root, "MetricsTest.m")
    sep = Source(root, "SepSyxSlopeReportingTest.m")
    src = met.pin("caseInsensitiveMetricDefinitionsHaveCorrectDirections",
                  "errorMetric = patworks.metrics.definition('RMSE');",
                  "classMetric = patworks.metrics.definition('BALANCEDACCURACY');",
                  'testCase.verifyEqual(errorMetric.Direction,"minimize");',
                  'testCase.verifyEqual(classMetric.Name,"balancedAccuracy");',
                  'testCase.verifyEqual(classMetric.Direction,"maximize");',
                  'testCase.verifyEqual(classMetric.Task,"classification");',
                  "testCase.verifyError(@() patworks.metrics.definition('notAMetric'), ...",
                  "'patworks:metrics:UnknownMetric');")
    src2 = sep.pin("randomScatterMultiResponseAndEdgeCasesMatchDefinitions",
                   'testCase.verifyEqual(patworks.metrics.definition("sep").Direction, "minimize");',
                   'testCase.verifyEqual(patworks.metrics.definition("syx").Direction, "minimize");',
                   'testCase.verifyEqual(patworks.metrics.definition("slope").Task, "regression");')
    # Direction of rpd: RPDTest.spreadAndBiasAreDistinguishable.
    src3 = Source(root, "RPDStagesTest.m").pin("sampleSDUsesNMinusOneWhileRMSEUsesN",
                                               '[r,d] = patworks.metrics.evaluate(y,p,Metric="RPDP");',
                                               'Metric="RPDC"),r);', 'Metric="RPDCV"),r);')
    return [
        {"source": src, "name": "RMSE", "expected": {"direction": "minimize"}},
        {"source": src, "name": "BALANCEDACCURACY",
         "expected": {"name": "balancedAccuracy", "direction": "maximize", "task": "classification"}},
        {"source": src, "name": "notAMetric", "error": "patworks:metrics:UnknownMetric"},
        {"source": src2, "name": "sep", "expected": {"direction": "minimize"}},
        {"source": src2, "name": "syx", "expected": {"direction": "minimize"}},
        {"source": src2, "name": "slope", "expected": {"task": "regression"}},
        {"source": src3, "name": "RPDP", "expected": {"name": "rpd", "task": "regression", "direction": "maximize"}},
        {"source": src3, "name": "RPDCV", "expected": {"name": "rpd"}},
        {"source": src3, "name": "RPDC", "expected": {"name": "rpd"}},
    ]


def clean(value):
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, float) and math.isnan(value):
        return None
    if isinstance(value, float) and math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    if isinstance(value, (np.floating, np.integer)):
        return clean(value.item())
    return value


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; NaN is null, infinities are text.",
        "regressionStatistics": regression_statistics_cases(root),
        "evaluate": evaluate_cases(root),
        "agreement": agreement_cases(root),
        "rpd": rpd_cases(root),
        "definition": definition_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/metrics_patworks.json"
    target.write_text(json.dumps(clean(out), indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['regressionStatistics'])} regressionStatistics, "
          f"{len(out['evaluate'])} evaluate and {len(out['definition'])} definition cases, "
          f"{len(out['agreement'])} agreement and {len(out['rpd'])} rpd cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

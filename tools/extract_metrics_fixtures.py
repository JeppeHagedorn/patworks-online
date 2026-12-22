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
Not transcribed: cases that need MATLAB's randn (the random-scatter and
estimator-diagnostics tests), plots, inspectors, reports and classification.

Writes crates/patworks-core/tests/fixtures/metrics_patworks.json (NaN as
null), read by crates/patworks-core/tests/metrics_reference.rs and
tools/check_wasm.mjs.
"""
import json
import math
import pathlib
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
        start = next((k for k, line in enumerate(self.lines) if f"function {test}(" in line), None)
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
        # 432f9a3 has a ninth interval metric, RPD, which the port does not
        # have yet: the checks stay at the eight of 987286c until it does
        # (then [0] * 9 and [NAN] * 9, and this note goes).
        "heldAt": {"commit": "987286c",
                   "matlab": "testCase.verifyEqual(r.Intervals.ValidReplicates,zeros(8,1));",
                   "until": "regressionStatistics has the RPD interval row"},
        "observed": column([1, 2, 3, 4]), "predicted": column([0, 3, NAN, NAN]),
        "options": {"batches": labels([1, 1, 2, 2]), "numBootstraps": 5},
        "checks": [
            check("summary", "numBatches", [1]),
            check("intervals", "validReplicates", [0] * 8),
            check("intervals", "lower", [NAN] * 8),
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
    return [
        {"source": src, "name": "RMSE", "expected": {"direction": "minimize"}},
        {"source": src, "name": "BALANCEDACCURACY",
         "expected": {"name": "balancedAccuracy", "direction": "maximize", "task": "classification"}},
        {"source": src, "name": "notAMetric", "error": "patworks:metrics:UnknownMetric"},
        {"source": src2, "name": "sep", "expected": {"direction": "minimize"}},
        {"source": src2, "name": "syx", "expected": {"direction": "minimize"}},
        {"source": src2, "name": "slope", "expected": {"task": "regression"}},
    ]


def clean(value):
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, float) and math.isnan(value):
        return None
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
        "note": "Transcribed from the MATLAB tests named in each case's source; NaN is null.",
        "regressionStatistics": regression_statistics_cases(root),
        "evaluate": evaluate_cases(root),
        "definition": definition_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/metrics_patworks.json"
    target.write_text(json.dumps(clean(out), indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['regressionStatistics'])} regressionStatistics, "
          f"{len(out['evaluate'])} evaluate and {len(out['definition'])} definition cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

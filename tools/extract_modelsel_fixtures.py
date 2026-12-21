#!/usr/bin/env python3
"""Copy the cases of PATworks' MATLAB tests of the model-selection
completions into one JSON fixture.

    python3 -I tools/extract_modelsel_fixtures.py /path/to/patworks

PATworks has no JSON oracle for makeSplits, crossValidate with Splits,
plsPathSearch's ScoreTolerance, plsdaPathSearch with callbacks or partial
splits, nestedValidate's InnerDesign or summarizeWorkflow: the expectations
are written into the MATLAB tests (and one demo test). This script
transcribes the cases the port can run (inputs, options, expected values,
error identifiers) and pins each to its source: every case lists MATLAB
lines that must occur verbatim in the test file after the test's `function`
line (their line numbers are recorded), so an upstream change to a case
stops the script instead of leaving a stale fixture. Rows, folds and
repeats are 0-based in the fixture (PATworks' are 1-based); option names
are the port's camelCase (MATLAB's capitals are accepted too).

Sources in the PATworks repository (tests/):
  SplitsTest.m           invalid settings, structural properties of every
                         shuffled design, time windows, split validation
  ChemometricCVTest.m    ordered designs, predefined and partial FoldIDs,
                         repeat identities, LOO path R², text FoldIDs, the
                         inner design of nestedValidate
  Release013SelectionTest.m  group-time windows and order errors, the
                         ScoreTolerance tie rule (data-independent)
  DemoNumbersTest.m      the folds and RMSEs of demoCrossValidationDesigns
  PLSDAPathSearchTest.m  partial splits, infeasible counts, wrong scoring
  ScreeningPlanTest.m    the label of a Pipeline of steps as one option
  SummarizeWorkflowTest.m  the MissingValidationCohort warning
Not transcribed: cases that need MATLAB's randn (Release013's calibration(),
SummarizeWorkflowTest's spectra: their checks are re-run on beer), global
random-state checks, plots and apps, crossValidate's Groups option, group-time
or time designs as inner splits (the port's searches take fold ids), and
augmenters in fitted pipelines (the port's pipelines refuse them).

Writes crates/patworks-core/tests/fixtures/modelsel_patworks.json, read by
crates/patworks-core/tests/modelsel_reference.rs and tools/check_modelsel.mjs.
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
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def clean(value):
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, np.ndarray):
        return clean(value.tolist())
    if isinstance(value, (np.floating, np.integer)):
        return clean(value.item())
    return value


def r0(values):
    """1-based MATLAB rows as 0-based."""
    return [int(v) - 1 for v in values]


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1]).resolve()
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    splits_test = Source(root, "SplitsTest.m")
    chemo = Source(root, "ChemometricCVTest.m")
    rel = Source(root, "Release013SelectionTest.m")
    demo = Source(root, "DemoNumbersTest.m")
    plsda = Source(root, "PLSDAPathSearchTest.m")
    plan = Source(root, "ScreeningPlanTest.m")
    summary = Source(root, "SummarizeWorkflowTest.m")
    S = "patworks:modelSelection:InvalidSplitSettings"
    C = "patworks:modelSelection:InsufficientClasses"
    nan = float("nan")
    out = {"source": f"PATworks {commit}", "errors": [], "designs": [], "splitChecks": [], "cases": []}

    # --- SplitsTest invalidSettings (the parameter table, quoted per entry).
    table = [
        ("missingGroups", 12, {"method": "group"}, S),
        ("missingLabels", 12, {"method": "stratified"}, S),
        ("groupLength", 12, {"groups": [1, 2, 3]}, S),
        ("nonfiniteLabels", 4, {"method": "holdout", "labels": [1, 1, 2, nan]}, S),
        ("fewGroups", 6, {"method": "group", "groups": [1, 1, 1, 2, 2, 2], "numFolds": 3}, S),
        ("mixedGroupLabels", 6, {"method": "stratified", "groups": [1, 1, 2, 2, 3, 3], "labels": [1, 2, 1, 1, 2, 2], "numFolds": 2}, S),
        ("fewClassRows", 6, {"method": "stratified", "labels": [1, 1, 1, 1, 2, 2], "numFolds": 3}, C),
        ("singletonHoldoutClass", 4, {"method": "holdout", "labels": [1, 1, 1, 2]}, C),
        ("singleHoldoutGroup", 4, {"method": "holdout", "groups": [1, 1, 1, 1]}, S),
        ("timeRepeats", 20, {"method": "time", "numRepeats": 2}, S),
        ("timeGroups", 20, {"method": "time", "groups": list(range(1, 21))}, S),
        ("oversizedTime", 20, {"method": "time", "initialTrainSize": 10, "testSize": 3, "numFolds": 4}, S),
        ("fractionalTime", 20, {"method": "time", "initialTrainSize": 2.5}, S),
        ("nonScalarTime", 20, {"method": "time", "initialTrainSize": [2, 3]}, S),
        ("ignoredTimeSetting", 20, {"method": "kfold", "gap": 1}, S),
        ("ignoredLabels", 20, {"method": "kfold", "labels": [1] * 20}, S),
    ]
    for name, n, options, ident in table:
        out["errors"].append({"name": f"SplitsTest {name}", "n": n, "options": options, "id": ident, "pin": splits_test.pin("invalidConstructionSettingsAreRejected", "invalidSettings.Count,invalidSettings.Options{:}),invalidSettings.ID") | {"entry": name}})
    # the table itself is in the properties block: pin each entry's name there
    for e in out["errors"]:
        entry = e["pin"]["entry"]
        hits = [k + 1 for k, line in enumerate(splits_test.lines) if f"'{entry}',struct(" in line]
        if not hits:
            sys.exit(f"SplitsTest: invalidSettings entry {entry} not found")
        e["pin"]["tableLine"] = hits[0]
    out["errors"] += [
        {"name": "venetian blinds wider than the folds allow", "n": 6, "options": {"method": "venetian", "numFolds": 3, "blockSize": 4}, "id": S, "pin": chemo.pin("impossibleBlindWidthAndIdenticalRepeatsRaise", "NumFolds=3,BlockSize=4),'patworks:modelSelection:InvalidSplitSettings');")},
        {"name": "loo with repeats", "n": 6, "options": {"method": "loo", "numRepeats": 2}, "id": S, "pin": chemo.pin("impossibleBlindWidthAndIdenticalRepeatsRaise", "makeSplits(6,Method=\"loo\",NumRepeats=2)")},
        {"name": "a group locked to two folds", "n": 8, "options": {"method": "random", "groups": [1, 1, 2, 2, 3, 3, 4, 4], "numFolds": 2, "foldIds": [2, 1, 0, 0, 0, 0, 0, 0]}, "id": "patworks:modelSelection:ConflictingFolds", "pin": chemo.pin("fixedReplicatePropagatesAndConflictingLocksRaise", "NumFolds=2,FoldIDs=[2 1 zeros(1,6)]),'patworks:modelSelection:ConflictingFolds');")},
        {"name": "locks leaving a fold empty", "n": 4, "options": {"method": "venetian", "numFolds": 2, "foldIds": [1, 1, 1, 1]}, "id": "patworks:modelSelection:ConflictingFolds", "pin": chemo.pin("fixedReplicatePropagatesAndConflictingLocksRaise", "NumFolds=2,FoldIDs=ones(1,4)),'patworks:modelSelection:ConflictingFolds');")},
        {"name": "group-time with batches out of order", "n": 6, "options": {"method": "group-time", "groups": [1, 2, 1, 3, 4, 5], "numFolds": 2, "initialTrainSize": 2, "testSize": 1, "gap": 1}, "id": "patworks:modelSelection:InvalidGroupTimeOrder", "pin": rel.pin("timeOrderAndInsufficientGroupsAreRejected", "t.verifyError(@()make([1 2 1 3 4 5]),'patworks:modelSelection:InvalidGroupTimeOrder');")},
        {"name": "group-time with too few batches", "n": 5, "options": {"method": "group-time", "groups": [1, 1, 2, 3, 4], "numFolds": 2, "initialTrainSize": 2, "testSize": 1, "gap": 1}, "id": S, "pin": rel.pin("timeOrderAndInsufficientGroupsAreRejected", "t.verifyError(@()make([1 1 2 3 4]),'patworks:modelSelection:InvalidSplitSettings');")},
    ]

    # --- exact designs (deterministic methods).
    labels_ab = ["A", "B"] * 4
    out["designs"] += [
        {"name": "contiguous 10 rows, 3 folds", "n": 10, "options": {"method": "contiguous", "numFolds": 3}, "tests": [r0(range(1, 5)), r0(range(5, 8)), r0(range(8, 11))], "trains": {"1": r0([1, 2, 3, 4, 8, 9, 10])}, "pin": chemo.pin("contiguousBalancesRemainderInAcquisitionOrder", "tc.verifyEqual({s.TestIndices},{(1:4)',(5:7)',(8:10)'});", "tc.verifyEqual(s(2).TrainIndices,[1:4 8:10]');")},
        {"name": "venetian blinds of 2 rows", "n": 15, "options": {"method": "venetian", "numFolds": 3, "blockSize": 2}, "tests": [r0([1, 2, 7, 8, 13, 14]), r0([3, 4, 9, 10, 15]), r0([5, 6, 11, 12])], "pin": chemo.pin("venetianBlindsHonorBlocksAndRemainder", "tc.verifyEqual({s.TestIndices},{[1 2 7 8 13 14]',[3 4 9 10 15]',[5 6 11 12]'});")},
        {"name": "class-wise venetian blinds", "n": 8, "options": {"method": "venetian", "labels": labels_ab, "numFolds": 2}, "tests": {"0": r0([1, 2, 5, 6])}, "pin": chemo.pin("predefinedClassesCanBeStrataOrIndivisibleUnits", "tc.verifyEqual(s(1).TestIndices,[1 2 5 6]');")},
        {"name": "predefined text folds", "n": 8, "options": {"method": "predefined", "foldIds": labels_ab}, "tests": {"0": r0([1, 3, 5, 7])}, "sameAs": {"n": 8, "options": {"method": "loo", "groups": labels_ab}}, "pin": chemo.pin("predefinedClassesCanBeStrataOrIndivisibleUnits", "tc.verifyEqual(p(1).TestIndices,[1 3 5 7]');", "tc.verifyEqual(g,p);")},
        {"name": "groups within stratified blinds", "n": 16, "options": {"method": "venetian", "groups": list(range(1, 9)) * 2, "labels": [1, 1, 1, 1, 2, 2, 2, 2] * 2, "numFolds": 2}, "tests": {"1": r0([2, 4, 6, 8, 10, 12, 14, 16])}, "pin": chemo.pin("groupsStayIntactWithinStratifiedBlinds", "tc.verifyEqual(s(2).TestIndices,[2 4 6 8 10 12 14 16]');")},
        {"name": "forward time windows with a gap", "n": 30, "options": {"method": "time", "numFolds": 3, "initialTrainSize": 10, "testSize": 5, "gap": 2}, "tests": {"0": r0(range(13, 18)), "2": r0(range(23, 28))}, "trains": {"0": r0(range(1, 11)), "2": r0(range(1, 21))}, "testCounts": [0] * 12 + [1] * 15 + [0] * 3, "pin": splits_test.pin("forwardTimeSplitsExcludeTheFutureAndTheGap", "testCase.verifyEqual(splits(1).TestIndices,(13:17).');", "testCase.verifyEqual(splits(3).TrainIndices,(1:20).');")},
        {"name": "time defaults", "n": 30, "options": {"method": "time"}, "testCounts": [0] * 5 + [1] * 25, "pin": splits_test.pin("timeDefaultsKeepInitialRowsForTraining", "testCase.verifyEqual(summary.Coverage,[zeros(5,1);ones(25,1)]);")},
        {"name": "group-time windows count batches", "n": 13, "options": {"method": "group-time", "groups": ["z", "z", "a", "c", "c", "c", "q", "r", "r", "r", "r", "b", "b"], "numFolds": 2, "initialTrainSize": 2, "testSize": 1, "gap": 1}, "tests": {"0": r0([7]), "1": r0(range(8, 12))}, "trains": {"0": r0([1, 2, 3]), "1": r0(range(1, 7))}, "gaps": {"0": r0([4, 5, 6])}, "pin": rel.pin("timeWindowsCountBatches", "t.verifyEqual(s(1).GapIndices,(4:6)');", "t.verifyEqual(s(2).TestIndices,(8:11)');")},
        {"name": "repeat and fold identities", "n": 8, "options": {"method": "random", "numFolds": 2, "numRepeats": 3}, "repeats": [0, 0, 1, 1, 2, 2], "folds": [0, 1, 0, 1, 0, 1], "pin": chemo.pin("repeatedPlansCarryRepeatAndFoldIdentities", "tc.verifyEqual([s.Repeat],[1 1 2 2 3 3]);")},
    ]

    # --- structural properties of the shuffled designs (SplitsTest).
    lab45 = [1] * 15 + [2] * 15 + [3] * 15
    out["splitChecks"] += [
        {"name": "seeded partitions are reproducible and differ by seed", "kind": "seeds", "n": 20, "seeds": [13, 13, 14], "count": 5, "pin": splits_test.pin("seededPartitionsPreserveTheGlobalRandomState", "first = patworks.modelSelection.makeSplits(20,Seed=13);", "testCase.verifySize(first,[1 5]);")},
        {"name": "repeated folds cover every row once per repeat", "kind": "coverage", "n": 18, "options": {"numFolds": 3, "numRepeats": 2}, "coverage": 2, "testSize": 6, "count": 6, "pin": splits_test.pin("repeatedFoldsCoverEverySampleOncePerRepeat", "testCase.verifyEqual(summary.Coverage,2*ones(18,1));")},
        {"name": "unequal groups stay together", "kind": "groups", "n": 32, "options": {"method": "group", "numFolds": 4, "groups": np.repeat(np.arange(1, 9), [2, 5, 3, 4, 2, 6, 3, 7]).tolist()}, "maxSpread": 7, "pin": splits_test.pin("unequalGroupsStayTogetherAcrossFolds", "testCase.verifyEqual(summary.GroupOverlaps,zeros(4,1));")},
        {"name": "kfold honours groups", "kind": "groups", "n": 20, "options": {"groups": np.repeat(np.arange(1, 11), 2).tolist()}, "testSize": 4, "pin": splits_test.pin("kfoldAlsoHonorsSuppliedGroups", "testCase.verifyEqual(summary.TestSizes,4*ones(5,1));")},
        {"name": "stratification puts every class in every fold", "kind": "classes", "n": 45, "options": {"method": "stratified", "numFolds": 5, "labels": lab45}, "labels": lab45, "testPerClass": 3, "trainPerClass": 12, "pin": splits_test.pin("stratificationIncludesEveryClassInEveryFold", "testCase.verifyEqual(summary.TestClassCounts,3*ones(5,3));")},
        {"name": "grouped stratification keeps replicates together", "kind": "classes", "n": 36, "options": {"method": "stratified", "numFolds": 3, "groups": np.repeat(np.arange(1, 19), 2).tolist(), "labels": np.repeat([1, 2, 3], 12).tolist()}, "labels": np.repeat([1, 2, 3], 12).tolist(), "groups": np.repeat(np.arange(1, 19), 2).tolist(), "testPerClass": 4, "trainPerClass": 8, "pin": splits_test.pin("groupedStratificationKeepsReplicatesTogether", "testCase.verifyEqual(summary.TestClassCounts,4*ones(3,3));")},
        {"name": "stratified holdout keeps every class in both parts", "kind": "classes", "n": 20, "options": {"method": "holdout", "labels": ["low"] * 10 + ["high"] * 10, "testFraction": 0.2, "numRepeats": 3}, "labels": [1] * 10 + [2] * 10, "testPerClass": 2, "trainPerClass": 8, "count": 3, "pin": splits_test.pin("stratifiedHoldoutRetainsAllClassesInBothParts", "testCase.verifyEqual(summary.TestClassCounts,2*ones(3,2));")},
        {"name": "grouped holdout selects whole groups", "kind": "groups", "n": 27, "options": {"method": "holdout", "groups": np.repeat(np.arange(1, 7), [2, 3, 4, 5, 6, 7]).tolist(), "testFraction": 0.5, "numRepeats": 4}, "testGroups": 3, "trainGroups": 3, "count": 4, "pin": splits_test.pin("groupedHoldoutSelectsWholeGroups", "testCase.verifyEqual(summary.TestGroupCounts,3*ones(4,1));")},
        {"name": "a partial lock is kept and the empty fold repaired", "kind": "locks", "n": 6, "options": {"method": "venetian", "numFolds": 3, "foldIds": [0, 1, 0, 0, 1, 0]}, "lockedIn": {"0": r0([2, 5])}, "pin": chemo.pin("partialAssignmentRepairsEmptyFoldWithoutMovingLocks", "tc.verifyTrue(all(ismember([2 5],s(1).TestIndices)));")},
        {"name": "a locked replicate takes its group along", "kind": "locks", "n": 8, "options": {"method": "random", "groups": np.repeat(np.arange(1, 5), 2).tolist(), "numFolds": 2, "foldIds": [2] + [0] * 7}, "lockedIn": {"1": r0([1, 2])}, "pin": chemo.pin("fixedReplicatePropagatesAndConflictingLocksRaise", "tc.verifyTrue(all(ismember([1 2],s(2).TestIndices)));")},
    ]

    # --- workflow cases.
    first = list(range(-3, 5))
    second = [1, -1, 2, 0, -2, 1, 0, 2]
    fx = [[a, b] for a, b in zip(first, second)]
    fy = [2 * a + 0.2 * b for a, b in zip(first, second)]
    x12 = list(range(1, 13))
    t24 = np.arange(1, 25)
    class_x = np.column_stack([np.sin(t24 / 3), np.cos(t24 / 4), np.sin(t24 / 5), np.cos(t24 / 7), np.sin(t24), t24 / 24]).tolist()
    class_y = np.tile([1, 2, 3], 8).tolist()
    X_demo_note = "demoCrossValidationDesigns: built by the runner from the demo's lines"
    out["cases"] += [
        {"kind": "cvMasks", "name": "crossValidate of logical masks", "X": fx, "y": fy, "components": 1, "splits": [{"trainIndices": [True] * 4 + [False] * 4, "testIndices": [False] * 4 + [True] * 4}], "isPartition": False, "testCounts": [0] * 4 + [1] * 4, "testIndices": r0(range(5, 9)), "pin": splits_test.pin("publicValidationAcceptsLogicalMasks", "testCase.verifyEqual(actual.TestCounts,[zeros(4,1);ones(4,1)]);")},
        {"kind": "cvRepeated", "name": "crossValidate of a repeated design", "X": fx, "y": fy, "components": 1, "design": {"numFolds": 2, "numRepeats": 2}, "testCounts": [2] * 8, "splitPredictions": 4, "pin": splits_test.pin("repeatedValidationRetainsPredictionsWithoutOverwriting", "testCase.verifyNumElements(actual.SplitPredictions,4);")},
        {"kind": "cvInvalid", "name": "invalid split indices", "X": fx, "y": fy, "components": 1, "id": "patworks:modelSelection:InvalidSplits",
         "splits": {
             "duplicateTrain": {"trainIndices": [0, 0, 1], "testIndices": [2, 3]},
             "duplicateTest": {"trainIndices": [0, 1], "testIndices": [2, 2]},
             "overlap": {"trainIndices": [0, 1], "testIndices": [1, 2]},
             "outside": {"trainIndices": [0, 1], "testIndices": [7, 8]},
             "zeroIndex": {"trainIndices": [-1, 0], "testIndices": [2, 3]},
             "fractionalIndex": {"trainIndices": [0, 1], "testIndices": [2.5, 3]},
             "emptyTrain": {"trainIndices": [], "testIndices": [2, 3]},
             "emptyTest": {"trainIndices": [0, 1], "testIndices": []},
             "shortMask": {"trainIndices": [True, False], "testIndices": [2, 3]}},
         "pin": splits_test.pin("publicValidationRejectsInvalidRowIndices", "template,X,y,Splits=invalidIndices),'patworks:modelSelection:InvalidSplits');")},
        {"kind": "pathR2", "name": "LOO path scored by pooled R²", "X": [[x, math.sin(x)] for x in x12], "y": [x + math.sin(x) / 2 for x in x12], "components": [1, 2], "bestScore": 1, "tolerance": 1e-11, "bestNumComponents": 2, "pin": chemo.pin("pooledComponentPathAgreesWithIndividualFits", "tc.verifyEqual(path.BestScore,1,AbsTol=1e-11);", "tc.verifyEqual(path.BestNumComponents,2);")},
        {"kind": "textFolds", "name": "text FoldIDs by first appearance", "X": [[x] for x in x12], "y": [2 * x for x in x12], "foldIds": ["west", "east", "north"] * 4, "fold0Test": r0([1, 4, 7, 10]), "pin": chemo.pin("directTextFoldIDsUseFirstAppearanceAcrossEvaluators", "tc.verifyEqual(cv.Splits(1).TestIndices,[1;4;7;10]);")},
        {"kind": "toleranceTie", "name": "ScoreTolerance on ties", "components": [3, 1, 2], "foldIds": [0, 1, 2] * 12, "withoutTolerance": 3, "optimalIndexWithZero": 0, "pin": rel.pin("toleranceHandlesTiesAndMaximization", "t.verifyEqual(old.BestNumComponents,3);", "t.verifyEqual(simple.OptimalIndex,1);")},
        {"kind": "toleranceSimpler", "name": "a large ScoreTolerance picks the fewest components", "components": [3, 1, 2], "foldIds": [0, 1, 2] * 12, "tolerance": 100, "bestNumComponents": 1, "pin": rel.pin("toleranceSelectsSimplerModelAndRefitsIt", "t.verifyEqual(r.BestNumComponents,1);")},
        {"kind": "demo", "name": "demoCrossValidationDesigns", "note": X_demo_note,
         "blindsTests": [r0(list(range(6, 10)) + list(range(14, 18)) + list(range(22, 25))), r0(list(range(2, 5)) + list(range(10, 13)) + list(range(18, 21))), r0([1, 5, 13, 21])],
         "pooledRmse": 0.012053027260354426, "meanFoldRmse": 0.012505762208828056, "relTol": 1e-9,
         "forwardTrains": [r0(range(1, 10)), r0(range(1, 14)), r0(range(1, 18))], "forwardTests": [r0(range(13, 17)), r0(range(17, 21)), r0(range(21, 25))], "forwardRmse": 0.013588761259876368,
         "pin": demo.pin("crossValidationDesignsMatchAnIndependentPLS", "testCase.verifyEqual(metrics.PooledRMSE, 0.012053027260354426, ...", "testCase.verifyEqual(metrics.MeanFoldRMSE, 0.012505762208828056, ...", "testCase.verifyEqual(metrics.ForwardRMSE, 0.013588761259876368, ...")},
        {"kind": "plsdaPartial", "name": "plsdaPathSearch over partial repeated splits", "X": class_x, "y": class_y, "components": [1, 2], "splits": [{"trainIndices": r0(range(1, 16)), "testIndices": r0(range(16, 25))}, {"trainIndices": r0(range(1, 19)), "testIndices": r0(range(19, 25))}], "testCounts": [0] * 15 + [1] * 3 + [2] * 6, "pin": plsda.pin("partialRepeatedSplitsRetainClassPredictions", "testCase.verifyEqual(path.BestCV.TestCounts,[zeros(15,1);ones(3,1);2*ones(6,1)]);")},
        {"kind": "plsdaInfeasible", "name": "plsdaPathSearch: an infeasible count fails alone", "X": class_x, "y": class_y, "components": [1, 40, 2], "design": {"method": "stratified", "numFolds": 3, "seed": 513}, "status": ["passed", "failed", "passed"], "errorId": "patworks:regression:TooManyComponents", "pin": plsda.pin("infeasibleHighCountsLeaveLowerCandidatesAvailable", "testCase.verifyEqual(path.Results.Status,[\"passed\";\"failed\";\"passed\"]);")},
        {"kind": "plsdaScoring", "name": "plsdaPathSearch refuses a regression metric", "X": class_x, "y": class_y, "components": [1, 2], "design": {"method": "stratified", "numFolds": 3, "seed": 513}, "scoring": "rmse", "id": "patworks:modelSelection:PathScoring", "pin": plsda.pin("wrongScoringAndInvalidLabelsHaveExplicitErrors", "'patworks:modelSelection:PathScoring');")},
        {"kind": "nestedInner", "name": "nestedValidate slices inner Labels and keeps groups", "n": 24, "groups": np.repeat(np.arange(1, 13), 2).tolist(), "labels": ["A"] * 12 + ["B"] * 12, "outer": {"method": "venetian", "numFolds": 3}, "inner": {"method": "venetian", "numFolds": 2}, "outerFold": 1, "pin": chemo.pin("nestedInnerPlanSlicesClassLabelsAndKeepsGroupsLocal", "expected=patworks.modelSelection.makeSplits(numel(train),Method=\"venetian\", ...", "tc.verifyEqual(r.InnerSplitsLocal{1},expected);")},
        {"kind": "chainLabel", "name": "a Pipeline of steps is one option", "label": "SavGol(W=7,P=2,D=1)+SNV", "stageKind": "preprocessing", "pin": plan.pin("pipelineOptionsAndRowWiseStepsAreHoistedExactly", "testCase.verifyEqual(label, \"SavGol(W=7,P=2,D=1)+SNV\");", "testCase.verifyEqual(kind, \"preprocessing\");")},
        {"kind": "summaryWarning", "name": "summarizeWorkflow without validation", "code": "patworks:diagnostics:MissingValidationCohort", "pin": summary.pin("summarizeWorkflowFlagsActiveAugmenterAndMissingValidation", "testCase.verifyTrue(ismember(\"patworks:diagnostics:MissingValidationCohort\", codes));")},
    ]
    path = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/modelsel_patworks.json"
    path.write_text(json.dumps(clean(out), indent=1) + "\n")
    print(f"wrote {path.name}: {len(out['errors'])} errors, {len(out['designs'])} designs, {len(out['splitChecks'])} split checks, {len(out['cases'])} cases")


if __name__ == "__main__":
    main()

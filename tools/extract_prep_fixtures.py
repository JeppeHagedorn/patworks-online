#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the wave-8 preprocessing completions into one fixture.

    python3 -I tools/extract_prep_fixtures.py /path/to/patworks

Covers inverseTransform of MinMaxScaler, VastScaler, BlockScaler,
PoissonScaler, PQN and FeatureModeScaler, PoissonScaler.scaleFactors,
PQN.dilutionFactors, FeatureModeScaler.fiberCenters; GroupCenter and
FittedImputer as Pipeline steps in cross-validation and
imputedCrossValidate; VIPSelector and SRSelector as Pipeline steps (and the
cross-validation refusal).

Two kinds of source, as tools/extract_scalers_fixtures.py:
- tests/fixtures/ecosystem_reference.json (scikit-learn's MinMaxScaler,
  EcosystemCompanionTest.m), with the test's tolerance;
- the MATLAB tests, whose inputs, options, expected values and error
  identifiers are written in the .m files. Every case quotes MATLAB lines
  that must occur verbatim in the test (their line numbers are recorded),
  so an upstream change stops the script instead of leaving a stale fixture.
  The data are the tests' own expressions evaluated with NumPy
  (column-major reshapes, as MATLAB's).

Case kinds:
- "inverse": fit `step` on `X`; `Y` is either given (`Y`) or the transform
  of `query`; `factors` names the factor method of the fitted step whose
  value on `query` is passed to inverseTransform ("scaleFactors",
  "dilutionFactors", "fiberCenters"), or gives the factors (`given`);
  `expected` is what inverseTransform must return (AbsTol `absTol`).
- "factors": fit `step` on `X`; `method` on `query` must equal `expected`.
- "pipelineCV": the crossValidate cases (see each case's `assert`).
- "selector": VIPSelector or SRSelector of a PLS fitted on `X`, `y` as the
  first step of a Pipeline fitted on the same rows: `scores`, `support`.

Writes crates/patworks-core/tests/fixtures/prep_patworks.json, read by
crates/patworks-core/tests/prep_reference.rs and tools/check_prep.mjs.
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


def rows(a):
    a = np.asarray(a, dtype=float)
    if a.ndim == 0:
        a = a.reshape(1, 1)
    if a.ndim == 1:
        a = a[None, :]
    return a.tolist()


def mreshape(a, *shape):
    """MATLAB reshape (column-major)."""
    return np.reshape(np.asarray(a, dtype=float), shape, order="F")


def inverse(name, source, step, X, expected, absTol, query=None, Y=None, factors=None):
    out = {"kind": "inverse", "name": name, "source": source, "step": step, "X": rows(X)}
    if query is not None:
        out["query"] = rows(query)
    if Y is not None:
        out["Y"] = rows(Y)
    if factors is not None:
        out["factors"] = factors
    out["expected"] = rows(expected)
    out["absTol"] = absTol
    return out


def factors_case(name, source, step, X, method, query, expected, absTol):
    return {"kind": "factors", "name": name, "source": source, "step": step, "X": rows(X),
            "method": method, "query": rows(query), "expected": np.asarray(expected, dtype=float).tolist(),
            "absTol": absTol}


# ------------------------------------------------------------------ CenteringScalingTest

DISPERSIONS = ["none", "sample-std", "mad", "iqr", "range", "maxabs", "rms", "level", "vast", "log-decay"]


def centering_cases(root):
    src = Source(root, "CenteringScalingTest.m")
    cases = []
    X = [[1, 5], [2, 1], [4, 4], [9, 2]]
    pin = src.pin("variableScaleUsesDeclaredFormula",
                  "X = [1 5;2 1;4 4;9 2];",
                  'fitted = patworks.preprocessing.VastScaler(Center="median",Scaling=dispersion).fit(X);',
                  "Y = fitted.transform([6 3;5 4]);",
                  "t.verifyEqual(fitted.inverseTransform(Y),[6 3;5 4],AbsTol=1e-12);")
    for d in DISPERSIONS:
        cases.append(inverse(f"VastScaler {d}: inverseTransform(transform)", pin,
                             {"step": "VastScaler", "Center": "median", "Scaling": d}, X,
                             [[6, 3], [5, 4]], 1e-12, query=[[6, 3], [5, 4]]))
    pin = src.pin("robustAndZeroScaleKeepPredictionReversible",
                  "X = [0 2;0 2;0 2;10 2];",
                  'fitted = patworks.preprocessing.VastScaler(Center="median",Scaling="mad").fit(X);',
                  "t.verifyEqual(fitted.inverseTransform([100 1]),[100 3]);")
    cases.append(inverse("VastScaler mad, zero scales: inverseTransform([100 1])", pin,
                         {"step": "VastScaler", "Center": "median", "Scaling": "mad"},
                         [[0, 2], [0, 2], [0, 2], [10, 2]], [[100, 3]], 0.0, Y=[[100, 1]]))
    pin = src.pin("columnPoissonUsesCalibratedOffset",
                  "X = [0 1 4;0 3 8;0 2 6];",
                  "fitted = patworks.preprocessing.PoissonScaler(OffsetPercent=5).fit(X);",
                  "testX = [8 28 400;20 -7 9];",
                  "t.verifyEqual(fitted.inverseTransform(fitted.transform(testX)),testX,AbsTol=2e-13);")
    testX = [[8, 28, 400], [20, -7, 9]]
    cases.append(inverse("PoissonScaler variables: inverseTransform(transform)", pin,
                         {"step": "PoissonScaler", "OffsetPercent": 5}, [[0, 1, 4], [0, 3, 8], [0, 2, 6]],
                         testX, 2e-13, query=testX))
    cases.append(factors_case("PoissonScaler variables: scaleFactors = Scale", pin | {
        "derived": "scaleFactors returns Scale in Dimension \"variables\"; the test asserts fitted.Scale"},
        {"step": "PoissonScaler", "OffsetPercent": 5}, [[0, 1, 4], [0, 3, 8], [0, 2, 6]], "scaleFactors",
        testX, np.sqrt(np.array([0, 2, 6]) + 0.3), 1e-14))
    pin = src.pin("rowPoissonDoesNotUseOtherPredictionRows",
                  'fitted = patworks.preprocessing.PoissonScaler(Dimension="samples",OffsetPercent=5).fit([1 3;2 8]);',
                  "X = [4 8;1e5 3e5];",
                  "t.verifyEqual(fitted.transform(X(1,:)),X(1,:)/2.5,AbsTol=1e-13);",
                  "t.verifyEqual(fitted.inverseTransform(fitted.transform(X), ...",
                  "RowFactors=fitted.scaleFactors(X)),X,AbsTol=1e-9);")
    Xs = [[4, 8], [1e5, 3e5]]
    step = {"step": "PoissonScaler", "Dimension": "samples", "OffsetPercent": 5}
    cases.append(inverse("PoissonScaler samples: inverseTransform(transform, RowFactors=scaleFactors)", pin, step,
                         [[1, 3], [2, 8]], Xs, 1e-9, query=Xs, factors={"from": "scaleFactors"}))
    cases.append(factors_case("PoissonScaler samples: scaleFactors(X(1,:)) = 2.5", pin | {
        "derived": "transform(X(1,:)) = X(1,:)/2.5 asserts the divisor 2.5"}, step, [[1, 3], [2, 8]],
        "scaleFactors", [[4, 8]], [2.5], 1e-13))
    pin = src.pin("blocksRespectNoncontiguousMembership",
                  "X = [1 2 8 4;7 2 6 9;3 2 4 8;9 2 2 3];",
                  'block = patworks.preprocessing.BlockScaler(VariableGroups=["a","b","a","c"]).fit(X);',
                  "t.verifyEqual(block.inverseTransform(Y),X,AbsTol=1e-12);")
    Xb = [[1, 2, 8, 4], [7, 2, 6, 9], [3, 2, 4, 8], [9, 2, 2, 3]]
    cases.append(inverse("BlockScaler: inverseTransform(transform)", pin,
                         {"step": "BlockScaler", "VariableGroups": ["a", "b", "a", "c"]}, Xb, Xb, 1e-12, query=Xb))
    pin = src.pin("pqnLearnsMedianOfL1SpectraAndIgnoresDilution",
                  "shape = [1 2 4 8 16];",
                  "X = [0.5;2;7].*shape;",
                  "f = patworks.preprocessing.PQN().fit(X);",
                  "query = [3 6 12 24 95;10 20 40 81 161];",
                  "t.verifyEqual(f.dilutionFactors(query),[3;10]*31,AbsTol=1e-12);",
                  "t.verifyEqual(f.inverseTransform(f.transform(query),f.dilutionFactors(query)),query,AbsTol=1e-12);")
    shape = np.array([1, 2, 4, 8, 16.0])
    Xp = np.array([[0.5], [2], [7]]) * shape
    query = [[3, 6, 12, 24, 95], [10, 20, 40, 81, 161]]
    cases.append(factors_case("PQN: dilutionFactors(query)", pin, {"step": "PQN"}, Xp, "dilutionFactors",
                              query, [93, 310], 1e-12))
    cases.append(inverse("PQN: inverseTransform(transform, dilutionFactors)", pin, {"step": "PQN"}, Xp, query,
                         1e-12, query=query, factors={"from": "dilutionFactors"}))
    pin = src.pin("pqnMasksReferenceAndPreservesItsUnits",
                  "ref = [0 1e-14 3 4 5 500];",
                  "f = patworks.preprocessing.PQN(Variables=1:5, ...",
                  'InitialNormalization="none",Reference=ref).fit(ones(3,6));',
                  "X = [14 -10 6 8 18 90];",
                  "t.verifyEqual(f.dilutionFactors(X),2);")
    cases.append(factors_case("PQN with a masked reference: dilutionFactors = 2", pin,
                              {"step": "PQN", "Variables": [0, 1, 2, 3, 4], "InitialNormalization": "none",
                               "Reference": [0, 1e-14, 3, 4, 5, 500]}, np.ones((3, 6)), "dilutionFactors",
                              [[14, -10, 6, 8, 18, 90]], [2], 0.0))
    pin = src.pin("tensorModeUsesFittedLevelScalesAndLocalFiberCenters",
                  "cube = reshape(1:24,[4 3 2]);",
                  "fitData = reshape(cube,4,[]);",
                  "model = patworks.preprocessing.FeatureModeScaler(FeatureShape=[3 2], ...",
                  'Mode=2,Scaling="rms",Center="mean").fit(fitData);',
                  "scale = sqrt(mean(reshape(cube,[],2).^2,1));",
                  "query = reshape(7:24,[3 3 2]);",
                  "Q = reshape(query,3,[]);",
                  "expected = query./reshape(scale,1,1,2);",
                  "center = mean(expected,3);",
                  "t.verifyEqual(model.fiberCenters(Q),center,AbsTol=1e-13);",
                  "t.verifyEqual(model.inverseTransform(model.transform(Q),center),Q,AbsTol=1e-13);")
    cube = mreshape(np.arange(1, 25), 4, 3, 2)
    fit_data = mreshape(cube, 4, 6)
    scale = np.sqrt(np.mean(mreshape(cube, 12, 2) ** 2, axis=0))
    q = mreshape(np.arange(7, 25), 3, 3, 2)
    Q = mreshape(q, 3, 6)
    center = np.mean(q / scale.reshape(1, 1, 2), axis=2)
    step = {"step": "FeatureModeScaler", "FeatureShape": [3, 2], "Mode": 2, "Scaling": "rms", "Center": "mean"}
    cases.append(factors_case("FeatureModeScaler [3 2] mode 2: fiberCenters(Q)", pin, step, fit_data,
                              "fiberCenters", Q, center, 1e-13))
    cases.append(inverse("FeatureModeScaler [3 2] mode 2: inverseTransform(transform, center)", pin, step,
                         fit_data, Q, 1e-13, query=Q, factors={"given": center.tolist()}))
    pin = src.pin("omittedFeatureShapeCentersEachSpectrumIndependently",
                  "X = [9 1 2;2 5 5];",
                  'model = patworks.preprocessing.FeatureModeScaler(Center="median").fit(X);',
                  "t.verifyEqual(model.fiberCenters(X(1,:)),2);",
                  "t.verifyEqual(model.inverseTransform(model.transform(X),[2;5]),X);")
    Xf = [[9, 1, 2], [2, 5, 5]]
    step = {"step": "FeatureModeScaler", "Center": "median"}
    cases.append(factors_case("FeatureModeScaler without FeatureShape: fiberCenters(X(1,:)) = 2", pin, step, Xf,
                              "fiberCenters", [[9, 1, 2]], [[2]], 0.0))
    cases.append(inverse("FeatureModeScaler without FeatureShape: inverseTransform(transform, [2;5])", pin, step,
                         Xf, Xf, 0.0, query=Xf, factors={"given": [[2], [5]]}))
    return cases


def minmax_cases(root):
    src = Source(root, "EcosystemCompanionTest.m")
    eco = json.loads((root / "tests/fixtures/ecosystem_reference.json").read_text())["scaler"]
    pin = src.pin("scalerKeepsCalibrationLimitsAndConstantColumns",
                  "model = patworks.preprocessing.MinMaxScaler(FeatureRange=[-1 2]).fit(source.X);",
                  "result = model.transform(source.XTest);",
                  "testCase.verifyEqual(model.inverseTransform(result),source.XTest,AbsTol=2e-13);")
    return [inverse("MinMaxScaler FeatureRange=[-1 2]: inverseTransform(transform) (scikit-learn data)",
                    pin | {"fixture": "tests/fixtures/ecosystem_reference.json"},
                    {"step": "MinMaxScaler", "FeatureRange": [-1, 2]}, eco["X"], eco["XTest"], 2e-13,
                    query=eco["XTest"])]


# ------------------------------------------------------------------ pipelines

def pipeline_cases(root):
    cases = []
    src = Source(root, "CenteringScalingTest.m")
    pin = src.pin("crossValidationSlicesGroupMetadataInTrainAndPrediction",
                  'instruments = ["A";"B";"A";"B";"A";"B";"A";"B"];',
                  "X = [(1:8)',mod((1:8)',3)+2];",
                  "model = patworks.Pipeline({patworks.preprocessing.GroupCenter(), ...",
                  "r = patworks.modelSelection.crossValidate(model,X,(1:8)',FoldIDs=[1;1;1;1;2;2;2;2], ...",
                  "t.verifyEqual(r.FittedModels{1}.Steps{1}.GroupMeans,[mean(X([5 7],:));mean(X([6 8],:))]);",
                  "t.verifyEqual(r.FittedModels{2}.Steps{1}.GroupMeans,[mean(X([1 3],:));mean(X([2 4],:))]);",
                  "t.verifyTrue(all(isfinite(r.OutOfFoldPredictions)));")
    t = np.arange(1, 9, dtype=float)
    X = np.column_stack([t, np.mod(t, 3) + 2])
    cases.append({
        "kind": "pipelineCV", "name": "GroupCenter in a Pipeline: fold-local group means", "source": pin,
        "steps": [{"step": "GroupCenter"}], "components": 1, "X": rows(X), "y": t.tolist(),
        "groups": ["A", "B", "A", "B", "A", "B", "A", "B"],
        "split": {"method": "contiguous", "folds": 2, "foldIds": [0, 0, 0, 0, 1, 1, 1, 1]},
        "assert": {"groupMeans": [
            {"fold": 0, "groupNames": ["A", "B"], "means": rows([X[[4, 6]].mean(0), X[[5, 7]].mean(0)])},
            {"fold": 1, "groupNames": ["A", "B"], "means": rows([X[[0, 2]].mean(0), X[[1, 3]].mean(0)])}],
            "finitePredictions": True},
        "absTol": 0.0,
        "note": "FittedModels{k} is the pipeline fitted on the training rows of fold k: here fitted through the API on those rows."})
    src = Source(root, "MissingDataExpansionTest.m")
    pin = src.pin("imputedCrossValidationMatchesManualFoldCalculations",
                  "model=patworks.regression.PLS(NumComponents=1,Scale=false);",
                  "actual=patworks.modelSelection.imputedCrossValidate(model,X,y, ...",
                  "testCase.verifyEqual(actual.OutOfFoldPredictions,expected,AbsTol=2e-11);",
                  "testCase.verifyEqual(actual.FittedImputers{1}.Statistics, ...",
                  "mean(X(folds~=1,:),1,'omitnan'),AbsTol=1e-14);")
    fx = src.lines
    for snippet in ["t=(1:12).'; X=[t,t.^2/20+sin(t)]; y=2*t+.3*cos(t);",
                    "X([2 7 11],1)=NaN; X([4 9],2)=NaN;",
                    "folds=mod((1:12).'-1,3)+1;",
                    "average=mean(X(train,:),1,'omitnan');",
                    "fitted=model.fit(trainX,y(train));"]:
        if not any(snippet in line for line in fx):
            sys.exit(f"MissingDataExpansionTest.m: helper line not found: {snippet}")
    t = np.arange(1, 13, dtype=float)
    X = np.column_stack([t, t ** 2 / 20 + np.sin(t)])
    y = 2 * t + 0.3 * np.cos(t)
    X[[1, 6, 10], 0] = np.nan
    X[[3, 8], 1] = np.nan
    folds = np.mod(np.arange(12), 3)
    train0 = folds != 0
    cases.append({
        "kind": "pipelineCV", "name": "imputedCrossValidate = manual fold fits (missingFixture)",
        "source": pin | {"helpers": "missingFixture, manualPredictions, fill (same file)"},
        "imputed": True, "steps": [], "components": 1, "X": [[None if np.isnan(v) else v for v in r] for r in X.tolist()],
        "y": y.tolist(), "split": {"method": "venetian", "folds": 3, "foldIds": folds.tolist()},
        "assert": {"manualPredictions": True, "manualAbsTol": 2e-11,
                   "imputerStatistics": {"fold": 0, "values": np.nanmean(X[train0], axis=0).tolist(), "absTol": 1e-14}},
        "absTol": 2e-11,
        "note": "manual: per fold, column means of the training rows (omitnan) fill training and held-out rows, then PLS(1) is fitted and predicts; null = NaN."})
    src = Source(root, "CrossValidationTest.m")
    pin = src.pin("rejectsSelectorRetainingAnAlreadyFittedPLSModel",
                  "calibration = fit(patworks.regression.PLS(NumComponents=2),X,y);",
                  "patworks.featureSelection.VIPSelector(calibration), ...",
                  "template,X,y,FoldIDs=ids),'patworks:modelSelection:FittedTemplate');")
    s = np.arange(1, 13, dtype=float)
    Xc = np.column_stack([s, np.sin(s / 2), np.cos(s / 3), s ** 2 / 20])
    yc = 2 * Xc[:, 1] - 0.1 * s + 0.03 * np.cos(s)
    cases.append({
        "kind": "pipelineCV", "name": "crossValidate refuses a VIPSelector of a fitted PLS", "source": pin,
        "selectorOf": {"selector": "VIPSelector", "components": 2}, "steps": [], "components": 2,
        "X": rows(Xc), "y": yc.tolist(), "split": {"method": "venetian", "folds": 3},
        "error": "patworks:modelSelection:FittedTemplate",
        "note": "the test's y has two responses (PLS2, not ported) and fold labels [30;10;20;...]: its first response and venetian folds here; the refusal depends on neither."})
    return cases


def selector_cases(root):
    src = Source(root, "ModelSelectionTest.m")
    pin = src.pin("selectsAnAnalyticallyKnownSignal",
                  "X = [-1 0;0 -1;1 0;0 1];",
                  "NumComponents=1,Scale=false).fit(X,2*X(:,1)+X(:,2));",
                  "testCase.verifyEqual(fitted.FeatureScores,selection.Scores, ...",
                  "AbsTol=1e-12,RelTol=2e-15);",
                  "testCase.verifyEqual(fitted.getSupport(),[true false]);",
                  "testCase.verifyEqual(fitted.transform([3 4;5 6]),[3;5]);")
    for line in ["'vip',struct('Name','VIPSelector','Scores',[sqrt(1.6) sqrt(.4)]), ...",
                 "'sr',struct('Name','SRSelector','Scores',[1.6/.4 .4/1.6]))"]:
        if not any(line in l for l in src.lines):
            sys.exit(f"ModelSelectionTest.m: parameter line not found: {line}")
    X = [[-1, 0], [0, -1], [1, 0], [0, 1]]
    y = [-2, -1, 2, 1]
    return [{"kind": "selector", "name": f"{name} of PLS(1) as a Pipeline step", "source": pin, "selector": name,
             "components": 1, "X": X, "y": y, "scores": scores, "support": [True, False],
             "query": [[3, 4], [5, 6]], "transformed": [[3], [5]], "absTol": 1e-12}
            for name, scores in [("VIPSelector", [np.sqrt(1.6), np.sqrt(0.4)]), ("SRSelector", [1.6 / 0.4, 0.4 / 1.6])]]


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "generator": "tools/extract_prep_fixtures.py",
        "note": "0-based variable indices; fold ids 0-based; null is NaN (missing).",
        "steps": centering_cases(root) + minmax_cases(root),
        "pipelines": pipeline_cases(root),
        "selectors": selector_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parent.parent / "crates/patworks-core/tests/fixtures/prep_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False) + "\n")
    print(f"wrote {target.name}: {len(out['steps'])} step, {len(out['pipelines'])} pipeline and "
          f"{len(out['selectors'])} selector cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

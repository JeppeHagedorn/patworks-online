#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of CARS, MC-UVE and SPA into one fixture.

    python3 -I tools/extract_selectors_fixtures.py /path/to/patworks

PATworks has no numeric oracle for these selectors: its tests assert
properties (the first CARS round equals an independent re-derivation from
the same stream, nested paths, schedule end points, whole groups per draw,
coefficient moments equal to per-draw PLS fits, strict cut-offs, ties, error
identifiers) on data written as MATLAB expressions. This script transcribes
them; every case quotes MATLAB lines that must occur verbatim in the test
(their line numbers are recorded), so an upstream change stops the script
instead of leaving a stale fixture. Indices are 0-based (column 4 is 3).

Data. The tests draw their problems with MATLAB's randn on
RandStream('mt19937ar', Seed=s) (Ziggurat normals, not reproduced here).
Each problem is regenerated with the test's formula and shape from
numpy.random.RandomState(s).standard_normal: other numbers, the same
structure (which column carries the signal, the zero column, the replicate
rows), so the asserted properties hold for it. The SPA case
(Release013SelectionTest) is deterministic and copied as is.

Expected values that need the random stream (the first CARS round) are
computed here, as the MATLAB test computes them, from
numpy.random.RandomState(155) (MATLAB's mt19937ar with Seed=155; see
tools/make_selectors_reference.py) with randperm(stream, n, k) taken as the
port's substitute (the first k of the stable order of n draws), and a
NIPALS PLS1 for the coefficients.

Sources in the PATworks repository (tests/):
  CARSSelectorTest.m          first round, nested path, groups, errors,
                              refitting inside cross-validation folds
  AxisAndBugFixesTest.m       CARS internal CV: BestIteration, independent
                              RMSECV of the chosen subset, recovery over
                              seeds, StopIteration without CV
  MonteCarloUVESelectorTest.m moments, groups, ties, cut-offs, errors
  FastPLS1IntegrationTest.m   MC-UVE rank-deficient draws
  CoreRefactorParityTest.m    same seed, same selection (CARS, MC-UVE, SPA)
  Release013SelectionTest.m   SPA chain on deterministic data
Not transcribed: several responses for MC-UVE through the JS API (the
engine test covers them), the app, MATLAB's global-stream preservation
(the port has no global stream), parallel and batched-engine switches.

Writes crates/patworks-core/tests/fixtures/selectors_patworks.json, read by
crates/patworks-core/tests/selectors_reference.rs and tools/check_selectors.mjs.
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
                      if f"function {test}(" in line or (test.startswith("function ") and test in line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def nipals_coef(X, y, A):
    E = X - X.mean(0)
    f = y - y.mean()
    W, P, Q = [], [], []
    for _ in range(A):
        w = E.T @ f
        w /= np.linalg.norm(w)
        t = E @ w
        tt = t @ t
        p = E.T @ t / tt
        q = f @ t / tt
        E, f = E - np.outer(t, p), f - q * t
        W.append(w), P.append(p), Q.append(q)
    W, P = np.array(W).T, np.array(P).T
    return W @ np.linalg.solve(P.T @ W, np.array(Q))


def cars_problem():
    rs = np.random.RandomState(113)
    X = rs.standard_normal((80, 12))
    y = 5 * X[:, 3] + 0.02 * rs.standard_normal(80)
    return X, y


def cars_cases(root):
    src = Source(root, "CARSSelectorTest.m")
    helper = src.pin("function [X,y] = problem", "stream = RandStream('mt19937ar','Seed',113);",
                     "X = randn(stream,80,12);", "y = 5*X(:,4)+.02*randn(stream,80,1);")
    X, y = cars_problem()
    n, p = X.shape
    # firstRoundMatchesIndependentWeightedDraws, evaluated as the test does.
    rs = np.random.RandomState(155)
    rows = np.sort(np.argsort(rs.random_sample(n), kind="stable")[:round(.8 * n)])
    b = nipals_coef(X[rows], y[rows], 2)
    order = np.argsort(-np.abs(b), kind="stable")
    magnitude = np.abs(b)[order]
    upper = np.cumsum(magnitude) / np.sum(magnitude)
    draws = rs.random_sample(p)
    picked = sorted({int(order[np.argmax(upper >= u)]) for u in draws})
    cases = [{
        "name": "first round equals independent weighted draws",
        "source": src.pin("firstRoundMatchesIndependentWeightedDraws",
                          "stream = RandStream('mt19937ar','Seed',155);",
                          "rows = sort(randperm(stream,n,round(.8*n)))';",
                          "upper = cumsum(magnitude)/sum(magnitude);",
                          "draws = rand(stream,1,p);",
                          "fitted = fit(patworks.featureSelection.CARSSelector(Seed=155,StopIteration=1,ReturnSamples=true),X,y);",
                          "test.verifyEqual(fitted.SampleRows{1},rows);",
                          "test.verifyEqual(fitted.getSupport(Indices=true),unique(picked));",
                          "test.verifyLessThan(fitted.Path.NumSelected,p);") | {"helper": helper},
        "problem": "cars", "options": {"seed": 155, "stopIteration": 1, "returnSamples": True},
        "expect": {"sampleRows": rows.tolist(), "support": picked},
    }, {
        "name": "path is nested and keeps the signal",
        "source": src.pin("pathIsNestedAndRecoversTheKnownSignal",
                          "full = fit(patworks.featureSelection.CARSSelector(NumIterations=12,StopIteration=12),X,y);",
                          "short = fit(patworks.featureSelection.CARSSelector(NumIterations=12,StopIteration=5),X,y);",
                          "test.verifyEqual(short.Path,full.Path(1:5,:));",
                          "test.verifyEqual(full.Path.EDFTarget([1,end]),[size(X,2);2]);",
                          "test.verifyLessThanOrEqual(full.Path.NumSelected(end),2);",
                          "test.verifyTrue(full.SupportMask(4));") | {"helper": helper},
        "problem": "cars", "full": {"numIterations": 12, "stopIteration": 12},
        "short": {"numIterations": 12, "stopIteration": 5},
        "expect": {"prefix": 5, "edfTargetEnds": [12, 2], "lastAtMost": 2, "kept": 3},
    }, {
        "name": "whole groups in every round",
        "source": src.pin("groupsAndGlobalStateArePreserved",
                          "group = repelem((1:40)',2);",
                          "NumIterations=10,StopIteration=6,ReturnSamples=true);",
                          "test.verifyNumElements(present,32);",
                          "test.verifyEqual(rows,find(ismember(group,present)));",
                          "test.verifyError(@()fit(model,X,y),'patworks:featureSelection:CARSGroups');") | {"helper": helper},
        "problem": "cars", "groups": [i // 2 for i in range(80)],
        "options": {"groupField": "group", "numIterations": 10, "stopIteration": 6, "returnSamples": True},
        "expect": {"groupsPerRound": 32, "withoutGroups": "patworks:featureSelection:CARSGroups"},
    }, {
        "name": "invalid draws and options",
        "source": src.pin("invalidDrawsAndOptionsAreExplicit",
                          "test.verifyError(@()fit(model,X,[y y]),'patworks:featureSelection:CARSResponse');",
                          "test.verifyError(@()fit(model,X(:,1),y),'patworks:featureSelection:CARSPredictors');",
                          "test.verifyError(@()fit(model,X,ones(size(y))),'patworks:featureSelection:CARSResponse');",
                          "test.verifyError(@()fit(model,ones(size(X)),y),'patworks:featureSelection:CARSDraw');",
                          "test.verifyError(@()patworks.featureSelection.CARSSelector(NumIterations=5,StopIteration=6), ...",
                          "tiny = patworks.featureSelection.CARSSelector(SampleFraction=.01);",
                          "test.verifyError(@()fit(tiny,X,y),'patworks:featureSelection:CARSSamples');") | {"helper": helper},
        "problem": "cars",
        "errors": [
            {"what": "one column", "options": {}, "data": "firstColumn", "id": "patworks:featureSelection:CARSPredictors"},
            {"what": "constant response", "options": {}, "data": "constantY", "id": "patworks:featureSelection:CARSResponse"},
            {"what": "constant predictors", "options": {}, "data": "constantX", "id": "patworks:featureSelection:CARSDraw"},
            {"what": "StopIteration > NumIterations", "options": {"numIterations": 5, "stopIteration": 6}, "data": "problem", "id": "patworks:featureSelection:CARSSchedule"},
            {"what": "SampleFraction .01", "options": {"sampleFraction": 0.01}, "data": "problem", "id": "patworks:featureSelection:CARSSamples"},
        ],
    }, {
        "name": "refitted inside every training fold",
        "source": src.pin("pipelineCVRelearnsTheSelectorInEachTrainingFold",
                          "fold = repelem(repmat((1:4)',10,1),2);",
                          "selector = patworks.featureSelection.CARSSelector(NumIterations=8,StopIteration=3, ...",
                          "pipeline = patworks.Pipeline({selector,patworks.regression.PLS(NumComponents=1,Scale=false)});",
                          "manual = fit(selector,X(train,:),y(train),Metadata=struct('Specimen',group(train)));",
                          "test.verifyEqual(fromCV.Path,manual.Path);") | {"helper": helper},
        "problem": "cars", "groups": [i // 2 for i in range(80)],
        "foldIds": [((i // 2) % 4) for i in range(80)],
        "options": {"numIterations": 8, "stopIteration": 3, "groupField": "group", "numComponents": 2},
        "plsComponents": 1,
    }]
    # AxisAndBugFixesTest: the internal cross-validation.
    src2 = Source(root, "AxisAndBugFixesTest.m")
    rs = np.random.RandomState(113)
    X2 = rs.standard_normal((60, 12))
    y2 = 5 * X2[:, 3] + 4 * X2[:, 8] + 0.05 * rs.standard_normal(60)
    cases.append({
        "name": "internal CV picks the lowest RMSECV",
        "source": src2.pin("carsDefaultReturnsTheLowestRMSECVRound",
                           "stream = RandStream('mt19937ar', 'Seed', 113);",
                           "y = 5*X(:, 4) + 4*X(:, 9) + 0.05*randn(stream, 60, 1);",
                           "fitted = fit(patworks.featureSelection.CARSSelector(NumIterations=10), X, y);",
                           "testCase.verifyEqual(height(fitted.Path), 10);",
                           "testCase.verifyEqual(fitted.BestIteration, best);",
                           "folds = mod((1:60).' - 1, 5) + 1;",
                           "testCase.verifyEqual(lowest, min(errors), RelTol=1e-10);",
                           "testCase.verifyLessThan(numel(keep), 12);",
                           "testCase.verifyGreaterThanOrEqual(kept, 8);",
                           "staged = fit(patworks.featureSelection.CARSSelector(NumIterations=10, StopIteration=3), X, y);",
                           "testCase.verifyEqual(staged.BestIteration, 3);",
                           "testCase.verifyTrue(all(isnan(staged.Path.RMSECV)));"),
        "X": X2.tolist(), "y": y2.tolist(),
        "options": {"numIterations": 10}, "staged": {"numIterations": 10, "stopIteration": 3},
        "expect": {"rounds": 10, "relTol": 1e-10, "signal": [3, 8], "seeds": list(range(1, 11)), "atLeast": 8,
                   "stagedBest": 3},
    })
    return cases


def mcuve_problem():
    rs = np.random.RandomState(77)
    X = np.c_[rs.standard_normal((80, 5)), np.zeros(80)]
    y = 4 * X[:, 2] + 0.02 * rs.standard_normal(80)
    return X, y


def mcuve_cases(root):
    src = Source(root, "MonteCarloUVESelectorTest.m")
    helper = src.pin("function [X,y,groups] = problem", "rs = RandStream('mt19937ar','Seed',77);",
                     "X = [randn(rs,80,5),zeros(80,1)];", "y = 4*X(:,3)+.02*randn(rs,80,1);",
                     "groups = repelem(\"S\"+(1:20)',4);")
    groups = [i // 4 for i in range(80)]
    cases = [{
        "name": "moments equal per-draw PLS fits",
        "source": src.pin("scoresReproducePLSSlopesAndFindKnownSignal",
                          "TopK=1,NumComponents=1,NumResamples=24,ReturnSamples=true,Scale=false);",
                          "t.verifyEqual(a.CoefficientMean,mean(B,1),AbsTol=1e-12);",
                          "t.verifyEqual(a.CoefficientSD,std(B),AbsTol=1e-12);",
                          "t.verifyEqual(a.FeatureScores(1:5),abs(mean(B(:,1:5)))./std(B(:,1:5)),RelTol=1e-12);",
                          "t.verifyEqual(a.FeatureScores(6),0);",
                          "t.verifyEqual(a.getSupport(Indices=true),3);") | {"helper": helper},
        "options": {"topK": 1, "numComponents": 1, "numResamples": 24, "returnSamples": True, "scale": False},
        "expect": {"absTol": 1e-12, "relTol": 1e-12, "zeroColumn": 5, "support": [2]},
    }, {
        "name": "seeded whole groups",
        "source": src.pin("seededGroupsStayWholeAndCallerStreamIsUntouched",
                          "NumComponents=1,NumResamples=12,Seed=25,GroupField=\"Blend\",ReturnSamples=true);",
                          "t.verifyEqual(first.SampleRows,second.SampleRows);",
                          "t.verifyEqual(numel(unique(group(rows))),round(.75*numel(unique(group))));",
                          "t.verifyError(@()fit(template,X,y),'patworks:featureSelection:MonteCarloGroups');") | {"helper": helper},
        "groups": groups,
        "options": {"topK": 2, "numComponents": 1, "numResamples": 12, "seed": 25, "groupField": "group", "returnSamples": True},
        "expect": {"groupsPerDraw": 15, "withoutGroups": "patworks:featureSelection:MonteCarloGroups"},
    }, {
        "name": "equal scores keep the earlier column; constants excluded",
        "source": src.pin("equalScoresPreferEarlierColumnAndConstantsAreExcluded",
                          "X = [zeros(size(y)),X(:,3),X(:,3)];",
                          "t.verifyEqual(f.FeatureScores(2),f.FeatureScores(3),RelTol=1e-12);",
                          "t.verifyEqual(f.getSupport(Indices=true),2);",
                          "bad = patworks.featureSelection.MCUVESelector(TopK=3,NumComponents=1,NumResamples=4);",
                          "t.verifyError(@()fit(bad,X,y),'patworks:featureSelection:InvalidTopK');",
                          "t.verifyError(@()patworks.featureSelection.MCUVESelector(TopK=1,Threshold=1), ...") | {"helper": helper},
        "options": {"topK": 1, "numComponents": 1, "numResamples": 9},
        "bad": {"topK": 3, "numComponents": 1, "numResamples": 4},
        "expect": {"support": [1], "relTol": 1e-12, "badId": "patworks:featureSelection:InvalidTopK",
                   "cutoffId": "patworks:featureSelection:MonteCarloCutoff"},
    }, {
        "name": "strict cut-off and infeasible draws",
        "source": src.pin("cutoffIsStrictAndInfeasibleDrawsRaise",
                          "threshold = patworks.featureSelection.MCUVESelector(Threshold=f.FeatureScores(3), ...",
                          "t.verifyError(@()fit(threshold,X,y),'patworks:featureSelection:MonteCarloEmpty');",
                          "small = patworks.featureSelection.MCUVESelector(TopK=1,NumComponents=4,SampleFraction=.1);",
                          "t.verifyError(@()fit(small,X(1:10,:),y(1:10)),'patworks:featureSelection:MonteCarloRank');",
                          "t.verifyError(@()fit(sel,X,2*ones(size(y))),'patworks:featureSelection:MonteCarloResponse');") | {"helper": helper},
        "options": {"topK": 1, "numComponents": 1, "numResamples": 9},
        "small": {"topK": 1, "numComponents": 4, "sampleFraction": 0.1},
        "expect": {"emptyId": "patworks:featureSelection:MonteCarloEmpty", "rankId": "patworks:featureSelection:MonteCarloRank",
                   "responseId": "patworks:featureSelection:MonteCarloResponse"},
    }, {
        "name": "refitted inside the training rows only",
        "source": src.pin("outerTestValuesCannotInfluenceSelectedWavelengths",
                          "selector = patworks.featureSelection.MCUVESelector(TopK=2,NumComponents=1, ...",
                          "split = struct('TrainIndices',(1:60)','TestIndices',(61:80)');",
                          "X(61:end,:) = 1e3-X(61:end,:);",
                          "t.verifyEqual(a.SupportMask,b.SupportMask);") | {"helper": helper},
        "groups": groups, "train": list(range(60)),
        "options": {"topK": 2, "numComponents": 1, "numResamples": 8, "groupField": "group"},
    }]
    # FastPLS1IntegrationTest: draws of replicated rows cannot carry 6 LVs.
    src2 = Source(root, "FastPLS1IntegrationTest.m")
    rs = np.random.RandomState(4)
    Xr = np.repeat(rs.standard_normal((6, 30)), 5, axis=0)
    yr = np.repeat(rs.standard_normal(6), 5)
    cases.append({
        "name": "rank-deficient draws raise",
        "source": src2.pin("mcuveRankDeficientDrawsRaiseAsBefore",
                           "X = repelem(randn(stream, 6, 30), 5, 1);   % 6 distinct rows",
                           "y = repelem(randn(stream, 6, 1), 5, 1);",
                           "NumResamples=10, SampleFraction=0.5);",
                           "testCase.verifyError(@() fit(selector, X, y), 'patworks:featureSelection:MonteCarloRank');"),
        "X": Xr.tolist(), "y": yr.tolist(),
        "options": {"topK": 5, "numComponents": 6, "numResamples": 10, "sampleFraction": 0.5},
        "expect": {"id": "patworks:featureSelection:MonteCarloRank"},
    })
    # Several responses (engine only).
    cases.append({
        "name": "several responses",
        "source": src.pin("responsewiseScoresIncludeMultipleResponses",
                          "Y = [y,10*X(:,2)+.001*X(:,1),ones(size(y))];",
                          "t.verifySize(f.ResponseScores,[3 6]);",
                          "t.verifyEqual(f.ResponseScores(3,:),zeros(1,6));",
                          "t.verifyEqual(f.FeatureScores,max(f.ResponseScores,[],1));",
                          "t.verifyEqual(f.getSupport(Indices=true),[2 3]);") | {"helper": helper},
        "options": {"topK": 2, "numComponents": 2, "numResamples": 20},
        "expect": {"support": [1, 2]},
    })
    return cases


def spa_cases(root):
    src = Source(root, "Release013SelectionTest.m")
    x = np.array([-1, 0, 1, 0.0])
    z = np.array([0, 1, 0, -1.0])
    X = np.c_[x, 2 * x, 3 * z]
    src3 = Source(root, "CoreRefactorParityTest.m")
    return [{
        "name": "projection chain removes collinearity",
        "source": src.pin("projectionChainRemovesCollinearityAndKeepsMetadata",
                          "x=[-1;0;1;0]; z=[0;1;0;-1]; X=[x,2*x,3*z];",
                          "first=patworks.featureSelection.SPASelector(NumVariables=2,StartIndex=3);",
                          "m=struct('XAxis',[100 110 125],'FeatureUnits',[\"a\",\"b\",\"c\"]);",
                          "fit=model.fit(X,z+x,Metadata=m);",
                          "t.verifyEqual(fit.Steps{1}.ProjectionOrder,[3 2]);",
                          "t.verifyEqual(Z,X(:,[2 3]));",
                          "t.verifyEqual(meta.XAxis,[110 125]);",
                          "t.verifyError(@()patworks.featureSelection.SPASelector(NumVariables=2).fit([x x]), ..."),
        "X": X.tolist(), "y": (z + x).tolist(), "axis": [100, 110, 125],
        "options": {"numVariables": 2, "startIndex": 2},
        "expect": {"projectionOrder": [2, 1], "axis": [110, 125]},
        "rankX": np.c_[x, x].tolist(), "rankId": "patworks:featureSelection:ProjectionRank",
    }, {
        "name": "the start index leads the chain; same result twice",
        "source": src3.pin("featureSelectionParityAndDeterminism",
                           "spaProto = patworks.featureSelection.SPASelector( ...",
                           "NumVariables=5, StartIndex=8);",
                           "testCase.verifyEqual(spaFit.ProjectionOrder(1), 8);",
                           "testCase.verifyEqual(spaFit.ProjectionOrder, spaFit2.ProjectionOrder);"),
        "options": {"numVariables": 5, "startIndex": 7}, "expect": {"first": 7},
    }]


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    Xc, yc = cars_problem()
    Xm, ym = mcuve_problem()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source; indices 0-based; "
                "randn problems regenerated with NumPy RandomState (see the script).",
        "problems": {"cars": {"X": Xc.tolist(), "y": yc.tolist()}, "mcuve": {"X": Xm.tolist(), "y": ym.tolist()}},
        "cars": cars_cases(root),
        "mcuve": mcuve_cases(root),
        "spa": spa_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/selectors_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {len(out['cars'])} CARS, {len(out['mcuve'])} MC-UVE and {len(out['spa'])} SPA cases, "
          f"PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

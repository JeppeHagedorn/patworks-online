#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of assessMethodPerformance into one fixture.

    python3 -I tools/extract_performance_fixtures.py /path/to/patworks

PATworks states its numbers for this function in tests/MethodPerformanceTest.m,
tests/MethodPerformanceWorkflowTest.m and one case each of
tests/MetricScaleStabilityTest.m and tests/SpectralPrecisionTest.m: small
studies made by formula, with values that can be checked by hand (a curved
line, blanks with an SD of 1, a level that is missing, nested effects whose
variances are 2, 7, 28 and 112). This script transcribes them. Every case
quotes MATLAB lines that must occur verbatim in the test (their line numbers
are recorded), so an upstream change stops the script instead of leaving a
stale fixture.

A study is written as its columns, with PATworks' names: numbers for Result,
Reference and Signal (null: missing), text for the IDs. `expect` holds what the
test asserts of the part named before the dot, with its absolute tolerance.

`assessments` holds what the tests assert of the study as a whole: criteria,
levels, the conclusion, what is refused. There `expect` is a list of [where,
how, value, tolerance]: `criteria.status` is that column of the table, `design.
missingResults` one number; how: "is", "any", "all", "sorted", "rows" (their
number), or "refused" with PATworks' identifier. The study "demonstration" is
that of demoMethodPerformance.m, which the check makes by its formula.

Not here: unbalancedCrossedDesignMatchesExplicitPairCalculation, whose results
are drawn by MATLAB's randn. tools/make_performance_reference.py makes the same
calculation on the same layout with results of its own.

Writes crates/patworks-core/tests/fixtures/performance_patworks.json, read by
crates/patworks-core/tests/performance.rs (`cases`) and by
tools/check_performance.mjs (both).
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
        start = next((k for k, line in enumerate(self.lines) if "function" in line and test in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def plain(value):
    """JSON values; NaN is null."""
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [plain(v) for v in value]
    if isinstance(value, (float, np.floating)):
        return None if math.isnan(value) else float(value)
    return int(value) if isinstance(value, np.integer) else value


def ids(values):
    return [f"{v:.17g}" if not isinstance(v, str) else v for v in values]


CURVATURE = (.36, -.18, -.36, -.18, .36)


def curvature_study():
    reference = np.repeat(np.arange(10.0, 31.0, 5.0), 4)
    result = reference + np.repeat(CURVATURE, 4) + np.tile([-.06, -.02, .02, .06], 5)
    return {"Reference": reference, "Result": result, "ReportID": ids(range(1, 21)), "Condition": ["standard"] * 20}


def fixture_study():
    reference = np.repeat([1.0, 2.0], 8)
    preparation = ids(np.repeat(np.arange(1, 9), 2))
    return {"Reference": reference, "Result": reference + np.tile([-.1, .1, 0, .2], 4), "Preparation": preparation, "ReportID": preparation}


def nested_study(lab_two=True):
    """nestedStudy: two scans, preparations, days and laboratories; the scan runs within the columns of ndgrid."""
    signs = (-1.0, 1.0)
    rows = [(scan, prep, day, lab) for lab in signs for day in signs for prep in signs for scan in signs]
    number = {-1.0: 0, 1.0: 1}
    study = {
        "Reference": [50.0] * 16, "Result": [50 + scan + 2 * prep + 4 * day + 8 * lab for scan, prep, day, lab in rows],
        "Preparation": ids(4 * number[lab] + 2 * number[day] + number[prep] + 1 for _, prep, day, lab in rows),
        "Day": ids(2 * number[lab] + number[day] + 1 for _, _, day, lab in rows), "Lab": ids(number[lab] + 1 for *_, lab in rows),
    }
    return study if lab_two else {name: column[:8] for name, column in study.items()}


def reports(study):
    """The study after averaging scans: demoMethodPerformance's report means are formed here, as the fixture would be six times as long."""
    first = {}
    for k, r in enumerate(study["ReportID"]):
        first.setdefault(r, []).append(k)
    out = {}
    for name, column in study.items():
        numeric = name in ("Reference", "Result", "Signal")
        out[name] = [float(np.mean([column[k] for k in rows])) if numeric else column[rows[0]] for rows in first.values()]
    return out


def demo_reports():
    curvature = np.array(CURVATURE)
    study = {name: [] for name in ("Reference", "Result", "Signal", "ReportID", "Lab")}
    for level in range(1, 6):
        for lab in range(1, 5):
            for day in range(1, 4):
                for prep in range(1, 3):
                    for scan in range(1, 4):
                        reference = 5.0 + 5 * level
                        offset = curvature[level - 1] + .16 * (scan - 2) + .22 * (prep - 1.5) + .24 * (day - 2) + .3 * (lab - 2.5)
                        study["Reference"].append(reference)
                        study["Result"].append(reference + offset)
                        study["Signal"].append(3 * reference + .12 * (scan - 2))
                        study["ReportID"].append(f"P{level}-{lab}-{day}-{prep}")
                        study["Lab"].append(f"L{lab}")
    return reports(study)


def cases(root):
    main, flow, scale = (Source(root, f"{name}.m") for name in ("MethodPerformanceTest", "MethodPerformanceWorkflowTest", "MetricScaleStabilityTest"))
    demo_file = (root / "examples/demoMethodPerformance.m").read_text()
    for line in ("[scan,prep,day,lab,level] = ndgrid(1:3,1:2,1:3,1:4,1:5);", "curvature = [.36;-.18;-.36;-.18;.36];",
                 "offset = curvature(level(:))+.16*(scan(:)-2)+.22*(prep(:)-1.5) ...", "+.24*(day(:)-2)+.3*(lab(:)-2.5);"):
        if line not in demo_file:
            sys.exit(f"demoMethodPerformance.m: line not found: {line}")
    nan = math.nan
    curved = {"helper": main.pin("d = curvatureStudy()", "bias = repelem([.36;-.18;-.36;-.18;.36],4);",
                                 "result = reference+bias+repmat([-.06;-.02;.02;.06],5,1);")}
    pairs = {"helper": flow.pin("d = fixtureStudy()", "prep = repelem((1:8)',2);", "d = table(ref,ref+repmat([-.1;.1;0;.2],4,1),prep,prep, ...")}
    curve, fixture = curvature_study(), fixture_study()
    effects = {"helper": main.pin("d = nestedStudy()", "[scan,prep,day,lab] = ndgrid([-1;1],[-1;1],[-1;1],[-1;1]);", "y = 50+scan+2*prep+4*day+8*lab;",
                                  "p = findgroups(lab(:),day(:),prep(:));", "d = table(repmat(50,16,1),y(:),p,findgroups(lab(:),day(:)),findgroups(lab(:)), ...")}
    nested = nested_study()
    precision = Source(root, "SpectralPrecisionTest.m")
    x = np.repeat([.2, .6, 1.7, 4.1], 3)
    missing = {**fixture, "Result": np.where(fixture["Reference"] == 2, nan, fixture["Result"])}
    out = [
        {
            "name": "a curved line with a perfect slope",
            "source": main.pin("curvatureSurvivesPerfectAgreement", 'a = assess(d,IndependentUnit="ReportID",LinearityLimit=.2,BiasLimit=.2);',
                               "t.verifyEqual(a.Agreement.Slope,1,AbsTol=1e-12);", "t.verifyEqual(a.Agreement.Intercept,0,AbsTol=1e-12);",
                               "t.verifyEqual(a.Agreement.Bias,0,AbsTol=1e-12);", "t.verifyEqual(a.Agreement.MaxDeparture,.36,AbsTol=1e-12);",
                               "t.verifyEqual(a.Levels.Bias,[.36;-.18;-.36;-.18;.36],AbsTol=1e-12);") | curved,
            "study": curve, "options": {"independentUnit": "ReportID"},
            "expect": {"agreement.slope": [1, 1e-12], "agreement.intercept": [0, 1e-12], "agreement.bias": [0, 1e-12],
                       "agreement.maxDeparture": [.36, 1e-12], "levels.bias": [list(CURVATURE), 1e-12]},
        },
        {
            "name": "the interval of one report is wider than that of the mean",
            "source": main.pin("intervalForIndividualWiderThanMean", 'a = assess(curvatureStudy(),IndependentUnit="ReportID",ErrorLimit=.6);',
                               "t.verifyGreaterThan(a.Levels.FutureUpper,a.Levels.BiasUpper);", "t.verifyTrue(all(isfinite(a.Levels.FutureLower)));") | curved,
            "study": curve, "options": {"independentUnit": "ReportID", "errorLimit": .6}, "expect": {"levels.futureWiderThanBias": [True, 0]},
        },
        {
            "name": "one laboratory gives no interval for a report",
            "source": main.pin("noInventedIndependentResults", "d.Lab = ones(height(d),1);", 'a = assess(d,IndependentUnit="Lab",ErrorLimit=.5);',
                               "t.verifyTrue(all(isnan(a.Levels.FutureLower)));") | curved,
            "study": {**curve, "Lab": ["1"] * 20}, "options": {"independentUnit": "Lab", "errorLimit": .5}, "expect": {"levels.futureLower": [[nan] * 5, 0]},
        },
        {
            "name": "a report of three scans counts as one",
            "source": main.pin("unequalScanCountsGiveEqualWeightToReports", 'd = table([10;10;10;10],[12;12;12;8],["a";"a";"a";"b"], ...',
                               "t.verifyEqual(a.Levels.Bias,0,AbsTol=1e-12);", "t.verifyEqual(a.Levels.Reports,2);"),
            "study": {"Reference": [10.0] * 4, "Result": [12.0, 12.0, 12.0, 8.0], "ReportID": ["a", "a", "a", "b"]}, "options": {"independentUnit": "ReportID"},
            "expect": {"levels.bias": [[0], 1e-12], "levels.reports": [[2], 0]},
        },
        {
            "name": "a reference of zero and a missing one",
            "source": main.pin("missingAndZeroReference", "d = table([0;0;NaN],[.1;.2;NaN],VariableNames=[\"Reference\",\"Result\"]);",
                               "t.verifyTrue(isnan(a.Levels.RecoveryPercent));", "t.verifyTrue(isnan(a.Agreement.Slope));"),
            "study": {"Reference": [0.0, 0.0, nan], "Result": [.1, .2, nan]}, "options": {}, "expect": {"levels.recoveryPercent": [[nan], 0], "agreement.slope": [nan, 0]},
        },
        {
            "name": "the slope of the signal is another number than that of the result",
            "source": main.pin("signalAndAgreementAreDifferent", "d.Signal = 3*d.Reference+4;", 'a = assess(d,SignalUnits="AU",IndependentUnit="ReportID",VarianceRatio=1);',
                               "t.verifyEqual(a.Sensitivity.Slope,3,AbsTol=1e-12);", "t.verifyGreaterThan(a.Agreement.DemingSlope,0);") | curved,
            "study": {**curve, "Signal": 3 * curve["Reference"] + 4}, "options": {"independentUnit": "ReportID", "varianceRatio": 1},
            "expect": {"sensitivity.slope": [3, 1e-12], "agreement.demingSlopePositive": [True, 0]},
        },
        {
            "name": "blanks, low levels and system checks",
            "source": main.pin("blankLowLevelAndSystemChecks", "d = table([0;0;0;1;1;2;2;3;3;5;5;5], ...", "[0;0;0;1;1.1;2;2;3;3;5.05;5.4;NaN], ...",
                               "[-1;0;1;2;2;4;4;6;6;10;10;10], ...", "t.verifyEqual(a.Sensitivity.BlankSD,1,AbsTol=1e-12);",
                               "t.verifyEqual(a.Sensitivity.EstimatedDL,1.65,AbsTol=1e-12);", "t.verifyEqual(a.Sensitivity.EstimatedQL,5,AbsTol=1e-12);",
                               "t.verifyEqual(a.LowLevels.Reports,2);", "t.verifyEqual(a.Agreement.Reports,4);"),
            "study": {"Reference": [0.0, 0, 0, 1, 1, 2, 2, 3, 3, 5, 5, 5], "Result": [0.0, 0, 0, 1, 1.1, 2, 2, 3, 3, 5.05, 5.4, nan],
                      "Signal": [-1.0, 0, 1, 2, 2, 4, 4, 6, 6, 10, 10, 10], "Role": ["blank"] * 3 + ["low-level"] * 2 + ["validation"] * 4 + ["system-check"] * 3,
                      "ReportID": ids(range(1, 13))},
            "options": {"independentUnit": "ReportID"},
            "expect": {"sensitivity.blankSD": [1, 1e-12], "sensitivity.estimatedDL": [1.65, 1e-12], "sensitivity.estimatedQL": [5, 1e-12],
                       "lowLevels.reports": [[2], 0], "agreement.reports": [4, 0]},
        },
        {
            "name": "an ID column of the user's own as the unit",
            "source": flow.pin("independentIDColumnSurvivesNormalization", 'd.IndependentID = "sample-"+d.ReportID;', "t.verifyEqual(a.Levels.IndependentUnits,[4;4]);") | pairs,
            "study": {**fixture, "IndependentID": [f"sample-{r}" for r in fixture["ReportID"]]}, "options": {"independentUnit": "IndependentID"},
            "expect": {"levels.independentUnits": [[4, 4], 0]},
        },
        {
            "name": "perfect repeats leave no pure error for an F test",
            "source": flow.pin("perfectReplicatesHaveNoPureErrorForAnFTest", "x = repelem([.2;.6;1.7;4.1],3);", "d = table(x,1.7*x+.31,(1:numel(x))',",
                               "t.verifyTrue(isnan(a.Agreement.LackOfFitP));", "t.verifyTrue(isnan(a.Agreement.LackOfFitF));"),
            "study": {"Reference": x, "Result": 1.7 * x + .31, "ID": ids(range(1, 13))}, "options": {"independentUnit": "ID"},
            "expect": {"agreement.lackOfFitP": [nan, 0], "agreement.lackOfFitF": [nan, 0]},
        },
        {
            "name": "a level without a result stays in the table",
            "source": flow.pin("entirelyMissingLevelCannotDisappearFromDecision", "d.Result(d.Reference==2) = NaN;", "t.verifyEqual(a.Levels.Reference,[1;2]);",
                               "t.verifyEqual(a.Levels.MissingPairs,[0;4]);", "t.verifyEqual(a.Levels.Reports,[4;0]);") | pairs,
            "study": missing, "options": {"independentUnit": "ReportID"},
            "expect": {"levels.reference": [[1, 2], 0], "levels.missingPairs": [[0, 4], 0], "levels.reports": [[4, 0], 0]},
        },
        {
            "name": "the slope of the signal from level to level",
            "source": flow.pin("sensitivityShowsLocalSignalChanges", "d.Signal = 2*d.Reference;", "t.verifyEqual(a.SignalResponse.AdjacentSlope,[NaN;2],AbsTol=1e-12);") | pairs,
            "study": {**fixture, "Signal": 2 * fixture["Reference"]}, "options": {}, "expect": {"signalResponse.adjacentSlope": [[nan, 2], 1e-12]},
        },
        {
            "name": "the demonstration study (its validation reports)",
            "source": flow.pin("demoReproducesIllustrativeCurvature", "t.verifyEqual(result.Assessment.Agreement.Slope,1,AbsTol=1e-10);",
                               "t.verifyEqual(result.Assessment.Agreement.MaxDeparture,.36,AbsTol=1e-10);"),
            "study": demo_reports(), "options": {"independentUnit": "Lab"}, "expect": {"agreement.slope": [1, 1e-10], "agreement.maxDeparture": [.36, 1e-10]},
        },
    ]
    out += [
        {
            "name": "nested effects of known variance, four scans per result",
            "source": main.pin("nestedComponentsHaveKnownValues", "a = assess(d,ScansPerResult=4,NumSimulations=0);", "v = [2;7;28;112];",
                               "t.verifyEqual(a.Components.Variance,v,AbsTol=1e-9);", "t.verifyEqual(a.Precision.SD,sqrt([.5;7.5;35.5;147.5]),AbsTol=1e-8);") | effects,
            "study": nested, "options": {"scansPerResult": 4, "numSimulations": 0},
            "expect": {"components.variance": [[2, 7, 28, 112], 1e-9], "precision.sd": [np.sqrt([.5, 7.5, 35.5, 147.5]), 1e-8]},
        },
        {
            "name": "the same with one scan per result: 1.5 more variance at every scope",
            "source": main.pin("scanAveragingOnlyReducesScanVariance", "t.verifyEqual(a.Precision.SD.^2-b.Precision.SD.^2,repmat(1.5,4,1),AbsTol=1e-8);") | effects,
            "study": nested, "options": {"numSimulations": 0}, "expect": {"precision.variance": [[2, 9, 37, 149], 1e-8]},
        },
        {
            "name": "an analyst who changes with the day",
            "source": main.pin("confoundedTermsAreDisclosed", "d.Analyst = d.Day;", "t.verifyTrue(all(isnan(a.Components.Variance(rows))));",
                               "t.verifyEqual(a.Precision.SD(3),sqrt(37),AbsTol=1e-8);", 't.verifyTrue(any(contains(a.Design.Notes,"Day") & contains(a.Design.Notes,"Analyst")));') | effects,
            "study": {**nested, "Analyst": nested["Day"]}, "options": {"numSimulations": 0},
            "expect": {"components.variance": [[2, 7, nan, nan, 112], 1e-9], "precision.intermediate": [math.sqrt(37), 1e-8], "notes": [["Day", "Analyst"], 0]},
        },
        {
            "name": "one laboratory says nothing of reproducibility",
            "source": main.pin("singleLabCannotSupportReproducibility", 'a = assess(d(d.Lab==1,:),Scope="reproducibility",PrecisionLimit=100);', "t.verifyTrue(isnan(a.Precision.SD(4)));") | effects,
            "study": nested_study(False), "options": {}, "expect": {"precision.reproducibility": [nan, 0]},
        },
        {
            "name": "simulated intervals repeat with the seed",
            "source": main.pin("deterministicPrecisionUncertainty", "a = assess(d,NumSimulations=80,Seed=12);", "b = assess(d,NumSimulations=80,Seed=12);",
                               "t.verifyEqual(a.Precision.Upper,b.Precision.Upper,AbsTol=1e-10);", "t.verifyTrue(all(a.Precision.Upper>a.Precision.Lower));") | effects,
            "study": nested, "options": {"numSimulations": 80, "seed": 12}, "expect": {"precision.upperAboveLower": [True, 0]},
        },
        {
            "name": "thirty scans of one preparation",
            "source": main.pin("repeatedDecimalTargetRetainsExactLevelAndScans", "d = table(repmat(target,30,1),result,ones(30,1),ones(30,1), ...",
                               "t.verifyEqual(a.Reports.Reference,target);", "t.verifyEqual(a.Levels.Reference,target);", "std(result),AbsTol=1e-10);"),
            "study": {"Reference": [.9] * 30, "Result": np.arange(1.0, 31.0), "ReportID": ["1"] * 30, "Preparation": ["1"] * 30}, "options": {"numSimulations": 0},
            "expect": {"levels.reference": [[.9], 0], "precision.scan": [np.arange(1.0, 31.0).std(ddof=1), 1e-10]},
        },
        {
            "name": "precision without a reference value",
            "source": main.pin("userCanAssessPrecisionWithoutAssays", 'd.Level = repmat("control",height(d),1);', "d.Reference(:) = NaN;",
                               "t.verifyEqual(a.Precision.SD(1),sqrt(2),AbsTol=1e-9);", "t.verifyEmpty(a.Levels);") | effects,
            "study": {**nested, "Level": ["control"] * 16, "Reference": [nan] * 16}, "options": {"numSimulations": 0},
            "expect": {"precision.scan": [math.sqrt(2), 1e-9], "levels.reference": [[], 0]},
        },
        {
            "name": "preparations numbered anew on each day",
            "source": precision.pin("reusedNestedLabelsAreRejected", "reused.Preparation = mod(study.Preparation-1,2)+1;", "scalar = table(X(:,1),study.Material,reused.Preparation,study.Day,study.Lab, ...",
                                    "t.verifyWarning(@() patworks.validation.assessMethodPerformance(scalar,NumSimulations=0), ...", "'patworks:validation:NestedIdentity');") | effects,
            "study": {**nested, "Preparation": ids([1, 1, 2, 2] * 4)}, "options": {"numSimulations": 0},
            "expect": {"reusedIdentity": [["Preparation", "Day", "1"], 0]},
        },
    ]
    for shift, name in ((0, "static"), (1, "moving")):
        out.append({
            "name": f"two conditions: {name}",
            "source": main.pin("conditionSpecificEvidence", 'd = curvatureStudy();', "e.ReportID = e.ReportID+height(d); e.Result = e.Result+1;",
                               "t.verifyEqual(sort(a.Agreement.Bias),[0;1],AbsTol=1e-12);") | curved,
            "study": {**curve, "Result": curve["Result"] + shift}, "options": {"independentUnit": "ReportID"}, "expect": {"agreement.bias": [shift, 1e-12]},
        })
    line = "multiplier = struct('one',1,'micro',1e-12,'tera',1e12,'tiny',1e-170,'huge',1e160)"
    if not any(line in text for text in scale.lines):
        sys.exit(f"{scale.name}: line not found: {line}")
    half, eighth, quarter = math.sqrt(.5), math.sqrt(1 / 8), 1 / 4
    for s in (1.0, 1e-12, 1e12, 1e-170, 1e160):
        reference = s * np.array([1.0, 1, 2, 2, 3, 3])
        out.append({
            "name": f"units times {s:g}",
            "source": scale.pin("methodAgreementFollowsTheUnits", "result = reference+s*[0.25;-0.25;0.5;-0.5;0.25;-0.25];", "testCase.verifyEqual(summary.Bias,0,AbsTol=1e-14*s);",
                                "testCase.verifyEqual(summary.RMSE,s*sqrt(1/8),RelTol=1e-13);", "testCase.verifyEqual(summary.Slope,1,AbsTol=1e-13);",
                                "testCase.verifyEqual(summary.Intercept,0,AbsTol=1e-13*s);", "testCase.verifyEqual(levels.SD,s*sqrt([1/8;1/2;1/8]),RelTol=1e-13);",
                                "testCase.verifyEqual(levels.RMSE,s*sqrt([1/16;1/4;1/16]),RelTol=1e-13);"),
            "study": {"Reference": reference, "Result": reference + s * np.array([.25, -.25, .5, -.5, .25, -.25])}, "options": {},
            "expect": {"agreement.bias": [0, 1e-14 * s], "agreement.rmse": [s * eighth, 1e-13 * s * eighth], "agreement.slope": [1, 1e-13], "agreement.intercept": [0, 1e-13 * s],
                       "levels.sd": [[s * eighth, s * half, s * eighth], 1e-13 * s * eighth], "levels.rmse": [[s * quarter, s * .5, s * quarter], 1e-13 * s * quarter]},
        })
    return out


def assessments(root):
    main, flow = (Source(root, f"{name}.m") for name in ("MethodPerformanceTest", "MethodPerformanceWorkflowTest"))
    nan = math.nan
    curve, fixture = curvature_study(), fixture_study()
    second = fixture["Reference"] == 2
    numbered = {**curve, "ReportID": ids(range(21, 41)), "Result": curve["Result"] + 1, "Condition": ["moving"] * 20}
    both = {name: [*({**curve, "Condition": ["static"] * 20}[name]), *numbered[name]] for name in curve}
    missing_first = fixture["Result"].copy()
    missing_first[0] = nan
    last = {"Role": ["validation"] * 15 + ["system-check"], "ReportID": fixture["ReportID"][:-1] + ["30"], "Preparation": fixture["Preparation"][:-1] + [None]}
    blanks = {"Reference": [0.0, 0, 0, 1, 1, 2, 2, 3, 3, 5, 5, 5], "Result": [0.0, 0, 0, 1, 1.1, 2, 2, 3, 3, 5.05, 5.4, nan], "Signal": [-1.0, 0, 1, 2, 2, 4, 4, 6, 6, 10, 10, 10],
              "Role": ["blank"] * 3 + ["low-level"] * 2 + ["validation"] * 4 + ["system-check"] * 3, "ReportID": ids(range(1, 13))}
    inside, outside, unclear = "within criterion", "outside criterion", "insufficient evidence"
    given = {"units": "mg/mL"}
    quiet = {"numSimulations": 0}

    def case(name, source, study, options, *expect):
        return {"name": name, "source": source, "study": study, "options": options, "expect": [list(e) for e in expect]}

    return [
        case("a curved line passes no limit it exceeds",
             main.pin("curvatureSurvivesPerfectAgreement", 'a = assess(d,IndependentUnit="ReportID",LinearityLimit=.2,BiasLimit=.2);', 't.verifyTrue(any(a.Criteria.Status=="outside criterion"));'),
             curve, given | {"independentUnit": "ReportID", "linearityLimit": .2, "biasLimit": .2}, ("criteria.status", "any", outside)),
        case("one laboratory cannot meet a limit of reproducibility",
             main.pin("singleLabCannotSupportReproducibility", 'a = assess(d(d.Lab==1,:),Scope="reproducibility",PrecisionLimit=100);',
                      't.verifyEqual(a.Criteria.Status(a.Criteria.Characteristic=="Precision"),"insufficient evidence");'),
             nested_study(False), given | {"scope": "reproducibility", "precisionLimit": 100}, ("criteria.characteristic", "is", ["Precision"]), ("criteria.status", "is", [unclear])),
        case("three scans are one report",
             main.pin("unequalScanCountsGiveEqualWeightToReports", "t.verifyEqual(sort(a.Reports.Scans),[1;3]);"),
             {"Reference": [10.0] * 4, "Result": [12.0, 12.0, 12.0, 8.0], "ReportID": ["a", "a", "a", "b"]}, given | {"independentUnit": "ReportID"}, ("reports.scans", "sorted", [1, 3])),
        case("a decimal target is kept exactly, and has its precision at the level",
             main.pin("repeatedDecimalTargetRetainsExactLevelAndScans", "a = assess(d,PrecisionByLevel=true,NumSimulations=0);", "t.verifyEqual(a.Reports.Reference,target);", "t.verifyEqual(a.Levels.Reference,target);",
                      't.verifyEqual(a.PrecisionByLevel.SD(a.PrecisionByLevel.Scope=="scan"), ...', "std(result),AbsTol=1e-10);"),
             {"Reference": [.9] * 30, "Result": np.arange(1.0, 31.0), "ReportID": ["1"] * 30, "Preparation": ["1"] * 30}, given | quiet | {"precisionByLevel": True},
             ("reports.reference", "is", [.9]), ("levels.reference", "is", [.9]), ("precisionByLevel[scope=scan].sd", "is", [np.arange(1.0, 31.0).std(ddof=1)], 1e-10)),
        case("one laboratory decides nothing about single reports",
             main.pin("noInventedIndependentResults", 'a = assess(d,IndependentUnit="Lab",ErrorLimit=.5);', "t.verifyTrue(all(isnan(a.Levels.FutureLower)));", 't.verifyTrue(all(a.Criteria.Status=="insufficient evidence"));'),
             {**curve, "Lab": ["1"] * 20}, given | {"independentUnit": "Lab", "errorLimit": .5}, ("levels.futureLower", "all", nan), ("criteria.status", "all", unclear)),
        case("missing results are counted",
             main.pin("missingAndZeroReference", "t.verifyEqual(a.Design.MissingResults,1);"), {"Reference": [0.0, 0.0, nan], "Result": [.1, .2, nan]}, given, ("design.missingResults", "is", 1)),
        case("without a limit there is no verdict",
             main.pin("noCriteriaProducesNoVerdict", 't.verifyEqual(a.Conclusion,"no criteria supplied");'), curve, given, ("conclusion", "is", "no criteria supplied"), ("criteria", "rows", 0)),
        case("the slope of the signal has its units",
             main.pin("signalAndAgreementAreDifferent", "d.Signal = 3*d.Reference+4;", 't.verifyEqual(a.Sensitivity.Units,"AU / mg/mL");'),
             {**curve, "Signal": 3 * curve["Reference"] + 4}, given | {"signalUnits": "AU", "independentUnit": "ReportID", "varianceRatio": 1}, ("sensitivity.units", "is", ["AU / mg/mL"])),
        case("system checks against their limit",
             main.pin("blankLowLevelAndSystemChecks", 'a = assess(d,CheckLimit=.1,IndependentUnit="ReportID");', 't.verifyEqual(a.SystemChecks.Status,["within criterion";"outside criterion";"insufficient evidence"]);'),
             blanks, given | {"checkLimit": .1, "independentUnit": "ReportID"}, ("systemChecks.status", "is", [inside, outside, unclear])),
        case("two scans of one name are refused",
             main.pin("duplicateScansRejected", "d = curvatureStudy(); d.ScanID = ones(height(d),1);", "t.verifyError(@()assess(d),'patworks:validation:ScanID');"),
             {**curve, "ScanID": ["1"] * 20}, given, ("", "refused", "patworks:validation:ScanID")),
        case("one report of several references is refused",
             main.pin("inconsistentReportReferencesRejected", "d = curvatureStudy(); d.ReportID(:) = 1;", "t.verifyError(@()assess(d),'patworks:validation:MixedReport');"),
             {**curve, "ReportID": ["1"] * 20}, given, ("", "refused", "patworks:validation:MixedReport")),
        case("each condition by itself",
             main.pin("conditionSpecificEvidence", 'e = d; d.Condition(:) = "static"; e.Condition(:) = "moving";', "e.ReportID = e.ReportID+height(d); e.Result = e.Result+1;", "t.verifyEqual(sort(a.Agreement.Bias),[0;1],AbsTol=1e-12);"),
             both, given | {"independentUnit": "ReportID"}, ("agreement.bias", "sorted", [0, 1], 1e-12)),
        case("an ID column of the user's own is kept",
             flow.pin("independentIDColumnSurvivesNormalization", 'd.IndependentID = "sample-"+d.ReportID;', "t.verifyEqual(a.Levels.IndependentUnits,[4;4]);", "t.verifyEqual(a.Observations.IndependentID,d.IndependentID);"),
             {**fixture, "IndependentID": [f"sample-{r}" for r in fixture["ReportID"]]}, quiet | {"independentUnit": "IndependentID"},
             ("levels.independentUnits", "is", [4, 4]), ("observations.independentId", "is", [f"sample-{r}" for r in fixture["ReportID"]])),
        case("one simulated study gives no interval",
             flow.pin("oneSimulationCannotGivePrecisionUncertainty", "t.verifyError(@()patworks.validation.assessMethodPerformance(fixtureStudy(),NumSimulations=1), ...", "'patworks:validation:Simulations');"),
             fixture, {"numSimulations": 1}, ("", "refused", "patworks:validation:Simulations")),
        case("a level without results cannot disappear from the decision",
             flow.pin("entirelyMissingLevelCannotDisappearFromDecision", 'a = patworks.validation.assessMethodPerformance(d,IndependentUnit="ReportID",BiasLimit=5,NumSimulations=0);',
                      't.verifyEqual(a.TestedLevels.Status(2),"insufficient evidence");', 't.verifyEqual(a.Conclusion,"insufficient evidence");'),
             {**fixture, "Result": np.where(second, nan, fixture["Result"])}, quiet | {"independentUnit": "ReportID", "biasLimit": 5}, ("testedLevels[1].status", "is", unclear), ("conclusion", "is", unclear)),
        case("the levels that fail are named, and each has its precision",
             flow.pin("criteriaLocateTheAffectedLevels", "d.Result(d.Reference==2) = d.Result(d.Reference==2)+1;", "BiasLimit=.45,PrecisionByLevel=true,NumSimulations=0);",
                      't.verifyEqual(a.TestedLevels.Status,["within criterion";"outside criterion"]);', "t.verifyEqual(height(a.PrecisionByLevel),8);", "t.verifyEqual(a.PrecisionByLevel.Reference,repelem([1;2],4));"),
             {**fixture, "Result": fixture["Result"] + second}, quiet | {"independentUnit": "ReportID", "biasLimit": .45, "precisionByLevel": True},
             ("testedLevels.status", "is", [inside, outside]), ("precisionByLevel", "rows", 8), ("precisionByLevel.reference", "is", [1] * 4 + [2] * 4)),
        case("the demonstration study",
             flow.pin("demoReproducesIllustrativeCurvature", "t.verifyEqual(result.Assessment.Agreement.Slope,1,AbsTol=1e-10);", "t.verifyEqual(result.Assessment.Agreement.MaxDeparture,.36,AbsTol=1e-10);",
                      "t.verifyEqual(result.Assessment.SystemSuitability.Outside,1);"),
             "demonstration", {"independentUnit": "Lab", "checkLimit": .25}, ("agreement.slope", "is", [1], 1e-10), ("agreement.maxDeparture", "is", [.36], 1e-10), ("systemSuitability.outside", "is", [1])),
        case("an incomplete report is missing",
             flow.pin("missingMemberLeavesReportIncomplete", "d = fixtureStudy(); d.Result(1) = NaN;", "t.verifyTrue(isnan(a.Reports.Result(1)));", "t.verifyEqual(a.Reports.UsableScans(1),1);"),
             {**fixture, "Result": missing_first}, quiet, ("reports[0].result", "is", nan), ("reports[0].usableScans", "is", 1)),
        case("columns of other names, from a file",
             flow.pin("exportFromMappedCSV", 'd = renamevars(fixtureStudy(),["Result","Reference"],["PAT","HPLC"]);', "a = patworks.validation.assessMethodPerformance(file,ColumnMap=struct('Result',\"PAT\",'Reference',\"HPLC\"));",
                      "t.verifyEqual(a.Agreement.Reports,8);"),
             {"PAT": fixture["Result"], "HPLC": fixture["Reference"], "Preparation": fixture["Preparation"], "ReportID": fixture["ReportID"]}, {"columnMap": {"Result": "PAT", "Reference": "HPLC"}}, ("agreement.reports", "is", [8])),
        case("a limit for system checks that were not made",
             flow.pin("emptyCheckEvidenceIsExplicit", "a = patworks.validation.assessMethodPerformance(fixtureStudy(),CheckLimit=.2,NumSimulations=0);", 't.verifyEqual(a.SystemSuitability.Status,"insufficient evidence");'),
             fixture, quiet | {"checkLimit": .2}, ("systemSuitability.status", "is", [unclear])),
        case("a system check needs no preparation",
             flow.pin("roleSpecificIDsCanBeAbsent", 'd.Role(end) = "system-check"; d.ReportID(end) = 30;', "d.Preparation(end) = missing;", "t.verifyEqual(height(a.SystemChecks),1);"),
             {**fixture, **last}, quiet | {"checkLimit": 1}, ("systemChecks", "rows", 1)),
    ]


def projected(root):
    """projectedIntervalTracksReportingProtocol compares two calls: the interval with one scan per result is twice as wide as with four."""
    flow = Source(root, "MethodPerformanceWorkflowTest.m")
    source = flow.pin("projectedIntervalTracksReportingProtocol", 'a = patworks.validation.assessMethodPerformance(d,ScansPerResult=1,Scope="scan", ...', 'b = patworks.validation.assessMethodPerformance(d,ScansPerResult=4,Scope="scan", ...',
                      "2*(b.Levels.ProjectedUpper-b.Levels.ProjectedLower),AbsTol=1e-10);", "t.verifyEqual(b.Levels.Bias,a.Levels.Bias,AbsTol=1e-12);", "t.verifyTrue(all(isnan(a.Levels.FutureUpper)));")
    return {"source": source, "study": fixture_study(), "options": {"scope": "scan", "projectedErrorLimit": .2, "numSimulations": 0}, "scansPerResult": [1, 4], "widthTolerance": 1e-10, "biasTolerance": 1e-12}


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "cases": plain(cases(root)),
        "assessments": plain(assessments(root)),
        "projected": plain(projected(root)),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/performance_patworks.json"
    # One line per case: the studies are columns of numbers.
    lists = [(name, ",\n  ".join(json.dumps(case) for case in out.pop(name))) for name in ("cases", "assessments")]
    last = json.dumps(out.pop("projected"))
    target.write_text(json.dumps(out, indent=1)[:-2] + "".join(f',\n "{name}": [\n  {lines}\n ]' for name, lines in lists) + f',\n "projected": {last}\n}}\n')
    written = json.loads(target.read_text())
    print(f"wrote {target.name}: {len(written['cases'])} cases, {len(written['assessments'])} assessments; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

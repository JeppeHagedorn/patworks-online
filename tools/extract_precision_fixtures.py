#!/usr/bin/env python3
"""Copy PATworks' reference cases of assessSpectralPrecision,
writeSpectralPrecisionReport and propagateSpectralUncertainty into one JSON.

    python3 -I tools/extract_precision_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/precision_patworks.json, read by
crates/patworks-core/tests/precision_reference.rs and
tools/check_validation.mjs (validation group, part 2).

Sources (PATworks commit b882c28):

- tests/fixtures/spectral_precision_reference.json, the independent NumPy
  port PATworks pins assessSpectralPrecision to (SpectralPrecisionTest,
  AbsTol 1e-10 / RelTol 1e-9), copied whole and pinned by SHA-256;
- the hand cases of tests/SpectralPrecisionTest.m (closed forms of the
  balanced nested study, planning, contrasts, aliasing, exclusions, the
  report's file list) with their inputs rebuilt here exactly as the test's
  helpers build them (nestedStudy, twoMaterialStudy, wideStudy);
- tests/MonteCarloSuiteTest.m (propagateSpectralUncertainty): its data
  draw MATLAB's randn, so the case is recorded as its properties, on the
  same design with a deterministic disturbance in place of the noise.

Each case quotes MATLAB lines that must occur verbatim in its test
function (line numbers recorded); if one is gone the script stops. Study
columns are written as text, as PATworks' identifiers() turns numbers into
"%.17g" text. Arrays are row-major nested lists; NaN is null, infinities
the strings "Infinity" / "-Infinity". Row indices are 0-based.
"""
import hashlib
import json
import math
import pathlib
import re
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
                      if re.search(rf"^\s*function\b.*\b{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def enc(value):
    if isinstance(value, dict):
        return {k: enc(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [enc(v) for v in value]
    if isinstance(value, np.ndarray):
        return enc(value.tolist())
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        v = float(value)
        if math.isnan(v):
            return None
        if math.isinf(v):
            return "Infinity" if v > 0 else "-Infinity"
        return v
    return value


def g17(values):
    """PATworks identifiers(): numbers as "%.17g" text."""
    return ["%.17g" % v for v in values]


def nested_study():
    """SpectralPrecisionTest>nestedStudy: 2 scans x 2 preparations x 2 days x
    2 labs (ndgrid, scan fastest); channel 2 = 2*channel 1 + 7; Preparation
    = findgroups(lab, day, prep), Day = findgroups(lab, day), Lab = findgroups(lab)."""
    i = np.arange(16)
    scan, prep, day, lab = [np.where((i >> b) & 1, 1, -1) for b in range(4)]
    y = 50 + scan + 2 * prep + 4 * day + 8 * lab
    X = np.column_stack([y, 2 * y + 7]).astype(float)
    preparation = 1 + 4 * (lab == 1) + 2 * (day == 1) + (prep == 1)
    dayg = 1 + 2 * (lab == 1) + (day == 1)
    labg = 1 + (lab == 1)
    study = {"Material": g17([50] * 16), "Preparation": g17(preparation), "Day": g17(dayg), "Lab": g17(labg)}
    return X, study, scan


def two_material_study():
    X1, s1, _ = nested_study()
    y2 = 50 + 3 * (X1[:, 0] - 50)
    X2 = np.column_stack([y2, 2 * y2 + 7])
    study = {"Material": ["1"] * 16 + ["2"] * 16,
             "Preparation": s1["Preparation"] + g17([int(v) + 100 for v in s1["Preparation"]]),
             "Day": s1["Day"] * 2, "Lab": s1["Lab"] * 2}
    return np.vstack([X1, X2]), study


def wide_study(p):
    X, study, _ = nested_study()
    y = X[:, 0]
    rows = np.arange(1, 17)[:, None]
    cols = np.arange(1, p + 1)[None, :]
    W = np.outer(y, 1 + np.arange(p) / p) + 0.4 * np.sin(rows * cols)
    W[:, 0] = y
    return W, study


def precision(root):
    src = Source(root, "SpectralPrecisionTest.m")
    ref_path = root / "tests/fixtures/spectral_precision_reference.json"
    ref_bytes = ref_path.read_bytes()
    reference = json.loads(ref_bytes)
    X, study, scan = nested_study()
    cases = {}
    cases["reference"] = {
        "pin": src.pin("matchesIndependentReference", "'fixtures','spectral_precision_reference.json')));",
                       "args = {'ScansPerResult',scans,'PreparationsPerResult',preps,'NumSimulations',0};",
                       "name+\" signed\",AbsTol=1e-10,RelTol=1e-9);",
                       "t.verifyEqual(row.ObservedMeanVariance,mean(averaging(r).Observed(1:p)), ...",
                       "name,AbsTol=1e-12,RelTol=1e-10);"),
        "file": "tests/fixtures/spectral_precision_reference.json",
        "sha256": hashlib.sha256(ref_bytes).hexdigest(),
        "cases": reference["Cases"],
    }
    cases["nested"] = {
        "pin": src.pin("nestedChannelsRecoverClosedForm", "rr = assess(X,study,ScansPerResult=4,NumSimulations=0);",
                       "v = [2;7;28;112];", "t.verifyEqual(four.SD(:,1),sqrt([.5;7.5;35.5;147.5]),AbsTol=1e-8);",
                       "t.verifyEqual(four.Includes(2),\"Scan/4 + Preparation\");",
                       "t.verifyEqual(rr.Design.Counts.Pairs,120);"),
        "X": X, "study": study, "options": {"scansPerResult": [4], "numSimulations": 0},
        "variance": [2, 7, 28, 112], "fourSD": np.sqrt([0.5, 7.5, 35.5, 147.5]),
        "fourScopes": ["scan", "repeatability", "intermediate", "reproducibility"],
        "includes2": "Scan/4 + Preparation", "pairs": 120, "absTol": 1e-8,
    }
    cases["projection"] = {
        "pin": src.pin("projectionUsesTheCovarianceAcrossWavelengths", "rr = assess(X,study,Model=[2;-1],NumSimulations=0);",
                       "t.verifyEqual(rr.Response.Components.Variance,zeros(4,1),AbsTol=1e-12);",
                       "t.verifyEqual(rr.Observations.Prediction,repmat(-7,16,1));"),
        "coefficients": [[2], [-1]], "prediction": -7, "absTol": 1e-12,
    }
    cases["drift"] = {
        "pin": src.pin("driftMakesAveragingWorseThanProjected", "rr = assess(c.X,study,Model=[1;0],ScansPerResult=[1 2 4],NumSimulations=0);",
                       "t.verifyGreaterThan(check.Ratio(3),5);", "t.verifyEqual(check.Ratio(1),1,AbsTol=1e-10);",
                       "t.verifyEqual(rr.Design.OrderBasis,\"AcquisitionOrder\");"),
        "ratioAbove": 5, "relTol": 1e-10,
    }
    cases["aliased"] = {
        "pin": src.pin("aliasedFactorsKeepTheirSum", "study.Analyst = study.Day;",
                       "t.verifyEqual(inter.SD(1),sqrt(37),AbsTol=1e-8);", "t.verifyTrue(contains(notes,\"Analyst\"));"),
        "interSD": math.sqrt(37), "absTol": 1e-8,
    }
    lab1 = [i for i in range(16) if study["Lab"][i] == study["Lab"][0]]
    single = list(range(0, 16, 2))
    cases["inadequate"] = {
        "pin": src.pin("inadequateReplicationIsDisclosed", "lab1 = study.Lab==study.Lab(1);",
                       "t.verifyTrue(all(contains(repro.Reason,\"laboratories\")));", "single = repmat(first,8,1);",
                       "rr = assess(X(single,:),study(single,:),ScansPerResult=[1 4],NumSimulations=0);",
                       "t.verifyEqual(rep.Estimable,[true;false]);"),
        "lab1Rows": lab1, "singleRows": single,
    }
    order = [9, 3, 16, 1, 12, 5, 14, 7, 2, 11, 6, 13, 4, 15, 8, 10]
    cases["rowOrder"] = {
        "pin": src.pin("rowOrderAndIdentityAreRespected", "order = [9 3 16 1 12 5 14 7 2 11 6 13 4 15 8 10]';",
                       "t.verifyEqual(joined.Design.Alignment,\"joined on ScanID = SampleID\");",
                       "t.verifyError(@() assess(X,duplicate),'patworks:validation:ScanID');",
                       "t.verifyError(@() assess(X,study,Axis=1:3),'patworks:validation:AxisMismatch');",
                       "t.verifyError(@() assess(X,removevars(study,\"Material\")),'patworks:validation:Material');"),
        "order": [o - 1 for o in order],
    }
    cases["exclusions"] = {
        "pin": src.pin("exclusionsAreTraced", "X(3,2) = NaN;", "study.ExclusionReason(5) = \"probe fouled\";",
                       "study.Preparation(7) = missing;", "t.verifyEqual(rr.Exclusions.OriginalRow,[3;5;7]);",
                       "[\"non-finite spectral values\";\"probe fouled\";\"missing Preparation ID\"]"),
        "rows": [2, 4, 6], "reasons": ["non-finite spectral values", "probe fouled", "missing Preparation ID"], "used": 13,
    }
    moving = X + np.column_stack([scan, 2 * scan])
    cases["contrasts"] = {
        "pin": src.pin("conditionContrastsKeepTheirSign", "moving = X+[scan(:),2*scan(:)];",
                       "other.Preparation = other.Preparation+100;", "shifted.Preparation = shifted.Preparation+100;",
                       "t.verifyEqual(m.Variance(:,1),[8;4;28;112],AbsTol=1e-9);",
                       "t.verifyEqual(c.SignedDifference(:,1),[6;-3;0;0],AbsTol=1e-9);",
                       "t.verifyEqual(c.SignedDifference(:,2),[24;-12;0;0],AbsTol=1e-9);",
                       "t.verifyEqual(reverse.Contrasts.SignedDifference(:,1),[-6;3;0;0],AbsTol=1e-9);"),
        "X": np.vstack([X, moving, moving + 100]),
        "study": {"Material": study["Material"] * 2 + g17([2] * 16),
                  "Preparation": study["Preparation"] + g17([int(v) + 100 for v in study["Preparation"]]) + g17([int(v) + 200 for v in study["Preparation"]]),
                  "Day": study["Day"] * 3, "Lab": study["Lab"] * 3,
                  "Condition": ["static"] * 16 + ["moving"] * 32},
        "moving": [8, 4, 28, 112], "signed1": [6, -3, 0, 0], "signed2": [24, -12, 0, 0], "reverse1": [-6, 3, 0, 0], "absTol": 1e-9,
    }
    ms = np.array([1, 2, 4, 8, 16])
    cases["planning"] = {
        "pin": src.pin("planningReducesOnlyTheScanTerm", "PreparationsPerResult=[1 2],TargetSD=2.5,Cost=[10 1],NumSimulations=0);",
                       "t.verifyEqual(plan.SD.^2,7+2./[1;2;4;8;16],AbsTol=1e-9);", "t.verifyEqual(plan.ScanShare(1),2/9,AbsTol=1e-12);",
                       "t.verifyEqual(two.SD.^2,3.5+1./[1;2;4;8;16],AbsTol=1e-9);",
                       "t.verifyEqual(advice.SuggestedDesign,\"2 preparation(s) x 1 scan(s)\");",
                       "t.verifyEqual(advice.OptimalScansPerPreparation,sqrt(20/7),AbsTol=1e-9);",
                       "t.verifyEqual(rr.Recommendation.FirstScansMeetingTarget,4);", "t.verifyEqual(rr.Recommendation.RequiredScans,3);",
                       "t.verifyTrue(contains(rr.Recommendation.Decision,\"below the floor\"));"),
        "variance1": 7 + 2 / ms, "variance2": 3.5 + 1 / ms, "floor": math.sqrt(7), "share": 2 / 9, "cost": 10 + ms,
        "suggested": "2 preparation(s) x 1 scan(s)", "basis": "lowest cost", "optimal": math.sqrt(20 / 7),
        "reachable": {"targetSD": 2.8, "first": 4, "required": 3, "startsWith": "More scans help"},
        "below": {"targetSD": 1, "contains": "below the floor"},
    }
    cases["spectraOnly"] = {
        "pin": src.pin("spectraOnlyPlanOnTheChannelMean", "t.verifyEqual(rr.Planning.Quantity(1),\"RMS over channels\");",
                       "t.verifyEqual(rr.Planning.SD(1),sqrt(mean([9 36])),AbsTol=1e-9);",
                       "t.verifyEqual(rr.Components.Share,[2;7;28;112]/149,AbsTol=1e-12);"),
        "sd": math.sqrt(22.5), "share": np.array([2, 7, 28, 112]) / 149,
    }
    cases["wide"] = {
        "pin": src.pin("wideSpectraMatchTheScalarEstimate", "p = 3000;", "scale = 1+(0:p-1)/p;",
                       "t.verifyEqual(rr.Components.Variance,[2;7;28;112]*scale.^2,RelTol=1e-9);"),
        "p": 3000, "relTol": 1e-9,
    }
    cases["invalid"] = {
        "pin": src.pin("invalidSettingsAreRejected", "assess(X,study,NumSimulations=1),'patworks:validation:Simulations'",
                       "assess(X,study,TargetSD=-1),'patworks:validation:Limit'", "assess(X,study,Cost=[1 NaN]),'patworks:validation:Cost'",
                       "assess(X,study,Model=ones(3,1)),'patworks:validation:Model'",
                       "assess(X,study,Model=ones(2,2),ResponseNames=\"a\"),'patworks:validation:Model'",
                       "assess(X,study,ColumnMap=struct('Unknown',\"Lab\")),'patworks:validation:Mapping'",
                       "t.verifyError(@() assess(X,bad),'patworks:validation:NoScans');"),
    }
    cases["columnMap"] = {"pin": src.pin("columnMapRenamesStudyHeadings", "ColumnMap=struct('Material',\"Blend\",'Preparation',\"Cup\")")}
    X2, study2 = two_material_study()
    v = np.array([2, 7, 28, 112])
    cases["byMaterial"] = {
        "pin": src.pin("byMaterialRecoversEachMaterial", "t.verifyEqual(rr.Components.Variance(:,1),[10;35;140;560],AbsTol=1e-8);",
                       "t.verifyEqual(by.Variance(5:8,1),9*v,AbsTol=1e-8);", "t.verifyEqual(by.Variance(5:8,2),36*v,AbsTol=1e-7);",
                       "t.verifyEqual(rep.SD(:,1),sqrt([9;81]),AbsTol=1e-9);", "t.verifyEqual(h.Ratio,repmat(9,8,1),RelTol=1e-9);",
                       "t.verifyEqual(h.MedianChannelRatio(1:4),repmat(9,4,1),RelTol=1e-9);",
                       "t.verifyEqual(plain.ByMaterial.Homogeneity.Check,repmat(\"not tested\",8,1));"),
        "X": X2, "study": study2, "pooled": 5 * v, "material1": v, "material2": 9 * v, "material2ch2": 36 * v,
        "repSD": [3, 9], "ratio": 9, "numSimulations": 40,
    }
    W7, study7 = wide_study(7)
    W3, study3 = wide_study(3)
    cases["spectralIntervals"] = {
        "pin": src.pin("spectralIntervalsContainTheEstimates", "rr = assess(X,study,NumSimulations=50,Seed=5,SpectralIntervals=true);",
                       "t.verifyTrue(all(c.Lower(bounded)<=c.SD(bounded)+1e-12));"),
        "X": W7, "study": study7,
    }
    cases["intervalsMatchResponse"] = {
        "pin": src.pin("spectralIntervalsReproduceTheResponseBootstrap",
                       "rr = assess(X,study,Model=[1;0;0],ScansPerResult=[1 2],NumSimulations=60,Seed=9, ...",
                       "t.verifyEqual(rr.Components.Lower(:,1),response.Lower,AbsTol=1e-10);"),
        "X": W3, "study": study3,
    }
    cases["blocks"] = {
        "pin": src.pin("spectralIntervalsDoNotDependOnTheBlockSize",
                       "small = assess(X,study,NumSimulations=40,Seed=2,SpectralIntervals=true,MaxMemoryMB=0.05);"),
    }
    effect = np.array([-2, -1, 0, 1, 2, 3, 3, -3, 1, -1, 2, -2])
    y = np.repeat([10, 20], 6) + effect
    cases["aliasedScan"] = {
        "pin": src.pin("aliasedScanAndPreparationDoNotPlanScans", "effect = [-2;-1;0;1;2;3;3;-3;1;-1;2;-2];",
                       "t.verifyEqual(one.SD,sqrt(4.55),AbsTol=1e-12);", "t.verifyTrue(contains(advice.Decision,\"rescans\"));",
                       "t.verifyEqual(rep.Estimable,[true;false;false]);"),
        "X": np.column_stack([y, 2 * y]).astype(float),
        "study": {"Material": ["A"] * 6 + ["B"] * 6, "Preparation": ["P%d" % k for k in range(1, 13)]},
        "sd": math.sqrt(4.55), "absTol": 1e-12,
    }
    reused = [str((int(p) - 1) % 2 + 1) for p in study["Preparation"]]
    cases["nestedLabels"] = {
        "pin": src.pin("reusedNestedLabelsAreRejected", "reused.Preparation = mod(study.Preparation-1,2)+1;",
                       "days.Day = mod(study.Day-1,2)+1;", "t.verifyError(@() assess(X,days,NumSimulations=0),'patworks:validation:NestedIdentity');",
                       "fixed.Preparation = \"Day\"+study.Day+\"-\"+reused.Preparation;",
                       "crossed.Instrument = repmat([\"I1\";\"I2\"],8,1);"),
        "reusedPreparation": reused, "reusedDay": [str((int(d) - 1) % 2 + 1) for d in study["Day"]],
        "compound": ["Day%s-%s" % (d, p) for d, p in zip(study["Day"], reused)],
    }
    cases["report"] = {
        "pin": src.pin("reportWritesTablesAndRefusesAFullFolder", "\"spectral-precision-2.png\",\"design-counts.csv\"",
                       "t.verifyEqual(height(spectra),2*4*2);", "t.verifyTrue(contains(fileread(saved.HTMLFile),\"Recommendation\"));",
                       "t.verifyFalse(isfile(fullfile(root,'plain','response-components.csv')));",
                       "'patworks:validation:PrecisionResult');"),
        "tables": ["design-counts.csv", "design-sources.csv", "exclusions.csv", "components.csv", "precision.csv", "sd-spectra.csv",
                   "planning.csv", "recommendation.csv", "averaging-check.csv", "contrasts.csv", "response-components.csv",
                   "response-precision.csv", "response-averaging-check.csv", "response-contrasts.csv", "material-components.csv",
                   "homogeneity.csv", "material-response-components.csv"],
        "notPorted": ["spectral-precision-1.png", "spectral-precision-2.png", "assessment.mat"],
        "spectraRows": 16,
    }
    return {"nestedStudy": {"X": X, "study": study}, "cases": cases}


def propagation(root):
    src = Source(root, "MonteCarloSuiteTest.m")
    pin = src.pin("propagateSpectralUncertaintyDecomposesInstrumentSources", "wn = linspace(900, 1700, 200);",
                  "c = linspace(1, 10, 40).';", "peak = exp(-((wn - 1300)/45).^2);",
                  "Axis=wn, NoiseSD=0.01, ShiftSD=1.2, BaselineOffsetSD=0.05, ...", "NumSimulations=300, Seed=101);",
                  "testCase.verifyTrue(all(rep.IntervalLower < rep.IntervalUpper));",
                  "testCase.verifyGreaterThan(mean(rep.Components.ShiftSD), 0);",
                  "testCase.verifyGreaterThan(mean(rep.Components.NoiseSD), 0);")
    wn = np.linspace(900, 1700, 200)
    c = np.linspace(1, 10, 40)
    peak = np.exp(-((wn - 1300) / 45) ** 2)
    # randn(stream, 40, 200) replaced by a fixed disturbance of the same size.
    X = np.outer(c, peak) + 0.005 * np.sin(np.outer(np.arange(1, 41), np.arange(1, 201)))
    return {
        "decomposes": {"pin": pin, "axis": wn, "X": X, "y": c, "rows": 6,
                       "options": {"noiseSD": 0.01, "shiftSD": 1.2, "baselineOffsetSD": 0.05, "numSimulations": 300, "seed": 101},
                       "note": "MATLAB's randn noise of the calibration spectra is replaced by 0.005*sin(i*j); the test's relations are checked."},
    }


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    out = {"_source": f"PATworks {commit}: tools/extract_precision_fixtures.py",
           "precision": precision(root), "propagation": propagation(root)}
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/precision_patworks.json"
    target.write_text(json.dumps(enc(out), indent=1) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

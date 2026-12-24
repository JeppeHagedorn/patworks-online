#!/usr/bin/env python3
"""Copy PATworks' numbers for the Raman methods into one JSON fixture.

    python3 -I tools/extract_raman_fixtures.py /path/to/patworks

The path is a git checkout of PATworks. Everything is read from the commit
below, not from the working folder. Writes
crates/patworks-core/tests/fixtures/raman_patworks.json, read by
tools/make_raman_reference.py (which holds the NumPy reference to it),
crates/patworks-core/tests/raman_patworks.rs and tools/check_raman.mjs.

The methods: removeCosmicRays, estimateDetectorNoise, BackgroundFit, BEADS,
VSN, and the band that HampelFilter cuts. Two kinds of source:

1. tests/fixtures/cosmic_ray_reference.json and detector_noise_reference.json,
   written by PATworks' own NumPy scripts: simulated counts, four cases of the
   upper-bound-spectrum rule, four noise estimates. Copied as they stand,
   without the fields no check reads.

2. Situations written into the MATLAB tests. Each quotes MATLAB lines that
   must occur verbatim in the test (their numbers are recorded): if one is
   gone the script stops, so a changed upstream test cannot leave a stale
   fixture. The data are the tests' own expressions evaluated with NumPy.
   Tests that draw noise with MATLAB's randn (BEADS on 800 points) cannot be
   repeated without MATLAB: tools/make_raman_reference.py checks those bounds
   on noise of its own.

Indices are 0-based here (PATworks counts from 1). Matrices are lists of rows.
Options carry the names of web/patworks.js. A cosmic-ray case:
  {name, source, X, groups, options, scanIds?, expected: {
     flagged: channels per row that are judged cosmic rays (all of them),
     events: [{row, first, width, reason}] (all of them, "" when repaired),
     reviewed: channels per row that must be under review (among others),
     scale, offset, limit (row 0), corrected, noiseRatio: [low, high],
     scans: [{disposition, reason}], ...}}
"""
import json
import pathlib
import re
import subprocess
import sys

import numpy as np

COMMIT = "b882c28"
SOURCE = "https://github.com/JeppeHagedorn/patworks"
OUT = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/raman_patworks.json"


class Upstream:
    def __init__(self, root):
        self.root = root
        self.commit = self.git("rev-parse", f"{COMMIT}^{{commit}}").strip()

    def git(self, *args):
        run = subprocess.run(["git", "-C", self.root, *args], capture_output=True, text=True)
        if run.returncode:
            sys.exit(f"git {' '.join(args)}: {run.stderr.strip()}")
        return run.stdout

    def read(self, path):
        return self.git("show", f"{self.commit}:{path}")


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, upstream, name):
        self.name = f"tests/{name}"
        self.lines = upstream.read(self.name).splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if re.search(rf"function (.+=\s*)?{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        end = next((k for k in range(start + 1, len(self.lines)) if re.match(r"\s*function ", self.lines[k])), len(self.lines))
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, end) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def rows(array):
    return np.atleast_2d(np.asarray(array, dtype=float)).tolist()


def whole(value):
    """Counts without their ".0": two thirds of the file are counts."""
    if isinstance(value, dict):
        return {key: whole(v) for key, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [whole(v) for v in value]
    return int(value) if isinstance(value, float) and value.is_integer() and abs(value) < 2 ** 53 else value


def channels(first, last):
    """MATLAB's first:last, from 0."""
    return list(range(first - 1, last))


def event(row, first, width, reason=""):
    return {"row": row, "first": first - 1, "width": width, "reason": reason}


# --------------------------------------------------------------- cosmic rays

def cosmic_cases(up, ref):
    t = Source(up, "CosmicRayRemovalTest.m")
    pair = np.array(ref["Pair"])
    a, b = pair.copy()
    a[119] += 4000
    a[339:342] += [1500, 6000, 900]
    b[199] += 3000
    b[0] += 3000
    b[499] += 2500
    t.pin("spikyPair", "A(120) = A(120) + 4000;", "A(340:342) = A(340:342) + [1500 6000 900];", "B(200) = B(200) + 3000;",
          "B(1) = B(1) + 3000;", "B(500) = B(500) + 2500;")
    spiky = np.array([a, b])
    triple = np.array(ref["Replicates"])
    triple[0, 99] += 5000
    triple[1, 309:311] += [2500, 2000]
    triple[2, 449] += 3000
    triple[1:, 59] += 3000
    t.pin("spikyReplicates", "X(1, 100) = X(1, 100) + 5000;", "X(2, 310:311) = X(2, 310:311) + [2500 2000];",
          "X(3, 450) = X(3, 450) + 3000;", "X(2:3, 60) = X(2:3, 60) + 3000;")
    pair_flags = [channels(119, 121) + channels(339, 343), channels(1, 2) + channels(199, 201) + channels(499, 500)]
    pair_events = [event(0, 120, 1), event(0, 340, 3), event(1, 1, 1), event(1, 200, 1), event(1, 500, 1)]
    none = [[], []]
    cases = []

    def case(name, source, X, expected, groups=None, options=None, **more):
        X = np.atleast_2d(np.asarray(X, dtype=float))
        cases.append({"name": name, "source": source, "X": rows(X), "groups": groups or [1] * len(X), "options": options or {}, **more, "expected": expected})

    case("pair_with_five_spikes",
         t.pin("pairRepairsInjectedSpikes", "testCase.verifyEqual(find(info.Replaced(1, :)), [119:121, 339:343]);",
               "testCase.verifyEqual(find(info.Replaced(2, :)), [1 2 199:201 499 500]);", "testCase.verifyFalse(any(info.Review(:)));",
               "testCase.verifyEqual(info.Events.FirstChannel, [120; 340; 1; 200; 500]);",
               "testCase.verifyEqual(info.Events.Width, [1; 3; 1; 1; 1]);", "testCase.verifyLessThan(max(deviation(info.Replaced)), 5);",
               'testCase.verifyEqual(info.Scans.Disposition, ["corrected"; "corrected"]);',
               "testCase.verifyGreaterThan(info.Scans.NoiseRatio, [0.8; 0.8]);", "testCase.verifyLessThan(info.Scans.NoiseRatio, [1.25; 1.25]);"),
         spiky, {"flagged": pair_flags, "events": pair_events, "peaks": [119, 340, 0, 199, 499], "noiseRatio": [0.8, 1.25],
                 "scans": [{"disposition": "corrected", "reason": ""}] * 2, "reviewCount": 0,
                 "clean": {"gains": ref["PairGains"], "maxDeviation": 5}}, groups=["s1", "s1"])
    # The test asks for the first channels and the widths; the peaks are the channels its data raise most.
    flat = np.full((2, 40), 1000.0)
    flat[0, 9] = 1500
    case("constant_pair_closed_form",
         t.pin("pairLimitHasClosedForm", "X = repmat(1000, 2, 40);", "X(1, 10) = 1500;",
               "testCase.verifyEqual(info.Limit(1, :), repmat(1000 + 5 * sqrt(2000), 1, 40), 'RelTol', 1e-12);",
               "testCase.verifyEqual(info.Score(1, 10), 500 / sqrt(2000), 'RelTol', 1e-12);",
               "testCase.verifyEqual(find(info.Replaced(1, :)), 9:11);",
               "testCase.verifyEqual(Z, repmat(1000, 2, 40), 'AbsTol', 1e-9);"),
         flat, {"flagged": [channels(9, 11), []], "events": [event(0, 10, 1)], "scale": [1, 1], "offset": [0, 0], "limit": 1000 + 5 * np.sqrt(2000),
                "peakScore": 500 / np.sqrt(2000), "corrected": rows(np.full((2, 40), 1000.0))})
    case("constant_pair_gain_and_read_noise",
         t.pin("pairLimitHasClosedForm", "[~, info] = patworks.preprocessing.removeCosmicRays(X, [1 1], Gain=2, ReadNoise=10);",
               "testCase.verifyEqual(info.Limit(1, :), repmat(1000 + 5 * sqrt(4200), 1, 40), 'RelTol', 1e-12);"),
         flat, {"limit": 1000 + 5 * np.sqrt(4200)}, options={"gain": 2, "readNoise": 10})
    case("scan_ten_after_scan_nine",
         t.pin("defaultScanOrderFollowsRows", "X = [repmat(clean, 4, 1); A; B];", "groups = [1 1 2 2 3 3 4 4 5 5];",
               "testCase.verifyEqual(events.OriginalRow, [9; 9; 10; 10; 10]);",
               "testCase.verifyEqual(events.FirstChannel, [120; 340; 1; 200; 500]);"),
         np.vstack([pair] * 4 + [spiky]), {"events": [{**e, "row": e["row"] + 8} for e in pair_events]}, groups=[1, 1, 2, 2, 3, 3, 4, 4, 5, 5])
    case("numbers_order_by_value",
         t.pin("defaultScanOrderFollowsRows", "ScanIDs=[10 9]);", "testCase.verifyEqual(numeric.Events.OriginalRow(1), 2);"),
         spiky, {"events": pair_events[2:] + pair_events[:2]}, scanIds=[10, 9])
    case("texts_order_as_text",
         t.pin("defaultScanOrderFollowsRows", 'ScanIDs=["10"; "9"]);', "testCase.verifyEqual(text.Events.OriginalRow(1), 1);"),
         spiky, {"events": pair_events}, scanIds=["10", "9"])
    case("narrow_band_in_both_scans",
         t.pin("narrowBandInBothAcquisitionsIsPreserved", "testCase.verifyFalse(any(info.Flagged(:) | info.Review(:)));", "testCase.verifyEqual(Z, X);"),
         pair, {"flagged": none, "events": [], "reviewCount": 0})
    transient = pair.copy()
    transient[0] += ref["Transient"]
    case("band_in_one_scan",
         t.pin("bandInOneAcquisitionGoesToReview", "testCase.verifyFalse(any(info.Replaced(:)));", "testCase.verifyTrue(all(info.Review(1, 247:253)));",
               'testCase.verifyEqual(info.Events.Reason, "BroadEvent");', 'testCase.verifyEqual(info.Scans.Disposition(1), "review");'),
         transient, {"flagged": none, "eventReasons": ["BroadEvent"], "reviewed": [channels(247, 253), []], "minWidth": 6,
                     "scans": [{"disposition": "review", "reason": "BroadEvent"}, {"disposition": "unchanged", "reason": ""}]})
    shared = pair.copy()
    shared[:, 59] += [3000, 2910]
    case("hit_in_both_scans",
         t.pin("sharedHitInAPairIsNotDetected", "X(:, 60) = X(:, 60) + [3000; 2910];", "testCase.verifyEqual(Z, X);"),
         shared, {"flagged": none, "notReviewed": 59})
    broad = pair.copy()
    broad[1] += ref["Broad"]
    case("broad_mismatch",
         t.pin("broadMismatchIsRefused", 'testCase.verifyEqual(info.Scans.Reason, ["GlobalMismatch"; "GlobalMismatch"]);',
               'testCase.verifyTrue(all(info.Events.Reason == "GlobalMismatch"));'),
         broad, {"flagged": none, "everyReason": "GlobalMismatch", "scans": [{"disposition": "review", "reason": "GlobalMismatch"}] * 2})
    adjacent = pair.copy()
    adjacent[0, 249] += 4000
    adjacent[1, 250] += 4000
    case("spikes_side_by_side",
         t.pin("adjacentSpikesInBothRowsGoToReview", 'testCase.verifyEqual(info.Events.Reason, ["DonorFlagged"; "DonorFlagged"]);',
               "testCase.verifyEqual(info.Events.FirstChannel, [250; 251]);"),
         adjacent, {"flagged": none, "firstChannels": [249, 250], "eventReasons": ["DonorFlagged", "DonorFlagged"]})
    clipped = ref["Clipped"]
    case("clipped_donor",
         t.pin("saturatedDonorIsNotUsed", "testCase.verifyEqual(info.Events.OriginalRow, 2);", 'testCase.verifyEqual(info.Events.Reason, "DonorSaturated");',
               "testCase.verifyTrue(info.Review(2, 300));"),
         clipped, {"flagged": none, "eventRows": [1], "eventReasons": ["DonorSaturated"], "reviewed": [[], [299]]},
         options={"saturationLevel": ref["ClipLevel"]})
    case("clipped_donor_without_the_level",
         t.pin("saturatedDonorIsNotUsed", "testCase.verifyTrue(unaware.Replaced(2, 300));"), clipped, {"mustFlag": [[], [299]]})
    case("detect_only",
         t.pin("detectOnlyChangesNothing", "testCase.verifyFalse(any(info.Replaced(:)));", 'testCase.verifyEqual(info.Events.Action, repmat("flagged", 5, 1));',
               'testCase.verifyEqual(info.Scans.Disposition, ["flagged"; "flagged"]);'),
         spiky, {"flagged": pair_flags, "events": pair_events, "corrected": rows(spiky), "scans": [{"disposition": "flagged", "reason": ""}] * 2},
         options={"detectOnly": True})
    case("three_scans",
         t.pin("replicatesRepairEachRowSeparately", "testCase.verifyEqual(find(info.Replaced(1, :)), 99:101);",
               "testCase.verifyEqual(find(info.Replaced(2, :)), [59:61, 309:312]);", "testCase.verifyEqual(find(info.Replaced(3, :)), [59:61, 449:451]);",
               "testCase.verifyEqual(info.Donor(2:3, 60), [1; 1]);", "testCase.verifyEqual(info.DonorCount(2:3, 60), [1; 1]);",
               "testCase.verifyEqual(info.DonorCount(1, 100), 2);", "testCase.verifyLessThan(max(deviation(info.Replaced)), 5);"),
         triple, {"flagged": [channels(99, 101), channels(59, 61) + channels(309, 312), channels(59, 61) + channels(449, 451)], "reviewCount": 0,
                  "donors": [{"row": 1, "column": 59, "donor": 0, "count": 1}, {"row": 2, "column": 59, "donor": 0, "count": 1},
                             {"row": 0, "column": 99, "donor": 1, "count": 2}],
                  "clean": {"gains": ref["ReplicateGains"], "maxDeviation": 5}}, groups=[7, 7, 7])
    case("one_scan_alone",
         t.pin("incompleteGroupIsKept", "X = [A; B; A];", 'testCase.verifyEqual(info.Scans.Disposition(3), "incomplete");',
               'testCase.verifyEqual(info.Scans.Reason(3), "IncompleteGroup");'),
         np.vstack([spiky, a]), {"flagged": pair_flags + [[]], "scans": [{"disposition": "corrected", "reason": ""}] * 2 + [{"disposition": "incomplete", "reason": "IncompleteGroup"}]},
         groups=[1, 1, 2])
    case("negative_counts",
         t.pin("invalidInputsHaveNamedErrors", "shifted = X - 1000;", "[Z, info] = f(shifted, [1 1], ReadNoise=sqrt(1000));",
               "testCase.verifyFalse(any(info.Flagged(:) | info.Review(:)));"),
         pair - 1000, {"flagged": none, "events": [], "reviewCount": 0}, options={"readNoise": float(np.sqrt(1000))})
    base = np.linspace(500, 1500, 60)
    dropout = np.array([base, base, base])
    dropout[2, :20] = 0.6 * base[:20]
    case("dropout_in_one_of_three",
         t.pin("replicateDropoutIsAGlobalMismatch", "X(3, 1:20) = 0.6 * base(1:20);", 'testCase.verifyEqual(info.Scans.Reason(3), "GlobalMismatch");',
               'testCase.verifyEqual(info.Scans.Disposition(3), "review");'),
         dropout, {"lastScan": {"disposition": "review", "reason": "GlobalMismatch"}}, options={"method": "replicates"})
    gains = np.vstack([np.full(50, 10500.0), np.full(50, 10000.0)])
    case("gain_change_pair",
         t.pin("ubsGainCounterexampleFlagsEveryChannel", "testCase.verifyEqual(pair.Scale, [1.05; 1 / 1.05], 'AbsTol', 1e-12);",
               "testCase.verifyFalse(any(pair.Flagged(:) | pair.Review(:)));"),
         gains, {"flagged": none, "events": [], "reviewCount": 0, "scale": [1.05, 1 / 1.05]})
    # The upper-bound-spectrum rule.
    case("gain_change_ubs",
         t.pin("ubsGainCounterexampleFlagsEveryChannel", "testCase.verifyTrue(all(info.Flagged(1, :)));", "testCase.verifyEqual(Z(1, :), repmat(10000, 1, 50));",
               "testCase.verifyEqual(10000 + 3.5 * sqrt(10025), 10350.437226903763, 'AbsTol', 1e-9);"),
         gains, {"flagged": [channels(1, 50), []], "limit": 10350.437226903763, "corrected": rows(np.full((2, 50), 10000.0))},
         options={"method": "ubs", "sigNu": 25})
    case("gain_change_ubs_with_gain",
         t.pin("ubsGainScalesTheShotNoiseTerm", "testCase.verifyEqual(10000 + 3.5 * sqrt(25025), 10553.675220684, AbsTol=1e-6);",
               "testCase.verifyFalse(any(gained.Flagged(1, :)));"),
         gains, {"flagged": none, "limit": float(10000 + 3.5 * np.sqrt(25025))}, options={"method": "ubs", "sigNu": 25, "gain": 2.5})
    donor = np.full((2, 40), 1000.0)
    donor[:, 9] = [5000, 4000]
    case("ubs_clipped_donor",
         t.pin("ubsNeverUsesASaturatedDonor", "A(10) = 5000; B(10) = 4000;", "testCase.verifyFalse(info.Flagged(1, 10));", "testCase.verifyTrue(info.Review(1, 10));",
               'testCase.verifyTrue(any(info.Events.Reason == "DonorSaturated"));'),
         donor, {"notFlagged": [[9], []], "reviewed": [[9], []], "someReason": "DonorSaturated"}, options={"method": "ubs", "sigNu": 25, "saturationLevel": 3900})
    case("ubs_donor_without_the_level",
         t.pin("ubsNeverUsesASaturatedDonor", 'testCase.verifyEqual(Z(1, 10), info.Scale(1) * 4000, "replaced by cB", RelTol=1e-12);'),
         donor, {"mustFlag": [[9], []], "replacement": {"row": 0, "column": 9, "donorValue": 4000}}, options={"method": "ubs", "sigNu": 25})
    return cases


def cosmic(up):
    ref = json.loads(up.read("tests/fixtures/cosmic_ray_reference.json"))
    t = Source(up, "CosmicRayRemovalTest.m")
    source = t.pin("ubsMatchesIndependentSearch", "testCase.verifyEqual(info.Scale, [c.ScaleA; c.ScaleB], label, 'AbsTol', 1e-8);",
                   "testCase.verifyEqual(info.Limit, [row(c.LimitA); row(c.LimitB)], label, 'RelTol', 1e-8);",
                   "testCase.verifyEqual(Z, [row(c.CorrectedA); row(c.CorrectedB)], label, 'RelTol', 1e-8);")
    ubs = [{"name": c["name"], "X": [c["A"], c["B"]], "sigNu": c["SigNu"], "scale": [c["ScaleA"], c["ScaleB"]], "limit": [c["LimitA"], c["LimitB"]],
            "flagged": [[j for j, f in enumerate(c[k]) if f] for k in ("FlagA", "FlagB")], "corrected": [c["CorrectedA"], c["CorrectedB"]]} for c in ref["UBS"]]
    return {"mean": ref["Mean"], "ubs": {"source": source, "scaleAbsTol": 1e-8, "relTol": 1e-8, "cases": ubs}, "cases": cosmic_cases(up, ref)}


def hampel(up):
    ref = json.loads(up.read("tests/fixtures/cosmic_ray_reference.json"))
    t = Source(up, "CosmicRayRemovalTest.m")
    return {"source": t.pin("narrowBandInBothAcquisitionsIsPreserved", "hampel = fit(patworks.preprocessing.HampelFilter(), X);",
                            "testCase.verifyTrue(details.Replaced(1, 420));", "testCase.verifyLessThan(H(1, 420), X(1, 420) - 1000);",
                            "testCase.verifyGreaterThan(nnz(details.Replaced(1, :)), 10);"),
            "X": ref["Pair"], "row": 0, "column": 419, "cutByMoreThan": 1000, "replacedMoreThan": 10}


# ------------------------------------------------------------ detector noise

def detector(up):
    ref = json.loads(up.read("tests/fixtures/detector_noise_reference.json"))
    t = Source(up, "DetectorNoiseTest.m")
    flags = lambda values: [j for j, v in enumerate(values) if not v]
    d = ref["DarkEstimate"]
    dark = {"source": t.pin("darksRecoverReadVariance", "testCase.verifyEqual(noise.ReadVariance, e.ReadVariance, RelTol=1e-10);",
                            "testCase.verifyEqual(noise.ReadVarianceSE, e.ReadVarianceSE, RelTol=1e-8);",
                            "testCase.verifyEqual(find(~noise.Channels.Used), [100; 300; 301; 302; 650; 799]);",
                            "testCase.verifyEqual(noise.Spread.ConsistencyConstant, 1.1490395822146304, RelTol=1e-12);",
                            "testCase.verifyEmpty(noise.Warnings);"),
            "X": ref["Darks"], "readVariance": d["ReadVariance"], "readVarianceSE": d["ReadVarianceSE"], "nominalSE": d["NominalSE"],
            "medianReadVariance": d["MedianReadVariance"], "consistencyConstant": d["ConsistencyConstant"], "dispersion": d["Dispersion"],
            "degreesOfFreedom": d["DegreesOfFreedom"], "used": d["NumUsed"], "excluded": flags(d["Used"]), "meanDark": d["MeanDark"], "channelVariance": d["ChannelVariance"],
            "flagged": [{"row": i, "column": j} for i, row in enumerate(d["Hits"]) for j, v in enumerate(row) if v]}
    two = {"source": t.pin("twoDarksHandCalculation", "D = [100 102 99 101 400; 98 101 103 100 100];", "s2 = [2 0.5 8 0.5 45000];",
                           "constant = 1 / 0.45493642311957263;", "testCase.verifyEqual(noise.ReadVariance, 2.75, AbsTol=1e-12);",
                           "testCase.verifyEqual(noise.ReadVarianceSE, sqrt(38.25 / 3) / 2, RelTol=1e-12);",
                           "testCase.verifyEqual(noise.MeanDark, [99 101.5 101 100.5 100], AbsTol=1e-12);"),
           "X": [[100, 102, 99, 101, 400], [98, 101, 103, 100, 100]], "readVariance": 2.75, "readVarianceSE": float(np.sqrt(38.25 / 3) / 2),
           "nominalSE": float(2.75 * np.sqrt(0.5)), "medianReadVariance": 1.25 / 0.45493642311957263, "consistencyConstant": 1 / 0.45493642311957263,
           "degreesOfFreedom": 4, "used": 4, "excluded": [4], "meanDark": [99, 101.5, 101, 100.5, 100], "channelVariance": [2, 0.5, 8, 0.5, 45000],
           "flagged": [{"row": 0, "column": 4}]}

    def transfer(key, raw, **more):
        e = ref[key]
        return {"X": raw, "gain": e["Gain"], "gainSE": e["GainSE"], "readVariance": e["ReadVariance"], "readVarianceSE": e["ReadVarianceSE"], "dispersion": e["Dispersion"],
                "used": e["NumUsed"], "excluded": flags(e["Used"]), "curvatureZ": e["CurvatureZ"], "scaleStatistic": e["ScaleStatistic"],
                "scaleDegreesOfFreedom": e["ScaleDegreesOfFreedom"], "scalePValue": e["ScalePValue"], "scales": e["Scales"], "fitted": e["Fitted"], **more}
    return {"groups": ref["Groups"], "trueDark": ref["TrueDark"], "truth": {"gain": ref["Truth"]["Gain"], "readVariance": ref["Truth"]["ReadVariance"]},
            "darks": dark, "twoDarks": two,
            "transfer": transfer("Transfer", "raw", source=t.pin("photonTransferRecoversGainAndReadVariance", "testCase.verifyEqual(noise.Gain, e.Gain, RelTol=1e-8);",
                                                                "testCase.verifyEqual(noise.GainSE, e.GainSE, RelTol=1e-6);",
                                                                "testCase.verifyEqual(find(~noise.Channels.Used), [150; 1300; 1301]);", "testCase.verifyEmpty(noise.Warnings);")),
            "transferFixed": transfer("TransferFixed", "raw", fixedReadVariance=ref["TransferFixed"]["FixedReadVariance"],
                                      source=t.pin("fixedReadVarianceFitsOnlyGain", "testCase.verifyEqual(noise.ReadVarianceSE, 0);", "testCase.verifyEqual(noise.Gain, e.Gain, RelTol=1e-8);")),
            "flicker": transfer("Flicker", "flickerRaw", source=t.pin("flickerIsReportedAsAWarning", "testCase.verifyGreaterThan(noise.Curvature.ZScore, 3);",
                                                                      'testCase.verifyTrue(any(startsWith(noise.Warnings, "Curvature:")));',
                                                                      'testCase.verifyTrue(any(startsWith(noise.Warnings, "ScaleVariation:")));')),
            "asNoiseModel": {"source": t.pin("noiseModelFeedsCosmicRayRemoval", "testCase.verifyTrue(info.Replaced(2, 150));",
                                             "testCase.verifyGreaterThan(info.Scans.NoiseRatio, [0.8; 0.8]);", "testCase.verifyGreaterThan(unit.Scans.NoiseRatio, [1.4; 1.4]);"),
                             "replaced": {"row": 1, "column": 149}, "noiseRatio": [0.8, 1.25], "noiseRatioWithUnitGain": 1.4},
            "saturation": {"source": t.pin("saturatedChannelsAreExcluded", "level = 20000;", "testCase.verifyLessThan(abs(noise.Gain - ref.Truth.Gain), 5 * ref.Truth.TransferGainSD);"),
                           "level": 20000, "maxGainError": 5 * ref["Truth"]["TransferGainSD"]},
            "raw": ref["Raw"], "flickerRaw": ref["FlickerRaw"]}


# --------------------------------------------- BackgroundFit, BEADS and VSN

def background(up):
    t = Source(up, "BackgroundRemovalTest.m")
    x = np.linspace(-1, 1, 400)
    glass = np.exp(-((x + 0.2) / 0.5) ** 2) + 0.3 * np.exp(-((x - 0.5) / 0.15) ** 2)
    peaks = np.exp(-((x - 0.3) / 0.02) ** 2) + 0.5 * np.exp(-((x + 0.6) / 0.015) ** 2)
    baseline = 0.1 + 0.05 * x - 0.08 * x ** 2
    t.pin("glassScene", "glass = exp(-((x + 0.2) / 0.5).^2) + 0.3 * exp(-((x - 0.5) / 0.15).^2);",
          "peaks = exp(-((x - 0.3) / 0.02).^2) + 0.5 * exp(-((x + 0.6) / 0.015).^2);", "baseline = 0.1 + 0.05 * x - 0.08 * x.^2;")
    solvent = np.exp(-((x + 0.75) / 0.1) ** 2)
    amounts = np.array([[0.8], [1.7]])
    bumps = np.exp(-((x + 0.5) / 0.08) ** 2) + 0.6 * np.exp(-((x - 0.6) / 0.1) ** 2)
    two = np.exp(-((x - 0.1) / 0.02) ** 2) + 0.5 * np.exp(-((x - 0.3) / 0.015) ** 2)
    return [
        {"name": "one_background", "source": t.pin("backgroundFitRecoversGlassAmountNoiseFree", "amounts = [0.8; 1.7];", "testCase.verifyEqual(details.Scale, amounts, AbsTol=1e-6);",
                                                   "testCase.verifyEqual(Z, repmat(peaks, 2, 1), AbsTol=1e-6);"),
         "X": rows(peaks + amounts * glass + baseline), "options": {"background": rows(glass), "order": 2, "asymmetry": 0}, "scale": rows(amounts), "corrected": rows([peaks, peaks]), "absTol": 1e-6},
        {"name": "two_backgrounds", "source": t.pin("backgroundFitTwoBackgrounds", "X = peaks + 0.6 * glass + 0.25 * solvent + baseline;",
                                                    "testCase.verifyEqual(details.Scale, [0.6 0.25], AbsTol=1e-6);"),
         "X": rows(peaks + 0.6 * glass + 0.25 * solvent + baseline), "options": {"background": rows([glass, solvent]), "order": 2, "asymmetry": 0}, "scale": [[0.6, 0.25]], "absTol": 1e-6},
        {"name": "bounded_amount", "source": t.pin("backgroundFitBoundsTheAmount", "testCase.verifyEqual(boundedDetails.Scale, 0);"),
         "X": rows(peaks - 0.5 * glass + baseline), "options": {"background": rows(glass), "order": 2, "asymmetry": 0}, "scale": [[0]], "absTol": 0},
        {"name": "free_amount", "source": t.pin("backgroundFitBoundsTheAmount", "testCase.verifyEqual(freeDetails.Scale, -0.5, AbsTol=1e-6);"),
         "X": rows(peaks - 0.5 * glass + baseline), "options": {"background": rows(glass), "order": 2, "asymmetry": 0, "nonNegativeScale": False}, "scale": [[-0.5]], "absTol": 1e-6},
        {"name": "whittaker", "source": t.pin("backgroundFitWhittakerBaseline", 'Baseline="whittaker", Lambda=1e5, Asymmetry=0.001);',
                                              "testCase.verifyEqual(details.Scale, 1.3, RelTol=0.02);"),
         "X": rows(two + 1.3 * bumps + baseline), "options": {"background": rows(bumps), "baseline": "whittaker", "lambda": 1e5, "asymmetry": 0.001}, "scale": [[1.3]], "relTol": 0.02},
    ]


def beads(up):
    t = Source(up, "RawSpectrumExportTest.m")
    i = np.arange(1, 72)
    y = 1 + 0.08 * np.cos(i / 5) + np.exp(-((i - 24) / 4) ** 2)
    n = 71
    toeplitz = lambda c: np.array([[c[abs(r - k)] if abs(r - k) < len(c) else 0.0 for k in range(n)] for r in range(n)])
    smooth = np.array([1, 4, 6, 4, 1]) * np.tan(np.pi * 0.006) ** 4
    delta = np.array([1, -4, 6, -4, 1])
    H = np.eye(n) - np.linalg.solve(toeplitz(delta[2:] + smooth[2:]).T, toeplitz(smooth[2:]).T).T
    D = np.vstack([np.diff(np.eye(n), axis=0), np.diff(np.eye(n), 2, axis=0)])
    weights = np.concatenate([np.full(n - 1, 4.0), np.full(n - 2, 3.2)])
    M = np.diag(0.4 * 7 / 2 / np.abs(y)) + D.T @ np.diag(weights / np.sqrt((D @ y) ** 2 + 1e-6)) @ D
    signal = np.linalg.solve(H.T @ H + M, H.T @ H @ y + 1)
    b = Source(up, "BackgroundRemovalTest.m")
    return {"dense": {"source": t.pin("stableBeadsMatchesAnIndependentDenseSolve", "y = 1+.08*cos(i/5)+exp(-((i-24)/4).^2);", "smooth = [1 4 6 4 1]*tan(pi*.006)^4;",
                                      "M = diag(.4*7/2./abs(y))+D.'*diag(weights./sqrt((D*y).^2+1e-6))*D;", "testCase.verifyEqual(transform(m,y.'),estimate.',AbsTol=1e-9);"),
                      "X": rows(y), "options": {"solver": "pcg", "filterOrder": 2, "maxIterations": 1, "padding": 0, "output": "denoised"}, "signal": rows(signal), "absTol": 1e-9},
            "scene": {"source": b.pin("beadsSeparatesBaselinePeaksAndNoise", "peaks = exp(-((x - 250) / 5).^2) + 0.7 * exp(-((x - 520) / 8).^2);",
                                      "baseline = 0.6 + 0.5 * sin(pi * x / 800);", "noise = 0.01 * randn(stream, 1, 800);",
                                      "testCase.verifyLessThan(sqrt(mean((details.Baseline - baseline).^2)), 0.05);", "testCase.verifyLessThan(sqrt(mean((details.Signal - peaks).^2)), 0.06);"),
                      "lambdas": [0.04, 0.4, 0.32], "noise": 0.01, "maxBaselineError": 0.05, "maxSignalError": 0.06}}


def effect(k):
    """effectData(k) of NativeVSNTest.m: spectra that differ by k effects only."""
    axis = np.linspace(-1, 1, 30)
    shape = 1 + 0.8 * np.exp(-((axis + 0.3) / 0.21) ** 2) + 0.3 * np.cos(4 * axis)
    levels = np.arange(1, 9.0)[:, None]
    X = (0.8 + 0.05 * levels) * shape
    future = np.array([[1.17], [1.42]]) * shape
    if k > 1:
        B = np.vstack([axis ** m for m in range(k - 1)])
        X = X + 0.03 * np.sin(levels * np.arange(1, k)) @ B
        future = future + np.array([[0.12, 0.02, -0.01], [0.08, -0.03, 0.04]])[:, : k - 1] @ B
    return X, future


def vsn(up):
    t = Source(up, "NativeVSNTest.m")
    t.pin("effectData", "axis=linspace(-1,1,30);shape=1+.8*exp(-((axis+.3)/.21).^2)+.3*cos(4*axis);", "levels=(1:8).';X=(.8+.05*levels)*shape;future=[1.17;1.42]*shape;",
          "coefficients=.03*sin(levels*(1:k-1));futureCoefficients=[.12 .02 -.01;.08 -.03 .04];")
    t.pin("contrastData", "first=1:6;second=2*first+3;second(5:6)=second(5:6)+[50 -37];", "X=[first;second];future=[1.2*first+.2;1.8*first-.4;2.1*first+.7];",
          "future(:,5:6)=future(:,5:6)+[3 8;4 -2;7 1];")
    source = t.pin("exactEffectFamiliesHaveUnitWeightsAndIndependentCorrection", "ResidualTolerance=1e-7,NumCouples=6,NumIterations=24,Seed=9,NJobs=1);",
                   "testCase.verifyEqual(fitted.Weights,ones(1,size(X,2)),AbsTol=1e-14);", "testCase.verifyEqual(fitted.transform(future),expected,AbsTol=2e-10,RelTol=2e-10);")
    cases = []
    for k in (1, 2, 3, 4):
        X, future = effect(k)
        cases.append({"name": f"effects_{k}", "source": source, "X": rows(X), "future": rows(future), "weights": [1.0] * 30, "weightsAbsTol": 1e-14, "transformTol": 2e-10,
                      "options": {"numParameters": k, "residualTolerance": 1e-7, "numCouples": 6, "numIterations": 24}})
    first = np.arange(1, 7.0)
    second = 2 * first + 3
    second[4:] += [50, -37]
    future = np.array([1.2 * first + 0.2, 1.8 * first - 0.4, 2.1 * first + 0.7])
    future[:, 4:] += [[3, 8], [4, -2], [7, 1]]
    cases.append({"name": "contrast", "source": t.pin("bestConsensusMatchesAnExhaustiveIndependentPairOracle", "NumCouples=6,NumIterations=80,Seed=2,NJobs=1).fit(X);",
                                                      "testCase.verifyEqual(expected,[true true true true false false]);"),
                  "X": rows([first, second]), "future": rows(future), "weights": [1, 1, 1, 1, 0, 0], "weightsAbsTol": 0, "transformTol": 1e-12,
                  "options": {"numParameters": 2, "residualTolerance": 1e-8, "numCouples": 6, "numIterations": 80}})
    v = np.arange(1, 31)
    shape = 1 + 0.5 * np.cos(v / 4) + 0.02 * v
    band = np.exp(-((v - 25) / 2) ** 2)
    levels = np.arange(1, 7.0)[:, None]
    cases.append({"name": "chemical_band", "source": t.pin("chemicalBandIsExcludedAndUnaffectedVariablesKeepUnitWeight", "X=(.8+.1*levels).*(shape+.2*levels.*band)+.05*levels;",
                                                           "testCase.verifyEqual(fitted.Weights(1:12),ones(1,12));", "testCase.verifyEqual(fitted.Weights(23:27),zeros(1,5));"),
                  "X": rows((0.8 + 0.1 * levels) * (shape + 0.2 * levels * band) + 0.05 * levels), "future": rows([1.3 * shape + 0.4, 0.7 * shape - 0.1]),
                  "unitWeights": channels(1, 12), "zeroWeights": channels(23, 27), "equalRowsTol": 1e-12,
                  "options": {"numParameters": 2, "residualTolerance": 1e-9, "numCouples": 10, "numIterations": 200}})
    grid = t.pin("automaticGridSelectsRecordedLargestWeightContrast", 'NumParameters="auto",ResidualTolerance="auto"', "NumCouples=3,NumIterations=20,Seed=2,NJobs=1).fit(X);",
                 "testCase.verifyEqual(numel(grid.Candidates),35);", "testCase.verifyEqual(grid.SelectedScore,max([grid.Candidates.Score]));")
    errors = [
        {"name": "one spectrum", "id": "VSNTooFewSamples", "X": rows(first), "options": {"numParameters": 2}},
        {"name": "one variable", "id": "VSNTooFewVariables", "X": rows(np.arange(1, 5.0)[:, None]), "options": {"numParameters": 2}},
        {"name": "identical spectra", "id": "VSNNoConsensus", "X": rows(np.ones((4, 6))), "options": {"numParameters": 2}},
        {"name": "more parameters than variables", "id": "VSNTooFewVariables", "X": rows(np.tile(first, (4, 1))), "options": {"numParameters": 7}},
    ]
    return {"cases": cases, "grid": {"source": grid, "X": rows([first, second]), "candidates": 35, "options": {"numParameters": "auto", "residualTolerance": "auto", "numCouples": 3, "numIterations": 20}},
            "errors": {"source": t.pin("dataShapeAndRankFailuresAreExplicit", "ResidualTolerance=.05,NumCouples=3,NumIterations=8,NJobs=1);",
                                       "testCase.verifyError(@()model.fit(1:6),'patworks:preprocessing:VSNTooFewSamples');",
                                       "testCase.verifyError(@()model.fit(ones(4,6)),'patworks:preprocessing:VSNNoConsensus');"),
                       "options": {"residualTolerance": 0.05, "numCouples": 3, "numIterations": 8}, "cases": errors}}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    up = Upstream(sys.argv[1])
    out = {
        "description": "PATworks' numbers for removeCosmicRays, estimateDetectorNoise, HampelFilter, BackgroundFit, BEADS and VSN (see the generator's docstring).",
        "generator": "tools/extract_raman_fixtures.py", "source": SOURCE, "patworksCommit": up.commit,
        "cosmicRays": cosmic(up), "hampel": hampel(up), "detectorNoise": detector(up), "backgroundFit": background(up), "beads": beads(up), "vsn": vsn(up),
    }
    OUT.write_text(json.dumps(whole(out), separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")
    print(f"{OUT.name}: {OUT.stat().st_size} bytes, {len(out['cosmicRays']['cases'])} cosmic-ray situations, commit {up.commit[:7]}")


if __name__ == "__main__":
    main()

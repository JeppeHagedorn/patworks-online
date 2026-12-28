#!/usr/bin/env python3
"""Copy what PATworks' tests expect of the sample table into one JSON fixture.

    python3 -I tools/extract_samples_fixtures.py /path/to/patworks

The path is a git checkout of PATworks. Everything is read from the commit
below, not from the working folder. Writes
crates/patworks-core/tests/fixtures/samples_patworks.json, read by
tools/check_samples.mjs.

Each case is a situation written into a MATLAB test of patworks.SpectralData or
patworks.Curation. It quotes MATLAB lines that must occur verbatim in the test (their numbers are
recorded): if one is gone the script stops, so a changed upstream test cannot
leave a stale fixture. Missing entries are null; TRUE and FALSE are 1 and 0,
as PATworks' own expected values have them once a column has gaps.
"""
import json
import math
import pathlib
import re
import subprocess
import sys

COMMIT = "004e1f4"
SOURCE = "https://github.com/JeppeHagedorn/patworks"
OUT = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/samples_patworks.json"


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


def stacking(up):
    t = Source(up, "SpectralDataOperationsTest.m")
    data = t.pin(
        "example",
        "X = [1 2 3 4 5; 2 3 5 4 6; 1 1 2 3 3; 4 2 5 1 3; 2 5 3 6 4; 3 3 4 4 5] + 0.1*(1:6).';",
        '["calibration";"calibration";"test";"calibration";"test";"calibration"], ...',
        "[1;2;1;2;1;2], 'VariableNames', {'SampleID','Role','Batch'});",
        "Axis=1000:100:1400",
    )
    base = [[1, 2, 3, 4, 5], [2, 3, 5, 4, 6], [1, 1, 2, 3, 3], [4, 2, 5, 1, 3], [2, 5, 3, 6, 4], [3, 3, 4, 4, 5]]
    X = [[v + 0.1 * (k + 1) for v in row] for k, row in enumerate(base)]
    expected = t.pin(
        "stackingMatchesResponsesAndColumnsByName",
        "first = d.rows(1:2);",
        "other = patworks.SpectralData(d.X(5:6, :), Axis=d.Axis",
        """Samples=table(["S5"; "S6"], [true; false], 'VariableNames', {'SampleID', 'Coated'}), ...""",
        "{'SampleID', 'Role', 'Batch', 'Coated'});",
        'testCase.verifyEqual(stacked.SampleID, ["S1"; "S2"; "S5"; "S6"]);',
        "testCase.verifyEqual(ismissing(stacked.Samples.Role), [false; false; true; true]);",
        "testCase.verifyEqual(stacked.Samples.Batch, [1; 2; NaN; NaN]);",
        "testCase.verifyEqual(stacked.Samples.Coated, [NaN; NaN; 1; 0]);",
    )
    return {
        "name": "stacking_by_name",
        "sources": [data, expected],
        "axis": [1000, 1100, 1200, 1300, 1400],
        "parts": [
            {"ids": ["S1", "S2"], "X": X[0:2], "columns": [{"name": "Role", "values": ["calibration", "calibration"]}, {"name": "Batch", "values": [1, 2]}]},
            {"ids": ["S5", "S6"], "X": X[4:6], "columns": [{"name": "Coated", "values": [True, False]}]},
        ],
        "expected": {
            "ids": ["S1", "S2", "S5", "S6"],
            "columns": [
                {"name": "Role", "type": "text", "values": ["calibration", "calibration", None, None]},
                {"name": "Batch", "type": "number", "values": [1, 2, None, None]},
                {"name": "Coated", "type": "number", "values": [None, None, 1, 0]},
            ],
        },
    }


EXAMPLE = (
    "X = [1 2 3 4 5; 2 3 5 4 6; 1 1 2 3 3; 4 2 5 1 3; 2 5 3 6 4; 3 3 4 4 5] + 0.1*(1:6).';",
    '["calibration";"calibration";"test";"calibration";"test";"calibration"], ...',
    "[1;2;1;2;1;2], 'VariableNames', {'SampleID','Role','Batch'});",
)


def resampling(up):
    """resample(): two straight lines, which every method follows exactly."""
    t = Source(up, "SpectralDataOperationsTest.m")
    onto = t.pin(
        "resampleInterpolatesOntoANewAxis",
        "d = patworks.SpectralData([0 10 20 30; 1 3 5 7], Axis=[100 200 300 400], ...",
        'AxisName="Wavelength", AxisUnits="nm");',
        "r = d.resample([150 250 400]);",
        "testCase.verifyEqual(r.X, [5 15 30; 2 4 7], AbsTol=1e-12);",
        "testCase.verifyEqual(r.Axis, [150 250 400]);",
        'testCase.verifyEqual(r.AxisUnits, "nm");',
        'testCase.verifyEqual(r.AxisName, "Wavelength");',
        "downward = d.resample([350 150]);",
        "testCase.verifyEqual(downward.X, [25 5; 6 2], AbsTol=1e-12);",
        "descending = patworks.SpectralData(fliplr(d.X), Axis=[400 300 200 100]);",
        "fromDescending = descending.resample([150 250]);",
        "testCase.verifyEqual(fromDescending.X, [5 15; 2 4], AbsTol=1e-12);",
        'for method = ["pchip" "spline"]',
        "testCase.verifyEqual(curved.X, [5 15; 2 4], AbsTol=1e-10);",
        "testCase.verifyError(@() d.resample([50 150]), 'patworks:data:Extrapolation');",
    )
    stacked = t.pin(
        "resampleOntoAnotherDatasetAllowsStacking",
        'target = patworks.SpectralData([1 1], Axis=[150 250], AxisUnits="nm");',
        "stacked = [target; d.resample(target)];",
        "testCase.verifyEqual(stacked.X, [1 1; 5 15; 2 4], AbsTol=1e-12);",
        'wavenumbers = patworks.SpectralData([1 1], Axis=[150 250], AxisUnits="cm^-1");',
        "testCase.verifyError(@() d.resample(wavenumbers), 'patworks:data:AxisMismatch');",
        "onePoint = patworks.SpectralData([1; 2], Axis=100);",
        "testCase.verifyError(@() onePoint.resample(100), 'patworks:data:Axis');",
    )
    return {
        "sources": [onto, stacked],
        "X": [[0, 10, 20, 30], [1, 3, 5, 7]],
        "axis": [100, 200, 300, 400],
        "axisName": "Wavelength",
        "axisUnit": "nm",
        "cases": [
            {"to": [150, 250, 400], "expected": [[5, 15, 30], [2, 4, 7]], "tolerance": 1e-12},
            {"to": [350, 150], "expected": [[25, 5], [6, 2]], "tolerance": 1e-12},
            {"to": [150, 250], "falling": True, "expected": [[5, 15], [2, 4]], "tolerance": 1e-12},
            {"to": [150, 250], "method": "pchip", "expected": [[5, 15], [2, 4]], "tolerance": 1e-10},
            {"to": [150, 250], "method": "spline", "expected": [[5, 15], [2, 4]], "tolerance": 1e-10},
        ],
        "outside": [50, 150],
        "target": {"X": [[1, 1]], "axis": [150, 250]},
        "stacked": [[1, 1], [5, 15], [2, 4]],
        "otherUnit": "cm^-1",
    }


def joining(up):
    """join(): the rows S1..S6 of example(), Batch 1 2 1 2 1 2."""
    t = Source(up, "SpectralDataOperationsTest.m")
    data = t.pin("example", *EXAMPLE)
    added = t.pin(
        "joinAddsColumnsByKey",
        """extra = table(["S3"; "S1"; "S9"], [30; 10; 90], ["c"; "a"; "z"], ...""",
        "'VariableNames', {'SampleID', 'Age', 'Code'});",
        "testCase.verifyEqual(joined.Samples.Age, [10; NaN; 30; NaN; NaN; NaN]);",
        """testCase.verifyEqual(joined.Samples.Code([1 3]), ["a"; "c"]);""",
        "testCase.verifyEqual(ismissing(joined.Samples.Code), [false; true; false; true; true; true]);",
        """levels = table([1; 2], ["low"; "high"], 'VariableNames', {'Batch', 'Level'});""",
        'byBatch = d.join(levels, Key="Batch");',
        """testCase.verifyEqual(byBatch.Samples.Level, ["low"; "high"; "low"; "high"; "low"; "high"]);""",
    )
    refused = t.pin(
        "joinRejectsDuplicateKeysAndClashes",
        """twice = table(["S1"; "S1"], [1; 2], 'VariableNames', {'SampleID', 'Age'});""",
        "testCase.verifyError(@() d.join(twice), 'patworks:data:DuplicateKey');",
        """clash = table("S1", 5, 'VariableNames', {'SampleID', 'Batch'});""",
        "testCase.verifyError(@() d.join(clash), 'patworks:data:ColumnExists');",
        """testCase.verifyError(@() d.join(twice, Key="Nope"), 'patworks:data:NoColumn');""",
    )
    return {
        "sources": [data, added, refused],
        "ids": ["S1", "S2", "S3", "S4", "S5", "S6"],
        "batch": [1, 2, 1, 2, 1, 2],
        "cases": [
            {
                "key": "id",
                "table": [{"name": "id", "values": ["S3", "S1", "S9"]}, {"name": "Age", "values": [30, 10, 90]}, {"name": "Code", "values": ["c", "a", "z"]}],
                "expected": [{"name": "Age", "type": "number", "values": [10, None, 30, None, None, None]}, {"name": "Code", "type": "text", "values": ["a", None, "c", None, None, None]}],
            },
            {
                "key": "Batch",
                "table": [{"name": "Batch", "values": [1, 2]}, {"name": "Level", "values": ["low", "high"]}],
                "expected": [{"name": "Level", "type": "text", "values": ["low", "high", "low", "high", "low", "high"]}],
            },
        ],
        "refused": [
            {"key": "id", "table": [{"name": "id", "values": ["S1", "S1"]}, {"name": "Age", "values": [1, 2]}], "code": "DUPLICATE_KEY"},
            {"key": "id", "table": [{"name": "id", "values": ["S1"]}, {"name": "Batch", "values": [5]}], "code": "COLUMN_EXISTS"},
            {"key": "Nope", "table": [{"name": "id", "values": ["S1", "S1"]}, {"name": "Age", "values": [1, 2]}], "code": "NO_COLUMN"},
        ],
    }


def averaging(up):
    t = Source(up, "SpectralDataOperationsTest.m")
    data = t.pin(
        "replicates",
        "X = [1 2; 3 4; 10 20; 11 12; 30 40];",
        """samples = table(["A"; "A"; "B"; "A"; "B"], [1; 1; 2; 1; 2], repmat("x", 5, 1), ...""",
        "'VariableNames', {'SampleID', 'Batch', 'Site'});",
        "d = patworks.SpectralData(X, Y=[1; NaN; 5; 3; 7], Samples=samples);",
    )
    expected = t.pin(
        "averageCombinesReplicates",
        """testCase.verifyEqual(m.SampleID, ["A"; "B"]);""",
        "testCase.verifyEqual(m.X, [5 6; 20 30], AbsTol=1e-12);",
        "testCase.verifyEqual(m.Y, [2; 6], AbsTol=1e-12);          % NaN reference ignored",
        "testCase.verifyEqual(m.Samples.NumReplicates, [3; 2]);",
        "testCase.verifyEqual(m.Samples.Batch, [1; 2]);",
        "testCase.verifyEqual(med.X, [3 4; 20 30], AbsTol=1e-12);",
        "testCase.verifyEqual(med.Y, [2; 6], AbsTol=1e-12);",
        'pooled = m.average(By="Site");',
        "testCase.verifyEqual(pooled.Samples.NumReplicates, 5);   % sums earlier counts",
        "testCase.verifyEqual(pooled.X, [12.5 18], AbsTol=1e-12);",
        """testCase.verifyError(@() d.average(By="Nope"), 'patworks:data:NoColumn');""",
    )
    return {
        "sources": [data, expected],
        "X": [[1, 2], [3, 4], [10, 20], [11, 12], [30, 40]],
        "y": [1, None, 5, 3, 7],
        "columns": [{"name": "SampleID", "values": ["A", "A", "B", "A", "B"]}, {"name": "Batch", "values": [1, 1, 2, 1, 2]}, {"name": "Site", "values": ["x"] * 5}],
        "tolerance": 1e-12,
        "mean": {"ids": ["A", "B"], "X": [[5, 6], [20, 30]], "y": [2, 6], "NumReplicates": [3, 2], "Batch": [1, 2]},
        "median": {"ids": ["A", "B"], "X": [[3, 4], [20, 30]], "y": [2, 6], "NumReplicates": [3, 2], "Batch": [1, 2]},
        "bySite": {"ids": ["x"], "X": [[12.5, 18]], "NumReplicates": [5]},
    }


def curation(up):
    """patworks.Curation: calls [method, ...arguments] one after another, and what is held after them. Rows and columns from 0."""
    t = Source(up, "CurationTest.m")
    infinity = float("inf")
    below = lambda x: math.nextafter(x, -infinity)  # x - eps(x) of the test, for the x used there
    above = lambda x: math.nextafter(x, infinity)
    ranges = t.pin(
        "rangesMergeAndSort",
        "changed = c.excludeRange(10, 5);",
        "testCase.verifyEqual(changed.ExcludedRanges, [5 10]);",
        "changed = changed.excludeRange(20, 30).excludeRange(8, 12);",
        "testCase.verifyEqual(changed.ExcludedRanges, [5 12; 20 30]);",
        "testCase.verifyEqual(changed.excludeRange(12, 20).ExcludedRanges, [5 30]);",
        "testCase.verifyEqual(changed.excludeRange(21, 22).ExcludedRanges, [5 12; 20 30]);",
    )
    back = t.pin(
        "includeRangeShortensOrSplitsACut",
        "c = patworks.Curation().excludeRange(5, 30);",
        "split = c.includeRange(10, 20);",
        "testCase.verifyEqual(split.ExcludedRanges, [5, 10 - eps(10); 20 + eps(20), 30]);",
        "axisValues = 0:0.5:40;",
        "expected = ~((axisValues >= 5 & axisValues < 10) | (axisValues > 20 & axisValues <= 30));",
        "testCase.verifyEqual(c.includeRange(0, 40).ExcludedRanges, zeros(0, 2));",
        "testCase.verifyEqual(c.includeRange(5, 30).ExcludedRanges, zeros(0, 2));",
        "testCase.verifyEqual(c.includeRange(31, 40).ExcludedRanges, [5 30]);",
        "testCase.verifyEqual(c.includeRange(25, 40).ExcludedRanges, [5, 25 - eps(25)]);",
        "around = patworks.Curation().excludeRange(-1, 1).includeRange(0, 0);",
        "testCase.verifyEqual(around.keepColumns([-1 0 1]), [false true false]);",
    )
    data = t.pin(
        "exampleData",
        "X = (1:6).' * ones(1, 10) + ones(6, 1) * (0:9) / 10;",
        "d = patworks.SpectralData(X, Axis=1000:10:1090",
        """SampleIDs="S" + string(1:6).', Y=(1:6).' / 2, Name="example");""",
    )
    applied = t.pin(
        "applyKeepsTheRowsAndColumnsOutsideTheDecisions",
        "c = patworks.Curation().excludeRange(1020, 1040).excludeRange(1080, 1100);",
        """c = c.excludeSamples(["S2" "S5"], Reason="failed scan");""",
        "testCase.verifyEqual(out.X, X([1 3 4 6], [1 2 6 7 8]));",
        "testCase.verifyEqual(out.Axis, [1000 1010 1050 1060 1070]);",
        """testCase.verifyEqual(out.SampleID, ["S1"; "S3"; "S4"; "S6"]);""",
    )
    falling = t.pin(
        "rangesWorkOnADescendingAxis",
        "X = reshape(1:40, 4, 10);",
        "d = patworks.SpectralData(X, Axis=4000:-100:3100",
        "c = patworks.Curation().excludeRange(3300, 3500);",
        "testCase.verifyEqual(out.Axis, [4000 3900 3800 3700 3600 3200 3100]);",
        "testCase.verifyEqual(out.X, X(:, [1:5, 9 10]));",
        "testCase.verifyEqual(c.excludeRange(3150, 3050).apply(d).Axis, [4000 3900 3800 3700 3600 3200]);",
    )
    reasons = t.pin(
        "excludedSamplesKeepTheirReasons",
        """c = patworks.Curation().excludeSamples(["S3" "S1"], Reason=["air spectrum" "failed scan"]);""",
        """c = c.excludeSamples("S3", Reason="saturated").excludeSamples('S4');""",
        """testCase.verifyEqual(c.ExcludedSamples.SampleID, ["S3"; "S1"; "S4"]);""",
        """testCase.verifyEqual(c.ExcludedSamples.Reason, ["saturated"; "failed scan"; ""]);""",
        """c = c.includeSamples(["S1" "S3"]);""",
        """testCase.verifyEqual(c.ExcludedSamples.SampleID, "S4");""",
    )
    code = t.pin(
        "generatedCodeGivesTheSameDataExactly",
        "both = patworks.Curation().excludeRange(1020, 1040).excludeRange(1080, 1100);",
        """both = both.excludeRange(1001, 1002).excludeSamples(["S2" "S5"], Reason=["air", ""]);""",
        """patworks.Curation().excludeSamples("S2", Reason="air spectrum"), ...""",
        "patworks.Curation().excludeRange(1060, 1090), ...",
        "patworks.Curation().excludeRange(1030, 1040), ...",
        "patworks.Curation().excludeRange(1000, 1010).excludeRange(1080, 1090), ...",
        "patworks.Curation().excludeRange(1030, 1040).includeRange(1035, 1035)};",
    )
    cut = ["excludeRange", 5, 30]
    return {
        "sources": [ranges, back, data, applied, falling, reasons, code],
        "ranges": [
            {"calls": [["excludeRange", 10, 5]], "expected": [[5, 10]]},
            {"calls": [["excludeRange", 10, 5], ["excludeRange", 20, 30], ["excludeRange", 8, 12]], "expected": [[5, 12], [20, 30]]},
            {"calls": [["excludeRange", 5, 12], ["excludeRange", 20, 30], ["excludeRange", 12, 20]], "expected": [[5, 30]]},
            {"calls": [["excludeRange", 5, 12], ["excludeRange", 20, 30], ["excludeRange", 21, 22]], "expected": [[5, 12], [20, 30]]},
            {"calls": [cut, ["includeRange", 10, 20]], "expected": [[5, below(10)], [above(20), 30]], "axis": [0, 0.5, 40], "kept": [[0, 4.5], [10, 20], [30.5, 40]]},
            {"calls": [cut, ["includeRange", 0, 40]], "expected": []},
            {"calls": [cut, ["includeRange", 5, 30]], "expected": []},
            {"calls": [cut, ["includeRange", 31, 40]], "expected": [[5, 30]]},
            {"calls": [cut, ["includeRange", 25, 40]], "expected": [[5, below(25)]]},
            {"calls": [["excludeRange", -1, 1], ["includeRange", 0, 0]], "expected": [[-1, below(0)], [above(0), 1]], "axis": [-1, 1, 1], "kept": [[0, 0]]},
        ],
        "example": {"axis": [1000, 10, 1090], "ids": ["S1", "S2", "S3", "S4", "S5", "S6"]},
        "applied": {
            "calls": [["excludeRange", 1020, 1040], ["excludeRange", 1080, 1100], ["excludeSamples", ["S2", "S5"], {"reason": "failed scan"}]],
            "rows": [0, 2, 3, 5], "columns": [0, 1, 5, 6, 7], "axis": [1000, 1010, 1050, 1060, 1070],
        },
        "falling": {
            "axis": [4000, -100, 3100], "calls": [["excludeRange", 3300, 3500]], "columns": [0, 1, 2, 3, 4, 8, 9], "kept": [4000, 3900, 3800, 3700, 3600, 3200, 3100],
            "then": ["excludeRange", 3150, 3050], "keptThen": [4000, 3900, 3800, 3700, 3600, 3200],
        },
        "reasons": {
            "calls": [["excludeSamples", ["S3", "S1"], {"reason": ["air spectrum", "failed scan"]}], ["excludeSamples", "S3", {"reason": "saturated"}], ["excludeSamples", "S4"]],
            "ids": ["S3", "S1", "S4"], "reasons": ["saturated", "failed scan", ""], "then": ["includeSamples", ["S1", "S3"]], "idsThen": ["S4"],
        },
        "code": [
            [],
            [["excludeSamples", "S2", {"reason": "air spectrum"}]],
            [["excludeRange", 1060, 1090]],
            [["excludeRange", 1030, 1040]],
            [["excludeRange", 1000, 1010], ["excludeRange", 1080, 1090]],
            [["excludeRange", 1020, 1040], ["excludeRange", 1080, 1100], ["excludeRange", 1001, 1002], ["excludeSamples", ["S2", "S5"], {"reason": ["air", ""]}]],
            [["excludeRange", 1030, 1040], ["includeRange", 1035, 1035]],
        ],
    }


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    up = Upstream(sys.argv[1])
    out = {
        "description": "What PATworks' tests expect of the table of samples of patworks.SpectralData, and of patworks.Curation (see the generator's docstring).",
        "generator": "tools/extract_samples_fixtures.py",
        "source": SOURCE,
        "patworksCommit": up.commit,
        "stacking": stacking(up),
        "join": joining(up),
        "average": averaging(up),
        "resample": resampling(up),
        "curation": curation(up),
    }
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {OUT.name} from {up.commit[:7]}")


if __name__ == "__main__":
    main()

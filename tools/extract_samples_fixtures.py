#!/usr/bin/env python3
"""Copy what PATworks' tests expect of the sample table into one JSON fixture.

    python3 -I tools/extract_samples_fixtures.py /path/to/patworks

The path is a git checkout of PATworks. Everything is read from the commit
below, not from the working folder. Writes
crates/patworks-core/tests/fixtures/samples_patworks.json, read by
tools/check_samples.mjs.

Each case is a situation written into a MATLAB test of patworks.SpectralData.
It quotes MATLAB lines that must occur verbatim in the test (their numbers are
recorded): if one is gone the script stops, so a changed upstream test cannot
leave a stale fixture. Missing entries are null; TRUE and FALSE are 1 and 0,
as PATworks' own expected values have them once a column has gaps.
"""
import json
import pathlib
import re
import subprocess
import sys

COMMIT = "b882c28"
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


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    up = Upstream(sys.argv[1])
    out = {
        "description": "What PATworks' tests expect of the table of samples of patworks.SpectralData (see the generator's docstring).",
        "generator": "tools/extract_samples_fixtures.py",
        "source": SOURCE,
        "patworksCommit": up.commit,
        "stacking": stacking(up),
    }
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {OUT.name} from {up.commit[:7]}")


if __name__ == "__main__":
    main()

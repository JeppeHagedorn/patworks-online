#!/usr/bin/env python3
"""Copy the cases of PATworks' MATLAB tests behind the wave-8 uncertainty
and filter completions into one JSON fixture.

    python3 -I tools/extract_uncert2_fixtures.py /path/to/patworks

PATworks ships no JSON oracle for these: the expectations are written into
the MATLAB tests. Each case lists MATLAB lines that must occur verbatim in
the test (pinned as in tools/extract_uncertainty_fixtures.py), so an
upstream change stops the script instead of leaving a stale fixture. Rows
are 0-based in the fixture.

Sources (tests/ of PATworks, commit 004e1f4):
  PairedWorkflowReportTest.m  writePairedModelReport: the escaped title and
                              response name, the interval text, the
                              summary.csv DeltaRMSE, the per-batch
                              differences [-1; 2] of the two external
                              tables; a response without usable pairs
                              still gives a page
  NativeBootstrapTest.m       bootstrapPLS refits the whole pipeline on
                              every draw: a replicate's coefficients equal
                              the template fitted on X(rows,:) (AbsTol
                              1e-12), the full fit is the reference model
                              (applied here to EPO, GLSW, OSC and a
                              smoother, which PATworks refits the same way)
Not transcribed: the PNG plots (not ported), the report folder handling
(content here, no files: ReportFolderNotEmpty has no counterpart),
writeValidationReport and writeModelReport (not ported),
writeMethodPerformanceReport (tools/check_reports.mjs), and the
SpectralWindow cases of ReferenceRunTest (MATLAB's smoothdata LOESS is not
ported).

Writes crates/patworks-core/tests/fixtures/uncert2_patworks.json, read by
tools/check_uncert2.mjs and crates/patworks-core/tests/uncert2_reference.rs.
"""
import json
import math
import pathlib
import subprocess
import sys


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if f"function {test}(" in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        end = next((k for k in range(start + 1, len(self.lines)) if self.lines[k].lstrip().startswith("function ")), len(self.lines))
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, end) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def clean(value):
    if isinstance(value, float) and not math.isfinite(value):
        return None if math.isnan(value) else ("Infinity" if value > 0 else "-Infinity")
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    return value


def report_cases(root):
    src = Source(root, "PairedWorkflowReportTest.m")
    return [
        {
            "name": "plotsAndCSVDescribeTheSamePairs",
            "source": src.pin(
                "plotsAndCSVDescribeTheSamePairs",
                "a=table([\"a\";\"b\";\"c\"],[\"X\";\"X\";\"Y\"],[3;4;5],[4;5;5], ...",
                "b=a; b.Predicted=[3;4;7];",
                "r=patworks.metrics.pairedModelComparison(a,flipud(b),ResponseNames=\"A<B\", ...",
                "BootstrapUnit=\"batch\",NumBootstraps=100);",
                "t.verifyEqual(v.DeltaRMSE,[-1;2]);",
                "t.verifyEqual(v.Labels,[\"X\";\"Y\"]);",
                "p=patworks.validation.writePairedModelReport(r,OutputFolder=folder,Title=\"A < B\");",
                "t.verifySubstring(page,'A &lt; B');",
                "t.verifySubstring(page,'A&lt;B');",
                "t.verifySubstring(page,'95% percentile intervals');",
                "t.verifySubstring(page,'DeltaRMSE');",
                "t.verifyEqual(csv.DeltaRMSE,r.Summary.DeltaRMSE,AbsTol=1e-12);",
            ),
            "ids": ["a", "b", "c"],
            "batches": ["X", "X", "Y"],
            "observed": [3, 4, 5],
            "predictedA": [4, 5, 5],
            # flipud(b): the candidate's rows in reverse order.
            "candidateIds": ["c", "b", "a"],
            "predictedB": [7, 4, 3],
            "responseName": "A<B",
            "bootstrapUnit": "batch",
            "numBootstraps": 100,
            "title": "A < B",
            "expect": {"byBatchDeltaRMSE": [-1, 2], "batchLabels": ["X", "Y"],
                       "substrings": ["A &lt; B", "A&lt;B", "95% percentile intervals", "DeltaRMSE"]},
            "absTol": 1e-12,
        },
        {
            "name": "reportsMissingResponseWithoutFigure",
            "source": src.pin(
                "reportsMissingResponseWithoutFigure",
                "a=table([\"x\";\"y\"],[NaN;1],[NaN;NaN],'VariableNames',{'SampleID','Observed','Predicted'});",
                "r=patworks.metrics.pairedModelComparison(a,a);",
                "t.verifyEmpty(p.Figures);",
                "t.verifyTrue(isfile(p.HTMLFile));",
            ),
            "ids": ["x", "y"],
            "observed": [math.nan, 1],
            "predicted": [math.nan, math.nan],
        },
    ]


def bootstrap_cases(root):
    src = Source(root, "NativeBootstrapTest.m")
    return [
        {
            "name": "nativePreprocessingIsRefittedForEveryBootstrapDraw",
            "source": src.pin(
                "nativePreprocessingIsRefittedForEveryBootstrapDraw",
                "NumBootstraps=50,Method=\"percentile\",KeepBootstraps=true,Seed=12,NJobs=1);",
                "rows=result.ResampleIndices{1};independent=fit(template,X(rows,:),Y(rows,:));",
                "testCase.verifyEqual(result.RegressionCoefficients.Bootstraps(:,:,1), ...",
                "independent.Steps{end}.Coef.',AbsTol=1e-12);",
            ),
            "options": {"numBootstraps": 50, "method": "percentile", "keepBootstraps": True, "seed": 12},
            "replicate": 0,
            "absTol": 1e-12,
        },
    ]


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"],
                            capture_output=True, text=True).stdout.strip()
    out = {
        "_comment": "Generated by tools/extract_uncert2_fixtures.py from PATworks' MATLAB tests; do not edit.",
        "patworksCommit": commit,
        "pairedReport": report_cases(root),
        "bootstrapRefit": bootstrap_cases(root),
    }
    path = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/uncert2_patworks.json"
    path.write_text(json.dumps(clean(out), indent=1) + "\n")
    print(f"wrote {path}")


if __name__ == "__main__":
    main()

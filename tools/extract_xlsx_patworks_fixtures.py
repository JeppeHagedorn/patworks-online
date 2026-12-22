#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of readTable (Excel) and importSpectra into one fixture.

    python3 -I tools/extract_xlsx_patworks_fixtures.py /path/to/patworks

PATworks (commit 432f9a3) tests these in:
  tests/ReadTableTest.m                 readTable of a CSV and of an .xlsx
                                        file written by writetable, and
                                        importSpectra of a tidy table
  tests/ImportReportHandoffExpansionTest.m
                                        importSpectra of a plain numeric
                                        CSV, an unknown extension, a CSV
                                        with a text column
  tests/NativeOnlyContractsTest.m       importSpectra's retired engine and
                                        its Metadata XAxis overlay

Every case quotes MATLAB lines that must occur verbatim in the test (their
line numbers are recorded), so an upstream change stops this script instead
of leaving a stale fixture. The tables are the tests' own: the header and
cells writetable writes for them (MATLAB is not available, so the files
are written again by tools/make_xlsx_fixtures.py, in the format the test
names: .csv, or .xlsx as writetable writes a table, header text, numbers as
numbers, strings as strings). Expected values and error identifiers are
the ones the tests assert, with the port's names:
  data.X, data.Axis, data.Y, string(data.SampleID)    X, axis, y, ids
  data.Samples.Properties.VariableNames                samples (keys; the
                                        SampleID column is the ids)
  result.Format, result.Metadata.FeatureNames, .XAxis  import.method,
                                        import.featureNames, axis
  result.Rows                           ids 1..n (rows in the file)
  patworks:io:<Id>                      the JS error code (see `codes`).
Where a test reads only a CSV file, the same table as .xlsx is a derived
case (`derived`: importSpectra and readTable read CSV and Excel alike, the
help of both says so); the CSV case itself is kept as well.

Writes tools/fixtures/xlsx/patworks.json, read by
tools/make_xlsx_fixtures.py (to write the files) and tools/check_xlsx.mjs.
"""
import json
import pathlib
import subprocess
import sys

PINNED = "432f9a34e5542141e5700be57288e5a4f66b765f"
OUT = pathlib.Path(__file__).resolve().parent / "fixtures" / "xlsx" / "patworks.json"

CODES = {
    "patworks:io:TableNoSpectra": "TABLE_NO_SPECTRA",
    "patworks:io:TableColumn": "TABLE_COLUMN",
    "patworks:io:TableColumns": "TABLE_COLUMNS",
    "patworks:io:TableSpectra": "TABLE_SPECTRA",
    "patworks:io:TableResponses": "TABLE_RESPONSES",
    "patworks:io:UnsupportedImportFormat": "UNSUPPORTED_FORMAT",
    "patworks:io:NonNumericSpectra": "NON_NUMERIC_SPECTRA",
    "patworks:io:NativeOnly": "NATIVE_ONLY",
    "patworks:io:ImportMetadata": "IMPORT_METADATA",
}


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, function, *snippets):
        start = next((k for k, line in enumerate(self.lines) if f"function {function}(" in line or f"function {function}" == line.strip()
                      or (f"={function}(" in line and line.strip().startswith("function"))), None)
        if start is None:
            sys.exit(f"{self.name}: function {function} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{function}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": function, "lines": found, "matlab": list(snippets)}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    if head != PINNED:
        sys.exit(f"PATworks is at {head or 'an unknown commit'}; this script is pinned to {PINNED}")

    read_table = Source(root, "ReadTableTest.m")
    handoff = Source(root, "ImportReportHandoffExpansionTest.m")
    native = Source(root, "NativeOnlyContractsTest.m")

    # writeTidy and spectra(): the table every ReadTableTest case writes.
    tidy_pin = [
        read_table.pin("spectra", "X=[0.1 0.2 0.3;0.4 0.5 0.6;0.7 0.8 0.9];"),
        read_table.pin("writeTidy",
                       "T=[table([\"A1\";\"A2\";\"A3\"],[2.5;3.1;2.8],[\"lot1\";\"lot1\";\"lot2\"],[1;1;2], ...",
                       "VariableNames={'SampleID','Moisture','Batch','Day'}), ...",
                       "array2table(spectra(),VariableNames={'1100','1102.5','1105'})];",
                       "writetable(T,file);"),
    ]
    X = [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6], [0.7, 0.8, 0.9]]
    tidy = {
        "header": ["SampleID", "Moisture", "Batch", "Day", "1100", "1102.5", "1105"],
        "rows": [["A1", 2.5, "lot1", 1, *X[0]], ["A2", 3.1, "lot1", 1, *X[1]], ["A3", 2.8, "lot2", 2, *X[2]]],
    }
    tables = {
        "tidy": {"pins": tidy_pin, **tidy},
        "alpha": {"pins": [handoff.pin("csvFixture", "writetable(array2table([1 2 3;4 5 6],VariableNames={'alpha','beta','gamma'}),file);")],
                  "header": ["alpha", "beta", "gamma"], "rows": [[1, 2, 3], [4, 5, 6]]},
        "mixed": {"pins": [handoff.pin("nonnumericColumnsAreNotSilentlyDropped",
                                       "writetable(table([1;2],[\"a\";\"b\"],VariableNames={'value','text'}),file);")],
                  "header": ["value", "text"], "rows": [[1, "a"], [2, "b"]]},
        "onetwo": {"pins": [native.pin("nativeTextImportKeepsInputValuesAndExplicitCoordinates",
                                       "writetable(array2table([1 2 4;8 16 32],VariableNames={'one','two','three'}),file);")],
                   "header": ["one", "two", "three"], "rows": [[1, 2, 4], [8, 16, 32]]},
    }
    cases = []

    def add(name, call, table, fmt, pin, expect=None, error=None, options=None, derived=None):
        case = {"name": name, "call": call, "table": table, "format": fmt, "source": pin, "options": options or {}}
        if expect is not None:
            case["expect"] = expect
        if error is not None:
            case["error"] = CODES[error]
            case["matlabError"] = error
        if derived:
            case["derived"] = derived
        cases.append(case)

    pin = read_table.pin("excelFileReadsLikeCsv",
                         "file=writeTidy(testCase,\"tidy.xlsx\");",
                         "data=patworks.io.readTable(file,ResponseColumns=\"Moisture\");",
                         "testCase.verifyEqual(data.X,spectra(),AbsTol=1e-12);",
                         "testCase.verifyEqual(data.Axis,[1100 1102.5 1105]);",
                         "testCase.verifyEqual(data.Y,[2.5;3.1;2.8],AbsTol=1e-12);",
                         "testCase.verifyEqual(string(data.SampleID),[\"A1\";\"A2\";\"A3\"]);")
    add("readTable of tidy.xlsx, ResponseColumns Moisture", "fromXLSX", "tidy", "xlsx", pin,
        {"X": X, "axis": [1100, 1102.5, 1105], "y": [2.5, 3.1, 2.8], "ids": ["A1", "A2", "A3"], "absTol": 1e-12},
        options={"response": "Moisture"})

    pin = read_table.pin("tidyCsvInfersColumnRoles",
                         "data=patworks.io.readTable(file,ResponseColumns=\"Moisture\",AxisName=\"Wavelength\", ...",
                         "AxisUnits=\"nm\",ResponseUnits=\"%\");",
                         "testCase.verifyEqual(data.X,spectra());",
                         "testCase.verifyEqual(data.Axis,[1100 1102.5 1105]);",
                         "testCase.verifyEqual(data.Y,[2.5;3.1;2.8]);",
                         "testCase.verifyEqual(string(data.Samples.Properties.VariableNames),[\"SampleID\" \"Batch\" \"Day\"]);",
                         "testCase.verifyEqual(string(data.Samples.Batch),[\"lot1\";\"lot1\";\"lot2\"]);",
                         "testCase.verifyEqual(data.Info.SpectraColumns,[\"1100\" \"1102.5\" \"1105\"]);")
    expect = {"X": X, "axis": [1100, 1102.5, 1105], "y": [2.5, 3.1, 2.8], "ids": ["A1", "A2", "A3"],
              "axisName": "Wavelength", "axisUnit": "nm", "responseName": "Moisture", "responseUnit": "%",
              "samples": ["Batch", "Day"], "batch": ["lot1", "lot1", "lot2"], "spectraColumns": ["1100", "1102.5", "1105"], "absTol": 0}
    options = {"response": "Moisture", "axisName": "Wavelength", "axisUnit": "nm", "responseUnit": "%"}
    add("readTable of tidy.csv, every role of a column", "fromTable", "tidy", "csv", pin, expect, options=options)
    add("readTable of tidy.xlsx, every role of a column", "fromXLSX", "tidy", "xlsx", pin, expect, options=options,
        derived="the CSV test's table and options, as .xlsx")

    pin = read_table.pin("withoutResponsesEveryOtherColumnIsMetadata",
                         "data=patworks.io.readTable(file);",
                         "testCase.verifyEqual(data.NumResponses,0);",
                         "testCase.verifyEqual(string(data.Samples.Properties.VariableNames),[\"SampleID\" \"Moisture\" \"Batch\" \"Day\"]);",
                         "data=patworks.io.readTable(file,MetadataColumns=\"Batch\",SampleIDColumn=\"\");",
                         "testCase.verifyEqual(string(data.Samples.Properties.VariableNames),[\"SampleID\" \"Batch\"]);",
                         "testCase.verifyEqual(data.SampleID,(1:3).');")
    for fmt, call in (("csv", "fromTable"), ("xlsx", "fromXLSX")):
        derived = "the CSV test's table, as .xlsx" if fmt == "xlsx" else None
        add(f"readTable of tidy.{fmt} without a response", call, "tidy", fmt, pin,
            {"responseName": "", "ids": ["A1", "A2", "A3"], "samples": ["Moisture", "Batch", "Day"]}, derived=derived)
        add(f"readTable of tidy.{fmt}, MetadataColumns Batch, no SampleID column", call, "tidy", fmt, pin,
            {"ids": ["1", "2", "3"], "samples": ["Batch"]}, options={"metadata": "Batch", "sampleId": ""}, derived=derived)

    pin = read_table.pin("errorsNameTheProblem",
                         "testCase.verifyError(@()patworks.io.readTable(T,SampleIDColumn=\"Code\"),'patworks:io:TableColumn');",
                         "testCase.verifyError(@()patworks.io.readTable(T,ResponseUnits=\"%\"),'patworks:io:TableResponses');")
    for fmt, call in (("csv", "fromTable"), ("xlsx", "fromXLSX")):
        derived = "the error cases of a table in MATLAB, on the tidy file" if fmt == "xlsx" else "the error cases of a table in MATLAB, on the tidy file"
        add(f"readTable of tidy.{fmt}: SampleIDColumn Code is not a column", call, "tidy", fmt, pin, error="patworks:io:TableColumn",
            options={"sampleId": "Code"}, derived=derived)
        add(f"readTable of tidy.{fmt}: ResponseUnits without a response", call, "tidy", fmt, pin, error="patworks:io:TableResponses",
            options={"responseUnit": "%"}, derived=derived)
        add(f"readTable of tidy.{fmt}: a text column as the response", call, "tidy", fmt, pin, error="patworks:io:TableResponses",
            options={"response": "Batch"}, derived=derived)

    pin = read_table.pin("importSpectraReadsTidyTables",
                         "[result,data]=patworks.io.importSpectra(file,Metadata=struct('XAxisUnits',\"nm\"));",
                         "testCase.verifyEqual(result.Format,\"table\");",
                         "testCase.verifyEqual(result.X,spectra());",
                         "testCase.verifyEqual(result.Metadata.XAxis,[1100 1102.5 1105]);",
                         "testCase.verifyEqual(result.Metadata.FeatureNames,[\"1100\" \"1102.5\" \"1105\"]);",
                         "testCase.verifyEqual(result.Metadata.SampleIDs,[\"A1\";\"A2\";\"A3\"]);",
                         "testCase.verifyEqual(string(result.SampleMetadata.Batch),[\"lot1\";\"lot1\";\"lot2\"]);",
                         "testCase.verifyEqual(strlength(result.Source.SHA256),64);",
                         "testCase.verifyEqual(data.AxisUnits,\"nm\");")
    expect = {"method": "table", "X": X, "axis": [1100, 1102.5, 1105], "featureNames": ["1100", "1102.5", "1105"],
              "ids": ["A1", "A2", "A3"], "batch": ["lot1", "lot1", "lot2"], "axisUnit": "nm", "sha256Length": 64, "absTol": 0}
    for fmt in ("csv", "xlsx"):
        add(f"importSpectra of import.{fmt}: a tidy table", "importSpectra", "tidy", fmt, pin, expect,
            options={"metadata": {"XAxisUnits": "nm"}}, derived="the CSV test's file, as .xlsx" if fmt == "xlsx" else None)

    pin = handoff.pin("numericCsvPreservesValuesAndColumnNames",
                      "actual=patworks.io.importSpectra(file);",
                      "testCase.verifyEqual(actual.X,[1 2 3;4 5 6]);",
                      "testCase.verifyEqual(actual.Metadata.FeatureNames,[\"alpha\" \"beta\" \"gamma\"]);",
                      "testCase.verifyEqual(actual.Source.Engine,\"native\");",
                      "testCase.verifyEqual(strlength(actual.Source.SHA256),64);",
                      "testCase.verifyEqual(actual.Rows,[1;2]);")
    expect = {"method": "text", "X": [[1, 2, 3], [4, 5, 6]], "featureNames": ["alpha", "beta", "gamma"], "ids": ["1", "2"],
              "sha256Length": 64, "absTol": 0}
    for fmt in ("csv", "xlsx"):
        add(f"importSpectra of spectra.{fmt}: a plain numeric table", "importSpectra", "alpha", fmt, pin, expect,
            derived="the CSV test's file, as .xlsx" if fmt == "xlsx" else None)

    pin = handoff.pin("unknownFormatsDoNotStartInteractiveImport",
                      "folder=scratchFolder(testCase); file=fullfile(folder,'unknown.zzz');",
                      "'patworks:io:UnsupportedImportFormat');")
    add("importSpectra of unknown.zzz", "importSpectra", None, "zzz", pin, error="patworks:io:UnsupportedImportFormat")

    pin = handoff.pin("nonnumericColumnsAreNotSilentlyDropped",
                      "testCase.verifyError(@()patworks.io.importSpectra(file), ...",
                      "'patworks:io:NonNumericSpectra');")
    for fmt in ("csv", "xlsx"):
        add(f"importSpectra of mixed.{fmt}: a text column", "importSpectra", "mixed", fmt, pin, error="patworks:io:NonNumericSpectra",
            derived="the CSV test's file, as .xlsx" if fmt == "xlsx" else None)

    pin = native.pin("retiredImportEngineFailsBeforeFileOrProviderLookup",
                     "\"nonexistent.csv\",Engine=\"plstoolbox\"),'patworks:io:NativeOnly');")
    add("importSpectra with Engine plstoolbox", "importSpectra", None, "csv", pin, error="patworks:io:NativeOnly", options={"engine": "plstoolbox"})

    pin = native.pin("nativeTextImportKeepsInputValuesAndExplicitCoordinates",
                     "data=patworks.io.importSpectra(file,Metadata=struct('XAxis',[1100 1102 1104]));",
                     "testCase.verifyEqual(data.X,[1 2 4;8 16 32]);",
                     "testCase.verifyEqual(data.Metadata.FeatureNames,[\"one\" \"two\" \"three\"]);",
                     "testCase.verifyEqual(data.Metadata.XAxis,[1100 1102 1104]);",
                     "testCase.verifyEqual(data.Rows,[1;2]);",
                     "testCase.verifyEqual(data.Columns,1:3);")
    expect = {"method": "text", "X": [[1, 2, 4], [8, 16, 32]], "featureNames": ["one", "two", "three"], "axis": [1100, 1102, 1104],
              "ids": ["1", "2"], "columns": [0, 1, 2], "absTol": 0}
    for fmt in ("csv", "xlsx"):
        add(f"importSpectra of spectra.{fmt} with a Metadata XAxis", "importSpectra", "onetwo", fmt, pin, expect,
            options={"metadata": {"XAxis": [1100, 1102, 1104]}}, derived="the CSV test's file, as .xlsx" if fmt == "xlsx" else None)
    # The overlay's width check (importSpectra.m: "Imported coordinates/labels must match the data width").
    add("importSpectra with a Metadata XAxis of the wrong width", "importSpectra", "onetwo", "csv",
        {"file": "+patworks/+io/importSpectra.m", "test": None, "lines": [], "matlab": ["error('patworks:io:ImportMetadata','Imported coordinates/labels must match the data width.');"]},
        error="patworks:io:ImportMetadata", options={"metadata": {"XAxis": [1100, 1102]}}, derived="importSpectra.m's own check (no test asserts it)")

    source_line = (root / "+patworks" / "+io" / "importSpectra.m").read_text()
    if "error('patworks:io:ImportMetadata','Imported coordinates/labels must match the data width.');" not in source_line:
        sys.exit("importSpectra.m: the ImportMetadata check is not where it was")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"generator": "tools/extract_xlsx_patworks_fixtures.py", "patworks": PINNED,
                               "codes": CODES, "tables": tables, "cases": cases}, indent=1) + "\n")
    print(f"{len(cases)} cases from PATworks {PINNED[:7]} -> {OUT}")


main()

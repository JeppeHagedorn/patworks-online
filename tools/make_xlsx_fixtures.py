#!/usr/bin/env python3
"""Write the Excel workbook fixtures that tools/check_xlsx.mjs reads.

    python3 -I tools/make_xlsx_fixtures.py

Writes tools/fixtures/xlsx/*.xlsx, *.csv and expected.json. Three kinds of
file, none of them read by the port's code to make them:

- The tables of PATworks' own tests (tools/fixtures/xlsx/patworks.json, from
  tools/extract_xlsx_patworks_fixtures.py), as .csv (writetable's layout:
  a header, then numbers in their shortest form) and as .xlsx (written by
  openpyxl, as writetable writes a table: header text, numbers as numbers,
  strings as strings).
- Workbooks written by openpyxl (pinned below) with what the port must read
  in them: awkward doubles, dates, times and the 1904 date system, several
  sheets and a chart sheet, a table away from A1 with an empty row, an
  unnamed column, booleans, error cells, formulas without a cached value,
  Unicode, rich text and XML's special characters.
- Workbooks written here byte by byte from ECMA-376 (Office Open XML, Part 1:
  SpreadsheetML; the zip format of APPNOTE.TXT): stored (uncompressed)
  parts, inline strings, cells and rows without references, namespace
  prefixes, no styles or shared strings, a workbook part elsewhere than
  xl/workbook.xml, custom number formats, and malformed archives (bad
  CRC, encryption, unknown compression, a part that unpacks to more than
  it says, a ZIP64 marker, an .xls signature, a zip that is no workbook).

The expected values of every readable workbook come from an independent
reader: openpyxl's load_workbook(data_only=True) gives the cells, and the
rules of PATworks' readTable (+patworks/+io/readTable.m: header row, columns
whose names are numbers, SampleID, response, the rest sample columns,
numeric spectrum and response columns) are applied to them here, in Python,
from their definitions: a datetime is ISO 8601 text, a bool 1 or 0, an
error cell or an empty one missing (NaN). Each expected value is checked
against what the file was written with as well, so the reference and the
writer agree before the port is asked. Files that are no workbooks have
the error code the port must give.
"""
import datetime
import json
import math
import pathlib
import re
import struct
import sys
import zipfile
import zlib

import openpyxl
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.utils.datetime import CALENDAR_MAC_1904

PINNED_OPENPYXL = "3.1.5"
if openpyxl.__version__ != PINNED_OPENPYXL:
    sys.exit(f"openpyxl {openpyxl.__version__}; this generator is pinned to {PINNED_OPENPYXL} (the bytes of the files depend on it)")

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "fixtures" / "xlsx"
PATWORKS = json.loads((OUT / "patworks.json").read_text())
FIXED = (2026, 1, 1, 0, 0, 0)
cases = []


# ----------------------------------------------------------------- files

def normalise(path):
    """Rewrite an openpyxl workbook with fixed zip times and document dates, so the bytes do not depend on the clock."""
    with zipfile.ZipFile(path) as z:
        items = [(info.filename, z.read(info.filename)) for info in z.infolist()]
    with zipfile.ZipFile(path, "w") as z:
        for name, data in items:
            if name == "docProps/core.xml":
                data = re.sub(rb"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", b"2026-01-01T00:00:00Z", data)
            info = zipfile.ZipInfo(name, FIXED)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o600 << 16
            z.writestr(info, data, compresslevel=9)


def save(wb, name):
    wb.properties.creator = "tools/make_xlsx_fixtures.py"
    wb.properties.created = datetime.datetime(2026, 1, 1)
    wb.properties.modified = datetime.datetime(2026, 1, 1)
    path = OUT / name
    wb.save(path)
    normalise(path)
    return name


def write_csv(name, header, rows):
    def cell(v):
        if isinstance(v, str):
            return f'"{v}"' if any(c in v for c in ',"\n') else v
        if isinstance(v, float) and v.is_integer():
            return str(int(v))
        return repr(v) if isinstance(v, float) else str(v)
    (OUT / name).write_text("\n".join(",".join(cell(v) for v in row) for row in [header, *rows]) + "\n")
    return name


def zip_bytes(parts, method=zipfile.ZIP_DEFLATED):
    """A zip of (name, text or bytes) parts, written with Python's zipfile."""
    import io
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        for name, data in parts:
            info = zipfile.ZipInfo(name, FIXED)
            info.compress_type = method
            z.writestr(info, data.encode("utf-8") if isinstance(data, str) else data)
    return buffer.getvalue()


def write_bytes(name, data):
    (OUT / name).write_bytes(data)
    return name


# ------------------------------------------------- the reference reading

NUMBER = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
MISSING = re.compile(r"^(|na|nan|n/a)$", re.I)


def iso(value):
    """openpyxl's datetime, date or time as ISO 8601 text, to the millisecond (the port's form)."""
    if isinstance(value, datetime.timedelta):
        value = (datetime.datetime(2000, 1, 1) + value).time()
    if isinstance(value, datetime.time):
        text = value.strftime("%H:%M:%S")
        return text + (f".{value.microsecond // 1000:03d}" if value.microsecond else "")
    if isinstance(value, datetime.datetime):
        if value.time() == datetime.time(0):
            return value.strftime("%Y-%m-%d")
        text = value.strftime("%Y-%m-%dT%H:%M:%S")
        return text + (f".{value.microsecond // 1000:03d}" if value.microsecond else "")
    return value.isoformat()


def cell_value(cell):
    """('number', float) | ('text', str) | ('empty', None), as readTable sees a cell of openpyxl."""
    v = cell.value
    if v is None or cell.data_type == "e":
        return ("empty", None)
    if isinstance(v, bool):
        return ("bool", 1.0 if v else 0.0)
    if isinstance(v, (int, float)):
        return ("number", float(v))
    if isinstance(v, (datetime.datetime, datetime.date, datetime.time, datetime.timedelta)):
        return ("text", iso(v))
    if isinstance(v, CellRichText):
        v = str(v)
    return ("text", str(v)) if str(v) != "" else ("empty", None)


def js_text(v):
    """A double as ECMAScript's Number::toString writes it (ECMA-262 6.1.6.1.20), from the shortest digits repr finds."""
    if v == 0:
        return "0"
    if v < 0:
        return "-" + js_text(-v)
    from decimal import Decimal
    sign, digits, exponent = Decimal(repr(v)).normalize().as_tuple()
    s = "".join(map(str, digits))
    k = len(s)
    n = exponent + k
    if k <= n <= 21:
        return s + "0" * (n - k)
    if 0 < n <= 21:
        return s[:n] + "." + s[n:]
    if -6 < n <= 0:
        return "0." + "0" * (-n) + s
    e = n - 1
    mantissa = s if k == 1 else s[0] + "." + s[1:]
    return f"{mantissa}e{'+' if e >= 0 else '-'}{abs(e)}"


def as_number(kind, value):
    """The number a cell is (NaN when missing), or None when it is not one."""
    if kind == "empty":
        return math.nan
    if kind in ("number", "bool"):
        return value
    t = value.strip()
    if MISSING.match(t):
        return math.nan
    if re.match(r"^[+-]?inf(inity)?$", t, re.I):
        return -math.inf if t.startswith("-") else math.inf
    return float(t) if NUMBER.match(t) else None


def header_number(name):
    try:
        v = float(name.strip()) if re.match(r"^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$", name) else math.nan
    except ValueError:
        v = math.nan
    return v if math.isfinite(v) else math.nan


def reference(path, sheet=None, response=None, sample_id="SampleID"):
    """What readTable gives for a workbook: from openpyxl's cells and readTable.m's rules."""
    wb = openpyxl.load_workbook(OUT / path, data_only=True)
    worksheets = [ws for ws in wb.worksheets]
    if sheet is None:
        ws = worksheets[0]
    elif isinstance(sheet, int):
        ws = worksheets[sheet - 1]
    else:
        ws = next(w for w in worksheets if w.title.lower() == sheet.lower())
    grid = {}
    for row in ws.iter_rows():
        for cell in row:
            kind, value = cell_value(cell)
            if kind != "empty":
                grid[(cell.row, cell.column)] = (kind, value)
    rows = sorted({r for r, _ in grid})
    first = min(c for _, c in grid)
    last = max(c for _, c in grid)
    table = [[grid.get((r, c), ("empty", None)) for c in range(first, last + 1)] for r in rows]
    header = [("" if k == "empty" else (v if k == "text" else js_text(v))).strip() for k, v in table[0]]
    body = table[1:]
    # readtable makes a column of TRUE/FALSE only logical; readTable.m's
    # varfun(@isnumeric) refuses it as a spectrum or response column.
    logical = {j for j in range(len(header)) if body and all(row[j][0] == "bool" for row in body)}
    names = [h for h in header if h]
    position = {h: j for j, h in enumerate(header) if h}
    spectra = [h for h in names if not math.isnan(header_number(h))]
    axis = [header_number(h) for h in spectra]
    X = [[as_number(*row[position[h]]) for h in spectra] for row in body]
    if any(v is None for r in X for v in r) or any(position[h] in logical for h in spectra):
        return {"error": "TABLE_SPECTRA"}
    ids = [row[position[sample_id]][1].strip() if row[position[sample_id]][0] == "text" else js_text(row[position[sample_id]][1]) for row in body] if sample_id in position else [str(i + 1) for i in range(len(body))]
    y = [math.nan] * len(body)
    if response is not None:
        y = [as_number(*row[position[response]]) for row in body]
        if any(v is None for v in y) or position[response] in logical:
            return {"error": "TABLE_RESPONSES"}
    used = set(spectra) | {sample_id, response}
    samples = [{} for _ in body]
    for h in names:
        if h in used:
            continue
        values = [as_number(*row[position[h]]) for row in body]
        numeric = all(v is not None for v in values)
        for i, row in enumerate(body):
            kind, value = row[position[h]]
            samples[i][h] = values[i] if numeric else ("" if kind == "empty" else (value.strip() if kind == "text" else js_text(value)))
    workbook = {"sheet": ws.title, "sheets": [w.title for w in wb.worksheets], "firstColumn": first, "date1904": wb.epoch == CALENDAR_MAC_1904}
    return {"ids": ids, "axis": axis, "X": X, "y": y, "samples": samples, "sheet": ws.title, "lines": rows[1:], "workbook": workbook}


def nulls(value):
    """NaN as null (JSON), recursively."""
    if isinstance(value, float) and math.isnan(value):
        return None
    if isinstance(value, list):
        return [nulls(v) for v in value]
    if isinstance(value, dict):
        return {k: nulls(v) for k, v in value.items()}
    return value


def floats(value):
    """Integers as floats (1100 and 1100.0 are one double), recursively, for comparing."""
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return float(value)
    if isinstance(value, list):
        return [floats(v) for v in value]
    if isinstance(value, dict):
        return {k: floats(v) for k, v in value.items()}
    return value


def ok(name, file, options, expect, built=None):
    """A case read without error; `built` holds what the file was written with, which must agree with the reference."""
    if built:
        for key, value in built.items():
            got = expect[key]
            same = json.dumps(floats(nulls(got))) == json.dumps(floats(nulls(value)))
            if not same:
                sys.exit(f"{name}: the reference read {key} = {got!r}, the file was written with {value!r}")
    cases.append({"name": name, "file": file, "options": options, "expect": nulls(expect)})


def bad(name, file, code, options=None):
    cases.append({"name": name, "file": file, "options": options or {}, "error": code})


# ------------------------------------------------- PATworks' test tables

def tidy_book(table, name):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws.append(table["header"])
    for row in table["rows"]:
        ws.append(row)
    return save(wb, name)


for key, table in PATWORKS["tables"].items():
    write_csv(f"pw_{key}.csv", table["header"], table["rows"])
    tidy_book(table, f"pw_{key}.xlsx")
write_bytes("pw_unknown.zzz", b"unknown\n")

# ------------------------------------------------------------ openpyxl

# Dates, date-times and times of day: text, as readtable's datetimes.
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Lab"
ws.append(["SampleID", "Measured", "Logged", "Shift", "Moisture", "1000", "1010", "1020"])
stamps = [(datetime.date(2024, 3, 1), datetime.datetime(2024, 3, 1, 8, 30), datetime.time(6, 0), 11.5),
          (datetime.date(1999, 12, 31), datetime.datetime(2000, 2, 29, 23, 59, 59, 250000), datetime.time(14, 15, 30), 12.25),
          (datetime.date(1900, 3, 1), datetime.datetime(1900, 1, 1, 12, 0), datetime.time(22, 0), 9.0)]
for k, (d, t, s, m) in enumerate(stamps):
    ws.append([f"L{k + 1}", d, t, s, m, 0.5 + k, 0.25 * k, -k])
for row in ws.iter_rows(min_row=2, min_col=2, max_col=2):
    row[0].number_format = "dd/mm/yyyy"
save(wb, "dates.xlsx")
ref = reference("dates.xlsx", response="Moisture")
ok("dates, date-times and times are ISO text in sample columns", "dates.xlsx", {"response": "Moisture"}, ref,
   {"samples": [{"Measured": "2024-03-01", "Logged": "2024-03-01T08:30:00", "Shift": "06:00:00"},
                {"Measured": "1999-12-31", "Logged": "2000-02-29T23:59:59.250", "Shift": "14:15:30"},
                {"Measured": "1900-03-01", "Logged": "1900-01-01T12:00:00", "Shift": "22:00:00"}], "y": [11.5, 12.25, 9.0]})
bad("a date column as the response is not numeric", "dates.xlsx", "TABLE_RESPONSES", {"response": "Measured"})

wb = openpyxl.Workbook()
ws = wb.active
ws.append(["SampleID", "1000", "1010"])
ws.append(["d1", 1.5, datetime.date(2024, 1, 2)])
ws.append(["d2", 2.5, 3.5])
save(wb, "date_spectrum.xlsx")
assert reference("date_spectrum.xlsx") == {"error": "TABLE_SPECTRA"}
bad("a date in a spectrum column is not numeric", "date_spectrum.xlsx", "TABLE_SPECTRA")

# The 1904 date system.
wb = openpyxl.Workbook()
wb.epoch = CALENDAR_MAC_1904
ws = wb.active
ws.append(["SampleID", "Day", "1000", "1001"])
ws.append(["m1", datetime.datetime(2010, 6, 15), 1, 2])
ws.append(["m2", datetime.datetime(1904, 1, 2, 6), 3, 4])
save(wb, "date1904.xlsx")
ok("the 1904 date system", "date1904.xlsx", {}, reference("date1904.xlsx"),
   {"samples": [{"Day": "2010-06-15"}, {"Day": "1904-01-02T06:00:00"}]})

# Several sheets, a hidden one and a chart sheet.
wb = openpyxl.Workbook()
notes = wb.active
notes.title = "Notes"
notes.append(["Measured on the NIR bench"])
notes.append(["Reference values from the lab"])
spectra = wb.create_sheet("Spectra")
spectra.append(["SampleID", "Protein", "1100", "1200", "1300"])
for k in range(4):
    spectra.append([f"s{k + 1}", 10 + k, 0.1 * k, 0.2 * k + 1, 0.3 * k + 2])
lab = wb.create_sheet("Lab")
lab.sheet_state = "hidden"
lab.append(["SampleID", "400", "500"])
lab.append(["h1", 7, 8])
chart = wb.create_chartsheet("Chart")
from openpyxl.chart import BarChart, Reference  # noqa: E402

bars = BarChart()
bars.add_data(Reference(spectra, min_col=3, min_row=1, max_row=5), titles_from_data=True)
chart.add_chart(bars)
save(wb, "sheets.xlsx")
spectra_ref = reference("sheets.xlsx", sheet="Spectra", response="Protein")
ok("sheet by name", "sheets.xlsx", {"sheet": "Spectra", "response": "Protein"}, spectra_ref, {"ids": ["s1", "s2", "s3", "s4"], "sheet": "Spectra"})
ok("sheet by position", "sheets.xlsx", {"sheet": 2, "response": "Protein"}, spectra_ref)
ok("sheet by name in another case", "sheets.xlsx", {"sheet": "SPECTRA", "response": "Protein"}, spectra_ref)
ok("a hidden sheet is a sheet", "sheets.xlsx", {"sheet": "Lab"}, reference("sheets.xlsx", sheet="Lab"), {"ids": ["h1"]})
bad("the first sheet by default: notes, no spectrum column", "sheets.xlsx", "TABLE_NO_SPECTRA")
bad("a sheet that is not there", "sheets.xlsx", "UNKNOWN_SHEET", {"sheet": "Results"})
bad("a position past the worksheets", "sheets.xlsx", "UNKNOWN_SHEET", {"sheet": 4})
bad("a chart sheet is not a worksheet", "sheets.xlsx", "NOT_A_WORKSHEET", {"sheet": "Chart"})

# A table away from A1, an empty row, an unnamed column, booleans, error
# cells, a formula without a cached value, Unicode, rich text, specials.
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Export"
ws["A1"] = None
start = 4
layout = [
    ["SampleID", "Checked", None, "Note", "Fat", "1500", "1510", "1520"],
    [CellRichText([TextBlock(InlineFont(b=True), "Prø"), "ve-1"]), True, "x", "a < b & c > \"d\" 'e'", 3.5, 0.11, "0.55", 1.25],
    None,
    ["样品 2", False, None, "  padded  ", "#N/A", 0.21, 0.31, "NA"],
    ["S\u00e93", True, 7, "Ωmega", 4.75, "=1+1", 0.32, 0.42],
]
for r, row in enumerate(layout):
    if row is None:
        continue
    for c, value in enumerate(row):
        if value is not None:
            ws.cell(row=start + r, column=3 + c, value=value)
save(wb, "layout.xlsx")
ref = reference("layout.xlsx", response="Fat")
ok("a table at C4: used range, empty row, unnamed column, booleans, errors, formulas, Unicode", "layout.xlsx", {"response": "Fat"}, ref,
   {"ids": ["Prøve-1", "样品 2", "Sé3"], "axis": [1500.0, 1510.0, 1520.0], "y": [3.5, math.nan, 4.75],
    "X": [[0.11, 0.55, 1.25], [0.21, 0.31, math.nan], [math.nan, 0.32, 0.42]], "lines": [5, 7, 8],
    "samples": [{"Checked": 1.0, "Note": "a < b & c > \"d\" 'e'"}, {"Checked": 0.0, "Note": "padded"}, {"Checked": 1.0, "Note": "Ωmega"}]})

# The PATworks tables through openpyxl's reading too (the reference agrees with the tests).
pw_tidy = reference("pw_tidy.xlsx", response="Moisture")
tidy_case = next(c for c in PATWORKS["cases"] if c["call"] == "fromXLSX" and c["options"] == {"response": "Moisture"})
ok("PATworks' tidy.xlsx through openpyxl", "pw_tidy.xlsx", {"response": "Moisture"}, pw_tidy,
   {"X": tidy_case["expect"]["X"], "axis": tidy_case["expect"]["axis"], "y": tidy_case["expect"]["y"], "ids": tidy_case["expect"]["ids"]})

# ------------------------------------------------------- written by hand

CT = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      '<Default Extension="xml" ContentType="application/xml"/>'
      '<Override PartName="{wb}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      '{extra}</Types>')
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def package(sheet_xml, workbook_path="xl/workbook.xml", styles=None, strings=None, workbook_attrs="", prefix=""):
    p = f"{prefix}:" if prefix else ""
    ns = f'xmlns{":" + prefix if prefix else ""}="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    folder = workbook_path.rsplit("/", 1)[0]
    rels = [f'<Relationship Id="rId1" Type="{REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>']
    extra = ""
    parts = []
    if styles is not None:
        rels.append(f'<Relationship Id="rId2" Type="{REL_NS}/styles" Target="styles.xml"/>')
        parts.append((f"{folder}/styles.xml", styles))
        extra += f'<Override PartName="/{folder}/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    if strings is not None:
        rels.append(f'<Relationship Id="rId3" Type="{REL_NS}/sharedStrings" Target="sharedStrings.xml"/>')
        parts.append((f"{folder}/sharedStrings.xml", strings))
        extra += f'<Override PartName="/{folder}/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
    workbook = (f'<?xml version="1.0" encoding="UTF-8"?><{p}workbook {ns} xmlns:r="{REL_NS}"><{p}workbookPr{workbook_attrs}/>'
                f'<{p}sheets><{p}sheet name="Data" sheetId="1" r:id="rId1"/></{p}sheets></{p}workbook>')
    return [
        ("[Content_Types].xml", CT.replace("{wb}", "/" + workbook_path).replace("{extra}", extra)),
        ("_rels/.rels", f'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                        f'<Relationship Id="rId1" Type="{REL_NS}/officeDocument" Target="/{workbook_path}"/></Relationships>'),
        (workbook_path, workbook),
        (f"{folder}/_rels/{workbook_path.rsplit('/', 1)[1]}.rels",
         f'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{"".join(rels)}</Relationships>'),
        (f"{folder}/worksheets/sheet1.xml", sheet_xml),
        *parts,
    ]


def sheet(rows_xml, prefix=""):
    p = f"{prefix}:" if prefix else ""
    ns = f'xmlns{":" + prefix if prefix else ""}="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    return f'<?xml version="1.0" encoding="UTF-8"?>\n<!-- written by hand --><{p}worksheet {ns}><{p}sheetData>{rows_xml}</{p}sheetData></{p}worksheet>'


# Stored parts, a workbook part at xl/book.xml, x: prefixes, inline
# strings, cells and rows without r, t="str", "b", "d" and "e", character
# references, an Office escape, single-quoted attributes, rows out of order.
x = "x"
rows_xml = (
    "<x:row><x:c t='inlineStr'><x:is><x:t>Code</x:t></x:is></x:c><x:c t=\"inlineStr\"><x:is><x:r><x:t>Sam</x:t></x:r><x:r><x:t>pleID</x:t></x:r></x:is></x:c>"
    "<x:c t=\"inlineStr\"><x:is><x:t>Flag</x:t></x:is></x:c><x:c t=\"inlineStr\"><x:is><x:t>When</x:t></x:is></x:c>"
    "<x:c t=\"inlineStr\"><x:is><x:t>Text</x:t></x:is></x:c>"
    "<x:c t=\"n\"><x:v>2000</x:v></x:c><x:c><x:v>2000.5</x:v></x:c><x:c t=\"inlineStr\"><x:is><x:t>2001</x:t></x:is></x:c></x:row>"
    "<x:row r=\"3\"><x:c r=\"A3\" t=\"str\"><x:f>A2</x:f><x:v>k2</x:v></x:c><x:c t=\"inlineStr\"><x:is><x:t>&#x3B1;-2</x:t></x:is></x:c>"
    "<x:c t=\"b\"><x:v>0</x:v></x:c><x:c t=\"d\"><x:v>2024-05-06T07:08:09</x:v></x:c><x:c t=\"inlineStr\"><x:is><x:t>line_x000D_break</x:t></x:is></x:c>"
    "<x:c><x:v>-1.5E-3</x:v></x:c><x:c t=\"e\"><x:v>#DIV/0!</x:v></x:c><x:c><x:v>.25</x:v></x:c></x:row>"
    "<x:row r=\"2\"><x:c r=\"A2\" t=\"inlineStr\"><x:is><x:t xml:space=\"preserve\"> k1 </x:t></x:is></x:c><x:c t=\"inlineStr\"><x:is><x:t>&lt;one&gt;</x:t></x:is></x:c>"
    "<x:c t=\"b\"><x:v>1</x:v></x:c><x:c t=\"d\"><x:v>2024-05-06</x:v></x:c><x:c t=\"inlineStr\"><x:is><x:t><![CDATA[a<b]]></x:t></x:is></x:c>"
    "<x:c><x:v>1</x:v></x:c><x:c><x:v>2</x:v></x:c><x:c><x:v>3</x:v></x:c></x:row>"
)
data = zip_bytes(package(sheet(rows_xml, x), workbook_path="xl/book.xml", prefix=x), method=zipfile.ZIP_STORED)
write_bytes("handmade_stored.xlsx", data)
expect = {"ids": ["<one>", "α-2"], "axis": [2000.0, 2000.5, 2001.0], "X": [[1.0, 2.0, 3.0], [-1.5e-3, math.nan, 0.25]], "y": [math.nan, math.nan],
          "samples": [{"Code": "k1", "Flag": 1.0, "When": "2024-05-06", "Text": "a<b"}, {"Code": "k2", "Flag": 0.0, "When": "2024-05-06T07:08:09", "Text": "line\rbreak"}],
          "sheet": "Data", "lines": [2, 3], "workbook": {"sheet": "Data", "sheets": ["Data"], "firstColumn": 1, "date1904": False}}
# openpyxl reads the same file (it is a valid workbook); its reading of the cells agrees.
try:
    book = openpyxl.load_workbook(OUT / "handmade_stored.xlsx", data_only=True)
    check = book.worksheets[0]
    assert check["B2"].value == "<one>" and check["F3"].value == -1.5e-3 and check["C2"].value is True, "openpyxl reads the handmade workbook otherwise"
    assert book.sheetnames == ["Data"] and check.min_column == 1 and book.epoch != CALENDAR_MAC_1904, "openpyxl finds another sheet, range or date system"
except Exception as error:  # noqa: BLE001 - say which reader disagrees
    sys.exit(f"openpyxl cannot read handmade_stored.xlsx: {error}")
ok("written by hand: stored parts, x: prefixes, inline strings, no references, every cell type", "handmade_stored.xlsx", {}, expect)

# Columns of TRUE/FALSE only: MATLAB's logical, which readTable refuses as
# spectra or response (isnumeric); a column with booleans and numbers, and a
# logical sample column, are read as 1 and 0.
wb = openpyxl.Workbook()
ws = wb.active
ws.append(["SampleID", "Flag", "Wet", "1000", "1001", "Note"])
ws.append(["b1", True, True, 0.5, True, 2.0])
ws.append(["b2", False, False, 1.5, 7.0, False])
ws.append(["b3", True, True, 2.5, False, 3.0])
save(wb, "booleans.xlsx")
ref = reference("booleans.xlsx", response="Wet")
assert ref == {"error": "TABLE_RESPONSES"}, ref
bad("a response column of TRUE/FALSE only (MATLAB logical) is not numeric", "booleans.xlsx", "TABLE_RESPONSES", {"response": "Wet"})
ref = reference("booleans.xlsx")
ok("booleans: a logical sample column and a spectrum column of booleans and numbers are 1 and 0", "booleans.xlsx", {}, ref,
   {"axis": [1000.0, 1001.0], "X": [[0.5, 1.0], [1.5, 7.0], [2.5, 0.0]],
    "samples": [{"Flag": 1.0, "Wet": 1.0, "Note": 2.0}, {"Flag": 0.0, "Wet": 0.0, "Note": 0.0}, {"Flag": 1.0, "Wet": 1.0, "Note": 3.0}]})
wb = openpyxl.Workbook()
ws = wb.active
ws.append(["SampleID", "1000", "1001"])
ws.append(["c1", 0.5, True])
ws.append(["c2", 1.5, False])
save(wb, "boolean_spectrum.xlsx")
assert reference("boolean_spectrum.xlsx") == {"error": "TABLE_SPECTRA"}
bad("a spectrum column of TRUE/FALSE only (MATLAB logical) is not numeric", "boolean_spectrum.xlsx", "TABLE_SPECTRA")
# For importSpectra's plain matrix (check_xlsx.mjs): every column numeric but one of TRUE/FALSE only.
wb = openpyxl.Workbook()
ws = wb.active
ws.append(["a", "b"])
ws.append([0.5, True])
ws.append([1.5, False])
save(wb, "boolean_matrix.xlsx")
assert [[c.value for c in row] for row in openpyxl.load_workbook(OUT / "boolean_matrix.xlsx").active.iter_rows()] == [["a", "b"], [0.5, True], [1.5, False]]

# Custom number formats: dates or not, by the format code alone (the
# kind of each format is ECMA-376 18.8.31's, and openpyxl's is_date_format
# must agree on it).
from openpyxl.styles.numbers import is_date_format  # noqa: E402

formats = [  # (format code, serial, expected text)
    ("dd/mm/yyyy", 45352, "2024-03-01"),
    ("[$-409]d-mmm-yy;@", 45352.5, "2024-03-01T12:00:00"),
    ('0.00"m"', 45352, None),
    ("#,##0.00_);[Red](#,##0.00)", 45352.25, None),
    ("[h]:mm:ss", 0.75, "18:00:00"),
    ("mm:ss.0", 0.000694444444444444, "00:01:00"),
    ('"Day "0', 3, None),
    ("yyyy-mm-dd hh:mm:ss.000", 45352.000011574, "2024-03-01T00:00:01"),
    ("0.00E+00", 45352, None),
    ("General", 59, None),
    ("d-mmm", 59, "1900-02-28"),
    ("d-mmm", 60, "1900-02-28"),
    ("d-mmm", 61, "1900-03-01"),
    ("d-mmm", 1, "1900-01-01"),
]
num_fmts = "".join(f'<numFmt numFmtId="{164 + k}" formatCode="{code.replace("&", "&amp;").replace(chr(34), "&quot;")}"/>' for k, (code, _, _) in enumerate(formats))
xfs = '<xf numFmtId="0"/>' + "".join(f'<xf numFmtId="{164 + k}" applyNumberFormat="1"/>' for k in range(len(formats))) + '<xf numFmtId="14"/><xf numFmtId="21"/><xf numFmtId="2"/>'
styles = (f'<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="{len(formats)}">{num_fmts}</numFmts>'
          '<cellStyleXfs count="1"><xf numFmtId="22"/></cellStyleXfs>'
          f'<cellXfs count="{len(formats) + 4}">{xfs}</cellXfs></styleSheet>')
strings = ('<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">'
           '<si><t>SampleID</t></si><si><t>Value</t></si><si><r><t>f</t></r><r><t>mt</t></r><rPh sb="0" eb="1"><t>ignored</t></rPh></si><si><t>1000</t></si><si><t>1001</t></si></sst>')
builtin = [(14, 45352, "2024-03-01"), (21, 0.5, "12:00:00"), (2, 45352, None)]
rows_xml = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c><c r="D1" t="s"><v>4</v></c></row>'
expected_samples = []
for k, (code, serial, text) in enumerate([*formats, *[(f"builtin {i}", s, t) for i, s, t in builtin]]):
    style = k + 1
    r = k + 2
    rows_xml += f'<row r="{r}"><c r="A{r}" t="inlineStr"><is><t>f{k}</t></is></c><c r="B{r}" s="{style}"><v>{serial!r}</v></c><c r="C{r}"><v>{k}</v></c><c r="D{r}"><v>{-k}</v></c></row>'
    expected_samples.append(text)
data = zip_bytes(package(sheet(rows_xml), styles=styles, strings=strings))
write_bytes("formats.xlsx", data)
# The reference: openpyxl's reading of the same cells.
ref = reference("formats.xlsx")
for k, (code, serial, text) in enumerate(formats):
    if bool(text) != is_date_format(code):
        sys.exit(f"openpyxl's is_date_format({code!r}) = {is_date_format(code)}, the fixture says {bool(text)}")
got = [s["Value"] for s in ref["samples"]]
want = [t if t is not None else js_text(serial) for (_, serial, t) in [*formats, *builtin]]
if got != want:
    sys.exit(f"formats.xlsx: openpyxl reads {got}, the fixture says {want}")
ok("number formats: dates, times and numbers by the format code", "formats.xlsx", {}, ref)

# Awkward doubles: the very double must come back. Written by hand with
# Python's repr (the shortest text that reads back as the same double, as
# Excel writes 17 significant digits): openpyxl writes floats with "%.16g",
# which would round 0.30000000000000004 to 0.3 before the port saw it.
doubles = [0.1 + 0.2, 1 / 3, 1e-300, 5e-324, 1.7976931348623157e308, -2.5e-8, 123456789012345680000.0, -0.0, 2.0 ** 53 + 2, 1e21, 1e-7, 6.02214076e23]
X = [doubles, [-d for d in doubles], [d / 3 for d in doubles]]
y = [4.25, -1e-12, 1e15 + 0.5]
head = '<row r="1"><c r="A1" t="inlineStr"><is><t>SampleID</t></is></c><c r="B1" t="inlineStr"><is><t>Fat</t></is></c>' + "".join(
    f'<c><v>{900 + 2 * k}</v></c>' for k in range(len(doubles))) + "</row>"
body = "".join(f'<row r="{i + 2}"><c r="A{i + 2}" t="inlineStr"><is><t>n{i + 1}</t></is></c><c><v>{y[i]!r}</v></c>' + "".join(f"<c><v>{v!r}</v></c>" for v in X[i]) + "</row>" for i in range(3))
write_bytes("numbers.xlsx", zip_bytes(package(sheet(head + body))))
ok("awkward doubles come back bit for bit", "numbers.xlsx", {"response": "Fat"}, reference("numbers.xlsx", response="Fat"),
   {"X": X, "y": y, "ids": ["n1", "n2", "n3"], "axis": [900.0 + 2 * k for k in range(len(doubles))]})

# No styles part and no shared strings at all: every cell inline or a number.
rows_xml = ('<row><c t="inlineStr"><is><t>SampleID</t></is></c><c t="inlineStr"><is><t>7.5</t></is></c><c t="inlineStr"><is><t>8.5</t></is></c></row>'
            '<row><c t="inlineStr"><is><t>q</t></is></c><c><v>1</v></c><c><v>2</v></c></row>')
write_bytes("bare.xlsx", zip_bytes(package(sheet(rows_xml))))
ok("no styles and no shared strings", "bare.xlsx", {}, reference("bare.xlsx"), {"axis": [7.5, 8.5], "X": [[1.0, 2.0]], "ids": ["q"]})

# Lots typed as numbers (1.10 is then 1.1, as Excel stores it) and as text: check_samples.mjs puts them in order.
lots = [("1.10", 1.1), ("1.8", 1.8), ("1.11", 1.11), ("1.9", 1.9)]
text = lambda t: f'<c t="inlineStr"><is><t>{t}</t></is></c>'
rows_xml = "<row>" + "".join(map(text, ("SampleID", "Lot", "Typed", "7.5", "8.5"))) + "</row>"
rows_xml += "".join(f"<row>{text(f'lot {t}')}{text(t)}<c><v>{v}</v></c><c><v>{i}</v></c><c><v>2</v></c></row>" for i, (t, v) in enumerate(lots))
write_bytes("lots.xlsx", zip_bytes(package(sheet(rows_xml))))
ok("lots as text and as numbers", "lots.xlsx", {}, reference("lots.xlsx"), {"axis": [7.5, 8.5], "X": [[float(i), 2.0] for i in range(4)], "ids": [f"lot {t}" for t, _ in lots]})

# ----------------------------------------------------- not workbooks

good = (OUT / "bare.xlsx").read_bytes()


def entry_offsets(data):
    """(central directory entry offset, local header offset, name) of each entry."""
    end = data.rindex(b"PK\x05\x06")
    count, size, start = struct.unpack("<HII", data[end + 10:end + 20])
    out = []
    o = start
    for _ in range(count):
        n, e, c = struct.unpack("<HHH", data[o + 28:o + 34])
        local = struct.unpack("<I", data[o + 42:o + 46])[0]
        out.append((o, local, data[o + 46:o + 46 + n].decode()))
        o += 46 + n + e + c
    return out


def patch(data, offset, fmt, value):
    data = bytearray(data)
    data[offset:offset + struct.calcsize(fmt)] = struct.pack(fmt, value)
    return bytes(data)


sheet_entry = next(e for e in entry_offsets(good) if e[2].endswith("sheet1.xml"))
write_bytes("bad_crc.xlsx", patch(good, sheet_entry[0] + 16, "<I", 0x12345678))
bad("a part whose CRC-32 is wrong", "bad_crc.xlsx", "INVALID_XLSX")
encrypted = patch(good, sheet_entry[0] + 8, "<H", 1)
write_bytes("bad_encrypted.xlsx", encrypted)
bad("an encrypted part", "bad_encrypted.xlsx", "XLSX_UNSUPPORTED")
write_bytes("bad_method.xlsx", patch(good, sheet_entry[0] + 10, "<H", 12))
bad("a part compressed with bzip2 (method 12)", "bad_method.xlsx", "XLSX_UNSUPPORTED")
# The sheet unpacks to more than its directory says (a zip bomb's lie).
small = struct.unpack("<I", good[sheet_entry[0] + 24:sheet_entry[0] + 28])[0]
write_bytes("bad_size.xlsx", patch(good, sheet_entry[0] + 24, "<I", small // 2))
bad("a part that unpacks to more than its directory says", "bad_size.xlsx", "INVALID_XLSX")
write_bytes("bad_large.xlsx", patch(good, sheet_entry[0] + 24, "<I", 200_000_000))
bad("a part that says it unpacks to 200 MB", "bad_large.xlsx", "TOO_LARGE")
# Two parts (styles, sheet) that each say they unpack to 130 MB: under the limit of one part, over the 240 MB of all parts read.
tidy = (OUT / "pw_tidy.xlsx").read_bytes()
for o, _, name in entry_offsets(tidy):
    if name in ("xl/styles.xml", "xl/worksheets/sheet1.xml"):
        tidy = patch(tidy, o + 24, "<I", 130_000_000)
assert sum(1 for o, _, name in entry_offsets(tidy) if struct.unpack("<I", tidy[o + 24:o + 28])[0] == 130_000_000) == 2
write_bytes("bad_total.xlsx", tidy)
bad("a sheet and styles that say they unpack to 260 MB together", "bad_total.xlsx", "TOO_LARGE")
write_bytes("bad_zip64.xlsx", patch(good, sheet_entry[0] + 20, "<I", 0xFFFFFFFF))
bad("a ZIP64 marker", "bad_zip64.xlsx", "XLSX_UNSUPPORTED")
write_bytes("bad_xls.xls", bytes.fromhex("d0cf11e0a1b11ae1") + bytes(504))
bad("a legacy .xls (OLE) file", "bad_xls.xls", "XLSX_UNSUPPORTED")
write_bytes("bad_docx.xlsx", zip_bytes([("[Content_Types].xml", "<Types/>"), ("word/document.xml", "<document/>")]))
bad("a zip that holds no workbook", "bad_docx.xlsx", "INVALID_XLSX")
write_bytes("bad_xlsb.xlsx", zip_bytes([("[Content_Types].xml", "<Types/>"), ("xl/workbook.bin", b"\x83\x01\x00")]))
bad("a binary workbook (.xlsb)", "bad_xlsb.xlsx", "XLSX_UNSUPPORTED")
write_bytes("bad_text.xlsx", b"SampleID,1000,1001\na,1,2\n")
bad("a CSV file named .xlsx", "bad_text.xlsx", "INVALID_XLSX")
write_bytes("bad_cut.xlsx", good[: len(good) // 2])
bad("a workbook cut in half", "bad_cut.xlsx", "INVALID_XLSX")
broken = zip_bytes(package(sheet('<row><c t="inlineStr"><is><t>SampleID</t></is></c><c t="s"><v>9</v></c></row>')))
write_bytes("bad_shared.xlsx", broken)
bad("a cell that refers to a shared string that is not there", "bad_shared.xlsx", "INVALID_XLSX")
write_bytes("bad_xml.xlsx", zip_bytes(package('<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>x</t></is></c></row></sheetData')))
bad("a sheet whose XML ends inside a tag", "bad_xml.xlsx", "INVALID_XLSX")
write_bytes("bad_ref.xlsx", zip_bytes(package(sheet('<row><c r="XFE1"><v>1</v></c></row>'))))
bad("a cell beyond column XFD", "bad_ref.xlsx", "INVALID_XLSX")
write_bytes("header_only.xlsx", zip_bytes(package(sheet('<row><c t="inlineStr"><is><t>SampleID</t></is></c><c><v>1000</v></c><c><v>1001</v></c></row>'))))
bad("a header and no rows", "header_only.xlsx", "INVALID_CSV")
write_bytes("empty_sheet.xlsx", zip_bytes(package(sheet(""))))
bad("an empty sheet", "empty_sheet.xlsx", "INVALID_CSV")
write_bytes("dup_header.xlsx", zip_bytes(package(sheet('<row><c t="inlineStr"><is><t>SampleID</t></is></c><c><v>1000</v></c><c t="inlineStr"><is><t>1000</t></is></c></row><row><c t="inlineStr"><is><t>a</t></is></c><c><v>1</v></c><c><v>2</v></c></row>'))))
bad("a column name twice", "dup_header.xlsx", "TABLE_COLUMNS")

(OUT / "expected.json").write_text(json.dumps({"generator": "tools/make_xlsx_fixtures.py", "openpyxl": openpyxl.__version__, "cases": cases}, indent=1, ensure_ascii=False) + "\n")
print(f"{len(cases)} cases -> {OUT / 'expected.json'}")

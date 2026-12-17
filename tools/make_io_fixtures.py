#!/usr/bin/env python3
"""Write the JCAMP-DX and SPC fixtures that tools/check_io.mjs reads.

    python3 -I tools/make_io_fixtures.py

Writes tools/fixtures/io/*.jdx, *.spc and expected.json. The files are
written here from the published format descriptions, independently of the
JavaScript readers (web/jcamp.js, web/spc.js):

- JCAMP-DX 4.24: R. S. McDonald and P. A. Wilks, Appl. Spectrosc. 42 (1988)
  151 (labelled data records, ##XYDATA=(X++(Y..Y)), AFFN, PAC and the ASDF
  compressed forms SQZ, DIF and DUP with the Y check); 5.01 compound (LINK)
  files: A. N. Davies and P. Lampen, Appl. Spectrosc. 47 (1993) 1093 and
  P. Lampen et al., Appl. Spectrosc. 53 (1999) 72.
- SPC: the Galactic Industries "SPC file format" (spc.h), new format 0x4B:
  512-byte little-endian main header, 32-byte subfile headers, optional X
  arrays (TXVALS, TXYXYS) and subfile directory, log block.

expected.json lists every case: the files read together, the options, and
either the expected dataset (ids, axis, units, every value of X, from the
numbers this script encoded) or the expected error code. Everything is
deterministic: no random numbers, no clock.
"""

import datetime
import json
import math
import pathlib
import struct

import numpy as np

OUT = pathlib.Path(__file__).resolve().parent / "fixtures" / "io"

arrays = {}  # name -> list of float (None for NaN)
cases = []


def store(name, values):
    arrays[name] = [None if (isinstance(v, float) and math.isnan(v)) else float(v) for v in values]
    return name


def linspace(first, last, n):
    """MATLAB's linspace.m (R2014b on; PATworks uses it): d1 + ((0:n1).*(d2-d1))./n1,
    evaluated left to right, so first + (k*(last-first))/(n-1); then y(1) = d1 and
    y(end) = d2, or every point d1 when d1 == d2. When (d2-d1)*(n1-1) overflows it
    takes d1 + (0:n1).*((d2-d1)./n1), or, when d2-d1 itself overflows,
    d1 + (d2./n1).*(0:n1) - (d1./n1).*(0:n1). NumPy's linspace is
    first + k*((last-first)/(n-1)) and differs in the last bit at many points of an
    axis with an inexact step.
    """
    n1 = n - 1
    d = last - first
    if math.isinf(d * (n1 - 1)):
        if math.isinf(d):
            values = [first + (last / n1) * k - (first / n1) * k for k in range(n)]
        else:
            values = [first + k * (d / n1) for k in range(n)]
    else:
        values = [first + (k * d) / n1 for k in range(n)]
    if first == last:
        return [float(first)] * n
    values[0] = float(first)
    values[-1] = float(last)
    return values


def civil(days):
    """Proleptic Gregorian (year, month, day) of a day count from 1970-01-01 (H. Hinnant's civil_from_days)."""
    z = days + 719468
    era = z // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    day = doy - (153 * mp + 2) // 5 + 1
    month = mp + 3 if mp < 10 else mp - 9
    return yoe + era * 400 + (month <= 2), month, day


def iso_ms(ms):
    """The readers' timestamp text of ms since 1970 (UTC clock), whole ms with the rest cut off
    (toward the earlier time, never rounded up, as MATLAB's datetime display does):
    yyyy-mm-ddThh:mm:ss.sss, a year outside 0000-9999 as ISO 8601's expanded +yyyyyy / -yyyyyy."""
    whole = math.floor(ms)
    days, rest = divmod(whole, 86400000)
    year, month, day = civil(days)
    y = f"{year:04d}" if 0 <= year <= 9999 else f"{'+' if year > 0 else '-'}{abs(year):06d}"
    hours, rest = divmod(rest, 3600000)
    minutes, rest = divmod(rest, 60000)
    seconds, millis = divmod(rest, 1000)
    return f"{y}-{month:02d}-{day:02d}T{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}"


def epoch_ms(year, month, day, hour=0, minute=0, second=0):
    return (datetime.datetime(year, month, day, hour, minute, second) - datetime.datetime(1970, 1, 1)) // datetime.timedelta(milliseconds=1)


def write(name, data, encoding="ascii"):
    path = OUT / name
    if isinstance(data, str):
        data = data.encode(encoding)
    path.write_bytes(data)
    return name


def ok(name, reader, files, ids, axis, X, axis_name, axis_unit, options=None, extra=None, given="both"):
    """given: for JCAMP, "both" (the reader must give the same from the Latin-1 text and from the bytes) or "bytes"."""
    case = {"name": name, "reader": reader, "files": files, "options": options or {}, "given": given, "expect": {
        "ids": ids, "axis": axis, "X": X, "axisName": axis_name, "axisUnit": axis_unit}}
    if extra:
        case["expect"].update(extra)
    cases.append(case)


def bad(name, reader, files, code, options=None):
    cases.append({"name": name, "reader": reader, "files": files, "options": options or {}, "error": code})


# --------------------------------------------------------------- spectra

def bands(x, peaks, base):
    return base + sum(h * math.exp(-(((x - c) / w) ** 2)) for c, w, h in peaks)


# Mid-IR absorbance, 4000 to 400 cm^-1 (descending), 181 points; stored as
# integers in units of YFACTOR = 1e-5. Below 700 cm^-1 the baseline is flat
# (DUP runs) and negative (SQZ/DIF letters for negative numbers).
IR_X = [4000 - 20 * k for k in range(181)]
IR_INT = []
for x in IR_X:
    v = round(1e5 * bands(x, [(2920, 60, 0.8), (1730, 40, 0.5), (1100, 80, 0.3)], 0.05)) - 8000
    IR_INT.append(-3000 if x <= 700 else v)
IR_YFACTOR = 1e-5
store("ir_axis", linspace(4000.0, 400.0, 181))
store("ir_y", [v * IR_YFACTOR for v in IR_INT])

# Raman, 200 to 3200 cm^-1 (ascending) in X units of XFACTOR = 0.1, 301
# points, Y integers (counts) with YFACTOR = 1.
RAMAN_X = [2000 + 100 * k for k in range(301)]
RAMAN_INT = [round(bands(200 + 10 * k, [(1001, 15, 9000), (1600, 30, 4000), (2930, 40, 6000)], 500)) for k in range(301)]
store("raman_axis", linspace(200.0, 3200.0, 301))
store("raman_y", [float(v) for v in RAMAN_INT])

# NIR, 1100 to 2500 nm, 351 points, three samples for a LINK file.
NIR_X = [1100 + 4 * k for k in range(351)]
NIR_INT = [[round(1e4 * bands(x, [(1450, 60, 0.6 + 0.1 * s), (1940, 50, 0.9 - 0.2 * s), (2300, 70, 0.4)], 0.2 + 0.05 * s)) for x in NIR_X] for s in range(3)]
NIR_YFACTOR = 1e-4
store("nir_axis", linspace(1100.0, 2500.0, 351))
for s in range(3):
    store(f"nir_y{s}", [v * NIR_YFACTOR for v in NIR_INT[s]])

# --------------------------------------------------------------- JCAMP-DX

SQZ_POS, SQZ_NEG = "@ABCDEFGHI", "@abcdefghi"
DIF_POS, DIF_NEG = "%JKLMNOPQR", "%jklmnopqr"
DUP_CH = "STUVWXYZs"


def sqz(v):
    s = str(abs(v))
    return (SQZ_POS if v >= 0 else SQZ_NEG)[int(s[0])] + s[1:]


def dif(v):
    s = str(abs(v))
    return (DIF_POS if v >= 0 else DIF_NEG)[int(s[0])] + s[1:]


def dup(count):
    s = str(count)
    return DUP_CH[int(s[0]) - 1] + s[1:]


def run_length(tokens):
    """Replace runs of identical tokens by the token and a DUP count."""
    out = []
    k = 0
    while k < len(tokens):
        j = k
        while j + 1 < len(tokens) and tokens[j + 1] == tokens[k]:
            j += 1
        out.append(tokens[k] + (dup(j - k + 1) if j > k else ""))
        k = j + 1
    return "".join(out)


def xydata(xs, ys, form, per_line=10):
    """The lines of an (X++(Y..Y)) table in one of the forms of the standard."""
    n = len(ys)
    lines = []
    if form in ("affn", "pac", "sqz", "sqzdup"):
        for i in range(0, n, per_line):
            chunk = ys[i:i + per_line]
            if form == "affn":
                lines.append(f"{xs[i]} " + " ".join(str(v) for v in chunk))
            elif form == "pac":
                lines.append(f"{xs[i]}" + "".join(f"{v:+d}" if k % 3 else f" {v}" for k, v in enumerate(chunk)))
            elif form == "sqz":
                lines.append(f"{xs[i]}" + "".join(sqz(v) for v in chunk))
            else:
                lines.append(f"{xs[i]}" + run_length([sqz(v) for v in chunk]))
        return lines
    # DIF forms: each line starts with an SQZ value; a line that ends in a
    # difference is followed by one that repeats its last point (Y check).
    i = 0
    while True:
        chunk = ys[i:i + per_line]
        tokens = [sqz(chunk[0])] + [dif(chunk[k] - chunk[k - 1]) for k in range(1, len(chunk))]
        lines.append(f"{xs[i]}" + (run_length(tokens) if form == "difdup" else "".join(tokens)))
        if i + len(chunk) >= n:
            if len(chunk) > 1:
                lines.append(f"{xs[n - 1]}" + sqz(ys[n - 1]))  # final Y check
            break
        i += len(chunk) - 1 if len(chunk) > 1 else 1
    return lines


def jcamp_block(title, records, table_label, lines, version="4.24"):
    head = [f"##TITLE={title}"] + ([f"##JCAMP-DX={version}"] if version else [])
    return head + records + [table_label] + lines + ["##END="]


def ir_records(npoints=181, firstx=4000, lastx=400, xfactor=1, yfactor=IR_YFACTOR):
    return ["##DATA TYPE=INFRARED SPECTRUM", "##ORIGIN=PATworks fixtures", "##OWNER=public domain",
            "##XUNITS=1/CM", "##YUNITS=ABSORBANCE", f"##XFACTOR={xfactor}", f"##YFACTOR={yfactor!r}",
            f"##FIRSTX={firstx}", f"##LASTX={lastx}", f"##DELTAX={(lastx - firstx) / (npoints - 1)!r}",
            f"##NPOINTS={npoints}", f"##FIRSTY={IR_INT[0] * yfactor!r}"]


def text(lines):
    return "\r\n".join(lines) + "\r\n"


IR_FORMS = ["affn", "pac", "sqz", "sqzdup", "dif", "difdup"]
for form in IR_FORMS:
    write(f"ir_{form}.jdx", text(jcamp_block("IR reference", ir_records(), "##XYDATA=(X++(Y..Y))", xydata(IR_X, IR_INT, form))))
    ok(f"JCAMP IR, {form.upper()}, descending axis", "jcamp", [f"ir_{form}.jdx"], ["IR reference"], "ir_axis", ["ir_y"], "Wavenumber", "cm^-1",
       extra={"encoding": "AFFN" if form in ("affn", "pac") else "ASDF"})

# Every compressed form of the same spectrum, read together: identical axes,
# identical rows; the titles repeat, so the ids are the file names.
ok("JCAMP IR, six files in six forms stack as six identical rows", "jcamp", [f"ir_{f}.jdx" for f in IR_FORMS],
   [f"ir_{f}.jdx" for f in IR_FORMS], "ir_axis", ["ir_y"] * 6, "Wavenumber", "cm^-1")

# Raman: SQZ with DUP, X in tenths (XFACTOR 0.1), Raman shift, 5.01, LONG DATE.
raman_records = ["##DATA TYPE=RAMAN SPECTRUM", "##LONG DATE=2026/11/15 09:37:12", "##XUNITS=1/CM", "##YUNITS=ARBITRARY UNITS",
                 "##XFACTOR=0.1", "##YFACTOR=1", "##FIRSTX=200", "##LASTX=3200", "##NPOINTS=301"]
write("raman_difdup.jdx", text(jcamp_block("Raman, polystyrene-like", raman_records, "##XYDATA=(X++(Y..Y))",
                                           xydata(RAMAN_X, RAMAN_INT, "difdup", per_line=12), version="5.01")))
ok("JCAMP Raman, DIF/DUP, XFACTOR 0.1, LONG DATE", "jcamp", ["raman_difdup.jdx"], ["Raman, polystyrene-like"], "raman_axis", ["raman_y"],
   "Raman shift", "cm^-1", extra={"timestamp": "2026-11-15T09:37:12.000"})

# UV-Vis AFFN with decimals, exponents, mixed separators, a missing value ("?")
# and $$ comments; ascending nm.
uv_x = list(range(200, 241))
uv_tokens = []
for k, x in enumerate(uv_x):
    v = 0.05 + 1.2 * math.exp(-(((x - 220) / 6) ** 2))
    if k == 17:
        uv_tokens.append("?")
    elif k % 4 == 1:
        uv_tokens.append(f"{v:.6E}")
    elif k % 4 == 2:
        uv_tokens.append(f"{v:.8e}")
    else:
        uv_tokens.append(f"{v:.9f}")
uv_lines = []
for i in range(0, len(uv_x), 8):
    seps = [" ", ", ", "; ", "\t", ","]
    uv_lines.append(str(uv_x[i]) + " " + "".join(t + seps[(i + j) % len(seps)] for j, t in enumerate(uv_tokens[i:i + 8])).rstrip(" ,;\t")
                    + ("  $$ a comment" if i == 8 else ""))
uv_records = ["##DATA TYPE=UV/VIS SPECTRUM", "##XUNITS=NANOMETERS", "##YUNITS=ABSORBANCE", "##XFACTOR=1.0", "##YFACTOR=1.0",
              "##FIRSTX=200", "##LASTX=240", "##NPOINTS=41"]
write("uvvis_affn_decimal.jdx", text(["$$ written by tools/make_io_fixtures.py", ""] + jcamp_block("UV-Vis $$ title comment", uv_records, "##XYDATA=(X++(Y..Y))", uv_lines)))
store("uv_axis", linspace(200.0, 240.0, 41))
store("uv_y", [float("nan") if t == "?" else float(t) for t in uv_tokens])
ok("JCAMP UV-Vis, AFFN decimals, exponents, separators, missing value, comments", "jcamp", ["uvvis_affn_decimal.jdx"], ["UV-Vis"], "uv_axis", ["uv_y"],
   "Wavelength", "nm")

# SQZ whose values all start with 5 or -5: the only letters are E and e,
# which AFFN would take for exponents.
e_int = [5000 + 37 * k if k % 2 else -(5000 + 41 * k) for k in range(20)]
e_records = ["##DATA TYPE=INFRARED SPECTRUM", "##XUNITS=1/CM", "##YUNITS=ABSORBANCE", "##XFACTOR=1", "##YFACTOR=0.0001",
             "##FIRSTX=1000", "##LASTX=1190", "##NPOINTS=20"]
write("sqz_e_only.jdx", text(jcamp_block("only E", e_records, "##XYDATA=(X++(Y..Y))", xydata(list(range(1000, 1200, 10)), e_int, "sqz"))))
store("e_axis", linspace(1000.0, 1190.0, 20))
store("e_y", [v * 0.0001 for v in e_int])
ok("JCAMP SQZ with E and e only (not AFFN exponents)", "jcamp", ["sqz_e_only.jdx"], ["only E"], "e_axis", ["e_y"], "Wavenumber", "cm^-1",
   extra={"encoding": "ASDF"})

# XYPOINTS: an explicit, uneven, descending axis.
pts_x = [2500.0, 2400.5, 2300.25, 2000.0, 1800.0, 1650.75, 1500.0, 1200.0, 1000.5, 800.0]
pts_y = [12, 30, 55, 210, 340, 120, 80, 45, 20, 5]
pts_lines = ["; ".join(f"{x}, {y}" for x, y in zip(pts_x[i:i + 3], pts_y[i:i + 3])) for i in range(0, 10, 3)]
pts_records = ["##DATA TYPE=INFRARED SPECTRUM", "##XUNITS=1/CM", "##YUNITS=TRANSMITTANCE", "##XFACTOR=1", "##YFACTOR=0.001",
               "##FIRSTX=2500", "##LASTX=800", "##NPOINTS=10"]
write("ir_xypoints.jdx", text(jcamp_block("XY points", pts_records, "##XYPOINTS=(XY..XY)", pts_lines, version="5.01")))
store("pts_axis", pts_x)
store("pts_y", [v * 0.001 for v in pts_y])
ok("JCAMP XYPOINTS, uneven descending axis, YFACTOR", "jcamp", ["ir_xypoints.jdx"], ["XY points"], "pts_axis", ["pts_y"], "Wavenumber", "cm^-1")


# LINK compound file: three NIR samples in three forms (and a peak table in a variant).
def nir_records(s):
    return ["##DATA TYPE=NEAR INFRARED SPECTRUM", f"##LONG DATE=2026/12/0{s + 1} 10:00:00", "##XUNITS=NANOMETERS", "##YUNITS=ABSORBANCE",
            "##XFACTOR=1", f"##YFACTOR={NIR_YFACTOR!r}", "##FIRSTX=1100", "##LASTX=2500", "##NPOINTS=351"]


nir_forms = ["affn", "sqzdup", "difdup"]
nir_blocks = [jcamp_block(f"sample {'ABC'[s]}", [f"##BLOCK_ID={s + 1}"] + nir_records(s), "##XYDATA=(X++(Y..Y))",
                          xydata(NIR_X, NIR_INT[s], nir_forms[s], per_line=15), version=None) for s in range(3)]
peak_block = ["##TITLE=peaks", "##DATA TYPE=NEAR INFRARED PEAK TABLE", "##BLOCK_ID=4", "##XUNITS=NANOMETERS", "##YUNITS=ABSORBANCE",
              "##PEAK TABLE=(XY..XY)", "1450, 0.81; 1940, 0.95", "2300, 0.41", "##END="]
link_head = ["##TITLE=NIR series", "##JCAMP-DX=5.01", "##DATA TYPE=LINK", "##BLOCKS=3"]
write("nir_link.jdx", text(link_head + sum(nir_blocks, []) + ["##END="]))
ok("JCAMP LINK file: three blocks, three forms, titles as ids", "jcamp", ["nir_link.jdx"], ["sample A", "sample B", "sample C"], "nir_axis",
   ["nir_y0", "nir_y1", "nir_y2"], "Wavelength", "nm")
write("nir_link_peaks.jdx", text(["##TITLE=NIR series with peaks", "##JCAMP-DX=5.01", "##DATA TYPE=LINK", "##BLOCKS=4"]
                                 + nir_blocks[0] + peak_block + nir_blocks[1] + ["##END="]))
bad("JCAMP LINK file with a peak table is refused by default", "jcamp", ["nir_link_peaks.jdx"], "JCAMP_PEAK_TABLE")
ok("JCAMP LINK file with a peak table, peakTables skip", "jcamp", ["nir_link_peaks.jdx"], ["sample A", "sample B"], "nir_axis", ["nir_y0", "nir_y1"],
   "Wavelength", "nm", options={"peakTables": "skip"})
write("peaks_only.jdx", text(["##TITLE=peaks", "##JCAMP-DX=5.01"] + peak_block[1:]))
bad("JCAMP peak table alone", "jcamp", ["peaks_only.jdx"], "JCAMP_PEAK_TABLE")
bad("JCAMP peak table alone, skipped: no data", "jcamp", ["peaks_only.jdx"], "JCAMP_NO_DATA", options={"peakTables": "skip"})
bad("JCAMP files on different axes are refused", "jcamp", ["ir_affn.jdx", "nir_link.jdx"], "AXIS_MISMATCH")

# Malformed files: each must give its error, never a number.
IR10 = IR_INT[50:60]  # 3000 to 2820 cm^-1, over a band
IR10_X = IR_X[50:60]


def small(records_override=None, lines=None, version="4.24", label="##XYDATA=(X++(Y..Y))"):
    rec = {"DATA TYPE": "INFRARED SPECTRUM", "XUNITS": "1/CM", "YUNITS": "ABSORBANCE", "XFACTOR": "1", "YFACTOR": "1",
           "FIRSTX": "3000", "LASTX": "2820", "NPOINTS": "10"}
    rec.update(records_override or {})
    records = [f"##{k}={v}" for k, v in rec.items() if v is not None]
    return text(jcamp_block("bad", records, label, lines if lines is not None else xydata(IR10_X, IR10, "difdup", per_line=4), version=version))


store("small_axis", linspace(3000.0, 2820.0, 10))
store("small_y", [float(v) for v in IR10])
write("small_difdup.jdx", small())
ok("JCAMP small DIF/DUP file (the base of the malformed ones)", "jcamp", ["small_difdup.jdx"], ["bad"], "small_axis", ["small_y"], "Wavenumber", "cm^-1")
good_lines = xydata(IR10_X, IR10, "difdup", per_line=4)
malformed = {
    "bad_no_title.jdx": ("4000 1 2 3\r\n3980 4 5 6\r\n", "JCAMP_FORMAT"),
    "bad_truncated.jdx": (small()[: small().index("##END=")], "JCAMP_FORMAT"),
    "bad_cut_mid_line.jdx": (small()[: small().index(good_lines[1]) + 5], "JCAMP_FORMAT"),
    "bad_label_without_equals.jdx": (small().replace("##YUNITS=ABSORBANCE", "##YUNITS ABSORBANCE"), "JCAMP_FORMAT"),
    "bad_junk.jdx": (small(lines=[good_lines[0] + "x"] + good_lines[1:]), "JCAMP_FORMAT"),
    "bad_npoints.jdx": (small({"NPOINTS": "11", "LASTX": "2800"}), "JCAMP_NPOINTS"),
    "bad_npoints_text.jdx": (small({"NPOINTS": "ten"}), "JCAMP_HEADER"),
    "bad_no_npoints.jdx": (small({"NPOINTS": None}), "JCAMP_HEADER"),
    "bad_firstx.jdx": (small({"FIRSTX": "3100", "LASTX": "2920"}), "JCAMP_FIRSTX"),
    "bad_lastx.jdx": (small({"LASTX": "2000"}), "JCAMP_LASTX"),
    "bad_xcheck.jdx": (small(lines=[good_lines[0], "2920" + good_lines[1][4:]] + good_lines[2:]), "JCAMP_XCHECK"),
    "bad_ycheck.jdx": (small(lines=[good_lines[0], good_lines[1][:4] + sqz(IR10[3] + 1) + good_lines[1][4 + len(sqz(IR10[3])):]] + good_lines[2:]), "JCAMP_YCHECK"),
    "bad_dif_at_line_start.jdx": (small(lines=[good_lines[0], good_lines[1][:4] + "J5"]), "JCAMP_COMPRESSION"),
    "bad_dup_after_dup.jdx": (small(lines=["3000" + sqz(5) + "%TU"]), "JCAMP_COMPRESSION"),
    "bad_dup_at_line_start.jdx": (small(lines=["3000S3"]), "JCAMP_COMPRESSION"),
    "bad_dup_huge.jdx": (small(lines=["3000" + sqz(5) + "%Z99999999999999"]), "JCAMP_NPOINTS"),
    "bad_xfactor_zero.jdx": (small({"XFACTOR": "0"}), "JCAMP_HEADER"),
    "bad_version.jdx": (small(version="3.0"), "JCAMP_VERSION"),
    "bad_no_version.jdx": (small(version=None), "JCAMP_HEADER"),
    "bad_xydata_form.jdx": (small(label="##XYDATA=(X++(R..R))"), "JCAMP_UNSUPPORTED"),
    "bad_ntuples.jdx": (text(["##TITLE=nmr", "##JCAMP-DX=5.01", "##DATA TYPE=NMR SPECTRUM", "##NTUPLES=NMR SPECTRUM",
                              "##VAR_NAME=MASS, INTENSITY", "##END NTUPLES=NMR SPECTRUM", "##END="]), "JCAMP_UNSUPPORTED"),
    "bad_extra_end.jdx": (small() + "##END=\r\n", "JCAMP_FORMAT"),
    "bad_two_tables.jdx": (small().replace("##END=", "##XYPOINTS=(XY..XY)\r\n4000, 1\r\n##END="), "JCAMP_FORMAT"),
    "bad_link_axes.jdx": (text(link_head + nir_blocks[0] + jcamp_block("other axis", ir_records()[0:1] + ir_records()[3:], "##XYDATA=(X++(Y..Y))",
                                                                         xydata(IR_X, IR_INT, "sqz"), version=None) + ["##END="]), "AXIS_MISMATCH"),
    "bad_xypoints_odd.jdx": (small(label="##XYPOINTS=(XY..XY)", lines=["3000, 1; 2980, 2; 2960"], records_override={"NPOINTS": None}), "JCAMP_FORMAT"),
}
for name, (content, code) in malformed.items():
    write(name, content)
    bad(f"JCAMP malformed: {name}", "jcamp", [name], code)
(OUT / "bad_utf16.jdx").write_bytes(small().encode("utf-16"))

# An axis with an inexact step: MATLAB's linspace differs from NumPy's (and
# from a last point that is not set exactly) at some points; the readers
# must give MATLAB's, as PATworks does.
FX, LX = 3999.64, 399.19
for NX in range(120, 400):
    lin = linspace(FX, LX, NX)
    numpy_form = [float(v) for v in np.linspace(FX, LX, NX)]
    loose_end = FX + ((NX - 1) * (LX - FX)) / (NX - 1)
    if sum(a != b for a, b in zip(lin, numpy_form)) >= 5 and loose_end != LX:
        break
else:
    raise SystemExit("no inexact axis found")
INEXACT_Y = [(k * 37) % 101 - 50 for k in range(NX)]
store("inexact_axis", lin)
store("inexact_y", [float(v) for v in INEXACT_Y])
inexact_records = ["##DATA TYPE=INFRARED SPECTRUM", "##XUNITS=1/CM", "##YUNITS=ABSORBANCE", "##XFACTOR=0.01", "##YFACTOR=1",
                   f"##FIRSTX={FX}", f"##LASTX={LX}", f"##NPOINTS={NX}"]
write("inexact_axis.jdx", text(jcamp_block("inexact step", inexact_records, "##XYDATA=(X++(Y..Y))",
                                           xydata([round(x * 100) for x in lin], INEXACT_Y, "difdup", per_line=12))))
ok(f"JCAMP inexact step ({FX} to {LX}, {NX} points): MATLAB's linspace, exact ends", "jcamp", ["inexact_axis.jdx"], ["inexact step"],
   "inexact_axis", ["inexact_y"], "Wavenumber", "cm^-1")

# Same length, other axis; same numbers, other unit: both refused when stacked.
write("small_shifted.jdx", small({"FIRSTX": "3002", "LASTX": "2822"}, lines=xydata([x + 2 for x in IR10_X], IR10, "difdup", per_line=4)))
bad("JCAMP two files of the same length on shifted axes are refused", "jcamp", ["small_difdup.jdx", "small_shifted.jdx"], "AXIS_MISMATCH")
write("small_nm.jdx", small({"XUNITS": "NANOMETERS"}))
bad("JCAMP two files on the same numbers in other units are refused", "jcamp", ["small_difdup.jdx", "small_nm.jdx"], "AXIS_MISMATCH")
ok("JCAMP the same file twice stacks (titles repeat: ids from the file names)", "jcamp", ["small_difdup.jdx", "small_difdup_copy.jdx"],
   ["small_difdup.jdx", "small_difdup_copy.jdx"], "small_axis", ["small_y", "small_y"], "Wavenumber", "cm^-1")
write("small_difdup_copy.jdx", small())

# Header records: strict numbers; the first of a repeated label counts.
write("bad_npoints_comma.jdx", small({"NPOINTS": "1,000"}))
bad("JCAMP ##NPOINTS=1,000 is not a number (no thousands separators)", "jcamp", ["bad_npoints_comma.jdx"], "JCAMP_HEADER")
write("repeated_label.jdx", small().replace("##YFACTOR=1\r\n", "##YFACTOR=0.001\r\n##YFACTOR=1000\r\n"))
store("small_y_milli", [v * 0.001 for v in IR10])
ok("JCAMP a repeated ##YFACTOR=: the first counts", "jcamp", ["repeated_label.jdx"], ["bad"], "small_axis", ["small_y_milli"], "Wavenumber", "cm^-1")

# XYPOINTS whose ends do not match ##FIRSTX= / ##LASTX=; a one-point spectrum.
write("bad_xypoints_firstx.jdx", small({"FIRSTX": "3050", "LASTX": "2960", "NPOINTS": "3"}, label="##XYPOINTS=(XY..XY)", lines=["3000, 1; 2980, 2; 2960, 3"]))
bad("JCAMP XYPOINTS first X is not ##FIRSTX=", "jcamp", ["bad_xypoints_firstx.jdx"], "JCAMP_FIRSTX")
write("bad_xypoints_lastx.jdx", small({"FIRSTX": "3000", "LASTX": "2900", "NPOINTS": "3"}, label="##XYPOINTS=(XY..XY)", lines=["3000, 1; 2980, 2; 2960, 3"]))
bad("JCAMP XYPOINTS last X is not ##LASTX=", "jcamp", ["bad_xypoints_lastx.jdx"], "JCAMP_LASTX")
write("bad_one_point.jdx", small({"FIRSTX": "3000", "LASTX": "3000", "NPOINTS": "1"}, lines=["3000 5"]))
bad("JCAMP a one-point spectrum is not a dataset axis", "jcamp", ["bad_one_point.jdx"], "NO_AXIS")

# Dates: 31 February gives no timestamp; titles: blanks collapse, continuation lines join.
write("feb31.jdx", small().replace("##XUNITS=1/CM", "##LONG DATE=2026/02/31 10:00:00\r\n##XUNITS=1/CM"))
ok("JCAMP ##LONG DATE=2026/02/31: no timestamp", "jcamp", ["feb31.jdx"], ["bad"], "small_axis", ["small_y"], "Wavenumber", "cm^-1", extra={"timestamp": None})
write("title_spaces.jdx", small().replace("##TITLE=bad", "##TITLE=two   spaces\t and\r\n   a second line"))
ok("JCAMP a title's blanks and continuation lines collapse into one id", "jcamp", ["title_spaces.jdx"], ["two spaces and a second line"], "small_axis",
   ["small_y"], "Wavenumber", "cm^-1")

# Characters beyond ASCII: bytes are ISO-8859-1 (byte = code point, as
# PATworks' char(bytes)), the same as the Latin-1 text; a UTF-8 byte-order
# mark is dropped, and what follows it is UTF-8 when it is valid UTF-8.
latin = small().replace("##TITLE=bad", "##TITLE=Probe 1\x96A \x80 \xb5m").replace("##XUNITS=1/CM", "##XUNITS=\x80x")
write("latin1.jdx", latin, "latin-1")
ok("JCAMP bytes 0x80-0xFF are ISO-8859-1 characters (title and unit)", "jcamp", ["latin1.jdx"], ["Probe 1\x96A \x80 \xb5m"], "small_axis", ["small_y"], "X", "\x80x")
write("utf8_bom.jdx", b"\xef\xbb\xbf" + small().replace("##TITLE=bad", "##TITLE=\u00b5-probe \u2013 1").encode("utf-8"))
ok("JCAMP bytes with a UTF-8 byte-order mark are UTF-8", "jcamp", ["utf8_bom.jdx"], ["\u00b5-probe \u2013 1"], "small_axis", ["small_y"],
   "Wavenumber", "cm^-1", given="bytes")
# Error order: a table with more values than ##NPOINTS= is still read to its
# end, so a later bad character or Y check is reported, as PATworks does
# (it checks the whole table before the count); a DUP run past the count is
# applied at once.
over = {"FIRSTX": "1", "LASTX": "3", "NPOINTS": "3"}
write("bad_overflow_then_junk.jdx", small(over, lines=["1 1 2 3 4", "5 1 x"]))
bad("JCAMP more values than ##NPOINTS=, then a bad character: the character", "jcamp", ["bad_overflow_then_junk.jdx"], "JCAMP_FORMAT")
write("bad_overflow_then_ycheck.jdx", small({"FIRSTX": "1", "LASTX": "2", "NPOINTS": "2"}, lines=["1 A J J", "3 D"]))
bad("JCAMP more values than ##NPOINTS=, then a failed Y check: the Y check", "jcamp", ["bad_overflow_then_ycheck.jdx"], "JCAMP_YCHECK")
write("bad_dup_huge_then_ycheck.jdx", small({"FIRSTX": "1", "LASTX": "2", "NPOINTS": "2"}, lines=["1A%Z99999999999999", "9B"]))
bad("JCAMP a DUP run of 10^14 past ##NPOINTS=, then a failed Y check: the Y check", "jcamp", ["bad_dup_huge_then_ycheck.jdx"], "JCAMP_YCHECK")
# A nonzero DIF run past ##NPOINTS= (1, then +1 x 5 = 6): the Y check holds
# (only the count fails) when it repeats 6, and fails for 7.
write("bad_dif_run_then_count.jdx", small({"FIRSTX": "1", "LASTX": "2", "NPOINTS": "2"}, lines=["1 A J W", "6 F"]))
bad("JCAMP a DIF run past ##NPOINTS= ending at the Y check value: the count", "jcamp", ["bad_dif_run_then_count.jdx"], "JCAMP_NPOINTS")
write("bad_dif_run_then_ycheck.jdx", small({"FIRSTX": "1", "LASTX": "2", "NPOINTS": "2"}, lines=["1 A J W", "6 G"]))
bad("JCAMP a DIF run past ##NPOINTS= not ending at the Y check value: the Y check", "jcamp", ["bad_dif_run_then_ycheck.jdx"], "JCAMP_YCHECK")
# 1000 x 0.1 summed one by one is 99.9999999999986 (PATworks' cumsum), and
# the check value 99.9999998999996 is within 1e-9 of it: only the count fails.
write("bad_dif_rounding_then_count.jdx", small({"FIRSTX": "1", "LASTX": "2", "NPOINTS": "2"}, lines=["1 @ %.1 S000", "2 I9.9999998999996"]))
bad("JCAMP a DIF run past ##NPOINTS= checked with PATworks' rounding: the count", "jcamp", ["bad_dif_rounding_then_count.jdx"], "JCAMP_NPOINTS")

# A LINK file whose blocks have the same length on shifted axes, or the same
# numbers in other units; a "?" carried through a DIF Y check; line breaks
# CR only and LF only; a ##LONG DATE= at second 60.
def mini(title, first, last, units="1/CM"):
    return jcamp_block(title, ["##DATA TYPE=INFRARED SPECTRUM", f"##XUNITS={units}", "##YUNITS=ABSORBANCE", f"##FIRSTX={first}",
                               f"##LASTX={last}", "##NPOINTS=3"], "##XYDATA=(X++(Y..Y))", [f"{first} 1 2 3"], version=None)


write("bad_link_shifted.jdx", text(link_head + mini("a", 1, 3) + mini("b", 2, 4) + ["##END="]))
bad("JCAMP LINK blocks of the same length on shifted axes are refused", "jcamp", ["bad_link_shifted.jdx"], "AXIS_MISMATCH")
write("bad_link_units.jdx", text(link_head + mini("a", 1, 3) + mini("b", 1, 3, "NANOMETERS") + ["##END="]))
bad("JCAMP LINK blocks on the same numbers in other units are refused", "jcamp", ["bad_link_units.jdx"], "AXIS_MISMATCH")
write("nan_ycheck.jdx", small({"FIRSTX": "1", "LASTX": "4", "NPOINTS": "4"}, lines=["1A?J1", "3?J"]))
store("axis_1_4", linspace(1.0, 4.0, 4))
store("nan_y", [1.0, float("nan"), float("nan"), float("nan")])
ok("JCAMP a missing value (?) through DIF and its Y check", "jcamp", ["nan_ycheck.jdx"], ["bad"], "axis_1_4", ["nan_y"], "Wavenumber", "cm^-1")
write("small_cr.jdx", small().replace("\r\n", "\r"))
write("small_lf.jdx", small().replace("\r\n", "\n"))
ok("JCAMP line breaks CR only", "jcamp", ["small_cr.jdx"], ["bad"], "small_axis", ["small_y"], "Wavenumber", "cm^-1")
ok("JCAMP line breaks LF only", "jcamp", ["small_lf.jdx"], ["bad"], "small_axis", ["small_y"], "Wavenumber", "cm^-1")
write("second60.jdx", small().replace("##XUNITS=1/CM", "##LONG DATE=2026/11/15 09:37:60\r\n##XUNITS=1/CM"))
ok("JCAMP ##LONG DATE= at second 60 rolls over to the next minute", "jcamp", ["second60.jdx"], ["bad"], "small_axis", ["small_y"], "Wavenumber",
   "cm^-1", extra={"timestamp": iso_ms(epoch_ms(2026, 11, 15, 9, 38, 0))})

write("bom_latin1.jdx", b"\xef\xbb\xbf" + small().replace("##TITLE=bad", "##TITLE=\xb5-probe").encode("latin-1"))
ok("JCAMP a byte-order mark before bytes that are not UTF-8: dropped, the rest ISO-8859-1", "jcamp", ["bom_latin1.jdx"], ["\xb5-probe"], "small_axis",
   ["small_y"], "Wavenumber", "cm^-1", given="bytes")
bad("JCAMP malformed: bad_utf16.jdx (UTF-16)", "jcamp", ["bad_utf16.jdx"], "ENCODING")

# --------------------------------------------------------------- SPC

TSPREC, TCGRAM, TMULTI, TRANDM, TORDRD, TALABS, TXYXYS, TXVALS = 1, 2, 4, 8, 16, 32, 64, 128
MAIN = struct.Struct("<BBBbIddIBBBBI9s9sH32s130s30sIIBBHf48sfIfB187s")
SUB = struct.Struct("<BbHfffIIf4s")
assert MAIN.size == 512 and SUB.size == 32


def packed(year, month, day, hour, minute):
    return (year << 20) | (month << 16) | (day << 11) | (hour << 6) | minute


def y_bytes(values, exponent, small16):
    if exponent == -128:
        return np.asarray(values, dtype="<f4").tobytes()
    return np.asarray(values, dtype="<i2" if small16 else "<i4").tobytes()


def y_expected(values, exponent, small16):
    if exponent == -128:
        return [float(v) for v in np.asarray(values, dtype=np.float32)]
    return [int(v) * 2.0 ** (exponent - (16 if small16 else 32)) for v in values]


def spc(rows, *, flags=0, exponent=-128, first=0.0, last=0.0, xs=None, per_x=None, subexps=None, xtype=1, ytype=2, ztype=0,
        zs=None, date=(2026, 11, 15, 9, 37), comment=b"PATworks fixture", log=None, version=0x4B, npts=None, nsub=None,
        directory=False, sub_npts=None):
    n = len(rows)
    p = len(rows[0])
    subexps = subexps or [exponent] * n
    zs = zs or [0.0] * n
    body = b""
    if xs is not None and per_x is None:
        body += np.asarray(xs, dtype="<f4").tobytes()
    positions = []
    for k, row in enumerate(rows):
        positions.append(512 + len(body))
        count = len(row) if per_x is not None else 0
        if sub_npts is not None:
            count = sub_npts[k]
        sub = SUB.pack(0, subexps[k], k, zs[k], zs[k + 1] if k + 1 < n else 0.0, 0.0, count, 16 + k, 0.0, b"")
        body += sub
        if per_x is not None:
            body += np.asarray(per_x[k], dtype="<f4").tobytes()
        body += y_bytes(row, subexps[k] if flags & TMULTI else exponent, bool(flags & TSPREC))
    log_offset = 0
    if log is not None:
        log_offset = 512 + len(body)
        textb = log.encode("latin-1") + b"\x00"
        body += struct.pack("<IIIII44s", 64 + len(textb), 64 + len(textb), 64, 0, 0, b"") + textb
    if directory:
        dir_offset = 512 + len(body)
        for k, pos in enumerate(positions):
            size = 32 + 4 * len(rows[k]) * 2
            body += struct.pack("<iif", pos, size, zs[k])
        npts = dir_offset if npts is None else npts
    header = MAIN.pack(flags, version, 0x0F, exponent, p if npts is None else npts, first, last, n if nsub is None else nsub,
                       xtype, ytype, ztype, 0, packed(*date), b"4 cm-1", b"FIXTURE", 0, b"", comment, b"", log_offset, 0,
                       0, 0, 0, 0.0, b"", 0.0, 0, 0.0, 0, b"")
    return header + body


def nir_float(s):
    return [1e-4 * v for v in NIR_INT[s]]


# Single float32 spectrum, even ascending axis in nm.
write("nir_float.spc", spc([nir_float(0)], first=1100.0, last=2500.0, xtype=3, comment=b"NIR sample A"))
store("spc_nir0", y_expected(nir_float(0), -128, False))
ok("SPC single float32, even axis, nm", "spc", ["nir_float.spc"], ["nir_float.spc"], "nir_axis", ["spc_nir0"], "Wavelength", "nm",
   extra={"date": "2026-11-15T09:37:00.000", "comment": "NIR sample A"})
write("nir_float_b.spc", spc([nir_float(1)], first=1100.0, last=2500.0, xtype=3))
store("spc_nir1", y_expected(nir_float(1), -128, False))
ok("SPC two single files on one axis stack, ids from file names", "spc", ["nir_float.spc", "nir_float_b.spc"], ["nir_float.spc", "nir_float_b.spc"],
   "nir_axis", ["spc_nir0", "spc_nir1"], "Wavelength", "nm")

# Single int32 file, descending wavenumbers; the subfile exponent (0) must be
# ignored in favour of the main one (15).
ir_i32 = [v + 10000 for v in IR_INT]
data = bytearray(spc([ir_i32], flags=0, exponent=15, first=4000.0, last=400.0, xtype=1))
data[512 + 1] = 0  # subfile exponent
write("ir_int32.spc", bytes(data))
store("spc_ir_i32", y_expected(ir_i32, 15, False))
ok("SPC single int32 scaled by 2^(15-32), descending wavenumbers", "spc", ["ir_int32.spc"], ["ir_int32.spc"], "ir_axis", ["spc_ir_i32"], "Wavenumber", "cm^-1")
bad("SPC files on different axes are refused", "spc", ["nir_float.spc", "ir_int32.spc"], "AXIS_MISMATCH")

# Single int16 (TSPREC), Raman shift.
raman16 = [v - 4000 for v in RAMAN_INT]
write("raman_int16.spc", spc([raman16], flags=TSPREC, exponent=3, first=200.0, last=3200.0, xtype=13, ytype=4))
store("spc_raman16", y_expected(raman16, 3, True))
ok("SPC single int16 (TSPREC) scaled by 2^(3-16), Raman shift", "spc", ["raman_int16.spc"], ["raman_int16.spc"], "raman_axis", ["spc_raman16"],
   "Raman shift", "cm^-1")

# Single file with an explicit, uneven X array (TXVALS).
uv_xs = [200.0 + 0.5 * k + 0.01 * k * k for k in range(40)]
uv_ys = [0.05 + math.exp(-(((x - 230) / 8) ** 2)) for x in uv_xs]
write("uv_txvals.spc", spc([uv_ys], flags=TXVALS, xs=uv_xs, xtype=3))
store("spc_uv_axis", [float(v) for v in np.asarray(uv_xs, dtype=np.float32)])
store("spc_uv", y_expected(uv_ys, -128, False))
ok("SPC single with explicit uneven X (TXVALS)", "spc", ["uv_txvals.spc"], ["uv_txvals.spc"], "spc_uv_axis", ["spc_uv"], "Wavelength", "nm")

# Multifile, float32, even descending axis, Z in seconds: timestamps.
ir_rows = [[(v + 500 * s) * 1e-5 for v in IR_INT] for s in range(4)]
write("ir_multi.spc", spc(ir_rows, flags=TMULTI, first=4000.0, last=400.0, zs=[0.0, 30.0, 60.0, 90.0], ztype=4))
for s in range(4):
    store(f"spc_ir_multi{s}", y_expected(ir_rows[s], -128, False))
ok("SPC multifile (TMULTI) float32, descending axis, Z in seconds", "spc", ["ir_multi.spc"], [f"ir_multi.spc#{s + 1}" for s in range(4)], "ir_axis",
   [f"spc_ir_multi{s}" for s in range(4)], "Wavenumber", "cm^-1",
   extra={"timestamps": ["2026-11-15T09:37:00.000", "2026-11-15T09:37:30.000", "2026-11-15T09:38:00.000", "2026-11-15T09:38:30.000"]})

# Multifile with a per-subfile exponent, one subfile in float32 (-128).
mixed = [[2 ** 30, -2 ** 30, 0, 2 ** 29, 123456789], [1.5, -0.25, 0.0, 4.0, 1e-3], [2 ** 28, 0, -2 ** 29, 2 ** 30, -1]]
raw = mixed
data = spc([[0] * 5] * 3, flags=TMULTI, exponent=0, first=1.0, last=5.0, xtype=0, subexps=[0, -128, 20])
data = bytearray(data)
pos = 512
for k, row in enumerate(raw):
    pos += 32
    data[pos:pos + 20] = y_bytes(row, [0, -128, 20][k], False)
    pos += 20
write("multi_exponents.spc", bytes(data))
for k in range(3):
    store(f"spc_mixed{k}", y_expected(raw[k], [0, -128, 20][k], False))
store("axis_1_5", linspace(1.0, 5.0, 5))
ok("SPC multifile: each subfile's own exponent, int32 and float32 mixed", "spc", ["multi_exponents.spc"],
   [f"multi_exponents.spc#{k + 1}" for k in range(3)], "axis_1_5", [f"spc_mixed{k}" for k in range(3)], "Coordinate", "")

# Multifile int16 with per-subfile exponents.
r16 = [[16384, -8192, 2048, 0, -1], [1, 2, 3, 4, 32767]]
write("multi_int16.spc", spc(r16, flags=TMULTI | TSPREC, exponent=-128, subexps=[8, 1], first=1.0, last=5.0, xtype=22))
for k in range(2):
    store(f"spc_i16_{k}", y_expected(r16[k], [8, 1][k], True))
ok("SPC multifile int16 with per-subfile exponents", "spc", ["multi_int16.spc"], ["multi_int16.spc#1", "multi_int16.spc#2"], "axis_1_5",
   ["spc_i16_0", "spc_i16_1"], "Point", "index")

# Multifile sharing one explicit X array (TMULTI | TXVALS).
write("multi_txvals.spc", spc([uv_ys, [2 * v for v in uv_ys]], flags=TMULTI | TXVALS, xs=uv_xs, xtype=3))
store("spc_uv2", y_expected([2 * v for v in uv_ys], -128, False))
ok("SPC multifile with one shared X array (TXVALS)", "spc", ["multi_txvals.spc"], ["multi_txvals.spc#1", "multi_txvals.spc#2"], "spc_uv_axis",
   ["spc_uv", "spc_uv2"], "Wavelength", "nm")

# Multifile with an X array per subfile (TXYXYS) and a subfile directory;
# identical arrays are accepted, different ones refused.
desc_xs = [3000.0 - 37.5 * k for k in range(24)]
xy_rows = [[math.sin(0.3 * k + s) for k in range(24)] for s in range(3)]
write("xyxys.spc", spc(xy_rows, flags=TMULTI | TXVALS | TXYXYS, per_x=[desc_xs] * 3, directory=True, xtype=1))
store("spc_xy_axis", [float(v) for v in np.asarray(desc_xs, dtype=np.float32)])
for s in range(3):
    store(f"spc_xy{s}", y_expected(xy_rows[s], -128, False))
ok("SPC multifile with identical per-subfile X arrays (TXYXYS) and a directory", "spc", ["xyxys.spc"], [f"xyxys.spc#{s + 1}" for s in range(3)],
   "spc_xy_axis", [f"spc_xy{s}" for s in range(3)], "Wavenumber", "cm^-1")
shifted = [desc_xs, desc_xs, [x - 1 for x in desc_xs]]
write("bad_xyxys_mismatch.spc", spc(xy_rows, flags=TMULTI | TXVALS | TXYXYS, per_x=shifted, directory=True))
bad("SPC TXYXYS subfiles on different axes are refused", "spc", ["bad_xyxys_mismatch.spc"], "AXIS_MISMATCH")

# A log block after the data.
write("nir_log.spc", spc([nir_float(2)], first=1100.0, last=2500.0, xtype=3, log="operator=fixture\r\nscans=32\r\n"))
store("spc_nir2", y_expected(nir_float(2), -128, False))
ok("SPC with a log block", "spc", ["nir_log.spc"], ["nir_log.spc"], "nir_axis", ["spc_nir2"], "Wavelength", "nm",
   extra={"logText": "operator=fixture\r\nscans=32"})

# An inexact even axis (MATLAB's linspace from FFIRST to FLAST); a shifted
# axis of the same length; dates of years 1-99 and 31 February; Z offsets
# beyond what a Date holds, and in fractions of minutes.
inexact_rows = [[float(v) for v in INEXACT_Y]]
write("inexact_axis.spc", spc(inexact_rows, first=FX, last=LX, xtype=1))
store("spc_inexact_y", y_expected(inexact_rows[0], -128, False))
ok(f"SPC inexact even axis ({FX} to {LX}, {NX} points): MATLAB's linspace", "spc", ["inexact_axis.spc"], ["inexact_axis.spc"], "inexact_axis",
   ["spc_inexact_y"], "Wavenumber", "cm^-1")
write("nir_float_shifted.spc", spc([nir_float(1)], first=1102.0, last=2502.0, xtype=3))
bad("SPC two files of the same length on shifted axes are refused", "spc", ["nir_float.spc", "nir_float_shifted.spc"], "AXIS_MISMATCH")
write("nir_float_um.spc", spc([nir_float(1)], first=1100.0, last=2500.0, xtype=2))
bad("SPC two files on the same numbers in other units are refused", "spc", ["nir_float.spc", "nir_float_um.spc"], "AXIS_MISMATCH")
write("year50.spc", spc([[1.0, 2.0, 3.0]], first=1.0, last=3.0, date=(50, 1, 2, 0, 0)))
store("axis_1_3", linspace(1.0, 3.0, 3))
store("one_two_three", [1.0, 2.0, 3.0])
ok("SPC a date in the year 50 is the year 50", "spc", ["year50.spc"], ["year50.spc"], "axis_1_3", ["one_two_three"], "Wavenumber", "cm^-1",
   extra={"date": iso_ms(epoch_ms(50, 1, 2))})
write("feb31.spc", spc([[1.0, 2.0, 3.0]], first=1.0, last=3.0, date=(2026, 2, 31, 10, 0)))
ok("SPC a date of 31 February is no date", "spc", ["feb31.spc"], ["feb31.spc"], "axis_1_3", ["one_two_three"], "Wavenumber", "cm^-1", extra={"date": None})
huge_z = [0.0, 1e13]
write("huge_z.spc", spc([[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]], flags=TMULTI, first=1.0, last=3.0, zs=huge_z, ztype=4))
store("four_five_six", [4.0, 5.0, 6.0])
z32 = [float(np.float32(z)) for z in huge_z]
ok("SPC a Z offset beyond any date: no timestamp, the offset kept", "spc", ["huge_z.spc"], ["huge_z.spc#1", "huge_z.spc#2"], "axis_1_3",
   ["one_two_three", "four_five_six"], "Wavenumber", "cm^-1",
   extra={"timestamps": [iso_ms(epoch_ms(2026, 11, 15, 9, 37)), None], "zOffsets": z32})
z_min = [0.7, 0.75, 0.0001]
write("z_minutes.spc", spc([[1.0, 2.0, 3.0]] * 3, flags=TMULTI, first=1.0, last=3.0, zs=z_min, ztype=5))
offsets = [float(np.float32(z)) * 60 for z in z_min]
ok("SPC Z in fractions of minutes: timestamps to the millisecond, as the offsets", "spc", ["z_minutes.spc"], [f"z_minutes.spc#{k}" for k in (1, 2, 3)],
   "axis_1_3", ["one_two_three"] * 3, "Wavenumber", "cm^-1",
   extra={"timestamps": [iso_ms(epoch_ms(2026, 11, 15, 9, 37) + o * 1000) for o in offsets], "zOffsets": offsets})

# Axes that take linspace's overflow branches: (last-first)*(n-2) overflows;
# last-first itself overflows.
for name, first, last, n in [("linspace_overflow.spc", 0.0, 1e308, 4), ("linspace_overflow_span.spc", -1e308, 1e308, 5)]:
    write(name, spc([[float(k + 1) for k in range(n)]], first=first, last=last, xtype=0))
    store(name, linspace(first, last, n))
    store(name + "_y", [float(k + 1) for k in range(n)])
    ok(f"SPC even axis from {first} to {last}: MATLAB linspace's overflow branch", "spc", [name], [name], name, [name + "_y"], "Coordinate", "")

# Z offsets that put the time beyond year 9999 or before year 0: the
# expanded ISO year.
far_z = [0.0, 4e11, -1e11]
write("far_z.spc", spc([[1.0, 2.0, 3.0]] * 3, flags=TMULTI, first=1.0, last=3.0, zs=far_z, ztype=4))
far32 = [float(np.float32(z)) for z in far_z]
ok("SPC timestamps beyond year 9999 and before year 0: ISO expanded years", "spc", ["far_z.spc"], [f"far_z.spc#{k}" for k in (1, 2, 3)], "axis_1_3",
   ["one_two_three"] * 3, "Wavenumber", "cm^-1",
   extra={"timestamps": [iso_ms(epoch_ms(2026, 11, 15, 9, 37) + z * 1000) for z in far32], "zOffsets": far32})

# Malformed SPC files.
good = spc([nir_float(0)], first=1100.0, last=2500.0, xtype=3)
spc_bad = {
    "bad_old_format.spc": (bytes([0, 0x4D]) + good[2:], "SPC_VERSION"),
    "bad_big_endian.spc": (bytes([0, 0x4C]) + good[2:], "SPC_VERSION"),
    "bad_not_spc.spc": (small().encode("ascii") * 4, "SPC_VERSION"),
    "bad_short_header.spc": (good[:100], "TRUNCATED"),
    "bad_truncated_data.spc": (good[:-1], "TRUNCATED"),
    "bad_huge_npts.spc": (good[:4] + struct.pack("<I", 2 ** 31) + good[8:], "TRUNCATED"),
    "bad_huge_nsub.spc": (spc([[1.0, 2.0]], flags=TMULTI, first=1.0, last=2.0, nsub=2 ** 32 - 1), "TRUNCATED"),
    "bad_no_subfiles.spc": (spc([[1.0, 2.0]], first=1.0, last=2.0, nsub=0), "SPC_HEADER"),
    "bad_two_without_multi.spc": (spc([[1.0, 2.0], [3.0, 4.0]], first=1.0, last=2.0), "SPC_HEADER"),
    "bad_xyxys_without_multi.spc": (spc([[1.0, 2.0]], flags=TXVALS | TXYXYS, per_x=[[1.0, 2.0]]), "SPC_HEADER"),
    "bad_xyxys_no_points.spc": (spc([[1.0, 2.0], [3.0, 4.0]], flags=TMULTI | TXVALS | TXYXYS, per_x=[[1.0, 2.0]] * 2, sub_npts=[2, 0]), "SPC_HEADER"),
    "bad_xyxys_huge_points.spc": (spc([[1.0, 2.0], [3.0, 4.0]], flags=TMULTI | TXVALS | TXYXYS, per_x=[[1.0, 2.0]] * 2, sub_npts=[2, 2 ** 31]), "TRUNCATED"),
    "bad_nan_axis.spc": (spc([[1.0, 2.0, 3.0]], first=float("nan"), last=3.0), "SPC_AXIS"),
    "bad_flat_axis.spc": (spc([[1.0, 2.0, 3.0]], first=5.0, last=5.0), "AXIS_NOT_MONOTONIC"),
    "bad_unsorted_x.spc": (spc([[1.0, 2.0, 3.0]], flags=TXVALS, xs=[1.0, 3.0, 2.0]), "AXIS_NOT_MONOTONIC"),
    "bad_log_overlap.spc": (good[:248] + struct.pack("<I", 600) + good[252:], "SPC_LOG"),
    "bad_log_beyond_end.spc": (good[:248] + struct.pack("<I", len(good) + 100) + good[252:], "TRUNCATED"),
}
for name, (content, code) in spc_bad.items():
    write(name, content)
    bad(f"SPC malformed: {name}", "spc", [name], code)

# --------------------------------------------------------------- manifest

manifest = {
    "generator": "tools/make_io_fixtures.py",
    "note": "Expected values as this script encoded them; null is NaN.",
    "arrays": arrays,
    "cases": cases,
}
(OUT / "expected.json").write_text(json.dumps(manifest, indent=0, separators=(",", ":")) + "\n")
total = sum(f.stat().st_size for f in OUT.iterdir())
print(f"{len(cases)} cases, {len(list(OUT.iterdir()))} files, {total} bytes in {OUT}")

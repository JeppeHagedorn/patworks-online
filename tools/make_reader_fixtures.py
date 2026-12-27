#!/usr/bin/env python3
"""Write the OPUS, MRSpectra and tidy-table fixtures that tools/check_readers.mjs reads.

    python3 -I tools/make_reader_fixtures.py

Writes tools/fixtures/readers/*.0, *.mrspectra, *.json, *.csv, *.txt and
expected.json. Every file is written here, byte by byte, from public format
descriptions, independently of the JavaScript readers (web/opus.js,
web/mrspectra.js, web/table.js); no vendor or instrument file is copied:

- Bruker OPUS: the block layout as J. Duran's brukeropus documentation
  describes it (file/parse, file/constants: the 24-byte header with the
  magic 0A 0A FE FE, a version float64 and the directory's offset, maximum
  and used entry counts; directory entries of type, length in 4-byte words
  and offset; the type word's fields; parameter records of a three-letter
  name, a type and a size in 16-bit words, ended by END), with the type
  codes of a typical file (the directory block, data type 13; single
  channel 1, interferogram 2, phase 3, absorbance 4, transmittance 5,
  reflectance 12; data-status blocks with class 1, instrument and other
  parameter sections with class 2 and up), and what PATworks' readOPUS.m
  and opusParse.m document of the selection rules.
- MRSpectra: what PATworks' readMRSpectra.m documents (a little-endian
  float32 binary in C order and a JSON sidecar with spectraDimensions:
  Shape, Labels, Units, AxesCoords).
- Tidy tables: PATworks' readTable.m (one row per sample, spectrum columns
  named by axis values, SampleID, response columns and sample columns) in the CSV
  dialects fromCSV reads (RFC 4180).

expected.json lists every case: the files read together, the options, and
either the expected dataset (ids, axis, units, every value of X, from the
numbers this script encoded, and per-row details) or the expected error
code. Deterministic: no random numbers, no clock.
"""

import json
import math
import pathlib
import struct

import numpy as np

OUT = pathlib.Path(__file__).resolve().parent / "fixtures" / "readers"
OUT.mkdir(parents=True, exist_ok=True)
for old in OUT.iterdir():
    old.unlink()

arrays = {}  # name -> list of float (None for NaN)
cases = []


def plain(value):
    """JSON for a value: NaN as null, infinities as "Infinity" and "-Infinity"."""
    if isinstance(value, float) and math.isnan(value):
        return None
    if isinstance(value, float) and math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    return value


def store(name, values):
    arrays[name] = [plain(float(v)) for v in values]
    return name


def linspace(first, last, n):
    """MATLAB's linspace.m: first + (k*(last-first))/(n-1), the ends exact (see
    tools/make_io_fixtures.py for the overflow branches, which these fixtures
    do not reach); n = 1 gives last."""
    if n == 1:
        return [float(last)]
    n1 = n - 1
    d = last - first
    assert not math.isinf(d * (n1 - 1))
    values = [first + (k * d) / n1 for k in range(n)]
    if first == last:
        return [float(first)] * n
    values[0] = float(first)
    values[-1] = float(last)
    return values


def write(name, data):
    (OUT / name).write_bytes(data.encode("utf-8") if isinstance(data, str) else data)
    return name


def ok(name, reader, files, options, expect):
    cases.append({"name": name, "reader": reader, "files": files, "options": options or {}, "expect": plain(expect)})


def bad(name, reader, files, code, options=None):
    cases.append({"name": name, "reader": reader, "files": files, "options": options or {}, "error": code})


# =============================================================== OPUS

MAGIC = bytes([0x0A, 0x0A, 0xFE, 0xFE])


def type_word(component=3, role=0, klass=0, kind=0, derivative=0, extended=0, modified=False):
    """The directory type word: component (bits 0-1), role (2-3), class (4-9),
    data type (10-16), derivative (17-18), extended type (19-21); bit 30 set
    for an unmodified block."""
    return component | role << 2 | klass << 4 | kind << 10 | derivative << 17 | extended << 19 | (0 if modified else 1 << 30)


def record(name, value, kind=None, words=None):
    """One parameter record: name + pad byte, uint16 type, uint16 size in words, value."""
    if kind is None:
        kind = 0 if isinstance(value, int) else 1 if isinstance(value, float) else 2
    if isinstance(value, int):
        data = struct.pack("<i", value)
    elif isinstance(value, float):
        data = struct.pack("<d", value)
    elif isinstance(value, bytes):
        data = value
    else:
        data = value.encode("latin-1") + b"\0"
        data += b"\0" * (-len(data) % 4)
    if words is None:
        words = len(data) // 2
    return name.encode("latin-1")[:3].ljust(3, b"\0") + b"\0" + struct.pack("<HH", kind, words) + data


END = b"END\0" + struct.pack("<HH", 0, 0)


def parameters(items, end=True):
    return b"".join(record(*item) if isinstance(item, tuple) else item for item in items) + (END if end else b"")


def status(npt, fxv, lxv, csf=1.0, dpf=1, dxu="WN", dat="15/11/2026", tim="09:37:42.000 (GMT+1)", extra=()):
    items = [("NPT", npt), ("DPF", dpf), ("FXV", fxv), ("LXV", lxv), ("CSF", csf)]
    if dxu is not None:
        items.append(("DXU", dxu))
    if dat is not None:
        items.append(("DAT", dat))
    if tim is not None:
        items.append(("TIM", tim))
    return parameters(items + list(extra))


def values(ys, dpf=1):
    return struct.pack(f"<{len(ys)}{'i' if dpf == 2 else 'f'}", *ys)


def spectrum(kind, role, ys, fxv=4000.0, lxv=1000.0, csf=1.0, dpf=1, npt=None, modified=False, component=3, derivative=0, extended=0, **status_options):
    """A data block and its data-status block (class 1, same other fields)."""
    t = type_word(component, role, 0, kind, derivative, extended, modified)
    s = type_word(component, role, 1, kind, derivative, extended, modified)
    return [(t, values(ys, dpf)), (s, status(len(ys) if npt is None else npt, fxv, lxv, csf, dpf, **status_options))]


DIRECTORY_TYPE = type_word(0, 0, 0, 13)


def opus(blocks, version=920622.0, directory_block=True, spare=0, empty_at=()):
    """A whole file: header, directory (with an entry for itself, then the
    blocks, an empty slot at each position of empty_at, and `spare` unused
    entries beyond the used count), then the payloads, in order."""
    entries = [None] * (1 if directory_block else 0) + list(blocks)
    for k in sorted(empty_at):
        entries.insert(k, "empty")
    n = len(entries)
    directory_offset = 24
    directory_bytes = 12 * (n + spare)
    cursor = directory_offset + directory_bytes
    directory = b""
    payload = b""
    for entry in entries:
        if entry == "empty":
            directory += struct.pack("<III", 0, 0, 0)
        elif entry is None:
            directory += struct.pack("<III", DIRECTORY_TYPE, directory_bytes // 4, directory_offset)
        else:
            t, data = entry
            assert len(data) % 4 == 0
            directory += struct.pack("<III", t, len(data) // 4, cursor + len(payload))
            payload += data
    directory += b"\0" * (12 * spare)
    header = MAGIC + struct.pack("<dIII", version, directory_offset, n + spare, n)
    return header + directory + payload


def f32(values_):
    return [float(np.float32(v)) for v in values_]


def opus_ok(name, files, options, ids, axis, rows, axis_name, axis_unit, **details):
    expect = {"ids": ids, "axis": axis, "X": rows, "axisName": axis_name, "axisUnit": axis_unit}
    expect.update(details)
    ok(name, "opus", files, options, expect)


# A mid-IR absorbance spectrum on an axis with an inexact step (3997.6 to
# 399.2 cm^-1 in 1868 points), its sample and reference single channels and
# instrument, acquisition and sample parameter sections, laid out as an
# instrument writes such a file (directory first, sc before ab).
N_IR = 1868
IR_FXV, IR_LXV = 7498.351580620, 3996.1259765625  # not exact in binary steps
x = np.array(linspace(IR_FXV, IR_LXV, N_IR))
ir_axis = store("opus_ir_axis", x)
absorb = 0.05 + 0.8 * np.exp(-(((x - 5200) / 90) ** 2)) + 0.4 * np.exp(-(((x - 6900) / 60) ** 2))
scsm = [float(v) for v in 1.6 * np.exp(-(((x - 5800) / 1800) ** 2)) * 10 ** (-absorb)]
scrf = [float(v) for v in 1.6 * np.exp(-(((x - 5800) / 1800) ** 2))]
absorb = [float(v) for v in absorb]
ir_status = dict(fxv=IR_FXV, lxv=IR_LXV, dat="2026-03-09", tim="14:05:07.250 (GMT+1)")
instrument = (type_word(0, 0, 2, 0), parameters([("HFL", 15798.0), ("LWN", 15798.0), ("DAT", "09/03/2026"), ("TIM", "14:05:00 (GMT+1)"), ("INS", "fixture spectrometer")]))
instrument_ref = (type_word(0, 2, 2, 0), parameters([("HFL", 15798.0), ("DAT", "08/03/2026"), ("TIM", "08:00:00")]))
acquisition = (type_word(0, 0, 3, 0), parameters([("NSS", 32), ("RES", 4.0), ("AQM", "DD")]))
sample_section = (type_word(0, 0, 10, 0), parameters([("SNM", "Tablet 12, lot A"), ("SFM", "NIR"), ("CNM", "fixture")]))
ir_blocks = (
    [instrument, instrument_ref, acquisition, sample_section]
    + spectrum(1, 1, list(scsm), **ir_status)
    + spectrum(1, 2, list(scrf), **ir_status)
    + spectrum(4, 3, list(absorb), csf=1.0, **ir_status)
)
write("ir_sample.0", opus(ir_blocks))
store("opus_ir_a", f32(absorb))
store("opus_ir_scsm", f32(scsm))
store("opus_ir_scrf", f32(scrf))
opus_ok("OPUS absorbance with single channels: the automatic choice is a; the axis is MATLAB's linspace", ["ir_sample.0"], {}, ["ir_sample.0"], ir_axis, ["opus_ir_a"], "Wavenumber", "cm^-1",
        blocks=["a"], available=[["scsm", "scrf", "a"]], timestamps=["2026-03-09T14:05:07.250"], dateRaw=["2026-03-09"], timeRaw=["14:05:07.250 (GMT+1)"],
        directoryIndex=[10], statusIndex=[11], parameters={"NPT": N_IR, "DPF": 1, "CSF": 1.0, "DXU": "WN"},
        sections=[{"index": 2, "SNM": None}, {"index": 5, "SNM": "Tablet 12, lot A"}], entryCount=11, version=920622.0)
opus_ok("OPUS block scsm", ["ir_sample.0"], {"block": "scsm"}, ["ir_sample.0"], ir_axis, ["opus_ir_scsm"], "Wavenumber", "cm^-1", blocks=["scsm"])
opus_ok("OPUS block in capitals (SCRF) is scrf", ["ir_sample.0"], {"block": "ScRf"}, ["ir_sample.0"], ir_axis, ["opus_ir_scrf"], "Wavenumber", "cm^-1", blocks=["scrf"])
opus_ok("OPUS singleChannel reference does not touch the absorbance choice", ["ir_sample.0"], {"singleChannel": "reference"}, ["ir_sample.0"], ir_axis, ["opus_ir_a"], "Wavenumber", "cm^-1", blocks=["a"])
bad("OPUS block scsm with singleChannel reference", "opus", ["ir_sample.0"], "OPUS_CHANNEL", {"block": "scsm", "singleChannel": "reference"})
bad("OPUS a block the file does not have", "opus", ["ir_sample.0"], "OPUS_BLOCK", {"block": "t"})

# The PATworks test layout: four points, axis 4000 to 1000, CSF 2.
simple_axis = store("opus_4000_1000", linspace(4000.0, 1000.0, 4))
write("pw_priority.0", opus(spectrum(1, 1, [8, 9, 10, 11]) + spectrum(4, 3, [1, 2, 3, 4], csf=2.0), directory_block=False))
opus_ok("OPUS (PATworks test): a before scsm, scaled by CSF, timestamp from DAT/TIM", ["pw_priority.0"], {}, ["pw_priority.0"], simple_axis, [store("opus_2468", [2, 4, 6, 8])], "Wavenumber", "cm^-1",
        blocks=["a"], available=[["scsm", "a"]], timestamps=["2026-11-15T09:37:42.000"], dateRaw=["15/11/2026"], timeRaw=["09:37:42.000 (GMT+1)"], directoryIndex=[3], statusIndex=[4])

# Repeated absorbance: modified first in the directory; names follow
# original-before-modified; the automatic choice is the last (a_2).
write("pw_repeat.0", opus(spectrum(4, 3, [5, 6, 7, 8], modified=True) + spectrum(4, 3, [1, 2, 3, 4])))
store("opus_1234", [1, 2, 3, 4])
store("opus_5678", [5, 6, 7, 8])
opus_ok("OPUS repeated a: block a is the original", ["pw_repeat.0"], {"block": "a"}, ["pw_repeat.0"], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1", blocks=["a"], available=[["a", "a_2"]], directoryIndex=[4])
opus_ok("OPUS repeated a: a_2 is the modified block, and the automatic choice", ["pw_repeat.0"], {}, ["pw_repeat.0"], simple_axis, ["opus_5678"], "Wavenumber", "cm^-1", blocks=["a_2"], directoryIndex=[2], statusIndex=[3], modified=[True])

# Status pairing by modification flag: the modified data block (listed
# second) takes the modified status block although an original one of the
# same type comes first; the original takes the original.
blocks = spectrum(4, 3, [1, 2, 3, 4]) + spectrum(4, 3, [5, 6, 7, 8], modified=True, csf=10.0)
reordered = [blocks[0], blocks[2], blocks[1], blocks[3]]  # data, data(mod), status, status(mod)
write("pairing.0", opus(reordered))
opus_ok("OPUS pairing: a data block takes the status block of its modification flag", ["pairing.0"], {}, ["pairing.0"], simple_axis, [store("opus_50_80", [50, 60, 70, 80])], "Wavenumber", "cm^-1", blocks=["a_2"], statusIndex=[5])
# Without a status block of its flag, the first unused one of its type.
cross = [blocks[0], blocks[2], (type_word(3, 3, 1, 4), status(4, 4000.0, 1000.0, csf=3.0)), (type_word(3, 3, 1, 4), status(4, 4000.0, 1000.0, csf=5.0))]
write("pairing_cross.0", opus(cross))
opus_ok("OPUS pairing: without one of its flag, the first unused status block of the type", ["pairing_cross.0"], {}, ["pairing_cross.0"], simple_axis, [store("opus_25_40", [25, 30, 35, 40])], "Wavenumber", "cm^-1", blocks=["a_2"], statusIndex=[5])

# Single channels and interferograms by role; int32 points.
write("pw_channels.0", opus(spectrum(1, 1, [1, 2, 3, 4]) + spectrum(1, 2, [5, 6, 7, 8])))
opus_ok("OPUS singleChannel sample", ["pw_channels.0"], {"singleChannel": "sample"}, ["pw_channels.0"], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1", blocks=["scsm"])
opus_ok("OPUS singleChannel reference", ["pw_channels.0"], {"singleChannel": "reference"}, ["pw_channels.0"], simple_axis, ["opus_5678"], "Wavenumber", "cm^-1", blocks=["scrf"])
opus_ok("OPUS singleChannel any: the last eligible single channel (scrf)", ["pw_channels.0"], {}, ["pw_channels.0"], simple_axis, ["opus_5678"], "Wavenumber", "cm^-1", blocks=["scrf"])
write("pw_reference_only.0", opus(spectrum(1, 2, [5, 6, 7, 8])))
bad("OPUS singleChannel sample of a file with only a reference", "opus", ["pw_reference_only.0"], "OPUS_NO_DATA", {"singleChannel": "sample"})
write("pw_igram.0", opus(spectrum(2, 1, [-4, 2, 8, -1], dpf=2, csf=0.25, dxu="PNT") + spectrum(2, 2, [9, 10, 11, 12], dpf=2, dxu="PNT")))
opus_ok("OPUS int32 interferogram igsm, CSF 0.25", ["pw_igram.0"], {"block": "igsm"}, ["pw_igram.0"], simple_axis, [store("opus_igsm", [-1, 0.5, 2, -0.25])], "Point", "index", blocks=["igsm"])
opus_ok("OPUS int32 interferogram igrf", ["pw_igram.0"], {"block": "igrf"}, ["pw_igram.0"], simple_axis, [store("opus_9_12", [9, 10, 11, 12])], "Point", "index", blocks=["igrf"])
# A single channel without a role is "sc".
write("sc_norole.0", opus(spectrum(1, 0, [1, 2, 3, 4]) + spectrum(1, 3, [5, 6, 7, 8])))
opus_ok("OPUS single channels of role 0 and 3 are both sc (the first named one is read)", ["sc_norole.0"], {"block": "sc"}, ["sc_norole.0"], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1", available=[["sc", "sc"]])
bad("OPUS role-less single channels are not sample ones", "opus", ["sc_norole.0"], "OPUS_NO_DATA", {"singleChannel": "sample"})

# Padding after NPT; reflectance before phase; auxiliary blocks listed.
write("pw_padded.0", opus(spectrum(4, 3, [1, 2, 3, 4, 999, 888], npt=4)))
opus_ok("OPUS stored values beyond NPT are not points", ["pw_padded.0"], {}, ["pw_padded.0"], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1", stored=[6], trailing=[2])
write("pw_reflectance.0", opus(spectrum(3, 3, [9, 10, 11, 12]) + spectrum(12, 3, [1, 2, 3, 4])))
opus_ok("OPUS reflectance before phase", ["pw_reflectance.0"], {}, ["pw_reflectance.0"], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1", blocks=["r"])
opus_ok("OPUS phase on request", ["pw_reflectance.0"], {"block": "ph"}, ["pw_reflectance.0"], simple_axis, ["opus_9_12"], "Wavenumber", "cm^-1", blocks=["ph"])
write("pw_auxiliary.0", opus(spectrum(4, 3, [1, 2, 3, 4]) + spectrum(4, 3, [9, 10, 11, 12], extended=6) + spectrum(54, 3, [20, 21, 22, 23]) + spectrum(4, 3, [1, 1, 1, 1], component=1) + spectrum(4, 3, [1, 1, 1, 1], derivative=1)))
opus_ok("OPUS auxiliary, multichannel, complex and derivative blocks are listed, not read", ["pw_auxiliary.0"], {}, ["pw_auxiliary.0"], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1", available=[["a"]], unsupported=[4])
write("only_auxiliary.0", opus(spectrum(54, 3, [20, 21, 22, 23]) + spectrum(4, 3, [9, 10, 11, 12], extended=5)))
bad("OPUS only multichannel data", "opus", ["only_auxiliary.0"], "OPUS_DATA_TYPE")
write("no_data.0", opus([instrument]))
bad("OPUS no data block at all", "opus", ["no_data.0"], "OPUS_NO_DATA")
# Extended type 5 (auxiliary) of a known kind is neither read nor listed.
write("aux5_only.0", opus(spectrum(4, 3, [1, 2, 3, 4], extended=5)))
bad("OPUS an extended-type-5 block alone is no data", "opus", ["aux5_only.0"], "OPUS_NO_DATA")

# Every family name and the priority.
families = {1: "scsm", 2: "igsm", 3: "ph", 4: "a", 5: "t", 6: "km", 7: "tr", 8: "gcig", 9: "gcsc", 10: "ra", 11: "e", 12: "r", 14: "pw", 15: "logr", 16: "atr", 17: "pas", 18: "arit", 19: "aria", 22: "match"}
order = [22, 1, 3, 2, 8, 14, 7, 6, 5, 18, 11, 12, 16, 15, 4, 19, 17, 10, 9]  # lowest priority first
fam_blocks = []
for k, kind in enumerate(order):
    fam_blocks += spectrum(kind, 1 if kind in (1, 2) else 3, [k + 1.0] * 4)
write("families.0", opus(fam_blocks))
priority = ["gcsc", "ra", "pas", "aria", "a", "logr", "atr", "r", "e", "arit", "t", "km", "tr", "pw", "gcig", "igsm", "ph", "scsm", "match"]
opus_ok("OPUS every family: names and the automatic choice (gcsc)", ["families.0"], {}, ["families.0"], simple_axis, [store("opus_fam_gcsc", [float(order.index(9) + 1)] * 4)], "Wavenumber", "cm^-1",
        blocks=["gcsc"], available=[[families[kind] for kind in order]])
for name in ["match", "logr", "km", "pw", "gcig", "aria", "pas", "arit", "atr", "tr"]:
    kind = [k for k, v in families.items() if v == name][0]
    opus_ok(f"OPUS family {name}", ["families.0"], {"block": name}, ["families.0"], simple_axis, [store(f"opus_fam_{name}", [float(order.index(kind) + 1)] * 4)], "Wavenumber", "cm^-1", blocks=[name])
# Remove the top family each time: the priority order, one step at a time.
for drop in range(1, len(priority)):
    kept = [kind for kind in order if families[kind] not in priority[:drop]]
    fb = []
    for kind in kept:
        fb += spectrum(kind, 1 if kind in (1, 2) else 3, [order.index(kind) + 1.0] * 4)
    name = f"priority_{drop:02d}.0"
    write(name, opus(fb))
    kind = [k for k, v in families.items() if v == priority[drop]][0]
    opus_ok(f"OPUS priority: without {', '.join(priority[:drop][-1:])} and above, {priority[drop]} is chosen", [name], {}, [name], simple_axis, [store(f"opus_prio_{drop}", [float(order.index(kind) + 1)] * 4)], "Wavenumber", "cm^-1", blocks=[priority[drop]])

# Directory details: empty slots, spare entries, a parameter block stored
# with class 0 (extended type 1), text types 3 and 4, odd text padding.
detail_status = parameters([("NPT", 4), ("DPF", 1), ("FXV", 4000.0), ("LXV", 1000.0), ("CSF", 1.0), ("DXU", "WL", 3), ("DAT", "1.2.2003", 4), ("TIM", b"23:59:59\0\0\0\0", 2)])
blocks = [(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), detail_status), (type_word(0, 0, 0, 0, 0, 1), parameters([("XYZ", 7)]))]
write("details.0", opus(blocks, empty_at=[1, 3], spare=5))
opus_ok("OPUS empty slots, spare entries, a class-0 parameter block, text types 3 and 4", ["details.0"], {}, ["details.0"], simple_axis, ["opus_1234"], "Wavelength", "um",
        timestamps=["2003-02-01T23:59:59.000"], directoryIndex=[3], statusIndex=[5], entryCount=6, sections=[{"index": 6, "XYZ": 7}])

# Timestamps: from the sections when the status block has none (a section
# of the other role is skipped), the formats PATworks decodes, and dates it
# does not.
def stamp_file(name, dat, tim, sections=()):
    write(name, opus(list(sections) + spectrum(4, 3, [1, 2, 3, 4], dat=dat, tim=tim)))
    return name


ref_section = (type_word(0, 2, 2, 0), parameters([("DAT", "01/01/2001"), ("TIM", "01:01:01")]))
sample_role_section = (type_word(0, 3, 4, 0), parameters([("DAT", "02/02/2002")]))
any_section = (type_word(0, 0, 5, 0), parameters([("DAT", "03/03/2003"), ("TIM", "03:03:03.5")]))
stamps = [
    ("stamp_sections.0", None, None, [ref_section, sample_role_section, any_section], "2002-02-02T03:03:03.500", "02/02/2002", "03:03:03.5"),
    ("stamp_iso.0", "2026-1-5", "7:08:09", [], "2026-01-05T07:08:09.000", "2026-1-5", "7:08:09"),
    ("stamp_dots.0", "31.12.1999", "23:59:59.999", [], "1999-12-31T23:59:59.999", "31.12.1999", "23:59:59.999"),
    ("stamp_feb31.0", "31/02/2026", "10:00:00", [], None, "31/02/2026", "10:00:00"),
    ("stamp_leap.0", "29/02/2024", "10:00:00", [], "2024-02-29T10:00:00.000", "29/02/2024", "10:00:00"),
    ("stamp_noleap.0", "29/02/2100", "10:00:00", [], None, "29/02/2100", "10:00:00"),
    ("stamp_hour.0", "15/11/2026", "24:00:00", [], None, "15/11/2026", "24:00:00"),
    ("stamp_second60.0", "15/11/2026", "10:00:60", [], None, "15/11/2026", "10:00:60"),
    ("stamp_month13.0", "15/13/2026", "10:00:00", [], None, "15/13/2026", "10:00:00"),
    ("stamp_year0.0", "15/11/0000", "10:00:00", [], None, "15/11/0000", "10:00:00"),
    ("stamp_text.0", "Nov 15 2026", "10:00:00", [], None, "Nov 15 2026", "10:00:00"),
    ("stamp_notime.0", "15/11/2026", "noon", [], None, "15/11/2026", "noon"),
    ("stamp_trailing.0", "15/11/2026 ", "10:00:00", [], None, "15/11/2026 ", "10:00:00"),
    ("stamp_none.0", None, None, [], None, "", ""),
    ("stamp_year99.0", "01/01/0099", "00:00:00", [], "0099-01-01T00:00:00.000", "01/01/0099", "00:00:00"),
    ("stamp_year_end.0", "31/12/2026", "23:59:59.9996", [], "2026-12-31T23:59:59.999", "31/12/2026", "23:59:59.9996"),
    ("stamp_sub_ms.0", "31/12/2026", "10:00:59.99999999", [], "2026-12-31T10:00:59.999", "31/12/2026", "10:00:59.99999999"),
    ("stamp_one_digit.0", "31/12/2026", "10:00:05.5", [], "2026-12-31T10:00:05.500", "31/12/2026", "10:00:05.5"),
]
for name, dat, tim, sections, iso, date_raw, time_raw in stamps:
    stamp_file(name, dat, tim, sections)
    opus_ok(f"OPUS timestamp {date_raw!r} {time_raw!r}", [name], {}, [name], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1", timestamps=[iso], dateRaw=[date_raw], timeRaw=[time_raw])

# Axis units.
for code, label, unit in [("WL", "Wavelength", "um"), ("F", "Frequency", "Hz"), ("MIN", "Time", "min"), ("LOGWN", "Log wavenumber", "log(cm^-1)"), ("wn", "Wavenumber", "cm^-1"), ("Xyz", "OPUS XYZ", "XYZ"), (None, "Coordinate", ""), (5, "OPUS 5", "5")]:
    name = f"unit_{code}.0"
    write(name, opus(spectrum(4, 3, [1, 2, 3, 4], dxu=code)))
    opus_ok(f"OPUS DXU {code!r}", [name], {}, [name], simple_axis, ["opus_1234"], label, unit)

# Several files: stacked; the same axis and block in each.
write("stack_b.0", opus(spectrum(4, 3, [5, 6, 7, 8])))
opus_ok("OPUS two files stacked", ["pw_priority.0", "stack_b.0"], {}, ["pw_priority.0", "stack_b.0"], simple_axis, ["opus_2468", "opus_5678"], "Wavenumber", "cm^-1", blocks=["a", "a"])
write("stack_t.0", opus(spectrum(5, 3, [1, 2, 3, 4])))
bad("OPUS automatic choice a and t across files", "opus", ["pw_priority.0", "stack_t.0"], "BLOCK_MISMATCH")
write("stack_a2.0", opus(spectrum(4, 3, [1, 2, 3, 4]) + spectrum(4, 3, [1, 2, 3, 4], modified=True)))
bad("OPUS automatic choice a and a_2 across files", "opus", ["pw_priority.0", "stack_a2.0"], "BLOCK_MISMATCH")
opus_ok("OPUS block a in both: no mismatch", ["pw_priority.0", "stack_a2.0"], {"block": "a"}, ["pw_priority.0", "stack_a2.0"], simple_axis, ["opus_2468", "opus_1234"], "Wavenumber", "cm^-1")
write("stack_axis.0", opus(spectrum(4, 3, [1, 2, 3, 4], fxv=100.0, lxv=400.0)))
bad("OPUS files on another axis", "opus", ["pw_priority.0", "stack_axis.0"], "AXIS_MISMATCH")
write("stack_unit.0", opus(spectrum(4, 3, [1, 2, 3, 4], dxu="WL")))
bad("OPUS files with another axis unit", "opus", ["pw_priority.0", "stack_unit.0"], "AXIS_MISMATCH")
# PATworks' order: the axis before the block, and a file's own error before either.
write("stack_t_axis.0", opus(spectrum(5, 3, [1, 2, 3, 4], fxv=100.0, lxv=400.0)))
bad("OPUS another axis and another block: AXIS_MISMATCH first", "opus", ["pw_priority.0", "stack_t_axis.0"], "AXIS_MISMATCH")
write("bad_signature.0", b"\0\0\0\0" + opus(spectrum(4, 3, [1, 2, 3, 4]))[4:])
bad("OPUS the second file's own error before the third's mismatch", "opus", ["pw_priority.0", "bad_signature.0", "stack_axis.0"], "OPUS_SIGNATURE")
bad("OPUS a mismatch before a later file's own error", "opus", ["pw_priority.0", "stack_axis.0", "bad_signature.0"], "AXIS_MISMATCH")
bad("OPUS a unit mismatch before a later file's own error", "opus", ["pw_priority.0", "stack_unit.0", "bad_signature.0"], "AXIS_MISMATCH")

# The example file of readOPUS.m's help, byte for byte as its fwrite calls
# write it: a 61-point absorbance block and its status block, no directory
# entry for the directory.
doc_x = linspace(4000.0, 1000.0, 61)
doc_y = [float(np.float32(math.exp(-(((v - 2500) / 300) ** 2)))) for v in doc_x]
doc_type = 2 ** 30 + 4096 + 15
doc = MAGIC + struct.pack("<dIII", 920622.0, 24, 2, 2) + struct.pack("<6I", doc_type, 61, 48, doc_type + 16, 23, 292)
doc += struct.pack("<61f", *doc_y)
doc += b"NPT\0" + struct.pack("<HHi", 0, 2, 61) + b"DPF\0" + struct.pack("<HHi", 0, 2, 1)
doc += b"CSF\0" + struct.pack("<HHd", 1, 4, 1.0) + b"FXV\0" + struct.pack("<HHd", 1, 4, doc_x[0]) + b"LXV\0" + struct.pack("<HHd", 1, 4, doc_x[-1])
doc += b"DXU\0" + struct.pack("<HH", 2, 2) + b"WN\0\0" + b"END\0\0\0\0\0"
assert len(doc) == 292 + 92
write("readopus_help.0", doc)
opus_ok("OPUS: the example file of readOPUS.m's help", ["readopus_help.0"], {"block": "a"}, ["readopus_help.0"], store("opus_help_x", doc_x), [store("opus_help_y", doc_y)], "Wavenumber", "cm^-1",
        blocks=["a"], available=[["a"]], timestamps=[None], dateRaw=[""], timeRaw=[""])

# Malformed files, one fault each (in the order PATworks checks).
good = opus(spectrum(4, 3, [1, 2, 3, 4]))


def patch(data, offset, new):
    return data[:offset] + new + data[offset + len(new):]


dir_at = 24  # directory offset in these files; entry k (1-based) at 24 + 12*(k-1)
opus_bad = {
    "bad_empty.0": (b"", "TRUNCATED"),
    "bad_short_header.0": (good[:23], "TRUNCATED"),
    "bad_signature_only.0": (b"\x0a\x0a\xfe\xff" + good[4:], "OPUS_SIGNATURE"),
    "bad_version_nan.0": (patch(good, 4, struct.pack("<d", float("nan"))), "OPUS_HEADER"),
    "bad_version_inf.0": (patch(good, 4, struct.pack("<d", float("inf"))), "OPUS_HEADER"),
    "bad_directory_offset.0": (patch(good, 12, struct.pack("<I", 23)), "OPUS_HEADER"),
    "bad_no_entries.0": (patch(good, 20, struct.pack("<I", 0)), "OPUS_HEADER"),
    "bad_more_than_max.0": (patch(good, 16, struct.pack("<I", 2)), "OPUS_HEADER"),
    "bad_directory_beyond.0": (patch(patch(good, 16, struct.pack("<I", 2 ** 32 - 1)), 20, struct.pack("<I", 2 ** 31)), "TRUNCATED"),
    "bad_directory_offset_beyond.0": (patch(good, 12, struct.pack("<I", 2 ** 31)), "TRUNCATED"),
    "bad_entry_beyond.0": (patch(good, dir_at + 12 * 1 + 8, struct.pack("<I", 2 ** 31)), "TRUNCATED"),
    "bad_entry_size.0": (patch(good, dir_at + 12 * 1 + 4, struct.pack("<I", 2 ** 30)), "TRUNCATED"),
    "bad_entry_offset_low.0": (patch(good, dir_at + 12 * 1 + 8, struct.pack("<I", 20)), "TRUNCATED"),
    "bad_overlap_directory.0": (patch(good, dir_at + 12 * 1 + 8, struct.pack("<I", 30)), "OPUS_DIRECTORY"),
    "bad_series.0": (opus(spectrum(4, 3, [1, 2, 3, 4], extended=2)), "OPUS_SERIES"),
    "bad_compact.0": (opus(spectrum(4, 3, [1, 2, 3, 4], extended=4)), "OPUS_COMPACT"),
    "bad_series_before_parameter.0": (opus(spectrum(4, 3, [1, 2, 3, 4], extended=2) + [(type_word(0, 0, 2, 0), b"??? \0\0\0\0")]), "OPUS_SERIES"),
    "bad_dpf.0": (opus(spectrum(4, 3, [1, 2, 3, 4], dpf=9)), "OPUS_DATA_FORMAT"),
    "bad_dpf_zero.0": (opus(spectrum(4, 3, [1, 2, 3, 4], dpf=0)), "OPUS_DATA_FORMAT"),
    "bad_npt_over.0": (opus(spectrum(4, 3, [1, 2, 3, 4], npt=5)), "OPUS_POINT_COUNT"),
    "bad_npt_zero.0": (opus(spectrum(4, 3, [1, 2, 3, 4], npt=0)), "OPUS_POINT_COUNT"),
    "bad_npt_fraction.0": (opus(spectrum(4, 3, [1, 2, 3, 4], npt=2.5)), "OPUS_POINT_COUNT"),
    "bad_npt_negative.0": (opus(spectrum(4, 3, [1, 2, 3, 4], npt=-1)), "OPUS_POINT_COUNT"),
    "bad_no_status.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4]))]), "OPUS_DATA_STATUS"),
    "bad_status_other_role.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 2, 1, 4), status(4, 4000.0, 1000.0))]), "OPUS_DATA_STATUS"),
    "bad_status_used.0": (opus(spectrum(4, 3, [1, 2, 3, 4]) + [(type_word(3, 3, 0, 4), values([1, 2, 3, 4]))]), "OPUS_DATA_STATUS"),
    "bad_status_no_npt.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("DPF", 1), ("FXV", 4000.0), ("LXV", 1000.0), ("CSF", 1.0)]))]), "OPUS_DATA_STATUS"),
    "bad_status_text_csf.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4), ("DPF", 1), ("FXV", 4000.0), ("LXV", 1000.0), ("CSF", "1")]))]), "OPUS_DATA_STATUS"),
    "bad_status_inf_fxv.0": (opus(spectrum(4, 3, [1, 2, 3, 4], fxv=float("inf"))), "OPUS_DATA_STATUS"),
    "bad_status_nan_lxv.0": (opus(spectrum(4, 3, [1, 2, 3, 4], lxv=float("nan"))), "OPUS_DATA_STATUS"),
    # A missing field is reported before a bad DPF (validateStatus' order).
    "bad_status_order.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4), ("DPF", 9), ("FXV", 4000.0), ("LXV", 1000.0)]))]), "OPUS_DATA_STATUS"),
    # The first data block's fault, in directory order.
    "bad_first_block_first.0": (opus(spectrum(4, 3, [1, 2, 3, 4], npt=9) + spectrum(5, 3, [1, 2, 3, 4], dpf=7)), "OPUS_POINT_COUNT"),
    "bad_parameter_name.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("N-T", 4)]))]), "OPUS_PARAMETER"),
    "bad_parameter_name_high.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), b"N\xc9T\0" + struct.pack("<HHi", 0, 2, 4) + END)]), "OPUS_PARAMETER"),
    "bad_parameter_type.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4, 5, 2)]))]), "OPUS_PARAMETER"),
    "bad_parameter_int_size.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4, 0, 1)]))]), "OPUS_PARAMETER"),
    "bad_parameter_double_size.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("FXV", 4.0, 1, 2)]))]), "OPUS_PARAMETER"),
    # A zero-size int32 or float64 value: read, the next record would parse.
    "bad_parameter_int_zero.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4, 0, 0)])[:8] + parameters([("DPF", 1), ("FXV", 4000.0), ("LXV", 1000.0), ("CSF", 1.0)]))]), "OPUS_PARAMETER"),
    "bad_parameter_double_zero.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), b"XYZ\0" + struct.pack("<HH", 1, 0) + parameters([("NPT", 4), ("DPF", 1), ("FXV", 4000.0), ("LXV", 1000.0), ("CSF", 1.0)]))]), "OPUS_PARAMETER"),
    # A float64 value cut by the end of the file (the status block is last).
    "bad_parameter_at_file_end.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4), ("DPF", 1)], end=False) + b"FXV\0" + struct.pack("<HH", 1, 4) + b"\0\0\0\0")]), "OPUS_PARAMETER"),
    # A float64 value declared as 4 bytes, followed by records that parse.
    "bad_parameter_double_four.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), b"XYZ\0" + struct.pack("<HH", 1, 2) + b"\0\0\0\0" + parameters([("NPT", 4), ("DPF", 1), ("FXV", 4000.0), ("LXV", 1000.0), ("CSF", 1.0)]))]), "OPUS_PARAMETER"),
    "bad_parameter_size.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4, 0, 32767)]))]), "OPUS_PARAMETER"),
    "bad_parameter_duplicate.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4), ("DPF", 1), ("NPT", 4)]))]), "OPUS_PARAMETER"),
    "bad_parameter_no_end.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4)], end=False))]), "OPUS_PARAMETER"),
    "bad_parameter_short_end.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4)], end=False) + b"END\0")]), "OPUS_PARAMETER"),
    "bad_parameter_cut.0": (opus([(type_word(3, 3, 0, 4), values([1, 2, 3, 4])), (type_word(3, 3, 1, 4), parameters([("NPT", 4)], end=False) + b"DPF\0")]), "OPUS_PARAMETER"),
    # A parameter fault in a section (class 2) is found too, in directory order.
    "bad_section_parameter.0": (opus([(type_word(0, 0, 2, 0), parameters([("DAT", 1, 9, 2)]))] + spectrum(4, 3, [1, 2, 3, 4], npt=9)), "OPUS_PARAMETER"),
    "bad_flat_axis.0": (opus(spectrum(4, 3, [1, 2, 3, 4], fxv=5.0, lxv=5.0)), "AXIS_NOT_MONOTONIC"),
    "bad_one_point.0": (opus(spectrum(4, 3, [1], fxv=5.0, lxv=6.0)), "NO_AXIS"),
}
for name, (content, code) in opus_bad.items():
    write(name, content)
    bad(f"OPUS malformed: {name}", "opus", [name], code)

# A file with the directory after the data (offset > 24) reads the same.
late = bytearray(opus(spectrum(4, 3, [1, 2, 3, 4]), directory_block=False))
n_late = 2
directory = bytes(late[24:24 + 12 * n_late])
payload = bytes(late[24 + 12 * n_late:])
moved = bytearray(MAGIC + struct.pack("<dIII", 920622.0, 24 + len(payload), n_late, n_late) + payload + directory)
for k in range(n_late):
    t, size, offset = struct.unpack_from("<III", moved, 24 + len(payload) + 12 * k)
    struct.pack_into("<III", moved, 24 + len(payload) + 12 * k, t, size, offset - 12 * n_late)
write("directory_last.0", bytes(moved))
opus_ok("OPUS directory after the data blocks", ["directory_last.0"], {}, ["directory_last.0"], simple_axis, ["opus_1234"], "Wavenumber", "cm^-1")

# =============================================================== MRSpectra


def f32_bytes(values_):
    return struct.pack(f"<{len(values_)}f", *values_)


def mr(name, values_, meta, sidecar_text=None):
    write(name + ".mrspectra", f32_bytes(values_))
    write(name + ".json", sidecar_text if sidecar_text is not None else json.dumps(meta))
    return [name + ".mrspectra", name + ".json"]


def dims(shape, axis=None, labels=None, units=None, coords=None):
    d = {"Shape": shape}
    if labels is not None:
        d["Labels"] = labels
    if units is not None:
        d["Units"] = units
    if coords is not None:
        d["AxesCoords"] = coords
    elif axis is not None:
        d["AxesCoords"] = [[] for _ in shape[:-1]] + [axis]
    return d


def mr_ok(name, files, options, ids, axis, rows, axis_name, axis_unit, **details):
    expect = {"ids": ids, "axis": axis, "X": rows, "axisName": axis_name, "axisUnit": axis_unit}
    expect.update(details)
    ok(name, "mrspectra", files, options, expect)


# The PATworks test: Shape [2 3 4], channel (0-based) x repetition, C order.
files = mr("pw_raman", list(range(1, 25)), {"spectraDimensions": dims([2, 3, 4], axis=[10, 20, 30, 40], labels=["Channel", "Repetition", "Axis3"], units=["", "", ""])})
rows = [store(f"mr_pw_{i}", [4 * i + k + 1 for k in range(4)]) for i in range(6)]
mr_ok("MRSpectra Shape [2 3 4]: C order, channel 0-based, repetition 1-based", [files], {}, [f"pw_raman.mrspectra#{i}" for i in range(1, 7)], store("mr_axis_10_40", [10, 20, 30, 40]), rows, "Axis3", "",
      coordinates=[[0, 1], [0, 2], [0, 3], [1, 1], [1, 2], [1, 3]], labels=[f"pw_raman_Channel{c}_Repetition{r}" for c in (0, 1) for r in (1, 2, 3)])
# The example of readMRSpectra.m's help: three repetitions on 400:20:1660,
# the sidecar as MATLAB's jsonencode writes it.
help_x = list(range(400, 1661, 20))
help_rows = [[float(np.float32(scale * math.exp(-(((v - 1000) / 100) ** 2)))) for v in help_x] for scale in (1, 0.5, 0.8)]
help_json = json.dumps({"spectraDimensions": {"Shape": [3, 64], "Labels": ["Repetition", "Raman shift"], "Units": ["index", "cm^-1"], "AxesCoords": [[1, 2, 3], help_x]}}, separators=(",", ":"))
files = mr("readmrspectra_help", [v for row in help_rows for v in row], None, help_json)
mr_ok("MRSpectra: the example of readMRSpectra.m's help", [files], {}, [f"readmrspectra_help.mrspectra#{i}" for i in (1, 2, 3)], store("mr_help_x", help_x), [store(f"mr_help_{k}", help_rows[k]) for k in range(3)], "Raman shift", "cm^-1",
      coordinates=[[1], [2], [3]])
# A Raman export: 5 repetitions of 300 points on a measured shift axis.
shift = [float(np.float32(200 + 3.137 * k + 1e-4 * k * k)) for k in range(300)]
raman = [[float(np.float32(500 + 9000 * math.exp(-(((s - 1001) / (12 + r)) ** 2)) + 300 * r)) for s in shift] for r in range(5)]
files = mr("raman_run", [v for row in raman for v in row], {"spectraDimensions": dims([5, 300], axis=shift, labels=["Repetition", "Raman shift"], units=["index", "cm^-1"]), "instrument": {"laser": 785}})
mr_ok("MRSpectra 5 x 300 Raman shift axis with units", [files], {}, [f"raman_run.mrspectra#{i}" for i in range(1, 6)], store("mr_shift", shift), [store(f"mr_raman_{r}", raman[r]) for r in range(5)], "Raman shift", "cm^-1",
      coordinates=[[1], [2], [3], [4], [5]], labels=[f"raman_run_Repetition{r}" for r in range(1, 6)])
# One dimension: one spectrum, id the file name.
files = mr("single", [3, 6, 9, 12], {"spectraDimensions": dims([4], axis=[1, 2, 3, 4])})
mr_ok("MRSpectra one dimension: one spectrum", [files], {}, ["single.mrspectra"], store("mr_axis_1_4", [1, 2, 3, 4]), [store("mr_3_12", [3, 6, 9, 12])], "Axis1", "", labels=["single"])
# Without coordinates: the variable index.
files = mr("no_axis", [1, 2, 3, 4, 5, 6], {"spectraDimensions": dims([2, 3], labels=["Rep", "Shift"], units=["", "cm^-1"])})
mr_ok("MRSpectra without coordinates: Variable index 1..p", [files], {}, ["no_axis.mrspectra#1", "no_axis.mrspectra#2"], store("mr_index_3", [1, 2, 3]), [store("mr_123", [1, 2, 3]), store("mr_456", [4, 5, 6])], "Variable index", "index")
# peakDimensions and Dimensions.
files = mr("peaks", [1, 2, 3], {"peakDimensions": dims([3], axis=[100, 200, 300], labels=["Shift"], units=["cm^-1"])})
mr_ok("MRSpectra peakDimensions", [files], {}, ["peaks.mrspectra"], store("mr_100_300", [100, 200, 300]), ["mr_123"], "Shift", "cm^-1")
files = mr("dimensions_only", [1, 2, 3, 4, 5, 6], {"Dimensions": [2, 3]})
mr_ok("MRSpectra top-level Dimensions (the shape alone)", [files], {}, ["dimensions_only.mrspectra#1", "dimensions_only.mrspectra#2"], "mr_index_3", ["mr_123", "mr_456"], "Variable index", "index")
files = mr("shape_number", [1, 2, 3], {"spectraDimensions": {"Shape": 3, "AxesCoords": [[7, 8, 9]]}})
mr_ok("MRSpectra Shape as one number", [files], {}, ["shape_number.mrspectra"], store("mr_789", [7, 8, 9]), ["mr_123"], "Axis1", "")
# Leading coordinates given; a channel dimension with coordinates keeps them.
files = mr("leading", list(range(1, 13)), {"spectraDimensions": dims([2, 2, 3], labels=["channel", "Temperature", "Shift"], units=["", "C", "cm^-1"], coords=[[5, 6], [20.5, 37], [10, 20, 30]])})
mr_ok("MRSpectra leading coordinates given (a channel with its own)", [files], {}, [f"leading.mrspectra#{i}" for i in range(1, 5)], store("mr_10_30", [10, 20, 30]), [store(f"mr_lead_{i}", [3 * i + 1, 3 * i + 2, 3 * i + 3]) for i in range(4)], "Shift", "cm^-1",
      coordinates=[[5, 20.5], [5, 37], [6, 20.5], [6, 37]], labels=["leading_channel5_Temperature20.5", "leading_channel5_Temperature37", "leading_channel6_Temperature20.5", "leading_channel6_Temperature37"])
# Coordinates written into labels as MATLAB's string() writes numbers.
files = mr("labels_numbers", list(range(1, 7)), {"spectraDimensions": dims([2, 1, 3], labels=["Temperature", "Dose", "Shift"], coords=[[0.1 + 0.2, 1e-05], [-2.5e7], [10, 20, 30]])})
mr_ok("MRSpectra labels write coordinates as MATLAB's string()", [files], {}, ["labels_numbers.mrspectra#1", "labels_numbers.mrspectra#2"], "mr_10_30", ["mr_123", "mr_456"], "Shift", "",
      coordinates=[[0.1 + 0.2, -2.5e7], [1e-05, -2.5e7]], labels=["labels_numbers_Temperature0.3_Dose-25000000", "labels_numbers_Temperature1e-05_Dose-25000000"])
# AxesCoords as one list of numbers is one single coordinate per dimension
# (jsondecode gives a column; PATworks splits it by row).
files = mr("coords_flat", [1, 2, 3, 4, 5, 6], {"spectraDimensions": {"Shape": [2, 3], "AxesCoords": [1, 2]}})
bad("MRSpectra AxesCoords as a flat list: the last entry is one number for 3 points", "mrspectra", [files], "INVALID_METADATA")
files = mr("coords_flat_one", [4], {"spectraDimensions": {"Shape": [1], "AxesCoords": [9]}})
bad("MRSpectra AxesCoords [9] for one point: read, but one point is no axis", "mrspectra", [files], "NO_AXIS")
# PATworks takes the emptiness of the LAST AxesCoords entry but the value of the shape-th.
files = mr("coords_extra", [1, 2, 3], {"spectraDimensions": {"Shape": [3], "AxesCoords": [[7, 8, 9], [], [1]]}})
mr_ok("MRSpectra more AxesCoords than dimensions: the shape-th is the axis", [files], {}, ["coords_extra.mrspectra"], "mr_789", ["mr_123"], "Axis1", "")
files = mr("coords_extra_empty", [1, 2, 3], {"spectraDimensions": {"Shape": [3], "AxesCoords": [[7, 8, 9], []]}})
mr_ok("MRSpectra more AxesCoords than dimensions, the last empty: no axis", [files], {}, ["coords_extra_empty.mrspectra"], "mr_index_3", ["mr_123"], "Variable index", "index")
files = mr("coords_string", [1, 2, 3], {"spectraDimensions": {"Shape": [3], "AxesCoords": "none"}})
mr_ok("MRSpectra AxesCoords that is not a list is ignored", [files], {}, ["coords_string.mrspectra"], "mr_index_3", ["mr_123"], "Variable index", "index")
# Labels and Units that do not fit are replaced by the defaults.
files = mr("labels_short", [1, 2, 3], {"spectraDimensions": {"Shape": [3], "Labels": ["A", "B"], "Units": "cm", "AxesCoords": [[7, 8, 9]]}})
mr_ok("MRSpectra Labels and Units of the wrong count: defaults", [files], {}, ["labels_short.mrspectra"], "mr_789", ["mr_123"], "Axis1", "")
files = mr("labels_char", [1, 2, 3], {"spectraDimensions": {"Shape": [3], "Labels": "X", "Units": "u", "AxesCoords": [[7, 8, 9]]}})
mr_ok("MRSpectra one-character Labels and Units text for one dimension", [files], {}, ["labels_char.mrspectra"], "mr_789", ["mr_123"], "X", "u")
files = mr("units_text", list(range(1, 7)), {"spectraDimensions": {"Shape": [2, 3], "Labels": ["Rep", "Wavelength"], "Units": "nm", "AxesCoords": [[1, 2], [400, 500, 600]]}})
mr_ok("MRSpectra Units 'nm' for two dimensions: one text, the axis unit (as MATLAB reads it)", [files], {}, ["units_text.mrspectra#1", "units_text.mrspectra#2"], store("mr_400_600", [400, 500, 600]), ["mr_123", "mr_456"], "Wavelength", "nm", coordinates=[[1], [2]])
for nested, label in [([[2, 3]], "row"), ([[2], [3]], "column")]:
    files = mr(f"shape_{label}", list(range(1, 7)), {"spectraDimensions": {"Shape": nested, "AxesCoords": [[1, 2], [400, 500, 600]]}})
    mr_ok(f"MRSpectra Shape as one {label} ({json.dumps(nested)}): a vector, as jsondecode reads it", [files], {}, [f"shape_{label}.mrspectra#1", f"shape_{label}.mrspectra#2"], "mr_400_600", ["mr_123", "mr_456"], "Axis2", "")
files = mr("shape_matrix", list(range(1, 13)), {"spectraDimensions": {"Shape": [[2, 2], [1, 3]]}})
bad("MRSpectra Shape as a 2 x 2 matrix", "mrspectra", [files], "INVALID_METADATA")
files = mr("labels_text_many", list(range(1, 7)), {"spectraDimensions": {"Shape": [2, 3], "Labels": "AB"}})
bad("MRSpectra Labels as one text of as many characters as dimensions", "mrspectra", [files], "INVALID_METADATA")
# Missing variables: the union over files is dropped; keep; error.
f1 = mr("nan_first", [1, float("nan"), 3, 4, 5, 6, 7, 8], {"spectraDimensions": dims([2, 4], axis=[10, 20, 30, 40])})
f2 = mr("nan_second", [9, 10, 11, 12, 13, 14, float("inf"), 16], {"spectraDimensions": dims([2, 4], axis=[10, 20, 30, 40])})
mr_ok("MRSpectra non-finite variables of any file are dropped", [f1, f2], {}, ["nan_first.mrspectra#1", "nan_first.mrspectra#2", "nan_second.mrspectra#1", "nan_second.mrspectra#2"], store("mr_10_40", [10, 40]),
      [store("mr_14", [1, 4]), store("mr_58", [5, 8]), store("mr_9_12", [9, 12]), store("mr_13_16", [13, 16])], "Axis2", "", excluded=[1, 2])
f3 = mr("nan_one", [1, float("nan"), 3, 4, 5, 6, 7, 8, 9], {"spectraDimensions": dims([3, 3], axis=[10, 20, 30])})
mr_ok("MRSpectra exclude: the variable with NaN goes", [f3], {}, ["nan_one.mrspectra#1", "nan_one.mrspectra#2", "nan_one.mrspectra#3"], store("mr_10_30b", [10, 30]), [store("mr_13", [1, 3]), store("mr_46", [4, 6]), store("mr_79", [7, 9])], "Axis2", "", excluded=[1])
mr_ok("MRSpectra keep: NaN stays", [f3], {"missingVariables": "keep"}, ["nan_one.mrspectra#1", "nan_one.mrspectra#2", "nan_one.mrspectra#3"], "mr_10_30", [store("mr_1nan3", [1, float("nan"), 3]), "mr_456", store("mr_789b", [7, 8, 9])], "Axis2", "", excluded=[1])
bad("MRSpectra missingVariables error", "mrspectra", [f3], "NON_FINITE_VARIABLES", {"missingVariables": "error"})
f4 = mr("all_nan", [float("nan")] * 3, {"spectraDimensions": dims([1, 3], axis=[10, 20, 30])})
bad("MRSpectra nothing finite left", "mrspectra", [f4], "NO_VARIABLES")
# Several files: identical axes and units.
g1 = mr("stack_a", [1, 2, 3], {"spectraDimensions": dims([1, 1, 3], axis=[10, 20, 30], units=["", "", "cm^-1"])})
g2 = mr("stack_b", [4, 5, 6], {"spectraDimensions": dims([1, 1, 3], axis=[10, 20, 30], units=["", "", "cm^-1"])})
g3 = mr("stack_c", [4, 5, 6], {"spectraDimensions": dims([1, 1, 3], axis=[11, 21, 31], units=["", "", "cm^-1"])})
g4 = mr("stack_d", [4, 5, 6], {"spectraDimensions": dims([1, 1, 3], axis=[10, 20, 30], units=["", "", "nm"])})
mr_ok("MRSpectra two files stacked", [g1, g2], {}, ["stack_a.mrspectra", "stack_b.mrspectra"], "mr_10_30", ["mr_123", "mr_456"], "Axis3", "cm^-1", coordinates=[[1, 1], [1, 1]])
bad("MRSpectra files on another axis", "mrspectra", [g1, g3], "AXIS_MISMATCH")
bad("MRSpectra files with another unit", "mrspectra", [g1, g4], "AXIS_MISMATCH")
g5 = mr("stack_bad", [1, 2], {"spectraDimensions": dims([1, 1, 3], axis=[10, 20, 30])})
bad("MRSpectra a unit mismatch before a later file's own error", "mrspectra", [g1, g4, g5], "AXIS_MISMATCH")
bad("MRSpectra a file's own error before a later mismatch", "mrspectra", [g1, g5, g4], "SIZE_MISMATCH")
# Malformed.
mr_bad = {
    "short": ([1, 2, 3, 4, 5], {"spectraDimensions": dims([2, 3])}, None, "SIZE_MISMATCH"),
    "long": ([1, 2, 3, 4, 5, 6, 7], {"spectraDimensions": dims([2, 3])}, None, "SIZE_MISMATCH"),
    "huge_shape": ([1, 2, 3], {"spectraDimensions": dims([2 ** 40, 2 ** 20, 3])}, None, "SIZE_MISMATCH"),
    "no_dims": ([1, 2, 3], {"other": 1}, None, "INVALID_METADATA"),
    "dims_list": ([1, 2, 3], {"spectraDimensions": [dims([3])]}, None, "INVALID_METADATA"),
    "no_shape": ([1, 2, 3], {"spectraDimensions": {"Labels": ["x"]}}, None, "INVALID_METADATA"),
    "shape_zero": ([1, 2, 3], {"spectraDimensions": dims([0, 3])}, None, "INVALID_METADATA"),
    "shape_fraction": ([1, 2, 3], {"spectraDimensions": dims([1.5, 2])}, None, "INVALID_METADATA"),
    "shape_text": ([1, 2, 3], {"spectraDimensions": dims(["3"])}, None, "INVALID_METADATA"),
    "shape_empty": ([1, 2, 3], {"spectraDimensions": dims([])}, None, "INVALID_METADATA"),
    "shape_null": ([1, 2, 3], {"spectraDimensions": {"Shape": [3, None]}}, None, "INVALID_METADATA"),
    "shape_bool": ([1, 2, 3], {"spectraDimensions": {"Shape": True}}, None, "INVALID_METADATA"),
    "axis_count": ([1, 2, 3], {"spectraDimensions": dims([3], axis=[1, 2])}, None, "INVALID_METADATA"),
    "axis_nan": ([1, 2, 3], {"spectraDimensions": {"Shape": [3], "AxesCoords": [[1, None, 3]]}}, None, "INVALID_METADATA"),
    "axis_text": ([1, 2, 3], {"spectraDimensions": {"Shape": [3], "AxesCoords": ["abc"]}}, None, "INVALID_METADATA"),
    "leading_count": (list(range(1, 13)), {"spectraDimensions": dims([2, 2, 3], coords=[[0, 1, 2], [1, 2], [10, 20, 30]])}, None, "INVALID_METADATA"),
    "leading_text": (list(range(1, 13)), {"spectraDimensions": dims([2, 2, 3], coords=[["a", "b"], [1, 2], [10, 20, 30]])}, None, "INVALID_METADATA"),
    "leading_nan": (list(range(1, 13)), {"spectraDimensions": dims([2, 2, 3], coords=[[0, None], [1, 2], [10, 20, 30]])}, None, "INVALID_METADATA"),
    "leading_object": (list(range(1, 7)), {"spectraDimensions": dims([1, 2, 3], coords=[{}, [1, 2], [10, 20, 30]])}, None, "INVALID_METADATA"),
    "not_json": ([1, 2, 3], None, '{"spectraDimensions": {"Shape": [3]', "INVALID_METADATA"),
    "json_array": ([1, 2, 3], None, '[{"spectraDimensions": {"Shape": [3]}}]', "INVALID_METADATA"),
    "json_number": ([1, 2, 3], None, "3", "INVALID_METADATA"),
    # The size is checked before the coordinates, as in PATworks.
    "size_before_axis": ([1, 2], {"spectraDimensions": dims([3], axis=[1, 2])}, None, "SIZE_MISMATCH"),
    "unsorted_axis": ([1, 2, 3], {"spectraDimensions": dims([3], axis=[1, 3, 2])}, None, "AXIS_NOT_MONOTONIC"),
}
for name, (vals, meta, text, code) in mr_bad.items():
    files = mr("bad_" + name, vals, meta, text)
    bad(f"MRSpectra malformed: {name}", "mrspectra", [files], code)

# =============================================================== tidy tables


def table_ok(name, file, options, ids, axis, rows, y=None, axis_name="Variable", axis_unit="", **details):
    expect = {"ids": ids, "axis": axis, "X": rows, "axisName": axis_name, "axisUnit": axis_unit, "y": y}
    expect.update(details)
    ok(name, "table", [file], options, expect)


SPECTRA = [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6], [0.7, 0.8, 0.9]]
spectra_rows = [store(f"tab_x{i}", SPECTRA[i]) for i in range(3)]
# The PATworks test table, as MATLAB's writetable writes it.
write("tidy.csv", "SampleID,Moisture,Batch,Day,1100,1102.5,1105\nA1,2.5,lot1,1,0.1,0.2,0.3\nA2,3.1,lot1,1,0.4,0.5,0.6\nA3,2.8,lot2,2,0.7,0.8,0.9\n")
tidy_axis = store("tab_axis", [1100, 1102.5, 1105])
table_ok("table (PATworks test): response, axis name and unit", "tidy.csv", {"response": "Moisture", "axisName": "Wavelength", "axisUnit": "nm", "responseUnit": "%"}, ["A1", "A2", "A3"], tidy_axis, spectra_rows,
         y=[2.5, 3.1, 2.8], axis_name="Wavelength", axis_unit="nm", responseName="Moisture", responseUnit="%",
         samples=[{"Batch": "lot1", "Day": 1}, {"Batch": "lot1", "Day": 1}, {"Batch": "lot2", "Day": 2}], spectraColumns=["1100", "1102.5", "1105"])
table_ok("table without a response: every other column is sample information", "tidy.csv", {}, ["A1", "A2", "A3"], tidy_axis, spectra_rows,
         samples=[{"Moisture": 2.5, "Batch": "lot1", "Day": 1}, {"Moisture": 3.1, "Batch": "lot1", "Day": 1}, {"Moisture": 2.8, "Batch": "lot2", "Day": 2}])
table_ok("table: metadata lists the sample columns; sampleId '' numbers the rows", "tidy.csv", {"metadata": ["Batch"], "sampleId": ""}, ["1", "2", "3"], tidy_axis, spectra_rows,
         samples=[{"Batch": "lot1"}, {"Batch": "lot1"}, {"Batch": "lot2"}])
table_ok("table: metadata [] keeps none", "tidy.csv", {"metadata": []}, ["A1", "A2", "A3"], tidy_axis, spectra_rows, samples=[{}, {}, {}])
table_ok("table: groups from a named column", "tidy.csv", {"group": "Batch"}, ["A1", "A2", "A3"], tidy_axis, spectra_rows, groups=["lot1", "lot1", "lot2"], groupName="Batch")
# The example of readTable.m's help, as writetable writes it.
write("readtable_help.csv", "SampleID,Moisture,Batch,1100,1150,1200,1250,1300\nA1,2.5,lot1,0.1,0.2,0.3,0.2,0.1\nA2,3.1,lot2,0.2,0.3,0.4,0.3,0.2\n")
table_ok("table: the example of readTable.m's help", "readtable_help.csv", {"response": "Moisture", "axisName": "Wavelength", "axisUnit": "nm", "responseUnit": "%"}, ["A1", "A2"], store("tab_help_x", [1100, 1150, 1200, 1250, 1300]),
         [store("tab_help_1", [1 / 10, 2 / 10, 3 / 10, 2 / 10, 1 / 10]), store("tab_help_2", [2 / 10, 3 / 10, 4 / 10, 3 / 10, 2 / 10])], y=[2.5, 3.1], axis_name="Wavelength", axis_unit="nm", responseName="Moisture", responseUnit="%",
         samples=[{"Batch": "lot1"}, {"Batch": "lot2"}])
# Explicit spectrum columns without numeric names: axis 1..p.
write("named_columns.csv", "SampleID,left,right,mid\na,1,3,5\nb,2,4,6\n")
table_ok("table: spectra listed, names not numbers: axis 1..p", "named_columns.csv", {"spectra": ["left", "right"]}, ["a", "b"], store("tab_12", [1, 2]), [store("tab_13", [1, 3]), store("tab_24", [2, 4])], samples=[{"mid": 5}, {"mid": 6}])
bad("table: spectra as one text is read (then one column is no axis)", "table", ["named_columns.csv"], "NO_AXIS", {"spectra": "mid"})
# Spectrum columns anywhere, a Role column, numbers with exponents, Inf, missing cells.
write("roles.csv", 'Role,400,SampleID,"Lab, site",410,Fat,420\ncal,1e-3,s1,"Aarhus, DK",2,10.5,3\nTest,4,s2,Kolding,,11,-Inf\nvalidation,7,s3,Vejle,NA,NaN,9\n')
table_ok("table: spectrum columns not side by side, roles from { role: 'Role' }, quoted cells, missing values", "roles.csv", {"response": "Fat", "role": "Role"}, ["s1", "s2", "s3"], store("tab_400", [400, 410, 420]),
         [store("tab_r1", [1e-3, 2, 3]), store("tab_r2", [4, float("nan"), float("-inf")]), store("tab_r3", [7, float("nan"), 9])], y=[10.5, 11, float("nan")],
         roles=["calibration", "test", "test"], samples=[{"Role": "cal", "Lab, site": "Aarhus, DK"}, {"Role": "Test", "Lab, site": "Kolding"}, {"Role": "validation", "Lab, site": "Vejle"}])
table_ok("table: by default a Role column is sample information only (as in PATworks)", "roles.csv", {"response": "Fat"}, ["s1", "s2", "s3"], "tab_400", ["tab_r1", "tab_r2", "tab_r3"], y=[10.5, 11, float("nan")], roles=["calibration"] * 3,
         samples=[{"Role": "cal", "Lab, site": "Aarhus, DK"}, {"Role": "Test", "Lab, site": "Kolding"}, {"Role": "validation", "Lab, site": "Vejle"}])
table_ok("table: role '' and role null read no roles", "roles.csv", {"response": "Fat", "role": "", "metadata": []}, ["s1", "s2", "s3"], "tab_400", ["tab_r1", "tab_r2", "tab_r3"], y=[10.5, 11, float("nan")], roles=["calibration"] * 3)
table_ok("table: role null keeps Role as sample information only", "roles.csv", {"response": "Fat", "role": None, "metadata": []}, ["s1", "s2", "s3"], "tab_400", ["tab_r1", "tab_r2", "tab_r3"], y=[10.5, 11, float("nan")], roles=["calibration"] * 3)
# Semicolons with decimal commas, a decimal-comma header.
write("danish.csv", "SampleID;Fedt (%);1100,5;1101;1101,5\nP1;12,5;0,25;0,5;1\nP2;13;1,5;2;2,5\n")
table_ok("table: semicolons, decimal commas in cells and headers", "danish.csv", {"response": "Fedt (%)"}, ["P1", "P2"], store("tab_1100_5", [1100.5, 1101, 1101.5]), [store("tab_d1", [0.25, 0.5, 1]), store("tab_d2", [1.5, 2, 2.5])], y=[12.5, 13], responseName="Fedt (%)", decimalMark=",")
# "1,100" is thousands unless another name is a decimal comma (PATworks' rule).
write("thousands.csv", 'SampleID,"1,100","1,200","1,300"\nx,1,2,3\n')
table_ok("table: headers 1,100 1,200 1,300 are thousands", "thousands.csv", {}, ["x"], store("tab_1100s", [1100, 1200, 1300]), [store("tab_123", [1, 2, 3])])
write("thousands_decimal.csv", 'SampleID,"1,100","1,200","1,25"\nx,1,2,3\n')
table_ok("table: one name such as 1,25 makes every one-comma name a decimal comma", "thousands_decimal.csv", {}, ["x"], store("tab_1_1", [1.1, 1.2, 1.25]), ["tab_123"])
write("grouped.csv", 'SampleID,"1,000,000","2,000,000",3e6\nx,1,2,3\n')
table_ok("table: digits grouped by commas are thousands", "grouped.csv", {}, ["x"], store("tab_1e6", [1e6, 2e6, 3e6]), ["tab_123"])
# A tab-delimited export with a pandas index column (empty header) and CRLF.
write("tabs.txt", "\tSampleID\tBatch\t1000\t1001\r\n0\tq1\t7\t1.5\t2.5\r\n1\tq2\t8\t3.5\t4.5\r\n")
table_ok("table: tabs, CRLF, an empty-header column ignored", "tabs.txt", {}, ["q1", "q2"], store("tab_1000", [1000, 1001]), [store("tab_t1", [1.5, 2.5]), store("tab_t2", [3.5, 4.5])], samples=[{"Batch": 7}, {"Batch": 8}], ignoredColumns=1)
# A descending axis; SampleID named otherwise.
write("descending.csv", "Code,SampleID,3000,2000,1000\nk1,s1,1,2,3\nk2,s2,4,5,6\n")
table_ok("table: sampleId names another column; the other SampleID column is sample information", "descending.csv", {"sampleId": "Code", "metadata": []}, ["k1", "k2"], store("tab_3000", [3000, 2000, 1000]), ["tab_123", store("tab_456", [4, 5, 6])])
bad("table: sampleId Code with SampleID among the sample columns", "table", ["descending.csv"], "TABLE_COLUMNS", {"sampleId": "Code"})
# Errors, in PATworks' order.
write("no_spectra.csv", "SampleID,left\na,1\nb,2\n")
bad("table: no column name is a number", "table", ["no_spectra.csv"], "TABLE_NO_SPECTRA")
bad("table: spectra [] names nothing", "table", ["no_spectra.csv"], "TABLE_NO_SPECTRA", {"spectra": []})
bad("table: spectra names a missing column", "table", ["no_spectra.csv"], "TABLE_COLUMN", {"spectra": ["missing"]})
bad("table: spectra that is not text", "table", ["no_spectra.csv"], "TABLE_COLUMN", {"spectra": [1]})
bad("table: spectra SampleID is also the id", "table", ["no_spectra.csv"], "TABLE_COLUMNS", {"spectra": ["SampleID"]})
bad("table: sampleId names a missing column", "table", ["tidy.csv"], "TABLE_COLUMN", {"sampleId": "Code"})
bad("table: response names a missing column", "table", ["tidy.csv"], "TABLE_COLUMN", {"response": "Fat"})
bad("table: responseUnit without a response", "table", ["tidy.csv"], "TABLE_RESPONSES", {"responseUnit": "%"})
table_ok("table: an empty responseUnit without a response is fine", "tidy.csv", {"responseUnit": "", "metadata": []}, ["A1", "A2", "A3"], tidy_axis, spectra_rows)
bad("table: response is also a spectrum column", "table", ["tidy.csv"], "TABLE_COLUMNS", {"response": "1100"})
bad("table: metadata names a missing column", "table", ["tidy.csv"], "TABLE_COLUMN", {"metadata": ["Lot"]})
bad("table: metadata overlaps the response", "table", ["tidy.csv"], "TABLE_COLUMNS", {"response": "Moisture", "metadata": ["Moisture"]})
# Several responses: in the order given, one unit for all or one for each, as readTable's ResponseColumns and ResponseUnits.
table_ok("table: two responses, in the order given, with a unit each", "tidy.csv", {"response": ["Day", "Moisture"], "responseUnit": ["d", "%"]}, ["A1", "A2", "A3"], tidy_axis, spectra_rows,
         Y=[[1, 2.5], [1, 3.1], [2, 2.8]], responseNames=["Day", "Moisture"], responseUnits=["d", "%"], samples=[{"Batch": "lot1"}, {"Batch": "lot1"}, {"Batch": "lot2"}])
table_ok("table: two responses with one unit", "tidy.csv", {"response": ["Moisture", "Day"], "responseUnit": "%"}, ["A1", "A2", "A3"], tidy_axis, spectra_rows, Y=[[2.5, 1], [3.1, 1], [2.8, 2]], responseNames=["Moisture", "Day"], responseUnits=["%", "%"])
table_ok("table: a list of one response is that response", "tidy.csv", {"response": ["Moisture"], "responseUnit": ["%"]}, ["A1", "A2", "A3"], tidy_axis, spectra_rows, y=[2.5, 3.1, 2.8], responseName="Moisture", responseUnit="%")
write("two_responses.csv", "SampleID;Fedt (%);1100,5;Vand;1101;pH\nP1;12,5;0,25;;0,5;7\nP2;NA;1,5;81,25;2;6,5\nP3;;3;;4;\n")
table_ok("table: three responses between the spectrum columns, decimal commas, empty cells", "two_responses.csv", {"response": ["Vand", "Fedt (%)", "pH"]}, ["P1", "P2", "P3"], store("tab_1100_1101", [1100.5, 1101]),
         [store("tab_m1", [0.25, 0.5]), store("tab_m2", [1.5, 2]), store("tab_m3", [3, 4])], Y=[[float("nan"), 12.5, 7], [81.25, float("nan"), 6.5], [float("nan")] * 3], responseNames=["Vand", "Fedt (%)", "pH"], responseUnits=["", "", ""], decimalMark=",", samples=[{}, {}, {}])
write("commas_in_one_response.csv", "SampleID;Fat;Water;100;101\nP1;12,5;81;1;2\n")
table_ok("table: the decimal mark is found in any of the responses", "commas_in_one_response.csv", {"response": ["Water", "Fat"]}, ["P1"], store("tab_100_101b", [100, 101]), [store("tab_12c", [1, 2])], Y=[[81, 12.5]], responseNames=["Water", "Fat"], responseUnits=["", ""], decimalMark=",")
bad("table: a response named twice", "table", ["tidy.csv"], "TABLE_COLUMNS", {"response": ["Moisture", "Moisture"]})
bad("table: the SampleID among the responses", "table", ["tidy.csv"], "TABLE_COLUMNS", {"response": ["Moisture", "SampleID"]})
bad("table: one of the responses is not in the table", "table", ["tidy.csv"], "TABLE_COLUMN", {"response": ["Moisture", "Fat"]})
bad("table: one of the responses is text", "table", ["tidy.csv"], "TABLE_RESPONSES", {"response": ["Moisture", "Batch"]})
bad("table: units in a list without a response", "table", ["tidy.csv"], "TABLE_RESPONSES", {"responseUnit": ["", "%"]})
bad("table: three units for two responses", "table", ["tidy.csv"], "INVALID_OPTION", {"response": ["Moisture", "Day"], "responseUnit": ["%", "d", "g"]})
bad("table: a unit that is no text", "table", ["tidy.csv"], "INVALID_OPTION", {"response": ["Moisture", "Day"], "responseUnit": ["%", 1]})
write("text_spectrum.csv", "Batch,100,101\na,x,1\nb,y,2\n")
bad("table: a spectrum column with text (PATworks test)", "table", ["text_spectrum.csv"], "TABLE_SPECTRA")
write("text_response.csv", "Batch,100,101\na,3,1\nb,4,2\n")
bad("table: a text response column (PATworks test)", "table", ["text_response.csv"], "TABLE_RESPONSES", {"response": "Batch"})
bad("table: spectra checked before the response", "table", ["text_spectrum.csv"], "TABLE_SPECTRA", {"response": "Batch"})
write("duplicate_header.csv", "SampleID,100,100,101\na,1,2,3\n")
bad("table: a repeated column name", "table", ["duplicate_header.csv"], "TABLE_COLUMNS")
write("duplicate_sample_column.csv", "SampleID,Batch,Batch,100,101\na,1,2,3,4\n")
bad("table: a repeated sample column name", "table", ["duplicate_sample_column.csv"], "TABLE_COLUMNS")
write("duplicate_id.csv", "SampleID,100,101\na,1,2\na,3,4\n")
bad("table: a repeated SampleID", "table", ["duplicate_id.csv"], "DUPLICATE_ID")
write("empty_id.csv", "SampleID,100,101\na,1,2\n ,3,4\n")
bad("table: an empty SampleID", "table", ["empty_id.csv"], "INVALID_CSV")
write("bad_role.csv", "SampleID,Role,100,101\na,transfer,1,2\n")
bad("table: an unknown role", "table", ["bad_role.csv"], "UNKNOWN_ROLE", {"role": "Role"})
table_ok("table: an unknown role is fine while roles are not read", "bad_role.csv", {}, ["a"], store("tab_100_101", [100, 101]), [store("tab_12b", [1, 2])], samples=[{"Role": "transfer"}])
for cell in ["constructor", "__proto__", "toString", "hasOwnProperty"]:
    name = f"role_{cell.strip('_')}.csv"
    write(name, f"SampleID,Role,100,101\na,{cell},1,2\nb,test,3,4\n")
    bad(f"table: the role {cell!r} is unknown (no Object property lookup)", "table", [name], "UNKNOWN_ROLE", {"role": "Role"})
write("proto_column.csv", "SampleID,__proto__,constructor,100,101\na,5,x,1,2\nb,6,y,3,4\n")
table_ok("table: columns called __proto__ and constructor are sample columns like any other", "proto_column.csv", {}, ["a", "b"], "tab_100_101", ["tab_12b", store("tab_34", [3, 4])],
         samples=[{"__proto__": 5, "constructor": "x"}, {"__proto__": 6, "constructor": "y"}])
write("group_nfc.csv", "SampleID,Lot,100,101\na,Caf\u00e9,1,2\nb,Cafe\u0301,3,4\n")
table_ok("table: groups are compared after NFC normalisation", "group_nfc.csv", {"group": "Lot", "metadata": []}, ["a", "b"], "tab_100_101", ["tab_12b", "tab_34"], groups=["Caf\u00e9", "Caf\u00e9"], groupName="Lot")
bad("table: a role column that is missing", "table", ["bad_role.csv"], "TABLE_COLUMN", {"role": "Set"})
bad("table: group names a missing column", "table", ["bad_role.csv"], "TABLE_COLUMN", {"group": "Lot"})
bad("table: group is a spectrum column", "table", ["bad_role.csv"], "TABLE_COLUMNS", {"group": "100", "role": None})
write("empty_group.csv", "SampleID,Lot,100,101\na,L1,1,2\nb,,3,4\n")
bad("table: an empty group", "table", ["empty_group.csv"], "INVALID_CSV", {"group": "Lot"})
write("mixed.csv", "SampleID;100;101\na;1,5;2.5\n")
bad("table: decimal commas and points mixed", "table", ["mixed.csv"], "MIXED_DECIMALS")
write("unsorted.csv", "SampleID,100,102,101\na,1,2,3\n")
bad("table: an axis out of order", "table", ["unsorted.csv"], "AXIS_NOT_MONOTONIC")
write("one_column.csv", "SampleID,100\na,1\n")
bad("table: one spectrum column", "table", ["one_column.csv"], "NO_AXIS")
write("ragged.csv", "SampleID,100,101\na,1,2\nb,3\n")
bad("table: a short row", "table", ["ragged.csv"], "INVALID_CSV")
write("header_only.csv", "SampleID,100,101\n")
bad("table: a header and no rows", "table", ["header_only.csv"], "INVALID_CSV")
write("unclosed.csv", 'SampleID,100,101\n"a,1,2\n')
bad("table: an unclosed quote", "table", ["unclosed.csv"], "INVALID_CSV")

# --------------------------------------------------------------- manifest

manifest = {
    "generator": "tools/make_reader_fixtures.py",
    "note": "Expected values as this script encoded them; null is NaN (in arrays and y).",
    "arrays": arrays,
    "cases": cases,
}
(OUT / "expected.json").write_text(json.dumps(manifest, indent=0, separators=(",", ":"), allow_nan=False) + "\n")
total = sum(f.stat().st_size for f in OUT.iterdir())
print(f"{len(cases)} cases, {len(list(OUT.iterdir()))} files, {total} bytes in {OUT}")

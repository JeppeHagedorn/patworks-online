#!/usr/bin/env python3
"""Copy the PATworks reference cases of VIP, SR and PCR this port covers.

    python3 -I tools/extract_selection_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/patworks_selection.json, read by
crates/patworks-core/tests/feature_selection_reference.rs. (tools/extract_patworks_fixtures.py
writes the other PATworks fixtures and is left unchanged.)

Sources in the PATworks repository:
  tests/fixtures/model_selection_reference.json   ModelSelectionReferenceTest.m
      VIPSelector / SRSelector on chemotools PLS models (oracle: chemotools
      d6e26c5, IKPLS 6.1.2). "cases": the single-response regression models;
      "severalCases": the models of three responses, alone, behind a
      StandardScaler and with other rows for the selector, and the PLS-DA of
      three classes, each naming its arrays in "data".
  tests/fixtures/pls_vip_reference.json           PLSVIPAlgorithmTest.m
      NumPy NIPALS PLS1 weights and VIP (Algorithm "ikpls1" only).
  tests/fixtures/sample_diagnostics_reference.json  SampleDiagnosticsTest.m
      "PCR" block: predictions, T2 and Q of PCR(NumComponents=2).

Fixture arrays are MATLAB-packed (column-major data); they are written here
as row-major nested lists. supportIndices become 0-based.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np

SELECTION_OUTPUTS = ["featureScores", "supportMask", "supportIndices", "selectedTrain",
                     "selectedTest", "inverseTest", "modelCoef"]


def unpack(packed):
    """MATLAB-style unpack: column-major data, 1-based special-value indices."""
    values = np.array(packed["data"], dtype=float)
    for key, special in (("nanIndices", np.nan), ("positiveInfIndices", np.inf),
                         ("negativeInfIndices", -np.inf)):
        index = np.array(packed[key], dtype=int).ravel()
        if index.size:
            values[index - 1] = special
    shape = packed["shape"] or [1]
    return values.reshape(shape, order="F")


def encode(array):
    """Nested lists (row-major) with NaN written as null."""
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def is_single(case):
    return (case["modelKind"] == "regression" and case["pipelinePrefix"] == "none"
            and len(case["Ytrain"]["shape"]) == 1 and case["Xselector"]["data"] == case["Xtrain"]["data"])


def entry_of(case):
    options = json.loads(case["modelOptionsJson"])
    entry = {
        "name": case["name"],
        "selector": case["selector"],
        "numComponents": options["NumComponents"],
        "algorithm": options.get("Algorithm", 1),
        "scale": options.get("Scale", True),
        "threshold": case["threshold"],
    }
    for field in SELECTION_OUTPUTS:
        value = unpack(case[field])
        if field == "supportIndices":
            value = value - 1
        entry[field] = encode(value)
    return entry


def main() -> None:
    patworks = pathlib.Path(sys.argv[1])
    fixtures = patworks / "tests/fixtures"
    commit = subprocess.run(["git", "-C", str(patworks), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()

    selection = json.loads((fixtures / "model_selection_reference.json").read_text())
    shared = None
    cases, several, arrays = [], [], {}
    for case in selection["cases"]:
        if not is_single(case):
            # Its arrays by name, each stored once.
            names = {}
            for key in ("Xtrain", "Ytrain", "Xselector", "Xtest"):
                value = case[key]["data"] if case[key]["text"] else encode(unpack(case[key]))
                names[key] = next((name for name, known in arrays.items() if known == value), f"array{len(arrays) + 1}")
                arrays[names[key]] = value
            several.append({"modelKind": case["modelKind"], "pipelinePrefix": case["pipelinePrefix"],
                            "data": names, **entry_of(case)})
            continue
        data = {key: case[key]["data"] for key in ("Xtrain", "Ytrain", "Xtest")}
        if shared is None:
            shared = data
        # Every such case uses the same data, stored once.
        assert data == shared, case["name"]
        cases.append(entry_of(case))
    first = next(c for c in selection["cases"] if is_single(c))

    vip = json.loads((fixtures / "pls_vip_reference.json").read_text())
    diagnostics = json.loads((fixtures / "sample_diagnostics_reference.json").read_text())
    pcr = diagnostics["PCR"]

    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "modelSelection": {
            "file": "tests/fixtures/model_selection_reference.json",
            "test": "tests/ModelSelectionReferenceTest.m (FeatureScores AbsTol 1e-8 RelTol 1e-8; "
                    "Coef AbsTol 2e-10 RelTol 2e-9; selections exact; SRSelector with Center=false)",
            "generator": selection["metadata"],
            "totalCases": len(selection["cases"]),
            "Xtrain": encode(unpack(first["Xtrain"])),
            "Ytrain": encode(unpack(first["Ytrain"])),
            "Xtest": encode(unpack(first["Xtest"])),
            "cases": cases,
            "arrays": arrays,
            "severalCases": several,
        },
        "plsVip": {
            "file": "tests/fixtures/pls_vip_reference.json",
            "test": "tests/PLSVIPAlgorithmTest.m (XWeights and VIP AbsTol 1e-10, mean(VIP^2) = 1 AbsTol 1e-12)",
            "X": vip["X"], "y": vip["y"], "NumComponents": vip["NumComponents"],
            "XWeights": vip["XWeights"], "VIP": vip["VIP"],
            "SIMPLSDirectionVIP": vip["SIMPLSDirectionVIP"],
        },
        "pcrDiagnostics": {
            "file": "tests/fixtures/sample_diagnostics_reference.json",
            "test": "tests/SampleDiagnosticsTest.m pcrMatchesIndependentReference (RelTol 1e-8, AbsTol 1e-12)",
            "X": diagnostics["X"], "y": diagnostics["y"],
            "NumCalibration": diagnostics["NumCalibration"],
            "NumComponents": pcr["NumComponents"],
            "Predicted": pcr["Predicted"], "T2": pcr["T2"], "Q": pcr["Q"],
        },
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/patworks_selection.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes): {len(cases)} selector cases of one response, "
          f"{len(several)} of several, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

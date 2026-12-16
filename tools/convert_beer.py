#!/usr/bin/env python3
"""Convert the PATworks beer study (MAT v5) to JSON for the browser and tests.

    python3 tools/convert_beer.py /path/to/patworks

Reads +patworks/+datasets/data/studies/beer.mat, checks its SHA-256 against
the PATworks catalogue, and writes web/data/beer.json. Values are written with
Python's shortest round-trip repr, so every float64 survives unchanged.
"""
import hashlib
import json
import pathlib
import sys

import scipy.io

EXPECTED_SHA256 = "a07c00fb7a3938e0a7e2359cbc9e8bfefb1902b5dbc8a0430ff2fe2f7a35120f"


def main() -> None:
    patworks = pathlib.Path(sys.argv[1])
    source = patworks / "+patworks/+datasets/data/studies/beer.mat"
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != EXPECTED_SHA256:
        raise SystemExit(f"beer.mat checksum {digest} differs from the PATworks catalogue")
    study = scipy.io.loadmat(source)["study"][0, 0]
    out = {
        "name": "beer",
        "description": "Visible/near-infrared spectra of 60 beers and their original extract",
        "citation": (
            "L. Nørgaard, A. Saudland, J. Wagner, J. P. Nielsen, L. Munck and S. B. Engelsen (2000). "
            "Interval Partial Least-Squares Regression (iPLS): A Comparative Chemometric Study with an "
            "Example from Near-Infrared Spectroscopy. Applied Spectroscopy 54(3), 413-419."
        ),
        "doi": "https://doi.org/10.1366/0003702001949500",
        "credit": "Lars Nørgaard, University of Copenhagen Chemometrics (formerly KVL); extract reference values: Carlsberg A/S",
        "source": "PATworks +patworks/+datasets/data/studies/beer.mat (original iToolbox nirbeer.mat)",
        "sourceSha256": digest,
        "axisName": "Wavelength",
        "axisUnit": "nm",
        "responseName": "Original extract",
        "responseUnit": "% Plato",
        "axis": study["XAxis"].ravel().tolist(),
        "calibration": {"X": study["X"].tolist(), "y": study["y"].ravel().tolist()},
        "test": {"X": study["XTest"].tolist(), "y": study["yTest"].ravel().tolist()},
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "web/data/beer.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    cal, test = study["X"].shape, study["XTest"].shape
    print(f"wrote {target} ({target.stat().st_size} bytes): calibration {cal}, test {test}")


if __name__ == "__main__":
    main()

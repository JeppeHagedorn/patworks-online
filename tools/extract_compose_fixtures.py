#!/usr/bin/env python3
"""Copy the PATworks reference cases of ColumnTransformer, FeatureUnion and PCA.

    python3 -I tools/extract_compose_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/compose_patworks.json, read by
crates/patworks-core/tests/compose_patworks.rs.

Source: tests/fixtures/ecosystem_reference.json of the PATworks repository
(oracle: scikit-learn), read there by tests/EcosystemCompanionTest.m. Its
"scaler" block (MinMaxScaler) is covered by the scaler fixtures. The arrays
are plain nested lists, one list per row, and are copied as they are. The
tolerances are those of the MATLAB test.
"""
import json
import pathlib
import subprocess
import sys


def main() -> None:
    patworks = pathlib.Path(sys.argv[1])
    source = json.loads((patworks / "tests/fixtures/ecosystem_reference.json").read_text())
    commit = subprocess.run(["git", "-C", str(patworks), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "PATworks tests/fixtures/ecosystem_reference.json",
        "commit": commit,
        "X": source["X"],
        "XTest": source["XTest"],
        # makeColumns() of the test: centring on columns 0, 2, 4, limits
        # [-1, 1] on 1 and 3, the rest passed on.
        "columns": {**source["columns"], "absTol": 3e-13},
        "union": {**source["union"], "absTol": 3e-13},
        "pcaCases": source["pcaCases"],
        "pcaTol": {"components": 3e-12, "variance": 2e-12, "scores": 2e-11},
        "fractionCount": source["fractionCount"],
    }
    path = pathlib.Path(__file__).parents[1] / "crates/patworks-core/tests/fixtures/compose_patworks.json"
    path.write_text(json.dumps(out) + "\n")
    print(f"wrote {path}: {len(out['pcaCases'])} PCA cases, commit {commit[:7]}")


if __name__ == "__main__":
    main()

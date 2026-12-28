#!/usr/bin/env python3
"""Copy the PATworks reference cases this port covers into one small JSON.

    python3 tools/extract_patworks_fixtures.py /path/to/patworks

PATworks checks its MATLAB code against these Python-generated oracles
(chemotools, IKPLS 6.1.2, scikit-learn). Running the Rust port against the
same cases, with the tolerances of the PATworks tests, shows parity with
PATworks' own conformance suite without needing MATLAB.

Sources in the PATworks repository:
  tests/fixtures/upstream_reference.json   case "snv"        (ReferenceTest.m)
                                           and every case of a ported
                                           preprocessing class, written to
                                           upstream_preprocessing.json
  tests/fixtures/models_reference.json     PLS1 cases        (ModelsReferenceTest.m)
  tests/fixtures/ecosystem_reference.json  PCA, Solver=full  (EcosystemCompanionTest.m)
"""
import json
import pathlib
import subprocess
import sys

import numpy as np

PLS_CASES = [
    "univariate_alg1_centered",
    "univariate_alg1_scaled",
    "univariate_alg2_centered",
    "univariate_alg2_scaled",
    "rank_deficient_alg1",
    "constant_response",
    "constant_predictors",
]
# Preprocessing classes ported to crates/patworks-core/src/preprocess.rs.
# Every upstream_reference.json case of these classes goes into
# tests/fixtures/upstream_preprocessing.json (tests/upstream_reference.rs).
PREPROCESSING_CLASSES = [
    "SNV", "MSC", "SavGol", "NorrisWilliamsDerivative", "PolynomialBaseline", "LinearBaseline",
    "VectorNormalizer", "RangeNormalizer", "StandardScaler", "ParetoScaler", "MeanCenter",
    "NonNegativeClip", "MeanFilter", "MedianFilter", "IntensityConverter", "IndexSelector",
    "RangeSelector",
    # Batch 5, baselines and Raman preprocessing (HampelFilter has no case).
    "AsLS", "ArPLS", "AirPLS", "WhittakerFilter", "EMSC", "RNV", "RubberbandBaseline",
    "HampelFilter", "BandNormalizer", "PeakNormalizer",
]
CASE_FIELDS = ["name", "matlabClass", "options", "Xtrain", "Xtest", "absoluteTolerance",
               "expectedTrain", "expectedTest"]

# Outlier detectors ported to crates/patworks-core/src/outliers.rs, on the
# models ported so far (PCA, PLS, PLS-DA of text labels; the numeric ones are
# StudentizedResiduals' alone).
OUTLIER_DETECTORS = ["HotellingT2", "QResiduals", "DModX", "Leverage"]
OUTLIER_FIELDS = ["Xtrain", "Ytrain", "Xcal", "Ycal", "Xtest", "criticalValue", "calStats", "testStats",
                  "fitStats", "trainSSE"]

PLS_FIELDS = [
    "Xtrain", "Ytrain", "Xtest", "prediction", "allPredictions", "trainXScores", "testXScores",
    "xWeights", "xLoadings", "xRotations", "yLoadings", "coef", "xMean", "yMean", "xStd", "yStd",
    "componentCoefficients", "explainedX", "explainedY",
]


def unpack(packed):
    """MATLAB-style unpack: column-major data, 1-based special-value indices; text as it is."""
    if packed["text"]:
        return np.array(packed["data"], dtype=object)
    values = np.array(packed["data"], dtype=float)
    for key, special in (("nanIndices", np.nan), ("positiveInfIndices", np.inf), ("negativeInfIndices", -np.inf)):
        index = np.array(packed[key], dtype=int).ravel()
        if index.size:
            values[index - 1] = special
    shape = packed["shape"] or [1]
    return values.reshape(shape, order="F")


def encode(array):
    """Nested lists with NaN written as null (JSON has no NaN)."""
    if array.dtype == object:
        return array.tolist()
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def main() -> None:
    patworks = pathlib.Path(sys.argv[1])
    fixtures = patworks / "tests/fixtures"
    commit = subprocess.run(["git", "-C", str(patworks), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()

    upstream = json.loads((fixtures / "upstream_reference.json").read_text())
    snv = next(case for case in upstream["cases"] if case["name"] == "snv")

    models = json.loads((fixtures / "models_reference.json").read_text())
    pls = []
    for case in models["cases"]:
        if case["name"] not in PLS_CASES:
            continue
        options = json.loads(case["optionsJson"])
        entry = {
            "name": case["name"],
            "numComponents": options["NumComponents"],
            # ModelsReferenceTest: fixtures without Scale were generated with autoscaling.
            "scale": options.get("Scale", True),
            "maxStableComponents": case["maxStableComponents"],
        }
        for field in PLS_FIELDS:
            entry[field] = encode(np.squeeze(unpack(case[field])) if field == "componentCoefficients"
                                  else unpack(case[field]))
        pls.append(entry)

    ecosystem = json.loads((fixtures / "ecosystem_reference.json").read_text())
    pca = next(case for case in ecosystem["pcaCases"] if case["solver"] == "full" and not case["whiten"])

    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "generators": {
            "models": models["metadata"],
            "upstream": {k: v for k, v in upstream["metadata"].items() if k != "caseCount"},
            "ecosystem": ecosystem["pythonDependencies"],
        },
        "snv": {
            "absoluteTolerance": snv["absoluteTolerance"],
            "Xtrain": snv["Xtrain"], "Xtest": snv["Xtest"],
            "expectedTrain": snv["expectedTrain"], "expectedTest": snv["expectedTest"],
        },
        "pls": {"absoluteTolerance": 2e-10, "relativeTolerance": 2e-9, "cases": pls},
        "pca": {
            "numComponents": 3,
            "X": ecosystem["X"], "XTest": ecosystem["XTest"],
            "components": pca["components"], "variance": pca["variance"], "ratio": pca["ratio"],
            "noise": pca["noise"], "transformed": pca["transformed"], "reconstructed": pca["reconstructed"],
        },
    }
    ported = {"patworks.preprocessing." + name for name in PREPROCESSING_CLASSES}
    cases = []
    for case in upstream["cases"]:
        if case["matlabClass"] in ported:
            entry = {field: case.get(field, upstream.get(field)) for field in CASE_FIELDS}
            entry["absoluteTolerance"] = case.get("absoluteTolerance", 1e-10)
            cases.append(entry)
    preprocessing = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "file": "tests/fixtures/upstream_reference.json",
        "test": "tests/ReferenceTest.m (AbsTol per case, RelTol 1e-8)",
        "generator": {k: v for k, v in upstream["metadata"].items() if k != "caseCount"},
        "totalCases": len(upstream["cases"]),
        "portedClasses": PREPROCESSING_CLASSES,
        "cases": cases,
    }
    fixture_dir = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures"

    outliers = json.loads((fixtures / "outliers_reference.json").read_text())
    outlier_cases = []
    for case in outliers["cases"]:
        if case["modelKind"] not in ("pca", "pls", "plsda") or case["detectorKind"] not in OUTLIER_DETECTORS:
            continue
        entry = {
            "name": case["name"],
            "modelKind": case["modelKind"],
            "detectorKind": case["detectorKind"],
            "modelOptions": json.loads(case["modelOptionsJson"]),
            "detectorOptions": json.loads(case["detectorOptionsJson"]),
            "prefix": json.loads(case["prefixJson"]),
            "numSamples": case["numSamples"],
            "numComponents": case["numComponents"],
            "numModelFeatures": case["numModelFeatures"],
        }
        for field in OUTLIER_FIELDS:
            value = unpack(case[field])
            entry[field] = encode(value if value.ndim > 1 else value.ravel())
        outlier_cases.append(entry)
    (fixture_dir / "outliers_reference.json").write_text(json.dumps({
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "file": "tests/fixtures/outliers_reference.json",
        "test": "tests/OutliersReferenceTest.m (AbsTol 2e-9, RelTol 5e-9; PATworks departures applied)",
        "generator": outliers["metadata"],
        "totalCases": len(outliers["cases"]),
        "cases": outlier_cases,
    }, separators=(",", ":")))
    print(f"wrote outliers_reference.json: {len(outlier_cases)} of {len(outliers['cases'])} cases")
    (fixture_dir / "upstream_preprocessing.json").write_text(json.dumps(preprocessing, separators=(",", ":")))
    print(f"wrote upstream_preprocessing.json: {len(cases)} of {len(upstream['cases'])} cases")

    target = fixture_dir / "patworks_reference.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target} ({target.stat().st_size} bytes): {len(pls)} PLS cases, PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

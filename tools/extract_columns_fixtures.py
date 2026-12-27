#!/usr/bin/env python3
"""Copy what PATworks' tests state of the steps that read columns about the
samples into one fixture.

    python3 -I tools/extract_columns_fixtures.py /path/to/patworks

LoadingSpaceStandardizationTest.m is on spectra made by formulas, which
tools/check_columns.mjs writes again, and so are the pipelines with a
MetadataFunctionTransformer; this script records their numbers, the
settings, limits and identifiers. What the tests state of either without a
pipeline is in adaptation_patworks.json, held by the engine's own
functions (tools/check_adaptation.mjs). Every case quotes MATLAB lines that
must occur verbatim in the test (their line numbers are recorded), so an
upstream change stops the script instead of leaving a stale fixture.

Not transcribed: a wrong text for TemperatureField ("not a name"): here a
column may have any name, so only an empty one is refused. A reference
spectrum among the metadata (divideByReference with [1 2 3], the static
`reference` of the searches' tests): the step reads one value per row; a
function of one's own holds such a spectrum itself. Validate=false on input
that is no matrix, and transform without fit: a pipeline has neither.

Samples and folds are 0-based here, 1-based in the quoted lines.

Writes crates/patworks-core/tests/fixtures/columns_patworks.json, read by
tools/check_columns.mjs.
"""
import json
import pathlib
import re
import subprocess
import sys

COMMIT = "004e1f4"


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        heads = [k for k, line in enumerate(self.lines) if line.strip().startswith("function ")]
        start = next((k for k in heads if re.search(rf"\b{test}\s*(\(|$)", self.lines[k])), None)
        if start is None:
            sys.exit(f"{self.name}: {test} not found")
        end = next((k for k in heads if k > start), len(self.lines))
        found = []
        for snippet in snippets:
            hit = next((k for k in range(start, end) if snippet in self.lines[k]), None)
            if hit is None:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hit + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def lss_cases(root):
    t = Source(root, "LoadingSpaceStandardizationTest.m")
    return {
        "spectra": {
            "source": t.pin("modelSpectra", "w = linspace(0, 1, 60);", "P0 = [g(0.25, 0.10); g(0.55, 0.14); g(0.80, 0.08)];",
                            "P2 = 0.05*[g(0.25, 0.20); -g(0.55, 0.25); g(0.80, 0.15)];", "u = (temperature(:) - 40)/20;",
                            "X = S*P0 + (u.*S)*P1 + (u.^2.*S)*P2;"),
            "scores": t.pin("modelScores", "S = 0.6 + 0.35*sin(1.3*(1:count).'.*(1:3) + 0.7*(1:3) + phase);"),
        },
        "pipeline": {
            "source": t.pin("pipelineStepIsFittedInsideEveryFold", "d = designedSet(6, [20 30 45 60], false, 1.1);", "S = modelScores(24, 0);",
                            "temperature = 20 + 40*(0.5 + 0.5*sin(2.1*(1:24).'));", "patworks.adaptation.LoadingSpaceStandardization(NumComponents=3), ...",
                            "patworks.regression.PLS(NumComponents=3)});", "folds = repmat((1:4).', 6, 1);", "newScores = modelScores(12, 0.4);",
                            "newTemperature = 20 + 40*(0.5 + 0.5*cos(1.7*(1:12).'));", "testCase.verifyEqual(predicted, newScores(:, 1), AbsTol=1e-6);",
                            "% NumPy port: RMSECV 0.0134 without the correction.", "testCase.verifyGreaterThan(raw.Score, 0.005);",
                            "testCase.verifyLessThan(cv.Score, 1e-6);", "'patworks:adaptation:MissingTemperature');"),
            "design": {"samples": 6, "levels": [20, 30, 45, 60], "phase": 1.1}, "calibration": {"rows": 24, "phase": 0}, "newRows": {"rows": 12, "phase": 0.4},
            "numComponents": 3, "plsComponents": 3, "folds": 4, "predicted": 1e-6, "rmsecvBelow": 1e-6, "uncorrectedAbove": 0.005, "withoutTemperature": "patworks:adaptation:MissingTemperature",
        },
        "own": {
            "source": t.pin("spectralDataDesignIsCrossValidatedBySample", "d = designedSet(8, [20 30 45 60], false, 0.2);", "wavelengths = linspace(1100, 2200, 60);",
                            "testCase.verifyEqual(out.Axis, wavelengths);", "modelSpectra(S(d.ids, :), repmat(37.5, 32, 1), false), AbsTol=1e-10);",
                            "FoldIDs=mod(d.ids - 1, 4) + 1, Metadata=metadata, NJobs=1);", "testCase.verifyLessThan(cv.Score, 1e-6);"),
            "design": {"samples": 8, "levels": [20, 30, 45, 60], "phase": 0.2}, "axis": [1100, 2200], "reference": 37.5, "tolerance": 1e-10, "folds": 4, "rmsecvBelow": 1e-6,
        },
        "renamed": {
            "source": t.pin("externalBlockGivesTheSameModel", 'NumComponents=3, TemperatureField="Pressure"), calibration, ...', 'testCase.verifyEqual(external.DesignSource, "XExternal");',
                            "testCase.verifyEqual(external.Coefficients, own.Coefficients, AbsTol=1e-12);", "transform(own, calibration, Metadata=struct('Temperature', [22 31 40 49 58].')), ...",
                            "Metadata=struct('Temperature', 40)), 'patworks:adaptation:MissingTemperature');"),
            "calibration": {"rows": 5, "phase": 0, "temperatures": [22, 31, 40, 49, 58]}, "column": "Pressure", "designSource": "XExternal", "tolerance": 1e-12,
        },
        "extrapolation": {
            "source": t.pin("temperaturesOutsideTheDesignedRangeFollowExtrapolation", "S = modelScores(3, 0.9);", "temperature = [15; 45; 70];",
                            "NumComponents=3, ReferenceTemperature=45, Extrapolation=mode), ...", "'patworks:adaptation:TemperatureOutOfRange');",
                            "modelSpectra(S, repmat(45, 3, 1), false), AbsTol=1e-10);", "testCase.verifyEqual(inside, X(2, :));"),
            "rows": {"rows": 3, "phase": 0.9, "temperatures": [15, 45, 70]}, "reference": 45, "tolerance": 1e-10, "inside": 1, "error": "patworks:adaptation:TemperatureOutOfRange",
        },
        "refusals": {
            "source": t.pin("invalidDesignsRaiseAdaptationErrors", "'patworks:adaptation:MissingTemperature');", "'patworks:adaptation:MissingSampleIDs');",
                            "[NaN; d.temperature(2:end)])), 'patworks:adaptation:InvalidTemperature');", "string(d.temperature))), 'patworks:adaptation:InvalidTemperature');",
                            "'patworks:adaptation:TemperatureSize');", "[NaN; d.ids(2:end)])), 'patworks:adaptation:InvalidSampleIDs');", "'patworks:adaptation:SampleIDsSize');",
                            "'patworks:adaptation:IncompleteDesign');", "two = designedSet(6, [20 60], false, 1.1);", "'patworks:adaptation:TooFewLevels');", "NumComponents=4), d.X, Metadata=metadata), ...",
                            "'patworks:adaptation:TooManyComponents');", "NumComponents=3, ReferenceTemperature=70), d.X, Metadata=metadata), ...", "'patworks:adaptation:ReferenceOutOfRange');",
                            "testCase.verifyError(@() fit(template, calibration(:, 1:50), Metadata=external), ...", "'patworks:adaptation:ExternalWidth');"),
            "tooManyComponents": 4, "reference": 70, "twoLevels": [20, 60], "narrower": 50,
        },
        "options": {
            "source": t.pin("constructorValidatesOptions", 'Extrapolation="clip"), \'MATLAB:validators:mustBeMember\');', "NumComponents=0), 'MATLAB:validators:mustBePositive');",
                            "PolynomialOrder=0), 'MATLAB:validators:mustBePositive');", "LevelTolerance=-1), 'MATLAB:validators:mustBeNonnegative');",
                            "ReferenceTemperature=Inf), 'MATLAB:validators:mustBeFinite');", "'ReferenceTemperature', [20 30]), \"MATLAB:validators:\"));"),
            "refused": [{"extrapolation": "clip"}, {"numComponents": 0}, {"polynomialOrder": 0}, {"levelTolerance": -1}, {"referenceTemperature": [20, 30]}],
        },
    }


def metadata_cases(root):
    a = Source(root, "AdaptationTest.m")
    s = Source(root, "PipelineSearchTest.m")
    m = Source(root, "MonteCarloSuiteTest.m")
    return {
        "helpers": {
            "source": {"values": {"file": a.name, "lines": [k + 1 for k, line in enumerate(a.lines[:26]) if "'value'" in line]},
                       "test": a.pin("predefinedMetadataFunctionsUseRawFieldNames", "actual = template.fitTransform([1 2 3; 4 5 6], Metadata=metadata);",
                                     "testCase.verifyEqual(actual, helperCase.expected, AbsTol=1e-12);")},
            "X": [[1, 2, 3], [4, 5, 6]], "tolerance": 1e-12,
            "cases": [{"func": "subtractReference", "key": "reference", "values": [0.5, 1], "expected": [[0.5, 1.5, 2.5], [3, 4, 5]]},
                      {"func": "scaleByFactor", "key": "factor", "values": [2, 3], "expected": [[2, 4, 6], [12, 15, 18]]},
                      {"func": "addOffset", "key": "offset", "values": [2, 2], "expected": [[3, 4, 5], [6, 7, 8]]}],
        },
        "declaredOnly": {
            "source": a.pin("customFunctionReceivesOnlyDeclaredMetadata", 'Func=@(X, m) X + m.offset + 100*isfield(m, \'ignored\'), MetadataFields="offset");',
                            "Metadata=struct('offset', 2, 'ignored', 7));", "testCase.verifyEqual(actual, [3 4], AbsTol=1e-12);"),
            "X": [[1, 2]], "offset": [2], "ignored": [7], "expected": [[3, 4]], "tolerance": 1e-12,
        },
        "refusals": {
            "source": [a.pin("missingRequestedMetadataFailsDuringTransformation", "Metadata=struct('Offset', 3)), ...", "'patworks:adaptation:MissingMetadata');"),
                       a.pin("callableMetadataDeclarationIsCheckedDuringFitting", 'Func="subtractReference", MetadataFields="offset");', "'patworks:adaptation:FunctionSignature');"),
                       a.pin("duplicateMetadataNamesAreRejected", 'MetadataFields=["offset" "offset"]);', "'patworks:adaptation:MetadataNames');"),
                       a.pin("reservedMetadataNamesAreRejected", 'Func=@(X, m) X, MetadataFields="X");', "'patworks:adaptation:MetadataNames');"),
                       a.pin("referenceDivisionRejectsZeroValues", "patworks.adaptation.divideByReference([1 2], [1 0]), ...", "'patworks:adaptation:ZeroReference');")],
            "missing": "patworks:adaptation:MissingMetadata", "signature": "patworks:adaptation:FunctionSignature", "names": "patworks:adaptation:MetadataNames", "zero": "patworks:adaptation:ZeroReference",
        },
        "search": {
            "source": [s.pin("searchSlicesRowMetadataAndKeepsStaticReferencesUnchanged", "factors = 1+(1:12).'/10;", "X = base.*factors;", "testCase.verifyLessThan(result.BestScore,1e-10);", "y,AbsTol=1e-10);"),
                       s.pin("regressionData", "x = (-5.5:5.5).';", "X = [x sin((1:12).')];", "y = 2*X(:,1)+4*X(:,2)+3;", "folds = repmat((1:3).',4,1);"),
                       s.pin("correctMetadata", "corrected = X./metadata.factor;")],
            "rows": 12, "folds": 3, "components": 2, "bestScoreBelow": 1e-10, "tolerance": 1e-10,
        },
        "propagation": {
            "source": m.pin("propagateSpectralUncertaintyTilesPerRowMetadata", "wn = linspace(900, 1700, 60);", "c = linspace(1, 10, 20).';", "X = c * exp(-((wn - 1300)/45).^2) + 0.01*sin((1:20).' * (1:60));",
                            "factor = 1 + 0.1*(1:20).';", 'patworks.adaptation.MetadataFunctionTransformer(Func="scaleByFactor", ...', "patworks.regression.PLS(NumComponents=2)});", "rows = 1:5;",
                            "Axis=wn, NoiseSD=1e-9, NumSimulations=40, Seed=3, ...", "testCase.verifyEqual(rep.NominalPrediction, nominal, AbsTol=1e-10);", "testCase.verifyEqual(rep.MonteCarloMean, nominal, AbsTol=1e-6);",
                            "X(rows, :), NoiseSD=0.01, NumSimulations=20, ...", "Metadata=struct('other', 1)), 'patworks:adaptation:MissingMetadata');"),
            "rows": 20, "cols": 60, "predicted": 5, "options": {"noiseSD": 1e-9, "numSimulations": 40, "seed": 3}, "nominal": 1e-10, "mean": 1e-6, "missing": "patworks:adaptation:MissingMetadata",
        },
    }


def group_cases(root):
    c = Source(root, "CenteringScalingTest.m")
    labels = "patworks:preprocessing:MissingGroupLabels"
    return {
        "within": {
            "source": c.pin("withinGroupCenterPreservesKnownOffsets", "X = [1 3;3 1;5 11;7 13];", "labels = struct('Batch',[1;1;3;3]);", 'GroupCenter(MetadataField="Batch").fit(X,Metadata=labels);',
                            "testMetadata = struct('Batch',[3;1]);", "Y = f.transform([7 13;4 1],Metadata=testMetadata);", "t.verifyEqual(Y,[1 1;2 -1]);", "Metadata=struct('Batch',2)),'patworks:preprocessing:UnseenGroup');",
                            "t.verifyError(@() f.transform([8 8]),'patworks:preprocessing:MissingGroupLabels');"),
            "column": "Batch", "X": [[1, 3], [3, 1], [5, 11], [7, 13]], "groups": [1, 1, 3, 3], "new": [[7, 13], [4, 1]], "newGroups": [3, 1], "expected": [[1, 1], [2, -1]],
            "unseen": {"X": [[8, 8]], "groups": [2], "identifier": "patworks:preprocessing:UnseenGroup"}, "missing": labels,
        },
        "unseen": {
            "source": c.pin("unseenGroupCanUseAnExplicitCalibrationCentroid", 'GroupCenter(UnseenGroup="centroid").fit([1 3;3 1;10 10], ...', "Metadata=struct('GroupLabels',[1;1;3]));", "t.verifyEqual(f.transform([8 9],Metadata=struct('GroupLabels',2)),[2 3]);"),
            "X": [[1, 3], [3, 1], [10, 10]], "groups": [1, 1, 3], "new": [[8, 9]], "newGroups": [2], "expected": [[2, 3]],
        },
        "centroid": {
            "source": c.pin("centroidWeightsClassesAndPoolsWithinClassVariation", "X = [1 3;3 1;9 5;12 5;15 5];", '["a";"a";"b";"b";"b"]', 'GroupCenter(Mode="centroid",PooledScale=true)', "expectedScale = sqrt([20 2]/3);", "t.verifyEqual(f.Centroid,[7 3.5]);",
                            "t.verifyEqual(f.Scale,expectedScale,AbsTol=1e-13);", "t.verifyEqual(f.transform([8 2]),[1 -1.5]./expectedScale,AbsTol=1e-12);"),
            "X": [[1, 3], [3, 1], [9, 5], [12, 5], [15, 5]], "groups": ["a", "a", "b", "b", "b"], "centroid": [7, 3.5], "scaleSquared": [20 / 3, 2 / 3], "new": [[8, 2]], "expectedTimesScale": [[1, -1.5]], "scaleTolerance": 1e-13, "tolerance": 1e-12,
        },
        "crossValidation": {
            "source": c.pin("crossValidationSlicesGroupMetadataInTrainAndPrediction", 'instruments = ["A";"B";"A";"B";"A";"B";"A";"B"];', "X = [(1:8)',mod((1:8)',3)+2];", "patworks.regression.PLS(NumComponents=1,Scale=false)});", "FoldIDs=[1;1;1;1;2;2;2;2]",
                            "Steps{1}.GroupMeans,[mean(X([5 7],:));mean(X([6 8],:))]);", "Steps{1}.GroupMeans,[mean(X([1 3],:));mean(X([2 4],:))]);", "t.verifyTrue(all(isfinite(r.OutOfFoldPredictions)));"),
            "column": "Instrument", "X": [[k, k % 3 + 2] for k in range(1, 9)], "groups": list("ABABABAB"), "folds": [1, 1, 1, 1, 2, 2, 2, 2],
            "meansOf": [[[5, 7], [6, 8]], [[1, 3], [2, 4]]],
        },
        "refusals": {
            "source": {"file": "+patworks/+preprocessing/GroupCenter.m", "note": "InvalidMetadataField: a MetadataField that names no field"},
            "invalidField": "patworks:preprocessing:InvalidMetadataField",
        },
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    if not commit.startswith(COMMIT):
        sys.exit(f"PATworks is at {commit[:7]}; the cases are pinned to {COMMIT}")
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "lss": lss_cases(root),
        "metadata": metadata_cases(root),
        "groups": group_cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/columns_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

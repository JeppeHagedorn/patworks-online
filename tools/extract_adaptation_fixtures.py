#!/usr/bin/env python3
"""Copy PATworks' reference cases of the wave-7 adaptation group into one JSON.

    python3 -I tools/extract_adaptation_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/adaptation_patworks.json, read by
crates/patworks-core/tests/adaptation_reference.rs and tools/check_adaptation.mjs.

Sources in the PATworks repository (commit 432f9a3), all hand cases written
into its MATLAB tests: AdvancedTransferTest.m, AuditModelFixesTest.m and
AxisAndBugFixesTest.m (TOP, DOP, CCA, registration edges),
LoadingSpaceStandardizationTest.m, RegistrationHandoffExpansionTest.m,
PiecewiseRegistrationTest.m, KernelTwoSampleTest.m, VariogramTest.m,
NetAnalyteSignalTest.m, ReferenceRunTest.m (replayReferenceRun; Component and
LibraryVariables written 0-based, as the JavaScript API takes them) and
AdaptationTest.m (MetadataFunctionTransformer, checkMetadataFunction), plus tests/fixtures/metadata_validation_reference.json
(checkMetadataFunction against chemotools d6e26c5, read by
MetadataValidationReferenceTest.m).

Each case quotes MATLAB lines that must occur verbatim in its test function
(line numbers recorded); if one is gone the script stops, so a changed
upstream test cannot leave a stale fixture. Expected values are the tests'
own expressions (closed forms and model spectra) evaluated with NumPy, with
the tests' tolerances. RandStream("twister" or "mt19937ar", Seed=s) with
rand is NumPy's RandomState(s).random_sample, filled column-major. Tests
whose data come from randn (AdvancedTransferTest's pairedInstruments,
NetAnalyteSignalTest's stochastic case) cannot be reproduced without MATLAB:
their assertions are recorded as "properties" and checked on the same
construction drawn by NumPy (tools/make_adaptation_reference.py).

Fixture arrays are row-major nested lists; NaN is written as null. A
large matrix that recurs (an LSS designed set) is written once in "shared"
and an "X" refers to it as {"ref": index}.
"""
import json
import math
import pathlib
import re
import subprocess
import sys

import numpy as np
from scipy import integrate

NAN = float("nan")


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines)
                      if re.search(rf"^\s*function\b.*\b{test}\(", line)), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def enc(array):
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def rand_stream(seed):
    stream = np.random.RandomState(seed)

    def rand(m, n):
        return stream.random_sample(m * n).reshape((m, n), order="F")
    return rand


# ------------------------------------------------------------ transfer

def affine_standards():
    offsets = np.arange(2, 7, dtype=float)
    profile = np.arange(1, 6, dtype=float)
    X = np.arange(1, 7, dtype=float)[:, None] * profile + offsets
    Xtest = np.array([7.0, 8.0])[:, None] * profile + offsets
    source = 1.5 * X + 0.1 * profile
    expected = 1.5 * Xtest + 0.1 * profile
    return X, source, Xtest, expected


def transfer_cases(root):
    adv = Source(root, "AdvancedTransferTest.m")
    audit = Source(root, "AuditModelFixesTest.m")
    axis = Source(root, "AxisAndBugFixesTest.m")
    cases = []
    affine_pin = ("offsets = 2:6;", "X = (1:6).'*(1:5) + offsets;", "Xtest = [7; 8]*(1:5) + offsets;",
                  "source = 1.5*X + 0.1*(1:5);", "expected = 1.5*Xtest + 0.1*(1:5);")
    adv.pin("affineStandards", *affine_pin)
    X, source, Xtest, expected = affine_standards()
    cases.append({
        "name": "ccaMapsAnAffineSharedLatentSignal",
        "source": adv.pin("ccaMapsAnAffineSharedLatentSignal",
                          "CanonicalCorrelationTransfer(NumComponents=1);",
                          "verifyEqual(fitted.transform(Xtest), expected, AbsTol=1e-10);",
                          "verifyEqual(fitted.CanonicalCorrelations, 1, AbsTol=1e-12);"),
        "method": "CanonicalCorrelationTransfer", "options": {"numComponents": 1},
        "secondary": enc(X), "primary": enc(source),
        "apply": [{"X": enc(Xtest), "expected": enc(expected), "absTol": 1e-10}],
        "canonicalCorrelations": {"expected": [1.0], "absTol": 1e-12},
    })
    cases.append({
        "name": "ccaWarnsForRankDeficientStandards",
        "source": adv.pin("ccaWarnsForRankDeficientStandards", "CanonicalCorrelationTransfer(NumComponents=3);",
                          "'patworks:adaptation:RankDeficientStandards');"),
        "method": "CanonicalCorrelationTransfer", "options": {"numComponents": 3},
        "secondary": enc(X), "primary": enc(source), "apply": [],
        "warning": "patworks:adaptation:RankDeficientStandards",
    })
    rand = rand_stream(3)
    Xr = rand(6, 20)
    Sr = rand(6, 20)
    cases.append({
        "name": "ccaWithFullRankReproducesTheStandards",
        "source": adv.pin("ccaWithFullRankReproducesTheStandards",
                          'stream = RandStream("mt19937ar", "Seed", testSupport.seed(3));',
                          "X = rand(stream, 6, 20);", "source = rand(stream, 6, 20);",
                          "CanonicalCorrelationTransfer(NumComponents=5);",
                          "verifyEqual(fitted.transform(X), source, AbsTol=1e-10);",
                          "verifyLessThanOrEqual(fitted.CanonicalCorrelations, 1 + 1e-12);"),
        "method": "CanonicalCorrelationTransfer", "options": {"numComponents": 5},
        "secondary": enc(Xr), "primary": enc(Sr),
        "apply": [{"X": enc(Xr), "expected": enc(Sr), "absTol": 1e-10}],
        "correlationsAtMost": 1 + 1e-12,
    })
    t = np.arange(-2, 3, dtype=float)[:, None]
    secondary = 5 + t * np.array([1, 2, 0, -1, 3, 1.0])
    primary = 3 + t * np.array([2, 1, 1, 0, -1, 2.0]) + (t ** 2 - 2) * np.array([0, 1, -1, 2, 0, 1.0])
    cases.append({
        "name": "ccaHandlesUnequalComponentCounts",
        "source": audit.pin("ccaHandlesUnequalComponentCounts", "t = (-2:2).';",
                            "secondary = 5 + t*[1 2 0 -1 3 1];",
                            "primary = 3 + t*[2 1 1 0 -1 2] + (t.^2 - 2)*[0 1 -1 2 0 1];",
                            "verifyEqual(fitted.CanonicalCorrelations, 1, AbsTol=1e-10);",
                            "verifySize(fitted.Weights, [6 1]);", "verifySize(fitted.Loadings, [1 6]);",
                            "verifyEqual(transform(fitted, secondary), 3 + t*[2 1 1 0 -1 2], AbsTol=1e-10);"),
        "method": "CanonicalCorrelationTransfer", "options": {"numComponents": 2},
        "secondary": enc(secondary), "primary": enc(primary),
        "apply": [{"X": enc(secondary), "expected": enc(3 + t * np.array([2, 1, 1, 0, -1, 2.0])), "absTol": 1e-10}],
        "canonicalCorrelations": {"expected": [1.0], "absTol": 1e-10},
        "warning": "patworks:adaptation:RankDeficientStandards",
        "shapes": {"weights": [6, 1], "loadings": [1, 6]},
    })
    rand = rand_stream(5)
    P = rand(8, 30)
    S = 0.9 * P + 0.05 + 0.01 * rand(8, 30)
    direction = P.mean(0) - S.mean(0)
    direction = direction / np.linalg.norm(direction)
    cases.append({
        "name": "topDefaultRemovesTheMeanInstrumentDifference",
        "source": axis.pin("topDefaultRemovesTheMeanInstrumentDifference", 'stream = RandStream("twister", Seed=5);',
                           "primary = rand(stream, 8, 30);",
                           "secondary = 0.9*primary + 0.05 + 0.01*rand(stream, 8, 30);",
                           "verifySize(fitted.XLoadings, [30 1]);",
                           "verifyEqual(abs(fitted.XLoadings.' * direction), 1, AbsTol=1e-12);",
                           "verifyLessThan(norm(gap), 1e-12);",
                           "'patworks:adaptation:TooManyComponents');",
                           "verifySize(differences.XLoadings, [30 2]);"),
        "method": "TransferOrthogonalProjection", "options": {},
        "secondary": enc(S), "primary": enc(P), "apply": [],
        "shapes": {"xLoadings": [30, 1]},
        "direction": {"expected": enc(direction), "absTol": 1e-12},
        "meanGap": {"primaryMean": enc(P.mean(0)), "secondaryMean": enc(S.mean(0)), "below": 1e-12},
        "also": [
            {"options": {"numComponents": 2}, "error": "patworks:adaptation:TooManyComponents"},
            {"options": {"basis": "differences"}, "shapes": {"xLoadings": [30, 2]}},
        ],
    })
    # Errors that depend only on shapes and options: AdvancedTransferTest's
    # invalidInputsRaiseAdaptationErrors on 12 transfer standards, 15
    # new-condition samples and 40 calibration samples of 120 channels.
    errors = adv.pin("invalidInputsRaiseAdaptationErrors",
                     'Basis="differences", NumComponents=13).fit(Xs, Metadata=pairs), ...',
                     "NumComponents=2).fit(Xs, Metadata=pairs), ...",
                     "testCase.verifyError(@() top.fit(Xs(1:5, :), Metadata=pairs), ...",
                     "NumComponents=12).fit(Xs, Metadata=pairs), ...",
                     "NumCanonical=1.5), 'patworks:adaptation:InvalidComponents');",
                     "'patworks:adaptation:MissingResponses');",
                     "'patworks:adaptation:MissingSourceResponses');",
                     "'patworks:adaptation:SourceWidth');",
                     "NumComponents=16).fit(newX, newY, Metadata=metadata), ...",
                     "KernelScale=-1), 'patworks:adaptation:InvalidKernelWidth');")
    shape_errors = [
        {"method": "TransferOrthogonalProjection", "options": {"basis": "differences", "numComponents": 13}, "rows": [12, 12], "error": "patworks:adaptation:TooManyComponents"},
        {"method": "TransferOrthogonalProjection", "options": {"numComponents": 2}, "rows": [12, 12], "error": "patworks:adaptation:TooManyComponents"},
        {"method": "TransferOrthogonalProjection", "options": {}, "rows": [12, 5], "error": "patworks:adaptation:SourceSize"},
        {"method": "CanonicalCorrelationTransfer", "options": {"numComponents": 12}, "rows": [12, 12], "error": "patworks:adaptation:TooManyComponents"},
        {"method": "CanonicalCorrelationTransfer", "options": {"numCanonical": 1.5}, "construct": True, "error": "patworks:adaptation:InvalidComponents"},
        {"method": "DynamicOrthogonalProjection", "options": {"kernelScale": 0.03}, "rows": [40, 15], "noSecondaryY": True, "error": "patworks:adaptation:MissingResponses"},
        {"method": "DynamicOrthogonalProjection", "options": {"kernelScale": 0.03}, "rows": [40, 15], "noPrimaryY": True, "error": "patworks:adaptation:MissingSourceResponses"},
        {"method": "DynamicOrthogonalProjection", "options": {"kernelScale": 0.03}, "rows": [40, 15], "primaryCols": 10, "error": "patworks:adaptation:SourceWidth"},
        {"method": "DynamicOrthogonalProjection", "options": {"numComponents": 16}, "rows": [40, 15], "error": "patworks:adaptation:TooManyComponents"},
        {"method": "DynamicOrthogonalProjection", "options": {"kernelScale": -1}, "construct": True, "error": "patworks:adaptation:InvalidKernelWidth"},
    ]
    properties = {
        "source": [
            adv.pin("pairedInstruments", 'stream = RandStream("mt19937ar", "Seed", 20261205);', "count = 120;",
                    "centers = [35; 60; 88];", "widths = [6; 8; 5];",
                    "secondaryBands = exp(-(channel - centers - 0.4).^2 ./ (2*(1.15*widths).^2));",
                    "d.transfer = draw(12, 0, 1);", "d.calibration = draw(40, 0, 1);",
                    "d.test = draw(25, 0.1, 0.9);", "d.newCondition = draw(15, 0.1, 0.9);",
                    "model = patworks.regression.PLS(NumComponents=5, Scale=false);"),
            adv.pin("drawPairs", "pairs.Xp = concentration*primaryBands + baseline + 1e-4*randn(stream, n, count);",
                    "pairs.Xs = 1.05*(concentration*secondaryBands + baseline) + 0.02 + ..."),
            adv.pin("fitMethod", 'Basis="differences", NumComponents=5).fit(d.transfer.Xs, Metadata=pairs);',
                    "NumComponents=7, KernelScale=0.03).fit(d.newCondition.Xs, ...",
                    "NumComponents=5).fit(d.transfer.Xs, Metadata=pairs);"),
            adv.pin("correctionReducesSpectralDifferenceAndRMSEP",
                    "testCase.verifyLessThan(rmsDifference(secondary, primary), 0.5*rawDifference);",
                    "testCase.verifyLessThan(rmsep, 0.5*rawRMSEP);"),
            adv.pin("topProjectionIsIdempotentAndOrthogonal", "testCase.verifySize(P, [size(d.test.Xs, 2) 5]);",
                    "testCase.verifyEqual(P.'*P, eye(5), AbsTol=1e-12);",
                    "testCase.verifyEqual(fitted.transform(Y), Y, AbsTol=1e-12);",
                    "testCase.verifyLessThan(max(abs(Y*P), [], 'all'), 1e-12);"),
            adv.pin("topRemovesTheTrainingDifferences",
                    "testCase.verifyEqual(residual, norm(singular(6:end)), RelTol=1e-8);"),
            adv.pin("dopProjectionIsIdempotentAndOrthogonal",
                    "testCase.verifyEqual(P.'*P, eye(size(P, 2)), AbsTol=1e-12);"),
            adv.pin("dopVirtualStandardsAreKernelAverages", "testCase.verifyEqual(width, 0.03);",
                    "testCase.verifyEqual(fitted.VirtualStandards, expected, AbsTol=1e-12);"),
            adv.pin("dopAutomaticWidthUsesSilvermanRule", "NumComponents=3).fit(d.newCondition.Xs, d.newCondition.y, ...",
                    "1.06*std(d.calibration.y)*m^(-1/5), RelTol=1e-14);"),
            adv.pin("ccaLimitsCanonicalPairs", "NumComponents=5, NumCanonical=2);",
                    "testCase.verifySize(fitted.Weights, [size(d.transfer.Xs, 2) 2]);",
                    "testCase.verifyNumElements(fitted.CanonicalCorrelations, 2);"),
        ],
        "note": "Data drawn by tools/make_adaptation_reference.py (pairedInstruments with NumPy's RandomState in place of MATLAB's randn); the assertions are PATworks'.",
    }
    skipped = [{"case": "AdvancedTransferTest/absentSourceWarnsAndActsAsIdentity",
                "reason": "the port refuses a transfer without its paired standards (PATworks warns MissingSource and returns an identity step)"},
               {"case": "AdvancedTransferTest/invalidInputsRaiseAdaptationErrors InvalidResponses (newY(1:end-1))",
                "reason": "a dataset carries one reference value per row, so a response vector of the wrong length cannot be passed"},
               {"case": "AdvancedTransferTest/spectralDataKeepsAxis and dopAcceptsSpectralDataResponses",
                "reason": "the port's transfers take and return datasets only (their axis and reference values are kept by construction)"}]
    return cases, {"errors": shape_errors, "errorSource": errors}, properties, skipped


# ------------------------------------------------- loading space standardization

W60 = np.linspace(0, 1, 60)


def g(c, s, w=W60):
    return np.exp(-((w - c) / s) ** 2)


def model_spectra(S, temperature, with_mean):
    P0 = np.array([g(0.25, 0.10), g(0.55, 0.14), g(0.80, 0.08)])
    P1 = 0.15 * np.array([g(0.30, 0.08) - g(0.20, 0.08), g(0.62, 0.10) - g(0.48, 0.10), g(0.84, 0.06) - g(0.76, 0.06)])
    P2 = 0.05 * np.array([g(0.25, 0.20), -g(0.55, 0.25), g(0.80, 0.15)])
    u = (np.asarray(temperature, float).reshape(-1, 1) - 40) / 20
    X = S @ P0 + (u * S) @ P1 + (u ** 2 * S) @ P2
    if with_mean:
        X = X + (0.3 + 0.1 * W60) + u * (0.04 * np.cos(3 * W60)) + u ** 2 * (0.01 * W60 ** 2)
    return X


def model_scores(count, phase):
    k = np.arange(1, count + 1, dtype=float)[:, None]
    j = np.arange(1, 4, dtype=float)[None, :]
    return 0.6 + 0.35 * np.sin(1.3 * k * j + 0.7 * j + phase)


def designed_set(sample_count, levels, with_mean, phase):
    ids = np.repeat(np.arange(1, sample_count + 1), len(levels))
    temperature = np.tile(np.asarray(levels, float), sample_count)
    S = model_scores(sample_count, phase)
    return {"X": model_spectra(S[ids - 1], temperature, with_mean), "ids": ids, "temperature": temperature}


def design_json(d):
    return {"X": enc(d["X"]), "sampleIds": [int(v) for v in d["ids"]], "temperature": enc(d["temperature"])}


def lss_cases(root):
    src = Source(root, "LoadingSpaceStandardizationTest.m")
    src.pin("modelSpectra", "w = linspace(0, 1, 60);", "P0 = [g(0.25, 0.10); g(0.55, 0.14); g(0.80, 0.08)];",
            "P2 = 0.05*[g(0.25, 0.20); -g(0.55, 0.25); g(0.80, 0.15)];", "u = (temperature(:) - 40)/20;",
            "X = S*P0 + (u.*S)*P1 + (u.^2.*S)*P2;",
            "X = X + (0.3 + 0.1*w) + u*(0.04*cos(3*w)) + u.^2*(0.01*w.^2);")
    src.pin("modelScores", "S = 0.6 + 0.35*sin(1.3*(1:count).'.*(1:3) + 0.7*(1:3) + phase);")
    src.pin("designedSet", "ids = repelem((1:sampleCount).', numel(levels));",
            "temperature = repmat(levels(:), sampleCount, 1);")
    cases = []
    for with_mean in (False, True):
        d = designed_set(8, [20, 30, 40, 50, 60], with_mean, 0)
        S = model_scores(11, 0.4)
        temperature = np.array([20, 23.7, 28.1, 33.3, 40, 41.9, 47.2, 52.5, 55.5, 59, 60.0])
        cases.append({
            "name": f"modelSpectraAreMappedToTheReferenceTemperature({'temperatureDependentMean' if with_mean else 'loadingsOnly'})",
            "source": src.pin("modelSpectraAreMappedToTheReferenceTemperature", "d = designedSet(8, [20 30 40 50 60], withMean, 0);",
                              "NumComponents=3 + withMean, ReferenceTemperature=35);", "S = modelScores(11, 0.4);",
                              "temperature = [20 23.7 28.1 33.3 40 41.9 47.2 52.5 55.5 59 60].';",
                              "testCase.verifyGreaterThan(max(abs(measured - expected), [], 'all'), 0.1);",
                              "testCase.verifyEqual(actual, expected, AbsTol=1e-10);"),
            "options": {"numComponents": 3 + with_mean, "referenceTemperature": 35}, "design": design_json(d),
            "apply": [{"X": enc(model_spectra(S, temperature, with_mean)), "temperature": enc(temperature),
                       "expected": enc(model_spectra(S, np.full(11, 35.0), with_mean)), "absTol": 1e-10, "changedBy": 0.1}],
        })
        at_reference = model_spectra(model_scores(5, 0.9), np.full(5, 35.0), with_mean)
        cases.append({
            "name": f"spectraAtTheReferenceTemperatureAreUnchanged({'temperatureDependentMean' if with_mean else 'loadingsOnly'})",
            "source": src.pin("spectraAtTheReferenceTemperatureAreUnchanged",
                              "atReference = modelSpectra(modelScores(5, 0.9), repmat(35, 5, 1), withMean);",
                              "actual = transform(fitted, atReference, Metadata=struct('Temperature', 35));",
                              "testCase.verifyEqual(actual, atReference);"),
            "options": {"numComponents": 3 + with_mean, "referenceTemperature": 35}, "design": design_json(d),
            "apply": [{"X": enc(at_reference), "temperature": 35, "expected": enc(at_reference), "absTol": 0}],
        })
    d6 = designed_set(6, [20, 30, 45, 60], False, 1.1)
    cases.append({
        "name": "fittedPropertiesDescribeTheDesign",
        "source": src.pin("fittedPropertiesDescribeTheDesign", "d = designedSet(6, [20 30 45 60], false, 1.1);",
                          "testCase.verifyEqual(fitted.TemperatureLevels, [20 30 45 60]);",
                          "testCase.verifyEqual(fitted.EffectiveReferenceTemperature, 37.5);",
                          "testCase.verifyEqual(fitted.TemperatureCenter, 40);",
                          "testCase.verifyEqual(fitted.TemperatureScale, 20);",
                          "testCase.verifySize(fitted.Coefficients, [60 3 3]);",
                          "testCase.verifySize(fitted.SingularValues, [6 1]);",
                          "testCase.verifyLessThan(fitted.SingularValues(4), 1e-10*fitted.SingularValues(1));",
                          "C(:, :, 1) + C(:, :, 2)*z + C(:, :, 3)*z^2, AbsTol=1e-12);"),
        "options": {"numComponents": 3}, "design": design_json(d6), "apply": [],
        "properties": {"temperatureLevels": [20, 30, 45, 60], "temperatureRange": [20, 60],
                       "effectiveReferenceTemperature": 37.5, "temperatureCenter": 40, "temperatureScale": 20,
                       "coefficientsSize": [60, 3, 3], "numDesignSamples": 6, "singularValuesCount": 6,
                       "fourthSingularValueBelow": 1e-10, "referenceLoadingsHorner": {"z": (37.5 - 40) / 20, "absTol": 1e-12}},
    })
    w = np.linspace(0, 1, 30)
    a = np.exp(-((w - 0.4) / 0.2) ** 2)
    b = 0.01 * (w - 0.5)
    scores = np.array([0.5, 1.0, 1.7])
    ids = np.repeat(np.arange(1, 4), 4)
    temperature = np.tile([10.0, 20, 30, 40], 3)
    design = scores[ids - 1][:, None] * (a + temperature[:, None] * b)
    x = 0.3 + np.cos(5 * w)
    at_test = a + 33 * b
    at_reference = a + 25 * b
    expected = x + (x @ at_test) / (at_test @ at_test) * (at_reference - at_test)
    cases.append({
        "name": "oneComponentMatchesTheClosedForm",
        "source": src.pin("oneComponentMatchesTheClosedForm", "w = linspace(0, 1, 30);", "a = exp(-((w - 0.4)/0.2).^2);",
                          "b = 0.01*(w - 0.5);", "scores = [0.5; 1.0; 1.7];", "ids = repelem((1:3).', 4);",
                          "temperature = repmat([10; 20; 30; 40], 3, 1);",
                          "expected = x + (x*atTest.')/(atTest*atTest.')*(atReference - atTest);",
                          "testCase.verifyEqual(fitted.EffectiveReferenceTemperature, 25);",
                          "testCase.verifyEqual(actual, expected, AbsTol=1e-12);"),
        "options": {"numComponents": 1, "polynomialOrder": 1},
        "design": {"X": enc(design), "sampleIds": [int(v) for v in ids], "temperature": enc(temperature)},
        "apply": [{"X": enc([x]), "temperature": 33, "expected": enc([expected]), "absTol": 1e-12, "changedBy": 1e-3}],
        "properties": {"effectiveReferenceTemperature": 25},
    })
    d8 = designed_set(8, [20, 30, 40, 50, 60], True, 0)
    shuffled = np.argsort(np.sin(7.3 * np.arange(len(d8["ids"]))), kind="stable")
    labels = [f"sample {9 - int(v)}" for v in d8["ids"]]
    S7 = model_scores(7, 0.4)
    t7 = np.array([21, 26.5, 33, 40, 44.4, 52, 58.0])
    cases.append({
        "name": "designRowOrderAndLabelTypeDoNotMatter",
        "source": src.pin("designRowOrderAndLabelTypeDoNotMatter", "[~, shuffled] = sort(sin(7.3*(0:numel(d.ids) - 1)));",
                          'labels = "sample " + string(9 - d.ids);', "temperature = [21 26.5 33 40 44.4 52 58].';",
                          "testCase.verifyEqual(apply(permuted), expected, AbsTol=1e-10);",
                          "testCase.verifyEqual(apply(asStrings), expected, AbsTol=1e-10);"),
        "options": {"numComponents": 4}, "design": design_json(d8),
        "variants": [
            {"X": enc(d8["X"][shuffled]), "sampleIds": [int(v) for v in d8["ids"][shuffled]], "temperature": enc(d8["temperature"][shuffled])},
            {"X": enc(d8["X"]), "sampleIds": labels, "temperature": enc(d8["temperature"])},
        ],
        "apply": [{"X": enc(model_spectra(S7, t7, True)), "temperature": enc(t7), "absTol": 1e-10, "sameAsVariants": True}],
    })
    d6m = designed_set(6, [20, 30, 45, 60], True, 1.1)
    jitter = 0.05 * np.sin(3.1 * np.arange(len(d6m["ids"])))
    S6 = model_scores(6, 1.1)
    measured = model_spectra(S6[d6m["ids"] - 1], d6m["temperature"] + jitter, True)
    new_scores = model_scores(12, 0.4)
    new_t = 20 + 40 * (0.5 + 0.5 * np.cos(1.7 * np.arange(1, 13)))
    cases.append({
        "name": "replicatesAreAveragedAndNearbyTemperaturesFormLevels",
        "source": src.pin("replicatesAreAveragedAndNearbyTemperaturesFormLevels",
                          "NumComponents=4, ReferenceTemperature=40);",
                          "testCase.verifyEqual(doubled.Coefficients, single.Coefficients, AbsTol=1e-12);",
                          "jitter = 0.05*sin(3.1*(0:numel(d.ids) - 1).');", "'patworks:adaptation:IncompleteDesign');",
                          "ReferenceTemperature=40, LevelTolerance=0.2), measured, Metadata=metadata);",
                          "testCase.verifyEqual(merged.TemperatureLevels, [20 30 45 60], AbsTol=0.05);",
                          "newTemperature = 20 + 40*(0.5 + 0.5*cos(1.7*(1:12).'));",
                          "testCase.verifyLessThan(max(abs(corrected - expected), [], 'all'), 2e-3);"),
        "options": {"numComponents": 4, "referenceTemperature": 40}, "design": design_json(d6m),
        "doubled": {"X": enc(np.vstack([d6m["X"], d6m["X"]])), "sampleIds": [int(v) for v in np.concatenate([d6m["ids"], d6m["ids"]])],
                    "temperature": enc(np.concatenate([d6m["temperature"], d6m["temperature"]])), "absTol": 1e-12, "numDesignSamples": 6},
        "jittered": {"X": enc(measured), "sampleIds": [int(v) for v in d6m["ids"]], "temperature": enc(d6m["temperature"] + jitter),
                     "error": "patworks:adaptation:IncompleteDesign", "levelTolerance": 0.2,
                     "levels": [20, 30, 45, 60], "levelsAbsTol": 0.05,
                     "range": [float(np.min(d6m["temperature"] + jitter)), float(np.max(d6m["temperature"] + jitter))],
                     "apply": {"X": enc(model_spectra(new_scores, new_t, True)), "temperature": enc(new_t),
                               "expected": enc(model_spectra(new_scores, np.full(12, 40.0), True)), "below": 2e-3, "changedBy": 0.1}},
        "apply": [],
    })
    cal_scores = model_scores(15, 0)
    test_scores = model_scores(12, 0.4)
    cases.append({
        "name": "correctionRemovesTheTemperatureBiasOfAPLSModel",
        "source": src.pin("correctionRemovesTheTemperatureBiasOfAPLSModel", "NumComponents=3, ReferenceTemperature=30), d.X, Metadata=selfMetadata(d));",
                          "model = fit(patworks.regression.PLS(NumComponents=3), ...",
                          "testCase.verifyGreaterThan(before, 0.005);", "testCase.verifyLessThan(after, 1e-6);"),
        "options": {"numComponents": 3, "referenceTemperature": 30}, "design": design_json(d6), "apply": [],
        "pls": {"components": 3, "calibration": enc(model_spectra(cal_scores, np.full(15, 30.0), False)), "y": enc(cal_scores[:, 0]),
                "test": enc(model_spectra(test_scores, new_t, False)), "temperature": enc(new_t), "truth": enc(test_scores[:, 0]),
                "beforeAbove": 0.005, "afterBelow": 1e-6},
    })
    d8b = designed_set(8, [20, 30, 45, 60], False, 0.2)
    S8 = model_scores(8, 0.2)
    cases.append({
        "name": "spectralDataDesignIsCrossValidatedBySample",
        "source": src.pin("spectralDataDesignIsCrossValidatedBySample", "d = designedSet(8, [20 30 45 60], false, 0.2);",
                          "modelSpectra(S(d.ids, :), repmat(37.5, 32, 1), false), AbsTol=1e-10);"),
        "options": {"numComponents": 3}, "design": design_json(d8b),
        "apply": [{"X": enc(d8b["X"]), "temperature": enc(d8b["temperature"]),
                   "expected": enc(model_spectra(S8[d8b["ids"] - 1], np.full(32, 37.5), False)), "absTol": 1e-10}],
    })
    S3 = model_scores(3, 0.9)
    t3 = np.array([15.0, 45, 70])
    X3 = model_spectra(S3, t3, False)
    cases.append({
        "name": "temperaturesOutsideTheDesignedRangeFollowExtrapolation",
        "source": src.pin("temperaturesOutsideTheDesignedRangeFollowExtrapolation", "temperature = [15; 45; 70];",
                          "NumComponents=3, ReferenceTemperature=45, Extrapolation=mode), ...",
                          "'patworks:adaptation:TemperatureOutOfRange');",
                          "modelSpectra(S, repmat(45, 3, 1), false), AbsTol=1e-10);",
                          "testCase.verifyEqual(inside, X(2, :));"),
        "options": {"numComponents": 3, "referenceTemperature": 45}, "design": design_json(d6), "apply": [],
        "extrapolation": {"X": enc(X3), "temperature": enc(t3), "error": "patworks:adaptation:TemperatureOutOfRange",
                          "allowExpected": enc(model_spectra(S3, np.full(3, 45.0), False)), "absTol": 1e-10,
                          "inside": {"X": enc(X3[1:2]), "temperature": 45}},
    })
    two = designed_set(6, [20, 60], False, 1.1)
    keep = slice(1, None)
    inv = src.pin("invalidDesignsRaiseAdaptationErrors", "'patworks:adaptation:MissingSampleIDs');",
                  "[NaN; d.temperature(2:end)])), 'patworks:adaptation:InvalidTemperature');",
                  "d.temperature(2:end))), 'patworks:adaptation:TemperatureSize');",
                  "testCase.verifyError(@() fitWith(replaceField(metadata, 'Temperature', 30)), ...",
                  "[NaN; d.ids(2:end)])), 'patworks:adaptation:InvalidSampleIDs');",
                  "d.ids(2:end))), 'patworks:adaptation:SampleIDsSize');",
                  "'patworks:adaptation:IncompleteDesign');", "'patworks:adaptation:TooFewLevels');",
                  "testCase.verifySize(linear.Coefficients, [60 3 2]);",
                  "NumComponents=7), d.X, Metadata=metadata), ...", "NumComponents=4), d.X, Metadata=metadata), ...",
                  "NumComponents=3, ReferenceTemperature=70), d.X, Metadata=metadata), ...")
    t = d6["temperature"]
    ids6 = [int(v) for v in d6["ids"]]
    fit_errors = [
        {"what": "no temperature", "design": {"X": enc(d6["X"]), "sampleIds": ids6}, "error": "patworks:adaptation:MissingTemperature"},
        {"what": "no sample IDs", "design": {"X": enc(d6["X"]), "temperature": enc(t)}, "error": "patworks:adaptation:MissingSampleIDs"},
        {"what": "NaN temperature", "design": {"X": enc(d6["X"]), "sampleIds": ids6, "temperature": [None] + enc(t[1:])}, "error": "patworks:adaptation:InvalidTemperature"},
        {"what": "temperatures as text", "design": {"X": enc(d6["X"]), "sampleIds": ids6, "temperature": [str(v) for v in t]}, "error": "patworks:adaptation:InvalidTemperature"},
        {"what": "one temperature short", "design": {"X": enc(d6["X"]), "sampleIds": ids6, "temperature": enc(t[1:])}, "error": "patworks:adaptation:TemperatureSize"},
        {"what": "one temperature for all", "design": {"X": enc(d6["X"]), "sampleIds": ids6, "temperature": 30}, "error": "patworks:adaptation:TemperatureSize"},
        {"what": "NaN sample ID", "design": {"X": enc(d6["X"]), "sampleIds": [None] + ids6[1:], "temperature": enc(t)}, "error": "patworks:adaptation:InvalidSampleIDs"},
        {"what": "one sample ID short", "design": {"X": enc(d6["X"]), "sampleIds": ids6[1:], "temperature": enc(t)}, "error": "patworks:adaptation:SampleIDsSize"},
        {"what": "a sample lacks a level", "design": {"X": enc(d6["X"][keep]), "sampleIds": ids6[1:], "temperature": enc(t[keep])}, "error": "patworks:adaptation:IncompleteDesign"},
        {"what": "two levels for a quadratic", "design": design_json(two), "error": "patworks:adaptation:TooFewLevels"},
        {"what": "two levels, linear", "design": design_json(two), "options": {"numComponents": 3, "polynomialOrder": 1}, "coefficientsSize": [60, 3, 2]},
        {"what": "more factors than samples", "design": design_json(d6), "options": {"numComponents": 7}, "error": "patworks:adaptation:TooManyComponents"},
        {"what": "more factors than the rank", "design": design_json(d6), "options": {"numComponents": 4}, "error": "patworks:adaptation:TooManyComponents"},
        {"what": "reference outside the levels", "design": design_json(d6), "options": {"numComponents": 3, "referenceTemperature": 70}, "error": "patworks:adaptation:ReferenceOutOfRange"},
    ]
    trf = src.pin("invalidTransformInputsRaiseErrors", "Metadata=struct('Temperature', [])), ...",
                  "Metadata=struct('Temperature', [30 40])), ...", "Metadata=struct('Temperature', [30 NaN 40])), ...",
                  "Metadata=struct('Temperature', \"warm\")), ...", "'patworks:estimator:FeatureMismatch');")
    X3r = enc(d6["X"][:3])
    transform_errors = [
        {"what": "no temperature", "X": X3r, "error": "patworks:adaptation:MissingTemperature"},
        {"what": "empty temperature", "X": X3r, "temperature": [], "error": "patworks:adaptation:MissingTemperature"},
        {"what": "two temperatures for three rows", "X": X3r, "temperature": [30, 40], "error": "patworks:adaptation:TemperatureSize"},
        {"what": "NaN temperature", "X": X3r, "temperature": [30, None, 40], "error": "patworks:adaptation:InvalidTemperature"},
        {"what": "text temperature", "X": X3r, "temperature": "warm", "error": "patworks:adaptation:InvalidTemperature"},
        {"what": "ten columns", "X": enc(d6["X"][:3, :10]), "temperature": 30, "error": "patworks:estimator:FeatureMismatch"},
    ]
    con = src.pin("constructorValidatesOptions", "Extrapolation=\"clip\"), 'MATLAB:validators:mustBeMember');",
                  "NumComponents=0), 'MATLAB:validators:mustBePositive');", "PolynomialOrder=0), 'MATLAB:validators:mustBePositive');",
                  "LevelTolerance=-1), 'MATLAB:validators:mustBeNonnegative');", "ReferenceTemperature=Inf), 'MATLAB:validators:mustBeFinite');",
                  "'ReferenceTemperature', [20 30]), \"MATLAB:validators:\"));")
    constructor_errors = [
        {"options": {"extrapolation": "clip"}, "error": "MATLAB:validators:mustBeMember"},
        {"options": {"numComponents": 0}, "error": "MATLAB:validators:mustBePositive"},
        {"options": {"polynomialOrder": 0}, "error": "MATLAB:validators:mustBePositive"},
        {"options": {"levelTolerance": -1}, "error": "MATLAB:validators:mustBeNonnegative"},
        {"options": {"referenceTemperature": "Infinity"}, "error": "MATLAB:validators:mustBeFinite"},
        {"options": {"referenceTemperature": [20, 30]}, "errorPrefix": "MATLAB:validators:"},
    ]
    skipped = [
        {"case": "LoadingSpaceStandardizationTest/externalBlockGivesTheSameModel, invalidDesigns ExternalWidth",
         "reason": "the port's fit takes the designed set itself (PATworks' X or Metadata.XExternal: the same model), so there is no second block to compare widths with; TemperatureField is not an option (temperatures are passed explicitly)"},
        {"case": "LoadingSpaceStandardizationTest/pipelineStepIsFittedInsideEveryFold, spectralDataDesignIsCrossValidatedBySample (CV part)",
         "reason": "LSS is not a pipeline step in the port: it is fitted and applied by itself"},
        {"case": "LoadingSpaceStandardizationTest/fitReturnsANewObject, invalidTransformInputs NotFitted, constructor TemperatureField",
         "reason": "API shape: templates and fitted objects are separate classes, and fit never changes a template"},
    ]
    return cases, {"fit": fit_errors, "transform": transform_errors, "constructor": constructor_errors,
                   "sources": [inv, trf, con]}, skipped


# ------------------------------------------------------------ registration

def peak(axis):
    axis = np.asarray(axis, float)
    return np.exp(-((axis - 906) / 0.6) ** 2) + 0.7 * np.exp(-((axis - 913) / 0.9) ** 2)


def profile(x, positions):
    x = np.asarray(x, float)
    return (np.exp(-((x - positions[0]) / 0.75) ** 2) + 0.8 * np.exp(-((x - positions[1]) / 0.8) ** 2)
            + 0.5 * np.exp(-((x - positions[2]) / 0.64) ** 2))


def registration_cases(root):
    hand = Source(root, "RegistrationHandoffExpansionTest.m")
    audit = Source(root, "AuditModelFixesTest.m")
    pr = Source(root, "PiecewiseRegistrationTest.m")
    hand.pin("spectra", "axis=900:.05:920; reference=peak(axis); shifts=[.35;-.47];",
             "observed=[peak(axis-shifts(1));peak(axis-shifts(2))];")
    hand.pin("peak", "values=exp(-((axis-906)/.6).^2)+.7*exp(-((axis-913)/.9).^2);")
    axis = 900 + 0.05 * np.arange(401)
    reference = peak(axis)
    shifts = np.array([0.35, -0.47])
    observed = np.array([peak(axis - shifts[0]), peak(axis - shifts[1])])
    cases = [
        {"name": "recoversKnownSubchannelShiftsInPhysicalUnits",
         "source": hand.pin("recoversKnownSubchannelShiftsInPhysicalUnits", "MaxShift=.8,Reference=reference,ShiftTolerance=1e-6), ...",
                            "testCase.verifyEqual(details.Shifts,expected,AbsTol=.012);",
                            "testCase.verifyLessThan(max(abs(actual-truth),[],'all'),.004);",
                            "testCase.verifyFalse(any(details.AtBoundary));"),
         "axis": enc(axis), "unit": "nm", "options": {"maxShift": 0.8, "reference": enc(reference), "shiftTolerance": 1e-6},
         "fit": enc([reference]), "register": enc(observed), "shifts": enc(shifts), "shiftsAbsTol": 0.012,
         "truth": "peak", "truthBelow": 0.004, "atBoundary": [False, False]},
        {"name": "learnedReferenceCannotBeChangedByHeldoutRows",
         "source": hand.pin("learnedReferenceCannotBeChangedByHeldoutRows", "model.transform(10*observed+3,Metadata=metadata);",
                            "testCase.verifyEqual(before,reference,AbsTol=1e-14);"),
         "axis": enc(axis), "unit": "nm", "options": {"maxShift": 0.8},
         "fit": enc([reference, reference]), "referenceSpectrum": enc(reference), "referenceAbsTol": 1e-14,
         "transformFirst": enc(10 * observed + 3)},
        {"name": "decreasingAxesPreserveOutputDirection",
         "source": hand.pin("decreasingAxesPreserveOutputDirection", "testCase.verifyTrue(all(diff(model.OutputAxis)<0));",
                            "testCase.verifyEqual(details.Shifts,expected,AbsTol=.012);",
                            "testCase.verifyLessThan(max(abs(actual-peak(model.OutputAxis)),[],'all'),.004);"),
         "axis": enc(axis[::-1]), "unit": "nm", "options": {"maxShift": 0.8, "reference": enc(reference[::-1])},
         "fit": enc([reference[::-1]]), "register": enc(observed[:, ::-1]), "shifts": enc(shifts), "shiftsAbsTol": 0.012,
         "truth": "peak", "truthBelow": 0.004, "outputDecreasing": True},
        {"name": "metadataRecordsCroppedSupportWithoutExtrapolation",
         "source": hand.pin("metadataRecordsCroppedSupportWithoutExtrapolation",
                            "testCase.verifyGreaterThanOrEqual(min(actual.XAxis),min(axis)+.8);",
                            "testCase.verifyLessThanOrEqual(max(actual.XAxis),max(axis)-.8);"),
         "axis": enc(axis), "unit": "nm", "options": {"maxShift": 0.8}, "fit": enc([reference]),
         "outputWithin": [float(axis.min() + 0.8), float(axis.max() - 0.8)]},
        {"name": "rejectsChangedAxesAndUnitMismatch",
         "source": hand.pin("rejectsChangedAxesAndUnitMismatch", "wrongAxis = metadata; wrongAxis.XAxis=axis+.2;",
                            "wrongUnits = metadata; wrongUnits.XAxisUnits=\"cm^-1\";",
                            "'patworks:adaptation:RegistrationAxis');", "'patworks:adaptation:RegistrationUnits');"),
         "axis": enc(axis), "unit": "nm", "options": {"maxShift": 0.8}, "fit": enc([reference]),
         "errors": [{"axis": enc(axis + 0.2), "unit": "nm", "X": enc([reference]), "error": "patworks:adaptation:RegistrationAxis"},
                    {"axis": enc(axis), "unit": "cm^-1", "X": enc([reference]), "error": "patworks:adaptation:RegistrationUnits"}]},
        {"name": "constantReferenceIsExplicitlyUnsupported",
         "source": hand.pin("constantReferenceIsExplicitlyUnsupported", "metadata = struct('XAxis',1:20,'XAxisUnits',\"nm\");",
                            "MaxShift=2),ones(2,20),Metadata=metadata), ...", "'patworks:adaptation:NoSpectralStructure');"),
         "axis": list(range(1, 21)), "unit": "nm", "options": {"maxShift": 2}, "fit": enc(np.ones((2, 20))),
         "fitError": "patworks:adaptation:NoSpectralStructure"},
    ]
    edge_axis = 0.1 + 2 * np.arange(60)

    def band(a):
        return np.exp(-((a - 50.1) / 12) ** 2) + 0.6 * np.exp(-((a - 84.1) / 15) ** 2)
    cases.append({
        "name": "registrationKeepsRoundedEdgePositionsInsideTheAxis",
        "source": audit.pin("registrationKeepsRoundedEdgePositionsInsideTheAxis", "axisValues = 0.1 + 2*(0:59);",
                            "band = @(a) exp(-((a - 50.1)/12).^2) + 0.6*exp(-((a - 84.1)/15).^2);",
                            "template = patworks.adaptation.SpectralRegistration(MaxShift=4, Reference=reference);",
                            "[aligned, details] = register(model, band(axisValues - 1.3), Metadata=metadata);",
                            "testCase.verifyEqual(details.OutputAxis, kept);",
                            "testCase.verifyEqual(details.Shifts, 1.3, AbsTol=0.05);",
                            "testCase.verifyEqual(aligned, band(kept), AbsTol=0.02);"),
        "axis": enc(edge_axis), "unit": "nm", "options": {"maxShift": 4, "reference": enc(band(edge_axis))},
        "fit": enc([band(edge_axis)]), "register": enc([band(edge_axis - 1.3)]), "outputAxis": enc(edge_axis[2:58]),
        "shifts": [1.3], "shiftsAbsTol": 0.05, "atBoundary": [False],
        "alignedExpected": enc([band(edge_axis[2:58])]), "alignedAbsTol": 0.02,
    })

    # PiecewiseSpectralRegistration
    pr.pin("fixture", "x = (0:.1:35)+.014*sin(0:350);", "peaks = [10 20 28];",
           "template = patworks.adaptation.PiecewiseSpectralRegistration(AnchorWindows=[7 13;17 23;25 31], ...",
           "MaxShift=.9,MinProminence=.05,AnchorNames=[\"First\",\"Second\",\"Third\"]);")
    pr.pin("profile", "row = exp(-((x-positions(1))/.75).^2)+.8*exp(-((x-positions(2))/.8).^2) ...",
           "+.5*exp(-((x-positions(3))/.64).^2);")
    x = np.arange(351) / 10 + 0.014 * np.sin(np.arange(351))
    peaks = np.array([10.0, 20, 28])
    ref = profile(x, peaks)
    base = {"windows": [[7, 13], [17, 23], [25, 31]], "maxShift": 0.9, "minProminence": 0.05,
            "anchorNames": ["First", "Second", "Third"]}
    shift = np.array([[0.62, -0.45, 0], [-0.58, 0.42, 0.15]])
    Xs = np.array([profile(x, peaks + shift[0]), profile(x, peaks + shift[1])])
    piecewise = [
        {"name": "oppositeSubchannelShiftsBeatGlobalShiftOnHeldoutSpectra",
         "source": pr.pin("oppositeSubchannelShiftsBeatGlobalShiftOnHeldoutSpectra", "fitted = fit(template,[.98*ref;1.02*ref],Metadata=m);",
                          "shift = [.62 -.45 0;-.58 .42 .15];", "t.verifyEqual(d.Displacements,shift,AbsTol=.012);",
                          "globalFit = fit(patworks.adaptation.SpectralRegistration(MaxShift=.9),ref,Metadata=m);",
                          "t.verifyLessThan(norm(aligned-truth,'fro'),.25*norm(globalResult-truth,'fro'));",
                          "t.verifyEqual(transform(fitted,X(2,:),Metadata=m),aligned(2,:),AbsTol=1e-12);",
                          "t.verifyEqual(fitted.ReferenceSpectrum,ref,AbsTol=2e-15);"),
         "axis": enc(x), "options": base, "fit": enc([0.98 * ref, 1.02 * ref]), "register": enc(Xs),
         "displacements": enc(shift), "displacementsAbsTol": 0.012, "allMatched": True,
         "truthPeaks": enc(peaks), "beatsGlobal": {"maxShift": 0.9, "factor": 0.25},
         "rowAlone": {"row": 1, "absTol": 1e-12}, "referenceSpectrum": enc(ref), "referenceAbsTol": 2e-15},
        {"name": "reversedIrregularAxisProducesSameAlignedSpectrum",
         "source": pr.pin("reversedIrregularAxisProducesSameAlignedSpectrum", "row = profile(m.XAxis,peaks+[.52 -.49 .1]);",
                          "t.verifyEqual(back,fliplr(forward),AbsTol=1e-12);",
                          "t.verifyEqual(db.Displacements,d.Displacements,AbsTol=1e-12);"),
         "axis": enc(x), "options": base, "fit": enc([ref]), "register": enc([profile(x, peaks + np.array([0.52, -0.49, 0.1]))]),
         "reversed": {"absTol": 1e-12}},
    ]
    missing = ref.copy()
    in_window = (x >= 7) & (x <= 13)
    missing[in_window] = 0
    ambiguous = ref.copy()
    a = x[in_window]
    ambiguous[in_window] = np.exp(-((a - 9.4) / 0.16) ** 2) + np.exp(-((a - 10.55) / 0.16) ** 2)
    far = profile(x, peaks + np.array([1.45, 0, 0]))
    piecewise.append({
        "name": "missingAndAmbiguousMatchesAreVisibleAndNeverImputed",
        "source": pr.pin("missingAndAmbiguousMatchesAreVisibleAndNeverImputed", "missing(m.XAxis>=7 & m.XAxis<=13) = 0;",
                         "ambiguous(inWindow) = exp(-((a-9.4)/.16).^2)+exp(-((a-10.55)/.16).^2);", "far = profile(m.XAxis,peaks+[1.45 0 0]);",
                         "t.verifyEqual(d.ValidRows,[true;false;false;false]);",
                         "t.verifyEqual(d.AnchorStatus(:,1),[\"matched\";\"missing\";\"ambiguous\";\"outside-bound\"]);",
                         "t.verifyNumElements(d.CandidatePositions{3,1},2);",
                         "'patworks:adaptation:UnresolvedAnchor');", "'patworks:adaptation:ReferenceAnchor');"),
        "axis": enc(x), "options": base, "fit": enc([ref]), "register": enc([ref, missing, ambiguous, far]),
        "validRows": [True, False, False, False], "firstAnchorStatus": ["matched", "missing", "ambiguous", "outside-bound"],
        "nanRowsFrom": 1, "candidateCount": {"row": 2, "anchor": 0, "count": 2},
        "transformError": {"X": enc([missing]), "error": "patworks:adaptation:UnresolvedAnchor"},
        "fitError": {"X": enc([missing]), "error": "patworks:adaptation:ReferenceAnchor"},
    })
    axis15 = np.arange(15.0)
    ref15 = np.zeros(15)
    ref15[3] = 4
    ref15[11] = -3
    row15 = ref15.copy()
    row15[4] = 4
    piecewise.append({
        "name": "plateauAndTroughHaveExplicitInterpretations",
        "source": pr.pin("plateauAndTroughHaveExplicitInterpretations", "AnchorWindows=[1 6;8 13],MaxShift=1,Polarity=[\"max\",\"min\"]);",
                         "t.verifyEqual(d.AnchorStatus,[\"ambiguous\",\"matched\"]);", "t.verifyEqual(d.ObservedPositions(2),11);"),
        "axis": enc(axis15), "options": {"windows": [[1, 6], [8, 13]], "maxShift": 1, "polarity": ["max", "min"]},
        "fit": enc([ref15]), "register": enc([row15]), "status": [["ambiguous", "matched"]], "observed": {"anchor": 1, "value": 11},
    })
    piecewise.append({
        "name": "explicitReferenceAndMinimumProminenceRejectSmallPeaks",
        "source": pr.pin("explicitReferenceAndMinimumProminenceRejectSmallPeaks", "MinProminence=.2,MaxShift=.9,Reference=ref);",
                         "fitted = fit(template,ref+.2,Metadata=m);", "t.verifyEqual(fitted.ReferenceSpectrum,ref);",
                         "t.verifyEqual(d.AnchorStatus,repmat(\"missing\",1,3));"),
        "axis": enc(x), "options": {"windows": base["windows"], "minProminence": 0.2, "maxShift": 0.9, "reference": enc(ref)},
        "fit": enc([ref + 0.2]), "register": enc([0.01 * ref]), "referenceSpectrum": enc(ref), "referenceAbsTol": 0,
        "status": [["missing", "missing", "missing"]],
    })
    piecewise.append({
        "name": "overlappingWindowsAndUncoveredWindowsFailEarly",
        "source": pr.pin("overlappingWindowsAndUncoveredWindowsFailEarly", "AnchorWindows=[1 4;3 6]), ...",
                         "opts = patworks.adaptation.PiecewiseSpectralRegistration(AnchorWindows=[-3 2;3 6]);",
                         "t.verifyError(@()fit(opts,ones(1,10),Metadata=m),'patworks:adaptation:AnchorWindows');"),
        "axis": list(range(1, 11)), "constructError": {"options": {"windows": [[1, 4], [3, 6]]}, "error": "patworks:adaptation:AnchorWindows"},
        "options": {"windows": [[-3, 2], [3, 6]]}, "fit": enc(np.ones((1, 10))), "fitErrorOnly": "patworks:adaptation:AnchorWindows",
    })
    skipped = [{"case": "PiecewiseRegistrationTest/pipelinePreservesCroppedSchemaAndChecksOriginalIdentity, diagnosticPlotShowsFailedAnchor",
                "reason": "registration is not a pipeline step in the port, and plotting is the page's"},
               {"case": "RegistrationHandoffExpansionTest/calibratedRegistrationSurvivesValuePersistence",
                "reason": "MATLAB save/load; the port's describe() records the options and axis"}]
    return cases, piecewise, skipped


# ------------------------------------------------------------ kernel test

def kernel_cases(root):
    src = Source(root, "KernelTwoSampleTest.m")
    sigma = 2.0

    def k(d):
        return np.exp(-(np.asarray(d, float) ** 2) / (2 * sigma ** 2))
    within_a = k(3)
    within_b = (k(2) + k(3) + k(1)) / 3
    across = np.mean(k([2, 4, 5, 1, 1, 2]))
    cases = [
        {"name": "agreesWithOffDiagonalFormulaForUnequalGroups",
         "source": src.pin("agreesWithOffDiagonalFormulaForUnequalGroups", "a=[-1;2];", "b=[1;3;4];", "sigma=2;",
                           "t.verifyEqual(r.MMD2,withinA+withinB-2*across,AbsTol=2e-14);",
                           "t.verifyEqual(r.MMD2,swapped.MMD2,AbsTol=2e-14);", "t.verifyEqual([r.ReferenceUnits r.NewUnits],[2 3]);",
                           "t.verifyEqual(r.BandwidthMethod,\"specified\");", "t.verifyEmpty(r.PValue);"),
         "reference": [-1, 2], "incoming": [1, 3, 4], "options": {"kernelScale": 2},
         "mmd2": float(within_a + within_b - 2 * across), "absTol": 2e-14, "swapped": True, "units": [2, 3],
         "bandwidthMethod": "specified", "pValueNull": True},
    ]
    x = np.linspace(-1, 1, 35)
    cases.append({"name": "sameMarginalsCanHaveDifferentJointDistributions",
                  "source": src.pin("sameMarginalsCanHaveDifferentJointDistributions", "x=linspace(-1,1,35)';",
                                    "reference=[x x];", "incoming=[x -x];", "KernelScale=.55,NumPermutations=199,Seed=341);",
                                    "t.verifyGreaterThan(r.MMD2,0.1);", "t.verifyLessThanOrEqual(r.PValue,.02);",
                                    "t.verifyEqual(r.PValue,(r.ExtremeCount+1)/200);"),
                  "reference": enc(np.column_stack([x, x])), "incoming": enc(np.column_stack([x, -x])),
                  "options": {"kernelScale": 0.55, "numPermutations": 199, "seed": 341},
                  "mmd2Above": 0.1, "pValueAtMost": 0.02, "pValueFromExtreme": 200})
    dists = [2, 3, 8, 9, 1, 6, 7, 5, 6, 1]
    cases.append({"name": "medianUsesAllUniquePairsAndIsInvariantToLabels",
                  "source": src.pin("medianUsesAllUniquePairsAndIsInvariantToLabels", "a=[0;2]; b=[3;8;9];",
                                    "alternate=patworks.monitoring.kernelTwoSampleTest([0;9],[2;3;8]);",
                                    "t.verifyEqual(r.Bandwidth,median([2 3 8 9 1 6 7 5 6 1]));",
                                    "t.verifyEqual(r.BandwidthMethod,\"pooled median\");"),
                  "reference": [0, 2], "incoming": [3, 8, 9], "options": {}, "bandwidth": float(np.median(dists)),
                  "alternate": {"reference": [0, 9], "incoming": [2, 3, 8]}, "bandwidthMethod": "pooled median"})
    cases.append({"name": "permutationRetainsSeedAndCallerState",
                  "source": src.pin("permutationRetainsSeedAndCallerState", "a=[0;1;3]; b=[4;6;8;9];",
                                    "one=patworks.monitoring.kernelTwoSampleTest(a,b,NumPermutations=25,Seed=71);",
                                    "t.verifyEqual(one.NullStatistics,two.NullStatistics);",
                                    "t.verifyTrue(all(isfinite(one.NullStatistics)));"),
                  "reference": [0, 1, 3], "incoming": [4, 6, 8, 9], "options": {"numPermutations": 25, "seed": 71},
                  "repeatable": True, "finiteNull": True})
    cases.append({"name": "repeatedScansBecomeOneIndependentSpectrumPerSpecimen",
                  "source": src.pin("repeatedScansBecomeOneIndependentSpectrumPerSpecimen", "ref=[1;3;8;10]; newer=[3;5;6;9];",
                                    "ReferenceSpecimenIDs=[\"p1\";\"p1\";\"p2\";\"p3\"], ...",
                                    "NewSpecimenIDs=[\"q1\";\"q1\";\"q2\";\"q3\"],NumPermutations=29,Seed=2);",
                                    "b=patworks.monitoring.kernelTwoSampleTest([2;8;10],[4;6;9],NumPermutations=29,Seed=2);",
                                    "t.verifyEqual(a.ReferenceScanCounts,[2;1;1]);", "t.verifyEqual(a.MMD2,b.MMD2,AbsTol=2e-14);",
                                    "t.verifyEqual(a.NullStatistics,b.NullStatistics,AbsTol=2e-14);", "t.verifyEqual(a.Unit,\"specimen\");"),
                  "reference": [1, 3, 8, 10], "incoming": [3, 5, 6, 9],
                  "options": {"referenceSpecimenIds": ["p1", "p1", "p2", "p3"], "newSpecimenIds": ["q1", "q1", "q2", "q3"], "numPermutations": 29, "seed": 2},
                  "sameAs": {"reference": [2, 8, 10], "incoming": [4, 6, 9], "options": {"numPermutations": 29, "seed": 2}, "absTol": 2e-14},
                  "scanCounts": [[2, 1, 1], [2, 1, 1]], "unit": "specimen"})
    cases.append({"name": "identicalSpectraAndDuplicateDominatedBandwidth",
                  "source": src.pin("identicalSpectraAndDuplicateDominatedBandwidth",
                                    "a=patworks.monitoring.kernelTwoSampleTest(ones(4,7),ones(3,7),NumPermutations=12);",
                                    "t.verifyEqual(a.NullStatistics,zeros(12,1));", "t.verifyEqual(a.Bandwidth,0);",
                                    "r=patworks.monitoring.kernelTwoSampleTest([0;0;0],[0;0;3],NumPermutations=7);",
                                    "t.verifyEqual(r.Bandwidth,3);", "t.verifyEqual(r.BandwidthMethod,\"pooled positive median\");",
                                    "t.verifyEqual(r.PValue,1);"),
                  "reference": enc(np.ones((4, 7))), "incoming": enc(np.ones((3, 7))), "options": {"numPermutations": 12},
                  "mmd2": 0, "absTol": 0, "pValue": 1, "nullZeros": 12, "bandwidth": 0,
                  "second": {"reference": [0, 0, 0], "incoming": [0, 0, 3], "options": {"numPermutations": 7},
                             "bandwidth": 3, "bandwidthMethod": "pooled positive median", "pValue": 1}})
    cases.append({"name": "finiteSampleStatisticMayBeNegative",
                  "source": src.pin("finiteSampleStatisticMayBeNegative", "r=patworks.monitoring.kernelTwoSampleTest([0;1],[0;1],KernelScale=1);",
                                    "t.verifyEqual(r.MMD2,exp(-.5)-1,AbsTol=1e-14);"),
                  "reference": [0, 1], "incoming": [0, 1], "options": {"kernelScale": 1}, "mmd2": math.exp(-0.5) - 1, "absTol": 1e-14})
    errors = {"source": src.pin("rejectsSharedSpecimensMissingUnitsAndOversizeKernels",
                                "ReferenceSpecimenIDs=[1;2],NewSpecimenIDs=[2;3]), ...",
                                "'patworks:monitoring:KernelUnits');", "MaxKernelBytes=32),'patworks:monitoring:KernelMemory');",
                                "t.verifyError(@()f(ones(2,3),ones(3,2)),'patworks:monitoring:KernelWidth');",
                                "KernelScale=[1 2]),'patworks:monitoring:KernelBandwidth');"),
              "cases": [
                  {"reference": [1, 2], "incoming": [5, 6], "options": {"referenceSpecimenIds": [1, 2], "newSpecimenIds": [2, 3]}, "error": "patworks:monitoring:KernelSpecimens"},
                  {"reference": [1, 2], "incoming": [5, 6], "options": {"referenceSpecimenIds": [1, 2]}, "error": "patworks:monitoring:KernelSpecimens"},
                  {"reference": [1, 2], "incoming": [5, 6], "options": {"referenceSpecimenIds": [1, 1], "newSpecimenIds": [2, 3]}, "error": "patworks:monitoring:KernelUnits"},
                  {"reference": [1, 2], "incoming": [5, 6], "options": {"maxKernelBytes": 32}, "error": "patworks:monitoring:KernelMemory"},
                  {"reference": enc(np.ones((2, 3))), "incoming": enc(np.ones((3, 2))), "options": {}, "error": "patworks:monitoring:KernelWidth"},
                  {"reference": [1, 2], "incoming": [5, 6], "options": {"kernelScale": [1, 2]}, "error": "patworks:monitoring:KernelBandwidth"},
              ]}
    return cases, errors


# ------------------------------------------------------------ variogram

def variogram_cases(root):
    src = Source(root, "VariogramTest.m")
    lags = np.arange(1, 11, dtype=float)
    cases = [{
        "name": "aTrendHasAParabolicVariogram",
        "source": src.pin("aTrendHasAParabolicVariogram", "r = patworks.monitoring.variogram((1:20).', Relative=false);",
                          "t.verifyEqual(r.V, lags.^2 / 2, AbsTol=1e-12);", "t.verifyEqual(r.Sill, 20 * 21 / 12, AbsTol=1e-12);",
                          "t.verifyEqual(r.Nugget, 0);", "t.verifyEqual(r.Range, 9);",
                          "t.verifyEqual(r.Stratified, (lags.^2 + 1) / 12, AbsTol=1e-11);",
                          "t.verifyEqual(r.Systematic, ones(10, 1) / 12, AbsTol=1e-11);"),
        "series": list(range(1, 21)), "options": {"relative": False},
        "expect": {"lag": enc(lags), "V": [enc(lags ** 2 / 2), 1e-12], "numPairs": enc(20 - lags), "lotMean": [10.5, 1e-12],
                   "sill": [20 * 21 / 12, 1e-12], "nugget": [0, 0], "nuggetTruncated": True, "nuggetLags": 5, "range": [9, 0],
                   "stratified": [enc((lags ** 2 + 1) / 12), 1e-11], "systematic": [enc(np.ones(10) / 12), 1e-11],
                   "randomIsSill": True, "relative": False}}]
    a = np.tile([1.0, -1.0], 10)
    cases.append({
        "name": "anAlternatingSeriesAlternates",
        "source": src.pin("anAlternatingSeriesAlternates", "a = repmat([1; -1], 10, 1);",
                          "t.verifyEqual(r.V, repmat([2; 0], 5, 1), AbsTol=1e-12);", "t.verifyEqual(r.Sill, 20 / 19, AbsTol=1e-12);",
                          "t.verifyEqual(r.Range, 1);", "t.verifyEqual(r.Nugget, 1.2, AbsTol=1e-12);",
                          "t.verifyEqual(two.Nugget, 4, AbsTol=1e-12);"),
        "series": enc(a), "options": {"relative": False},
        "expect": {"V": [enc(np.tile([2.0, 0.0], 5)), 1e-12], "sill": [20 / 19, 1e-12], "range": [1, 0], "nugget": [1.2, 1e-12], "nuggetTruncated": False},
        "also": [{"options": {"relative": False, "nuggetLags": 2}, "expect": {"nugget": [4, 1e-12], "nuggetLags": 2}}]})
    q = np.arange(1, 41, dtype=float)
    a = 5 + np.sin(q / 3) + 0.2 * np.cos(2.3 * q)
    absolute_v = np.array([np.sum((a[j:] - a[:-j]) ** 2) / (2 * (40 - j)) for j in range(1, 21)])
    cases.append({
        "name": "relativeVariogramIsScaleInvariant",
        "source": src.pin("relativeVariogramIsScaleInvariant", "a = 5 + sin(q / 3) + 0.2 * cos(2.3 * q);",
                          "t.verifyEqual(relative.V, absolute.V / mean(a)^2, RelTol=1e-12);",
                          "t.verifyEqual(relative.Sill, var(a) / mean(a)^2, RelTol=1e-12);"),
        "series": enc(a), "options": {},
        "expect": {"V": [enc(absolute_v / a.mean() ** 2), 0, 1e-12], "sill": [float(np.var(a, ddof=1) / a.mean() ** 2), 0, 1e-12], "relative": True},
        "scaled": {"factor": 3, "relativeTol": 1e-12}})
    a6 = np.array([2.0, 4, 6, 8, 3, 5])
    mass = np.array([1.0, 2, 1, 2, 1, 2])
    lot = np.sum(mass * a6) / np.sum(mass)
    h = (a6 - lot) / lot * mass / mass.mean()
    cases.append({
        "name": "incrementMassesWeightTheContributions",
        "source": src.pin("incrementMassesWeightTheContributions", "a = [2; 4; 6; 8; 3; 5];", "mass = [1; 2; 1; 2; 1; 2];",
                          "h = (a - lot) / lot .* mass / mean(mass);", "t.verifyEqual(r.Heterogeneity, h, AbsTol=1e-12);",
                          "t.verifyEqual(r.V(1), sum(diff(h).^2) / (2 * 5), AbsTol=1e-12);",
                          "t.verifyEqual(r.V(3), sum((h(4:6) - h(1:3)).^2) / (2 * 3), AbsTol=1e-12);"),
        "series": enc(a6), "options": {"mass": enc(mass)},
        "expect": {"lotMean": [float(lot), 1e-12], "heterogeneity": [enc(h), 1e-12],
                   "V1": [float(np.sum(np.diff(h) ** 2) / 10), 1e-12], "V3": [float(np.sum((h[3:6] - h[0:3]) ** 2) / 6), 1e-12]},
        "equalMass": 7})
    q = np.arange(1, 31, dtype=float)
    a = 2 * np.sin(q / 4) + 0.5 * np.cos(1.9 * q) + 0.1 * q
    vg = None
    cases.append({
        "name": "errorVariancesMatchNumericalIntegration",
        "source": src.pin("errorVariancesMatchNumericalIntegration", "a = 2 * sin(q / 4) + 0.5 * cos(1.9 * q) + 0.1 * q;",
                          "r = patworks.monitoring.variogram(a, Relative=false, MaxLag=8);",
                          "S = @(lag) arrayfun(@(u) integral(V, 0, u, AbsTol=1e-12, RelTol=1e-10), lag);",
                          "t.verifyEqual(r.Stratified(j), wPrime, RelTol=1e-5);",
                          "t.verifyEqual(r.Systematic(j), 2 * w(j / 2) - wPrime, RelTol=1e-5);"),
        "series": enc(a), "options": {"relative": False, "maxLag": 8}, "quadrature": {"lags": [3, 4, 7], "relTol": 1e-5}})
    cases.append({
        "name": "incrementsAndSpacingScaleTheOutputs",
        "source": src.pin("incrementsAndSpacingScaleTheOutputs", "NumIncrements=4, Spacing=0.5);",
                          "t.verifyEqual(r.Systematic, ones(10, 1) / 48, AbsTol=1e-11);", "t.verifyEqual(r.Random, 35 / 4, AbsTol=1e-12);",
                          "t.verifyEqual(r.Range, 4.5);"),
        "series": list(range(1, 21)), "options": {"relative": False, "numIncrements": 4, "spacing": 0.5},
        "expect": {"systematic": [enc(np.ones(10) / 48), 1e-11], "stratified": [enc((lags ** 2 + 1) / 48), 1e-11],
                   "random": [35 / 4, 1e-12], "distance": enc(0.5 * lags), "range": [4.5, 0]}})
    a12 = np.arange(1, 13, dtype=float) + np.tile([0.0, 1.0], 6)
    cases.append({
        "name": "maxLagBoundsTheLagsAndTheNuggetFit",
        "source": src.pin("maxLagBoundsTheLagsAndTheNuggetFit", "a = (1:12).' + [0; 1; 0; 1; 0; 1; 0; 1; 0; 1; 0; 1];",
                          "t.verifyEqual(r.NuggetLags, 4);", "t.verifyEqual(full.NumPairs(end), 1);",
                          "t.verifyEqual(full.V(1:4), r.V, AbsTol=1e-14);",
                          "MaxLag=12), ...", "MaxLag=1), ..."),
        "series": enc(a12), "options": {"maxLag": 4}, "expect": {"nuggetLags": 4, "VLength": 4},
        "full": {"maxLag": 11, "lastPairs": 1, "absTol": 1e-14}, "errors": [{"maxLag": 12}, {"maxLag": 1}],
        "error": "patworks:monitoring:VariogramMaxLag"})
    cases.append({
        "name": "aConstantSeriesHasNoStructure",
        "source": src.pin("aConstantSeriesHasNoStructure", "r = patworks.monitoring.variogram(3 * ones(8, 1));",
                          "t.verifyEqual(r.V, zeros(4, 1));", "t.verifyFalse(r.NuggetTruncated);", "t.verifyTrue(isnan(r.Range));"),
        "series": [3.0] * 8, "options": {},
        "expect": {"V": [[0.0] * 4, 0], "nugget": [0, 0], "sill": [0, 0], "nuggetTruncated": False, "rangeNaN": True, "systematic": [[0.0] * 4, 0]}})
    q24 = np.arange(1, 25, dtype=float)
    A = np.column_stack([3 + np.sin(q24), 10 + np.mod(q24, 5)])
    cases.append({
        "name": "eachColumnIsOneSeriesAndARowIsASeries",
        "source": src.pin("eachColumnIsOneSeriesAndARowIsASeries", "A = [3 + sin(q), 10 + mod(q, 5)];",
                          "both = patworks.monitoring.variogram(A, MaxLag=6);",
                          "t.verifyEqual(both.V, [first.V second.V], AbsTol=1e-14);"),
        "matrix": enc(A), "options": {"maxLag": 6}, "columnsAbsTol": 1e-14})
    errors = {"source": src.pin("invalidInputsAreRejected", "patworks.monitoring.variogram([1 2 3]), ...",
                                "patworks.monitoring.variogram([-1; 1; -1; 1]), ...",
                                "patworks.monitoring.variogram((1:6).', Mass=[1 2 3]), ...",
                                "patworks.monitoring.variogram([1; NaN; 3; 4]), ..."),
              "cases": [{"series": [1, 2, 3], "error": "patworks:monitoring:VariogramLength"},
                        {"series": [-1, 1, -1, 1], "error": "patworks:monitoring:VariogramZeroMean"},
                        {"series": [1, 2, 3, 4, 5, 6], "options": {"mass": [1, 2, 3]}, "error": "patworks:monitoring:VariogramMass"},
                        {"series": [1, None, 3, 4], "error": "MATLAB:validators:mustBeFinite"}]}
    # The quadrature reference of errorVariancesMatchNumericalIntegration,
    # evaluated as the test does (nested adaptive quadrature of the broken
    # line through the port's own nugget and V): its inputs are the port's
    # V, so the check computes it there; here the recipe is recorded.
    del vg
    return cases, errors


# ------------------------------------------------------------ NAS

def nas_cases(root):
    src = Source(root, "NetAnalyteSignalTest.m")
    cases = [
        {"name": "referenceScaleAndBlankRMS",
         "source": src.pin("referenceScaleAndBlankRMS", "ref = [1 3 0;3 5 0];", "bg = [0 1 0;0 2 0];", "check = [2 3 1;4 -5 0];",
                           "test.verifyEqual(m.NetReferenceSpectrum,[2 0 0],AbsTol=1e-14);",
                           "test.verifyEqual(m.BlankRMS,sqrt(2.5),AbsTol=1e-14);",
                           "test.verifyEqual(m.ReferenceNetFraction,2/sqrt(20),AbsTol=1e-14);",
                           "test.verifyEqual(r.Signal,[1;-1;0],AbsTol=1e-14);",
                           "test.verifyEqual(r.NetSpectra,[2 0 3;-2 0 -1;0 0 1],AbsTol=1e-13);"),
         "reference": [[1, 3, 0], [3, 5, 0]], "background": [[0, 1, 0], [0, 2, 0]], "options": {"evaluationBlanks": [[2, 3, 1], [4, -5, 0]]},
         "model": {"backgroundRank": [1, 0], "netReferenceSpectrum": [[2, 0, 0], 1e-14], "evaluationBlankScores": [[1, 2], 1e-14],
                   "blankRMS": [math.sqrt(2.5), 1e-14], "referenceNetFraction": [2 / math.sqrt(20), 1e-14]},
         "apply": {"X": [[2, 40, 3], [-2, 0, -1], [0, 2, 1]], "returnNetSpectra": True, "signal": [[1, -1, 0], 1e-14],
                   "signalToErrorOverBlankRMS": 1e-14, "netSpectra": [[[2, 0, 3], [-2, 0, -1], [0, 0, 1]], 1e-13]}},
    ]
    bg = [[2, 0, 0], [1, 0, 0]]
    und = src.pin("undefinedCasesHaveExplicitResults", "bg = [2 0 0;1 0 0];",
                  "fitNetAnalyteSignal(bg,bg),'patworks:detection:UnresolvedNAS');",
                  "m = patworks.detection.fitNetAnalyteSignal([2 1 0],bg,EvaluationBlanks=blanks{1});",
                  "test.verifyEqual(r.Signal,1,AbsTol=1e-13);", "test.verifyTrue(isnan(r.SignalToError));",
                  "NumBackgroundComponents=2),'patworks:detection:NASRank');")
    cases.append({"name": "undefinedCasesHaveExplicitResults(UnresolvedNAS)", "source": und,
                  "reference": bg, "background": bg, "options": {}, "error": "patworks:detection:UnresolvedNAS"})
    for blanks, label in ((None, "no blanks"), (bg, "blanks in the background")):
        cases.append({"name": f"undefinedCasesHaveExplicitResults({label})", "source": und,
                      "reference": [[2, 1, 0]], "background": bg, "options": {} if blanks is None else {"evaluationBlanks": blanks},
                      "apply": {"X": [[99, 1, 0]], "signal": [[1], 1e-13], "signalToErrorNaN": True, "statusNot": "available"}})
    cases.append({"name": "undefinedCasesHaveExplicitResults(NASRank)", "source": und,
                  "reference": [[1, 1, 2]], "background": bg, "options": {"numBackgroundComponents": 2}, "error": "patworks:detection:NASRank"})
    tr = src.pin("truncationAndSpectralIdentities", "meta = struct('XAxis',[100 200 300],'XAxisUnits',\"nm\");",
                 "m = patworks.detection.fitNetAnalyteSignal([1 1 2],diag([4 2 1]), ...",
                 "test.verifyEqual(m.NetReferenceSpectrum,[0 1 2],AbsTol=1e-13);", "test.verifyEqual(r.Signal,1,AbsTol=1e-13);",
                 "meta.XAxis = [100 200 301];", "'patworks:io:FeatureAxis');")
    cases.append({"name": "truncationAndSpectralIdentities", "source": tr, "axis": [100, 200, 300], "unit": "nm",
                  "reference": [[1, 1, 2]], "background": [[4, 0, 0], [0, 2, 0], [0, 0, 1]], "options": {"numBackgroundComponents": 1},
                  "model": {"netReferenceSpectrum": [[0, 1, 2], 1e-13]},
                  "apply": {"X": [[3, 1, 2]], "signal": [[1], 1e-13]},
                  "wrongAxis": {"axis": [100, 200, 301], "X": [[3, 1, 2]], "error": "patworks:io:FeatureAxis"}})
    skipped = [{"case": "NetAnalyteSignalTest/agreesWithIndependentDenseProjection",
                "reason": "randn data (mt19937ar, seed 44): the same projector formula is the independent reference of tools/make_adaptation_reference.py on NumPy data"}]
    return cases, skipped


# ------------------------------------------------------------ metadata functions

def metadata_cases(root):
    src = Source(root, "AdaptationTest.m")
    helper = src.pin("predefinedMetadataFunctionsUseRawFieldNames", "template.fitTransform([1 2 3; 4 5 6], Metadata=metadata);",
                     "testCase.verifyEqual(actual, helperCase.expected, AbsTol=1e-12);")
    text = "\n".join(src.lines)
    for snippet in ("'value', [0.5; 1], 'expected', [0.5 1.5 2.5; 3 4 5]", "'value', [1 2 3], 'expected', [1 1 1; 4 2.5 2]",
                    "'value', [2; 3], 'expected', [2 4 6; 12 15 18]", "'value', 2, 'expected', [3 4 5; 6 7 8]"):
        if snippet not in text:
            sys.exit(f"AdaptationTest.m: helperCase line not found: {snippet}")
    helpers = [
        {"func": "subtractReference", "key": "reference", "value": [[0.5], [1]], "expected": [[0.5, 1.5, 2.5], [3, 4, 5]]},
        {"func": "divideByReference", "key": "reference", "value": [1, 2, 3], "expected": [[1, 1, 1], [4, 2.5, 2]]},
        {"func": "scaleByFactor", "key": "factor", "value": [[2], [3]], "expected": [[2, 4, 6], [12, 15, 18]]},
        {"func": "addOffset", "key": "offset", "value": 2, "expected": [[3, 4, 5], [6, 7, 8]]},
    ]
    contract = [
        {"name": "metadataFunctionAcceptsQualifiedBuiltinHandle", "source": src.pin("metadataFunctionAcceptsQualifiedBuiltinHandle",
                                                                                     "Func=@patworks.adaptation.addOffset, MetadataFields=\"offset\");",
                                                                                     "testCase.verifyEqual(actual, [4 5], AbsTol=1e-12);")},
        {"name": "customFunctionReceivesOnlyDeclaredMetadata", "source": src.pin("customFunctionReceivesOnlyDeclaredMetadata",
                                                                                  "Func=@(X, m) X + m.offset + 100*isfield(m, 'ignored'), MetadataFields=\"offset\");",
                                                                                  "testCase.verifyEqual(actual, [3 4], AbsTol=1e-12);")},
        {"name": "fittingDoesNotExecuteCustomFunction", "source": src.pin("fittingDoesNotExecuteCustomFunction", "fitted = template.fit([1 2]);",
                                                                           "testCase.verifyError(@() fitted.transform([1 2]), 'test:FunctionExecuted');")},
        {"name": "missingRequestedMetadataFailsDuringTransformation", "source": src.pin("missingRequestedMetadataFailsDuringTransformation",
                                                                                         "Metadata=struct('Offset', 3)), ...", "'patworks:adaptation:MissingMetadata');")},
        {"name": "callableMetadataDeclarationIsCheckedDuringFitting", "source": src.pin("callableMetadataDeclarationIsCheckedDuringFitting",
                                                                                         "Func=\"subtractReference\", MetadataFields=\"offset\");",
                                                                                         "'patworks:adaptation:FunctionSignature');")},
        {"name": "duplicateMetadataNamesAreRejected", "source": src.pin("duplicateMetadataNamesAreRejected", "MetadataFields=[\"offset\" \"offset\"]);",
                                                                         "'patworks:adaptation:MetadataNames');")},
        {"name": "reservedMetadataNamesAreRejected", "source": src.pin("reservedMetadataNamesAreRejected", "Func=@(X, m) X, MetadataFields=\"X\");",
                                                                        "'patworks:adaptation:MetadataNames');")},
        {"name": "validationCanBeDisabledForRawInputs", "source": src.pin("validationCanBeDisabledForRawInputs", "Func=@(X) X, Validate=false);",
                                                                           "testCase.verifyEqual(changedWidth, [1 NaN 3]);",
                                                                           "testCase.verifyEqual(fitted.NumFeaturesIn, 0);")},
        {"name": "ordinaryTransformerDoesNotValidateCallableOutput", "source": src.pin("ordinaryTransformerDoesNotValidateCallableOutput",
                                                                                        "MetadataFunctionTransformer(Func=@(X) X(:, 1));",
                                                                                        "testCase.verifyEqual(actual, [1; 3], AbsTol=1e-12);")},
        {"name": "eagerValidationExecutesFunctionOnce", "source": src.pin("eagerValidationExecutesFunctionOnce",
                                                                           "testCase.verifyEqual(getCount(), 1);")},
        {"name": "eagerValidationEnforcesFeaturePreservation", "source": src.pin("eagerValidationEnforcesFeaturePreservation",
                                                                                  "@(X) X(:, 1), [1 2; 3 4]), 'patworks:adaptation:OutputContract');")},
        {"name": "eagerValidationCanAllowChangedFeatureCount", "source": src.pin("eagerValidationCanAllowChangedFeatureCount",
                                                                                  "@(X) X(:, 1), [1 2; 3 4], PreserveFeatures=false);")},
        {"name": "eagerValidationRejectsNonfiniteOutput", "source": src.pin("eagerValidationRejectsNonfiniteOutput",
                                                                             "@(X) NaN(size(X)), [1 2]), 'patworks:adaptation:OutputContract');")},
    ]
    reference = json.loads((root / "tests/fixtures/metadata_validation_reference.json").read_text())

    def unpack(packed):
        shape = packed["shape"]
        return enc(np.reshape(np.asarray(packed["data"], float), shape, order="F")) if np.prod(shape) else []
    validation = []
    for case in reference["cases"]:
        validation.append({
            "name": case["name"], "status": case["status"], "calls": case["calls"], "preserveFeatures": case["preserveFeatures"],
            "X": unpack(case["X"]), "metadata": {k: unpack(v) for k, v in case["metadata"].items()},
            "output": unpack(case["output"]) if case["status"] == "success" else None,
            "error": case.get("nativeErrorIdentifier"),
        })
    return {"helpers": {"source": helper, "cases": helpers}, "contract": contract,
            "validation": {"source": {"file": "tests/fixtures/metadata_validation_reference.json", "metadata": reference["metadata"]},
                           "cases": validation, "absTol": 1e-13}}


# ------------------------------------------------------------ reference runs

def run_fixture():
    """ReferenceRunTest's fixture(), 0-based where the API is (Component)."""
    time = np.arange(8.0)
    scans = [{"ScanID": f"s{int(t)}", "ScanTime": float(t)} for t in time]
    S = [[1, 0, 0], [0, 1, 0]]
    X = 10.0 ** (-np.column_stack([0.1 * time, 0.03 * time, np.zeros(8)]))
    initial = [{"Analyte": "G", "Component": 0, "Slope": 10, "Intercept": 1},
               {"Analyte": "L", "Component": 1, "Slope": 20, "Intercept": 3}]
    assays = [{"AssayID": i, "Analyte": "G", "SampleTime": st, "AvailableTime": av, "Value": v, "Role": r, "AnchorScanID": an}
              for i, st, av, v, r, an in (("a", 1, 1, 4, "calibration", "s1"), ("b", 2, 3, 8, "calibration", "s3"),
                                          ("eval", 6, 6, 99, "evaluation", "s6"))]
    return X, scans, S, initial, assays


def run_case(name, src, pins, X=None, scans=None, S=None, initial=None, assays=None, options=None, **expect):
    X0, s0, S0, i0, a0 = run_fixture()
    return {"name": name, "source": src.pin(name, *pins),
            "X": enc(X0 if X is None else X), "scans": s0 if scans is None else scans, "library": S0 if S is None else S,
            "initial": i0 if initial is None else initial, "assays": a0 if assays is None else assays,
            "options": options or {}, "expect": expect}


def reference_run_cases(root):
    src = Source(root, "ReferenceRunTest.m")
    fixture_pin = ("time=(0:7).';", "S=[1 0 0;0 1 0]; X=10.^(-[.1*time,.03*time,zeros(size(time))]);",
                   "i=table([\"G\";\"L\"],[1;2],[10;20],[1;3],VariableNames=[\"Analyte\",\"Component\",\"Slope\",\"Intercept\"]);")
    src.pin("fixture", *fixture_pin)
    time = np.arange(8.0)
    cases = []
    cases.append(run_case(
        "fixedReferenceAndAssaysAreTraceable", src,
        ("r = patworks.monitoring.replayReferenceRun(X,s,S,i,a,MinAssays=2);",
         "t.verifyEqual(g.ComponentScore,.1*s.ScanTime,AbsTol=1e-14);", "t.verifyEqual(g.Version,[0;0;0;0;1;1;1;1]);",
         "t.verifyEqual(g.Prediction,[1;2;3;4;10;12;14;16],AbsTol=1e-12);",
         "t.verifyEqual(q.Prediction.ReferenceScanID,\"s0\");", "t.verifyEqual(q.Assays.MatchedScanTime,[1;3]);",
         "t.verifyEqual(q.Calibrations.Slope,20,AbsTol=1e-12);", "t.verifyEqual(q.Calibrations.Intercept,2,AbsTol=1e-12);"),
        options={"minAssays": 2},
        gScore=[list(0.1 * time), 1e-14], gVersion=[0, 0, 0, 0, 1, 1, 1, 1], gPrediction=[[1, 2, 3, 4, 10, 12, 14, 16], 1e-12],
        traceRow=4, traceReference=["s0", 0], traceAssays=["a", "b"], traceMatchedTimes=[1, 3],
        traceSlope=[20, 1e-12], traceIntercept=[2, 1e-12], lAssays=[]))
    _, _, _, _, a = run_fixture()
    a[1]["AvailableTime"] = 5
    cases.append(run_case(
        "availabilityAndMatchedScanBothGateUpdates", src,
        ("a.AvailableTime(2)=5;", "t.verifyEqual(r.Assays.FirstEligibleRow(2),7);",
         "t.verifyEqual(r.Calibrations.FirstScanTime(r.Calibrations.Version==1),6);"),
        assays=a, options={"minAssays": 2}, firstEligible=[1, 6], version1Time=6))
    _, _, _, _, a = run_fixture()
    a[1]["AvailableTime"] = 2
    a[1]["AnchorScanID"] = "s6"
    cases.append(run_case(
        "availabilityAndMatchedScanBothGateUpdates", src,
        ("a.AvailableTime(2)=2; a.AnchorScanID(2)=\"s6\";", "t.verifyEqual(r.Assays.FirstEligibleRow(2),8);",
         "t.verifyEqual(r.Calibrations.FirstScanTime(r.Calibrations.Version==1),7);"),
        assays=a, options={"minAssays": 2}, firstEligible=[1, 7], version1Time=7))
    cases[-1]["name"] += "(anchor s6)"
    X, s, S, i, a = run_fixture()
    late = dict(a[1], AssayID="late", SampleTime=5, AvailableTime=6, AnchorScanID="s5", Value=100)
    changed = [dict(r) for r in a] + [dict(late, Value=-100)]
    changed[2]["Value"] = 9999
    cases.append(run_case(
        "futureValuesCannotChangeEarlierOutputs", src,
        ("a(4,:) = a(2,:); a.AssayID(4)=\"late\"; a.SampleTime(4)=5;", "a.AvailableTime(4)=6; a.AnchorScanID(4)=\"s5\"; a.Value(4)=100;",
         "a.Value(4)=-100; a.Value(3)=9999;",
         "short = patworks.monitoring.replayReferenceRun(X(1:7,:),s(1:7,:),S,i,a,opts{:});",
         "t.verifyEqual(full.Predictions(full.Predictions.ScanRow<=7,:),short.Predictions);",
         "t.verifyEqual(trace.Calibrations.Version,[1;2]);", "t.verifyEqual(trace.Assays.AssayID,[\"a\";\"b\";\"late\"]);"),
        assays=a + [late], options={"minAssays": 2, "predictionWindow": 3},
        shortX=enc(X[:7]), shortScans=s[:7], shortAssays=changed, sameRows=7,
        traceRow=7, traceVersions=[1, 2], traceAssays=["a", "b", "late"]))
    cases.append(run_case(
        "trailingEstimateCarriesEarlierVersions", src,
        ("r = patworks.monitoring.replayReferenceRun(X,s,S,i,a,MinAssays=2,PredictionWindow=3);",
         "t.verifyEqual(q.Contributors.ScanID,[\"s2\";\"s3\";\"s4\"]);", "t.verifyEqual(q.Contributors.Version,[0;0;1]);",
         "t.verifyEqual(q.Contributors.Weight,[-1;2;5]/6,AbsTol=1e-15);",
         "t.verifyEqual(q.Prediction.Prediction,q.Contributors.Weight.'*q.Contributors.RawPrediction,AbsTol=1e-13);",
         "t.verifyEqual(q.Calibrations.Version,[0;1]);"),
        options={"minAssays": 2, "predictionWindow": 3},
        traceRow=4, contributors=["s2", "s3", "s4"], contributorVersions=[0, 0, 1], weights=[[-1 / 6, 2 / 6, 5 / 6], 1e-15],
        weightedPrediction=1e-13, traceVersions=[0, 1], traceAssays=["a", "b"]))
    _, _, _, _, a = run_fixture()
    a[0]["AvailableTime"] = None
    a[1]["Value"] = None
    cases.append(run_case(
        "unknownTimesMissingResultsAndEvaluationStayOut", src,
        ("a.AvailableTime(1)=NaN; a.Value(2)=NaN;",
         "t.verifyEqual(r.Assays.Status,[\"unknown availability\";\"missing result\";\"evaluation only\"]);",
         "t.verifyEqual(r.Calibrations.Version,[0;0]);", "t.verifyEmpty(r.Updates);"),
        assays=a, options={"minAssays": 2},
        assayStatus=["unknown availability", "missing result", "evaluation only"], calibrationVersions=[0, 0], updates=0))
    _, s, _, _, a = run_fixture()
    for row, st, av in zip(a, (1.5, 2.75, 20), (2, 3, 21)):
        del row["AnchorScanID"]
        row["SampleTime"], row["AvailableTime"] = st, av
    cases.append(run_case(
        "automaticMatchingKeepsSampleAndScanTimes", src,
        ("a = removevars(a,'AnchorScanID');", "a.SampleTime=[1.5;2.75;20]; a.AvailableTime=[2;3;21];",
         "base=datetime(2026,1,2,TimeZone=\"UTC\");", "s.ScanTime=base+hours(s.ScanTime);",
         "t.verifyEqual(q.Assays.MatchedScanID,[\"s1\";\"s2\"]);", "t.verifyEqual(q.Assays.MatchedScanTime,base+hours([1;2]));",
         "t.verifyEqual(r.Assays.Status(3),\"unmatched scan\");"),
        assays=a, options={"minAssays": 2}, clock={"dates": "2026-01-02T00:00:00Z", "unitSeconds": 3600},
        traceRow=4, traceAssays=["a", "b"], traceMatchedIds=["s1", "s2"], traceMatchedHours=[1, 2],
        traceSampleHours=[1.5, 2.75], assayStatus3="unmatched scan"))
    X, _, _, _, _ = run_fixture()
    X[5, 1] = 0
    cases.append(run_case(
        "delayedReferenceAndInvalidChannelsCauseNoCall", src,
        ("X(6,2)=0;", "r = patworks.monitoring.replayReferenceRun(X,s,S,i,a,ReferenceScanID=\"s2\",MinAssays=2);",
         "t.verifyEqual(g.Status(1:3),[\"awaiting reference\";\"awaiting reference\";\"scored\"]);",
         "t.verifyEqual(g.RawPrediction(3),1,AbsTol=1e-14);", "t.verifyTrue(isnan(g.Prediction(6)));",
         "t.verifyEqual(r.Scans.InvalidChannels{6},2);", "t.verifyEqual(r.Assays.Status(1),\"unusable matched scan\");",
         "'patworks:monitoring:RunReference');"),
        X=X, options={"referenceScanId": "s2", "minAssays": 2},
        gStatus3=["awaiting reference", "awaiting reference", "scored"], gRaw2=[1, 1e-14], gPrediction5NaN=True,
        invalidChannels5=[1], assayStatus1="unusable matched scan",
        error={"options": {"referenceScanId": "s5"}, "id": "patworks:monitoring:RunReference"}))
    X, _, _, _, _ = run_fixture()
    X[5, 0] = NAN
    cases.append(run_case(
        "smoothingRestartsAfterUnusableScan", src,
        ("[X,s,S,i,a] = fixture(); X(6,1)=NaN;", "t.verifyEqual(q.Contributors.ScanID,\"s7\");",
         "t.verifyEqual(q.Prediction.Prediction,q.Prediction.RawPrediction);", "t.verifyEmpty(invalid.Contributors);"),
        X=X, options={"minAssays": 2, "predictionWindow": 3}, traceRow=7, contributors=["s7"], predictionIsRaw=True,
        unscoredRow=5))
    _, _, _, _, a = run_fixture()
    other = [dict(r, Analyte="L", Value=v) for r, v in zip(a[:2], (5, 6))]
    cases.append(run_case(
        "aSharedLabSampleKeepsAnalyteSpecificResults", src,
        ("other = a(1:2,:); other.Analyte(:)=\"L\"; other.Value=[5;6];", "t.verifyEqual(glucose.Assays.Value,[4;8]);",
         "t.verifyEqual(lactate.Assays.Value,[5;6]);", "t.verifyEqual(lactate.Calibrations.Component,2);",
         "replayReferenceRun(X,s,S,i,[a;a(2,:)]),'patworks:monitoring:RunID');"),
        assays=a + other, options={"minAssays": 2}, traceRow=4, gValues=[4, 8], lValues=[5, 6], lComponent=1,
        error={"assays": a + [a[1]], "options": {}, "id": "patworks:monitoring:RunID"}))
    X, _, S, _, _ = run_fixture()
    X[:, 2] = NAN
    cases.append(run_case(
        "invalidUnusedChannelAndDurationClock", src,
        ("X(:,3)=NaN; s.ScanTime=hours(s.ScanTime);", "LibraryVariables=[1 2],ReferenceScanID='s1',MinAssays=2);",
         "t.verifyEqual(r.Scans.ReferenceTime(2),hours(1));", "t.verifyEqual(r.Scans.Status(2:end),repmat(\"scored\",7,1));",
         "t.verifyEqual(r.Assays.MatchedScanTime,hours([1;3;6]));"),
        X=X, S=[row[:2] for row in S], options={"libraryVariables": [0, 1], "referenceScanId": "s1", "minAssays": 2},
        referenceTime0Missing=True, referenceTime1=1, scanStatusFrom1="scored", matchedTimes=[1, 3, 6]))
    X, _, _, _, _ = run_fixture()
    X[3] = X[1]
    cases.append(run_case(
        "equalScoresDoNotProduceAnUnidentifiedCalibration", src,
        ("X(4,:)=X(2,:);", "t.verifyEqual(r.Updates.Status(end),\"indistinguishable anchor scores\");",
         "t.verifyEqual(r.Updates.ActiveVersion(end),0);"),
        X=X, options={"minAssays": 2}, lastUpdate=["indistinguishable anchor scores", 0]))
    _, s, _, _, a = run_fixture()
    late = [dict(r) for r in a]
    late[0]["AvailableTime"] = 0
    dup = [dict(r) for r in s]
    dup[1]["ScanID"] = dup[0]["ScanID"]
    cases.append(run_case(
        "axesAndReferenceClockAreChecked", src,
        ("ScanAxis=[1200 1150 1100],LibraryAxis=[1200 1150 1100]);", "t.verifyEqual(r.Grid.Basis,\"verified coordinates\");",
         "t.verifyEqual(r.Calibrations.Version,[0;0]);", "ScanAxis=[1 2 3],LibraryAxis=[2 3 4]),'patworks:monitoring:RunGrid');",
         "a.AvailableTime(1)=0;", "t.verifyError(@()patworks.monitoring.replayReferenceRun(X,s,S,i,a),'patworks:monitoring:RunClock');",
         "s.ScanID(2)=s.ScanID(1);"),
        assays=[], options={"scanAxis": [1200, 1150, 1100], "libraryAxis": [1200, 1150, 1100]},
        basis="verified coordinates", calibrationVersions=[0, 0],
        errors=[{"options": {"scanAxis": [1, 2, 3], "libraryAxis": [2, 3, 4]}, "id": "patworks:monitoring:RunGrid"},
                {"assays": late, "options": {}, "id": "patworks:monitoring:RunClock"},
                {"assays": late, "scans": dup, "options": {}, "id": "patworks:monitoring:RunID"}]))
    # scoresAreExactWhenBandsSlopeBeyondTheCrop, SpectralWindow 1 (the
    # windows 3 and 9 need MATLAB's smoothdata LOESS, not ported).
    p = 60
    grid = np.arange(1, p + 1, dtype=float)
    full = np.vstack([np.exp(-((grid - 12) / 6) ** 2), np.exp(-((grid - 35) / 8) ** 2) + .3 * np.exp(-((grid - 58) / 5) ** 2)])
    c = np.array([[0, 0], [.5, 0], [1, 0], [2, 0], [0, 1], [.7, -.3]])
    X = 10.0 ** (-c @ full)
    scans = [{"ScanID": f"s{k}", "ScanTime": float(k - 1)} for k in range(1, 7)]
    initial = [{"Analyte": "A", "Component": 0, "Slope": 1, "Intercept": 0}, {"Analyte": "B", "Component": 1, "Slope": 1, "Intercept": 0}]
    pins = ("full=[exp(-((grid-12)/6).^2); exp(-((grid-35)/8).^2)+.3*exp(-((grid-58)/5).^2)];",
            "c=[0 0;.5 0;1 0;2 0;0 1;.7 -.3];", "for vars={15:50, 15:2:59, [14 15 17 20 24 29 33 38 41 44 50 51]}",
            "t.verifyEqual(r.ComponentScores,c,AbsTol=1e-10);")
    for label, one_based in (("15:50", range(15, 51)), ("15:2:59", range(15, 60, 2)),
                             ("[14 15 17 ... 51]", (14, 15, 17, 20, 24, 29, 33, 38, 41, 44, 50, 51))):
        cols = [v - 1 for v in one_based]
        case = run_case("scoresAreExactWhenBandsSlopeBeyondTheCrop", src, pins, X=X, scans=scans, S=enc(full[:, cols]),
                        initial=initial, assays=[], options={"libraryVariables": cols, "spectralMethod": "centered-gradient"},
                        scores=[enc(c), 1e-10])
        case["name"] += f"(LibraryVariables={label}, SpectralWindow=1)"
        cases.append(case)
    X2 = X.copy()
    X2[3, 2] = NAN
    case = run_case("scoresAreExactWhenBandsSlopeBeyondTheCrop", src,
                    ("X(4,3)=NaN;", "t.verifyEqual(r.Scans.Status(4),\"scored\");", "t.verifyEqual(r.ComponentScores(4,:),c(4,:),AbsTol=1e-10);"),
                    X=X2, scans=scans, S=enc(full[:, 14:50]), initial=initial, assays=[],
                    options={"libraryVariables": list(range(14, 50)), "spectralMethod": "centered-gradient"},
                    scanStatus3="scored", score3=[list(c[3]), 1e-10])
    case["name"] += "(an invalid channel outside LibraryVariables)"
    cases.append(case)
    skipped = [{"case": "ReferenceRunTest/gradientAndChannelCropAgreeWithIndependentScanSolve",
                "reason": "SpectralWindow=3 (MATLAB's smoothdata LOESS) is not ported; check_adaptation checks that it is refused, and the independent reference checks centered-gradient with SpectralWindow 1 on cropped, non-contiguous channels"},
               {"case": "ReferenceRunTest/scoresAreExactWhenBandsSlopeBeyondTheCrop (SpectralWindow 3 and 9)",
                "reason": "LOESS smoothing not ported; SpectralWindow 1 checked on the same three crops"},
               {"case": "ReferenceRunTest (traceRunPrediction)",
                "reason": "traceRunPrediction is not in this group: its assertions are checked on the replay's own rows (versions in the window, the version's assays, the endpoint weights)"}]
    return cases, skipped


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    transfer, transfer_errors, transfer_properties, skipped_transfer = transfer_cases(root)
    lss, lss_errors, skipped_lss = lss_cases(root)
    registration, piecewise, skipped_registration = registration_cases(root)
    kernel, kernel_errors = kernel_cases(root)
    variogram, variogram_errors = variogram_cases(root)
    nas, skipped_nas = nas_cases(root)
    reference_runs, skipped_runs = reference_run_cases(root)
    out = {
        "source": {"repository": "PATworks", "commit": commit, "script": "tools/extract_adaptation_fixtures.py"},
        "transfer": transfer, "transferErrors": transfer_errors, "transferProperties": transfer_properties,
        "lss": lss, "lssErrors": lss_errors,
        "registration": registration, "piecewise": piecewise,
        "kernel": kernel, "kernelErrors": kernel_errors,
        "variogram": variogram, "variogramErrors": variogram_errors,
        "nas": nas, "metadata": metadata_cases(root), "referenceRun": reference_runs,
        "skipped": skipped_transfer + skipped_lss + skipped_registration + skipped_nas + skipped_runs,
    }
    # Matrices that recur (the designed sets of LSS) are written once, in
    # "shared", and referred to as {"ref": k} wherever a case has an "X".
    shared, seen = [], {}

    def share(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "X" and isinstance(value, list) and len(json.dumps(value)) > 2000:
                    text = json.dumps(value)
                    if text not in seen:
                        seen[text] = len(shared)
                        shared.append(value)
                    node[key] = {"ref": seen[text]}
                else:
                    share(value)
        elif isinstance(node, list):
            for item in node:
                share(item)
    share(out["lss"])
    share(out["lssErrors"])
    out["shared"] = shared
    target = pathlib.Path(__file__).resolve().parent.parent / "crates/patworks-core/tests/fixtures/adaptation_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    count = sum(len(out[k]) for k in ("transfer", "lss", "registration", "piecewise", "kernel", "variogram", "nas", "referenceRun"))
    print(f"wrote {target.relative_to(target.parents[4])}: {count} cases, PATworks {commit}")


if __name__ == "__main__":
    main()

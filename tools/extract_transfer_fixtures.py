#!/usr/bin/env python3
"""Copy PATworks' reference cases of calibration transfer into one JSON.

    python3 -I tools/extract_transfer_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/transfer_patworks.json, read by
crates/patworks-core/tests/transfer_reference.rs and tools/check_transfer.mjs.

Two kinds of source in the PATworks repository:

1. tests/fixtures/upstream_reference.json, which tests/ReferenceTest.m holds
   PATworks to (AbsTol per case, RelTol 1e-8): every "adaptation_*" case of
   DirectStandardization, PiecewiseDirectStandardization,
   SpectralSpaceTransform, XAxisInterpolator and the reference helpers
   (MetadataFunctionTransformer with subtractReference, divideByReference,
   scaleByFactor, addOffset). The numbers come from chemotools d6e26c5.
   The "*_identity" cases (no XSource: PATworks warns and returns the
   spectra) are written to "skipped" with the reason: the port refuses a
   transfer without its paired standards.

2. Hand cases written into the MATLAB tests (AdaptationTest.m,
   AdvancedTransferTest.m, AxisAndBugFixesTest.m, NativeReviewContractsTest.m
   and the +plsreview fixture). Each case quotes MATLAB lines that must occur
   verbatim in its test function (line numbers recorded); if one is gone the
   script stops, so a changed upstream test cannot leave a stale fixture.
   Expected values are the tests' own expressions evaluated with NumPy.
   Three tests draw from RandStream("twister", Seed=s): MATLAB's mt19937ar
   with init_genrand seeding, which is NumPy's RandomState(s); rand(stream,
   m, n) fills column-major, so it is random_sample(m*n).reshape((m, n),
   order="F"). Tests that use randn (AdvancedTransferTest's pairedInstruments)
   cannot be reproduced without MATLAB and are not transcribed.

Fixture arrays are row-major nested lists; NaN is written as null.
"""
import json
import pathlib
import re
import subprocess
import sys

import numpy as np

NAN = float("nan")


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines)
                      if re.search(rf"^\s*function\b.*\b{test}\(", line) or line.strip() == f"case \"{test}\""
                      or line.startswith(f"classdef {test} ")), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def encode(array):
    array = np.asarray(array, dtype=float)
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def twister(seed):
    stream = np.random.RandomState(seed)

    def rand(m, n=None):
        n = m if n is None else n
        return stream.random_sample(m * n).reshape((m, n), order="F")
    return rand


def transfer_case(name, source, method, options, secondary, primary, apply,
                  abs_tol, rel_tol=0.0, **extra):
    case = {"name": name, "source": source, "method": method, "options": options,
            "secondary": encode(np.atleast_2d(secondary)), "primary": encode(np.atleast_2d(primary)),
            "apply": [{"X": encode(np.atleast_2d(x)), "expected": encode(np.atleast_2d(e))}
                      for x, e in apply],
            "absTol": abs_tol, "relTol": rel_tol}
    case.update(extra)
    return case


def affine_standards():
    # AdaptationTest.m and AdvancedTransferTest.m: affineStandards()
    offsets = np.arange(2, 7, dtype=float)
    profile = np.arange(1, 6, dtype=float)
    X = np.arange(1, 7, dtype=float)[:, None] * profile + offsets
    Xtest = np.array([7.0, 8.0])[:, None] * profile + offsets
    source = 1.5 * X + 0.1 * profile
    expected = 1.5 * Xtest + 0.1 * profile
    return X, source, Xtest, expected


def hand_cases(root):
    ad = Source(root, "AdaptationTest.m")
    adv = Source(root, "AdvancedTransferTest.m")
    axis = Source(root, "AxisAndBugFixesTest.m")
    review = Source(root, "pls_review/NativeReviewContractsTest.m")
    review_data = Source(root, "pls_review/+plsreview/data.m")
    transfers, interpolations, helpers = [], [], []
    affine_pin = ("offsets = 2:6;", "X = (1:6).'*(1:5) + offsets;", "Xtest = [7; 8]*(1:5) + offsets;",
                  "source = 1.5*X + 0.1*(1:5);", "expected = 1.5*Xtest + 0.1*(1:5);")
    ad.pin("affineStandards", *affine_pin)
    X, source, Xtest, expected = affine_standards()

    mapping = np.array([[2, 0.1, 0], [0, 3, 0.2], [0.3, 0, 4]])
    transfers.append(transfer_case(
        "directStandardizationLearnsGlobalMap",
        ad.pin("directStandardizationLearnsGlobalMap", "mapping = [2 0.1 0; 0 3 0.2; 0.3 0 4];",
               "fitted = template.fit(eye(3), Metadata=struct('XSource', mapping));",
               "testCase.verifyEqual(actual, [1 2 3]*mapping, AbsTol=1e-12);",
               "testCase.verifySize(fitted.V, [3 3]);"),
        "DirectStandardization", {}, np.eye(3), mapping,
        [(np.array([[1.0, 2, 3]]), np.array([[1.0, 2, 3]]) @ mapping)], 1e-12, rank=3))
    Xr = np.array([[1.0, 2], [2, 4], [3, 6]])
    transfers.append(transfer_case(
        "directStandardizationHandlesRankDeficiency",
        ad.pin("directStandardizationHandlesRankDeficiency", "X = [1 2; 2 4; 3 6];",
               "fitted = template.fit(X, Metadata=struct('XSource', 2*X));",
               "testCase.verifyEqual(actual, [8 16], AbsTol=1e-11);"),
        "DirectStandardization", {}, Xr, 2 * Xr, [(np.array([[4.0, 8]]), np.array([[8.0, 16]]))], 1e-11))
    transfers.append(transfer_case(
        "directZeroRankMapRemainsZero",
        ad.pin("directZeroRankMapRemainsZero",
               "fitted = template.fit(zeros(3, 2), Metadata=struct('XSource', ones(3, 2)));",
               "testCase.verifyEqual(actual, [0 0], AbsTol=1e-12);"),
        "DirectStandardization", {}, np.zeros((3, 2)), np.ones((3, 2)),
        [(np.array([[1.0, 2]]), np.zeros((1, 2)))], 1e-12))
    for kind in ("DirectStandardization", "PiecewiseDirectStandardization", "SpectralSpaceTransform"):
        transfers.append(transfer_case(
            f"sourceStandardsMustBePaired_{kind}",
            ad.pin("sourceStandardsMustBePaired", "metadata = struct('XSource', ones(4, 3));",
                   "testCase.verifyError(@() template.fit(ones(3, 3), Metadata=metadata), ...",
                   "'patworks:adaptation:SourceSize');"),
            kind, {}, np.ones((3, 3)), np.ones((4, 3)), [], 0.0,
            error="patworks:adaptation:SourceSize"))
    for storage in ("dense", "band"):
        for scale in (True, False):
            transfers.append(transfer_case(
                f"piecewiseMapsIncludeLocalCenteringAndScaling_{storage}_{scale}",
                ad.pin("piecewiseMapsIncludeLocalCenteringAndScaling",
                       "WindowLength=1, NumComponents=1, ...",
                       "Storage=pdsCase.storage, Scale=pdsCase.scale);",
                       "testCase.verifyEqual(actual, expected, AbsTol=1e-10);"),
                "PiecewiseDirectStandardization",
                {"WindowLength": 1, "NumComponents": 1, "Storage": storage, "Scale": scale},
                X, source, [(Xtest, expected)], 1e-10))
    transfers.append(transfer_case(
        "bandStoragePreservesOversizedHalfWindow",
        ad.pin("bandStoragePreservesOversizedHalfWindow", "NumComponents=1, Storage=\"band\");",
               "testCase.verifySize(fitted.CoefBand, [5 51]);",
               "testCase.verifyEqual(actual, expected, AbsTol=1e-10);"),
        "PiecewiseDirectStandardization", {"NumComponents": 1, "Storage": "band"},
        X, source, [(Xtest, expected)], 1e-10))
    transfers.append(transfer_case(
        "piecewiseRejectsComponentsBeyondBoundaryWindow",
        ad.pin("piecewiseRejectsComponentsBeyondBoundaryWindow", "WindowLength=1, NumComponents=3);",
               "'patworks:adaptation:TooManyComponents');"),
        "PiecewiseDirectStandardization", {"WindowLength": 1, "NumComponents": 3},
        X, source, [], 0.0, error="patworks:adaptation:TooManyComponents"))
    transfers.append(transfer_case(
        "spectralSpaceMapsAnAffineSharedLatentSignal",
        ad.pin("spectralSpaceMapsAnAffineSharedLatentSignal",
               "template = patworks.adaptation.SpectralSpaceTransform(NumComponents=1);",
               "testCase.verifyEqual(actual, expected, AbsTol=1e-10);",
               "testCase.verifySize(fitted.T, [5 5]);"),
        "SpectralSpaceTransform", {"NumComponents": 1}, X, source, [(Xtest, expected)], 1e-10))
    transfers.append(transfer_case(
        "spectralSpaceUsesPopulationDomainDeviations",
        ad.pin("spectralSpaceUsesPopulationDomainDeviations", "NumComponents=1, WithStd=true);",
               "testCase.verifyEqual(fitted.TargetStd, std(X, 1, 1), AbsTol=1e-12);",
               "testCase.verifyEqual(actual, expected, AbsTol=1e-10);"),
        "SpectralSpaceTransform", {"NumComponents": 1, "WithStd": True}, X, source,
        [(Xtest, expected)], 1e-10))
    transfers.append(transfer_case(
        "spectralSpaceWarnsForConstantTargetVariables",
        ad.pin("spectralSpaceWarnsForConstantTargetVariables",
               "metadata = struct('XSource', [1 3; 2 5; 3 7]);",
               "testCase.verifyWarning(@() template.fit([1 2; 1 4; 1 6], Metadata=metadata), ...",
               "'patworks:adaptation:ConstantTarget');"),
        "SpectralSpaceTransform", {"NumComponents": 1, "WithStd": True},
        np.array([[1.0, 2], [1, 4], [1, 6]]), np.array([[1.0, 3], [2, 5], [3, 7]]), [], 0.0,
        warning="patworks:adaptation:ConstantTarget"))
    transfers.append(transfer_case(
        "spectralSpaceWarnsForConstantSourceVariables",
        ad.pin("spectralSpaceWarnsForConstantSourceVariables",
               "metadata = struct('XSource', [3 2; 3 5; 3 8]);",
               "testCase.verifyWarning(@() template.fit([1 2; 2 4; 3 6], Metadata=metadata), ...",
               "'patworks:adaptation:ConstantSource');"),
        "SpectralSpaceTransform", {"NumComponents": 1, "WithStd": True},
        np.array([[1.0, 2], [2, 4], [3, 6]]), np.array([[3.0, 2], [3, 5], [3, 8]]), [], 0.0,
        warning="patworks:adaptation:ConstantSource"))

    # AdvancedTransferTest.m
    profile = np.array([1.0, 3, 2, 5, 4])
    Xo = np.arange(1, 7, dtype=float)[:, None] * profile
    Xo_test = np.array([7.0, 8])[:, None] * profile
    for scale in (False, True):
        transfers.append(transfer_case(
            f"noBackgroundFitsThroughTheOrigin_{scale}",
            adv.pin("noBackgroundFitsThroughTheOrigin", "profile = [1 3 2 5 4];", "X = (1:6).'*profile;",
                    "source = 1.5*X;", "Xtest = [7; 8]*profile;",
                    "WindowLength=1, NumComponents=1, Scale=scale, ...", "BackgroundCorrection=false).fit(X, ...",
                    "testCase.verifyEqual(fitted.Bias, zeros(1, 5));",
                    "testCase.verifyEqual(fitted.transform(Xtest), 1.5*Xtest, AbsTol=1e-10);"),
            "PiecewiseDirectStandardization",
            {"WindowLength": 1, "NumComponents": 1, "Scale": scale, "BackgroundCorrection": False},
            Xo, 1.5 * Xo, [(Xo_test, 1.5 * Xo_test)], 1e-10, biasZero=True))
    for background in (True, False):
        transfers.append(transfer_case(
            f"backgroundCorrectionCapturesAnOffset_{background}",
            adv.pin("backgroundCorrectionCapturesAnOffset",
                    "WindowLength=1, NumComponents=1, BackgroundCorrection=true).fit( ...",
                    "WindowLength=1, NumComponents=1, BackgroundCorrection=false).fit( ...",
                    "testCase.verifyEqual(withBackground.transform(Xtest), expected, AbsTol=1e-10);",
                    "testCase.verifyEqual(withoutBackground.Bias, zeros(1, 5));"),
            "PiecewiseDirectStandardization",
            {"WindowLength": 1, "NumComponents": 1, "BackgroundCorrection": background},
            X, source, [(Xtest, expected)] if background else [], 1e-10, biasZero=not background))
    transfers.append(transfer_case(
        "invalidInputsRaiseAdaptationErrors_EvenSecondWindow",
        adv.pin("invalidInputsRaiseAdaptationErrors",
                "testCase.verifyError(@() patworks.adaptation.PiecewiseDirectStandardization( ...",
                "PoolingWindow=2), 'patworks:adaptation:EvenSecondWindow');"),
        "PiecewiseDirectStandardization", {"PoolingWindow": 2}, X, source, [], 0.0,
        error="patworks:adaptation:EvenSecondWindow"))

    # AxisAndBugFixesTest.m
    rand = twister(6)
    primary = rand(3, 12)
    secondary = primary + 0.01 * rand(3, 12)
    transfers.append(transfer_case(
        "pdsWarnsOncePerFitForUnstableWindows",
        axis.pin("pdsWarnsOncePerFitForUnstableWindows", 'stream = RandStream("twister", Seed=6);',
                 "primary = rand(stream, 3, 12);", "secondary = primary + 0.01*rand(stream, 3, 12);",
                 "WindowLength=3, NumComponents=3);",
                 'testCase.verifySubstring(message, "12 of 12 local PDS windows");'),
        "PiecewiseDirectStandardization", {"WindowLength": 3, "NumComponents": 3},
        secondary, primary, [], 0.0, warning="12 of 12 local PDS windows"))
    rand = twister(7)
    secondary = rand(12, 5)
    primary = secondary @ (np.eye(5) + 0.05 * rand(5)) + 0.3
    new_secondary = rand(4, 5)
    smean, pmean = secondary.mean(0), primary.mean(0)
    transfer_map = np.linalg.lstsq(secondary - smean, primary - pmean, rcond=None)[0]
    truth = (new_secondary - smean) @ transfer_map + pmean
    ds_pin = axis.pin("directStandardizationBackgroundTermCarriesTheOffset",
                      'stream = RandStream("twister", Seed=7);', "secondary = rand(stream, 12, 5);",
                      "primary = secondary * (eye(5) + 0.05*rand(stream, 5)) + 0.3;",
                      "testCase.verifyEqual(plain.Bias, zeros(1, 5));",
                      "newSecondary = rand(stream, 4, 5);",
                      "transferMap = (secondary - mean(secondary, 1)) \\ (primary - mean(primary, 1));",
                      "truth = (newSecondary - mean(secondary, 1)) * transferMap + mean(primary, 1);",
                      "testCase.verifyEqual(transform(corrected, newSecondary), truth, AbsTol=1e-10);",
                      "testCase.verifyEqual(transform(corrected, mean(secondary, 1)), mean(primary, 1), AbsTol=1e-12);")
    transfers.append(transfer_case(
        "directStandardizationBackgroundTermCarriesTheOffset", ds_pin, "DirectStandardization",
        {"BackgroundCorrection": True}, secondary, primary, [(new_secondary, truth)], 1e-10))
    transfers.append(transfer_case(
        "directStandardizationBackgroundTermCarriesTheOffset_mean", ds_pin, "DirectStandardization",
        {"BackgroundCorrection": True}, secondary, primary, [(smean[None, :], pmean[None, :])], 1e-12))
    transfers.append(transfer_case(
        "directStandardizationBackgroundTermCarriesTheOffset_plain", ds_pin, "DirectStandardization",
        {}, secondary, primary, [], 0.0, biasZero=True))

    # NativeReviewContractsTest.m with +plsreview/data.m "transfer"
    data_pin = review_data.pin("transfer", "t = (-5:6).'/6;", "heldout = [-.73;-.12;.47;1.13];",
                               "mapping = [1.2 .1 0 0;0 .8 .2 0;0 0 1.3 .1;.1 0 0 .9];",
                               "target = [ones(size(t)),t,t.^2,t.^3];",
                               "targetTest = [ones(size(heldout)),heldout,heldout.^2,heldout.^3];",
                               "fixture = struct('Target',target,'Source',target*mapping, ...",
                               "'TargetTest',targetTest,'SourceTest',targetTest*mapping, ...")
    t = np.arange(-5, 7, dtype=float) / 6
    held = np.array([-.73, -.12, .47, 1.13])
    rmap = np.array([[1.2, .1, 0, 0], [0, .8, .2, 0], [0, 0, 1.3, .1], [.1, 0, 0, .9]])
    target = np.column_stack([np.ones_like(t), t, t**2, t**3])
    target_test = np.column_stack([np.ones_like(held), held, held**2, held**3])
    pin = review.pin("directTransferRecoversKnownHeldoutInstrumentSpectra",
                     "fitted = template.fit(fixture.Target,Metadata=struct('XSource',fixture.Source));",
                     "testCase.verifyEqual(actual,fixture.SourceTest,AbsTol=3e-11);")
    pin["data"] = data_pin
    transfers.append(transfer_case("directTransferRecoversKnownHeldoutInstrumentSpectra", pin,
                                   "DirectStandardization", {}, target, target @ rmap,
                                   [(target_test, target_test @ rmap)], 3e-11))
    pin = review.pin("directTransferIsIndependentOfCalibrationRowOrder",
                     "order = size(fixture.Target,1):-1:1;",
                     "fixture.SourceTest,AbsTol=3e-11);")
    pin["data"] = data_pin
    transfers.append(transfer_case("directTransferIsIndependentOfCalibrationRowOrder", pin,
                                   "DirectStandardization", {}, target[::-1], (target @ rmap)[::-1],
                                   [(target_test, target_test @ rmap)], 3e-11))
    tt = np.arange(-4, 6, dtype=float)[:, None]
    held = np.array([-3.5, .25, 6.5])[:, None]
    slopes = np.array([1, 2, .5, 3, 1.5])
    offs = np.array([3, -2, 1, 4, -.5])
    gain = np.array([1.3, .8, 1.1, 1.7, .6])
    shift = np.array([-.2, .4, 1.2, -.5, .7])
    tgt = tt * slopes + offs
    tgt_test = held * slopes + offs
    review.pin("affineStandards", "t = (-4:5).';", "heldout = [-3.5;.25;6.5];", "slopes = [1 2 .5 3 1.5];",
               "offsets = [3 -2 1 4 -.5];", "gain = [1.3 .8 1.1 1.7 .6];", "shift = [-.2 .4 1.2 -.5 .7];",
               "source = target.*gain+shift;", "expected = targetTest.*gain+shift;")
    for storage in ("dense", "band"):
        for scale in (True, False):
            transfers.append(transfer_case(
                f"piecewiseTransferRecoversAffineHeldoutSpectra_{storage}_{scale}",
                review.pin("piecewiseTransferRecoversAffineHeldoutSpectra",
                           "WindowLength=1,NumComponents=1,Storage=storage,Scale=scale);",
                           "testCase.verifyEqual(fitted.transform(targetTest),expected,AbsTol=3e-10);"),
                "PiecewiseDirectStandardization",
                {"WindowLength": 1, "NumComponents": 1, "Storage": storage, "Scale": scale},
                tgt, tgt * gain + shift, [(tgt_test, tgt_test * gain + shift)], 3e-10))

    # Interpolation (AdaptationTest.m)
    known = {"linear": [1, 2.5, 4, 6.5, 9], "cubic": [1, 2.25, 4, 6.25, 9], "pchip": [1, 2.28125, 4, 6.21875, 9]}
    known_pin = ad.pin("AdaptationTest", "'linear', struct('method', \"linear\", 'expected', [1 2.5 4 6.5 9]),",
                       "'cubic', struct('method', \"cubic\", 'expected', [1 2.25 4 6.25 9]),",
                       "'pchip', struct('method', \"pchip\", 'expected', [1 2.28125 4 6.21875 9]));")

    def interp(name, source, method, common, X, axis_values, expected, abs_tol=1e-12, left="nan",
               right="nan", **extra):
        case = {"name": name, "source": source, "method": method, "common": list(map(float, common)),
                "left": left, "right": right, "X": encode(np.atleast_2d(X)),
                "axis": encode(np.asarray(axis_values, dtype=float)),
                "expected": None if expected is None else encode(np.atleast_2d(expected)), "absTol": abs_tol}
        case.update(extra)
        return case

    for method, values in known.items():
        values = np.array(values, dtype=float)
        interpolations.append(interp(
            f"interpolationMatchesKnownValues_{method}",
            {**ad.pin("interpolationMatchesKnownValues", "CommonXAxis=1:0.5:3, Method=interpolationCase.method);",
                   "[actual, fitted] = template.fitTransform([1 4 9; 2 8 18], ...",
                   "Metadata=struct('XAxis', [1 2 3]));",
                   "[interpolationCase.expected; 2*interpolationCase.expected], AbsTol=1e-12);"),
             "parameters": known_pin},
            method, np.arange(1, 3.01, 0.5), [[1, 4, 9], [2, 8, 18]], [1, 2, 3], np.vstack([values, 2 * values])))
        interpolations.append(interp(
            f"interpolationPreservesSingleRowOrientation_{method}",
            ad.pin("interpolationPreservesSingleRowOrientation",
                   "actual = template.fitTransform([1 4 9], Metadata=struct('XAxis', [1 2 3]));",
                   "testCase.verifyEqual(actual, interpolationCase.expected, AbsTol=1e-12);"),
            method, np.arange(1, 3.01, 0.5), [[1, 4, 9]], [1, 2, 3], values[None, :]))
        interpolations.append(interp(
            f"interpolationSupportsPerRowAxes_{method}",
            ad.pin("interpolationSupportsPerRowAxes", "CommonXAxis=[1 1.5 2], Method=interpolationCase.method);",
                   "actual = template.fitTransform([1 3 5; 1 4 7], ...",
                   "Metadata=struct('XAxis', [0 1 2; 1 2 3]));",
                   "testCase.verifyEqual(actual, [3 4 5; 1 2.5 4], AbsTol=1e-12);"),
            method, [1, 1.5, 2], [[1, 3, 5], [1, 4, 7]], [[0, 1, 2], [1, 2, 3]], [[3, 4, 5], [1, 2.5, 4]]))
        interpolations.append(interp(
            f"interpolationAllowsEndpointFills_{method}",
            ad.pin("interpolationAllowsEndpointFills",
                   "CommonXAxis=0:4, Method=interpolationCase.method, Left=[], Right=[]);",
                   "actual = template.fitTransform([1 4 9], Metadata=struct('XAxis', [1 2 3]));",
                   "testCase.verifyEqual(actual, [1 1 4 9 9], AbsTol=1e-12);"),
            method, range(5), [[1, 4, 9]], [1, 2, 3], [[1, 1, 4, 9, 9]], left="end", right="end"))
    interpolations.append(interp(
        "interpolationDefaultsToNanOutsideInputAxis",
        ad.pin("interpolationDefaultsToNanOutsideInputAxis",
               "template = patworks.adaptation.XAxisInterpolator(CommonXAxis=0:4);",
               "testCase.verifyTrue(all(isnan(actual([1 end]))));",
               "testCase.verifyEqual(actual(2:4), [1 4 9], AbsTol=1e-12);"),
        "cubic", range(5), [[1, 4, 9]], [1, 2, 3], [[NAN, 1, 4, 9, NAN]]))
    interpolations.append(interp(
        "interpolationRequiresPredictionAxisMetadata",
        ad.pin("interpolationRequiresPredictionAxisMetadata",
               "template = patworks.adaptation.XAxisInterpolator(CommonXAxis=[1 2]);",
               "testCase.verifyError(@() fitted.transform([1 4 9]), ...", "'patworks:adaptation:MissingAxis');"),
        "cubic", [1, 2], [[1, 4, 9]], [], None, error="patworks:adaptation:MissingAxis"))
    interpolations.append(interp(
        "interpolationRejectsUnorderedPredictionCoordinates",
        ad.pin("interpolationRejectsUnorderedPredictionCoordinates",
               "Metadata=struct('XAxis', [1 1 3])), 'patworks:adaptation:InvalidAxis');"),
        "cubic", [1, 2], [[1, 4, 9]], [1, 1, 3], None, error="patworks:adaptation:InvalidAxis"))
    interpolations.append(interp(
        "interpolationRejectsInvalidCommonGrid",
        ad.pin("interpolationRejectsInvalidCommonGrid",
               "template = patworks.adaptation.XAxisInterpolator(CommonXAxis=[1 2 2]);",
               "'patworks:adaptation:InvalidAxis');"),
        "cubic", [1, 2, 2], [[1, 4, 9]], [1, 2, 3], None, error="patworks:adaptation:InvalidAxis"))
    other_pin = ad.pin("interpolationResamplesAnotherInstrumentsGrid",
                       "f = @(x) 0.5 + 0.3*x;      % reproduced exactly by every method",
                       "source1 = linspace(0, 10, 500);", "source2 = linspace(-1, 11, 700);",
                       "target = linspace(0, 10, 700);", "X2 = [f(source2); 2*f(source2)];",
                       "testCase.verifyEqual(actual, [f(target); 2*f(target)], AbsTol=1e-12);",
                       "Metadata=struct('XAxis', source2)), 'patworks:adaptation:AxisSize');")
    f = lambda x: 0.5 + 0.3 * x
    source2 = np.linspace(-1, 11, 700)
    target = np.linspace(0, 10, 700)
    X2 = np.vstack([f(source2), 2 * f(source2)])
    for method in ("linear", "cubic", "pchip"):
        interpolations.append(interp(f"interpolationResamplesAnotherInstrumentsGrid_{method}", other_pin,
                                     method, target, X2, source2, np.vstack([f(target), 2 * f(target)])))
    interpolations.append(interp("interpolationResamplesAnotherInstrumentsGrid_AxisSize", other_pin, "cubic",
                                 target, X2[:, :699], source2, None, error="patworks:adaptation:AxisSize"))
    # AxisAndBugFixesTest.m interpolatorAcceptsDescendingAxes
    pin = axis.pin("interpolatorAcceptsDescendingAxes", "wavenumbers = 4000:-100:3000;",
                   "X = [sin(wavenumbers/300); cos(wavenumbers/250)];", "target = 3050:100:3950;",
                   "expected = interp1(fliplr(wavenumbers), fliplr(X).', target).';",
                   "testCase.verifyEqual(descending, expected, AbsTol=1e-12);",
                   "fliplr(expected), AbsTol=1e-12);")
    waves = np.arange(4000, 2999, -100, dtype=float)
    Xw = np.vstack([np.sin(waves / 300), np.cos(waves / 250)])
    tgt = np.arange(3050, 3951, 100, dtype=float)
    exp_w = np.vstack([np.interp(tgt, waves[::-1], row[::-1]) for row in Xw])
    interpolations.append(interp("interpolatorAcceptsDescendingAxes", pin, "linear", tgt, Xw, waves, exp_w))
    interpolations.append(interp("interpolatorAcceptsDescendingAxes_flipped", pin, "linear", tgt,
                                 Xw[:, ::-1], waves[::-1], exp_w))
    interpolations.append(interp("interpolatorAcceptsDescendingAxes_reversedGrid", pin, "linear", tgt[::-1],
                                 Xw, waves, exp_w[:, ::-1]))

    # Reference helpers
    helper_pin = ad.pin("AdaptationTest", "'value', [0.5; 1], 'expected', [0.5 1.5 2.5; 3 4 5]),",
                        "'value', [1 2 3], 'expected', [1 1 1; 4 2.5 2]),",
                        "'value', [2; 3], 'expected', [2 4 6; 12 15 18]),",
                        "'value', 2, 'expected', [3 4 5; 6 7 8]));",
                        "actual = template.fitTransform([1 2 3; 4 5 6], Metadata=metadata);")
    base = [[1, 2, 3], [4, 5, 6]]
    for func, value, expected in (("subtractReference", [[0.5], [1]], [[0.5, 1.5, 2.5], [3, 4, 5]]),
                                  ("divideByReference", [[1, 2, 3]], [[1, 1, 1], [4, 2.5, 2]]),
                                  ("scaleByFactor", [[2], [3]], [[2, 4, 6], [12, 15, 18]]),
                                  ("addOffset", 2, [[3, 4, 5], [6, 7, 8]])):
        helpers.append({"name": f"predefinedMetadataFunctionsUseRawFieldNames_{func}", "source": helper_pin,
                        "func": func, "apply": [{"X": base, "value": value, "expected": expected}],
                        "absTol": 1e-12})
    helpers.append({"name": "referenceDivisionRejectsZeroValues",
                    "source": ad.pin("referenceDivisionRejectsZeroValues",
                                     "patworks.adaptation.divideByReference([1 2], [1 0]), ...",
                                     "'patworks:adaptation:ZeroReference');"),
                    "func": "divideByReference", "apply": [{"X": [[1, 2]], "value": [[1, 0]]}],
                    "error": "patworks:adaptation:ZeroReference"})
    return transfers, interpolations, helpers


UPSTREAM_TRANSFER = {
    "patworks.adaptation.DirectStandardization": "DirectStandardization",
    "patworks.adaptation.PiecewiseDirectStandardization": "PiecewiseDirectStandardization",
    "patworks.adaptation.SpectralSpaceTransform": "SpectralSpaceTransform",
}


def upstream_cases(fixture):
    transfers, interpolations, helpers, skipped = [], [], [], []
    test = "tests/ReferenceTest.m (AbsTol per case, RelTol 1e-8)"
    for case in fixture["cases"]:
        name, cls = case["name"], case["matlabClass"]
        if not name.startswith("adaptation_"):
            continue
        Xtrain = np.array(case.get("Xtrain", fixture["Xtrain"]), dtype=float)
        Xtest = np.array(case.get("Xtest", fixture["Xtest"]), dtype=float)
        exp_train = np.array(case["expectedTrain"], dtype=float)
        exp_test = np.array(case["expectedTest"], dtype=float)
        tol = case.get("absoluteTolerance", 1e-10)
        source = {"file": "tests/fixtures/upstream_reference.json", "test": test, "case": name}
        if cls in UPSTREAM_TRANSFER:
            meta = case["matlabMetadata"]
            if "XSource" not in meta:
                skipped.append({"name": name, "reason": "no XSource: PATworks warns MissingSource and "
                                "returns the spectra; the port refuses a transfer without paired standards"})
                continue
            transfers.append(transfer_case(name, source, UPSTREAM_TRANSFER[cls], case["options"], Xtrain,
                                           np.array(meta["XSource"], dtype=float),
                                           [(Xtrain, exp_train), (Xtest, exp_test)], tol, 1e-8))
        elif cls == "patworks.adaptation.XAxisInterpolator":
            options = case["options"]
            fill = lambda key: ("end" if options[key] == [] else options[key]) if key in options else "nan"
            for part, X, axis_values, expected in (
                    ("train", Xtrain, case["matlabMetadata"]["XAxis"], exp_train),
                    ("test", Xtest, case["predictionMetadata"]["XAxis"], exp_test)):
                interpolations.append({
                    "name": f"{name}_{part}", "source": source, "method": options.get("Method", "cubic"),
                    "common": options["CommonXAxis"], "left": fill("Left"), "right": fill("Right"),
                    "X": encode(X), "axis": encode(np.array(axis_values, dtype=float)),
                    "expected": encode(expected), "absTol": tol, "relTol": 1e-8})
        elif cls == "patworks.adaptation.MetadataFunctionTransformer":
            options = case["options"]
            key = options["MetadataFields"][0]
            helpers.append({
                "name": name, "source": source, "func": options["Func"],
                "apply": [{"X": encode(Xtrain), "value": case["matlabMetadata"][key], "expected": encode(exp_train)},
                          {"X": encode(Xtest), "value": case["predictionMetadata"][key], "expected": encode(exp_test)}],
                "absTol": tol, "relTol": 1e-8})
        else:
            skipped.append({"name": name, "reason": f"{cls} is not ported"})
    return transfers, interpolations, helpers, skipped


def main():
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    fixture = json.loads((root / "tests/fixtures/upstream_reference.json").read_text())
    up_t, up_i, up_h, skipped = upstream_cases(fixture)
    hand_t, hand_i, hand_h = hand_cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "upstreamGenerator": {k: v for k, v in fixture["metadata"].items() if k != "caseCount"},
        "transfer": up_t + hand_t,
        "interpolation": up_i + hand_i,
        "helpers": up_h + hand_h,
        "skipped": skipped,
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/transfer_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target.name} ({target.stat().st_size} bytes), PATworks {commit[:7]}: "
          f"{len(out['transfer'])} transfer, {len(out['interpolation'])} interpolation, "
          f"{len(out['helpers'])} helper cases; {len(skipped)} skipped")
    for item in skipped:
        print(f"  skipped {item['name']}: {item['reason']}")


if __name__ == "__main__":
    main()

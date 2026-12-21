#!/usr/bin/env python3
"""Copy PATworks' reference cases of the orthogonal filters into one JSON.

    python3 -I tools/extract_orthogonal_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/orthogonal_patworks.json, read by
crates/patworks-core/tests/orthogonal_reference.rs and
tools/check_orthogonal.mjs.

Two kinds of source in the PATworks repository:

1. tests/fixtures/upstream_reference.json, which tests/ReferenceTest.m holds
   PATworks to (AbsTol per case, RelTol 1e-8): every "projection_*" case of
   DirectOrthogonalization, OPLSFilter, OSC and EPO (numbers from chemotools
   d6e26c5). As in ReferenceTest, the external rows' SampleIDs are passed as
   ExternalSampleIDs, and the two Wold OSC cases ("replacedByPublishedMethod":
   PATworks follows Wold et al. 1998, not chemotools) are checked the way
   ReferenceTest checks them: transform(X) must repeat the fit's own
   deflation, Xc - Scores * Loadings' + mean.

2. Hand cases written into the MATLAB tests (ProjectionTest.m,
   GLSWExpansionTest.m, AuditNumericsFixesTest.m, CoreReviewFixesTest.m,
   ApiAliasTest.m, pls_review/NativeReviewContractsTest.m and its +plsreview
   fixture). Each case quotes MATLAB lines that must occur verbatim in its
   test function (line numbers recorded); if one is gone the script stops.
   The data functions (calibrationData, oscData) are transcribed to NumPy
   with their quoted lines, and expected values that the tests compute
   (Wold's closed form, GLSW's covarianceFilter) are the tests' own
   expressions evaluated with NumPy.

Case fields (see the readers): step (engine JSON, PATworks' option names
plus the metadata XExternal / ExternalSampleIDs / XReference), X, Y (rows x
responses or null), groups (codes of the fitted rows' SampleIDs, or null),
apply [{X, expected | error}], properties (fitted values), error / warning
(identifiers), and checks: deflation, keepsCovariance, restoresMean,
rowIndependent, sameAs, scaled, chain.

Not transcribed (nothing to port): GLSWExpansionTest's
predictionDoesNotConsumeCallerRandomness (no random stream) and
learnedFilterSurvivesMatPersistence (MAT files); ApiAliasTest's Iterations
alias; the screening, batch-monitor and learning-sheet uses of these steps
(those workflows are not ported).

Fixture arrays are row-major nested lists; NaN is written as null.
"""
import json
import pathlib
import re
import subprocess
import sys

import numpy as np


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines)
                      if re.search(rf"^\s*function\b.*\b{test}\(", line)
                      or re.search(rf"^\s*function\b.*=\s*{test}\(", line)
                      or line.strip() == f"case \"{test}\""), None)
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
    array = np.atleast_2d(np.asarray(array, dtype=float))
    return json.loads(json.dumps(np.where(np.isnan(array), None, array).tolist()))


def case(name, source, step, X, Y=None, **extra):
    out = {"name": name, "source": source, "step": step, "X": encode(X),
           "Y": None if Y is None else encode(np.asarray(Y, dtype=float).reshape(len(X), -1))}
    out.update(extra)
    return out


def apply(X, expected, abs_tol, rel_tol=0.0):
    return {"X": encode(X), "expected": encode(expected), "absTol": abs_tol, "relTol": rel_tol}


# ------------------------------------------------------------------ data functions

CALIBRATION_PIN = ("grid = linspace(-1, 1, 7);", "sample = (1:13).';", "data = 2 + 0.1*sample + ...",
                   "(0.8 + 0.2*sin(0.3*sample)).*exp(-((grid + 0.3)/0.2).^2) + ...",
                   "(0.6 + 0.15*cos(0.2*sample)).*exp(-((grid - 0.4)/0.3).^2) + ...",
                   "0.03*sample.*grid + 0.08*sin(1.7*sample.*grid) + ...",
                   "0.06*cos(2.3*sample.*(grid + 0.2));", "sample = (1:9).';",
                   "Y = [0.4*sin(0.37*sample) + 0.03*sample + 0.01*cos(0.8*sample), ...",
                   "0.6*cos(0.29*sample) + 0.02*sample.^2];", "X = data(1:9, :);", "Xtest = data(10:13, :);")


def calibration_data():
    grid = np.linspace(-1, 1, 7)[None, :]
    s = np.arange(1, 14, dtype=float)[:, None]
    data = (2 + 0.1 * s + (0.8 + 0.2 * np.sin(0.3 * s)) * np.exp(-((grid + 0.3) / 0.2) ** 2)
            + (0.6 + 0.15 * np.cos(0.2 * s)) * np.exp(-((grid - 0.4) / 0.3) ** 2)
            + 0.03 * s * grid + 0.08 * np.sin(1.7 * s * grid) + 0.06 * np.cos(2.3 * s * (grid + 0.2)))
    s = np.arange(1, 10, dtype=float)
    Y = np.column_stack([0.4 * np.sin(0.37 * s) + 0.03 * s + 0.01 * np.cos(0.8 * s),
                         0.6 * np.cos(0.29 * s) + 0.02 * s ** 2])
    return data[:9], Y, data[9:]


OSC_PIN = ("n = 14;", "p = 40;", "p = 8;", "grid = linspace(0, 1, p);",
           "X = (1 + 0.5*sin(0.9*sample)) .* exp(-((grid - 0.3)/0.15).^2) + ...",
           "(0.8 + 0.4*cos(1.3*sample)) .* exp(-((grid - 0.7)/0.2).^2) + ...",
           "0.2*sin(0.7*sample) .* grid + 0.05*cos(2.1*sample*(1:p)/p) + ...",
           "0.02*sin(3.7*sample + (1:p));", "y = sum(X(:, 1:min(5, p)), 2) + 0.05*cos(2.9*sample);")


def osc_data(shape):
    n, p = 14, (40 if shape == "wide" else 8)
    s = np.arange(1, n + 1, dtype=float)[:, None]
    grid = np.linspace(0, 1, p)[None, :]
    cols = np.arange(1, p + 1, dtype=float)[None, :]
    X = ((1 + 0.5 * np.sin(0.9 * s)) * np.exp(-((grid - 0.3) / 0.15) ** 2)
         + (0.8 + 0.4 * np.cos(1.3 * s)) * np.exp(-((grid - 0.7) / 0.2) ** 2)
         + 0.2 * np.sin(0.7 * s) * grid + 0.05 * np.cos(2.1 * s * cols / p) + 0.02 * np.sin(3.7 * s + cols))
    y = X[:, :min(5, p)].sum(1) + 0.05 * np.cos(2.9 * s[:, 0])
    return X, y


def projection_step(kind):
    return {"do": {"step": "DirectOrthogonalization"}, "opls": {"step": "OPLSFilter"},
            "epo": {"step": "EPO", "NumComponents": 1}}.get(
        kind, {"step": "OSC", "NumComponents": 1, "Method": kind})


def covariance_filter(C, alpha, relative):
    values, vectors = np.linalg.eigh((C + C.T) / 2)
    values = np.maximum(values, 0)
    if relative:
        values = values / values.max()
    return vectors @ np.diag(1 / np.sqrt(1 + values / alpha ** 2)) @ vectors.T


def mreshape(values, rows, cols):
    return np.asarray(values, dtype=float).reshape((rows, cols), order="F")


# ------------------------------------------------------------------ hand cases

def hand_cases(root):
    pt = Source(root, "ProjectionTest.m")
    gl = Source(root, "GLSWExpansionTest.m")
    audit = Source(root, "AuditNumericsFixesTest.m")
    core = Source(root, "CoreReviewFixesTest.m")
    alias = Source(root, "ApiAliasTest.m")
    review = Source(root, "pls_review/NativeReviewContractsTest.m")
    review_data = Source(root, "pls_review/+plsreview/data.m")
    pt.pin("calibrationData", *CALIBRATION_PIN)
    audit.pin("calibrationData", *CALIBRATION_PIN)
    pt.pin("oscData", *OSC_PIN)
    X, Y, Xtest = calibration_data()
    out = []

    # ---- ProjectionTest: properties of every kind on calibrationData
    kinds = ["do", "opls", "wold", "sjoblom", "fearn", "epo"]
    pt.pin("makeProjection", "transformer = patworks.preprocessing.DirectOrthogonalization();",
           "transformer = patworks.preprocessing.OPLSFilter();", "NumComponents=1);",
           "NumComponents=1, Method=kind);")
    fit_pin = pt.pin("fitProjection",
                     "metadata = struct('XExternal', X + 0.1*sin((1:size(X, 1)).'*(1:size(X, 2))));",
                     "fitted = template.fit(X, Metadata=metadata);", "fitted = template.fit(X, Y);")
    external = X + 0.1 * np.sin(np.outer(np.arange(1, 10), np.arange(1, 8)))
    for kind in kinds:
        step = projection_step(kind)
        if kind == "epo":
            step = {**step, "XExternal": encode(external)}
        source = pt.pin("projectionsRestoreCalibrationMeans", "fitted = fitProjection(projectionCase, X, Y);",
                        "testCase.verifyEqual(mean(actual, 1), mean(X, 1), AbsTol=1e-11);")
        source["also"] = [pt.pin("projectionsPreserveShapeAndProduceFiniteValues",
                                 "testCase.verifySize(actual, size(Xtest));",
                                 "testCase.verifyTrue(all(isfinite(actual), 'all'));"),
                          pt.pin("predictionsDoNotDependOnOtherPredictionRows",
                                 "single = fitted.transform(Xtest(1, :));",
                                 "testCase.verifyEqual(batch(1, :), single, AbsTol=1e-11);"), fit_pin]
        out.append(case(f"projection_{kind}_invariants", source, step, X, None if kind == "epo" else Y,
                        restoresMean=1e-11, rowIndependent={"X": encode(Xtest), "absTol": 1e-11},
                        properties={"numRemoved": 1}))

    for kind in ["do", "opls", "wold"]:
        out.append(case(f"supervised_{kind}_requires_responses",
                        pt.pin("supervisedProjectionRequiresResponses", "testCase.verifyError(@() template.fit(X), ...",
                               "'patworks:preprocessing:MissingResponse');"),
                        projection_step(kind), X, None, error="patworks:preprocessing:MissingResponse"))
        out.append(case(f"supervised_{kind}_single_sample",
                        pt.pin("supervisedProjectionRejectsSingleSample", "testCase.verifyError(@() template.fit([1 2 3], 1), ...",
                               "'patworks:preprocessing:TooFewSamples');"),
                        projection_step(kind), np.array([[1.0, 2, 3]]), np.array([[1.0]]),
                        error="patworks:preprocessing:TooFewSamples"))
        out.append({**case(f"supervised_{kind}_misaligned",
                           pt.pin("supervisedProjectionRejectsMisalignedResponses",
                                  "testCase.verifyError(@() template.fit([1 2; 3 4; 5 6], [1; 2]), ...",
                                  "'patworks:preprocessing:ResponseSize');"),
                           projection_step(kind), np.array([[1.0, 2], [3, 4], [5, 6]])),
                    "Y": [[1.0], [2.0]], "error": "patworks:preprocessing:ResponseSize"})
    for kind in ["do", "opls"]:
        out.append(case(f"zero_variance_{kind}",
                        pt.pin("zeroVarianceIsRejectedWhereSourceRequiresIt",
                               "testCase.verifyError(@() template.fit(ones(4, 3), (1:4).'), ...",
                               "'patworks:preprocessing:ZeroVariance');"),
                        projection_step(kind), np.ones((4, 3)), np.arange(1, 5.0),
                        error="patworks:preprocessing:ZeroVariance"))

    Xd = np.array([[1.0, 0], [-1, 0], [0, 2], [0, -2]])
    out.append(case("directProjectionSupportsConstantResponse",
                    pt.pin("directProjectionSupportsConstantResponse", "X = [1 0; -1 0; 0 2; 0 -2];",
                           "[actual, fitted] = template.fitTransform(X, ones(4, 1));",
                           "testCase.verifyEqual(actual, [1 0; -1 0; 0 0; 0 0], AbsTol=1e-12);",
                           "testCase.verifyEqual(fitted.RetainedVarianceRatio, 0.2, AbsTol=1e-12);",
                           "testCase.verifyEqual(fitted.RemovedVarianceRatio, 0.8, AbsTol=1e-12);"),
                    {"step": "DirectOrthogonalization"}, Xd, np.ones(4),
                    apply=[apply(Xd, [[1, 0], [-1, 0], [0, 0], [0, 0]], 1e-12)],
                    properties={"retainedVarianceRatio": [0.2, 1e-12], "removedVarianceRatio": [0.8, 1e-12]}))
    Ym = np.array([[-1.0, -1], [-1, 1], [1, -1], [1, 1]])
    nuisance = np.array([1.0, -1, -1, 1])
    out.append(case("directProjectionSupportsMultipleResponses",
                    pt.pin("directProjectionSupportsMultipleResponses", "Y = [-1 -1; -1 1; 1 -1; 1 1];",
                           "nuisance = [1; -1; -1; 1];", "X = [Y, 3*nuisance];",
                           "actual = fitted.transform([4 5 6]);",
                           "testCase.verifyEqual(actual, [4 5 0], AbsTol=1e-12);"),
                    {"step": "DirectOrthogonalization"}, np.column_stack([Ym, 3 * nuisance]), Ym,
                    apply=[apply([[4, 5, 6]], [[4, 5, 0]], 1e-12)]))
    out.append(case("directBoundIncludesEconomyZeroSingularDirection",
                    pt.pin("directBoundIncludesEconomyZeroSingularDirection",
                           "template = patworks.preprocessing.DirectOrthogonalization(NumComponents=2);",
                           "fitted = template.fit([1 2 4; 3 4 9], [1; 2]);",
                           "testCase.verifySize(fitted.XWeightsOrth, [3 2]);"),
                    {"step": "DirectOrthogonalization", "NumComponents": 2}, [[1, 2, 4], [3, 4, 9]], [1, 2],
                    properties={"numRemoved": 2}))
    out.append(case("directRejectsMoreThanEconomyComponents",
                    pt.pin("directRejectsMoreThanEconomyComponents",
                           "template = patworks.preprocessing.DirectOrthogonalization(NumComponents=3);",
                           "testCase.verifyError(@() template.fit([1 2 4; 3 4 9], [1; 2]), ...",
                           "'patworks:preprocessing:TooManyComponents');"),
                    {"step": "DirectOrthogonalization", "NumComponents": 3}, [[1, 2, 4], [3, 4, 9]], [1, 2],
                    error="patworks:preprocessing:TooManyComponents"))
    out.append(case("oplsMatchesPublishedRetainedVariance",
                    pt.pin("oplsMatchesPublishedRetainedVariance",
                           "X = [-2.18 -2.18; 1.84 -0.16; -0.48 1.52; 0.83 0.83];", "Y = [2; 2; 0; -4];",
                           "0.5743272092463821, AbsTol=1e-10);",
                           "fitted.RemovedVarianceRatio, 1, AbsTol=1e-12);"),
                    {"step": "OPLSFilter"}, [[-2.18, -2.18], [1.84, -0.16], [-0.48, 1.52], [0.83, 0.83]],
                    [2, 2, 0, -4], properties={"retainedVarianceRatio": [0.5743272092463821, 1e-10]}))
    out.append(case("oplsRejectsComponentsBeyondCenteredDimensions",
                    pt.pin("oplsRejectsComponentsBeyondCenteredDimensions",
                           "template = patworks.preprocessing.OPLSFilter(NumComponents=3);",
                           "testCase.verifyError(@() template.fit([1 2; 3 4; 5 6], [1; 2; 3]), ...",
                           "'patworks:preprocessing:TooManyComponents');"),
                    {"step": "OPLSFilter", "NumComponents": 3}, [[1, 2], [3, 4], [5, 6]], [1, 2, 3],
                    error="patworks:preprocessing:TooManyComponents"))
    out.append(case("oplsRejectsMissingOrthogonalVariation",
                    pt.pin("oplsRejectsMissingOrthogonalVariation",
                           "X = (1:6).' + [0.1; -0.2; 0.3; 0; 0.2; -0.1];",
                           "testCase.verifyError(@() fit(patworks.preprocessing.OPLSFilter(), X, (1:6).'), ...",
                           "'patworks:preprocessing:ZeroNorm');"),
                    {"step": "OPLSFilter"}, (np.arange(1, 7) + np.array([0.1, -0.2, 0.3, 0, 0.2, -0.1]))[:, None],
                    np.arange(1, 7.0), error="patworks:preprocessing:ZeroNorm"))
    for method in ["wold", "sjoblom", "fearn"]:
        out.append(case(f"oscRejectsZeroNormScores_{method}",
                        pt.pin("oscRejectsZeroNormScores", "testCase.verifyError(@() template.fit(zeros(6, 4), (1:6).'), ...",
                               "'patworks:preprocessing:ZeroNorm');"),
                        {"step": "OSC", "NumComponents": 1, "Method": method}, np.zeros((6, 4)), np.arange(1, 7.0),
                        error="patworks:preprocessing:ZeroNorm"))
    for method in ["wold", "sjoblom"]:
        out.append(case(f"iterativeOscWarnsWhenIterationCapIsReached_{method}",
                        pt.pin("iterativeOscWarnsWhenIterationCapIsReached", "MaxIterations=1, Tolerance=0);",
                               "testCase.verifyWarning(@() template.fit(X, Y(:, 1)), ...",
                               "'patworks:preprocessing:Convergence');"),
                        {"step": "OSC", "NumComponents": 1, "Method": method, "MaxIterations": 1, "Tolerance": 0},
                        X, Y[:, 0], warning="patworks:preprocessing:Convergence"))
    out.append(case("fearnRecordsOneStepForEachComponent",
                    pt.pin("fearnRecordsOneStepForEachComponent", "NumComponents=2, Method=\"fearn\");",
                           "fitted = template.fit(X, Y);", "testCase.verifyEqual(fitted.NumIterations, [1 1]);"),
                    {"step": "OSC", "NumComponents": 2, "Method": "fearn"}, X, Y,
                    properties={"numIterations": [1, 1]}))
    for method in ["wold", "sjoblom", "fearn"]:
        for shape in ["narrow", "wide"]:
            Xo, yo = osc_data(shape)
            out.append(case(f"oscTransformRepeatsTheFitDeflation_{method}_{shape}",
                            pt.pin("oscTransformRepeatsTheFitDeflation",
                                   "Method=oscMethod, Tolerance=1e-12, MaxIterations=5000), X, Y);",
                                   "deflated = Xc - fitted.Scores * fitted.Loadings.' + mean(X, 1);",
                                   "AbsTol=1e-10 * max(abs(X), [], 'all'));",
                                   "testCase.verifyEqual(Xc * fitted.Weights(:, 1), fitted.Scores(:, 1), ...",
                                   "AbsTol=1e-10 * norm(fitted.Scores(:, 1)));"),
                            {"step": "OSC", "NumComponents": 2, "Method": method, "Tolerance": 1e-12,
                             "MaxIterations": 5000}, Xo, yo,
                            deflation={"absTol": 1e-10 * np.abs(Xo).max(), "scoresTol": 1e-10}))
    Xw, yw = osc_data("wide")
    out.append(case("woldOscKeepsTheCovarianceWithY",
                    pt.pin("woldOscKeepsTheCovarianceWithY", "Tolerance=1e-12, MaxIterations=5000), X, y);",
                           "testCase.verifyEqual(after, before, AbsTol=1e-9 * norm(before));",
                           "AbsTol=1e-9 * norm(fitted.Scores) * norm(yc));"),
                    {"step": "OSC", "NumComponents": 2, "Tolerance": 1e-12, "MaxIterations": 5000}, Xw, yw,
                    keepsCovariance=1e-9))
    Xc = Xw - Xw.mean(0)
    yc = yw - yw.mean()
    Q = np.eye(len(yw)) - np.outer(yc, yc) / (yc @ yc)
    V = np.linalg.svd(Xc, full_matrices=False)[2].T
    u = Q @ (Xc @ V[:, 0])
    u = u / np.linalg.norm(u)
    expected = (np.eye(len(yw)) - np.outer(u, u)) @ Xc + Xw.mean(0)
    out.append(case("woldOscFirstComponentMatchesClosedForm",
                    pt.pin("woldOscFirstComponentMatchesClosedForm",
                           "Q = eye(numel(y)) - yc * yc.' / (yc.' * yc);", "u = Q * (Xc * V(:, 1));",
                           "expected = (eye(numel(y)) - u * u.') * Xc + mean(X, 1);",
                           "fitted = fit(patworks.preprocessing.OSC(NumComponents=1), X, y);",
                           "AbsTol=1e-10 * max(abs(Xc), [], 'all'));",
                           "testCase.verifyEqual(fitted.NumIterations, 2);"),
                    {"step": "OSC", "NumComponents": 1}, Xw, yw,
                    apply=[apply(Xw, expected, 1e-10 * np.abs(Xc).max())], properties={"numIterations": [2]}))
    out.append(case("epoWithoutExternalDataIsIdentity",
                    pt.pin("epoWithoutExternalDataIsIdentity", "fitted = template.fit([1 2 3]);",
                           "actual = fitted.transform([4 5 6]);",
                           "testCase.verifyEqual(actual, [4 5 6], AbsTol=1e-12);",
                           "testCase.verifySize(fitted.VExternal, [3 0]);"),
                    {"step": "EPO"}, [[1, 2, 3]], apply=[apply([[4, 5, 6]], [[4, 5, 6]], 1e-12)],
                    properties={"numRemoved": 0}))
    Xe = np.array([[1.0, 2, 3], [3, 4, 5], [5, 6, 7]])
    ext = [[0, 0, 0], [2, 0, 0], [0, 10, 0], [-2, 10, 0], [999, 999, 999]]
    out.append(case("epoUsesWithinGroupVariationAndDropsSingletons",
                    pt.pin("epoUsesWithinGroupVariationAndDropsSingletons", "X = [1 2 3; 3 4 5; 5 6 7];",
                           "external = [0 0 0; 2 0 0; 0 10 0; -2 10 0; 999 999 999];",
                           "metadata = struct('XExternal', external, 'SampleIDs', [1 1 2 2 3]);",
                           "testCase.verifyEqual(actual, [3 20 30], AbsTol=1e-12);"),
                    {"step": "EPO", "NumComponents": 1, "XExternal": ext, "ExternalSampleIDs": [1, 1, 2, 2, 3]},
                    Xe, apply=[apply([[10, 20, 30]], [[3, 20, 30]], 1e-12)]))
    out.append(case("epoAllSingletonsGiveIdentity",
                    pt.pin("epoAllSingletonsGiveIdentity",
                           "metadata = struct('XExternal', [1 2 3; 2 1 4; 3 4 1; 2 5 3], ...",
                           "'SampleIDs', [\"a\" \"b\" \"c\" \"d\"]);",
                           "fitted = template.fit([1 2 3; 3 4 5], Metadata=metadata);",
                           "testCase.verifyEqual(actual, [8 9 10], AbsTol=1e-12);",
                           "testCase.verifySize(fitted.VExternal, [3 0]);"),
                    {"step": "EPO", "XExternal": [[1, 2, 3], [2, 1, 4], [3, 4, 1], [2, 5, 3]],
                     "ExternalSampleIDs": ["a", "b", "c", "d"]}, [[1, 2, 3], [3, 4, 5]],
                    apply=[apply([[8, 9, 10]], [[8, 9, 10]], 1e-12)], properties={"numRemoved": 0},
                    warning="patworks:preprocessing:SingletonGroups"))
    out.append(case("epoCoalescesNanSampleIDsLikeNumpy",
                    pt.pin("epoCoalescesNanSampleIDsLikeNumpy",
                           "metadata = struct('XExternal', [0 0 0; 2 0 0; 999 999 999], ...",
                           "'SampleIDs', [NaN NaN 1]);",
                           "testCase.verifyEqual(actual, [2 9 10], AbsTol=1e-12);"),
                    {"step": "EPO", "NumComponents": 1, "XExternal": [[0, 0, 0], [2, 0, 0], [999, 999, 999]],
                     "ExternalSampleIDs": [None, None, 1]}, [[1, 2, 3], [3, 4, 5]],
                    apply=[apply([[8, 9, 10]], [[2, 9, 10]], 1e-12)]))
    out.append(case("epoKeepsNoDirectionWithoutExternalVariation",
                    pt.pin("epoKeepsNoDirectionWithoutExternalVariation",
                           "metadata = struct('XExternal', zeros(2, 3));", "NumComponents=99);",
                           "testCase.verifySize(fitted.VExternal, [3 0]);",
                           "testCase.verifyEqual(fitted.transform([8 9 10]), [8 9 10]);"),
                    {"step": "EPO", "NumComponents": 99, "XExternal": np.zeros((2, 3)).tolist()},
                    [[1, 2, 3], [3, 4, 5]], apply=[apply([[8, 9, 10]], [[8, 9, 10]], 0.0)],
                    properties={"numRemoved": 0}))
    ext4 = [[0, 0, 0], [2, 0, 0], [0, 10, 0], [-2, 10, 0]]
    ignore_pin = pt.pin("epoIgnoresSampleIDsOfTheFittedSpectra",
                        "external = [0 0 0; 2 0 0; 0 10 0; -2 10 0];",
                        "Metadata=struct('XExternal', external, 'SampleIDs', [\"a\" \"b\" \"c\"]));",
                        "testCase.verifyEqual(withRowIDs.VExternal, plain.VExternal, AbsTol=1e-12);",
                        "'ExternalSampleIDs', [1 1 2 2]));",
                        "testCase.verifyEqual(explicit.VExternal, legacy.VExternal, AbsTol=1e-12);")
    probe = [[10, 20, 30], [-1, 4, 2]]
    out.append(case("epoIgnoresSampleIDsOfTheFittedSpectra_plain", ignore_pin,
                    {"step": "EPO", "NumComponents": 1, "XExternal": ext4}, Xe))
    out.append(case("epoIgnoresSampleIDsOfTheFittedSpectra_rowIDs", ignore_pin,
                    {"step": "EPO", "NumComponents": 1, "XExternal": ext4}, Xe, groups=[0, 1, 2],
                    sameAs={"case": "epoIgnoresSampleIDsOfTheFittedSpectra_plain", "X": probe, "absTol": 1e-12}))
    out.append(case("epoIgnoresSampleIDsOfTheFittedSpectra_explicit", ignore_pin,
                    {"step": "EPO", "NumComponents": 1, "XExternal": ext4, "ExternalSampleIDs": [1, 1, 2, 2]}, Xe,
                    groups=[0, 1, 2], apply=[apply([[10, 20, 30]], [[3, 20, 30]], 1e-12)]))
    out.append(case("epoRejectsMisalignedSampleIDs",
                    pt.pin("epoRejectsMisalignedSampleIDs", "metadata = struct('XExternal', ones(4, 3), 'SampleIDs', [1 1]);",
                           "'patworks:preprocessing:SampleIDsSize');"),
                    {"step": "EPO", "XExternal": np.ones((4, 3)).tolist(), "ExternalSampleIDs": [1, 1]},
                    [[1, 2, 3]], error="patworks:preprocessing:SampleIDsSize"))
    out.append(case("epoRejectsIncompatibleExternalWidth",
                    pt.pin("epoRejectsIncompatibleExternalWidth", "metadata = struct('XExternal', ones(4, 2));",
                           "'patworks:preprocessing:ExternalWidth');"),
                    {"step": "EPO", "XExternal": np.ones((4, 2)).tolist()}, [[1, 2, 3]],
                    error="patworks:preprocessing:ExternalWidth"))
    out.append(case("pipelineForwardsCalibrationResponses",
                    pt.pin("pipelineForwardsCalibrationResponses",
                           "patworks.preprocessing.StandardScaler(WithStd=false), ...",
                           "expected = direct.fitTransform(X - mean(X, 1), Y);",
                           "testCase.verifyEqual(actual, expected, AbsTol=1e-10);"),
                    {"step": "DirectOrthogonalization"}, X - X.mean(0), Y[:, 0],
                    chain={"steps": [{"step": "StandardScaler", "WithStd": False}, {"step": "DirectOrthogonalization"}],
                           "X": encode(X), "probe": encode(X), "directProbe": encode(X - X.mean(0)), "absTol": 1e-10},
                    note="ProjectionTest uses both responses; the chain's PLS pipelines take one, so Y(:, 1)."))

    # ---- AuditNumericsFixesTest
    out.append(case("epoRemovesOnlyDirectionsTheExternalSpectraSupport",
                    audit.pin("epoRemovesOnlyDirectionsTheExternalSpectraSupport",
                              "X = [1 2 3; 3 4 5; 5 6 7];", "metadata = struct('XExternal', [0 0 0; 2 0 0]);",
                              "testCase.verifySize(fitted.VExternal, [3 1]);",
                              "testCase.verifyEqual(transform(fitted, [10 20 30]), [3 20 30], AbsTol=1e-12);"),
                    {"step": "EPO", "XExternal": [[0, 0, 0], [2, 0, 0]]}, Xe,
                    apply=[apply([[10, 20, 30]], [[3, 20, 30]], 1e-12)], properties={"numRemoved": 1}))
    for method in ["wold", "sjoblom", "fearn"]:
        out.append(case(f"oscDoesNotDependOnSpectralUnits_{method}",
                        audit.pin("oscDoesNotDependOnSpectralUnits", "scale = 2^-17;",
                                  "actual = transform(fit(template, scale*X, Y), scale*Xtest);",
                                  "RelTol=1e-8, AbsTol=1e-14*scale);"),
                        {"step": "OSC", "NumComponents": 1, "Method": method}, X, Y,
                        scaled={"scale": 2.0 ** -17, "X": encode(Xtest), "relTol": 1e-8, "absTol": 1e-14 * 2.0 ** -17}))
    keep = list(range(1, 6))
    ext_sel = X[:4] + 0.1 * np.sin(np.outer(np.arange(1, 5), np.arange(1, 8)))
    out.append(case("selectorCarriesExternalSpectraToEPO",
                    audit.pin("selectorCarriesExternalSpectraToEPO",
                              "external = X(1:4, :) + 0.1*sin((1:4).'*(1:7));", "keep = 2:6;",
                              "pipe = patworks.Pipeline({patworks.preprocessing.IndexSelector(Features=keep), ...",
                              "transform(direct, Xtest(:, keep)), AbsTol=1e-12);"),
                    {"step": "EPO", "NumComponents": 1, "XExternal": encode(ext_sel[:, keep])}, X[:, keep], Y[:, 0],
                    chain={"steps": [{"step": "IndexSelector", "Features": keep},
                                     {"step": "EPO", "NumComponents": 1, "XExternal": encode(ext_sel)}],
                           "X": encode(X), "probe": encode(Xtest), "directProbe": encode(Xtest[:, keep]),
                           "absTol": 1e-12}))

    # ---- CoreReviewFixesTest (M9): the warning, on calibrationData
    ext6 = X[:6] + np.array([0, 0.1, 0, 0.2, 0, 0.3])[:, None]
    out.append(case("externalLabelsNeverComeFromFittedRows",
                    core.pin("externalLabelsNeverComeFromFittedRows",
                             "external = X(1:6, :) + [0; 0.1; 0; 0.2; 0; 0.3]*ones(1, size(X, 2));",
                             "singleton = struct('XExternal', external, 'ExternalSampleIDs', (1:6).');",
                             "[], Metadata=singleton), 'patworks:preprocessing:SingletonGroups');",
                             "testCase.verifySize(fitted.VExternal, [size(X, 2) 0]);"),
                    {"step": "EPO", "XExternal": encode(ext6), "ExternalSampleIDs": list(range(1, 7))}, X,
                    warning="patworks:preprocessing:SingletonGroups", properties={"numRemoved": 0},
                    note="spectralExample() is not transcribed; ProjectionTest's calibrationData stands in "
                         "(the warning and the empty VExternal do not depend on X)."))

    # ---- ApiAliasTest: XLoadings is Loadings (one OSC component on data())
    Xa = np.array([[1, 2, 3, 4], [2, 1, 4, 3], [3, 5, 2, 1], [4, 3, 1, 2], [5, 4, 3, 5], [6, 6, 5, 4],
                   [7, 5, 6, 6], [8, 7, 8, 7]], dtype=float)
    alias.pin("data", "X = [1 2 3 4; 2 1 4 3; 3 5 2 1; 4 3 1 2; 5 4 3 5; 6 6 5 4; 7 5 6 6; 8 7 8 7];",
              "y = X * [1; 0.5; -0.2; 0.1];")
    out.append(case("newNonDeprecatingAliasesMatch",
                    alias.pin("newNonDeprecatingAliasesMatch",
                              "osc = fit(patworks.preprocessing.OSC(NumComponents=1), X, y);",
                              "testCase.verifyEqual(osc.XLoadings, osc.Loadings);"),
                    {"step": "OSC", "NumComponents": 1}, Xa, Xa @ np.array([1, 0.5, -0.2, 0.1]),
                    deflation={"absTol": 1e-10 * np.abs(Xa).max(), "scoresTol": 1e-10}))

    # ---- NativeReviewContractsTest: EPO around the calibration mean
    review_data.pin("data", "q = (-3:3).';", "external = [q,zeros(numel(q),2)];",
                    "signal = [zeros(4,1),[1;3;-2;5],[4;-1;2;7]];", "nuisance = [2;-4;8;1];",
                    "'Nuisance',nuisance,'Observed',signal+[nuisance,zeros(4,2)]);")
    q = np.arange(-3, 4, dtype=float)
    external = np.column_stack([q, np.zeros((7, 2))])
    signal = np.column_stack([np.zeros(4), [1, 3, -2, 5], [4, -1, 2, 7]])
    observed = signal + np.column_stack([[2, -4, 8, 1], np.zeros((4, 2))])
    mean = np.array([9.0, 4, 2])
    calibration = np.array([[-2, 1, 0], [2, -1, 0], [-1, 0, 1], [1, 0, -1]]) + mean
    out.append(case("nativeEpoRemovesOnlyKnownNuisanceAroundCalibrationMean",
                    review.pin("nativeEpoRemovesOnlyKnownNuisanceAroundCalibrationMean",
                               "calibrationMean = [9 4 2];",
                               "calibration = [-2 1 0;2 -1 0;-1 0 1;1 0 -1]+calibrationMean;",
                               "actual = fitted.transform(fixture.Observed+calibrationMean);",
                               "testCase.verifyEqual(actual,fixture.Signal+calibrationMean,AbsTol=3e-12);",
                               "testCase.verifyEqual(fitted.MeanX,calibrationMean,AbsTol=3e-12);"),
                    {"step": "EPO", "NumComponents": 1, "XExternal": encode(external)}, calibration,
                    apply=[apply(observed + mean, signal + mean, 3e-12)],
                    properties={"meanX": [mean.tolist(), 3e-12]}))

    # ---- GLSWExpansionTest
    nuis = np.array([[-3.0, 0], [-1, 0], [1, 0], [3, 0]])
    s5 = 1 / np.sqrt(5)
    out.append(case("relativeFilterHasKnownAnalyticalAttenuation",
                    gl.pin("relativeFilterHasKnownAnalyticalAttenuation", "nuisance = [-3 0;-1 0;1 0;3 0];",
                           "template = patworks.preprocessing.GLSW(Alpha=.5);",
                           "actual = fitted.transform([4 7;-2 3]);",
                           "testCase.verifyEqual(actual,[4/sqrt(5) 7;-2/sqrt(5) 3],AbsTol=2e-12);",
                           "testCase.verifySize(fitted.Basis,[2 1]);"),
                    {"step": "GLSW", "Alpha": 0.5}, nuis,
                    apply=[apply([[4, 7], [-2, 3]], [[4 * s5, 7], [-2 * s5, 3]], 2e-12)], properties={"numRemoved": 1}))
    att = 1 / np.sqrt(1 + (20 / 3) / 4)
    out.append(case("covarianceFilterUsesSampleCovarianceScale",
                    gl.pin("covarianceFilterUsesSampleCovarianceScale", "Alpha=2,Normalization=\"covariance\"),nuisance);",
                           "attenuation = 1/sqrt(1+(20/3)/4);",
                           "testCase.verifyEqual(fitted.transform([4 7]),[4*attenuation 7],AbsTol=2e-12);",
                           "testCase.verifyEqual(fitted.Eigenvalues,20/3,AbsTol=2e-12);"),
                    {"step": "GLSW", "Alpha": 2, "Normalization": "covariance"}, nuis,
                    apply=[apply([[4, 7]], [[4 * att, 7]], 2e-12)], properties={"eigenvalues": [[20 / 3], 2e-12]}))
    cal = np.array([[1.0, 2], [3, 5], [7, 11], [13, 17]])
    pin = gl.pin("externalNuisanceDoesNotLearnSignalFromCalibrationRows", "calibration = [1 2;3 5;7 11;13 17];",
                 "external = [-3 0;-1 0;1 0;3 0];",
                 "second = template.fit(1e6*calibration,Metadata=struct('XExternal',external));",
                 "testCase.verifyEqual(first.transform([4 7]),second.transform([4 7]),AbsTol=1e-12);")
    out.append(case("externalNuisanceDoesNotLearnSignalFromCalibrationRows_first", pin,
                    {"step": "GLSW", "Alpha": 0.5, "XExternal": encode(nuis)}, cal))
    out.append(case("externalNuisanceDoesNotLearnSignalFromCalibrationRows_second", pin,
                    {"step": "GLSW", "Alpha": 0.5, "XExternal": encode(nuis)}, 1e6 * cal,
                    sameAs={"case": "externalNuisanceDoesNotLearnSignalFromCalibrationRows_first",
                            "X": [[4, 7]], "absTol": 1e-12}))
    out.append(case("groupedFilterIgnoresBetweenGroupLocation",
                    gl.pin("groupedFilterIgnoresBetweenGroupLocation", "nuisance = [-1 0;1 0;-1 100;1 100];",
                           "Metadata=struct('SampleIDs',[10;10;30;30]));",
                           "testCase.verifyEqual(fitted.transform([4 7]),[4/sqrt(5) 7],AbsTol=2e-12);"),
                    {"step": "GLSW", "Alpha": 0.5, "Mode": "grouped"}, [[-1, 0], [1, 0], [-1, 100], [1, 100]],
                    groups=[0, 0, 1, 1], apply=[apply([[4, 7]], [[4 * s5, 7]], 2e-12)]))
    ref = np.array([[1.0, 0], [3, 2], [5, 4], [7, 6]])
    out.append(case("pairedMeanCorrectionMapsTargetToReference",
                    gl.pin("pairedMeanCorrectionMapsTargetToReference", "reference = [1 0;3 2;5 4;7 6];",
                           "target = reference+[2 -4];", "Mode=\"paired\",ApplyMean=true),target, ...",
                           "testCase.verifyEqual(fitted.transform([4 -1]),[2 3],AbsTol=2e-12);",
                           "testCase.verifyEqual(fitted.Offset,[2 -4],AbsTol=2e-12);",
                           "testCase.verifyEmpty(fitted.Basis);"),
                    {"step": "GLSW", "Mode": "paired", "ApplyMean": True, "XReference": encode(ref)},
                    ref + np.array([2, -4]), apply=[apply([[4, -1]], [[2, 3]], 2e-12)],
                    properties={"offset": [[2, -4], 2e-12], "numRemoved": 0}))
    ref2 = np.column_stack([np.zeros(4), np.arange(1, 5.0)])
    out.append(case("pairedFilterRemovesOnlyMeasuredDifferenceDirections",
                    gl.pin("pairedFilterRemovesOnlyMeasuredDifferenceDirections", "reference = [zeros(4,1),(1:4).'];",
                           "target = reference+[[-3;-1;1;3],zeros(4,1)];",
                           "testCase.verifyEqual(fitted.transform([4 7]),[4/sqrt(5) 7],AbsTol=2e-12);"),
                    {"step": "GLSW", "Mode": "paired", "Alpha": 0.5, "XReference": encode(ref2)},
                    ref2 + np.column_stack([[-3, -1, 1, 3], np.zeros(4)]),
                    apply=[apply([[4, 7]], [[4 * s5, 7]], 2e-12)]))
    out.append(case("constantNuisanceGivesIdentityWithoutAnArbitraryDirection",
                    gl.pin("constantNuisanceGivesIdentityWithoutAnArbitraryDirection", "repmat([3 7 9],5,1));",
                           "testCase.verifyEmpty(fitted.Basis);",
                           "testCase.verifyEqual(fitted.transform([1 2 3]),[1 2 3]);"),
                    {"step": "GLSW"}, np.tile([3.0, 7, 9], (5, 1)),
                    apply=[apply([[1, 2, 3]], [[1, 2, 3]], 0.0)], properties={"numRemoved": 0}))
    out.append(case("componentCapPreservesTheUnmodeledDirection",
                    gl.pin("componentCapPreservesTheUnmodeledDirection", "nuisance = [-2 -1;2 -1;-2 1;2 1];",
                           "Alpha=.5,NumComponents=1),nuisance);",
                           "testCase.verifyEqual(fitted.transform([4 7]),[4/sqrt(5) 7],AbsTol=2e-12);"),
                    {"step": "GLSW", "Alpha": 0.5, "NumComponents": 1}, [[-2, -1], [2, -1], [-2, 1], [2, 1]],
                    apply=[apply([[4, 7]], [[4 * s5, 7]], 2e-12)]))
    out.append(case("pairedModeRequiresMatchedReferenceRows",
                    gl.pin("pairedModeRequiresMatchedReferenceRows", "Metadata=struct('XReference',ones(3,2))), ...",
                           "'patworks:preprocessing:PairedReferenceSize');"),
                    {"step": "GLSW", "Mode": "paired", "XReference": np.ones((3, 2)).tolist()}, np.ones((4, 2)),
                    error="patworks:preprocessing:PairedReferenceSize"))
    out.append(case("groupedModeRequiresIdentifiers",
                    gl.pin("groupedModeRequiresIdentifiers", "testCase.verifyError(@() step.fit(ones(4,2)), ...",
                           "'patworks:preprocessing:GroupIDsRequired');"),
                    {"step": "GLSW", "Mode": "grouped"}, np.ones((4, 2)),
                    error="patworks:preprocessing:GroupIDsRequired"))
    out.append(case("transformRejectsTheWrongSpectralWidth",
                    gl.pin("transformRejectsTheWrongSpectralWidth", "[-2 1;0 0;2 -1]);",
                           "testCase.verifyError(@() fitted.transform(ones(2,3)), ...",
                           "'patworks:estimator:FeatureMismatch');"),
                    {"step": "GLSW"}, [[-2, 1], [0, 0], [2, -1]],
                    apply=[{"X": encode(np.ones((2, 3))), "error": "patworks:estimator:FeatureMismatch"}]))
    gl.pin("covarianceFilter", "[vectors,diagonal]=eig((C+C.')/2);values=max(diag(diagonal),0);",
           "if relative,values=values/max(values);end",
           "H=vectors*diag(1./sqrt(1+values/alpha^2))*vectors.';")
    Xg = mreshape(np.sin(np.arange(1, 61)), 12, 5) + np.cos(np.outer(np.arange(1, 13), np.arange(1, 6)))
    test = mreshape(np.cos(np.arange(1, 16)), 3, 5)
    out.append(case("relativeModeMatchesIndependentCovarianceMatrixFunction",
                    gl.pin("relativeModeMatchesIndependentCovarianceMatrixFunction",
                           "X=reshape(sin(1:60),12,5)+cos((1:12).'*(1:5));", "test=reshape(cos(1:15),3,5);",
                           "native=fit(patworks.preprocessing.GLSW(Alpha=.3),X);",
                           "expected=test*covarianceFilter(cov(X),.3,true);",
                           "testCase.verifyEqual(native.transform(test),expected,AbsTol=2e-10);"),
                    {"step": "GLSW", "Alpha": 0.3}, Xg,
                    apply=[apply(test, test @ covariance_filter(np.cov(Xg, rowvar=False), 0.3, True), 2e-10)]))
    reference = mreshape(np.cos(np.arange(1, 61)), 12, 5)
    difference = np.sin(np.outer(np.arange(1, 13), np.arange(1, 6)))
    difference = difference - difference.mean(0)
    out.append(case("pairedCovarianceMatchesIndependentMatrixFunction",
                    gl.pin("pairedCovarianceMatchesIndependentMatrixFunction", "reference=reshape(cos(1:60),12,5);",
                           "difference=sin((1:12).'*(1:5)); difference=difference-mean(difference,1);",
                           "Alpha=.3,Mode=\"paired\",Normalization=\"covariance\"),target, ...",
                           "expected=reference*covarianceFilter(cov(difference),.3,false);",
                           "testCase.verifyEqual(native.transform(reference),expected,AbsTol=2e-10);"),
                    {"step": "GLSW", "Alpha": 0.3, "Mode": "paired", "Normalization": "covariance",
                     "XReference": encode(reference)}, reference + difference,
                    apply=[apply(reference, reference @ covariance_filter(np.cov(difference, rowvar=False), 0.3, False),
                                 2e-10)]))
    Xu = mreshape(np.sin(np.arange(1, 46)), 9, 5) + np.cos(np.outer(np.arange(1, 10), np.arange(1, 6)))
    average = (np.cov(Xu[:3], rowvar=False) + np.cov(Xu[3:], rowvar=False)) / 2
    out.append(case("unequalGroupsMatchTheEqualGroupCovarianceAverage",
                    gl.pin("unequalGroupsMatchTheEqualGroupCovarianceAverage",
                           "X=reshape(sin(1:45),9,5)+cos((1:9).'*(1:5));", "ids=[10;10;10;30;30;30;30;30;30];",
                           "average=(cov(X(1:3,:))+cov(X(4:9,:)))/2;",
                           "expected=X*covarianceFilter(average,.3,true);",
                           "testCase.verifyEqual(native.transform(X),expected,AbsTol=2e-10);"),
                    {"step": "GLSW", "Alpha": 0.3, "Mode": "grouped"}, Xu, groups=[0, 0, 0, 1, 1, 1, 1, 1, 1],
                    apply=[apply(Xu, Xu @ covariance_filter(average, 0.3, True), 2e-10)]))
    return out


# ------------------------------------------------------------------ upstream

UPSTREAM = {
    "patworks.preprocessing.DirectOrthogonalization",
    "patworks.preprocessing.OPLSFilter",
    "patworks.preprocessing.OSC",
    "patworks.preprocessing.EPO",
}
# tests/ReferenceTest.m replacedByPublishedMethod()
WOLD = {"projection_osc_default", "projection_osc_wold_multivariate"}


def upstream_cases(fixture):
    out = []
    test = "tests/ReferenceTest.m (AbsTol per case, RelTol 1e-8)"
    for c in fixture["cases"]:
        name, cls = c["name"], c["matlabClass"]
        if not name.startswith("projection_"):
            continue
        if cls not in UPSTREAM:
            sys.exit(f"unexpected projection class {cls}")
        Xtrain = np.array(c.get("Xtrain", fixture["Xtrain"]), dtype=float)
        Xtest = np.array(c.get("Xtest", fixture["Xtest"]), dtype=float)
        tol = c.get("absoluteTolerance", 1e-10)
        step = {"step": cls.split(".")[-1], **c["options"]}
        meta = c["matlabMetadata"]
        if "XExternal" in meta:
            step["XExternal"] = meta["XExternal"]
        if "SampleIDs" in meta:  # ReferenceTest's externalLabels
            step["ExternalSampleIDs"] = meta["SampleIDs"]
        Y = np.array(c["trainResponse"], dtype=float)
        source = {"file": "tests/fixtures/upstream_reference.json", "test": test, "case": name}
        if name in WOLD:
            out.append(case(name, source, step, Xtrain, Y if Y.size else None,
                            deflation={"absTol": 1e-10 * np.abs(Xtrain).max(), "scoresTol": None},
                            rowIndependent={"X": encode(Xtest), "absTol": 1e-12},
                            note="replacedByPublishedMethod: transform(X) must repeat the fit's deflation"))
            continue
        out.append(case(name, source, step, Xtrain, Y if Y.size else None,
                        apply=[apply(Xtrain, c["expectedTrain"], tol, 1e-8),
                               apply(Xtest, c["expectedTest"], tol, 1e-8)]))
    return out


def main():
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    fixture = json.loads((root / "tests/fixtures/upstream_reference.json").read_text())
    upstream = upstream_cases(fixture)
    hand = hand_cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "upstreamGenerator": {k: v for k, v in fixture["metadata"].items() if k != "caseCount"},
        "cases": upstream + hand,
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/orthogonal_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {target.name} ({target.stat().st_size} bytes), PATworks {commit[:7]}: "
          f"{len(upstream)} upstream and {len(hand)} hand cases")


if __name__ == "__main__":
    main()

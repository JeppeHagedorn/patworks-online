#!/usr/bin/env python3
"""Copy PATworks' cases on missing values in PLS and PLS-DA into one fixture.

    python3 -I tools/extract_missing_fixtures.py /path/to/patworks

Pinned to PATworks commit b882c28: the script stops when the checkout is at
another commit, and every case quotes MATLAB lines that must occur verbatim
in the test it comes from (their line numbers are recorded), so an upstream
change stops the script instead of leaving a stale fixture.

Sources in the PATworks repository (tests/):
  LearnMissingDataTest.m      printed results of the lessons beerMissingBands
                              (TSR and PMP extract errors of two gap
                              patterns) and beerImputationCheck (RMSECV after
                              a mean and a PCA fill, the held-out rows with
                              gaps by TSR), to the tests' 1e-5 and 1e-4
  MissingDataTest.m           tolerances of the properties of TSR and PMP:
                              complete rows bit for bit, exact low-rank
                              scores, F F' = the covariance; withGaps
  MissingDataFitTest.m        tolerances of the properties of MissingX="em"
  MissingDataExpansionTest.m  its deterministic data: a training-only
                              imputation equals the fold calculation by hand
  ExportMissingDataTest.m     its deterministic spectra with gaps (gappedData):
                              2 iterations do not converge, 5000 do

MissingDataTest and MissingDataFitTest draw their data from MATLAB's randn
stream, which the port does not reproduce: the checks apply the same
assertions to the synthetic data of tools/make_missing_reference.py.
The TrimmedScoreRankTest cases are in models_patworks.json.

Port conventions: indices and folds are 0-based.

Writes crates/patworks-core/tests/fixtures/missing_patworks.json, read by
crates/patworks-core/tests/missing_reference.rs.
"""
import json
import pathlib
import re
import subprocess
import sys

import numpy as np

COMMIT = "b882c28"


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


def lessons(root):
    t = Source(root, "LearnMissingDataTest.m")
    return {
        "sources": [
            t.pin("bandResultsMatchTheLessonText",
                  "testCase.verifyEqual(r.Metrics.CompleteRMSE,0.19638,AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Comparison.Extract_TSR,[0.22654;0.22642],AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Comparison.Extract_PMP,[0.24130;0.24141],AbsTol=1e-5);",
                  "testCase.verifyEqual(r.Relative.TSR_vs_Complete,[1.1536;1.1530],AbsTol=1e-4);",
                  "testCase.verifyEqual(r.Relative.PMP_vs_Complete,[1.2287;1.2293],AbsTol=1e-4);"),
            t.pin("gappedErrorsFollowFromTheSameFits",
                  "train = mod((1:numel(y))',4) ~= 0;",
                  "hidden = {round(linspace(1,p,8)), p-7:p};"),
            t.pin("imputationResultsMatchTheLessonText",
                  "testCase.verifyEqual(r.Comparison.ExtractRMSECV,[0.89058;0.93078;0.93490],AbsTol=1e-5);"),
            t.pin("predictedRowsUseOnlyTheirTrainingFits",
                  "x(mod(7*i+j,19)==0) = NaN;",
                  "predict(expected,x(test,:),MissingX=\"tsr\"),AbsTol=1e-10);",
                  "pc = fit(patworks.decomposition.PCA(NumComponents=3,MissingX=\"em\"),gapped);"),
            t.pin("beerGrid", "x = cal.X(:,ismember(cal.Axis,600:10:1320));"),
        ],
        "components": 3, "complete": 0.19638, "tsr": [0.22654, 0.22642], "pmp": [0.24130, 0.24141],
        "tsrRatio": [1.1536, 1.1530], "pmpRatio": [1.2287, 1.2293], "absTol": 1e-5, "ratioTol": 1e-4,
        "rmsecv": {"meanFill": 0.89058, "pcaFill": 0.93078, "complete": 0.93490},
        "hidden": [(np.floor(np.linspace(1, 73, 8) + 0.5).astype(int) - 1).tolist(), list(range(65, 73))],
    }


def properties(root):
    new, fit = Source(root, "MissingDataTest.m"), Source(root, "MissingDataFitTest.m")
    return {
        "sources": [
            new.pin("plsCompleteRowsAreBitIdentical",
                    "testCase.verifyEqual(predict(model, Xnew, MissingX=method), predict(model, Xnew));",
                    "testCase.verifyEqual(prediction(2:end), reference(2:end));"),
            new.pin("plsTsrAndPmpRecoverExactLowRankScores",
                    "testCase.verifyEqual(transform(model, gapped, MissingX=method), reference, AbsTol=1e-10);",
                    "testCase.verifyEqual(predict(model, gapped, MissingX=method), expected, AbsTol=1e-10);",
                    "testCase.verifyEqual(reshape(allCounts(3, :, :), [], 1), expected, AbsTol=1e-10);"),
            new.pin("covarianceFactorReproducesTheCalibrationCovariance",
                    "plsModel = fit(patworks.regression.PLS(NumComponents=2, Scale=true, StoreCovariance=true), X, y);",
                    "testCase.verifyEqual(F * F.', corrcoef(X), AbsTol=1e-10);"),
            new.pin("plsdaPredictsRowsWithGaps",
                    "testCase.verifyError(@() predict(model, gapped), 'MATLAB:validators:mustBeFinite');"),
            new.pin("tsrNeedsTheStoredCovariance", "'patworks:missing:CovarianceNotStored');"),
            new.pin("allMissingRowIsAnError", "'patworks:missing:AllVariablesMissing');"),
            new.pin("withGaps", "gapped(1, [2 5]) = NaN;", "gapped(2, 9:11) = NaN;",
                    "gapped(4, [1 12]) = NaN;", "gapped(5, [2 5]) = NaN;"),
            fit.pin("emPlsMatchesTheCompleteDataModel",
                    "Tolerance=1e-13, MaxIterations=20000), gapped, y);",
                    "testCase.verifyEqual(predict(model, Xnew), predict(reference, Xnew), AbsTol=1e-6);",
                    "testCase.verifyEqual(model.ImputedValues, X(gaps), AbsTol=1e-5);"),
            fit.pin("emOnCompleteDataIsBitIdentical",
                    "testCase.verifyEqual(plsEm.Coef, plsDefault.Coef);",
                    "testCase.verifyEqual(predict(plsEm, Xnew), predict(plsDefault, Xnew));"),
            fit.pin("allMissingRowOrColumnIsAnError", "column(:, 4) = NaN;", "row(5, :) = NaN;",
                    "MissingX=\"em\"), column, y), 'patworks:missing:AllSamplesMissing');",
                    "MissingX=\"em\"), row, y), 'patworks:missing:AllVariablesMissing');"),
            fit.pin("allComponentsCannotImpute", "MissingX=\"em\"), X, y), 'patworks:missing:TooManyComponents');"),
            fit.pin("convergenceIsReported", "testCase.verifyEqual(limited.NumIterations, 2);",
                    "testCase.verifyEqual(limited.TerminationReason, \"maximum-iterations\");",
                    "complete.MaxAbsObserved], [0 0 0]);"),
            fit.pin("nonconvergenceWarningStatesTheDiagnostics",
                    "testCase.verifySubstring(plainFit, \"unless AllowNonconvergedEM=true\");",
                    "\"of patworks.regression.PLS (3 components, Pipeline step 1) in cross-validation fold 1 of 4\");"),
        ],
        "scoresTol": 1e-10, "covarianceTol": 1e-10, "predictionsTol": 1e-6, "imputedTol": 1e-5,
        "newGaps": [[0, 1], [0, 4], [1, 8], [1, 9], [1, 10], [3, 0], [3, 11], [4, 1], [4, 4]],
        "emptyColumn": 3, "emptyRow": 4,
        "message": ["unless AllowNonconvergedEM=true", "patworks:modelSelection:EMNotConverged",
                    "of patworks.regression.PLS (3 components, Pipeline step 1) in cross-validation fold 1 of 4"],
    }


def training_fill(root):
    t = Source(root, "MissingDataExpansionTest.m")
    i = np.arange(1, 13)
    return {
        "sources": [
            t.pin("missingFixture", "t=(1:12).'; X=[t,t.^2/20+sin(t)]; y=2*t+.3*cos(t);",
                  "X([2 7 11],1)=NaN; X([4 9],2)=NaN;", "folds=mod((1:12).'-1,3)+1;"),
            t.pin("imputedCrossValidationMatchesManualFoldCalculations",
                  "testCase.verifyEqual(actual.OutOfFoldPredictions,expected,AbsTol=2e-11);"),
            t.pin("heldoutPerturbationCannotChangeTrainingImputation", "changed=X; changed(9:12,:)=1e6;"),
        ],
        "X": np.stack([i, i ** 2 / 20 + np.sin(i)], axis=1).tolist(), "y": (2 * i + 0.3 * np.cos(i)).tolist(),
        "gaps": [[1, 0], [6, 0], [10, 0], [3, 1], [8, 1]], "folds": ((i - 1) % 3).tolist(),
        "components": 1, "tol": 2e-11,
    }


def gapped_data(root):
    t = Source(root, "ExportMissingDataTest.m")
    pins = [
        t.pin("nonconvergedEMIsRefused",
              "stopped = fit(patworks.regression.PLS(NumComponents=2, MissingX=\"em\", ...",
              "MaxIterations=2), gapped, y);", "testCase.assumeFalse(stopped.Converged);"),
        t.pin("everyExportRecordsItsEMStages", "MaxIterations=5000), gapped, y);",
              "testCase.assumeTrue(converged.Converged);",
              "testCase.verifyEqual(report.EM.TerminationReason, \"relative-change\");"),
        t.pin("gappedData", "X = 1 + sin(i/5)*cos(j/3) + .5*cos(i/7)*sin(j/4) + .01*sin(i*j);",
              "y = sin(i/5) + .3*cos(i/7);", "gapped(mod((1:numel(X))*7919, 97) < 8) = NaN;",
              "gapped(:, 1) = X(:, 1);   % one complete channel"),
    ]
    i, j = np.arange(1, 41)[:, None], np.arange(1, 13)[None, :]
    X = 1 + np.sin(i / 5) * np.cos(j / 3) + .5 * np.cos(i / 7) * np.sin(j / 4) + .01 * np.sin(i * j)
    y = np.sin(i / 5) + .3 * np.cos(i / 7)
    gaps = ((np.arange(1, X.size + 1) * 7919) % 97 < 8).reshape(X.shape, order="F")
    gaps[:, 0] = False
    return {"sources": pins, "X": X.tolist(), "y": y[:, 0].tolist(), "gaps": np.argwhere(gaps).tolist(),
            "components": 2, "stopsAt": 2, "convergesWithin": 5000}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1]).resolve()
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "--short=7", "HEAD"],
                          capture_output=True, text=True, check=True).stdout.strip()
    if head != COMMIT:
        sys.exit(f"PATworks checkout is at {head}, this script is pinned to {COMMIT}")
    out = {
        "_comment": f"Generated by tools/extract_missing_fixtures.py from PATworks {COMMIT}; do not edit.",
        "lessons": lessons(root), "properties": properties(root),
        "trainingFill": training_fill(root), "gappedData": gapped_data(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/missing_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Copy what PATworks' tests of PCAImputer state into one fixture.

    python3 -I tools/extract_impute_fixtures.py /path/to/patworks

tests/PCAImputerTest.m has no table of numbers: it states settings, limits,
identifiers and how its fills are calculated from the definitions, on data
drawn from MATLAB's randn stream, which this port does not reproduce. This
script transcribes the settings, limits and identifiers. The same calculations
on other data of the same make are in tools/make_impute_reference.py. Every
case quotes MATLAB lines that must occur verbatim in the test (their line
numbers are recorded), so an upstream change stops the script instead of
leaving a stale fixture.

Not transcribed: settingsAreReadableProperties (Pipeline.summary and the app
windows of MATLAB; the options are read back in tools/check_impute.mjs).

Positions are 0-based here, 1-based in the quoted lines.

Writes crates/patworks-core/tests/fixtures/impute_patworks.json, read by
crates/patworks-core/tests/impute.rs and tools/check_impute.mjs.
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


def cases(root):
    t = Source(root, "PCAImputerTest.m")
    return {
        "data": {
            "source": t.pin("gappedData",
                            "full = randn(stream, 36, 2) * randn(stream, 2, 9) + 0.1 * randn(stream, 36, 9);",
                            "y = full(:, 3) - 0.25 * full(:, 5);", "X(1:4:end, 3) = NaN;", "X(4:5:end, 6) = NaN;"),
            "rows": 36, "cols": 9, "factors": 2, "noise": 0.1,
            "y": [[2, 1.0], [4, -0.25]],
            "gaps": [{"from": 0, "every": 4, "column": 2}, {"from": 3, "every": 5, "column": 5}],
        },
        "folds": {"source": t.pin("threeFolds", "folds = mod((0:size(X, 1) - 1).', 3) + 1;"), "count": 3},
        "pipeline": {
            "source": t.pin("imputedPLS", "patworks.preprocessing.PCAImputer(NumComponents=2, MaxIterations=maxIterations), ...",
                            "patworks.regression.PLS(NumComponents=2)});"),
            "numComponents": 2, "plsComponents": 2,
        },
        "iteration": {
            "source": t.pin("calibrationGapsTakeTheValuesOfTheIteration",
                            "step = patworks.preprocessing.PCAImputer(MaxIterations=1, Tolerance=1e-14);",
                            "testCase.verifyEqual(filled(gaps), expected(gaps), AbsTol=1e-12);",
                            "testCase.verifyEqual(filled(~gaps), X(~gaps));", "testCase.verifyFalse(fitted.Converged);",
                            "testCase.verifyGreaterThan(norm(again(gaps) - filled(gaps)), 1e-5);",
                            "testCase.verifyEqual(model.Steps{2}.XMean, mean(expected, 1), AbsTol=1e-12);"),
            "options": {"maxIterations": 1, "tolerance": 1e-14}, "converged": False, "tolerance": 1e-12, "againMoreThan": 1e-5,
        },
        "newRows": {
            "source": t.pin("newRowsAreFilledByTrimmedScoreRegression",
                            "fitted = fit(patworks.preprocessing.PCAImputer(NumComponents=2), X);", "seen([2 4 5]) = false;",
                            "query = 1.15 * X(1:4, :) + 0.01;", "scores * V(~seen, :).' + center(~seen), AbsTol=1e-11);",
                            "testCase.verifyEqual(filled(:, seen), query(:, seen));",
                            "testCase.verifyEqual(transform(fitted, query(3, :)), filled(3, :), AbsTol=1e-11);",
                            "testCase.verifyEqual(transform(fitted, X), X);", "testCase.verifyTrue(fitted.Converged);",
                            "testCase.verifyEqual(fitTransform(fitted, X), X);"),
            "options": {"numComponents": 2}, "missing": [1, 3, 4], "rows": 4, "times": 1.15, "plus": 0.01, "tolerance": 1e-11,
        },
        "heldOut": {
            "source": t.pin("heldOutRowsDoNotChangeTheFit", "X(folds == 1, :) = 100 + X(folds == 1, :);", "y(folds == 1) = -y(folds == 1);",
                            "testCase.verifyEqual(second{1}.PCAModel.ImputedValues, first{1}.PCAModel.ImputedValues);",
                            "testCase.verifyEqual(second{1}.PCAModel.Mean, first{1}.PCAModel.Mean);",
                            "testCase.verifyEqual(second{2}.Coef, first{2}.Coef);"),
            "maxIterations": 500, "fold": 0, "plus": 100,
        },
        "record": {
            "source": t.pin("crossValidationRecordsEveryFold", "testCase.verifyEqual(cv.EMConverged, true(3, 1));",
                            "testCase.assertNumElements(cv.EMConvergence, 3);",
                            "imputedPLS(1), X, y, FoldIDs=folds, NJobs=1), 'patworks:missing:NotConverged');",
                            "testCase.verifyEqual(capped.EMConverged, false(3, 1));", "testCase.verifyEqual([capped.EMConvergence.Fold], 1:3);",
                            "testCase.verifyEqual([capped.EMConvergence.NumIterations], [1 1 1]);",
                            'testCase.verifyEqual(unique([capped.EMConvergence.Model]), "patworks.preprocessing.PCAImputer");',
                            'testCase.verifyEqual(unique([capped.EMConvergence.Location]), "Pipeline step 1");'),
            "converged": [True, True, True], "capped": 1, "cappedConverged": [False, False, False], "folds": [0, 1, 2], "numIterations": [1, 1, 1],
            "model": "patworks.preprocessing.PCAImputer", "location": "Pipeline step 1", "warning": "patworks:missing:NotConverged",
        },
        "search": {
            "source": t.pin("gridSearchRejectsACandidateThatDidNotConverge", "grid = struct('MaxIterations', {1, 500});",
                            'testCase.verifyEqual(result.Results.Status, ["failed"; "passed"]);',
                            '"patworks:modelSelection:EMNotConverged");', "testCase.verifyEqual(result.BestIndex, 2);"),
            "maxIterations": [1, 500], "status": ["failed", "passed"], "error": "patworks:modelSelection:EMNotConverged", "best": 1,
        },
        "axis": {
            "source": t.pin("spectralDataKeepsItsAxis", "axis = 900 + (1:size(X, 2));", "testCase.verifyEqual(filled.Axis, axis);",
                            "testCase.verifyEqual(query.Axis, axis);"),
            "first": 901,
        },
        "refusals": {
            "source": t.pin("dataThatCannotBeImputedAreRejected", "emptyRow(1, :) = NaN;",
                            "testCase.verifyError(@() fit(step, emptyRow), 'patworks:missing:AllVariablesMissing');", "emptyColumn(:, 1) = NaN;",
                            "testCase.verifyError(@() fit(step, emptyColumn), 'patworks:missing:AllSamplesMissing');", "full(2, 2) = NaN;",
                            "fullRank = patworks.preprocessing.PCAImputer(NumComponents=size(full, 2));",
                            "testCase.verifyError(@() fit(fullRank, full), 'patworks:missing:TooManyComponents');",
                            "testCase.verifyError(@() transform(fitted, emptyRow), 'patworks:missing:AllVariablesMissing');",
                            "testCase.verifyError(@() transform(fitted, X(:, 1:3)), 'patworks:estimator:FeatureMismatch');",
                            "testCase.verifyError(@() transform(step, X), 'patworks:estimator:NotFitted');"),
            "emptyRow": "patworks:missing:AllVariablesMissing", "emptyColumn": "patworks:missing:AllSamplesMissing",
            "fullRank": "patworks:missing:TooManyComponents", "otherWidth": "patworks:estimator:FeatureMismatch",
        },
        "routes": {
            "source": t.pin("exportAndImputedCrossValidateRefuseTheStep",
                            "testCase.verifyError(@() patworks.io.exportModel(model, file), 'patworks:io:UnsupportedExport');",
                            "Imputer=patworks.preprocessing.PCAImputer()), 'patworks:modelSelection:InvalidImputer');"),
            "export": "patworks:io:UnsupportedExport", "imputedCrossValidate": "patworks:modelSelection:InvalidImputer",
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
        **cases(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/impute_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of patworks.explain into one fixture.

    python3 -I tools/extract_explain_fixtures.py /path/to/patworks

PATworks' tests of the explanations (tests/Explain*Test.m) give models by
formula and what must come out of them: a hand-calculated loss, the closed form
of a linear model, a sum, an error. This script transcribes them. Every case
quotes MATLAB lines that must occur verbatim in the test (their line numbers
are recorded), so an upstream change stops the script instead of leaving a
stale fixture. Expected numbers that a test states as a formula are calculated
here from that formula with NumPy.

A model is { coef, offset, classes }, as the tests' own PredictionModel: scores
X*coef+offset, and with classes the label of the largest score.

Not transcribed: the state of MATLAB's global random stream, which nothing here
has; the metadata a gateway passes on (a dataset carries its axis itself);
ExplainSVMTest (needs MATLAB's toolbox); augmenters inside a fitted pipeline,
which this engine does not have; and the classes with randn data of
ExplainPLSDATest, whose statement is checked on other data.

Writes crates/patworks-core/tests/fixtures/explain_patworks.json, read by
tools/check_explain.mjs.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np


class Source:
    """A MATLAB test file whose lines a case must quote verbatim."""

    def __init__(self, root, name):
        self.name = f"tests/{name}"
        self.lines = (root / "tests" / name).read_text().splitlines()

    def pin(self, test, *snippets):
        start = next((k for k, line in enumerate(self.lines) if test in line and "function" in line), None)
        if start is None:
            sys.exit(f"{self.name}: test {test} not found")
        found = []
        for snippet in snippets:
            hits = [k for k in range(start, len(self.lines)) if snippet in self.lines[k]]
            if not hits:
                sys.exit(f"{self.name}:{test}: line not found: {snippet}")
            found.append(hits[0] + 1)
        return {"file": self.name, "test": test, "lines": found, "matlab": list(snippets)}


def gateway(root):
    """PredictionGateway: each case a model, options (response counted from 0 here), rows and their output or an error."""
    test = Source(root, "ExplainGatewayTest.m")
    classification = Source(root, "ExplainClassificationTest.m")
    source = Source(root, "ExplainPLSDATest.m")
    X = [[1, 3], [4, 2]]
    three = [[1, 2], [3, 5], [4, 1]]
    ones = [[1, 1]] * 3
    both = {"coef": [[1, 0], [0, 2]], "offset": 0}
    named = {"coef": [[1, 0], [0, 1]], "offset": 0, "classes": ["zeta", "alpha"]}
    several = test.pin("multiresponseRequiresExplicitTarget", "@(X) [X(:,1),2*X(:,2)]);", "'patworks:explain:TargetRequired'", "Response=2);", "testCase.verifyEqual(chosen.predict([1 3;4 2]),[6;4]);")
    labels = test.pin("classScoresNeedLabelAndExactClassWidth", "'patworks:explain:ClassRequired'", "ClassLabel=\"missing\"", "'patworks:explain:ClassLabel'", "Invalid=\"wrongScores\"", "'patworks:explain:Prediction'")
    invalid = test.pin("invalidPredictionsFailBeforeExplanation", "explaintest.PredictionModel([1;2],Invalid=invalid)", "gateway.predict(ones(3,2))", "'patworks:explain:Prediction'")
    return [
        {"name": "a function of one number per row", "source": test.pin("explicitFunctionReturnsOneNumericTarget", "@(X) 2*X(:,1)-X(:,2));", "testCase.verifyEqual(gateway.predict([1 3;4 2]),[-1;6]);"),
         "model": {"coef": [[2], [-1]], "offset": 0}, "as": "function", "X": X, "values": [-1, 6]},
        {"name": "several responses and none chosen", "source": several, "model": both, "as": "function", "X": X, "error": "patworks:explain:TargetRequired"},
        {"name": "the second of two responses", "source": several, "model": both, "as": "function", "options": {"response": 1}, "X": X, "values": [6, 4]},
        {"name": "one row keeps its several responses", "source": test.pin("oneQueryRowKeepsItsMultipleResponseColumns", "@(X) [X(:,1),X(:,2)],Response=2);", "testCase.verifyEqual(gateway.predict([3 7]),7);"),
         "model": {"coef": [[1, 0], [0, 1]], "offset": 0}, "as": "function", "options": {"response": 1}, "X": [[3, 7]], "values": [7]},
        {"name": "a model that is not fitted", "source": test.pin("rejectsUnfittedTemplatesWithoutCallingFit", "IsFitted=false", "'patworks:explain:UnfittedModel'"), "as": "template", "error": "patworks:explain:UnfittedModel"},
        {"name": "the score of a class, in the order of the model's classes", "source": test.pin("actualClassOrderSelectsTheRequestedScore", "X=[1 2;3 5;4 1];", "explaintest.PredictionModel([1 4;2 -3],Classes=[\"zeta\";\"alpha\"]);", "ClassLabel=\"alpha\"", "testCase.verifyEqual(gateway.predict(X),4*X(:,1)-3*X(:,2));", "\"class-score\""),
         "model": {"coef": [[1, 4], [2, -3]], "offset": 0, "classes": ["zeta", "alpha"]}, "options": {"classLabel": "alpha"}, "X": three, "values": (np.array(three) @ [4, -3]).tolist(), "outputKind": "class-score"},
        {"name": "a classifier without a class", "source": labels, "model": named, "error": "patworks:explain:ClassRequired"},
        {"name": "a class the model does not have", "source": labels, "model": named, "options": {"classLabel": "missing"}, "error": "patworks:explain:ClassLabel"},
        {"name": "scores of another width than the classes", "source": labels, "model": {**named, "invalid": "wrongScores"}, "options": {"classLabel": "alpha"}, "X": ones, "error": "patworks:explain:Prediction"},
        *({"name": f"a prediction that is {what}", "source": invalid, "model": {"coef": [[1], [2]], "offset": 0, "invalid": what}, "X": ones, "error": "patworks:explain:Prediction"} for what in ["infinite", "wrongRows", "text"]),
        {"name": "a class score of a pipeline goes through its steps", "source": classification.pin("calibratedClassScoresApplyTheActualFittedPipelinePrefix", "X=[-3 2;-2 5;-1 1;1 -1;2 4;3 -2];", "patworks.preprocessing.StandardScaler()", "testCase.verifyEqual(gateway.predict(X),scores(:,2),AbsTol=1e-12);"),
         "as": "scaled classifier", "X": [[-3, 2], [-2, 5], [-1, 1], [1, -1], [2, 4], [3, -2]], "labels": ["zeta"] * 3 + ["alpha"] * 3, "options": {"classLabel": "alpha"}, "tol": 1e-12},
        {"name": "labels that are numbers", "source": classification.pin("explicitLabelGatewayRetainsNumericLabelsAndDefaultsToAccuracy", "explaintest.PredictionModel([-1 1],Classes=[10;80]);", "PredictionType=\"labels\"", "testCase.verifyEqual(gateway.predict([-1;2]),[10;80]);", "\"class-label\""),
         "model": {"coef": [[-1, 1]], "offset": 0, "classes": [10, 80]}, "options": {"predictionType": "labels"}, "X": [[-1], [2]], "labels": [10, 80], "outputKind": "class-label"},
        {"name": "a function that gives text where numbers are asked for", "source": classification.pin("numericFunctionCallbacksStillRequireNumericPredictions", "repmat(\"class\",size(X,1),1)", "'patworks:explain:Prediction'"), "model": {"coef": [[1], [2]], "offset": 0, "invalid": "text"}, "as": "function", "X": ones, "error": "patworks:explain:Prediction"},
        {"name": "a classifier with labels only", "source": source.pin("unsupportedContinuousInterfacesHaveAnActionableBoundary", "explaintest.LabelsOnlyModel(),ClassLabel=\"high\"", "'patworks:explain:ClassScoresUnavailable'"),
         "model": {"coef": [[1, 0], [0, 1]], "offset": 0, "classes": ["low", "high"], "invalid": "labelsOnly"}, "options": {"classLabel": "high"}, "X": ones, "error": "patworks:explain:ClassScoresUnavailable"},
        {"name": "the margin of two classes has the sign of the class", "source": source.pin("binaryMarginsUseTheActualFirstAndSecondClassSigns", "testCase.verifyEqual(first.predict(X),-expected,AbsTol=1e-12);", "testCase.verifyEqual(second.predict(X),expected,AbsTol=1e-12);"), "as": "two classes on beer", "tol": 1e-12},
        {"name": "more classes: the column of the class", "source": source.pin("multiclassScoresPreserveSortedActualLabelColumnMapping", "testCase.verifyEqual(gateway.predict(X),expected(:,2),AbsTol=1e-12);", "\"negative centroid distance\""), "as": "three classes on beer", "tol": 1e-12},
    ]


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "gateway": gateway(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/explain_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: " + ", ".join(f"{len(v)} cases of {k}" for k, v in out.items() if isinstance(v, list)) + f"; PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Copy PATworks' SIMCA, k-NN and discriminant-analysis test cases into one JSON.

    python3 -I tools/extract_classifiers_fixtures.py /path/to/patworks

Writes crates/patworks-core/tests/fixtures/classifiers_patworks.json, read by
crates/patworks-core/tests/classifiers_patworks.rs and
tools/check_classifiers.mjs. PATworks ships no numeric fixture for these
classifiers, so every case comes from the MATLAB tests themselves:

  tests/NativeClassifiersTest.m   SIMCA on simcaData() (two classes built
        from linspace and sin, so the data are reproduced exactly here):
        class centres accepted by their own class only, a far point
        rejected, the strict labels ["amber";"violet";""]; one class fitted
        twice under two names (ambiguous: ""); one rank-one class (one
        component kept, the origin accepted, [0 0 0 10] rejected); the T²
        limit (35/30)*6.607890973703367 and first eigenvalue 18/5 of
        [diag([3 2 1]); -diag([3 2 1])]; limits and membership unchanged by
        rescaling the data by 1e80 and 1e-80; "mostprobable" labels; the
        error identifiers.
  tests/KNNAndDiscriminantTest.m   every number of votesWeightsAndTies
        (votes, the nearer neighbour deciding a tie, inverse weights, a zero
        distance, findNeighbors, regression with squared inverse weights,
        more neighbours than rows) and the error identifiers of
        singularCovarianceIsShrunk. The other cases of this test run on data
        drawn from MATLAB's randn (RandStream mt19937ar, Ziggurat), which
        cannot be reproduced here: their assertions are properties (1-NN
        reproduces the training labels; two-class LDA is Fisher's
        discriminant with the prior log-ratio; QDA posteriors are normalised
        Gaussian densities; Pooling=1 is LDA; singular covariances are
        shrunk), recorded here with their tolerances and checked on the
        iris data and on deterministic data written here.
  tests/ClassificationReportTest.m   simcaMembershipThroughAPipelineOnSpectralData:
        SIMCA(NumComponents=2) on iris rows 1:3:150 (Fisher's iris, as
        PATworks' iris.mat holds it; written here from scikit-learn's copy,
        which is identical), supports [17;17;16], the strict accuracy equal
        to the membership report's, sensitivities from the membership.

Every case quotes MATLAB lines that must occur verbatim in its test (line
numbers recorded), so an upstream change stops this script instead of
leaving a stale fixture.
"""
import json
import pathlib
import subprocess
import sys

import numpy as np
from sklearn.datasets import load_iris

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from extract_metrics_fixtures import Source  # noqa: E402


def helper(source, name, *snippets):
    """Source.pin for a helper function with outputs (function [..]=name(...))."""
    start = next((k for k, line in enumerate(source.lines)
                  if line.strip().startswith("function") and f"={name}(" in line.replace(" ", "")), None)
    if start is None:
        sys.exit(f"{source.name}: helper {name} not found")
    found = []
    for snippet in snippets:
        hits = [k for k in range(start, len(source.lines)) if snippet in source.lines[k]]
        if not hits:
            sys.exit(f"{source.name}:{name}: line not found: {snippet}")
        found.append(hits[0] + 1)
    return {"file": source.name, "test": name, "lines": found, "matlab": list(snippets)}


def simca_data():
    """simcaData() of NativeClassifiersTest.m."""
    t = np.linspace(-2, 2, 40)[:, None]
    u = 0.025 * np.sin(np.arange(1, 41, dtype=float))[:, None]
    u = u - u.mean()
    first = t * np.array([1, .2, .1, 0]) + u * np.array([0, .1, -1, .2])
    second = np.array([8, -8, 4, 2]) + t * np.array([-.2, 1, 0, .3]) + u * np.array([1, .2, .3, 0])
    X = np.vstack([first, second])
    y = ["amber"] * 40 + ["violet"] * 40
    centers = np.vstack([first.mean(0), second.mean(0)])
    return X, y, centers


def simca_cases(root):
    s = Source(root, "NativeClassifiersTest.m")
    data = helper(s, "simcaData", "t=linspace(-2,2,40).';u=.025*sin((1:40).');u=u-mean(u);",
                  "first=t*[1 .2 .1 0]+u*[0 .1 -1 .2];", "second=[8 -8 4 2]+t*[-.2 1 0 .3]+u*[1 .2 .3 0];",
                  "X=[first;second];y=[repmat(\"amber\",40,1);repmat(\"violet\",40,1)];",
                  "centers=[mean(first,1);mean(second,1)];")
    X, y, centers = simca_data()
    diag = np.vstack([np.diag([3., 2, 1]), -np.diag([3., 2, 1])])
    cases = {
        "simcaData": {"source": data, "X": X.tolist(), "labels": y, "centers": centers.tolist()},
        "recognize": {
            "source": s.pin("simcaRecognizesClassCentersAndRejectsUnknown",
                            "template=patworks.classification.SIMCA(NumComponents=1,NJobs=1);",
                            "actual=model.diagnostics([centers;100 100 100 100]);",
                            "testCase.verifyEqual(actual.Membership(1:2,:),logical(eye(2)));",
                            "testCase.verifyTrue(actual.IsRejected(3));",
                            "testCase.verifyEqual(model.predict([centers;100 100 100 100]),[\"amber\";\"violet\";\"\"]);"),
            "numComponents": 1, "queries": np.vstack([centers, [100, 100, 100, 100]]).tolist(),
            "membership": [[True, False], [False, True]], "rejected": [False, False, True],
            "strict": ["amber", "violet", ""]},
        "ambiguous": {
            "source": s.pin("simcaExplicitAmbiguityDoesNotBecomeForcedClass",
                            "[X,~,centers]=simcaData();first=X(1:40,:);",
                            "[first;first],[repmat(\"a\",40,1);repmat(\"b\",40,1)]);",
                            "testCase.verifyTrue(actual.IsAmbiguous);", "testCase.verifyFalse(actual.IsRejected);",
                            "testCase.verifyEqual(model.predict(centers(1,:)),\"\");"),
            "numComponents": 1, "X": np.vstack([X[:40], X[:40]]).tolist(), "labels": ["a"] * 40 + ["b"] * 40,
            "query": centers[:1].tolist(), "ambiguous": True, "rejected": False, "strict": ""},
        "rankOne": {
            "source": s.pin("simcaSingleClassAndRankDeficiencyAreSupported",
                            "X=(-3:3).'*[1 2 3 4];",
                            "model=patworks.classification.SIMCA(NumComponents=2,NJobs=1).fit(X,repmat(\"known\",7,1));",
                            "report=model.diagnostics([0 0 0 0;0 0 0 10]);",
                            "testCase.verifyEqual(model.NumComponentsFitted,1);",
                            "testCase.verifyTrue(report.Membership(1));", "testCase.verifyFalse(report.Membership(2));"),
            "X": (np.arange(-3, 4, dtype=float)[:, None] * np.array([1., 2, 3, 4])).tolist(), "labels": ["known"] * 7,
            "numComponents": 2, "queries": [[0, 0, 0, 0], [0, 0, 0, 10]], "fitted": [1], "membership": [True, False]},
        "t2Limit": {
            "source": s.pin("simcaT2LimitAgreesWithIndependentFQuantile",
                            "X=[diag([3 2 1]);-diag([3 2 1])];",
                            "model=patworks.classification.SIMCA(NumComponents=1,Confidence=.95,NJobs=1).fit(X,ones(6,1));",
                            "expected=(35/30)*6.607890973703367;",
                            "testCase.verifyEqual(model.ClassModels{1}.T2Limit,expected,RelTol=1e-10);",
                            "testCase.verifyEqual(model.ClassModels{1}.Eigenvalues(1),18/5,AbsTol=1e-14);"),
            "X": diag.tolist(), "labels": [1.0] * 6, "numComponents": 1, "confidence": 0.95,
            "t2Limit": (35 / 30) * 6.607890973703367, "t2RelTol": 1e-10, "eigenvalue": 18 / 5, "eigenAbsTol": 1e-14},
        "rescale": {
            "source": s.pin("simcaMomentLimitsAreInvariantToLargeScalarRescaling",
                            "X=[diag([3 2 1]);-diag([3 2 1])];queries=[0 0 0;1 1 1;10 10 10];",
                            "scaled=patworks.classification.SIMCA(NumComponents=1,NJobs=1).fit(1e80*X,ones(6,1));",
                            "testCase.verifyEqual(actual.QLimits/1e160,expected.QLimits,RelTol=1e-12);",
                            "testCase.verifyEqual(actual.T2Limits,expected.T2Limits,RelTol=1e-12);",
                            "testCase.verifyEqual(actual.Membership,expected.Membership);",
                            "tiny=patworks.classification.SIMCA(NumComponents=1,NJobs=1).fit(1e-80*X,ones(6,1));",
                            "testCase.verifyEqual(tinyResult.QLimits/1e-160,expected.QLimits,RelTol=1e-12);"),
            "X": diag.tolist(), "labels": [1.0] * 6, "numComponents": 1,
            "queries": [[0, 0, 0], [1, 1, 1], [10, 10, 10]], "factors": [1e80, 1e-80], "relTol": 1e-12},
        "mostProbable": {
            "source": s.pin("simcaMostProbableAndClassesPreserveCategoricalLabels",
                            "PredictionRule=\"mostprobable\",NJobs=1).fit(X,y);",
                            "testCase.verifyEqual(model.predict(centers),categorical([\"amber\";\"violet\"]));"),
            "numComponents": 1, "labels": ["amber", "violet"]},
        "errors": {
            "source": s.pin("simcaInvalidInputsHaveExplicitErrors",
                            "testCase.verifyError(@()model.fit(ones(4,3),[1;1;NaN;2]),'patworks:classification:InvalidLabels');",
                            "testCase.verifyError(@()model.fit(ones(2,3),[1;2]),'patworks:classification:ClassSamples');"),
            "cases": [{"X": np.ones((4, 3)).tolist(), "labels": [1, 1, None, 2],
                       "error": "patworks:classification:InvalidLabels"},
                      {"X": np.ones((2, 3)).tolist(), "labels": [1, 2],
                       "error": "patworks:classification:ClassSamples"}]},
    }
    r = Source(root, "ClassificationReportTest.m")
    iris = load_iris()
    rows = list(range(0, 150, 3))   # rows(1:3:150), 0-based
    cases["irisMembership"] = {
        "source": r.pin("simcaMembershipThroughAPipelineOnSpectralData",
                        "d = d.rows(1:3:150);",
                        "model = fit(patworks.Pipeline({patworks.classification.SIMCA(NumComponents=2, NJobs=1)}), d, labels);",
                        "testCase.verifyEqual(r.PerClass.Support, [17; 17; 16]);",
                        "testCase.verifyEqual(strict.Accuracy, r.Accuracy, 'Own class only is the strict SIMCA label.', AbsTol=1e-15);",
                        "sum(details.Membership & labels == simca.Classes.', 1).' ./ r.PerClass.Support, AbsTol=1e-15);"),
        "X": iris.data[rows].tolist(), "labels": [str(iris.target_names[t]) for t in iris.target[rows]],
        "numComponents": 2, "classes": ["setosa", "versicolor", "virginica"], "support": [17, 17, 16],
        "absTol": 1e-15}
    return cases


def knn_da_cases(root):
    s = Source(root, "KNNAndDiscriminantTest.m")
    votes = s.pin("votesWeightsAndTies",
                  "X = [0; 1; 2; 10; 11];", "labels = [\"a\"; \"a\"; \"b\"; \"b\"; \"b\"];",
                  "equal = fit(patworks.classification.KNN(NumNeighbors=3), X, labels);",
                  "testCase.verifyEqual(equal.predict(0.9), \"a\");",
                  "testCase.verifyEqual(equal.predictProba(0.9), [2 1] / 3, AbsTol=1e-12);",
                  "tie = fit(patworks.classification.KNN(NumNeighbors=2), X, labels);",
                  "testCase.verifyEqual(tie.predict(1.6), \"b\");", "testCase.verifyEqual(tie.predict(1.4), \"a\");",
                  "inverse = fit(patworks.classification.KNN(NumNeighbors=3, DistanceWeight=\"inverse\"), X, labels);",
                  "[1/1.9 + 1/0.9, 1/0.1] / (1/1.9 + 1/0.9 + 1/0.1), AbsTol=1e-12);",
                  "testCase.verifyEqual(inverse.predictProba(2), [0 1]);",
                  "testCase.verifyEqual(index, [2 1 3]);",
                  "testCase.verifyEqual(distance, [0.1 0.9 1.1], AbsTol=1e-12);",
                  "y = [1; 2; 3; 4; 5];",
                  "regression = fit(patworks.regression.KNN(NumNeighbors=2, DistanceWeight=\"squaredinverse\"), X, y);",
                  "testCase.verifyEqual(regression.predict(0.5), 1.5, AbsTol=1e-12);",
                  "testCase.verifyEqual(regression.predict(10), 4);",
                  "many = fit(patworks.regression.KNN(NumNeighbors=50), X, y);",
                  "testCase.verifyEqual(many.predict(0), 3, AbsTol=1e-12);")
    knn = {
        "source": votes, "X": [[0], [1], [2], [10], [11]], "labels": ["a", "a", "b", "b", "b"],
        "y": [1, 2, 3, 4, 5], "absTol": 1e-12,
        "classify": [
            {"neighbors": 3, "weight": "equal", "query": 0.9, "label": "a", "proba": [2 / 3, 1 / 3]},
            {"neighbors": 2, "weight": "equal", "query": 1.6, "label": "b"},
            {"neighbors": 2, "weight": "equal", "query": 1.4, "label": "a"},
            {"neighbors": 3, "weight": "inverse", "query": 1.9,
             "proba": [(1 / 1.9 + 1 / 0.9) / (1 / 1.9 + 1 / 0.9 + 1 / 0.1),
                       (1 / 0.1) / (1 / 1.9 + 1 / 0.9 + 1 / 0.1)]},
            {"neighbors": 3, "weight": "inverse", "query": 2.0, "proba": [0.0, 1.0], "exact": True},
        ],
        "neighbors": {"neighbors": 3, "weight": "inverse", "query": 0.9, "index": [1, 0, 2],
                      "distance": [0.1, 0.9, 1.1]},
        "regress": [
            {"neighbors": 2, "weight": "squaredinverse", "query": 0.5, "value": 1.5},
            {"neighbors": 2, "weight": "squaredinverse", "query": 10.0, "value": 4.0, "exact": True},
            {"neighbors": 50, "weight": "equal", "query": 0.0, "value": 3.0},
        ],
    }
    one = s.pin("oneNeighbourReproducesTrainingLabels",
                "for distance = [\"euclidean\", \"cosine\", \"mahalanobis\"]",
                "model = fit(patworks.classification.KNN(NumNeighbors=1, Distance=distance), X, labels);",
                "testCase.verifyEqual(model.predict(X), labels, \"Distance \" + distance);",
                "regression = fit(patworks.regression.KNN(NumNeighbors=1), X, (1:size(X, 1)).');")
    fisher = s.pin("ldaIsFisherDiscriminant",
                   "Sw = ((first - m1).' * (first - m1) + (second - m2).' * (second - m2)) / (size(X, 1) - 2);",
                   "fisher = Sw \\ (m1 - m2).';",
                   "direction = model.Coefficients(:, 1) - model.Coefficients(:, 2);",
                   "testCase.verifyEqual(direction, fisher, RelTol=1e-10);",
                   "testCase.verifyEqual(model.AppliedRegularization, [0 0]);",
                   "constant = -0.5 * (m1 * (Sw \\ m1.') - m2 * (Sw \\ m2.')) + log(model.Priors(1) / model.Priors(2));",
                   "closedForm = X * fisher + constant > 0;",
                   "testCase.verifyEqual(model.predict(X) == 1, closedForm);",
                   "testCase.verifyEqual(scores(:, 1) - scores(:, 2), linear(:, 1) - linear(:, 2), AbsTol=1e-9);")
    qda = s.pin("qdaPosteriorsAndPooling",
                "testCase.verifyEqual(sum(P, 2), ones(size(X, 1), 1), AbsTol=1e-12);",
                "testCase.verifyGreaterThanOrEqual(mean(qda.predict(X) == labels), 0.95);",
                "densities(:, k) = qda.Priors(k) * exp(-0.5 * sum((centred / S) .* centred, 2)) / sqrt(det(S));",
                "testCase.verifyEqual(P, densities ./ sum(densities, 2), AbsTol=1e-9);",
                "testCase.verifyEqual(pooled.predictProba(X), lda.predictProba(X), AbsTol=1e-10);",
                "testCase.verifyEqual(uniform.Priors, ones(1, 3) / 3, AbsTol=1e-15);",
                "testCase.verifyEqual(data.Posteriors, P, AbsTol=1e-12);")
    singular = s.pin("singularCovarianceIsShrunk",
                     "X = [randn(stream, 6, 20); randn(stream, 6, 20) + 1];",
                     "testCase.verifyGreaterThan(lda.AppliedRegularization(1), 0);",
                     "qda = fit(patworks.classification.DiscriminantAnalysis(Type=\"quadratic\", Regularization=0.5), X, labels);",
                     "testCase.verifyEqual(qda.AppliedRegularization, [0.5 0.5]);",
                     "testCase.verifyGreaterThanOrEqual(mean(qda.predict(X) == labels), 0.75);",
                     "knn = fit(patworks.classification.KNN(Distance=\"mahalanobis\", NumNeighbors=1), X, labels);",
                     "testCase.verifyGreaterThan(knn.AppliedRegularization, 0);",
                     "testCase.verifyError(@() fit(patworks.classification.DiscriminantAnalysis(Priors=[1 2 3]), X, labels), ...",
                     "'patworks:classification:Priors');",
                     "testCase.verifyError(@() patworks.classification.DiscriminantAnalysis(Priors=\"flat\"), ...")
    # Deterministic stand-ins for the randn data (properties only; see the docstring).
    i = np.arange(1, 51, dtype=float)
    mixing = np.array([[1, 0.4, 0], [0.2, 1, 0.3], [0, 0.5, 1]])
    base = np.column_stack([np.sin(1.7 * i), np.cos(2.3 * i), np.sin(0.7 * i + 1)])
    two = base @ mixing + np.where(i[:, None] > 30, np.array([1.5, -0.5, 1]), 0)
    k = np.arange(1, 13, dtype=float)
    wide = np.column_stack([np.sin(k * j / 3 + j) for j in range(1, 21)]) + np.where(k[:, None] > 6, 1.0, 0.0)
    return {
        "knn": knn,
        "properties": {
            "oneNeighbour": {"source": one, "distances": ["euclidean", "cosine", "mahalanobis"]},
            "fisher": {"source": fisher, "X": two.tolist(), "labels": [1.0] * 30 + [2.0] * 20,
                       "directionRelTol": 1e-10, "scoreAbsTol": 1e-9},
            "qda": {"source": qda, "sumAbsTol": 1e-12, "densityAbsTol": 1e-9, "pooledAbsTol": 1e-10,
                    "uniformAbsTol": 1e-15, "minAccuracy": 0.95},
            "singular": {"source": singular, "X": wide.tolist(), "labels": [1.0] * 6 + [2.0] * 6,
                         "qdaRegularization": 0.5, "minAccuracy": 0.75,
                         "badPriors": [1, 2, 3], "priorsError": "patworks:classification:Priors"},
        },
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    rest = knn_da_cases(root)
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "simca": simca_cases(root),
        "knn": rest["knn"],
        "properties": rest["properties"],
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/classifiers_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":"), allow_nan=False))
    print(f"wrote {target} ({target.stat().st_size} bytes), PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

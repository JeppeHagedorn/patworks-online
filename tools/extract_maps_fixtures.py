#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of t-SNE, UMAP and trustworthiness into one fixture.

    python3 -I tools/extract_maps_fixtures.py /path/to/patworks

PATworks has no table of map coordinates: its tests
(tests/NativeEmbeddingsTest.m and tests/TrustworthinessTest.m) state data,
options, closed forms and what must hold, with tolerances. This script
transcribes them. Every case quotes MATLAB lines that must occur verbatim in
the test (their line numbers are recorded), so an upstream change stops the
script instead of leaving a stale fixture.

"embeddingData" is the test's own formula, without random numbers, and so is
the coordinate matrix of the gradient test. The trustworthiness tests draw
normal numbers with MATLAB's randn, which is not to be had here: NumPy's take
their place (the seeds are the tests'), and the expected values are the test's
literal formula, term by term, on them.

Writes crates/patworks-core/tests/fixtures/maps_patworks.json, read by
crates/patworks-core/tests/maps.rs and tools/check_maps.mjs.
"""
import json
import pathlib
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


def embedding_data(n=36):
    t = np.linspace(-2.8, 2.8, n)
    return np.column_stack([np.sin(t), np.cos(t), .12 * t, .1 * np.sin(3 * t)])


def tsne(src):
    formula = src.pin("function X=embeddingData(n)", "t=linspace(-2.8,2.8,n).';", "X=[sin(t) cos(t) .12*t .1*sin(3*t)];")
    return {
        "formula": formula,
        "affinities": {
            "source": src.pin("tsneAffinitiesAreSymmetricAndMatchPerplexity", "TSNE(Perplexity=5,MaxIterations=300,NJobs=1).fit(X);", "AbsTol=1e-14);", "AbsTol=1e-13);", "log(5))),2e-5);"),
            "options": {"perplexity": 5, "maxIterations": 300}, "limits": {"symmetric": 1e-14, "sum": 1e-13, "entropy": 2e-5},
        },
        "gradient": {
            "source": src.pin("tsneObjectiveGradientMatchesFiniteDifferences", "TSNE(Perplexity=3,MaxIterations=20,ExaggerationIterations=5,NJobs=1).fit(embeddingData(12));",
                              "Y=reshape(sin(1:24),12,2);", "testCase.verifyEqual(gradient,approximation,AbsTol=2e-6);", "h=1e-6;"),
            "options": {"perplexity": 3, "maxIterations": 20, "exaggerationIterations": 5},
            "rows": embedding_data(12).tolist(), "Y": np.sin(np.arange(1, 25)).reshape(2, 12).T.tolist(), "step": 1e-6, "limit": 2e-6,
        },
        "transform": {
            "source": src.pin("tsnePreservesRngAndFitsAValue", "TSNE(Perplexity=4,MaxIterations=50,ExaggerationIterations=10,NJobs=1);", "fitted.transform(embeddingData()+1e-3),'patworks:decomposition:TransductiveEmbedding'"),
            "options": {"perplexity": 4, "maxIterations": 50, "exaggerationIterations": 10}, "shift": 1e-3, "error": "patworks:decomposition:TransductiveEmbedding",
        },
        "neighborhoods": {
            "source": src.pin("tsneImprovesLocalNeighborhoods", "TSNE(Perplexity=5,MaxIterations=500,ExaggerationIterations=100,LearningRate=50,NJobs=1).fitTransform(X);", "+0.2);", "fitted.InitialKLDivergence);"),
            "options": {"perplexity": 5, "maxIterations": 500, "exaggerationIterations": 100, "learningRate": 50}, "neighbors": 4, "above": 0.2,
        },
        "memory": {
            "source": src.pin("tsneRejectsUnboundedMemoryBeforeAllocation", "TSNE(Perplexity=3,MaxMemoryMB=.001,NJobs=1);", "'patworks:decomposition:EmbeddingMemoryLimit'"),
            "options": {"perplexity": 3, "maxMemoryMB": 0.001}, "error": "patworks:decomposition:EmbeddingMemoryLimit",
        },
        "duplicates": {
            "source": src.pin("duplicateAndDisconnectedRowsRemainFinite", "X=[zeros(6,3);10*ones(6,3);20*ones(6,3)];", "TSNE(Perplexity=3,MaxIterations=40,ExaggerationIterations=10,NJobs=1).fitTransform(X);", "testCase.verifyFalse(all(fitted.EntropyConverged));"),
            "rows": np.repeat([0, 10, 20], 6)[:, None].repeat(3, 1).tolist(), "options": {"perplexity": 3, "maxIterations": 40, "exaggerationIterations": 10},
        },
        "wide": {
            "source": src.pin("tsneObjectivePreservesWideClusterGeometryAndTranslation", "X=[0;1;2;1e9;1e9+1;1e9+2];", "TSNE(Perplexity=1.5,MaxIterations=15, ...", "Y=[0 2;1 0;2 1;1e9 1e9+2;1e9+1 1e9;1e9+2 1e9+1];",
                              "fitted.objective(Y+[1e9 -1e9]);", "testCase.verifyEqual(shiftedGradient,gradient,AbsTol=1e-13);"),
            "rows": [[0], [1], [2], [1e9], [1e9 + 1], [1e9 + 2]], "options": {"perplexity": 1.5, "maxIterations": 15, "exaggerationIterations": 5},
            "Y": [[0, 2], [1, 0], [2, 1], [1e9, 1e9 + 2], [1e9 + 1, 1e9], [1e9 + 2, 1e9 + 1]], "shift": [1e9, -1e9], "limit": 1e-13,
            "entropy": {
                "source": src.pin("tsneWideClustersDoNotCreateFalseDuplicateEntropyFloors", "ConditionalEntropy([1 3 4 6]),repmat(log(1.5),4,1),AbsTol=2e-5);", "EntropyConverged([2 5])));", "ConditionalEntropy([2 5]),repmat(log(2),2,1),AbsTol=2e-5);"),
                "values": np.log([1.5, 2, 1.5, 1.5, 2, 1.5]).tolist(), "converged": [True, False, True, True, False, True], "limit": 2e-5,
            },
        },
        "oneColumn": {
            "source": src.pin("tsneOneDimensionalInputDoesNotBecomeOneSample", "TSNE(NumComponents=1,Perplexity=3,MaxIterations=30,ExaggerationIterations=5,NJobs=1).fit((1:12).');", "[12 1]);"),
            "rows": [[v] for v in range(1, 13)], "options": {"numComponents": 1, "perplexity": 3, "maxIterations": 30, "exaggerationIterations": 5},
        },
    }


def umap(src):
    return {
        "graph": {
            "source": src.pin("umapGraphHasFuzzyUnionWeightsAndNoSelfEdges", "UMAP(NumNeighbors=5,MaxIterations=50,NJobs=1).fit(embeddingData());", "testCase.verifyEqual(graph,graph.',AbsTol=1e-14);", "max(nonzeros(graph)),1+eps);", "min(fitted.Sigma),0);"),
            "options": {"numNeighbors": 5, "maxIterations": 50},
        },
        "neighborhoods": {
            "source": src.pin("umapPreservesNeighborhoodsAndTransformsNewRows", "UMAP(NumNeighbors=6,MaxIterations=250,TransformEpochs=60,NJobs=1).fitTransform(X);", "newRows=X(2:4,:)+.002;", "+0.15);",
                              "testCase.verifyEqual(fitted.transform(X),Y);", "fitted.transform(newRows(2,:)),actual(2,:),AbsTol=1e-12);"),
            "options": {"numNeighbors": 6, "maxIterations": 250, "transformEpochs": 60}, "neighbors": 4, "above": 0.15, "newRows": [1, 2, 3], "shift": 0.002, "limit": 1e-12,
        },
        "duplicates": {
            "source": src.pin("duplicateAndDisconnectedRowsRemainFinite", "UMAP(NumNeighbors=4,MaxIterations=30,NJobs=1).fitTransform(X);"),
            "options": {"numNeighbors": 4, "maxIterations": 30},
        },
        "names": {
            "source": src.pin("embeddingMetadataNamesReplaceSpectralAxes", "UMAP(NumNeighbors=5,MaxIterations=20,NJobs=1).fit(embeddingData());", '["umap0","umap1"]'),
            "options": {"numNeighbors": 5, "maxIterations": 20}, "names": ["umap0", "umap1"],
        },
        "repeated": {
            "source": src.pin("umapFitsLocallyWithoutMutatingGlobalRandomStream", "UMAP(NumNeighbors=5,MaxIterations=30,NJobs=1);", "testCase.verifyEqual(fitted.Embedding,repeated.Embedding);"),
            "options": {"numNeighbors": 5, "maxIterations": 30},
        },
        "wide": {
            "source": src.pin("umapRetainsSmallDistancesAcrossWidelySeparatedClusters", "X=[0;1;2;1e9;1e9+1;1e9+2];", "UMAP(NumNeighbors=2,MaxIterations=5,NJobs=1).fit(X);", "expected=[1 2;1 1;1 2;1 2;1 1;1 2];"),
            "options": {"numNeighbors": 2, "maxIterations": 5}, "distances": [[1, 2], [1, 1], [1, 2], [1, 2], [1, 1], [1, 2]], "limit": 1e-12,
        },
        "memory": {
            "source": src.pin("umapRejectsGraphMemoryBeforeAllocation", "UMAP(NumNeighbors=5,MaxMemoryMB=.001,NJobs=1);", "'patworks:decomposition:EmbeddingMemoryLimit'"),
            "options": {"numNeighbors": 5, "maxMemoryMB": 0.001}, "error": "patworks:decomposition:EmbeddingMemoryLimit",
        },
        "width": {
            "source": src.pin("unfittedAndWrongWidthReject", "UMAP(NumNeighbors=5,MaxIterations=10,NJobs=1);", "'patworks:estimator:FeatureMismatch'"),
            "options": {"numNeighbors": 5, "maxIterations": 10}, "error": "patworks:estimator:FeatureMismatch",
        },
    }


def literal(X, Y, k):
    """literal(): Venna and Kaski (2001), term by term."""
    n, total = len(X), 0
    for i in range(n):
        far = [np.sqrt(((Z - Z[i]) ** 2).sum(1)) for Z in (X, Y)]
        for d in far:
            d[i] = np.inf
        order, order_map = (np.argsort(d, kind="stable") for d in far)
        for j in set(order_map[:k]) - set(order[:k]):
            total += int(np.flatnonzero(order == j)[0]) + 1 - k
    return 1 - 2 / (n * k * (2 * n - 3 * k - 1)) * total


def trustworthiness(src):
    by_hand = src.pin("fourPointsByHand", "trustworthiness([0; 1; 3; 7], [0; 3; 1; 7], NumNeighbors=1);", "testCase.verifyEqual(t, 0.5, AbsTol=1e-14);")
    copy = src.pin("aCopyIsPerfectAndARandomMapIsAboutAHalf", "X = randn(stream, 200, 6);", "trustworthiness(X, 3*X*rotation, NumNeighbors=[1 5 20]);", "testCase.verifyEqual(t, 0.508, AbsTol=0.04);")
    random = np.random.RandomState(11)
    X = random.standard_normal((200, 6))
    rotation = np.linalg.qr(random.standard_normal((6, 6)))[0]
    unrelated = random.standard_normal((200, 2))
    definition = src.pin("matchesTheLiteralDefinition", "map = X(:, 1:2) + 0.5*randn(stream, 40, 2);", "for k = [3 7]", "function t = literal(X, map, k)", "t = 1 - 2/(n*k*(2*n - 3*k - 1)) * total;")
    random = np.random.RandomState(5)
    noisy = random.standard_normal((40, 8))
    projected = noisy[:, :2] + 0.5 * random.standard_normal((40, 2))
    scaled = src.pin("aFittedMapIsScoredInItsOwnSpace", "X = randn(stream, 60, 5) .* [1 10 100 1000 0.1];", "UMAP(NumNeighbors=10, Standardize=true, ...", "testCase.verifyEqual(fromObject, fromNumbers, AbsTol=1e-12);")
    errors = src.pin("invalidInputsGiveClearErrors", "'patworks:metrics:TrustworthinessRows'", "'patworks:metrics:TrustworthinessNeighbors'", "'patworks:metrics:TrustworthinessUnfitted'")
    short = lambda a: np.round(a, 6)
    noisy, projected = short(noisy), short(projected)
    return {
        "byHand": {"source": by_hand, "X": [[0], [1], [3], [7]], "map": [[0], [3], [1], [7]], "numNeighbors": 1, "value": 0.5, "continuity": 0.5, "limit": 1e-14},
        "copy": {"source": copy, "X": short(X).tolist(), "rotation": rotation.tolist(), "scale": 3, "numNeighbors": [1, 5, 20], "limit": 1e-12, "unrelated": short(unrelated).tolist(), "random": {"numNeighbors": 5, "value": 0.508, "limit": 0.04}},
        "definition": {"source": definition, "X": noisy.tolist(), "map": projected.tolist(), "numNeighbors": [3, 7], "value": [literal(noisy, projected, k) for k in (3, 7)], "continuity": [literal(projected, noisy, k) for k in (3, 7)], "limit": 1e-12},
        "scaled": {"source": scaled, "factors": [1, 10, 100, 1000, 0.1], "options": {"numNeighbors": 10, "standardize": True, "seed": 3, "maxIterations": 50}, "numNeighbors": 5, "limit": 1e-12},
        "errors": {"source": errors, "rows": "patworks:metrics:TrustworthinessRows", "neighbors": "patworks:metrics:TrustworthinessNeighbors", "unfitted": "patworks:metrics:TrustworthinessUnfitted"},
    }


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    maps, scores = Source(root, "NativeEmbeddingsTest.m"), Source(root, "TrustworthinessTest.m")
    out = {
        "note": "Cases of PATworks' tests, transcribed by tools/extract_maps_fixtures.py.",
        "embeddingData": embedding_data().tolist(),
        "tsne": tsne(maps),
        "umap": umap(maps),
        "trustworthiness": trustworthiness(scores),
    }
    target = pathlib.Path(__file__).resolve().parent.parent / "crates/patworks-core/tests/fixtures/maps_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()

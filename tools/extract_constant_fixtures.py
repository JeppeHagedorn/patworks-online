#!/usr/bin/env python3
"""Transcribe PATworks' tests of constant channels into one fixture.

    python3 -I tools/extract_constant_fixtures.py /path/to/patworks

Pinned to PATworks commit b882c28: the script stops when the checkout is at
another commit, and every case quotes MATLAB lines that must occur verbatim
in the test it comes from (their line numbers are recorded), so an upstream
change stops the script instead of leaving a stale fixture.

Sources in the PATworks repository (tests/):
  ConstantChannelScalingTest.m  a channel that repeats one value has a
                                computed SD of about eps times the value, not
                                0: every scaled model and scaler must leave it
                                alone (columnSD, LinearRegressor, SIMCA,
                                preparePLSBlocks, resamplePLS1, FoldGram, the
                                scalers, SpectralSpaceTransform)
  PLSModelTest.m                SIMPLS deflates predictors in small units

The data are the tests' own formulas, evaluated here. The expected numbers
are the closed forms the tests assert, evaluated in NumPy from the varying
channels alone; where a test compares with the same model fitted without the
constant channels, the fixture says only that ("sameAsWithout") and
tools/make_constant_reference.py gives independent numbers. Models the port
does not have (SVR, SVMDA, OneClassSVM) are left out.

Writes crates/patworks-core/tests/fixtures/constant_patworks.json, read by
crates/patworks-core/tests/constant_reference.rs and
tools/check_constant.mjs.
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


def training_data(t):
    return np.column_stack([np.sin(1.3 * t), np.cos(2.1 * t), np.sin(0.7 * t + 1)])


def colon(start, step, stop):
    """MATLAB's start:step:stop: the first half counted from the start, the rest from the end."""
    n = int(np.floor((stop - start) / step + 1e-10))
    last = start + n * step
    k = np.arange(n + 1)
    return np.where(k <= n // 2, start + k * step, last - (n - k) * step)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1]).resolve()
    head = subprocess.run(["git", "-C", str(root), "rev-parse", "--short=7", "HEAD"],
                          capture_output=True, text=True, check=True).stdout.strip()
    if head != COMMIT:
        sys.exit(f"PATworks checkout is at {head}, this script is pinned to {COMMIT}")
    c = Source(root, "ConstantChannelScalingTest.m")
    pls = Source(root, "PLSModelTest.m")

    t = np.arange(1.0, 25)
    X = training_data(t)
    y = X @ np.array([1, -2, 0.5]) + 0.2 * X[:, 0] ** 2
    Xnew = training_data(np.arange(1.0, 5) + 0.5)
    n, p = X.shape
    dead = np.concatenate([[0.1, 0.3, 0.7, 1.1, 3.3], colon(1000.1, 0.1, 1001.2)])
    wide = colon(37.3, 7.1, 1100)
    data = {
        "sources": [
            c.pin("trainingData", "t = (1:24).';", "X = [sin(1.3*t), cos(2.1*t), sin(0.7*t + 1)];",
                  "y = X*[1; -2; 0.5] + 0.2*X(:, 1).^2;", "s = (1:4).' + 0.5;",
                  "Xnew = [sin(1.3*s), cos(2.1*s), sin(0.7*s + 1)];"),
            c.pin("deadChannels", "dead = repmat([0.1, 0.3, 0.7, 1.1, 3.3, 1000.1:0.1:1001.2], n, 1);"),
            c.pin("leastSquaresModelsDoNotCountConstantChannels", "dead = repmat(37.3:7.1:1100, size(X, 1), 1);"),
        ],
        "X": X.tolist(), "y": y.tolist(), "Xnew": Xnew.tolist(), "dead": dead.tolist(), "wide": wide.tolist(),
    }

    ramp = np.arange(1.0, 8)
    column_sd = {
        "source": c.pin("columnSDSeparatesConstantFromVaryingColumns", "ramp = (1:n).';",
                        "ramp, 1e-12*ramp, 1 + 1e-9*ramp]);", "testCase.verifyEqual(sd(1:p), ones(1, p));",
                        "testCase.verifyEqual(sd(p + 1:end), sqrt(28/6)*[1 1e-12 1e-9], RelTol=1e-6);",
                        "testCase.verifyEqual(patworks.internal.columnSD([0.1 5]), [1 1]);"),
        "constant": dead.tolist() + [0.0],
        "varying": np.column_stack([ramp, 1e-12 * ramp, 1 + 1e-9 * ramp]).tolist(),
        "sd": (np.sqrt(28 / 6) * np.array([1, 1e-12, 1e-9])).tolist(), "relTol": 1e-6, "oneRow": [[0.1, 5.0]],
    }
    regression = {
        "source": c.pin("regressionIgnoresConstantChannels",
                        "testCase.verifyEqual(model.XScale(size(X, 2) + 1:end), ones(1, size(dead, 2)));",
                        "moved = dead(1:size(Xnew, 1), :) + 1e-9;", "reference.predict(Xnew), AbsTol=1e-6);"),
        "moved": 1e-9, "absTol": 1e-6, "expected": "sameAsWithout",
        "estimators": ["LSSVM", "KernelPLS", "LocallyWeightedPLS", "KNN", "PCR"],
    }
    beta = np.linalg.lstsq(np.column_stack([np.ones(n), X]), y, rcond=None)[0]
    least_squares = {
        "source": c.pin("leastSquaresModelsDoNotCountConstantChannels", "for autoscale = [false true]",
                        "testCase.verifyEqual(model.Rank, p);", "expected = [ones(size(X, 1), 1), X] \\ y;",
                        "testCase.verifyEqual(model.Coef(1:p), expected(2:end).', AbsTol=1e-10);",
                        "testCase.verifyEqual(model.Coef(p + 1:end), zeros(1, size(dead, 2)), AbsTol=1e-12);",
                        "Scale=autoscale), [X, dead], y).Rank, p);"),
        "channels": "wide", "rank": p, "coef": beta[1:].tolist(), "absTol": 1e-10, "deadAbsTol": 1e-12,
    }
    scalers = {
        "source": c.pin("preprocessingScalersKeepConstantChannels",
                        "scalers = {patworks.preprocessing.VastScaler(Scaling=\"sample-std\"), ...",
                        "patworks.preprocessing.VastScaler(Scaling=\"iqr\"), ...",
                        "patworks.preprocessing.VastScaler(Scaling=\"vast\"), ...",
                        "patworks.preprocessing.ParetoScaler(), ...",
                        "patworks.preprocessing.BlockScaler(VariableGroups=[ones(1, p), 2*ones(1, count)]), ...",
                        "patworks.preprocessing.FeatureModeScaler(Scaling=\"sample-std\")};",
                        "testCase.verifyEqual(reshape(fitted.Scale(p + 1:end), 1, []), ones(1, count), ...",
                        "groups = 1 + mod((1:n).', 2);",
                        "grouped = fit(patworks.preprocessing.GroupCenter(PooledScale=true), [X, dead.*groups], [], ...",
                        "testCase.verifyEqual(grouped.Scale(p + 1:end), ones(1, count));",
                        "[X, dead], [], Metadata=struct('XSource', [1.1*X, 1.7*dead]));",
                        "testCase.verifyEqual(transfer.TargetStd(p + 1:end), ones(1, count));",
                        "testCase.verifyEqual(transfer.SourceStd(p + 1:end), ones(1, count));"),
        "steps": [{"step": "VastScaler", "Scaling": "sample-std"}, {"step": "VastScaler", "Scaling": "iqr"},
                  {"step": "VastScaler", "Scaling": "vast"}, {"step": "ParetoScaler"},
                  {"step": "BlockScaler", "VariableGroups": [1] * p + [2] * len(dead)},
                  {"step": "FeatureModeScaler", "Scaling": "sample-std"}],
        "deadScale": 1,
    }
    Z = (X - X.mean(0)) / X.std(0, ddof=1)
    simca = {
        "sources": [
            c.pin("simcaKeepsComponentsForTheVaryingChannels", "[X, dead], ones(size(X, 1), 1));",
                  "expected = sort(eig(Z.'*Z / (size(X, 1) - 1)), 'descend');",
                  "testCase.verifyEqual(values(1:size(X, 2)), expected, AbsTol=1e-10);",
                  "testCase.verifyLessThan(max(values(size(X, 2) + 1:end)), 1e-20);",
                  "[~, after] = model.predict([X, dead + 1e-9]);",
                  "testCase.verifyEqual(after.ReducedQ, before.ReducedQ, AbsTol=1e-8);",
                  "testCase.verifyEqual(after.ReducedT2, before.ReducedT2, AbsTol=1e-8);"),
            c.pin("simcaClassOfIdenticalRowsHasRankZero", "X = repmat(0.1, 3, 4);",
                  "testCase.verifyEqual(model.NumComponentsFitted, 0);",
                  "testCase.verifyEqual(model.ClassModels{1}.TrainingQ, zeros(3, 1));"),
        ],
        "eigenvalues": np.sort(np.linalg.eigvalsh(Z.T @ Z / (n - 1)))[::-1].tolist(), "absTol": 1e-10, "restBelow": 1e-20,
        "moved": 1e-9, "movedAbsTol": 1e-8, "identicalRows": np.full((3, 4), 0.1).tolist(),
    }
    noise = 1e-17 * np.cos(np.outer(np.arange(1, n + 1), np.arange(1, 4)))
    partial = {
        "sources": [
            c.pin("plsKeepsUnitScaleForConstantColumns", "model = fit(patworks.regression.PLS(NumComponents=2, Scale=true, ...",
                  "Algorithm=algorithm), [X, dead], [y, dead(:, end-2:end)]);",
                  "testCase.verifyEqual(model.XStd(size(X, 2) + 1:end), ones(1, size(dead, 2)));",
                  "testCase.verifyEqual(model.YStd(2:4), ones(1, 3));",
                  "testCase.verifyEqual(model.MaxStableComponents, 2);", "[alone.predict(X), dead(:, end-2:end)], AbsTol=1e-9);"),
            c.pin("plsLeavesRoundingColumnsAlone", "noise = 1e-17*cos((1:size(X, 1)).'*(1:3));",
                  "testCase.verifyEqual(model.XStd(size(X, 2) + 1:end), ones(1, 3));", "reference.predict(Xnew), AbsTol=1e-10);"),
            c.pin("batchedPLSEnginesGiveConstantColumnsNoWeight", "train = {(1:2:n).', (2:2:n).'};",
                  "expected = [reference.Coef.'; zeros(size(dead, 2), 1)];",
                  "testCase.verifyEqual(out.Coef(:, f), expected, AbsTol=1e-10);"),
        ],
        "components": 2, "constantResponses": dead[-3:].tolist(), "absTol": 1e-9, "roundingColumns": noise.tolist(), "roundingAbsTol": 1e-10,
        "halves": [list(range(0, n, 2)), list(range(1, n, 2))], "halvesAbsTol": 1e-10,
    }
    t = np.arange(1.0, 21)
    Zs = np.column_stack([np.sin(t), np.cos(1.7 * t), np.sin(2.9 * t), np.cos(0.6 * t)])
    ys = Zs @ np.array([2, -1, 0.5, 1]) + 0.1 * np.sin(5 * t)
    design = np.column_stack([np.ones(20), Zs])
    simpls = {
        "source": pls.pin("simplsDeflatesPredictorsInSmallUnits", "t = (1:20).';",
                          "Z = [sin(t), cos(1.7*t), sin(2.9*t), cos(0.6*t)];", "y = Z*[2; -1; 0.5; 1] + 0.1*sin(5*t);",
                          "expected = design*(design\\y);", "for unit = [1, 1e-8]",
                          "Algorithm=\"simpls\", DType=\"single\"), unit*Z, y);"),
        # The test fits in single precision, where a unit of 1e-8 is enough to
        # stop the deflation. The port computes in double precision: there the
        # old rule fails below about 1e-16, its eps.
        "Z": Zs.tolist(), "y": ys.tolist(), "components": 4, "units": [1, 1e-8, 1e-15, 1e-17, 1e-20],
        "expected": (design @ np.linalg.lstsq(design, ys, rcond=None)[0]).tolist(),
    }
    out = {
        "_comment": f"Generated by tools/extract_constant_fixtures.py from PATworks {COMMIT}; do not edit.",
        "data": data, "columnSD": column_sd, "regression": regression, "leastSquares": least_squares,
        "scalers": scalers, "simca": simca, "pls": partial, "simpls": simpls,
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/constant_patworks.json"
    target.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Copy the cases of PATworks' tests of the regressors of the family
`regression` into one fixture.

    python3 -I tools/extract_regression_fixtures.py /path/to/patworks

PATworks has no table of numbers for these models: its tests state data by
formula, closed forms, properties and errors. This script transcribes them.
Every case quotes MATLAB lines that must occur verbatim in the test (their line
numbers are recorded), so an upstream change stops the script instead of
leaving a stale fixture. Expected values are computed here from the test's own
expressions with NumPy.

GaussianProcess (tests/GaussianProcessTest.m, tests/AuditModelFixesTest.m).
smoothData() of these tests draws from MATLAB's mrg32k3a, which cannot be
repeated: the cases that use it have the same formula with NumPy's draws, and
what the test states of them must hold for these too. Not transcribed: the
gradient by finite differences (regression_reference.json has it to 15 digits),
several responses (this port has one), the caller's random state (there is
none here) and saving to a MAT file.

ConsistencyRegressor and PairedBarlowRegressor (tests/Calibration016Test.m):
their tests, whole.

Writes crates/patworks-core/tests/fixtures/regression_patworks.json, read by
crates/patworks-core/tests/regression.rs and tools/check_regression.mjs.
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


def smooth(n):
    draw = np.random.RandomState(21)
    x = 2 * draw.random_sample((n, 2)) - 1
    return x, np.sin(2 * x[:, 0]) + 0.5 * x[:, 1] ** 2 + 0.05 * draw.standard_normal(n)


def gaussian_process(root):
    src = Source(root, "GaussianProcessTest.m")
    formula = src.pin("function [x, y] = smoothData(n)", "x = 2 * rand(stream, n, 2) - 1;", "y = sin(2 * x(:, 1)) + 0.5 * x(:, 2).^2 + 0.05 * randn(stream, n, 1);")
    line = np.linspace(0, 1, 8)[:, None]
    wave = np.sin(2 * np.pi * line[:, 0])
    x, y = smooth(15)
    ell, sf, sn, s = 0.4, 1.3, 0.2, y.std(ddof=1)
    away = lambda a, b: np.exp(-((a[:, None, :] - b[None, :, :]) ** 2).sum(2) / (2 * ell**2))
    full = s**2 * (sf**2 * away(x, x) + sn**2 * np.eye(len(y)))
    r = y - y.mean()
    query = np.array([[0.1, -0.3], [0.7, 0.2]])
    many, manyy = smooth(25)
    some, somey = smooth(20)
    t, v = np.arange(1.0, 21)[:, None], np.arange(1.0, 9)[None, :]
    spectra = np.sin(0.37 * t @ v / 8 + 0.2 * v) + 0.3 * np.cos(0.9 * t + 0.5 * v) + 0.05 * t / 20
    level = spectra @ np.linspace(1, -0.5, 8) + 0.02 * np.sin(2.3 * t[:, 0])
    xg = np.linspace(0, 1, 8)
    return {
        "interpolates": {
            "source": src.pin("interpolatesNoiseFreeDataWithTinyNoise", "x = linspace(0, 1, 8).';", "y = sin(2 * pi * x);", "Scale=false, LengthScale=0.3, SignalSD=1, NoiseSD=1e-5).fit(x, y);",
                              "testCase.verifyEqual(yp, y, AbsTol=1e-3);", "testCase.verifyLessThan(sd, 1e-2 * std(y), kernel);", "testCase.verifyGreaterThan(sdMid, max(sd), kernel);",
                              "testCase.verifyEqual(sdFar, std(y) * sqrt(1 + 1e-10), RelTol=1e-6);", "testCase.verifyEqual(ypFar, mean(y), AbsTol=1e-6);", "testCase.verifyLessThanOrEqual(sdLatent, sd + 1e-15);"),
            "X": line.tolist(), "y": wave.tolist(), "between": ((line[:-1] + line[1:]) / 2).tolist(), "far": [[50.0]],
            "options": {"optimize": False, "scale": False, "lengthScale": 0.3, "signalSD": 1, "noiseSD": 1e-5},
            "expect": {"tol": 1e-3, "sdBelow": 1e-2 * wave.std(ddof=1), "sdFar": wave.std(ddof=1) * np.sqrt(1 + 1e-10), "sdFarRel": 1e-6, "far": wave.mean(), "farTol": 1e-6},
        },
        "density": {
            "source": src.pin("logMarginalLikelihoodMatchesTheGaussianDensity", "ell = 0.4; sf = 1.3; sn = 0.2;", "covariance = s^2 * (sf^2 * exp(-distance / (2 * ell^2)) + sn^2 * eye(numel(y)));",
                              "expected = -0.5 * (r.' * (covariance \\ r)) - 0.5 * log(det(covariance)) - ...", "testCase.verifyEqual(model.LogMarginalLikelihood, expected, RelTol=1e-10);",
                              "testCase.verifyEqual(model.SignalSD, sf * s, RelTol=1e-14);", "query = [0.1 -0.3; 0.7 0.2];", "testCase.verifyEqual(model.predict(query), mu, AbsTol=1e-10);") | {"helper": formula},
            "X": x.tolist(), "y": y.tolist(), "new": query.tolist(),
            "options": {"optimize": False, "scale": False, "lengthScale": ell, "signalSD": sf, "noiseSD": sn},
            "expect": {"logMarginalLikelihood": -0.5 * r @ np.linalg.solve(full, r) - 0.5 * np.log(np.linalg.det(full)) - len(y) / 2 * np.log(2 * np.pi), "likelihoodRel": 1e-10,
                       "signalSD": sf * s, "noiseSD": sn * s, "sdRel": 1e-14, "predictions": (y.mean() + s**2 * sf**2 * away(query, x) @ np.linalg.solve(full, r)).tolist(), "predictionsTol": 1e-10},
        },
        "search": {
            "source": src.pin("optimisationImprovesTheLikelihoodAndIsSeeded", "[x, y] = smoothData(25);", "testCase.verifyGreaterThanOrEqual(tuned.LogMarginalLikelihood, fixed.LogMarginalLikelihood);",
                              "testCase.verifyEqual(again.LengthScale, tuned.LengthScale);", 'ard = patworks.regression.GaussianProcess(ARD=true, Kernel="matern52").fit(x, y);', "testCase.verifySize(ard.LengthScale, [1 2]);",
                              "testCase.verifyGreaterThan(ard.score(x, y), 0.9);", "testCase.verifyNumElements(tuned.Models{1}.Optimization, 3);", "testCase.verifyGreaterThanOrEqual(tuned.NoiseSD, 1e-4 * std(y) * (1 - 1e-12));") | {"helper": formula},
            "X": many.tolist(), "y": manyy.tolist(), "expect": {"searches": 3, "r2Above": 0.9, "noiseAtLeast": 1e-4 * manyy.std(ddof=1) * (1 - 1e-12)},
        },
        "interval": {
            "source": src.pin("predictIntervalUsesTheNormalQuantile", "[lo, hi, yp, info] = model.predictInterval(x(1:5, :) + 0.05, Coverage=0.9);", "testCase.verifyEqual(info.Quantile, 1.6448536269514722, RelTol=1e-12);",
                              "testCase.verifyEqual(hi - lo, 2 * 1.6448536269514722 * sd, RelTol=1e-12);") | {"helper": formula},
            "X": some.tolist(), "y": somey.tolist(), "new": (some[:5] + 0.05).tolist(), "coverage": 0.9, "expect": {"quantile": 1.6448536269514722, "rel": 1e-12},
        },
        "score": {
            "source": Source(root, "AuditModelFixesTest.m").pin("kernelModelsScoreARowOfResponses", "xg = linspace(0, 1, 8).';", "yg = sin(2*pi*xg) + 0.3*cos(7*xg);", "LengthScale=0.3, SignalSD=1, NoiseSD=0.2), xg, yg);",
                                                                "rSquared(yg, predict(gp, xg)), AbsTol=1e-10);"),
            "X": xg[:, None].tolist(), "y": (np.sin(2 * np.pi * xg) + 0.3 * np.cos(7 * xg)).tolist(),
            "options": {"optimize": False, "scale": False, "lengthScale": 0.3, "signalSD": 1, "noiseSD": 0.2}, "expect": {"tol": 1e-10},
        },
        "spectra": {
            "source": src.pin("spectralDataPipelineAndValueSemantics", "patworks.regression.GaussianProcess(ARD=true, NumRestarts=0)}).fit(d);", "testCase.verifyTrue(isfinite(pipe.score(d)));",
                              "FoldIDs=repmat((1:4).', 5, 1)", "testCase.verifyTrue(isfinite(cv.PooledScore));")
            | {"helper": src.pin("function d = spectra()", "X = sin(0.37 * t * v / p + 0.2 * v) + 0.3 * cos(0.9 * t + 0.5 * v) + 0.05 * t / n;", "y = X * linspace(1, -0.5, p).' + 0.02 * sin(2.3 * t);", "d = patworks.SpectralData(X, Axis=1100 + 25 * (0:p-1)"),
               "errors": src.pin("errorsHaveIdentifiers", "@() fitted.predict(d.X(:, 1:2)), 'patworks:estimator:FeatureMismatch'", "@() patworks.regression.GaussianProcess(NoiseSD=-1), ...", "@() patworks.regression.GaussianProcess(LengthScale=[1 2]), ...",
                                 "@() patworks.regression.GaussianProcess(ARD=true, LengthScale=[1 2]).fit(d), ...", "@() template.fit(d.X), 'patworks:estimator:MissingResponses'")},
            "axis": (1100 + 25 * np.arange(8.0)).tolist(), "X": spectra.tolist(), "y": level.tolist(),
        },
    }


def consistency(root):
    src = Source(root, "Calibration016Test.m")
    a = np.arange(1.0, 33)
    x = np.column_stack([np.sin(a), np.cos(2 * a), a % 5])
    y = x @ [2, -0.4, 1] + 0.1 * np.cos(a)
    y[1::2] = np.nan
    k = np.isfinite(y)
    z = x[k] - x[k].mean(0)
    ridge = np.linalg.solve(z.T @ z / k.sum() + 0.001 * np.eye(3), z.T @ (y[k] - y[k].mean()) / k.sum())
    shift = [0.3, -0.2, 0.5]
    return {
        "source": src.pin("function [x,y] = example()", "a=(1:32)'; x=[sin(a),cos(2*a),mod(a,5)]; y=x*[2;-.4;1]+.1*cos(a);"),
        "X": x.tolist(), "y": [None if np.isnan(v) else v for v in y],
        "supervised": {
            "source": src.pin("consistencyHasSupervisedLimitAndUsesUnlabelledPairs", "[x,y] = example(); y(2:2:end)=NaN;", "m = patworks.regression.ConsistencyRegressor(Regularization=.001,ConsistencyWeight=0);", "t.verifyEqual(m.Coefficients,expected,AbsTol=1e-8);",
                              "n=n.fitPaired(x,x.*[1 1 2],y);", "t.verifyLessThan(abs(n.Coefficients(3)),abs(expected(3)));", "t.verifyError(@()m.fitPaired(x,x,nan(size(y))),'patworks:regression:Labels');"),
            "options": {"regularization": 0.001, "consistencyWeight": 0}, "expect": {"coefficients": ridge.tolist(), "tol": 1e-8},
            "other": {"V": (x * [1, 1, 2]).tolist(), "options": {"regularization": 0.001, "consistencyWeight": 4}},
        },
        "teacher": {
            "source": src.pin("teacherOffsetAppliesToTheSecondViewOnly", "shift = [0.3 -0.2 0.5];", "Regularization=1e-3,ConsistencyWeight=2,TeacherUpdates=1);", "t.verifyEqual(m.Coefficients,[1.9870076667935122;-0.3575383807226577; ...", "0.9797138275741425],AbsTol=1e-10);",
                              "t.verifyEqual(m.ViewOffset,-1.1568660985950667,AbsTol=1e-10);", "t.verifyEqual(m.Intercept,mean(y(k)),AbsTol=1e-12);", "ConsistencyWeight=4,TeacherUpdates=50);", "t.verifyEqual(m.ViewOffset,-shift*m.Coefficients,AbsTol=1e-4);",
                              "t.verifyEqual(m.Coefficients,[2;-0.4;1],AbsTol=0.06);", "t.verifyEqual(m.predict(v)+m.ViewOffset,m.predict(x),AbsTol=1e-4);", "t.verifyEqual(paired.ViewOffset,0);"),
            "shift": shift, "V": (x + shift).tolist(), "options": {"method": "teacher", "regularization": 0.001, "consistencyWeight": 2, "teacherUpdates": 1},
            "expect": {"coefficients": [1.9870076667935122, -0.3575383807226577, 0.9797138275741425], "viewOffset": -1.1568660985950667, "tol": 1e-10, "intercept": y[k].mean(), "interceptTol": 1e-12},
            "settled": {"options": {"method": "teacher", "consistencyWeight": 4, "teacherUpdates": 50}, "tol": 1e-4, "coefficients": [2, -0.4, 1], "coefficientsTol": 0.06},
        },
        "synthetic": {
            "source": src.pin("teacherAndSyntheticPairsUseLocalRandomStream", 'm=patworks.regression.ConsistencyRegressor(Method="teacher",SyntheticCount=8, ...', "GANEpochs=5,TeacherUpdates=4);", "before=rng; m=m.fitPaired(x,x+.02*sin(x),y);", "t.verifyEqual(m.SyntheticCountUsed,8);",
                              "t.verifyTrue(all(m.PseudoLabelCounts<=nnz(isnan(y))+8));"),
            "V": (x + 0.02 * np.sin(x)).tolist(), "options": {"method": "teacher", "syntheticCount": 8, "ganEpochs": 5, "teacherUpdates": 4}, "expect": {"syntheticCountUsed": 8, "most": int((~k).sum()) + 8},
        },
    }


def paired_barlow(root):
    src = Source(root, "Calibration016Test.m")
    a = np.arange(1.0, 33)
    x = np.column_stack([np.sin(a), np.cos(2 * a), a % 5])
    y = x @ [2, -0.4, 1] + 0.1 * np.cos(a)
    y[1::2] = np.nan
    return {
        "source": src.pin("barlowUsesOnlyAvailableLabelsAndIsDeterministic", "[x,y] = example(); y(2:2:end)=NaN;", "m = patworks.regression.PairedBarlowRegressor(Dimension=2,Epochs=20);", "b=m.fitPaired(x,x+.05*sin(x),y);", "t.verifyEqual(a.predict(x),b.predict(x),AbsTol=1e-12);",
                          "t.verifyEqual(a.LabeledCount,nnz(isfinite(y)));", "t.verifyLessThanOrEqual(a.Loss(end),a.Loss(1)+1e-10);", "t.verifyEqual(a.predict(x),a.Intercept+(x-a.Center)*a.Coefficients,AbsTol=1e-9);", "t.verifyError(@()m.fitPaired(x,x(2:end,:),y),'patworks:regression:Pairs');"),
        "X": x.tolist(), "V": (x + 0.05 * np.sin(x)).tolist(), "y": [None if np.isnan(v) else v for v in y],
        "options": {"dimension": 2, "epochs": 20}, "expect": {"labeledCount": int(np.isfinite(y).sum()), "lossTol": 1e-10, "linearTol": 1e-9, "againTol": 1e-12},
    }


def main() -> None:
    root = pathlib.Path(sys.argv[1])
    commit = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    out = {
        "source": "https://github.com/JeppeHagedorn/patworks",
        "patworksCommit": commit,
        "note": "Transcribed from the MATLAB tests named in each case's source.",
        "gaussianProcess": gaussian_process(root),
        "consistency": consistency(root),
        "pairedBarlow": paired_barlow(root),
    }
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/regression_patworks.json"
    target.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {target.name}: PATworks {commit[:7]}")


if __name__ == "__main__":
    main()

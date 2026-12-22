#!/usr/bin/env python3
"""Copy the case of PATworks' AppPredictTest into one JSON fixture.

    python3 -I tools/extract_predict_fixtures.py /path/to/patworks

patworks.app.Predict fits nothing: its test compares the window with the
public API on one case (beerNew: beer, SNV + PLS with 4 components; the 20
test beers, one of them with a band the calibration never had, and one
spectrum extrapolated past the highest calibration sample), and asserts what
the checks must find. This script copies the constants of that case, the
expected flags and texts, the tolerances and the order of the views. Every
item pins its source: the MATLAB lines must occur verbatim in the test or in
Predict.m (their line numbers are recorded), so an upstream change stops the
script instead of leaving a stale fixture.

Writes crates/patworks-core/tests/fixtures/predict_patworks.json, read by
tools/check_monitor_page.mjs and tools/make_predict_reference.py.
"""
import json
import pathlib
import re
import subprocess
import sys


def pin(root, name, *snippets):
    lines = (root / name).read_text(encoding="utf-8").splitlines()
    found = []
    for snippet in snippets:
        hits = [k + 1 for k, line in enumerate(lines) if snippet in line]
        if not hits:
            sys.exit(f"{name}: line not found: {snippet}")
        found.append(hits[0])
    return {"file": name, "lines": found, "matlab": list(snippets)}


def numbers(text, pattern):
    m = re.search(pattern, text)
    if not m:
        sys.exit(f"pattern not found: {pattern}")
    return [float(v) for v in m.groups()]


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(sys.argv[1])
    test_file, app_file = "tests/AppPredictTest.m", "+patworks/+app/Predict.m"
    test = (root / test_file).read_text(encoding="utf-8")
    height, centre, width = numbers(test, r"bump = ([\d.]+) \* exp\(-\(\(cal\.Axis - ([\d.]+)\) / ([\d.]+)\) \.\^ 2\);")
    (factor,) = numbers(test, r"extrapolated = cal\.X\(high, :\) \+ ([\d.]+) \* \(cal\.X\(high, :\) - cal\.X\(low, :\)\);")
    out = {
        "_comment": "Transcribed by tools/extract_predict_fixtures.py from PATworks' AppPredictTest and Predict.m; see its docstring.",
        "case": {
            "source": pin(root, test_file, "patworks.regression.PLS(NumComponents=4)}), cal);", "bump = 0.3 * exp(-((cal.Axis - 1200) / 15) .^ 2);",
                          "perturbed = test.X(1, :) + bump;", "extrapolated = cal.X(high, :) + 1.5 * (cal.X(high, :) - cal.X(low, :));",
                          'ids = [string(test.SampleID); "perturbed"; "extrapolated"];', "reference = [test.Y(:, 1); NaN; NaN];"),
            "components": 4, "band": {"height": height, "centre": centre, "width": width}, "extrapolation": factor,
            "ids": ["perturbed", "extrapolated"],
        },
        "expected": {
            "source": pin(root, test_file, "testCase.verifyTrue(r.Flags.Q(perturbed));", 'testCase.verifySubstring(p.Reason(perturbed), "Q ");',
                          "testCase.verifyTrue(r.Flags.Range(extrapolated));", "testCase.verifyGreaterThan(p.Predicted(extrapolated), max(cal.Y));",
                          'testCase.verifySubstring(p.Reason(extrapolated), "outside the calibration range");',
                          "testCase.verifyEqual(p.Flagged, r.Flags.T2 | r.Flags.Q | r.Flags.Range | r.Flags.Chart);",
                          'testCase.verifyEqual(p.Reason == "", ~p.Flagged);', "testCase.verifyEqual(r.Limits.YRange, [min(cal.Y) max(cal.Y)]);",
                          "testCase.verifyEqual(app.Views.Influence.NumPoints, cal.NumSamples + n);"),
            "qFlag": "perturbed", "qReason": "Q ", "rangeFlag": "extrapolated", "rangeReason": "outside the calibration range",
        },
        "tolerances": {
            "source": pin(root, test_file, "testCase.verifyEqual(p.Predicted, predict(fitted, newData), AbsTol=1e-12);",
                          "testCase.verifyEqual(p.T2, T.T2(cal.NumSamples + 1:end), RelTol=1e-10);", "testCase.verifyEqual(r.Limits.T2, L.T2PredictionLimit, RelTol=1e-12);",
                          "testCase.verifyEqual(r.Statistics.RMSE, summary.Summary.RMSE, RelTol=1e-12);", "testCase.verifyEqual(r.Statistics.RPD, rpdp, RelTol=1e-10);"),
            "predicted": 1e-12, "t2q": 1e-10, "limits": 1e-12, "statistics": 1e-12, "rpd": 1e-10,
        },
        "chart": {
            "source": pin(root, test_file, "chart = fit(patworks.monitoring.ResidualControlChart(), cv.OutOfFoldPredictions(:, 1) - cal.Y(:, 1), Target=0);",
                          "times = datetime(2026, 12, 1) + hours(newData.NumSamples:-1:1).';",
                          "chart = fit(patworks.monitoring.ResidualControlChart(), predict(fitted, cal) - cal.Y, Target=0);",
                          "expected = update(chart, flipud(predict(fitted, newData) - reference));", "testCase.verifyEqual(r.Flags.Chart, flipud(expected.EWMAAlarm));"),
            "timesFrom": "2026-12-01", "hours": "numSamples:-1:1", "folds": 5,
        },
        "rules": {
            "source": pin(root, app_file, "outside = predicted < yRange(1) | predicted > yRange(2);", "limitT2 = modelLimits.T2PredictionLimit;", "limitQ = modelLimits.QCritical;",
                          "t2Flag = t2 > limitT2;", "qFlag = q > limitQ;", "obj.OrderX = hours(values - min(values));", 'obj.OrderLabel = "Time (h from the first sample)";',
                          "if nnz(known) >= 2", 'name = "Time";', "rows = find(computed.Flags.Flagged);", "next = rows(find(rows > obj.Highlighted, 1));", "next = rows(1);"),
        },
    }
    out["patworksCommit"] = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip() or None
    target = pathlib.Path(__file__).resolve().parents[1] / "crates/patworks-core/tests/fixtures/predict_patworks.json"
    target.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

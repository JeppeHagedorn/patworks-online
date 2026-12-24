# Monitoring

## movingBlockSD

- Title: Moving-block SD: blend end point
- Stage: predict
- Purpose: Finds when the spectra of a blend stop changing.
- Also called: mbsd blending homogeneity uniformity mixing end point
- Needs: order of time
- On the page: monitor.html#blend-card

## alignMeasurements

- Title: Match scans to lab times
- Stage: predict
- Purpose: Pairs process scans with samples taken at other times.
- Also called: synchronise synchronize time stamp join lag reference
- Needs: order of time

## BatchMonitor

- Title: Batch trajectory monitor
- Stage: predict
- Purpose: Follows a new batch against the good ones.
- Also called: mspc golden batch trajectory evolution process
- Needs: batches, order of time
- On the page: monitor.html#batch-card

## kalmanFilter

- Title: Kalman filter
- Stage: predict
- Purpose: Smooths a process signal and tells how sure it is.
- Also called: noise smoothing tracking real time state
- Needs: order of time

## kalmanModel

- Title: Ready models for the Kalman filter
- Stage: predict
- Purpose: Gives the matrices for a level or a level with a trend.
- Also called: random walk constant velocity
- Needs: nothing

## replayReferenceRun

- Title: Replay a run with lab updates
- Stage: predict
- Purpose: Replays a process run in which the lab results update the calibration.
- Also called: online recalibration adaptive bioprocess fermentation
- Needs: order of time

## ResidualControlChart

- Title: Control chart of residuals
- Stage: predict
- Purpose: Finds slow drift between the model and the laboratory, sooner than the single errors show it.
- Use it when: You compare the model with laboratory values now and then during routine use.
- Not when: The rows are not in the order of time. The chart reads them in the order of the file.
- Also called: spc, drift, alarm, maintenance, ewma, cusum, shewhart
- Needs: response, order of time
- On the page: monitor.html#chart-card
- Model: crossValidate
- Compare with: correctBias, kernelTwoSampleTest
- Evidence: monitoring_patworks.json#controlChart

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| lambda | Weight of the newest residual; small finds slow drift | | 0.2 |
| limitMultiplier | Width of the EWMA limits | SD | 3 |
| allowance | Drift per check that the CUSUM forgives | SD | 0.5 |
| decisionInterval | CUSUM value that gives the alarm | SD | 5 |

<!-- expect: first alarm: (none|check \d+) -->
```js
// Cross-validated residuals in the order of the file: the first half sets the limits, the second half is charted.
const cv = await pw.crossValidate(template, cal, folds);
const residuals = Array.from(cv.predictions.values, (v, i) => v - cal.y[i]);
const half = Math.floor(residuals.length / 2);
const run = pw.residualControlChart({ lambda: 0.2 }).fit(residuals.slice(0, half)).update(residuals.slice(half));
const alarm = run.ewmaAlarm.findIndex((_, k) => run.ewmaAlarm[k][0] || run.cusumAlarm[k][0]);
print(`first alarm: ${alarm < 0 ? "none" : `check ${alarm + 1}`} of ${residuals.length - half} checks`);
const column = (rows) => rows.map((r) => r[0]);
plot.line({ x: residuals.slice(half).map((_, k) => k + 1), ys: [column(run.ewma), column(run.lowerLimit), column(run.upperLimit)], names: ["EWMA", "lower limit", "upper limit"], xLabel: "check", title: "EWMA of the residuals" });
```

## variogram

- Title: Variogram
- Stage: predict
- Purpose: Shows how far apart two scans must be to be independent.
- Also called: sampling interval time correlation cyclic period gy
- Needs: order of time

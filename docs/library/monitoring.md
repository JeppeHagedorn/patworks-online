# Monitoring

## movingBlockSD

- Title: Moving-block SD: blend end point
- Stage: predict
- Purpose: Finds when the spectra of a blend stop changing.
- Use it when: Scans of a blender, or of anything that should settle, come in the order of time. The value is the SD within the last few scans, averaged over the wavelengths; it falls, and stays low, when the scans look alike. It needs no calibration and no reference values. Take the threshold beforehand from uniform blends that kept moving past the probe, with the same preprocessing, block and statistic. A sample that stands still shows only the noise of the instrument, and a moving blend hardly gets that low.
- Not when: You want to know whether the content is right. Powder that sticks to the window or stands still in front of it gives the lowest value of all; check with a calibration or with samples. A slow drift stays hidden, because a block sees only its own few scans. A band of a few wavelengths is lost in the mean: narrow the range, or follow the largest SD. No step may learn from the whole run, as MSC does. The threshold on the page belongs to its example.
- Also called: mbsd, blending, homogeneity, uniformity, mixing, end point, process monitoring, blend monitoring
- Needs: order of time
- On the page: monitor.html#blend-card
- Compare with: variogram, BatchMonitor, SNV
- Evidence: check_wasm.mjs[const a14 = await pw.movingBlockSD] the end point of five scans worked out by hand, a restart after a gap, a value equal to the threshold, and the same scans one at a time

## alignMeasurements

- Title: Match scans to lab times
- Stage: predict
- Purpose: Finds the scans that belong to each sample, and tells when its result was known.
- Use it when: Samples are taken from a process that is scanned all the time, and each must get its spectrum: for a calibration, or to compare predictions with the laboratory. Each sample gets the scans of its own run in a window around its time, less the time the material needs from the probe to the valve (lag). values gives their mean for each sample. causal lists which results were already known at any moment, so that an update in hindsight uses no later one.
- Not when: You do not know the lag. It does not look for it, and with a wrong one each sample gets the spectrum of other material without a warning. A lag chosen because it fits best makes the error on those samples too good; choose it on other runs. A window longer than the content stays the same mixes different contents. A sample with too few scans still gets a mean: use only those that are adequate. Clocks that differ do not show.
- Also called: synchronise, synchronize, time stamp, join, lag, reference delay, grab sample
- Needs: order of time
- Compare with: replayReferenceRun, movingBlockSD, kalmanFilter
- Evidence: monitoring_patworks.json#alignment.impulse; monitoring_patworks.json#alignment.causal; monitoring_reference.json#alignment

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| lag | Time from the probe to the place of sampling; negative when the probe comes after it | time | 0 | length of the pipe divided by the speed |
| timeUnit | Unit of lag and window when the times are dates; plain numbers are taken as they are | | "seconds" | leave out for numbers |
| aggregation | "mean" counts each scan alike; "overlap" by how much of it lies in the window, and needs exposureStart and exposureEnd of each scan | | "mean" | "mean" |
| minScans | A sample with fewer scans is not adequate | scans | 1 | 3 |
| minCoverage | Share of the window that the scans must cover; above 0 it needs their exposureStart and exposureEnd | | 0 | leave out |
| causal | true tells after which moment each result can be used (usableFrom); the samples then need availableTime | | false | true before a model is updated in hindsight |
| predictionTimes (only with causal: true) | Moments, as rows of runId and time, for which the known results are listed; left out, every scan | | none | leave out |
| values | One row for each scan, spectra or predictions; the mean for each sample comes back in averaged | | none | the predictions |

<!-- expect: lag 0, window 5: 7 of 10 samples adequate; scans and laboratory differ by 0\.6\d -->
<!-- expect: lag 10, window 5: 7 of 10 samples adequate; scans and laboratory differ by 0\.0\d -->
<!-- expect: at minute 100: 2 results known, 1 still in the laboratory -->
```js
// A made-up run: a scan every minute for 4 hours, none from minute 90 to 117, and samples from a valve that the material reaches 10 minutes after the probe.
const cycle = (minute) => 10 + 2 * Math.sin(minute / 20); // the content at the probe
const minutes = Array.from({ length: 240 }, (_, k) => k).filter((minute) => minute < 90 || minute > 117);
const scans = minutes.map((minute) => ({ runId: "run 1", scanId: `scan ${minute}`, scanTime: minute }));
const values = minutes.map((minute) => [cycle(minute) + (minute % 2 ? 0.3 : -0.3)]); // the predictions: 0.3 too high, 0.3 too low, in turn
const samples = [25, 50, 75, 100, 115, 150, 175, 200, 225, 249].map((minute, k) => ({ runId: "run 1", sampleId: `sample ${k + 1}`, sampleTime: minute, availableTime: minute + 40, value: cycle(minute - 10) }));
for (const [lag, window] of [[0, 5], [10, 5], [10, 40]]) {
  const { matched, averaged } = await pw.alignMeasurements(scans, samples, window, { lag, values, minScans: 3 });
  const off = matched.flatMap(({ adequate, value }, i) => (adequate ? [averaged.X[i] - value] : []));
  print(`lag ${lag}, window ${window}: ${off.length} of 10 samples adequate; scans and laboratory differ by ${Math.sqrt(off.reduce((sum, v) => sum + v * v, 0) / off.length).toFixed(2)}`);
}
const { matched, availability } = await pw.alignMeasurements(scans, samples, 5, { lag: 10, minScans: 3, causal: true, predictionTimes: [{ runId: "run 1", time: 100 }] });
print(`at minute 100: ${availability[0].numAvailable} results known, ${availability[0].numPending} still in the laboratory`);
table(matched.map((row) => {
  const { sampleId: sample, sampleTime: taken, windowStart: from, windowEnd: to, numScans, status, reason, usableFrom } = row;
  return { sample, taken, from, to, scans: numScans, status, reason, "usable after": Number.isNaN(usableFrom) ? "never" : usableFrom };
}));
```

## BatchMonitor

- Title: Batch monitor: is it still the same?
- Stage: predict
- Purpose: Compares a new set of spectra with those of the calibration, or of good batches.
- Use it when: A new batch, delivery or month of spectra has no reference values, and you ask whether the calibration covers it. It learns from the old spectra only. For each new spectrum, Q rises with something never seen, T² with more of what is known. For each wavelength it gives how far the mean moved, in SDs, and the PSI, which compares the whole distribution.
- Not when: You ask whether the predictions are right: only the laboratory tells. The limits come from leaving out one spectrum or a few, not one batch: with many scans of few batches, good new ones exceed them far too often. Those by "resubstitution" are tighter still. A 99 % limit needs about 100 old spectra. PSI is above 0.2 for nearly every good batch of a few dozen spectra: set its flag from such batches. It knows no order of time; for the course of finished batches see MultiwayPCA.
- Also called: mspc, golden batch, process, psi, population stability, drift, shift, new spectra, process monitoring, batch monitoring, statistical process control, control limits, instrument drift, sensor drift
- Needs: nothing
- On the page: monitor.html#batch-card
- Compare with: MultiwayPCA, kernelTwoSampleTest, HotellingT2, QResiduals
- Evidence: monitoring_patworks.json#batchMonitor.leaveOneOut; monitoring_patworks.json#batchMonitor.future; monitoring_reference.json#batchTrajectories

## kalmanFilter

- Title: Kalman filter
- Stage: predict
- Purpose: Follows a level through noise and gaps, value by value, and states how sure it is.
- Use it when: Predictions or sensor readings come one after the other and scatter more than the process moves. Each estimate uses only the values so far, so it can run live (kalmanStream takes one at a time); it goes on through gaps, with a growing SD. Several sources can feed one level, such as scans and laboratory: one row of H for each, NaN where there is no value.
- Not when: You cannot say how fast the process moves (Q) and how values scatter (R). Too small a Q lags behind every change and states too small an SD. Tune on earlier runs, until the innovations over their stated SD have a mean square near 1. R is the variance from scan to scan, not RMSEP²: a calibration error that is the same in every scan stays, unknown to the SD. One wild value pulls the level along. A late result must go in at its sampling time.
- Also called: noise, smoothing, tracking, real time, state estimation, soft sensor, sensor fusion
- Needs: order of time
- Compare with: kalmanModel, ResidualControlChart, MeanFilter
- Evidence: monitoring_patworks.json#kalman.reference; monitoring_patworks.json#kalman.irregular; monitoring_reference.json#kalman

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| F | How the state goes from one row to the next; with times, a function of the time between them. Left out with model | | none | 1 for a level |
| H | What each source sees of the state, one row for each source | | must be given | 1 for a level |
| Q | Variance the state gains from one row to the next; with times, a function of the time between them. Left out with model | state² | none | (change you expect in n rows)² / n |
| R | Variance of a single value, from values taken while nothing changes; a matrix for several sources | value² | must be given | from repeated scans |
| x0 | The state before the first row | state | must be given | the first value, or a guess |
| P0 | Variance of x0; large when you hardly know it | state² | must be given | (how far off x0 may be)² |
| model | F and Q made by kalmanModel, for times that are not even | | none | leave out for even steps |
| times | When each value was taken: numbers or dates. It needs initialTime, and model or functions F and Q | s, or yours | none | leave out for even steps |
| initialTime | The time of x0, before the first of times | s, or yours | none | leave out for even steps |
| tolerance | How far Q, R and P0 may be from symmetric | | 1e-10 | leave out |

<!-- expect: Q 0\.0001: error \d\.\d\d while nothing changes, stated \d\.\d\d; \d+ values to follow the step; innovations² x \d\.\d\d -->
<!-- expect: Q 0\.01: error \d\.\d\d while nothing changes, stated \d\.\d\d; \d values to follow the step; innovations² x \d\.\d\d -->
<!-- expect: every value 0\.5 too high: error 0\.\d\d, stated \d\.\d\d -->
```js
// A made-up run, one prediction a minute: the content goes from 10 to 12 at minute 61, and there is no scan from minute 91 to 100.
let state = 7;
const noise = () => Array.from({ length: 12 }, () => (state = (state * 48271) % 2147483647) / 2147483647).reduce((a, b) => a + b, -6);
const minutes = Array.from({ length: 160 }, (_, k) => k + 1);
const content = minutes.map((minute) => (minute > 60 ? 12 : 10));
const sd = 0.3; // the scatter of a single prediction
const predicted = minutes.map((minute, k) => (minute > 90 && minute <= 100 ? NaN : content[k] + sd * noise()));
const rms = (list) => Math.sqrt(list.reduce((sum, v) => sum + v * v, 0) / list.length);
const follow = async (values, Q) => {
  const run = await pw.kalmanFilter(values, { F: 1, H: 1, Q, R: sd ** 2, x0: 10, P0: 1 });
  const level = run.state.map(([v]) => v);
  const stated = run.covariance.map(([[v]]) => Math.sqrt(v));
  const innovations = run.innovation.flatMap(([v], k) => (run.updated[k] ? [v / Math.sqrt(run.innovationCovariance[k][0][0])] : []));
  return { level, stated, innovations, quiet: rms(level.slice(20, 60).map((v) => v - 10)).toFixed(2) };
};
const lines = [];
for (const Q of [0.0001, 0.01, 1]) {
  const { level, stated, innovations, quiet } = await follow(predicted, Q);
  const values = 1 + level.slice(60).findIndex((v) => v > 11.8);
  print(`Q ${Q}: error ${quiet} while nothing changes, stated ${stated[59].toFixed(2)}; ${values} values to follow the step; innovations² x ${(rms(innovations) ** 2).toFixed(2)}`);
  if (Q === 0.01) print(`  the SD it states: ${stated[89].toFixed(2)} before the gap, ${stated[99].toFixed(2)} at its end`);
  lines.push(level);
}
const high = await follow(predicted.map((v) => v + 0.5), 0.01); // an error of the calibration, the same in every scan
print(`every value 0.5 too high: error ${high.quiet}, stated ${high.stated[59].toFixed(2)}`);
plot.line({ x: minutes, ys: [content, ...lines], names: ["true", "Q 0.0001", "Q 0.01", "Q 1"], xLabel: "minute", yLabel: "content", title: "A step, seen through three filters" });
```

## kalmanModel

- Title: Ready models for the Kalman filter
- Stage: predict
- Purpose: Gives the Kalman filter a drifting level, or a level with a trend, for times that are not even.
- Use it when: The values come at uneven times, as laboratory results do. "randomWalk" is a level that wanders: q is the variance it gains in one unit of time. Start with (the change you expect in a time T)² / T. "constantVelocity" adds a rate: q is the variance that the rate gains in one unit of time, and H is [[1, 0]]. The unit is that of your times, and seconds for dates.
- Not when: The steps are even: a number for F and one for Q do. "constantVelocity" goes on along its last rate through a gap: when the rise ends unseen, its forecast is far off, and further than it states; "randomWalk" stays where it was. Neither knows where a process will settle. For that write F and Q as functions of the time between two values, and give them to the filter in place of model.
- Also called: random walk, constant velocity, trend, irregular, uneven times
- Needs: order of time
- Compare with: kalmanFilter
- Evidence: monitoring_patworks.json#kalman.irregular; monitoring_reference.json#kalman.constantVelocity; monitoring_reference.json#kalman.randomWalk

<!-- expect: randomWalk: at hour 12 \d+\.\d \(true 17\); forecast for hour 21 \d+\.\d \+- \d+\.\d \(true 21\) -->
<!-- expect: constantVelocity: at hour 12 \d+\.\d \(true 17\); forecast for hour 21 \d+\.\d \+- \d+\.\d \(true 21\) -->
```js
// Laboratory results of a made-up fermentation at uneven times, in hours. The content rises by 1 an hour and stops at hour 16, in a gap of 9 hours.
let state = 7;
const noise = () => Array.from({ length: 12 }, () => (state = (state * 48271) % 2147483647) / 2147483647).reduce((a, b) => a + b, -6);
const times = [1, 1.5, 2, 3, 4, 4.5, 5, 6, 7, 8, 9, 9.5, 10, 11, 12, 21, 22, 23, 25, 26];
const truth = times.map((hour) => 5 + Math.min(hour, 16));
const measured = truth.map((v) => v + 0.2 * noise());
const cases = [
  ["randomWalk", 1 ** 2 / 1, { H: 1, x0: 5, P0: 1 }], // the level changes by about 1 in 1 hour
  ["constantVelocity", 0.1 ** 2 / 1, { H: [[1, 0]], x0: [5, 0], P0: [[1, 0], [0, 1]] }], // the rate changes by about 0.1 in 1 hour
];
const ys = [];
for (const [name, q, start] of cases) {
  const run = await pw.kalmanFilter(measured, { ...start, R: 0.2 ** 2, model: pw.kalmanModel(name, q), times, initialTime: 0 });
  const [before, after] = [times.indexOf(12), times.indexOf(21)];
  const forecast = `${run.priorState[after][0].toFixed(1)} +- ${(2 * Math.sqrt(run.priorCovariance[after][0][0])).toFixed(1)}`; // 2 SD
  print(`${name}: at hour 12 ${run.state[before][0].toFixed(1)} (true ${truth[before]}); forecast for hour 21 ${forecast} (true ${truth[after]}); with the result of hour 21 ${run.state[after][0].toFixed(1)}`);
  ys.push(run.priorState.map(([v]) => v));
}
plot.line({ x: times, ys: [truth, ...ys], names: ["true", "randomWalk", "constantVelocity"], xLabel: "hour", yLabel: "content", title: "What each model foretells before the next result" });
```

## replayReferenceRun

- Title: Replay a run with lab updates
- Stage: predict
- Purpose: Shows what a run could have predicted at each moment, when laboratory results update the calibration as they arrive.
- Use it when: A finished run was scanned against its own first scan, you have the pure spectra (library), and you ask what live monitoring would have told. Each scan becomes the change in absorbance since the reference scan; least squares gives the amounts; a line turns them into contents. The line learns from laboratory values of this same run: samples with the role "calibration" fit it again, each only after its availableTime. So judge by samples with the role "evaluation", which never touch it.
- Not when: You want to replay your own PLS model: it knows only library spectra and a line. The spectra must be intensities; absorbances give wrong contents without a warning. What the library lacks goes into the amounts, and no Q tells you. The first new line replaces yours altogether: when its few samples are alike in content, it follows their errors and can do great harm. An error of the reference scan shifts every prediction until the line is new. One run says little about the next.
- Also called: online, recalibration, adaptive, bioprocess, fermentation, hindsight, audit
- Needs: order of time, pure spectra
- Compare with: alignMeasurements, CLS, correctBias
- Evidence: adaptation_patworks.json#referenceRun[fixedReferenceAndAssaysAreTraceable]; adaptation_patworks.json#referenceRun[futureValuesCannotChangeEarlierOutputs]; adaptation_reference.json#referenceRun

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| referenceScanId | The scan that all later ones are compared with; left out, the first | | none | a scan just after the start, when the run is steady |
| minAssays | Results needed before the line is fitted again | results | 4 | 4, or more while the content hardly changes |
| predictionWindow | Above 1, once the line is new, each prediction is smoothed: the end of a straight line through this many of the last ones. An odd number | scans | 1 | 1 |
| libraryVariables | Which channel of the scans each channel of the library is, counted from 0; left out, all | | none | leave out for equal axes |
| scanAxis | Axis of the scans, compared with that of the library; give both or neither | axis units | none | Array.from(cal.axis) for your own scans |
| libraryAxis | Axis of the library | axis units | none | the axis of your library |
| spectralMethod | "centered-gradient" takes the derivative along the axis of scans and library, against a baseline that moves | | "direct" | "direct" |
| spectralWindow | Smoothing of that derivative; only 1, none, is available here | channels | 1 | leave out |

<!-- expect: your line only: error of the 6 judging samples \d+\.\d\d -->
<!-- expect: results after 6 hours: error of the 6 judging samples \d+\.\d\d -->
<!-- expect: as if known at once: error of the 6 judging samples \d+\.\d\d -->
```js
// A made-up fermentation: a scan every half hour for 40 hours, as intensities, and a library with the spectra of the product and of the biomass.
let state = 7;
const noise = () => Array.from({ length: 12 }, () => (state = (state * 48271) % 2147483647) / 2147483647).reduce((a, b) => a + b, -6);
const band = (middle, width) => Array.from({ length: 30 }, (_, j) => 0.05 * Math.exp(-(((j - middle) / width) ** 2)));
const library = [band(10, 3), band(20, 8)]; // the absorbance of 1 g/l
const hours = Array.from({ length: 81 }, (_, k) => k / 2);
const product = (hour) => 20 / (1 + Math.exp((20 - hour) / 5)); // g/l
// In this run the product absorbs 20 % more than the library says.
const absorbance = (hour) => library[0].map((v, j) => 1.2 * product(hour) * v + 0.2 * hour * library[1][j] + 0.002 * noise());
const intensity = hours.map((hour) => absorbance(hour).map((a) => 1000 * 10 ** -a)); // for spectra in absorbance: 10 ** -a
const scans = hours.map((hour, k) => ({ scanId: `scan ${k}`, scanTime: hour }));
const initial = [{ analyte: "product", component: 0, slope: 1, intercept: product(0) }];
// A sample every 3 hours; every second one only judges.
const assays = Array.from({ length: 13 }, (_, k) => 3 * (k + 1)).map((hour, k) => ({ assayId: `sample ${k + 1}`, analyte: "product", sampleTime: hour, value: product(hour) + 0.2 * noise(), role: k % 2 ? "evaluation" : "calibration" }));
const ys = [];
for (const [name, delay] of [["your line only", null], ["results after 6 hours", 6], ["as if known at once", 0]]) {
  const list = assays.map((row) => ({ ...row, availableTime: delay === null ? null : row.sampleTime + delay }));
  const run = await pw.replayReferenceRun(intensity, scans, library, initial, list, {});
  const off = run.assays.filter(({ role }) => role === "evaluation").map(({ matchedScanRow, value }) => run.predictions[matchedScanRow].prediction - value);
  const lines = run.calibrations.map(({ firstScanTime, slope }) => `${slope.toFixed(2)} from hour ${firstScanTime}`).join(", ");
  print(`${name}: error of the ${off.length} judging samples ${Math.sqrt(off.reduce((sum, v) => sum + v * v, 0) / off.length).toFixed(2)}; slope ${lines}`);
  ys.push(run.predictions.map(({ prediction }) => prediction));
}
plot.line({ x: hours, ys: [hours.map(product), ...ys.slice(0, 2)], names: ["true", "your line only", "results after 6 hours"], xLabel: "hour", yLabel: "product, g/l", title: "The run as it could have been seen" });
```

## ResidualControlChart

- Title: Control chart of residuals
- Stage: predict
- Purpose: Finds slow drift between the model and the laboratory, sooner than the single errors show it.
- Use it when: You compare the model with laboratory values now and then during routine use. The chart learns the usual mean and SD of the errors (prediction minus reference) from a first period in which the model was known to be good. EWMA and CUSUM then add up small errors in one direction. The page takes 0 as the mean and the SD of the cross-validated residuals of the calibration; where routine errors are larger than these, it alarms too often.
- Not when: The rows are not in the order of time: the chart reads them in the order of the file. A bias that was already there in the first period counts as normal, unless the mean is taken as 0, in a script by fit(residuals, { target: 0 }). Fewer than about 50 errors give limits with too many false alarms, and so do errors that resemble the one before. An alarm does not say what changed: the model, the instrument, the samples or the laboratory. Measure again before you correct.
- Also called: spc, drift, alarm, maintenance, ewma, cusum, shewhart, control limits, process monitoring, statistical process control, warning limits, instrument drift, sensor drift, residuals over time
- Needs: response, order of time
- On the page: monitor.html#chart-card
- Model: crossValidate
- Compare with: correctBias, kernelTwoSampleTest, trajectory, plotResidualControlChart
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
- Purpose: Tells noise, cycles and trends in a process apart, and how often to sample it.
- Use it when: You have one value at even steps, such as a prediction for each scan or an assay for each sample. For each distance the variogram is half the mean squared difference of two values that far apart. Carried back to distance zero it is the nugget: measurement, preparation, unevenness on a small scale. systematic is the squared error of samples taken at that interval. With reference values in the order they were taken it shows whether neighbours are alike; folds that separate neighbours then give too low an error.
- Not when: You have fewer than about 60 values, or uneven steps: it counts steps, not time. Distances near half the series rest on few pairs. At the length of a cycle the variogram is low, because such values are alike; but there a sample always meets the same phase, and its error is as large as without a plan. So choose the interval by systematic, and below half the cycle. The range has no meaning with a cycle or a trend. An error that all values share does not show.
- Also called: sampling interval, time, correlation, cyclic, period, gy, theory of sampling, nugget, sill, range, autocorrelation, esbensen
- Needs: response, order of time
- Compare with: movingBlockSD, assessSpectralPrecision, kalmanFilter
- Evidence: adaptation_patworks.json#variogram[errorVariancesMatchNumericalIntegration]; adaptation_reference.json#variogram

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| maxLag | Longest distance; left out, half of the series | steps | none | leave out |
| relative | true gives squared shares of the mean, false squared units of the values | | true | true; false when the mean is near zero, as for scores |
| mass | Mass or flow behind each value | | none | leave out when it is even |
| nuggetLags | First distances whose straight line leads to the nugget | steps | 5 | 5; 2 when the variogram bends at once |
| spacing | Length of a step, for distance and range | time | 1 | your interval |
| numIncrements | Portions mixed into one sample; the sampling errors are divided by it | portions | 1 | 1 |

<!-- expect: values vary by \d\.\d % of the mean; noise alone is 2 %, the nugget says \d\.\d %, with 2 distances \d\.\d % -->
<!-- expect: values 24 minutes apart are most alike -->
<!-- expect: a sample every 24 minutes: error \d\.\d % -->
<!-- expect: your file: neighbours differ by \d+ % of what any two samples differ by -->
```js
// A made-up process, one value a minute for 8 hours: a cycle of 24 minutes, and noise that every value has for itself.
let state = 7;
const noise = () => Array.from({ length: 12 }, () => (state = (state * 48271) % 2147483647) / 2147483647).reduce((a, b) => a + b, -6);
const series = Array.from({ length: 480 }, (_, minute) => 10 + 0.5 * Math.sin((2 * Math.PI * minute) / 24) + 0.2 * noise());
const seen = await pw.variogram(series);
const near = await pw.variogram(series, { nuggetLags: 2 });
const percent = (variance) => `${(100 * Math.sqrt(variance)).toFixed(1)} %`;
print(`values vary by ${percent(seen.sill)} of the mean; noise alone is 2 %, the nugget says ${percent(seen.nugget)}, with 2 distances ${percent(near.nugget)}`);
const alike = seen.lag.slice(11, 36).reduce((a, b) => (seen.V[b - 1] < seen.V[a - 1] ? b : a));
print(`values ${alike} minutes apart are most alike: the length of the cycle`);
for (const lag of [6, 12, 24]) print(`a sample every ${lag} minutes: error ${percent(seen.systematic[lag - 1])}`);
// Your reference values, if the file is in the order of time. A file sorted by content, such as beer, gives a low figure as well.
const yours = await pw.variogram(cal.y);
print(`your file: neighbours differ by ${(100 * Math.sqrt(yours.V[0] / yours.sill)).toFixed(0)} % of what any two samples differ by`);
plot.line({ x: seen.lag, ys: [seen.V, seen.systematic, seen.lag.map(() => seen.sill)], names: ["variogram", "error of a sample at this interval", "variance of all values"], xLabel: "minutes apart", title: "Variogram of the made-up process" });
```

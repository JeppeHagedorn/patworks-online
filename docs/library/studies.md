# Special studies: transfer, mixtures, designed experiments

## MCR

- Title: MCR-ALS
- Stage: studies
- Purpose: Splits the spectra of a mixture into the spectra of its components and how much there is of each.
- Use it when: The composition changes over time or between samples, the signals add up, and nothing is negative.
- Not when: You need amounts in units; without known spectra or closure the scale is free, and several answers can fit as well.
- Also called: curve resolution, alternating least squares, als, pure components, unmixing, kinetics, nmf
- Needs: no negative values
- Compare with: PCA, CLS
- Evidence: mixture_patworks.json#cases[mcrKnownSpectraRecoverIndependentMixtures]; mixture_reference.json#mcr
- Time: 9 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numComponents | Components that change | components | | from PCA |
| concentrationNonnegative | No negative amounts; one answer, or one per component | | | true |
| spectrumNonnegative | No negative spectra; switch off for derivatives | | | true for absorbance |
| closure | Amounts of each sample sum to a constant | | | true for complete mixtures |
| closureTotal (only with closure: true) | That constant | | | 1 |
| knownSpectra | Spectra you already know; they stay fixed | | none | your pure spectra |
| initialSpectra | Where to start, instead of at random | | none | pure or extreme spectra |
| numStarts | Random starts; the best is kept | | | 5 |
| seed | Start of the random numbers | | | 0 |
| maxIterations | Most rounds | rounds | | 200 |
| tolerance | Stop when the fit improves by less than this | | | 1e-8 |

<!-- expect: lack of fit \d+\.\d{3} % after \d+ rounds \([a-z-]+\) -->
```js
// Two components from three random starts, and their spectra.
const run = await pw.mcr(cal, { numComponents: 2, numStarts: 3 });
print(`lack of fit ${run.lackOfFit.toFixed(3)} % after ${run.numIterations} rounds (${run.terminationReason})`);
const S = run.spectra.X ?? run.spectra.values;
plot.line({ x: Array.from(cal.axis), ys: [0, 1].map((k) => Array.from(S.slice(k * cal.cols, (k + 1) * cal.cols))), names: ["component 1", "component 2"], xLabel: cal.axisUnit || "axis", title: "Resolved spectra" });
```

## BiasCorrectedRegressor

- Title: Slope and bias wrapper
- Stage: studies
- Purpose: Puts a slope and bias correction behind a fitted model.
- Use it when: You want the correction of correctBias as one model: it takes spectra, predicts with the model inside, which stays as it is, and corrects the result. Its statistics hold the line, the residuals and the weight of each new sample. A weight near 0 with "robust" points to a wrong reference value: have it measured again before you leave it out. Several responses get a line each.
- Not when: See correctBias: it learns from the reference values of the new samples, so judge it on others, and correct a slope only for the reasons given there. Do not count on "robust" when a slope is fitted: the line is fitted against the reference values, and a wrong one far outside the others pulls the line to itself, and then looks right. In the example compare the weight it gets with and without a slope. Plot prediction against reference first.
- Also called: slope, bias, offset, adjust, recalibrate, robust, outlier, wrong reference value
- Needs: response, second instrument
- Script name: biasCorrected
- Compare with: correctBias, PiecewiseDirectStandardization, DomainInvariantPLS
- Evidence: plsfam_patworks.json#bias[robust down-weights an isolated outlier]; plsfam_reference.json#bias.cases; wrapped_responses_reference.json#bias

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| useSlope | true corrects slope and bias, false the bias only | | false, with many samples too: see correctBias |
| method | "robust" gives samples far from the line less weight | | "robust" if a reference value may be wrong, with useSlope: false |
| minSamples | A slope from fewer samples gives a warning; it is still fitted | samples | 10 |
| maxIterations (only with method: "robust") | Most rounds of weighing | rounds | leave out |
| tolerance (only with method: "robust") | It stops when the line changes by less than this | | leave out |

<!-- expect: bias only, least-squares: error of the others \d+\.\d{4} -->
<!-- expect: bias only, robust: error of the others \d+\.\d{4}; weight of the wrong one [01]\.\d\d -->
<!-- expect: slope and bias, robust: error of the others \d+\.\d{4}; weight of the wrong one [01]\.\d\d|only its bias can be corrected -->
```js
// Every fourth sample is new and has a reference value, every fourth judges, the rest is the calibration; of fewer than 8, every third.
// The second instrument is made up from your own spectra: a gain that varies along the axis and an offset.
const second = (rows, y = rows.y) => new pw.Dataset({ ...rows, y, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  const place = (k) => (turn.length >= 8 ? [0, 0, 1, 2][k % 4] : k === turn.length - 1 ? 0 : k % 3); // the last of a few belongs to the calibration
  return [0, 1, 2].map((part) => cal.take(cal.ids.map((_, i) => i).filter((i) => place(turn.indexOf(unit[i])) === part)));
};
const batches = whole ? divide(cal.groups) : [];
const enough = new Set(batches[0]?.groups).size > 1 && batches.every((part) => part.rows > 1);
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes every error look too good");
const [calibration, few, judges] = (enough ? batches : divide(cal.ids)).map((part, k) => (k === 2 ? second(part) : part));
if (few.rows < 3) print(`of ${few.rows} new values nobody can tell which one is wrong`);
const fitted = await pw.pipeline(pw.pls({ components: Math.max(1, Math.min(4, cal.cols - 2, calibration.rows - 2)) })).fit(calibration);
// One reference value is wrong: too high by twice the range of the calibration.
const wrong = few.y.map((v, i) => (i === 1 ? v + 2 * (Math.max(...calibration.y) - Math.min(...calibration.y)) : v));
const flat = new Set(calibration.y).size < 2;
if (flat) print("all calibration samples have the same reference value: the model predicts it for every spectrum, and only its bias can be corrected");
for (const useSlope of flat ? [false] : [false, true]) {
  for (const method of ["least-squares", "robust"]) {
    const corrected = await pw.biasCorrected(fitted, { useSlope, method }).fit(second(few, wrong));
    const { values } = await corrected.predict(judges);
    const error = Math.sqrt(values.reduce((sum, v, i) => sum + (v - judges.y[i]) ** 2, 0) / judges.rows);
    const weight = method === "robust" ? `; weight of the wrong one ${corrected.statistics.weights[1].toFixed(2)}` : "";
    print(`${useSlope ? "slope and bias" : "bias only"}, ${method}: error of the others ${error.toFixed(4)}${weight}`);
  }
}
```

## CLS

- Title: CLS: classical least squares
- Stage: studies
- Purpose: Finds the amounts in a mixture from the pure spectra of everything in it.
- Use it when: The signals add up, as in solutions, gases and many blends, and you know the spectrum of everything that absorbs. Then it needs no reference values. Amounts come out as multiples of the pure spectra. "iot" gives fractions that sum to one; with pure spectra of one path length they are shares of that path, so close to % by volume, not by weight, and nothing warns. For weight multiply each by its density and divide by the sum. In a pipeline it gives one of them; fitCLS gives all.
- Not when: Something is missing from pureSpectra: a substance, a baseline, a band that moves with temperature. Its signal is then shared out among the components, and "iot" still gives fractions that sum to one. Look at Q, which rises, though only with more channels than components. SNV and MSC are wrong here: after them the signals no longer add up. Give a derivative to the pure spectra too. Without pureSpectra it learns a spectrum for each response and knows of nothing else that varies; use PLS.
- Also called: classical least squares, beer lambert, indirect, iot, pure component, mixture, unmixing, k matrix, fractions, cls regression model
- Needs: pure spectra
- Compare with: PACLS, MCR, SBC, PLS
- Evidence: mixture_patworks.json#cases[estimateScaleRemovesAPathlengthFactor]; mixture_reference.json#cls[iot_estimateScale]; wrapped_responses_reference.json#mixtures

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| algorithm | "ls" leaves the amounts free, "cnnls" allows none below zero, "iot" also makes them sum to one. "snnls" and "nnls" keep spectra that are learned from being negative; "stepwise" and "stepwisennls" leave out components a spectrum does not need | | | "iot" for whole mixtures, else "cnnls" |
| pureSpectra | One spectrum for each component, after the same preprocessing as the samples. For fractions by weight divide each by the density of its material, and set estimateScale. Left out, one is learned for each response of samples of known composition, and all are predicted | | none | your pure spectra |
| component | Which row of pureSpectra the pipeline reports, counted from 0 | | | |
| estimateScale (only with algorithm: "iot") | true lets each spectrum have a size of its own, for another path length or packing. It does not turn volume into weight | | | true if the path length is not fixed |
| nonnegativeComponents | true or false for each component: false lets one that is no substance, such as a baseline, be negative. For "cnnls", "nnls" and "stepwisennls" | | none | leave out |
| stepwiseConfidence | For "stepwise" and "stepwisennls": how sure a component must be before it is taken in | | | 0.95 |
| conditionTolerance | For "iot": refuses pure spectra that are more alike than this | | | leave out |
| tolerance | When the search for amounts that are not negative stops | | | leave out |
| maxIterations | Most rounds of that search | rounds | | leave out |

<!-- expect: known mixtures: fractions off by up to \d\.\d{3}, Q x 1(?:\.0)?; with estimateScale \d\.\d{3}, Q x \d -->
<!-- expect: path 10 % longer: fractions off by up to \d\.\d{3}, Q x \d+; with estimateScale \d\.\d{3}, Q x \d -->
<!-- expect: 5 % of something else: fractions off by up to \d\.\d{3}, Q x \d+; with estimateScale \d\.\d{3}, Q x \d+ -->
```js
// Two of your spectra, the first and the one least like it, count as pure materials. The mixtures of them are made up, with a little noise.
const p = cal.cols;
const row = (i) => Array.from(cal.X.slice(i * p, (i + 1) * p));
const far = (i) => row(i).reduce((sum, v, j) => sum + (v - cal.X[j]) ** 2, 0);
const pureSpectra = [row(0), row(cal.ids.map((_, i) => i).reduce((a, b) => (far(b) > far(a) ? b : a)))];
const size = pureSpectra[0].reduce((a, b) => Math.max(a, b)) - pureSpectra[0].reduce((a, b) => Math.min(a, b));
const other = pureSpectra[0].map((_, j) => size * Math.exp(-(((j - 0.6 * p) / Math.max(1, p / 20)) ** 2))); // a band of something else
const share = Array.from({ length: 11 }, (_, i) => i / 10); // of the second material
const mixtures = async (path, more) => {
  const X = share.flatMap((b) => other.map((v, j) => path * ((1 - more) * ((1 - b) * pureSpectra[0][j] + b * pureSpectra[1][j]) + more * v)));
  const about = { name: "mixtures", axis: cal.axis, y: Float64Array.from(share), ids: share.map(String), roles: share.map(() => "calibration"), sourceRows: share.map((_, i) => i) };
  return pw.augmentation.addNoise({ scale: size / 1000, seed: 1 }).fitTransform(new pw.Dataset({ ...about, X: Float64Array.from(X) }));
};
let usual = null;
for (const [name, path, more] of [["known mixtures", 1, 0], ["path 10 % longer", 1.1, 0], ["5 % of something else", 1, 0.05]]) {
  const rows = await mixtures(path, more);
  const results = [];
  for (const estimateScale of [false, true]) {
    const model = await pw.pipeline(pw.cls({ algorithm: "iot", pureSpectra, component: 1, estimateScale })).fit(rows);
    const { concentrations, qResiduals } = await model.concentrations(rows);
    const off = Math.max(...share.map((b, i) => Math.abs(concentrations.X[2 * i + 1] - b)));
    const q = qResiduals.reduce((a, b) => a + b, 0);
    usual ??= q;
    results.push(`${off.toFixed(3)}, Q x ${(q / usual).toFixed(0)}`);
  }
  print(`${name}: fractions off by up to ${results.join("; with estimateScale ")}`);
}
```

## correctBias

- Title: Correct slope and bias
- Stage: studies
- Purpose: Estimates slope and bias on a few new references and corrects the predictions.
- Use it when: A model goes to another instrument, season or raw material, the new spectra keep their shape, and a few new samples have reference values. A line, prediction against reference, then corrects every later prediction. Correct the bias only, if it is larger than chance explains. A slope below 1 is normal: a model with errors shows one when nothing has changed, however many samples you take. Correct it only if it is clearly further from 1 than on the old instrument and other samples gain by it.
- Not when: The new samples are few or alike in content: a slope then follows their errors and can do great harm. Scans of one sample count as one. The predictions scatter more than before: a line cannot mend that. The error on the samples of the correction is too good, for they made the line; judge on others. The spectra stay as they were, so T² and Q go on warning. Correcting again and again hides drift; note every correction.
- Also called: slope, bias, offset, adjust, update, recalibrate, new batch, skew, monitoring of a calibration, model update, slope and bias correction
- Needs: response, second instrument
- Compare with: BiasCorrectedRegressor, PiecewiseDirectStandardization, DynamicOrthogonalProjection, DomainInvariantPLS
- Evidence: plsfam_patworks.json#bias[independent model predictions]; plsfam_reference.json#bias.cases; wrapped_responses_reference.json#bias

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| useSlope | true corrects slope and bias, false the bias only | | true | false, with many samples too |
| method | "robust" gives samples far from the line less weight | | "least-squares" | "least-squares" |
| minSamples | A slope from fewer samples gives a warning; it is still fitted | samples | 3 | 10 |
| maxIterations (only with method: "robust") | Most rounds of weighing | rounds | 100 | leave out |
| tolerance (only with method: "robust") | It stops when the line changes by less than this | | 1e-10 | leave out |

<!-- expect: (samples|batches) of the second instrument with reference values: \d+( from (one batch|\d+ batches))?; others that judge: \d+ -->
<!-- expect: their bias -?\d+\.\d{4}; what chance alone explains: (up to \d+\.\d{4}|unknown, fewer than 3) -->
<!-- expect: their slope (-?\d+\.\d\d|unknown); on the first instrument (-?\d+\.\d\d|unknown) -->
<!-- expect: error of the others \d+\.\d{4}; bias corrected \d+\.\d{4}; slope and bias corrected (\d+\.\d{4}|unknown) -->
```js
// Every fourth sample is new and has a reference value, every fourth judges, the rest is the calibration; of fewer than 8, every third.
// The second instrument is made up from your own spectra: a gain that varies along the axis, an offset, and half a point of shift.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * ((k + 1) % rows.cols ? (v + rows.X[k + 1]) / 2 : v)) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  const place = (k) => (turn.length >= 8 ? [0, 0, 1, 2][k % 4] : k === turn.length - 1 ? 0 : k % 3); // the last of a few belongs to the calibration
  return [0, 1, 2].map((part) => cal.take(cal.ids.map((_, i) => i).filter((i) => place(turn.indexOf(unit[i])) === part)));
};
const batches = whole ? divide(cal.groups) : [];
const enough = new Set(batches[0]?.groups).size > 1 && batches.every((part) => part.rows > 1);
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes every error look too good");
const [calibration, before, others] = enough ? batches : divide(cal.ids); // as the first instrument sees them
const [few, judges] = [before, others].map(second);
const fitted = await pw.pipeline(pw.pls({ components: Math.max(1, Math.min(4, cal.cols - 2, calibration.rows - 2)) })).fit(calibration);
const errors = async (model, rows) => (await model.predict(rows)).values.map((v, i) => v - rows.y[i]);
const rmse = async (model) => Math.sqrt((await errors(model, judges)).reduce((sum, e) => sum + e * e, 0) / judges.rows).toFixed(4);
const found = await errors(fitted, few);
const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
const one = (rows) => (whole ? rows.groups : rows.ids); // scans of one batch count as one: their errors are alike
const each = [...new Set(one(few))].map((name) => mean(found.filter((_, i) => one(few)[i] === name)));
const n = each.length;
const sd = Math.sqrt(each.reduce((sum, e) => sum + (e - mean(each)) ** 2, 0) / (n - 1));
const more = 1 / (n - 1);
const t = 1.96 + 2.37 * more + 2.82 * more ** 2 + 2.56 * more ** 3; // Student's t for 95 %, near enough from 3 on
const count = (rows) => {
  const batches = new Set(one(rows)).size;
  return whole && !enough ? `${rows.rows} from ${batches === 1 ? "one batch" : `${batches} batches`}` : batches;
};
print(`${whole && enough ? "batches" : "samples"} of the second instrument with reference values: ${count(few)}; others that judge: ${count(judges)}`);
print(`their bias ${mean(each).toFixed(4)}; what chance alone explains: ${n < 3 ? "unknown, fewer than 3" : `up to ${((t * sd) / Math.sqrt(n)).toFixed(4)}`}`);
const flat = new Set(calibration.y).size < 2;
if (flat) print("all calibration samples have the same reference value: the model predicts it for every spectrum, and a slope cannot be corrected");
// With real data take the cross-validated predictions of the calibration for the first instrument.
const slope = async (rows) => (n < 3 || flat ? "unknown" : (await pw.correctBias(fitted, rows)).model.slope.toFixed(2));
print(`their slope ${await slope(few)}; on the first instrument ${await slope(before)}`);
const corrected = async (useSlope) => rmse((await pw.correctBias(fitted, few, { useSlope })).model);
print(`error of the others ${await rmse(fitted)}; bias corrected ${await corrected(false)}; slope and bias corrected ${flat ? "unknown" : await corrected(true)}`);
```

## DomainInvariantPLS

- Title: di-PLS
- Stage: studies
- Purpose: Fits PLS so that unlabelled spectra from the new conditions look the same to it.
- Use it when: You have spectra from the new instrument, season or plant but no reference values for them. It learns from the calibration, its references, and the new spectra without references; no sample need be measured twice. Compare it with regularization 0, which only gives each set its own mean: on the beer spectra that is nearly all of the gain.
- Not when: The new spectra have another mean content than the calibration: the model predicts the calibration's mean content for their mean spectrum, and that difference becomes a bias of every prediction. Only references show it; measure a few. So never fit it again on the latest spectra of a process: a real change of content would vanish. The size of the penalty depends on the units of the spectra and of the response: 1 can mean nothing for absorbance, and 1000 something else for % than for mg/g.
- Also called: domain adaptation, unlabelled, unsupervised, transfer, shift, domain invariant, nikzad
- Needs: response, second instrument
- Compare with: PLS, correctBias, DynamicOrthogonalProjection
- Evidence: regressors_patworks.json#diPls[one component matches the direct covariance solve]; regressors_patworks.json#diPls[zero penalty recovers source PLS]
- Time: 7 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| components | Latent variables | components | as many as your PLS model has |
| regularization | Weight of the penalty on directions whose variance differs between the two sets; what a number means depends on the units of the spectra and of the response | | 0, then factors of 10 until something changes |
| preprocessing | Steps before the model, fitted on the calibration and applied to both sets; one that reads batches needs them in both | | the steps of your PLS model |

<!-- expect: mean content: calibration -?\d+\.\d{4}, new spectra -?\d+\.\d{4} -->
<!-- expect: PLS as it is: error \d+\.\d{4} -->
<!-- expect: di-PLS, regularization 0: error \d+\.\d{4} -->
```js
// Every fourth sample is new and has no reference value, every fourth judges, the rest is the calibration; of fewer than 8, every third.
// The second instrument is made up from your own spectra: a gain that varies along the axis and an offset.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  const place = (k) => (turn.length >= 8 ? [0, 0, 1, 2][k % 4] : k === turn.length - 1 ? 0 : k % 3); // the last of a few belongs to the calibration
  return [0, 1, 2].map((part) => cal.take(cal.ids.map((_, i) => i).filter((i) => place(turn.indexOf(unit[i])) === part)));
};
const batches = whole ? divide(cal.groups) : [];
const enough = new Set(batches[0]?.groups).size > 1 && batches.every((part) => part.rows > 1);
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes every error look too good");
const [calibration, few, judges] = (enough ? batches : divide(cal.ids)).map((part, k) => (k ? second(part) : part));
const components = Math.max(1, Math.min(4, cal.cols - 2, calibration.rows - 2));
const mean = (rows) => (rows.y.reduce((sum, v) => sum + v, 0) / rows.rows).toFixed(4);
print(`mean content: calibration ${mean(calibration)}, new spectra ${mean(few)}, which di-PLS cannot know`);
const error = async (model) => Math.sqrt((await model.predict(judges)).values.reduce((sum, v, i) => sum + (v - judges.y[i]) ** 2, 0) / judges.rows).toFixed(4);
print(`PLS as it is: error ${await error(await pw.pipeline(pw.pls({ components })).fit(calibration))}`);
for (const regularization of [0, 1, 1e3, 1e6]) {
  const model = await pw.domainInvariantPls({ components, regularization }).fit(calibration, few);
  print(`di-PLS, regularization ${regularization}: error ${await error(model)}`);
}
```

## PACLS

- Title: PACLS: CLS with extra shapes
- Stage: studies
- Purpose: CLS that also fits the shapes of interferents, of drift, and of what the calibration leaves over.
- Use it when: A calibrated CLS model meets something new whose spectrum you can measure: a solvent, water vapour, a drift. Put that shape in augmentation; the calibration samples need not be measured again. The shape must hold nothing of the analyte: from repeated scans of one sample subtract their mean first, or the analyte is fitted away without a warning. In a pipeline without pureSpectra it learns the spectrum of each response from the reference values and numResidualComponents shapes from what is left over.
- Not when: The shape looks like the analyte's spectrum: only noise then tells them apart, and the amounts scatter. The number of residual shapes is a guess: on beer one shape gives four times the error of none, and four shapes less than half of it. Let the cross-validation choose; it learns the shapes anew in every fold. With pureSpectra the residual shapes change nothing in a pipeline, and a warning says so. PLS is the usual choice when references cover what varies.
- Also called: prediction augmented classical least squares, augmented, interference, interferent, drift, haaland, hybrid
- Needs: response
- Compare with: CLS, PLS, EPO, DynamicOrthogonalProjection
- Evidence: mixture_patworks.json#cases[augmentationRemovesInterferentBias_supplied]; mixture_reference.json#pacls[augmented_residual]; wrapped_responses_reference.json#mixtures
- Time: 7 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| augmentation | Spectra of interferents or drift, one row each; their amounts are fitted beside the analyte's. For a drift: repeated scans of one sample, each less the mean of them | | none | what you know to disturb |
| numAugmentationComponents | Keeps only this many main directions of augmentation, for many noisy scans of one disturbance; left out, all rows count as they are | directions | none | leave out for clean spectra, 1 or 2 for repeated scans less their mean |
| numResidualComponents | Shapes taken from what the analyte's spectrum leaves over in the calibration | shapes | | 0 to 8, by cross-validation |
| pureSpectra | Known pure spectra; the reference values are then not used | | none | leave out |
| component | Which row of pureSpectra the pipeline reports, counted from 0 | | | |
| conditionTolerance | Refuses shapes that are more alike than this | | | leave out |

<!-- expect: 0 shapes: RMSECV \d+\.\d{4} -->
<!-- expect: PLS with 1 to \d components: RMSECV \d+\.\d{4} at best -->
<!-- expect: one half, cross-validated by itself, chooses \d shapes? -->
<!-- expect: error of the other half \d+\.\d{4}; with a band of something new \d+\.\d{4}; with its shape in augmentation \d+\.\d{4} -->
```js
// How many shapes from what is left over? With PLS on the same spectra beside it.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const atMost = (ids) => Math.min(4, cal.cols - 1, ...ids.map((own) => ids.filter((fold) => fold !== own).length - 1)); // fewer than the smallest training set has rows
const errors = async (rows, design, ids) => {
  const list = [];
  for (let shapes = 0; shapes <= atMost(ids); shapes++) list.push((await pw.crossValidate(pw.pipeline(pw.pacls({ numResidualComponents: shapes })), rows, design)).rmse);
  return list;
};
const most = atMost(Array.from(foldIds));
(await errors(cal, folds, Array.from(foldIds))).forEach((rmse, shapes) => print(`${shapes} shape${shapes === 1 ? "" : "s"}: RMSECV ${rmse.toFixed(4)}`));
const pls = await pw.crossValidate(pw.pipeline(pw.pls({ components: most })), cal, folds);
print(`PLS with 1 to ${most} components: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} at best`);
// Half of the samples, or of the batches where they are kept whole, make the model. A made-up band of something new lies over the others.
let unit = whole ? cal.groups : cal.ids;
if (new Set(unit).size < 2) {
  print("a single batch: its samples are divided one by one, which makes the errors look too good");
  unit = cal.ids;
}
const turn = [...new Set(unit)];
const [mine, rest] = [0, 1].map((part) => cal.ids.map((_, i) => i).filter((i) => turn.indexOf(unit[i]) % 2 === part));
const [half, others] = [cal.take(mine), cal.take(rest)];
// The number of shapes is chosen again on that half, in up to 5 folds of its own: the reference values of the others may not help to choose it.
let parts = mine.map((i) => unit[i]);
if (new Set(parts).size < 2) {
  print("one half is a single batch: its samples are divided one by one to choose the number of shapes");
  parts = half.ids;
}
const own = parts.map((part) => [...new Set(parts)].indexOf(part) % 5);
const found = (await errors(half, { foldIds: own }, own)).slice(0, cal.cols - 1); // room for one more shape, in augmentation
const best = found.indexOf(Math.min(...found));
print(`one half, cross-validated by itself, chooses ${best} shape${best === 1 ? "" : "s"}`);
const middle = Array(cal.cols).fill(0); // the mean spectrum
cal.X.forEach((v, k) => (middle[k % cal.cols] += v / cal.rows));
const height = 0.1 * (middle.reduce((a, b) => Math.max(a, b)) - middle.reduce((a, b) => Math.min(a, b)));
const band = middle.map((_, j) => height * Math.exp(-(((j - 0.4 * cal.cols) / Math.max(1, cal.cols / 20)) ** 2)));
const disturbed = new pw.Dataset({ ...others, X: others.X.map((v, k) => v + (Math.floor(k / cal.cols) % 4) * band[k % cal.cols]) });
const judged = [];
for (const [augmentation, rows] of [[undefined, others], [undefined, disturbed], [[band], disturbed]]) {
  const model = await pw.pipeline(pw.pacls({ numResidualComponents: best, augmentation })).fit(half);
  const { values } = await model.predict(rows);
  judged.push(Math.sqrt(values.reduce((sum, v, i) => sum + (v - rows.y[i]) ** 2, 0) / rows.rows).toFixed(4));
}
print(`error of the other half ${judged[0]}; with a band of something new ${judged[1]}; with its shape in augmentation ${judged[2]}`);
```

## SBC

- Title: SBC: calibration without references
- Stage: studies
- Purpose: Builds a model from the spectrum of the analyte and from spectra in which its amount does not change.
- Use it when: Reference values are scarce, but you know the spectrum that one unit of the analyte adds, and can measure all that varies besides: blanks, placebos, lots, temperatures, drift. What those noise spectra do not show, the model is not protected against. It uses no reference values. With fewer noise spectra than channels, as nearly always, set regularization; without it the part of the analyte spectrum that the noise spectra never show, the best part, is thrown away, and the error in the example on beer is 13 times as large.
- Not when: The analyte varies in the noise spectra: every result is then off by about its mean there, and the scatter grows. An amount that all of them share goes into concentrationOffset. noiseStandardDeviation, the error it states, comes from the spectra of the fit and can be far too small when they are few; judge the model on samples of known content. An analyte spectrum taken at another path length, or as a solid for a solution, makes all results wrong by a factor. Do not use SNV or MSC.
- Also called: science based calibration, marbach, noise, wiener, pure component, reference free, blank, placebo
- Needs: pure spectra
- Compare with: CLS, PACLS, PLS, GLSW
- Evidence: regressors_patworks.json#sbc[agrees with the dense covariance oracle (ridge 0.15)]; regressors_reference.json#sbc
- Time: 7 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| analyteSpectrum | What one unit of the analyte adds to a spectrum, one value for each channel, preprocessed like the noise spectra | | measured difference, or pure spectrum per unit |
| regularization | Even noise added to every channel, as a share of the mean variance of the noise spectra | share | 1e-4, then factors of 10 |
| numNoiseComponents | Keeps only this many main directions of the noise and throws the rest away, whatever regularization says; 0 keeps all. noiseLoadings of the fitted model has them | directions | 0 |
| center | Subtracts the mean noise spectrum | | true |
| scale | Divides each channel by its SD in the noise spectra | | false |
| concentrationOffset | Amount that all noise spectra hold; it is added to every result | response | 0 |

<!-- expect: \d+ noise spectra; judged on \d+ others with 0 to 10 units -->
<!-- expect: regularization 0: error \d+\.\d{3}, stated \d+\.\d{4} -->
<!-- expect: regularization 0\.0001: error \d+\.\d{3}, stated \d+\.\d{4} -->
<!-- expect: analyte varies in the noise spectra: error \d+\.\d{3}, stated \d+\.\d{4} -->
```js
// Your spectra are the noise: they hold nothing of an analyte that is made up here, a small band, of which the judged half gets known amounts.
const p = cal.cols;
const middle = Array(p).fill(0); // the mean spectrum
cal.X.forEach((v, k) => (middle[k % p] += v / cal.rows));
const height = 0.01 * (middle.reduce((a, b) => Math.max(a, b)) - middle.reduce((a, b) => Math.min(a, b)));
const analyteSpectrum = middle.map((_, j) => height * Math.exp(-(((j - 0.4 * p) / Math.max(1, p / 20)) ** 2)));
let unit = whole ? cal.groups : cal.ids; // every second sample, or batch where batches are kept whole, is judged
if (new Set(unit).size < 2) {
  print("a single batch: its samples are divided one by one, which makes the errors look too good");
  unit = cal.ids;
}
const turn = [...new Set(unit)];
const [noise, others] = [0, 1].map((part) => cal.take(cal.ids.map((_, i) => i).filter((i) => turn.indexOf(unit[i]) % 2 === part)));
const add = (rows, amount) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => v + amount(Math.floor(k / p)) * analyteSpectrum[k % p]) });
const amount = (i) => (i * 7) % 11;
const judged = add(others, amount);
print(`${noise.rows} noise spectra; judged on ${judged.rows} others with 0 to 10 units`);
const cases = [["regularization 0", 0, noise], ["regularization 0.0001", 1e-4, noise], ["analyte varies in the noise spectra", 1e-4, add(noise, (i) => (i * 5) % 7)]];
for (const [name, regularization, spectra] of cases) {
  const model = await pw.sbc({ analyteSpectrum, regularization }).fit(spectra);
  const { values } = await model.predict(judged);
  const error = Math.sqrt(values.reduce((sum, v, i) => sum + (v - amount(i)) ** 2, 0) / judged.rows);
  print(`${name}: error ${error.toFixed(3)}, stated ${model.details.noiseStandardDeviation.toFixed(4)}`);
}
```

## CanonicalCorrelationTransfer

- Title: CCA transfer
- Stage: studies
- Purpose: Rewrites the spectra of a second instrument with a few components of the first, from samples measured on both.
- Use it when: You have few samples measured on both instruments, and a handful of components describes all your spectra. It makes the spectra of the second instrument fit the model you have; the model is not fitted again. It uses no reference values. With all canonical pairs it is a regression from the PCA scores of one instrument to those of the other, so compare it with SST, which is simpler.
- Not when: The samples measured on both do not show all that varies later. Every corrected spectrum is their mean plus numComponents of their components; the rest is lost, the noise but also a new substance, and with it most of the Q residual that should warn of it. The example prints how much is lost even without a second instrument. Good agreement on the samples of the fit proves nothing: judge on others.
- Also called: calibration transfer, canonical correlation, instrument, second instrument, standardization, master, slave, primary, secondary, new instrument, instrument transfer
- Needs: second instrument
- Compare with: SpectralSpaceTransform, PiecewiseDirectStandardization, DirectStandardization
- Evidence: adaptation_patworks.json#transfer[ccaMapsAnAffineSharedLatentSignal]; adaptation_reference.json#transfer.cca
- Time: 10 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components of each instrument; at most one less than the samples measured on both | components | as many as describe your calibration spectra |
| numCanonical | Pairs that are kept, those that agree best first; none stands for all. Fewer lose more of the spectrum | pairs | leave out |

<!-- expect: \d+ components?: error \d+\.\d{4}, of which \d+\.\d{4} is lost without a second instrument too -->
```js
// A second instrument made up from your own spectra: a gain that varies along the axis and an offset.
// With real data, `there` holds the same samples in the same order, measured on the other instrument.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.97 + (0.06 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  return [true, false].map((both) => cal.take(cal.ids.map((_, i) => i).filter((i) => (turn.indexOf(unit[i]) % 3 === 0) === both)));
};
let [here, others] = divide(whole ? cal.groups : cal.ids); // every third sample, or batch where batches are kept whole, is measured on both
if (whole && (here.rows < 3 || !others.rows)) {
  print("too few batches: the samples are divided one by one, which makes every error look too good");
  [here, others] = divide(cal.ids);
}
const there = second(here);
const error = (rows) => Math.sqrt(others.X.reduce((sum, v, k) => sum + (v - rows.X[k]) ** 2, 0) / others.X.length).toFixed(4);
print(`error of the other samples against the first instrument: ${error(second(others))} before; after CCA with`);
for (const numComponents of new Set([1, 3, 6].map((count) => Math.min(count, here.rows - 1, cal.cols)))) {
  const cca = pw.canonicalCorrelationTransfer({ numComponents });
  const moved = await (await cca.fit({ primary: here, secondary: there })).transform(second(others));
  const same = await (await cca.fit({ primary: here, secondary: here })).transform(others); // the first instrument as its own second
  print(`${numComponents} component${numComponents > 1 ? "s" : ""}: error ${error(moved)}, of which ${error(same)} is lost without a second instrument too`);
}
```

## checkMetadataFunction

- Title: Check your own correction function
- Stage: studies
- Purpose: Runs a function of yours once and tests its result: all spectra, all channels, only numbers.
- Use it when: You have written a function for metadataFunction. Run it on real spectra, and on the awkward ones: a single spectrum, a dark one with zeros or negative values. What the function gives back is returned, so plot it.
- Not when: You want to know that the correction is right. It cannot see that spectra changed places, that a value belongs to another sample, or that the function uses the other spectra of the set, whose result then changes with the company a spectrum comes in. For the last, compare a spectrum alone with the same one in the set, as the example does. A function that depends on the set makes cross-validation too good and single predictions wrong.
- Also called: custom function, validate, test, output contract
- Needs: own function
- Compare with: MetadataFunctionTransformer
- Evidence: adaptation_patworks.json#metadata.contract

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| metadata | The values your function needs, by name | | {} | as for metadataFunction |
| preserveFeatures | false allows another number of channels | | true | true |

<!-- expect: divide by the largest value: accepted; a spectrum alone gives the same: yes -->
<!-- expect: subtract the mean spectrum: accepted; a spectrum alone gives the same: no -->
<!-- expect: drop the first channel: refused, -->
```js
const row = (rows, i) => Array.from(rows.X.slice(i * rows.cols, (i + 1) * rows.cols));
const every = (rows, change) => rows.ids.map((_, i) => change(row(rows, i))); // a list of spectra will do as a result
const functions = {
  "divide by the largest value": (rows) => every(rows, (v) => {
    const largest = Math.max(...v.map(Math.abs));
    return v.map((a) => a / largest);
  }),
  "subtract the mean spectrum": (rows) => {
    const mean = row(rows, 0).map((_, j) => rows.ids.reduce((sum, _, i) => sum + rows.X[i * rows.cols + j], 0) / rows.rows);
    return every(rows, (v) => v.map((a, j) => a - mean[j]));
  },
  "drop the first channel": (rows) => every(rows, (v) => v.slice(1)),
};
for (const [name, func] of Object.entries(functions)) {
  try {
    const all = pw.checkMetadataFunction(func, cal);
    const alone = pw.checkMetadataFunction(func, cal.take([0]));
    print(`${name}: accepted; a spectrum alone gives the same: ${row(alone, 0).every((v, j) => Math.abs(v - all.X[j]) < 1e-9) ? "yes" : "no"}`);
  } catch (error) {
    print(`${name}: refused, ${error.message}`);
  }
}
```

## DirectStandardization

- Title: DS: direct standardization
- Stage: studies
- Purpose: Maps full spectra of one instrument to another.
- Use it when: The instruments differ over the whole spectrum and not only near each wavelength, and many samples were measured on both: enough to show everything that varies in your samples. The model stays as it is; the spectra of the second instrument are made to fit it. It learns from the pairs of spectra only, not from reference values. Tick backgroundCorrection when an offset is part of the difference.
- Not when: You have few samples on both instruments; use SST, or PDS with a narrow window. Every corrected spectrum is a combination of the spectra of those samples, so whatever they do not show is lost: noise, but also a new substance, and with it much of the Q residual that should warn of it. With fewer samples than wavelengths it reproduces them exactly, which proves nothing: judge on other samples.
- Also called: calibration transfer, ds, instrument, second instrument, spectrometer, master, slave, primary, secondary, wang, kowalski, new instrument, instrument transfer, standardization between instruments
- Needs: second instrument
- On the page: transfer-card
- Compare with: PiecewiseDirectStandardization, SpectralSpaceTransform, correctBias, transfer
- Evidence: transfer_patworks.json#transfer[adaptation_DirectStandardization_default]; transfer_reference.json#transfer[synthetic_ds_background_True]

## DynamicOrthogonalProjection

- Title: DOP
- Stage: studies
- Purpose: Removes the directions in which new conditions differ, found from a few new samples with reference values.
- Use it when: No sample was measured under both conditions, but a few new ones have reference values: another instrument, a new season, drift in a process. Each new spectrum is compared with the mean of the calibration spectra of nearly the same content. The model is fitted again on the corrected calibration spectra, and every new spectrum is corrected too.
- Not when: The new samples have contents the calibration does not cover: the nearest ones then stand in, and the content itself is taken for the disturbance. It learns from the reference values of both sets, so judge it on samples of neither. A lower error does not prove that the conditions changed: like OSC it also removes variation unrelated to the content. The example compares 1 to 3 directions; one too few can do harm, as can one too many.
- Also called: dynamic orthogonal projection, drift, process, maintenance, update, calibration transfer, zeaiter, roger
- Needs: response, second instrument
- Compare with: TransferOrthogonalProjection, correctBias, DomainInvariantPLS, EPO
- Evidence: adaptation_reference.json#transfer.dop; adaptation_reference.json#transfer.dopSilverman

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Directions that are removed; at most one for each new sample | directions | 2, then compare |
| kernelScale | How close in content a calibration sample must be to count, as an SD. Too wide, and the content itself is removed. Left out, 1.06 SD of the references / n^(1/5) | response | leave out, then half of it |

<!-- expect: (samples|batches): \d+( from (one batch|\d+ batches))? for the calibration, \d+( from (one batch|\d+ batches))? new with reference values, \d+( from (one batch|\d+ batches))? that judge -->
<!-- expect: without DOP: error \d+\.\d{4} -->
<!-- expect: 1 direction: error \d+\.\d{4} -->
```js
// Every fourth sample is new and has a reference value, every fourth judges, the rest is the calibration; of fewer than 8, every third.
// The new conditions are made up from your own spectra: a gain that varies along the axis, an offset, and half a point of shift.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * ((k + 1) % rows.cols ? (v + rows.X[k + 1]) / 2 : v)) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  const place = (k) => (turn.length >= 8 ? [0, 0, 1, 2][k % 4] : k === turn.length - 1 ? 0 : k % 3); // the last of a few belongs to the calibration
  return [0, 1, 2].map((part) => cal.take(cal.ids.map((_, i) => i).filter((i) => place(turn.indexOf(unit[i])) === part)));
};
const batches = whole ? divide(cal.groups) : [];
const enough = new Set(batches[0]?.groups).size > 1 && batches.every((part) => part.rows > 1);
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes every error look too good");
const [calibration, few, judges] = (enough ? batches : divide(cal.ids)).map((part, k) => (k ? second(part) : part));
const count = (rows) => {
  const batches = new Set(whole ? rows.groups : rows.ids).size; // scans of one batch count as one
  return whole && !enough ? `${rows.rows} from ${batches === 1 ? "one batch" : `${batches} batches`}` : batches;
};
print(`${whole && enough ? "batches" : "samples"}: ${count(calibration)} for the calibration, ${count(few)} new with reference values, ${count(judges)} that judge`);
const model = pw.pipeline(pw.pls({ components: Math.max(1, Math.min(4, cal.cols - 2, calibration.rows - 2)) }));
const error = async (filter) => {
  const { values } = await (await model.fit(await filter.transform(calibration))).predict(await filter.transform(judges));
  return Math.sqrt(values.reduce((sum, v, i) => sum + (v - judges.y[i]) ** 2, 0) / judges.rows).toFixed(4);
};
print(`without DOP: error ${await error({ transform: (rows) => rows })}`);
for (let numComponents = 1; numComponents <= Math.min(3, few.rows, cal.cols - 2); numComponents++) {
  const dop = await pw.dynamicOrthogonalProjection({ numComponents }).fit({ primary: calibration, secondary: few });
  print(`${numComponents} direction${numComponents > 1 ? "s" : ""}: error ${await error(dop)}`);
}
```

## LoadingSpaceStandardization

- Title: LSS: temperature correction
- Stage: studies
- Purpose: Turns a spectrum measured at any known temperature into the one at a reference temperature.
- Use it when: The temperature of every spectrum is known, and bands move or widen with it. It learns how the components change from a designed set: a few samples, each at every one of three or more temperatures; no reference values. Put it first in the pipeline: it reads the temperature of every sample from a column, in every fold and for new ones; the designed set stays whole. Any other measured quantity will do: pressure, flow, moisture. EPO and GLSW need no thermometer but only remove fixed directions.
- Not when: The calibration samples can be measured over the temperatures of use: one model for all is simpler, needs no thermometer and can be as good. The temperature is not measured, or not that of the sample: the example shows what an error of 5 degrees costs. The design must show everything that varies later, at all temperatures of use. Keep solutions closed: evaporation would be learned as temperature. If the calibration is itself the design, leave out whole samples in cross-validation. Steps before it do not reach the designed set.
- Also called: loading space standardization, temperature, pressure, moisture, external influence, chen, morris, martin
- Needs: temperatures
- Script name: loadingSpaceStandardizationStep
- Compare with: EPO, GLSW, DynamicOrthogonalProjection
- Evidence: columns_patworks.json#lss.pipeline; columns_reference.json#lss.cases[external]; adaptation_patworks.json#lss[correctionRemovesTheTemperatureBiasOfAPLSModel]; adaptation_reference.json#lss.expected

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components of the design. Nothing is centred, so the mean spectrum counts as one | components | the independent contributions to your spectra, the mean spectrum counted among them |
| polynomialOrder | Curve of each loading over the temperature: 1 straight, 2 bent; needs one more temperature than this | | 2 |
| referenceTemperature | Temperature the spectra are turned into; none stands for the middle one of the design | temperature | that of your calibration spectra |
| extrapolation | Outside the temperatures of the design: "error" refuses, "warn" and "allow" go on along the curve | | "error" |
| temperatureField | Column about the samples that holds the temperature, or what stands in its place; not the classes that a model is to predict | | "Temperature" |
| xExternal | The designed set: a dataset with the temperature and the sample as columns, or a list of spectra. None: the calibration samples are the design | | a designed set |
| sampleIDField | Column that says which spectra of the design are the same sample | | "SampleID" |
| externalTemperature | The temperatures of the design, where xExternal is a list of spectra | temperature | none: the column of xExternal |
| externalSampleIDs | The samples of the design, where xExternal is a list of spectra | | none: the column of xExternal |
| levelTolerance | Temperatures of the design closer than this count as one | temperature | 0, or the scatter of your thermostat |

<!-- expect: 45 degrees change the other samples by \d+\.\d{4} against 30 degrees; corrected with -->
<!-- expect: 1 component: \d+\.\d{4} -->
<!-- expect: \d components: \d+\.\d{4}; if the thermometer reads 5 degrees too low, \d+\.\d{4} -->
```js
// Temperature is made up: your spectra count as measured at 30 degrees, and other temperatures move the bands, more so the warmer it is.
const [n, p] = [cal.rows, cal.cols];
const at = (rows, degrees) => {
  const move = 0.004 * p * ((degrees - 30) / 20 + 0.3 * ((degrees - 30) / 20) ** 2);
  return rows.X.map((_, k) => {
    const j = k % p;
    const place = Math.min(p - 1, Math.max(0, j + move));
    const left = Math.min(p - 2, Math.floor(place));
    return rows.X[k - j + left] + (place - left) * (rows.X[k - j + left + 1] - rows.X[k - j + left]);
  });
};
const divide = (unit) => {
  const turn = [...new Set(unit)];
  return [true, false].map((design) => cal.take(cal.ids.map((_, i) => i).filter((i) => (turn.indexOf(unit[i]) % 3 === 0) === design)));
};
let [few, others] = divide(whole ? cal.groups : cal.ids); // every third sample, or batch where batches are kept whole, is in the design
if (whole && (few.rows < 3 || !others.rows)) {
  print("too few batches: the samples are divided one by one, which makes every error look too good");
  [few, others] = divide(cal.ids);
}
const levels = [20, 30, 40, 50];
const set = (spectra, ids, SampleID, Temperature) => {
  const blank = { name: "at known temperatures", axis: cal.axis, roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i), y: new Float64Array(ids.length).fill(NaN) };
  return new pw.Dataset({ ...blank, X: spectra, ids, samples: [{ name: "SampleID", values: SampleID }, { name: "Temperature", values: Temperature, unit: "degrees" }] });
};
const turns = levels.flatMap((degrees) => few.ids.map((id) => [id, degrees]));
const design = set(Float64Array.from(levels.flatMap((degrees) => Array.from(at(few, degrees)))), turns.map(([id, degrees]) => `${id}, ${degrees} degrees`), turns.map(([id]) => id), turns.map(([, degrees]) => degrees));
const warm = (reading) => set(at(others, 45), others.ids, others.ids, others.ids.map(() => reading)); // at 45 degrees, whatever the thermometer reads
const error = (rows) => Math.sqrt(others.X.reduce((sum, v, k) => sum + (v - rows.X[k]) ** 2, 0) / others.X.length).toFixed(4);
print(`45 degrees change the other samples by ${error(warm(45))} against 30 degrees; corrected with`);
const most = Math.min(3, few.rows, p);
for (let numComponents = 1; numComponents <= most; numComponents++) {
  // Before a model: pw.pipeline(step, pw.snv(), pw.pls({ components: 3 })). Each row is corrected by its own temperature.
  const step = pw.loadingSpaceStandardizationStep({ numComponents, referenceTemperature: 30, xExternal: design });
  const lss = await pw.fitSteps([step], warm(45));
  const wrong = numComponents === most ? `; if the thermometer reads 5 degrees too low, ${error(await lss.transform(warm(40)))}` : "";
  print(`${numComponents} component${numComponents > 1 ? "s" : ""}: ${error(lss.transformed)}${wrong}`);
}
```

## MetadataFunctionTransformer

- Title: Your own correction function
- Stage: studies
- Purpose: Applies a function of yours to the spectra, with what is known of each of them.
- Use it when: A correction follows from something you know about each spectrum and not from the calibration: a path length, a dilution, a blank measured beside it. As a step it reads this from columns about the samples, so each row brings its own value into every fold and into new data. The function gets the spectra and the columns you name, times as milliseconds since 1970, and gives back as many spectra. It learns nothing. The helpers "scaleByFactor", "addOffset", "subtractReference" and "divideByReference" are ready made.
- Not when: The correction needs the calibration, as MSC does: use that step, which is fitted again in each fold. The value may not be the class that a model behind the step is to predict. One value for all spectra needs no column: write it into the function. Nobody checks that a value is right; in the example one slip gives no message. Test the function with checkMetadataFunction first. A saved recipe can hold a helper, not a function of yours. Outside a pipeline metadataFunction does the same.
- Also called: custom function, javascript, path length, dilution, blank, background, user function, metadata
- Needs: own function
- Script name: metadataFunctionStep
- Compare with: checkMetadataFunction, SNV, MSC
- Evidence: columns_patworks.json#metadata.helpers; columns_patworks.json#metadata.search; columns_reference.json#metadata.cases[corrected]; adaptation_patworks.json#metadata.validation

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| func | Your function, (spectra, values) => spectra, or the name of a helper | | must be given | "scaleByFactor" |
| metadataFields | Columns about the samples that the function gets, or { factor: "Dilution factor" } where it calls one otherwise; a helper wants "factor", "offset" or "reference" | | none | the columns your function uses |
| preserveFeatures | false lets the function give another number of values per spectrum, which the next step takes as computed features | | true | true |
| validate | Taken as in PATworks and without effect: a pipeline always checks its spectra | | true | true |

<!-- expect: path lengths from 0\.9 to 1\.1 mm change the spectra by \d+\.\d{4} -->
<!-- expect: corrected to 1 mm: 0\.0000 -->
<!-- expect: with one path length typed as 10 times what it was: \d+\.\d{4}, and no message -->
```js
// Path lengths made up for your spectra; with real data `raw` is what you measured, and the path length a column of your file.
const path = cal.ids.map((_, i) => 0.9 + 0.02 * ((i * 7) % 11));
const measured = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => v * path[Math.floor(k / cal.cols)]) });
const known = (values) => measured.withSamples([{ name: "path", values, unit: "mm" }], { replace: true });
const raw = known(path);
const perMillimetre = (rows, { path }) => ({ rows: rows.rows, cols: rows.cols, X: rows.X.map((v, k) => v / path[Math.floor(k / rows.cols)]) });
// Before a model: pw.pipeline(correction, pw.snv(), pw.pls({ components: 3 })). New samples need the column "path" too.
const correction = pw.metadataFunctionStep({ func: perMillimetre, metadataFields: ["path"] });
const fitted = await pw.fitSteps([correction], raw);
const error = (rows) => Math.sqrt(cal.X.reduce((sum, v, k) => sum + (v - rows.X[k]) ** 2, 0) / cal.X.length).toFixed(4);
print(`path lengths from ${Math.min(...path).toFixed(1)} to ${Math.max(...path).toFixed(1)} mm change the spectra by ${error(raw)}`);
print(`corrected to 1 mm: ${error(fitted.transformed)}`);
const slip = path.map((mm, i) => (i === 1 ? 10 * mm : mm));
print(`with one path length typed as 10 times what it was: ${error(await fitted.transform(known(slip)))}, and no message`);
```

## PiecewiseDirectStandardization

- Title: PDS: piecewise direct standardization
- Stage: studies
- Purpose: Makes spectra of a second instrument look like those of the first, from a few samples measured on both.
- Use it when: The instruments differ by a small wavelength shift, resolution or gain that varies along the axis. The model stays as it is; the spectra of the second instrument are made to fit it. It learns from the pairs of spectra only, not from reference values.
- Not when: You have fewer than about five samples on both instruments, or no samples in common; then correct slope and bias, or make the model robust. Good agreement on the samples of the fit proves nothing: judge on others.
- Also called: calibration transfer, pds, second instrument, spectrometer, master, slave, primary, secondary, wavelength shift, new instrument, instrument transfer, standardization between instruments
- Needs: second instrument
- On the page: transfer-card
- Compare with: DirectStandardization, SpectralSpaceTransform, correctBias
- Evidence: transfer_patworks.json#transfer[adaptation_PiecewiseDirectStandardization_default]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| windowLength | Points to each side that take part; the default is wide | points | 3 to 10 |
| numComponents | Components of each small model | components | 2 |
| scale | Divides by the standard deviation inside each small model | | false |
| poolingWindow | Neighbouring points that share one small model | points | 1 |
| backgroundCorrection | Allows a constant difference between the instruments | | true |
| storage | How the map is kept in memory | | "dense" |

<!-- expect: error against the first instrument: before \d+\.\d{4}, after \d+\.\d{4} -->
```js
// A second instrument made up from your own spectra: a gain that varies along the axis and an offset.
// With real data: `second` holds the same samples (same ids) measured on the other instrument.
const gain = Array.from(cal.axis, (_, j) => 0.97 + (0.06 * j) / Math.max(1, cal.cols - 1));
const second = pw.addOffset(pw.scaleByFactor(cal, gain), 0.02);
const standards = cal.ids.filter((_, i) => i % 4 === 0); // measured on both
const pds = await pw.piecewiseDirectStandardization({ windowLength: 3, numComponents: 2 }).fit({ primary: cal.select(standards), secondary: second.select(standards) });
const others = cal.ids.filter((_, i) => i % 4 !== 0);
const moved = await pds.transform(second.select(others));
const error = (d) => Math.sqrt(cal.select(others).X.reduce((s, v, k) => s + (v - d.X[k]) ** 2, 0) / d.X.length);
print(`error against the first instrument: before ${error(second.select(others)).toFixed(4)}, after ${error(moved).toFixed(4)} (${standards.length} samples on both)`);
```

## PiecewiseSpectralRegistration

- Title: Align peaks
- Stage: studies
- Purpose: Moves named peaks to their right place and the axis between them in proportion.
- Use it when: The axis is stretched, or bands at its two ends move differently, and every spectrum shows two or more sharp peaks that should stay in one place: Raman above all. You name a window for each peak. Between the peaks the displacement is interpolated, beyond the outer ones it stays constant. Choose peaks of something that is always there, a solvent or a standard. The positions it learns are those of the mean calibration spectrum; as a step of a pipeline it learns them in every fold.
- Not when: A peak is broad, weak or a shoulder, or moves with the content: you would then align the chemistry away. A spectrum without a clear peak in one window is refused by transform; register gives it back empty and says why in anchorStatus; never leave such spectra out unseen. The highest point of noise is a peak too: set minProminence, as the example does. Do not use a peak of the substance you want to predict.
- Also called: warping, shift, alignment, peak, wavenumber calibration, raman, cow, icoshift, stretch
- Needs: nothing
- Compare with: SpectralRegistration, PiecewiseDirectStandardization, plotSpectralRegistration
- Evidence: adaptation_patworks.json#piecewise[oppositeSubchannelShiftsBeatGlobalShiftOnHeldoutSpectra]; adaptation_reference.json#registration.piecewise

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| anchorWindows | A window for each peak, [[from, to], [from, to]], from low to high and without overlap; at least two, each of 3 channels or more | axis units | must be given | wide enough for the peak and its largest shift |
| maxShift | Largest displacement of a peak; as much is cut off at each end of the axis | axis units | 1 | twice the shift you expect |
| polarity | "max" for peaks, "min" for dips; one for all or a list | | "max" | "max" |
| minProminence | How far a peak must stand out from its surroundings; one for all or a list | signal | 0 | 5 times the noise |
| anchorNames | Names for the windows, used in messages | | none | the bands |
| reference | Spectrum whose peaks are the right places; none stands for the mean calibration spectrum | | none | leave out |

<!-- expect: peaks at \S+ and \S+|two separate peaks are needed -->
<!-- expect: spectra with both peaks found: \d+ of \d+|two separate peaks are needed -->
```js
// With your own data write the windows down: anchorWindows: [[985, 1015], [1590, 1620]]. Here the two clearest peaks of the mean are taken.
const [n, p] = [cal.rows, cal.cols];
const mean = Array.from({ length: p }, (_, j) => cal.ids.reduce((sum, _, i) => sum + cal.X[i * p + j], 0) / n);
const half = Math.max(2, Math.round(p / 20));
const height = (j) => mean[j] - Math.max(mean[j - half], mean[j + half]);
const peaks = mean.map((_, j) => j).filter((j) => j >= half && j < p - half && mean[j] === Math.max(...mean.slice(j - half, j + half + 1)) && height(j) > 0);
const [a, b] = peaks.sort((i, j) => height(j) - height(i)).slice(0, 2).sort((i, j) => i - j);
if (b === undefined || b - a <= 2 * half) {
  print("two separate peaks are needed, and the mean spectrum does not have them");
} else {
  const step = Math.abs(cal.axis[p - 1] - cal.axis[0]) / (p - 1);
  const up = (list) => list.sort((x, y) => (x[0] ?? x) - (y[0] ?? y)); // from low to high on a falling axis too
  const windows = up([a, b].map((j) => up([cal.axis[j - half], cal.axis[j + half]])));
  const named = (X) => new pw.Dataset({ ...cal, X, axisUnit: cal.axisUnit || "axis units" });
  const minProminence = Math.min(height(a), height(b)) / 4; // smaller peaks in a window are noise
  const registration = await pw.piecewiseSpectralRegistration({ anchorWindows: windows, maxShift: (half * step) / 2, minProminence }).fit(named(cal.X));
  // An axis that is stretched: half a point one way at the first channel, half a point the other way at the last.
  const at = (i, place) => {
    const j = Math.min(p - 2, Math.max(0, Math.floor(place)));
    return cal.X[i * p + j] + (place - j) * (cal.X[i * p + j + 1] - cal.X[i * p + j]);
  };
  const stretched = named(cal.X.map((_, k) => at(Math.floor(k / p), (k % p) - 0.5 + (k % p) / (p - 1))));
  const [before, after] = [await registration.register(named(cal.X)), await registration.register(stretched)];
  print(`peaks at ${[a, b].map((j) => +cal.axis[j].toFixed(1)).join(" and ")}`);
  print(`spectra with both peaks found: ${after.validRows.filter(Boolean).length} of ${n}`);
  const both = cal.ids.map((_, i) => i).filter((i) => before.validRows[i] && after.validRows[i]);
  const error = (X, Y, cols) => Math.sqrt(both.reduce((sum, i) => sum + X.slice(i * cols, (i + 1) * cols).reduce((s, v, j) => s + (v - Y[i * cols + j]) ** 2, 0), 0) / (both.length * cols)).toFixed(5);
  if (both.length) print(`change of the spectra by the stretch: ${error(stretched.X, cal.X, p)}; once aligned ${error(after.data.X, before.data.X, after.data.cols)}`);
}
```

## SpectralRegistration

- Title: Correct a wavelength shift
- Stage: studies
- Purpose: Finds and removes a constant shift of the axis.
- Use it when: Whole spectra are displaced along the axis by one amount each, in the units of the axis: a Raman laser whose wavelength has drifted moves every band by the same number of cm⁻¹. Each spectrum is moved until its shape agrees best with the mean calibration spectrum; gain and offset do not matter. Give it to the pipeline as a step: calibration, folds and new spectra are then all corrected, each fold by its own mean.
- Not when: The bands are broad, as in NIR: other content or scatter then reads as a shift. The example prints the shifts it finds where there are none; correct only what is clearly larger, and rather against a wavelength standard. A shift that comes from the sample, from its temperature, pH or content, is information that you would remove. A stretched axis needs piecewiseSpectralRegistration. Values at the limit are not found but cut off: raise maxShift.
- Also called: alignment, wavelength shift, wavenumber calibration, laser drift, raman, peak shift, icoshift
- Needs: nothing
- Compare with: PiecewiseSpectralRegistration, PiecewiseDirectStandardization
- Evidence: adaptation_patworks.json#registration[recoversKnownSubchannelShiftsInPhysicalUnits]; adaptation_reference.json#registration.spectral

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| maxShift | Largest shift that is tried, both ways; as much is cut off at each end of the axis | axis units | twice the shift you expect |
| reference | Spectrum to agree with, one value for each channel; none stands for the mean calibration spectrum | | leave out |
| searchPoints | Shifts tried over the whole range before the best is refined; more if a narrow band could lie between two of them | shifts | 21 |
| shiftTolerance | How exactly the best shift is refined | axis units | leave out |

<!-- expect: shifts found where there are none: typically \d+\.\d{3} points, \d+ of \d+ at the limit|\d channels are too few -->
<!-- expect: after half a point of shift: typically \d+\.\d{3} points more or less than before|\d channels are too few -->
```js
const step = Math.abs(cal.axis[cal.cols - 1] - cal.axis[0]) / (cal.cols - 1); // one point; on an uneven axis, the mean
// maxShift is cut off at both ends of the axis, and 3 channels must be left.
const left = (shift) => cal.axis.filter((v) => Math.min(Math.abs(v - cal.axis[0]), Math.abs(v - cal.axis[cal.cols - 1])) > 1.01 * shift).length;
const maxShift = [2, 1.5, 0.75].map((points) => points * step).find((shift) => left(shift) >= 3);
if (!maxShift) {
  print(`${cal.cols} channels are too few: a shift is cut off at both ends of the axis, and 3 channels must be left`);
} else {
  const named = (X) => new pw.Dataset({ ...cal, X, axisUnit: cal.axisUnit || "axis units" }); // the axis must have a unit
  const registration = await pw.spectralRegistration({ maxShift }).fit(named(cal.X));
  const found = await registration.register(named(cal.X)); // nothing has shifted here
  const typical = (values) => (values.map(Math.abs).sort((a, b) => a - b)[Math.floor(values.length / 2)] / step).toFixed(3);
  const limit = found.atBoundary.filter(Boolean).length;
  print(`one point of the axis is ${step.toPrecision(3)} ${cal.axisUnit}`);
  print(`shifts found where there are none: typically ${typical(Array.from(found.shifts))} points, ${limit} of ${cal.rows} at the limit`);
  // Now move every spectrum by half a point: the mean of each two neighbours.
  const moved = await registration.register(named(cal.X.map((v, k) => ((k + 1) % cal.cols ? (v + cal.X[k + 1]) / 2 : v))));
  print(`after half a point of shift: typically ${typical(Array.from(moved.shifts, (v, i) => v - found.shifts[i]))} points more or less than before`);
  print(`channels left: ${moved.data.cols} of ${cal.cols}`);
}
```

## SpectralSpaceTransform

- Title: SST: spectral space transformation
- Stage: studies
- Purpose: Adds to each spectrum of a second instrument the difference that a few components of both instruments show.
- Use it when: Few samples were measured on both instruments, and the difference is simple: a gain, an offset, a small shift. It changes a spectrum only by what those samples show; the rest stays as measured, so that Q can still warn of a new substance. The model stays as it is. It learns from the pairs of spectra only, not from reference values.
- Not when: The samples measured on both are too much alike: the difference is then known at one composition only. Too few components leave a part of the difference, too many follow the noise of those samples: raise numComponents only while the error of other samples falls. There are at most as many as samples. The axis of both instruments must be the same; interpolate first.
- Also called: calibration transfer, sst, instrument, second instrument, spectrometer, master, slave, primary, secondary, new instrument, instrument transfer
- Needs: second instrument
- On the page: transfer-card
- Compare with: PiecewiseDirectStandardization, DirectStandardization, CanonicalCorrelationTransfer
- Evidence: transfer_patworks.json#transfer[adaptation_SpectralSpaceTransform_default]; transfer_reference.json#transfer[synthetic_sst_2_True_False]

## TransferOrthogonalProjection

- Title: TOP
- Stage: studies
- Purpose: Removes from all spectra the directions in which two instruments differ.
- Use it when: You want one model for both instruments, and a few samples were measured on both. The directions are removed from the calibration spectra, the model is fitted again on them, and every new spectrum of either instrument gets the same treatment. It uses no reference values.
- Not when: The model must stay as it is; use PDS or SST. What the content does along those directions is lost too, so RMSECV must not rise much: compare as the example does. "differences" removes more than "means" and so risks more, above all with few samples. A filter fitted once, as here, has seen the spectra of the samples it is judged on; take samples that are not in the calibration if you can.
- Also called: transfer orthogonal projection, calibration transfer, instruments, second instrument, robust, global model, andrew, fearn
- Needs: response, second instrument
- Compare with: EPO, GLSW, DynamicOrthogonalProjection, SpectralSpaceTransform
- Evidence: adaptation_patworks.json#transfer[topDefaultRemovesTheMeanInstrumentDifference]; adaptation_reference.json#transfer.topMeans
- Model: crossValidate

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| basis | "means": the one direction between the mean spectra of the instruments. "differences": the main directions of the differences, sample by sample, their mean included | | "means" |
| numComponents | Directions that are removed. "means" has 1; "differences" takes 2 if you leave it out, at most one for each sample | directions | leave out; 2 or 3 for "differences" |

<!-- expect: without TOP: the second instrument moves a prediction by \d+\.\d{4}; RMSECV \d+\.\d{4} -->
<!-- expect: "means": the second instrument moves a prediction by \d+\.\d{4}; RMSECV \d+\.\d{4} -->
<!-- expect: "differences": the second instrument moves a prediction by \d+\.\d{4}; RMSECV \d+\.\d{4} -->
```js
// A second instrument made up from your own spectra: a gain that varies along the axis and an offset.
// With real data, `there` holds the same samples in the same order, measured on the other instrument.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  return [true, false].map((both) => cal.take(cal.ids.map((_, i) => i).filter((i) => (turn.indexOf(unit[i]) % 3 === 0) === both)));
};
let [here, others] = divide(whole ? cal.groups : cal.ids); // every third sample, or batch where batches are kept whole, is measured on both
if (whole && (here.rows < 3 || !others.rows)) {
  print("too few batches: the samples are divided one by one, which makes every error look too good");
  [here, others] = divide(cal.ids);
}
const there = second(here);
const none = { transform: (rows) => rows };
for (const [name, top] of [["without TOP", null], ['"means"', { basis: "means" }], ['"differences"', { basis: "differences" }]]) {
  const filter = top ? await pw.transferOrthogonalProjection(top).fit({ primary: here, secondary: there }) : none;
  const rows = await filter.transform(cal); // the model is fitted again on these
  const fitted = await template.fit(rows);
  const [a, b] = [await fitted.predict(await filter.transform(others)), await fitted.predict(await filter.transform(second(others)))];
  const shift = a.values.reduce((sum, v, i) => sum + Math.abs(b.values[i] - v), 0) / others.rows;
  const { rmse } = await pw.crossValidate(template, rows, folds);
  print(`${name}: the second instrument moves a prediction by ${shift.toFixed(4)}; RMSECV ${rmse.toFixed(4)}`);
}
```

## MultiwayPCA

- Title: Multiway PCA
- Stage: studies
- Purpose: PCA in which a whole table, such as a batch over time, counts as one sample.
- Use it when: Each sample is a table: a batch with its spectra or sensors over time, or an excitation-emission landscape. Fit it on batches that went well; a new batch then has one T² and one Q. T² rises when it goes further than they did along known ways, as when it is slow; Q when it does what they never did, as a pause or a new band. It suits a look back at finished batches.
- Not when: The batches differ in length: step 5 must mean the same in each, so bring them to the same steps first, over time or over progress. A batch that is still running cannot be judged. Variables in different units must be scaled first; it only centres. Each batch is one sample, however many times it was measured, so ten batches are few. It gives no limits, and Q of the batches in the fit is lower than that of new ones as good.
- Also called: mpca, unfold, batch process, cube, three-way, tensor, nomikos, macgregor, wold, eem, process monitoring, batch monitoring, batch trajectory
- Needs: blocks
- Compare with: PCA, BatchMonitor, MCR
- Evidence: augment_patworks.json#multiway.fit; augment_reference.json#multiway

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components; at most one less than the batches | components | 2 |
| sampleMode | Which dimension of the cube holds the batches, counted from 1 | | 1 |

<!-- expect: 15 batches of 20 steps and \d+ channels: 2 components explain \d+\.\d % -->
<!-- expect: half as fast: T² x \d+\.\d, Q x \d+\.\d -->
<!-- expect: a pause of 4 steps: T² x \d+\.\d, Q x \d+\.\d -->
<!-- expect: a new band at the end: T² x \d+\.\d, Q x \d+\.\d -->
```js
// Batches made up from your first and last spectrum: in 20 steps one turns into the other, in each batch a little faster or slower.
const p = cal.cols;
const [from, to] = [Array.from(cal.X.slice(0, p)), Array.from(cal.X.slice(-p))];
const size = from.reduce((most, v, j) => Math.max(most, Math.abs(to[j] - v)), 0);
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647 - 0.5;
const batch = ({ speed = 1 + 0.3 * random(), pause = 0, band = 0 } = {}) => {
  let done = 0;
  return Array.from({ length: 20 }, (_, time) => {
    if (time < 8 || time >= 8 + pause) done += (speed * (1 - done)) / 6;
    const extra = time > 15 ? band * size : 0;
    return from.map((v, j) => v + done * (to[j] - v) + 0.02 * size * random() + extra * Math.exp(-(((j - 0.6 * p) / (1 + p / 30)) ** 2)));
  });
};
const model = await pw.multiwayPCA({ numComponents: 2 }).fit(Array.from({ length: 15 }, () => batch())); // batches x times x channels
print(`15 batches of 20 steps and ${p} channels: 2 components explain ${(100 * model.explainedVarianceRatio.reduce((a, b) => a + b)).toFixed(1)} %`);
const usual = await model.diagnostics(Array.from({ length: 5 }, () => batch()));
const [t2, q] = [usual.hotellingT2, usual.qResiduals].map((values) => Math.max(...values));
print("against the highest of 5 new batches that went well:");
for (const [name, fault] of [["half as fast", { speed: 0.5 }], ["a pause of 4 steps", { speed: 1, pause: 4 }], ["a new band at the end", { speed: 1, band: 0.1 }]]) {
  const seen = await model.diagnostics([batch(fault)]);
  print(`${name}: T² x ${(seen.hotellingT2[0] / t2).toFixed(1)}, Q x ${(seen.qResiduals[0] / q).toFixed(1)}`);
}
```

## asca

- Title: ASCA
- Stage: studies
- Purpose: Splits the spectra of a designed experiment into the effect of each factor, and shows which bands it moves.
- Use it when: You chose the settings yourself, and want to see what one or two factors do to the whole spectrum. Each combination must be measured equally often, and at least twice, or nothing is left over to compare an effect with. It gives each factor, and the two together, a share of the variation, with scores and loadings; read the bands from the loadings. It uses no reference values.
- Not when: The plan is not balanced, or has more than two factors; it is refused. The share alone proves nothing: a factor that does nothing gets one too, by chance. Shuffle the labels, as the example does; no test is built in. Scans of one sample are not repeats of the run: average them first, or every effect looks sure. Levels count as names: 20, 40 and 60 degrees are three groups, not a line. Correct strong scatter first; it hides small effects.
- Also called: anova simultaneous component analysis, factor effect, designed experiment, permutation, multivariate anova, manova
- Needs: plan
- Compare with: PCA, fitResponseSurface, joinSpectra
- Evidence: augment_patworks.json#doe.asca; augment_reference.json#asca

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numComponents | Scores and loadings kept for each effect; a factor with k levels has at most k - 1. The shares do not change | components | 2 | 2 |
| scale | Divides each channel by its SD, so that weak bands count as much as strong ones, and noise too | | false | false |

<!-- expect: Temperature: 23\.\d % of the variation; shuffled labels give \d\.\d % on average, and as much in [01] of 99 -->
<!-- expect: Supplier: \d\.\d % of the variation; shuffled labels give \d\.\d % on average, and as much in \d+ of 99 -->
```js
// Made-up spectra of 20 runs, two factors with 5 runs in each cell: the temperature moves the first band, the supplier does nothing.
let state = 5;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => random() + random() + random() - 1.5; // SD 0.5
const plan = { Temperature: Array.from({ length: 20 }, (_, i) => (i % 2 ? 40 : 20)), Supplier: Array.from({ length: 20 }, (_, i) => (i % 4 < 2 ? "A" : "B")) };
const X = plan.Temperature.map((degrees) => {
  const [size, other] = [1 + 0.1 * noise(), 0.6 + 0.2 * noise()];
  return Array.from({ length: 60 }, (_, j) => size * Math.exp(-(((j - 29.1 - 0.03 * degrees) / 5) ** 2)) + other * Math.exp(-(((j - 45) / 4) ** 2)) + 0.02 * noise());
});
const result = await pw.doe.asca(X, plan, {});
table(result.summary.map(({ name, df, fractionOfTotal }) => ({ effect: name, df, "share, %": +(100 * fractionOfTotal).toFixed(1) })));
const share = ({ summary }, factor) => 100 * summary.find(({ name }) => name === factor).fractionOfTotal;
for (const [factor, other] of [["Temperature", "Supplier"], ["Supplier", "Temperature"]]) {
  const own = share(result, factor);
  const chance = [];
  for (let k = 0; k < 99; k++) {
    // Shuffled among the runs with the same level of the other factor: that keeps the plan balanced.
    const labels = [...plan[factor]];
    for (let i = labels.length - 1; i > 0; i--) {
      const same = labels.flatMap((_, j) => (j <= i && plan[other][j] === plan[other][i] ? [j] : []));
      const j = same[Math.floor(random() * same.length)];
      [labels[i], labels[j]] = [labels[j], labels[i]];
    }
    chance.push(share(await pw.doe.asca(X, { ...plan, [factor]: labels }, {}), factor));
  }
  const mean = chance.reduce((a, b) => a + b, 0) / chance.length;
  print(`${factor}: ${own.toFixed(1)} % of the variation; shuffled labels give ${mean.toFixed(1)} % on average, and as much in ${chance.filter((v) => v >= own * (1 - 1e-9)).length} of 99`);
}
```

## design

- Title: Plan an experiment
- Stage: studies
- Purpose: Makes the list of runs for a study: factorial, response-surface, mixture or D-optimal.
- Use it when: You choose the settings yourself and want to know the effect of each factor from few runs.
- Not when: The data exist already and the settings were not chosen; then a plan cannot help.
- Also called: doe, factorial, central composite, box behnken, d-optimal, screening, mixture, experiment, runs
- Needs: plan
- Compare with: fitResponseSurface, designSpaceMC
- Evidence: doe_patworks.json#design; doe_reference.json#published.ccdesign3faced

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| family | The kind of plan | | "full-factorial" | "central-composite" for a curved effect |
| numRuns | Runs in all; needed for "d-optimal" and "latin-hypercube" | runs | none | terms + 4 |
| centerPoints | Extra runs in the middle; they show the noise and any curvature | runs | 0 | 3 |
| model | The effects you want to estimate | | "linear" | "quadratic" |
| numStarts (only with family: "d-optimal") | Tries of the search | | 10 | 100 |
| terms | The effects as a table of powers, instead of a name | | none | leave out |
| constraint | A function that keeps the runs you can do | | none | leave out |
| replicates | The whole plan this many times | | 1 | 1 |
| forcedRuns | Runs that must be in the plan, such as runs already done | | none | leave out |
| candidates | "d-optimal": the settings to choose from | | none | leave out |
| generators | "fractional-factorial": which effects share a column, as in "a b ab" | | none | one word per factor |
| mixtureDegree | Steps of the mixture lattice between 0 and 1; narrow bounds need more, or hardly a mixture lies within them | | 3 | 3 |
| avoidDuplicates (only with family: "d-optimal") | Every setting at most once | | true | true |
| maxCandidates | Refuses a longer list of settings | settings | 50000 | 50000 |
| blocks | Day or batch of each run; the order is random inside a block | | none | one label per run |
| hardToChange | Factors changed seldom, such as a temperature. Runs at one setting then share its error: see fitResponseSurface before you trust an interval | | none | names of the factors |
| randomize | Runs in random order | | true | true |

<!-- expect: 18 runs, 10 effects can be estimated -->
```js
// Three factors, curved effects: a faced central composite plan with 4 runs in the middle.
const factors = pw.doe.factorSchema(["Temperature", "pH", "Time"], { bounds: [[20, 80], [4, 8], [10, 50]], units: ["degC", "", "min"] });
const plan = await pw.doe.design(factors, { family: "central-composite", centerPoints: 4, model: "quadratic" });
print(`${plan.physicalRuns.length} runs, ${plan.diagnostics.rank} effects can be estimated`);
table(pw.doe.planRunSheet(plan).runs);
```

## designSpaceMC

- Title: Design space
- Stage: studies
- Purpose: Estimates where all quality limits are met with a stated probability.
- Use it when: You have fitted the results of a plan and must say which settings are safe, not only which are best. For each setting it draws results of a future run, with the scatter left over and the doubt about the model, and counts how often all limits are met at once. Put responses measured on the same runs into one model: their errors are then drawn together. Confirm the chosen region with runs of your own, near its edge too.
- Not when: The model does not follow the data: the probabilities are only as good as its shape and its residual SD; with no spare runs it is refused. They also take each run to have its own error: do not trust them if a factor was set only now and then (hardToChange). A setting whose mean just meets a limit fails about every second time. Settings are taken as held exactly; if yours wander, stay further inside. The whole rectangle is judged, also corners a constraint kept out of the plan.
- Also called: qbd, ich q8, monte carlo, probability, proven acceptable range, specification, robust, operating region
- Needs: plan
- Compare with: desirability, fitResponseSurface, design, designSpace+plotDesignSpace
- Evidence: doe_patworks.json#designSpace.designSpaceJointProbabilityUsesResidualCovariance; doe_reference.json#designSpace[one response, DFE 14, predictive]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| plotFactors | The one or two factors that vary over the map; left out, the first two that are numbers | | none | the two that matter most |
| fixedValues | Settings of the other factors, such as { Time: 30 }; left out, the middle of their range or the first label | | none | where you will run |
| gridSize | Settings along each axis | | 41 | 21 to try, 41 for the report |
| numSimulations | Draws for each setting. With 1000 a probability of 0.9 is good to about 0.01, with 5000 to 0.004 | | 5000 | 1000 to try, 5000 for the report |
| mode | "predictive": one future run meets the limits. "mean": the mean of many runs does, which is a weaker claim | | "predictive" | "predictive" |
| minProbability | Probability a setting must reach to belong to the design space | | 0.9 | what your quality rules ask |
| responseNames | Names of the responses in the result | | none | your names |

<!-- expect: the means meet both limits at 53 % of the settings; a future run does with 90 % probability at 3\d % -->
<!-- expect: at the worst of the settings with good means it does with only 4\d % -->
<!-- expect: "mean" instead of "predictive": 4\d % -->
```js
// Results of 12 runs, a faced central composite plan: yield in % and impurity in %. Limits: at least 86 and at most 1.5.
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const plan = await pw.doe.design(factors, { family: "central-composite", centerPoints: 4, model: "quadratic" });
const results = [[79.7, 1.02], [77, 0.6], [79, 2.05], [85.8, 1.53], [81.9, 0.79], [87.4, 1.81], [85.4, 1.48], [87.9, 1.09], [92.2, 1.2], [91.4, 1.18], [91, 1.09], [91.7, 1.24]];
const model = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, results, { model: "quadratic" }); // results in the order of plan.physicalRuns
const limits = [[86, null], [null, 1.5]]; // null: no limit on that side
const space = await pw.doe.designSpaceMC(model, limits, { gridSize: 21, numSimulations: 1000 });
const { X } = space.meanPredictions;
const good = space.gridTable.flatMap((_, i) => (X[2 * i] >= 86 && X[2 * i + 1] <= 1.5 ? [i] : [])); // settings whose means are inside
print(`the means meet both limits at ${((100 * good.length) / space.gridTable.length).toFixed(0)} % of the settings; a future run does with 90 % probability at ${(100 * space.designSpaceFraction).toFixed(0)} %`);
const { jointProbability: P } = space; // one row for each pH, one column for each Temperature; gridTable runs through the pH first
const worst = Math.min(...good.map((i) => P.X[(i % P.rows) * P.cols + Math.floor(i / P.rows)]));
print(`at the worst of the settings with good means it does with only ${(100 * worst).toFixed(0)} %`);
const mean = await pw.doe.designSpaceMC(model, limits, { gridSize: 21, numSimulations: 1000, mode: "mean" });
print(`"mean" instead of "predictive": ${(100 * mean.designSpaceFraction).toFixed(0)} %`);
table([space.bestOperatingPoint]);
```

## desirability

- Title: Best settings for several goals
- Stage: studies
- Purpose: Turns several responses into one score from 0 to 1, to find the settings that suit all of them.
- Use it when: The goals pull apart, such as yield against impurity, and one setting must be chosen. For each response you say what is not acceptable (0) and what is fully good (1); the score is their geometric mean, so one response that is not acceptable makes the whole 0. Give it predictions of a response surface; doe.optimizeCandidates does that for a list of settings and returns the best.
- Not when: You need to know how sure the result is. The score is what you declared, not a probability; it takes predictions as exact, and the best setting may lie at a limit: use designSpaceMC. Bounds, weights and importance decide as much as the data do: change them within reason and see how far the best setting moves. If all scores are 0, no setting meets all the bounds. Confirm the chosen setting with a few runs.
- Also called: optimise, optimize, derringer, suich, multi response, trade off, optimizeCandidates, best conditions, optimum conditions
- Needs: plan
- Compare with: designSpaceMC, fitResponseSurface
- Evidence: augment_patworks.json#doe.desirability; augment_reference.json#desirability

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| goals | "maximize", "minimize" or "target", one for all responses or one for each | | "maximize" | one for each |
| bounds | One pair for each response, the lower value first. For "maximize" the first scores 0 and the second 1, for "minimize" the other way round, for "target" both score 0 | response units | must be given | the least you accept, the best you hope for |
| targets | For "target": the value that scores 1, between the bounds; null for the others | response units | none | your target |
| weights | Shape of each score: above 1 only values near the good end count, below 1 nearly all acceptable values do | | none | leave out: straight lines |
| importance | How much each response counts in the mean | | none | leave out: all the same |

<!-- expect: equal importance: Temperature \d+, pH \d\.\d: yield \d\d\.\d, impurity \d\.\d\d, score 0\.\d\d -->
<!-- expect: impurity counts three times: Temperature \d+, pH \d\.\d: yield \d\d\.\d, impurity \d\.\d\d, score 0\.\d\d -->
<!-- expect: score 0 at \d+ of 651 settings -->
```js
// Results of 12 runs, a faced central composite plan: yield in % and impurity in %.
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const plan = await pw.doe.design(factors, { family: "central-composite", centerPoints: 4, model: "quadratic" });
const results = [[79.7, 1.02], [77, 0.6], [79, 2.05], [85.8, 1.53], [81.9, 0.79], [87.4, 1.81], [85.4, 1.48], [87.9, 1.09], [92.2, 1.2], [91.4, 1.18], [91, 1.09], [91.7, 1.24]];
const model = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, results, { model: "quadratic" }); // results in the order of plan.physicalRuns
const settings = [];
for (let t = 0; t <= 30; t++) for (let a = 0; a <= 20; a++) settings.push({ Temperature: 20 + 2 * t, pH: 4 + a / 5 });
const { prediction } = await model.predict(settings);
const goals = ["maximize", "minimize"];
const bounds = [[80, 95], [0.5, 1.8]]; // yield: 80 is not acceptable, 95 fully good; impurity: 1.8 is not acceptable, 0.5 fully good
for (const [name, importance] of [["equal importance", undefined], ["impurity counts three times", [1, 3]]]) {
  const { overall } = await pw.doe.desirability(prediction, { goals, bounds, importance });
  const best = overall.reduce((top, v, i) => (v > overall[top] ? i : top), 0);
  const [yields, impurity] = [prediction.X[2 * best], prediction.X[2 * best + 1]];
  print(`${name}: Temperature ${settings[best].Temperature}, pH ${settings[best].pH.toFixed(1)}: yield ${yields.toFixed(1)}, impurity ${impurity.toFixed(2)}, score ${overall[best].toFixed(2)}`);
  if (!importance) print(`score 0 at ${overall.filter((v) => v === 0).length} of ${settings.length} settings`);
}
```

## FactorSchema

- Title: Describe the factors
- Stage: studies
- Purpose: Names the factors of a study, with their ranges, labels and units, for all that follows.
- Use it when: You plan an experiment, or fit the results of one. The ranges decide the most: wide enough that an effect stands out from the noise, narrow enough that a curve of second order can follow it, and possible to run at every corner; what cannot be run goes into the constraint of the plan. A factor is a number, one of a few labels, or a part of a mixture.
- Not when: You cannot set the factor, only watch it, such as room humidity: record it instead. Nothing is said about settings outside the ranges; they are refused, not cut off. Parts of a mixture must sum to one and cannot be changed one at a time: they need the plan "mixture" or "d-optimal", and amounts must be made fractions first. A number of levels, such as 3 speeds, is still a number if the values between them make sense.
- Also called: doe, factors, levels, coding, range, coded units, mixture, categorical
- Needs: plan
- Compare with: design, fitResponseSurface
- Evidence: augment_patworks.json#doe.factorSchema; augment_reference.json#doe.schema

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| types | "continuous" for numbers, "categorical" for labels, "mixture" for parts of a mixture, one for each factor; left out, all are numbers | | none | |
| bounds | Lowest and highest setting of each factor, [null, null] for labels; left out, -1 to 1, and 0 to 1 for a part of a mixture | your units | none | always give them |
| levels | For labels the list of them; for a number the settings a factorial plan uses; null for the others | your units | none | the labels |
| units | Unit of each factor, only written on the run sheet; nothing is converted | | none | your units |
| mixtureGroups | Name of the mixture each part belongs to, "" for the others, if there are several mixtures | | none | leave out for one mixture |

<!-- expect: Dose 3 stands for 1, and Dose 2 for 0; Water stays 0\.7 -->
<!-- expect: Dose 5: Numeric settings must be finite columns in physical bounds -->
<!-- expect: Water 0\.5, Ethanol 0\.4: Mixture fractions in each group must sum to one -->
<!-- expect: \d+ runs, 5 of 5 effects can be estimated -->
```js
// A number, a label and a mixture of two solvents.
const factors = pw.doe.factorSchema(["Dose", "Catalyst", "Water", "Ethanol"], {
  types: ["continuous", "categorical", "mixture", "mixture"],
  bounds: [[1, 3], [null, null], [0.4, 0.8], [0.2, 0.6]],
  levels: [null, ["A", "B", "C"], null, null],
  units: ["g/L", "", "", ""],
});
const [high, middle] = factors.encode([{ Dose: 3, Catalyst: "A", Water: 0.7, Ethanol: 0.3 }, { Dose: 2, Catalyst: "B", Water: 0.5, Ethanol: 0.5 }]); // the units the models work in
print(`Dose 3 stands for ${high.Dose}, and Dose 2 for ${middle.Dose}; Water stays ${high.Water}`);
for (const [name, run] of [["Dose 5", { Dose: 5, Catalyst: "A", Water: 0.5, Ethanol: 0.5 }], ["Water 0.5, Ethanol 0.4", { Dose: 2, Catalyst: "A", Water: 0.5, Ethanol: 0.4 }]]) {
  try {
    factors.encode([run]);
  } catch (error) {
    print(`${name}: ${error.message}`);
  }
}
const plan = await pw.doe.design(factors, { family: "d-optimal", numRuns: 10, mixtureDegree: 5 }); // fifths of the mixture: with the thirds it takes by itself, a single mixture lies within these bounds
print(`${plan.physicalRuns.length} runs, ${plan.diagnostics.rank} of ${plan.diagnostics.numTerms} effects can be estimated`);
table(pw.doe.planRunSheet(plan).runs);
```

## fitResponseSurface

- Title: Response surface
- Stage: studies
- Purpose: Fits a plane or a curved surface to the results of a plan, and predicts other settings with their error.
- Use it when: The runs of a plan are done and you want to know what each factor does, and the result at settings you did not run. Take "quadratic" if a best setting may lie inside the ranges; the plan must allow it, as a central composite does. Compare the residual SD with the SD of repeated runs: much larger means that the shape is wrong. Predictions come with an interval, for the mean or for one new run.
- Not when: The results are in the order you made the runs: they must stand in the order of plan.physicalRuns, and nothing warns; doe.joinSpectra sorts them. With as many terms as runs the fit is perfect and proves nothing: there is no SD and no interval. Differences between days are not fitted; add them as a factor. A factor set only now and then (hardToChange) gives runs that share an error: intervals are then too narrow, without a warning; use a mixed model. Coefficients are per half range, not per unit.
- Also called: rsm, quadratic, doe, interaction, regression, optimum, lack of fit, polynomial
- Needs: plan
- Compare with: design, designSpaceMC, desirability, MLR
- Evidence: augment_patworks.json#doe.surface; augment_reference.json#doe.coefficients

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| model | "linear": each factor alone. "interactions": also each pair together. "quadratic": also curves | | "linear" | the model of the plan |
| terms | The effects as a table of powers, one row for each effect and one column for each factor, instead of a name | | none | leave out |

<!-- expect: linear: residual SD 5\.57 with 9 spare runs -->
<!-- expect: quadratic: residual SD 0\.55 with 6 spare runs -->
<!-- expect: the 4 repeated runs alone: SD 0\.51 -->
<!-- expect: Temperature 55, pH 6\.4: \d\d\.\d; the mean lies between \d\d\.\d and \d\d\.\d, one new run between \d\d\.\d and \d\d\.\d -->
```js
// Yields in % of 12 runs, a faced central composite plan of which the last 4 are the same run in the middle.
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const plan = await pw.doe.design(factors, { family: "central-composite", centerPoints: 4, model: "quadratic" });
const yields = [79.7, 77, 79, 85.8, 81.9, 87.4, 85.4, 87.9, 92.2, 91.4, 91, 91.7]; // in the order of plan.physicalRuns
let surface = null;
for (const model of ["linear", "quadratic"]) {
  surface = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, yields, { model });
  print(`${model}: residual SD ${Math.sqrt(surface.residualVariance[0]).toFixed(2)} with ${surface.dfe} spare runs`);
}
const middle = yields.slice(-4);
const mean = middle.reduce((a, b) => a + b, 0) / 4;
print(`the 4 repeated runs alone: SD ${Math.sqrt(middle.reduce((sum, v) => sum + (v - mean) ** 2, 0) / 3).toFixed(2)}`);
table(surface.termNames.map((effect, i) => ({ effect, "yield, % per half range": +surface.coefficients.X[i].toFixed(2) })));
const at = [{ Temperature: 55, pH: 6.4 }];
const [ofMean, ofRun] = [await surface.predict(at), await surface.predict(at, { interval: "prediction" })];
const range = ({ lower, upper }) => `between ${lower.X[0].toFixed(1)} and ${upper.X[0].toFixed(1)}`;
print(`Temperature 55, pH 6.4: ${ofMean.prediction.X[0].toFixed(1)}; the mean lies ${range(ofMean)}, one new run ${range(ofRun)}`);
```

## joinSpectra

- Title: Run sheet, and spectra by run
- Stage: studies
- Purpose: Writes the list of runs in the order to make them, and puts what you measured back into the order of the plan.
- Use it when: A plan goes to the laboratory and its spectra or results come back. doe.planRunSheet gives the sheet, with a RunID for each run; doe.exportPlan writes it as CSV or JSON. Give each measurement its RunID and join by it: the runs are made in random order, but asca and fitResponseSurface expect the order of the plan. It also takes a table with one column, such as a yield.
- Not when: Runs are missing or were added: both are refused. asca needs the whole plan, but fitResponseSurface takes any list of runs, so give it those you have. A run measured twice is refused too, unless you ask for the mean; scans of one sample are averaged that way, but a run made again is a run of its own and belongs in the plan as a replicate. Do not sort the sheet to save work: the random order keeps drift apart from the factors.
- Also called: doe, export, plan, run order, randomise, randomize, planRunSheet, exportPlan, csv, run id, merge
- Needs: plan
- Compare with: design, asca, fitResponseSurface
- Evidence: augment_patworks.json#doe.join; augment_reference.json#doe.runSheet

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| replicates | What to do with a run measured more than once: "error" refuses it, "mean" averages its spectra | | "error" | "error"; "mean" for scans of one sample |

<!-- expect: joined by RunID: 0\.\d{3} per half range of Temperature, -?0\.\d{3} of pH; as measured: -?0\.\d{3} and -?0\.\d{3} -->
<!-- expect: a run scanned twice: Choose an explicit measurement replicate policy for duplicate IDs -->
<!-- expect: with "mean": 8 spectra, of which 1 is a mean of two -->
```js
// Eight runs. The made-up spectra come in the order the runs were made; the temperature raises their only band, the pH does nothing.
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const plan = await pw.doe.design(factors, { family: "full-factorial", replicates: 2 });
const { runs } = pw.doe.planRunSheet(plan); // the sheet for the laboratory
table(runs);
const ids = runs.map(({ RunID }) => RunID);
const spectra = runs.map(({ Temperature }, i) => Array.from({ length: 50 }, (_, j) => (1 + Temperature / 100) * Math.exp(-(((j - 25) / 6) ** 2)) + 0.01 * Math.sin(7 * i + j)));
const joined = await pw.doe.joinSpectra(plan, ids, spectra);
const effects = async (heights) => (await pw.doe.fitResponseSurface(factors, plan.physicalRuns, heights)).coefficients.X; // the mean, then each factor
const right = await effects(runs.map((_, i) => joined.X[50 * i + 25]));
const wrong = await effects(spectra.map((row) => row[25]));
print(`joined by RunID: ${right[1].toFixed(3)} per half range of Temperature, ${right[2].toFixed(3)} of pH; as measured: ${wrong[1].toFixed(3)} and ${wrong[2].toFixed(3)}`);
const [twice, both] = [[...ids, ids[0]], [...spectra, spectra[0].map((v) => v + 0.01)]];
await pw.doe.joinSpectra(plan, twice, both, { replicates: "error" }).catch((error) => print(`a run scanned twice: ${error.message}`));
const { rows, info } = await pw.doe.joinSpectra(plan, twice, both, { replicates: "mean" });
print(`with "mean": ${rows} spectra, of which ${info.replicateCounts.filter((n) => n === 2).length} is a mean of two`);
```

## modelMatrix

- Title: Judge a plan before running it
- Stage: studies
- Purpose: Tells which effects a plan can estimate, which it mixes up, and how sure its predictions will be.
- Use it when: The plan is made and the runs are not. Look first whether all effects can be estimated; if not, aliasDirections names those that cannot be told apart. Then compare plans by the variance of a prediction at settings that matter to you: its root, times the SD of repeated runs, is the SD of the predicted mean. A leverage near 1 marks a run on which the model leans alone: if it goes wrong, nothing shows it.
- Not when: You ask how small an effect the plan will find. That depends on the noise, which a plan does not know: no power is computed. All figures hold for the effects you named, and none warns of one you left out: a two-level plan looks perfect for "interactions" and says nothing of a curve. For parts of a mixture a high condition number is usual.
- Also called: doe, d-efficiency, aliasing, alias, confounding, power, leverage, resolution, rank, diagnostics, prediction variance
- Needs: plan
- Script name: doe.diagnostics
- Compare with: design, fitResponseSurface
- Evidence: augment_reference.json#doe.diagnostics; augment_reference.json#doe.aliased

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| predictionRuns | Settings at which you want the variance of a prediction, in units of the variance of one run | | none | the middle and the corners |

<!-- expect: two levels and 3 runs in the middle: 7 runs, 5 of 6 effects; cannot be told apart: Temperature\^2, pH\^2 -->
<!-- expect: central composite: 12 runs, 6 of 6 effects; variance in the middle 0\.21, in a corner 0\.79 -->
```js
// Can two plans for two factors estimate curves?
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const plans = [["two levels and 3 runs in the middle", { family: "full-factorial", centerPoints: 3 }], ["central composite", { family: "central-composite", centerPoints: 4 }]];
for (const [name, options] of plans) {
  const plan = await pw.doe.design(factors, { ...options, model: "quadratic" });
  const found = await pw.doe.diagnostics(plan);
  const effects = `${name}: ${plan.physicalRuns.length} runs, ${found.rank} of ${found.numTerms} effects`;
  if (!found.isFullRank) {
    const { X, cols } = found.aliasDirections;
    print(`${effects}; cannot be told apart: ${found.termNames.filter((_, i) => X.slice(i * cols, (i + 1) * cols).some((v) => Math.abs(v) > 1e-9)).join(", ")}`);
    continue;
  }
  const { predictionVariance } = await pw.doe.diagnostics(plan, { predictionRuns: [{ Temperature: 50, pH: 6 }, { Temperature: 80, pH: 8 }] });
  print(`${effects}; variance in the middle ${predictionVariance[0].toFixed(2)}, in a corner ${predictionVariance[1].toFixed(2)}`);
}
```

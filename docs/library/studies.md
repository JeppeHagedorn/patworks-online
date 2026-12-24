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
- Use it when: You want the correction of correctBias as one model: it takes spectra, predicts with the model inside, which stays as it is, and corrects the result. Its statistics hold the line, the residuals and the weight of each new sample. A weight near 0 with "robust" points to a wrong reference value: have it measured again before you leave it out.
- Not when: See correctBias: it learns from the reference values of the new samples, so judge it on others. Do not count on "robust" when a slope is fitted: the line is fitted against the reference values, and a wrong one far outside the others pulls the line to itself, and then looks right. In the example compare the weight it gets with and without a slope. Plot prediction against reference first.
- Also called: slope, bias, offset, adjust, recalibrate, robust, outlier, wrong reference value
- Needs: response, second instrument
- Script name: biasCorrected
- Compare with: correctBias, PiecewiseDirectStandardization, DomainInvariantPLS
- Evidence: plsfam_patworks.json#bias[robust down-weights an isolated outlier]; plsfam_reference.json#bias.cases

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| useSlope | true corrects slope and bias, false the bias only | | false below about ten samples |
| method | "robust" gives samples far from the line less weight | | "robust" if a reference value may be wrong, with useSlope: false |
| minSamples | A slope from fewer samples gives a warning; it is still fitted | samples | 10 |
| maxIterations (only with method: "robust") | Most rounds of weighing | rounds | leave out |
| tolerance (only with method: "robust") | It stops when the line changes by less than this | | leave out |

<!-- expect: bias only, least-squares: error of the others \d+\.\d{4} -->
<!-- expect: bias only, robust: error of the others \d+\.\d{4}; weight of the wrong one 0\.\d\d -->
<!-- expect: slope and bias, robust: error of the others \d+\.\d{4}; weight of the wrong one [01]\.\d\d -->
```js
// Every fourth sample is new and has a reference value, every fourth judges, the rest is the calibration.
// The second instrument is made up from your own spectra: a gain that varies along the axis and an offset.
const second = (rows, y = rows.y) => new pw.Dataset({ ...rows, y, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  return [[0, 1], [2], [3]].map((places) => cal.take(cal.ids.map((_, i) => i).filter((i) => places.includes(turn.indexOf(unit[i]) % 4))));
};
const batches = whole ? divide(cal.groups) : [];
const enough = batches.length > 0 && batches.every((part) => part.rows > 2);
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes every error look too good");
const [calibration, few, judges] = (enough ? batches : divide(cal.ids)).map((part, k) => (k === 2 ? second(part) : part));
const fitted = await pw.pipeline(pw.pls({ components: Math.max(1, Math.min(4, cal.cols - 2, calibration.rows - 2)) })).fit(calibration);
// One reference value is wrong: too high by twice the range of the calibration.
const wrong = few.y.map((v, i) => (i === 1 ? v + 2 * (Math.max(...calibration.y) - Math.min(...calibration.y)) : v));
for (const useSlope of [false, true]) {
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

- Title: CLS
- Stage: studies
- Purpose: Estimates amounts from known pure spectra or known compositions.
- Also called: classical least squares beer lambert indirect iot pure component mixture
- Needs: pure spectra

## correctBias

- Title: Correct slope and bias
- Stage: studies
- Purpose: Estimates slope and bias on a few new references and corrects the predictions.
- Use it when: A model goes to another instrument, season or raw material, the new spectra keep their shape, and a few new samples have reference values. It fits a line, prediction against reference, and corrects every later prediction with it. The model stays as it is. With few samples correct the bias only, and only if it is larger than chance explains; the example prints both.
- Not when: The new samples are few or alike in content: a slope then follows their errors and can do great harm. The predictions scatter more than before: a line cannot mend that. The error on the samples of the correction is too good, for they made the line; judge on others. The spectra stay as they were, so T² and Q go on warning. Correcting again and again hides drift; note every correction.
- Also called: slope, bias, offset, adjust, update, recalibrate, new batch, skew, monitoring of a calibration
- Needs: response, second instrument
- Compare with: BiasCorrectedRegressor, PiecewiseDirectStandardization, DynamicOrthogonalProjection, DomainInvariantPLS
- Evidence: plsfam_patworks.json#bias[independent model predictions]; plsfam_reference.json#bias.cases

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| useSlope | true corrects slope and bias, false the bias only | | true | false below about ten samples |
| method | "robust" gives samples far from the line less weight | | "least-squares" | "least-squares" |
| minSamples | A slope from fewer samples gives a warning; it is still fitted | samples | 3 | 10 |
| maxIterations (only with method: "robust") | Most rounds of weighing | rounds | 100 | leave out |
| tolerance (only with method: "robust") | It stops when the line changes by less than this | | 1e-10 | leave out |

<!-- expect: \d+ samples of the second instrument have reference values; judged on \d+ others -->
<!-- expect: bias of those samples -?\d+\.\d{4}; chance alone explains up to \d+\.\d{4} -->
<!-- expect: error of the others \d+\.\d{4}; bias corrected \d+\.\d{4}; slope and bias corrected \d+\.\d{4} -->
```js
// Every fourth sample is new and has a reference value, every fourth judges, the rest is the calibration.
// The second instrument is made up from your own spectra: a gain that varies along the axis, an offset, and half a point of shift.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * ((k + 1) % rows.cols ? (v + rows.X[k + 1]) / 2 : v)) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  return [[0, 1], [2], [3]].map((places) => cal.take(cal.ids.map((_, i) => i).filter((i) => places.includes(turn.indexOf(unit[i]) % 4))));
};
const batches = whole ? divide(cal.groups) : [];
const enough = batches.length > 0 && batches.every((part) => part.rows > 2);
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes every error look too good");
const [calibration, few, judges] = (enough ? batches : divide(cal.ids)).map((part, k) => (k ? second(part) : part));
const fitted = await pw.pipeline(pw.pls({ components: Math.max(1, Math.min(4, cal.cols - 2, calibration.rows - 2)) })).fit(calibration);
const errors = async (model, rows) => (await model.predict(rows)).values.map((v, i) => v - rows.y[i]);
const rmse = async (model) => Math.sqrt((await errors(model, judges)).reduce((sum, e) => sum + e * e, 0) / judges.rows).toFixed(4);
const found = await errors(fitted, few);
const bias = found.reduce((sum, e) => sum + e, 0) / few.rows;
const sd = Math.sqrt(found.reduce((sum, e) => sum + (e - bias) ** 2, 0) / (few.rows - 1));
const more = 1 / (few.rows - 1);
const t = 1.96 + 2.37 * more + 2.82 * more ** 2 + 2.56 * more ** 3; // Student's t for 95 %, near enough from 3 samples on
print(`${few.rows} samples of the second instrument have reference values; judged on ${judges.rows} others`);
print(`bias of those samples ${bias.toFixed(4)}; chance alone explains up to ${((t * sd) / Math.sqrt(few.rows)).toFixed(4)}`);
const [offset, line] = [await pw.correctBias(fitted, few, { useSlope: false }), await pw.correctBias(fitted, few)];
print(`error of the others ${await rmse(fitted)}; bias corrected ${await rmse(offset.model)}; slope and bias corrected ${await rmse(line.model)}`);
```

## DomainInvariantPLS

- Title: di-PLS
- Stage: studies
- Purpose: Fits PLS so that unlabelled spectra from the new conditions look the same to it.
- Use it when: You have spectra from the new instrument, season or plant but no reference values for them. It learns from the calibration, its references, and the new spectra without references; no sample need be measured twice. Compare it with regularization 0, which only gives each set its own mean: on the beer spectra that is nearly all of the gain.
- Not when: The new spectra have another mean content than the calibration: the model predicts the calibration's mean content for their mean spectrum, and that difference becomes a bias of every prediction. It cannot see this without references; measure a few. So never fit it again on the latest spectra of a process: a real change of the mean content would vanish. The size of the penalty depends on the units of the spectra, so 1 can mean nothing for absorbance.
- Also called: domain adaptation, unlabelled, unsupervised, transfer, shift, domain invariant, nikzad
- Needs: response, second instrument
- Compare with: PLS, correctBias, DynamicOrthogonalProjection
- Evidence: regressors_patworks.json#diPls[one component matches the direct covariance solve]; regressors_patworks.json#diPls[zero penalty recovers source PLS]
- Time: 7 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| components | Latent variables | components | as many as your PLS model has |
| regularization | Weight of the penalty on directions whose variance differs between the two sets, in the units of the spectra | | 0, then factors of 10 until something changes |
| preprocessing | Steps before the model, fitted on the calibration and applied to both sets | | the steps of your PLS model |

<!-- expect: mean content: calibration -?\d+\.\d{4}, new spectra -?\d+\.\d{4} -->
<!-- expect: PLS as it is: error \d+\.\d{4} -->
<!-- expect: di-PLS, regularization 0: error \d+\.\d{4} -->
```js
// Every fourth sample is new and has no reference value, every fourth judges, the rest is the calibration.
// The second instrument is made up from your own spectra: a gain that varies along the axis and an offset.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * v) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  return [[0, 1], [2], [3]].map((places) => cal.take(cal.ids.map((_, i) => i).filter((i) => places.includes(turn.indexOf(unit[i]) % 4))));
};
const batches = whole ? divide(cal.groups) : [];
const enough = batches.length > 0 && batches.every((part) => part.rows > 2);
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

- Title: PACLS
- Stage: studies
- Purpose: CLS with extra residual shapes for what the pure spectra do not cover.
- Also called: augmented classical least squares interference
- Needs: response

## SBC

- Title: SBC: calibration without references
- Stage: studies
- Purpose: Builds a model from the pure response and measured noise.
- Also called: science based calibration marbach noise
- Needs: pure spectra

## CanonicalCorrelationTransfer

- Title: CCA transfer
- Stage: studies
- Purpose: Rewrites the spectra of a second instrument with a few components of the first, from samples measured on both.
- Use it when: You have few samples measured on both instruments, and a handful of components describes all your spectra. It makes the spectra of the second instrument fit the model you have; the model is not fitted again. It uses no reference values. With all canonical pairs it is a regression from the PCA scores of one instrument to those of the other, so compare it with SST, which is simpler.
- Not when: The samples measured on both do not show all that varies later. Every corrected spectrum is their mean plus numComponents of their components; the rest is lost, the noise but also a new substance, and with it most of the Q residual that should warn of it. The example prints how much is lost even without a second instrument. Good agreement on the samples of the fit proves nothing: judge on others.
- Also called: calibration transfer, canonical correlation, instrument, second instrument, standardization, master, slave, primary, secondary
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
const unit = whole ? cal.groups : cal.ids; // every third sample, or batch where batches are kept whole, is measured on both
const turn = [...new Set(unit)];
const [here, others] = [true, false].map((both) => cal.take(cal.ids.map((_, i) => i).filter((i) => (turn.indexOf(unit[i]) % 3 === 0) === both)));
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
- Also called: calibration transfer, ds, instrument, second instrument, spectrometer, master, slave, primary, secondary, wang, kowalski
- Needs: second instrument
- On the page: transfer-card
- Compare with: PiecewiseDirectStandardization, SpectralSpaceTransform, correctBias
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

<!-- expect: \d+ calibration samples, \d+ new ones with reference values, judged on \d+ others -->
<!-- expect: without DOP: error \d+\.\d{4} -->
<!-- expect: 1 direction: error \d+\.\d{4} -->
```js
// Every fourth sample is new and has a reference value, every fourth judges, the rest is the calibration.
// The new conditions are made up from your own spectra: a gain that varies along the axis, an offset, and half a point of shift.
const second = (rows) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => 0.02 + (0.98 + (0.04 * (k % rows.cols)) / rows.cols) * ((k + 1) % rows.cols ? (v + rows.X[k + 1]) / 2 : v)) });
const divide = (unit) => {
  const turn = [...new Set(unit)];
  return [[0, 1], [2], [3]].map((places) => cal.take(cal.ids.map((_, i) => i).filter((i) => places.includes(turn.indexOf(unit[i]) % 4))));
};
const batches = whole ? divide(cal.groups) : [];
const enough = batches.length > 0 && batches.every((part) => part.rows > 2);
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes every error look too good");
const [calibration, few, judges] = (enough ? batches : divide(cal.ids)).map((part, k) => (k ? second(part) : part));
print(`${calibration.rows} calibration samples, ${few.rows} new ones with reference values, judged on ${judges.rows} others`);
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
- Use it when: The temperature of every spectrum is known, and bands move or widen with it. It learns how the components change with temperature from a designed set: a few samples, each measured at every one of three or more temperatures. It uses no reference values. Any other measured quantity will do in place of temperature: pressure, flow, moisture. EPO and GLSW need no thermometer for new spectra but only remove fixed directions.
- Not when: The temperature is not measured, or not that of the sample: the example shows what an error of 5 degrees costs. The samples of the design must show everything that varies later, and the design must span the temperatures of use; outside it the curve is a guess. Prepare solutions afresh or keep them closed: evaporation during the design would be learned as temperature. Correct the calibration spectra too, unless they were all taken at the reference temperature.
- Also called: loading space standardization, temperature, pressure, moisture, external influence, chen, morris, martin
- Needs: temperatures
- Compare with: EPO, GLSW, DynamicOrthogonalProjection
- Evidence: adaptation_patworks.json#lss[correctionRemovesTheTemperatureBiasOfAPLSModel]; adaptation_reference.json#lss.expected

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components of the design. Nothing is centred, so the mean spectrum counts as one | components | the independent contributions to your spectra, the mean spectrum counted among them |
| polynomialOrder | Curve of each loading over the temperature: 1 straight, 2 bent; needs one more temperature than this | | 2 |
| referenceTemperature | Temperature the spectra are turned into; none stands for the middle one of the design | temperature | that of your calibration spectra |
| extrapolation | Outside the temperatures of the design: "error" refuses, "warn" and "allow" go on along the curve | | "error" |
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
const unit = whole ? cal.groups : cal.ids; // every third sample, or batch where batches are kept whole, is in the design
const turn = [...new Set(unit)];
const [few, others] = [true, false].map((design) => cal.take(cal.ids.map((_, i) => i).filter((i) => (turn.indexOf(unit[i]) % 3 === 0) === design)));
const levels = [20, 30, 40, 50];
const sampleIds = levels.flatMap(() => few.ids);
const temperature = levels.flatMap((degrees) => few.ids.map(() => degrees));
const about = { name: "design", axis: cal.axis, roles: sampleIds.map(() => "calibration"), sourceRows: sampleIds.map((_, i) => i), y: new Float64Array(sampleIds.length).fill(NaN) };
const design = new pw.Dataset({ ...about, X: Float64Array.from(levels.flatMap((degrees) => Array.from(at(few, degrees)))), ids: sampleIds.map((id, i) => `${id}, ${temperature[i]} degrees`) });
const warm = new pw.Dataset({ ...others, X: at(others, 45) });
const error = (rows) => Math.sqrt(others.X.reduce((sum, v, k) => sum + (v - rows.X[k]) ** 2, 0) / others.X.length).toFixed(4);
print(`45 degrees change the other samples by ${error(warm)} against 30 degrees; corrected with`);
const most = Math.min(3, few.rows, p);
for (let numComponents = 1; numComponents <= most; numComponents++) {
  const lss = await pw.loadingSpaceStandardization({ numComponents, referenceTemperature: 30 }).fit(design, { sampleIds, temperature });
  const wrong = numComponents === most ? `; if the thermometer reads 5 degrees too low, ${error(await lss.transform(warm, { temperature: 40 }))}` : "";
  print(`${numComponents} component${numComponents > 1 ? "s" : ""}: ${error(await lss.transform(warm, { temperature: 45 }))}${wrong}`);
}
```

## MetadataFunctionTransformer

- Title: Your own correction function
- Stage: studies
- Purpose: Applies a function of yours to the spectra, with values that belong to each of them.
- Use it when: A correction follows from something you know about each spectrum and not from the calibration: a path length, a dilution, a blank measured beside it. The function gets the spectra and the values you name, and gives back as many spectra. It learns nothing. The helpers "scaleByFactor", "addOffset", "subtractReference" and "divideByReference" are ready made.
- Not when: The correction needs the calibration, as MSC does: use a step of the pipeline, which cross-validation fits again in each fold. This is no step: apply it before the model is fitted and before every prediction, or the two do not match. Nobody checks that the values stand in the order of the spectra; in the example the wrong order gives no message. Test the function with checkMetadataFunction first.
- Also called: custom function, javascript, path length, dilution, blank, background, user function
- Needs: own function
- Script name: metadataFunction
- Compare with: checkMetadataFunction, SNV, MSC
- Evidence: adaptation_patworks.json#metadata.helpers; adaptation_patworks.json#metadata.validation

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| func | Your function, (spectra, values) => spectra, or the name of a helper; must be given | | "scaleByFactor" |
| metadataFields | Names of the values the function gets; a helper wants "factor", "offset" or "reference" | | the names your function uses |
| validate | true checks that the spectra are numbers and have the channels of the calibration; false hands them on unseen | | true |

<!-- expect: path lengths from 0\.9 to 1\.1 mm change the spectra by \d+\.\d{4} -->
<!-- expect: corrected to 1 mm: 0\.0000 -->
<!-- expect: path lengths in the wrong order: \d+\.\d{4}, and no message -->
```js
// Path lengths made up for your spectra; with real data `raw` is what you measured and `path` what you know.
const path = cal.ids.map((_, i) => 0.9 + 0.02 * ((i * 7) % 11));
const raw = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => v * path[Math.floor(k / cal.cols)]) });
const perMillimetre = (rows, { path }) => {
  if (path?.length !== rows.rows) throw new Error("one path length for each spectrum, please");
  return { rows: rows.rows, cols: rows.cols, X: rows.X.map((v, k) => v / path[Math.floor(k / rows.cols)]) };
};
const correction = pw.metadataFunction({ func: perMillimetre, metadataFields: ["path"] }).fit(raw);
const error = (rows) => Math.sqrt(cal.X.reduce((sum, v, k) => sum + (v - rows.X[k]) ** 2, 0) / cal.X.length).toFixed(4);
print(`path lengths from ${Math.min(...path).toFixed(1)} to ${Math.max(...path).toFixed(1)} mm change the spectra by ${error(raw)}`);
print(`corrected to 1 mm: ${error(correction.transform(raw, { metadata: { path } }))}`);
print(`path lengths in the wrong order: ${error(correction.transform(raw, { metadata: { path: [...path].reverse() } }))}, and no message`);
```

## PiecewiseDirectStandardization

- Title: PDS: piecewise direct standardization
- Stage: studies
- Purpose: Makes spectra of a second instrument look like those of the first, from a few samples measured on both.
- Use it when: The instruments differ by a small wavelength shift, resolution or gain that varies along the axis.
- Not when: You have fewer than about five samples on both instruments, or no samples in common; then correct slope and bias, or make the model robust.
- Also called: calibration transfer, pds, second instrument, spectrometer, master, slave, primary, secondary, wavelength shift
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
- Use it when: The axis is stretched, or bands at its two ends move differently, and every spectrum shows two or more sharp peaks that should stay in one place: Raman above all. You name a window for each peak. Between the peaks the displacement is interpolated, beyond the outer ones it stays constant. Choose peaks of something that is always there, a solvent or a standard. The positions it learns are those of the mean calibration spectrum.
- Not when: A peak is broad, weak or a shoulder, or moves with the content: you would then align the chemistry away. A spectrum without a clear peak in one window is refused by transform; register gives it back empty and says why in anchorStatus; never leave such spectra out unseen. The highest point of noise is a peak too: set minProminence, as the example does. Do not use a peak of the substance you want to predict.
- Also called: warping, shift, alignment, peak, wavenumber calibration, raman, cow, icoshift, stretch
- Needs: nothing
- Compare with: SpectralRegistration, PiecewiseDirectStandardization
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
- Use it when: Whole spectra are displaced along the axis by one amount each, in the units of the axis: a Raman laser whose wavelength has drifted moves every band by the same number of cm⁻¹. Each spectrum is moved until its shape agrees best with the mean calibration spectrum; gain and offset do not matter. Correct the calibration too, fit the model on it, and correct every new spectrum with the same fitted registration.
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
if (cal.cols < 5) {
  print(`${cal.cols} channels are too few: maxShift is cut off at both ends, and 3 channels must be left`);
} else {
  const step = Math.abs(cal.axis[cal.cols - 1] - cal.axis[0]) / (cal.cols - 1);
  const named = (X) => new pw.Dataset({ ...cal, X, axisUnit: cal.axisUnit || "axis units" }); // the axis must have a unit
  const registration = await pw.spectralRegistration({ maxShift: Math.min(2, (cal.cols - 3) / 2) * step }).fit(named(cal.X));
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
- Also called: calibration transfer, sst, instrument, second instrument, spectrometer, master, slave, primary, secondary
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
const unit = whole ? cal.groups : cal.ids; // every third sample, or batch where batches are kept whole, is measured on both
const turn = [...new Set(unit)];
const [here, others] = [true, false].map((both) => cal.take(cal.ids.map((_, i) => i).filter((i) => (turn.indexOf(unit[i]) % 3 === 0) === both)));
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
- Purpose: PCA of a data cube, unfolded: batches x time x variables.
- Also called: mpca unfold batch process cube nomikos
- Needs: blocks

## asca

- Title: ASCA
- Stage: studies
- Purpose: Splits designed spectra into the effects of the factors.
- Also called: anova simultaneous component analysis factor effect designed experiment
- Needs: plan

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
| mixtureDegree | Steps of the mixture lattice | | 3 | 3 |
| avoidDuplicates (only with family: "d-optimal") | Every setting at most once | | true | true |
| maxCandidates | Refuses a longer list of settings | settings | 50000 | 50000 |
| blocks | Day or batch of each run; the order is random inside a block | | none | one label per run |
| hardToChange | Factors changed seldom, such as a temperature | | none | names of the factors |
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
- Also called: qbd ich q8 monte carlo probability proven acceptable range
- Needs: plan

## desirability

- Title: Best settings for several goals
- Stage: studies
- Purpose: Weighs several responses into one number and finds the best settings.
- Also called: optimise optimize derringer multi response
- Needs: plan

## FactorSchema

- Title: Describe the factors
- Stage: studies
- Purpose: Names factors, ranges and levels for a plan.
- Also called: doe factors levels coding
- Needs: plan

## fitResponseSurface

- Title: Response surface
- Stage: studies
- Purpose: Fits a quadratic model to the results of a plan.
- Also called: rsm quadratic doe interaction
- Needs: plan

## joinSpectra

- Title: Run sheet, and spectra by run
- Stage: studies
- Purpose: Writes the list of runs and joins spectra to them.
- Also called: doe export plan run order randomise
- Needs: plan
- Script name: doe.planRunSheet

## modelMatrix

- Title: Judge a plan before running it
- Stage: studies
- Purpose: Gives leverage, efficiency and correlated terms of a plan.
- Also called: doe d-efficiency aliasing power leverage
- Needs: plan
- Script name: doe.diagnostics

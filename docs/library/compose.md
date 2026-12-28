# Steps in branches, steps by name, and augmentation

## Transformer

- Title: Any step by its PATworks name
- Stage: preprocess
- Purpose: Makes a step from the name and option names used in MATLAB.
- Use it when: You carry a script over from PATworks in MATLAB, or take the name of a step from a list or a table. It takes any preprocessing step that is ported, also inside branches.
- Not when: You write a new script: pw.savgol() and the like are easier to read, and a wrong name stops the script at that line. This one finds a wrong name only when the step is fitted. A wrong option shows up only then in most of those functions too; pw.snv() and some others refuse it at once.
- Also called: matlab, name, generic, transformer, port
- Needs: nothing
- Script name: step
- Compare with: fitSteps, Pipeline
- Evidence: check_compose.mjs[pw.step takes PATworks' spelling of the options, in branches too] a step made by its PATworks name gives the same coefficients

<!-- expect: SavGol by its PATworks name and pw.savgol\(\): largest difference 0 -->
<!-- expect: a wrong name: .*"SavGolay" -->
```js
// The same step, written both ways.
const byName = pw.step("SavGol", { Window: 7, PolyOrder: 2, Derivative: 1 });
const byFunction = pw.savgol({ window: 7, polyOrder: 2, derivative: 1 });
const [a, b] = await Promise.all([byName, byFunction].map(async (step) => (await pw.fitSteps([step], cal)).transform(cal)));
print(`SavGol by its PATworks name and pw.savgol(): largest difference ${a.X.reduce((most, v, k) => Math.max(most, Math.abs(v - b.X[k])), 0)}`);
await pw.fitSteps([pw.step("SavGolay")], cal).catch((error) => print(`a wrong name: ${error.message.split(". ")[0]}`));
```

## AddNoise

- Title: Add noise
- Stage: preprocess
- Purpose: Makes noisy copies of training spectra.
- Use it when: The spectra to predict will be noisier than those of the calibration, as with a shorter scan or a weaker lamp, and you want to know how much a model suffers or to train it for that.
- Not when: The new spectra are as good as the old ones: a model trained with noise gives a part of its precision away. The noise of neighbouring points is independent here; that of your instrument may not be. Give copies to the training samples only, never to the samples that judge the model.
- Also called: augmentation, robust, simulate, noise, shot noise, bjerrum
- Needs: response
- Compare with: Augmenter, assessSpectralPrecision, SavGol
- Evidence: augment_patworks.json#augmentation.gaussianSpread; augment_reference.json#augmenters
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| distribution | "gaussian" for detector noise; "poisson" for counts, larger where the signal is larger; "exponential" for noise with rare high values. All have mean zero | | "gaussian" | "gaussian"; "poisson" for raw counts |
| scale | Size of the noise: its SD. With "poisson" a factor before the square root of the signal: 1 when one count is one electron, else √gain, with the gain in counts per electron | signal | 0 | the SD of repeat scans, in one channel; for "poisson" √gain, from estimateDetectorNoise |
| seed | Start of the random numbers. Without it every run gives other copies | | | a number, so that the result can be repeated |

<!-- expect: no copies: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with more noise -->
<!-- expect: 3 copies of each: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with more noise -->
```js
// How much does noise hurt, and does training with noisy copies help? Cross-validated, and only the training spectra are copied.
const range = cal.X.reduce((a, b) => Math.max(a, b)) - cal.X.reduce((a, b) => Math.min(a, b));
const change = (seed) => pw.augmentation.addNoise({ distribution: "gaussian", scale: 0.02 * range, seed });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const parts = [...new Set(foldIds)].map((fold) => [false, true].map((held) => cal.take(cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held))));
const components = Math.max(1, Math.min(4, cal.cols - 1, ...parts.map(([training]) => training.rows - 2)));
for (const [name, copies] of [["no copies", 0], ["3 copies of each", 3]]) {
  const squares = [0, 0];
  for (const [training, held] of parts) {
    const rows = copies ? await pw.augmentation.augment(training, [change(1)], { copies }) : training;
    const fitted = await pw.pipeline(pw.pls({ components })).fit(rows);
    for (const [k, spectra] of [held, await change(2).fitTransform(held)].entries()) {
      (await fitted.predict(spectra)).values.forEach((v, i) => (squares[k] += (v - held.y[i]) ** 2));
    }
  }
  const [plain, changed] = squares.map((sum) => Math.sqrt(sum / cal.rows).toFixed(4));
  print(`${name}: RMSECV ${plain} for the spectra as measured, ${changed} for spectra with more noise`);
}
const first = cal.take([0]);
plot.line({ x: Array.from(cal.axis), ys: [Array.from(first.X), Array.from((await change(3).fitTransform(first)).X)], names: ["measured", "changed"], xLabel: cal.axisUnit || "axis", title: first.ids[0] });
```

## Augmenter

- Title: Stack augmented copies
- Stage: preprocess
- Purpose: Adds changed copies of the training spectra to the training data.
- Use it when: You know what will change between the calibration and later use, such as noise, a shift of the axis or scatter, and have too few samples that show it. Then copies teach the model to live with it.
- Not when: You want more information: copies bring no new samples, and no new chemistry. A copy and its original in different folds make the error far too low, so cross-validate by groups, or copy inside the folds. Limits and intervals that count samples count the copies too, and come out too narrow. The spectra that judge the model must be real ones.
- Also called: augmentation, robust, more data, simulate, bjerrum
- Needs: response
- Script name: augmentation.augment
- Compare with: AddNoise, FractionalShift, ScatterShift, GaussianBroadening
- Evidence: augment_patworks.json#augmentation.chain
- Time: 8 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| copies | Copies of each spectrum, each changed anew | | 1 | 3 to 5 |
| keepOriginal | Keeps the spectra as measured beside the copies | | true | true |
| idSuffix | What follows the name of the sample in the name of a copy, before its number | | "~aug" | leave out |
| groupByOrigin | Without groups in the data, each sample and its copies become one group, so that they can stay in one fold | | true | true |

<!-- expect: \d+ spectra and \d+ copies -->
<!-- expect: samples as measured: RMSECV \d+\.\d{4} -->
<!-- expect: copies kept with their original: RMSECV \d+\.\d{4} of the spectra as measured -->
<!-- expect: copies apart from their original: RMSECV \d+\.\d{4} of the spectra as measured, which says nothing -->
```js
// Two small changes, one after the other, in each copy; and why a copy must stay with its original.
const range = cal.X.reduce((a, b) => Math.max(a, b)) - cal.X.reduce((a, b) => Math.min(a, b));
const changes = [pw.augmentation.addNoise({ scale: 0.002 * range, seed: 1 }), pw.augmentation.spectrumScale({ scale: 0.01, seed: 2 })];
const bigger = await pw.augmentation.augment(cal, changes, { copies: 3, keepOriginal: true, idSuffix: "~aug", groupByOrigin: true });
print(`${cal.rows} spectra and ${bigger.rows - cal.rows} copies, the first named ${bigger.ids[cal.rows]}`);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const model = pw.pipeline(pw.pls({ components: Math.max(1, Math.min(8, cal.cols - 1, cal.rows - largest - 1)) }));
// Judged on the spectra as measured only: the first rows, before the copies. One column of outOfFold for each number of components.
const error = (column) => Math.sqrt(cal.y.reduce((sum, y, i) => sum + (column[i] - y) ** 2, 0) / cal.rows);
const best = ({ outOfFold }) => Math.min(...outOfFold.map(error)).toFixed(4);
print(`samples as measured: RMSECV ${best(await pw.crossValidate(model, cal, folds))}`);
const kept = bigger.ids.map((_, i) => foldIds[i % cal.rows]); // the fold of the original
print(`copies kept with their original: RMSECV ${best(await pw.crossValidate(model, bigger, { foldIds: kept }))} of the spectra as measured`);
const apart = bigger.ids.map((_, i) => ((i % cal.rows) + Math.floor(i / cal.rows)) % 5);
print(`copies apart from their original: RMSECV ${best(await pw.crossValidate(model, bigger, { foldIds: apart }))} of the spectra as measured, which says nothing of new samples`);
```

## BaselineShift

- Title: Add baseline offsets
- Stage: preprocess
- Purpose: Makes copies with a random offset.
- Use it when: New spectra will have another offset than the calibration, such as another reflection loss or cuvette, and you do not want a step that removes offsets.
- Not when: SNV, MSC with its offset, a derivative or a baseline step is in the model: they remove the offset, and the copies then add nothing. Only offsets upward are made, from 0 to the scale. Give copies to the training samples only.
- Also called: augmentation, robust, simulate, offset
- Needs: response
- Compare with: Augmenter, ScatterShift, ConstantBaseline, SNV
- Evidence: augment_patworks.json#augmentation.ranges; augment_reference.json#augmenters
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| scale | Largest offset; each copy gets one between 0 and this | signal | 0 | the largest offset you have seen |
| seed | Start of the random numbers. Without it every run gives other copies | | | a number, so that the result can be repeated |

<!-- expect: no copies: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with an offset -->
<!-- expect: 3 copies of each: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with an offset -->
<!-- expect: no copies, but SNV first: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with an offset -->
```js
// How much does an offset hurt, and do copies with offsets help? Or does SNV do it? Cross-validated, and only the training spectra are copied.
const range = cal.X.reduce((a, b) => Math.max(a, b)) - cal.X.reduce((a, b) => Math.min(a, b));
const change = (seed) => pw.augmentation.baselineShift({ scale: 0.1 * range, seed });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const parts = [...new Set(foldIds)].map((fold) => [false, true].map((held) => cal.take(cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held))));
const components = Math.max(1, Math.min(4, cal.cols - 1, ...parts.map(([training]) => training.rows - 2)));
for (const [name, copies, steps] of [["no copies", 0, []], ["3 copies of each", 3, []], ["no copies, but SNV first", 0, [pw.snv()]]]) {
  const squares = [0, 0];
  for (const [training, held] of parts) {
    const rows = copies ? await pw.augmentation.augment(training, [change(1)], { copies }) : training;
    const fitted = await pw.pipeline(...steps, pw.pls({ components })).fit(rows);
    for (const [k, spectra] of [held, await change(2).fitTransform(held)].entries()) {
      (await fitted.predict(spectra)).values.forEach((v, i) => (squares[k] += (v - held.y[i]) ** 2));
    }
  }
  const [plain, changed] = squares.map((sum) => Math.sqrt(sum / cal.rows).toFixed(4));
  print(`${name}: RMSECV ${plain} for the spectra as measured, ${changed} for spectra with an offset`);
}
const first = cal.take([0]);
plot.line({ x: Array.from(cal.axis), ys: [Array.from(first.X), Array.from((await change(3).fitTransform(first)).X)], names: ["measured", "changed"], xLabel: cal.axisUnit || "axis", title: first.ids[0] });
```

## FractionalShift

- Title: Add small axis shifts
- Stage: preprocess
- Purpose: Makes copies shifted by a fraction of a point.
- Use it when: The model will be used on another instrument, or for a long time on one whose wavelength axis drifts, and you know about how much.
- Not when: The shift is known or can be measured: correct the axis itself. A model that tolerates shifts sees narrow bands less sharply and may lose precision on spectra without a shift. All points move by the same amount; a real axis can also stretch. Give copies to the training samples only.
- Also called: augmentation, wavelength shift, robust, simulate, subpixel, wavelength accuracy
- Needs: response
- Compare with: Augmenter, IndexShift, SpectralRegistration, PiecewiseDirectStandardization
- Evidence: augment_patworks.json#augmentation.zeroFractional; augment_reference.json#augmenters
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| shift | Largest shift, to either side | points | 0 | the drift of your axis divided by its step |
| minShift | Smallest shift: with it no copy stays where it was | points | none | leave out |
| paddingMode | How the end that becomes free is filled: "linear" goes on in a straight line, "extend" repeats the last value, "mirror" reflects, "zeros" and "constant" put a value | | "linear" | "linear" |
| padValue (only with paddingMode: "constant") | That value | signal | 0 | leave out |
| seed | Start of the random numbers. Without it every run gives other copies | | | a number, so that the result can be repeated |

<!-- expect: no copies: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with a shift -->
<!-- expect: 3 copies of each: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with a shift -->
```js
// How much does a shift of up to half a point hurt, and do shifted copies help? Cross-validated, and only the training spectra are copied.
const change = (seed) => pw.augmentation.fractionalShift({ shift: 0.5, seed });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const parts = [...new Set(foldIds)].map((fold) => [false, true].map((held) => cal.take(cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held))));
const components = Math.max(1, Math.min(4, cal.cols - 1, ...parts.map(([training]) => training.rows - 2)));
for (const [name, copies] of [["no copies", 0], ["3 copies of each", 3]]) {
  const squares = [0, 0];
  for (const [training, held] of parts) {
    const rows = copies ? await pw.augmentation.augment(training, [change(1)], { copies }) : training;
    const fitted = await pw.pipeline(pw.pls({ components })).fit(rows);
    for (const [k, spectra] of [held, await change(2).fitTransform(held)].entries()) {
      (await fitted.predict(spectra)).values.forEach((v, i) => (squares[k] += (v - held.y[i]) ** 2));
    }
  }
  const [plain, changed] = squares.map((sum) => Math.sqrt(sum / cal.rows).toFixed(4));
  print(`${name}: RMSECV ${plain} for the spectra as measured, ${changed} for spectra with a shift`);
}
const first = cal.take([0]);
plot.line({ x: Array.from(cal.axis), ys: [Array.from(first.X), Array.from((await change(3).fitTransform(first)).X)], names: ["measured", "changed"], xLabel: cal.axisUnit || "axis", title: first.ids[0] });
```

## GaussianBroadening

- Title: Broaden peaks
- Stage: preprocess
- Purpose: Makes copies with lower resolution.
- Use it when: The model will meet spectra of an instrument with a lower resolution, or bands that broaden, for example with temperature.
- Not when: The new instrument has the higher resolution: a blur cannot be undone, so smooth the new spectra instead. The blur is the same along the whole axis and lowers the noise too, which a real instrument need not do. Give copies to the training samples only.
- Also called: augmentation, resolution, bandwidth, instrument, simulate, blur
- Needs: response
- Compare with: Augmenter, GaussianSmoother, FractionalShift, DirectStandardization
- Evidence: augment_patworks.json#augmentation.zeroSigma; augment_reference.json#augmenters
- Time: 9 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| sigma | Largest width of the blur, as an SD; each copy gets one between 0 and this | points | 1 | √(new width² − old width²) / 2.35, with the widths of one band at half height |
| mode | How the spectrum goes on beyond its ends: "reflect" and "mirror" reflect it, "nearest" repeats the last value, "wrap" joins the ends, "constant" puts a value | | "reflect" | "reflect" |
| padValue (only with mode: "constant") | That value | signal | 0 | leave out |
| truncate | Where the blur is cut off | SDs | 4 | 4 |
| seed | Start of the random numbers. Without it every run gives other copies | | | a number, so that the result can be repeated |

<!-- expect: no copies: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with broader bands -->
<!-- expect: 3 copies of each: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with broader bands -->
```js
// How much does a lower resolution hurt, and do broadened copies help? Cross-validated, and only the training spectra are copied.
const change = (seed) => pw.augmentation.gaussianBroadening({ sigma: Math.max(1, cal.cols / 100), seed });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const parts = [...new Set(foldIds)].map((fold) => [false, true].map((held) => cal.take(cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held))));
const components = Math.max(1, Math.min(4, cal.cols - 1, ...parts.map(([training]) => training.rows - 2)));
for (const [name, copies] of [["no copies", 0], ["3 copies of each", 3]]) {
  const squares = [0, 0];
  for (const [training, held] of parts) {
    const rows = copies ? await pw.augmentation.augment(training, [change(1)], { copies }) : training;
    const fitted = await pw.pipeline(pw.pls({ components })).fit(rows);
    for (const [k, spectra] of [held, await change(2).fitTransform(held)].entries()) {
      (await fitted.predict(spectra)).values.forEach((v, i) => (squares[k] += (v - held.y[i]) ** 2));
    }
  }
  const [plain, changed] = squares.map((sum) => Math.sqrt(sum / cal.rows).toFixed(4));
  print(`${name}: RMSECV ${plain} for the spectra as measured, ${changed} for spectra with broader bands`);
}
const first = cal.take([0]);
plot.line({ x: Array.from(cal.axis), ys: [Array.from(first.X), Array.from((await change(3).fitTransform(first)).X)], names: ["measured", "changed"], xLabel: cal.axisUnit || "axis", title: first.ids[0] });
```

## IndexShift

- Title: Add whole-point shifts
- Stage: preprocess
- Purpose: Makes copies shifted by whole points.
- Use it when: The spectra can be off by one or more whole points, as when a detector or its software was changed.
- Not when: The shift is smaller than a point, as the drift of an axis mostly is: use FractionalShift. Peaks that move because of the chemistry, such as with pH or temperature, do not all move alike. Give copies to the training samples only.
- Also called: augmentation, wavelength shift, simulate, pixel
- Needs: response
- Compare with: Augmenter, FractionalShift, PiecewiseSpectralRegistration
- Evidence: augment_patworks.json#augmentation.indexZeros; augment_reference.json#augmenters

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| shift | Largest shift, to either side; a whole number | points | 0 | 1 |
| paddingMode | How the end that becomes free is filled: "linear" goes on in a straight line, "extend" repeats the last value, "mirror" reflects, "wrap" takes the points from the other end, "zeros" and "constant" put a value | | "linear" | "linear" |
| padValue (only with paddingMode: "constant") | That value | signal | 0 | leave out |
| seed | Start of the random numbers. Without it every run gives other copies | | | a number, so that the result can be repeated |

<!-- expect: no copies: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with a shift -->
<!-- expect: 3 copies of each: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with a shift -->
```js
// How much does a shift by one point hurt, and do shifted copies help? Cross-validated, and only the training spectra are copied.
const change = (seed) => pw.augmentation.indexShift({ shift: 1, seed });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const parts = [...new Set(foldIds)].map((fold) => [false, true].map((held) => cal.take(cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held))));
const components = Math.max(1, Math.min(4, cal.cols - 1, ...parts.map(([training]) => training.rows - 2)));
for (const [name, copies] of [["no copies", 0], ["3 copies of each", 3]]) {
  const squares = [0, 0];
  for (const [training, held] of parts) {
    const rows = copies ? await pw.augmentation.augment(training, [change(1)], { copies }) : training;
    const fitted = await pw.pipeline(pw.pls({ components })).fit(rows);
    for (const [k, spectra] of [held, await change(2).fitTransform(held)].entries()) {
      (await fitted.predict(spectra)).values.forEach((v, i) => (squares[k] += (v - held.y[i]) ** 2));
    }
  }
  const [plain, changed] = squares.map((sum) => Math.sqrt(sum / cal.rows).toFixed(4));
  print(`${name}: RMSECV ${plain} for the spectra as measured, ${changed} for spectra with a shift`);
}
const first = cal.take([0]);
plot.line({ x: Array.from(cal.axis), ys: [Array.from(first.X), Array.from((await change(3).fitTransform(first)).X)], names: ["measured", "changed"], xLabel: cal.axisUnit || "axis", title: first.ids[0] });
```

## ScatterShift

- Title: Add scatter effects
- Stage: preprocess
- Purpose: Makes copies with random scale, offset and slope.
- Use it when: Particle size, packing or path length will vary more in use than in the calibration, and you do not want to correct the spectra for it.
- Not when: A scatter correction is in the model and does it already: EMSC takes away scale, offset, slope and bend, SNV and MSC only scale and offset. Real scatter also depends on the wavelength and on what the sample absorbs. Give copies to the training samples only.
- Also called: augmentation, scatter, robust, simulate, particle size, bjerrum, slope
- Needs: response
- Compare with: Augmenter, EMSC, SNV, BaselineShift, SpectrumScale
- Evidence: augment_patworks.json#augmentation.ranges; augment_reference.json#augmenters
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| order | Degree of the added curve: 0 an offset, 1 also a slope, 2 also a bend | | 2 | 1 |
| multiplicativeScale | Largest change of the size of a spectrum: 0.1 gives factors of 0.9 to 1.1 | | 0 | the spread you have seen |
| additiveScale | Largest size of each part of the curve, up or down | signal | 0 | the offsets you have seen |
| seed | Start of the random numbers. Without it every run gives other copies | | | a number, so that the result can be repeated |

<!-- expect: no copies: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with scatter -->
<!-- expect: 3 copies of each: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with scatter -->
<!-- expect: no copies, but SNV first: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with scatter -->
```js
// How much does scatter hurt, and do copies with scatter help? Or does SNV do it? Cross-validated, and only the training spectra are copied.
const range = cal.X.reduce((a, b) => Math.max(a, b)) - cal.X.reduce((a, b) => Math.min(a, b));
const change = (seed) => pw.augmentation.scatterShift({ order: 2, multiplicativeScale: 0.1, additiveScale: 0.03 * range, seed });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const parts = [...new Set(foldIds)].map((fold) => [false, true].map((held) => cal.take(cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held))));
const components = Math.max(1, Math.min(4, cal.cols - 1, ...parts.map(([training]) => training.rows - 2)));
for (const [name, copies, steps] of [["no copies", 0, []], ["3 copies of each", 3, []], ["no copies, but SNV first", 0, [pw.snv()]]]) {
  const squares = [0, 0];
  for (const [training, held] of parts) {
    const rows = copies ? await pw.augmentation.augment(training, [change(1)], { copies }) : training;
    const fitted = await pw.pipeline(...steps, pw.pls({ components })).fit(rows);
    for (const [k, spectra] of [held, await change(2).fitTransform(held)].entries()) {
      (await fitted.predict(spectra)).values.forEach((v, i) => (squares[k] += (v - held.y[i]) ** 2));
    }
  }
  const [plain, changed] = squares.map((sum) => Math.sqrt(sum / cal.rows).toFixed(4));
  print(`${name}: RMSECV ${plain} for the spectra as measured, ${changed} for spectra with scatter`);
}
const first = cal.take([0]);
plot.line({ x: Array.from(cal.axis), ys: [Array.from(first.X), Array.from((await change(3).fitTransform(first)).X)], names: ["measured", "changed"], xLabel: cal.axisUnit || "axis", title: first.ids[0] });
```

## SpectrumScale

- Title: Add random scaling
- Stage: preprocess
- Purpose: Makes copies multiplied by a random factor.
- Use it when: The path length, the amount of sample or the power of the source will vary more in use than in the calibration.
- Not when: SNV, MSC or a normalisation is in the model: they remove the factor, and the copies then add nothing. If nothing but the height of the bands tells the content, a model cannot learn to ignore the height; measure the path length instead. Give copies to the training samples only.
- Also called: augmentation, path length, robust, simulate, multiplicative
- Needs: response
- Compare with: Augmenter, ScatterShift, SNV, OPLEC
- Evidence: augment_patworks.json#augmentation.ranges; augment_reference.json#augmenters
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| scale | Largest change: 0.1 gives factors of 0.9 to 1.1 | | 0 | the spread you have seen |
| seed | Start of the random numbers. Without it every run gives other copies | | | a number, so that the result can be repeated |

<!-- expect: no copies: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with another scale -->
<!-- expect: 3 copies of each: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with another scale -->
<!-- expect: no copies, but SNV first: RMSECV \d+\.\d{4} for the spectra as measured, \d+\.\d{4} for spectra with another scale -->
```js
// How much does another path length hurt, and do scaled copies help? Or does SNV do it? Cross-validated, and only the training spectra are copied.
const change = (seed) => pw.augmentation.spectrumScale({ scale: 0.1, seed });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const parts = [...new Set(foldIds)].map((fold) => [false, true].map((held) => cal.take(cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held))));
const components = Math.max(1, Math.min(4, cal.cols - 1, ...parts.map(([training]) => training.rows - 2)));
for (const [name, copies, steps] of [["no copies", 0, []], ["3 copies of each", 3, []], ["no copies, but SNV first", 0, [pw.snv()]]]) {
  const squares = [0, 0];
  for (const [training, held] of parts) {
    const rows = copies ? await pw.augmentation.augment(training, [change(1)], { copies }) : training;
    const fitted = await pw.pipeline(...steps, pw.pls({ components })).fit(rows);
    for (const [k, spectra] of [held, await change(2).fitTransform(held)].entries()) {
      (await fitted.predict(spectra)).values.forEach((v, i) => (squares[k] += (v - held.y[i]) ** 2));
    }
  }
  const [plain, changed] = squares.map((sum) => Math.sqrt(sum / cal.rows).toFixed(4));
  print(`${name}: RMSECV ${plain} for the spectra as measured, ${changed} for spectra with another scale`);
}
const first = cal.take([0]);
plot.line({ x: Array.from(cal.axis), ys: [Array.from(first.X), Array.from((await change(3).fitTransform(first)).X)], names: ["measured", "changed"], xLabel: cal.axisUnit || "axis", title: first.ids[0] });
```

## ColumnTransformer

- Title: Different steps for different regions
- Stage: preprocess
- Purpose: Treats parts of the spectrum differently and joins the results.
- Use it when: Regions need different treatment, such as a derivative where bands overlap and only SNV elsewhere, or spectra stand beside process values that must be scaled apart.
- Not when: One treatment does for all. Each choice of region and step is another chance to fit the noise, so choose inside a nested cross-validation or judge on test samples. Columns that no branch names are dropped, unless remainder says otherwise. In PLS the branch with the largest numbers weighs most: scale each branch, or put standardScale behind.
- Also called: branch, parallel, region, blocks, split, preprocessing, sklearn, data fusion
- Needs: response
- Compare with: FeatureUnion, RangeSelector, BlockScaler, MultiBlockRegressor
- Evidence: compose_patworks.json#columns; compose_reference.json#cases[ColumnTransformer]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| branches | A list of [name, step or list of steps, columns]. "passthrough" as step changes nothing. Columns: { start, end } on the axis, numbers from 0, true and false for each, or "all" | | must be given | two branches |
| remainder | The columns no branch names: "drop" leaves them out, "passthrough" puts them behind the others as they are | | "drop" | "drop" |

<!-- expect: SNV alone: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: SNV, then (a derivative in the second half|two branches as they are \(the second holds one channel, whose derivative is 0\)): RMSECV \d+\.\d{4} with \d+ components? -->
```js
// After SNV: the first half of the axis as it is, a derivative on the second. No branch names the last tenth, so it is dropped; the other model leaves it out too.
const last = cal.cols - 1 - Math.ceil(cal.cols / 10);
const middle = Math.floor(cal.cols / 2);
const region = (from, to) => ({ start: Math.min(cal.axis[from], cal.axis[to]), end: Math.max(cal.axis[from], cal.axis[to]) });
const single = middle === last; // the second half is one channel, as with 3 or 4 in all: its derivative is 0 and tells nothing
const slope = single ? "passthrough" : pw.savgol({ window: 2 * Math.max(1, Math.round(cal.cols / 40)) + 1, polyOrder: 2, derivative: 1 }); // the window follows the number of channels
const treated = single ? "two branches as they are (the second holds one channel, whose derivative is 0)" : "a derivative in the second half";
const branches = pw.columnTransformer([["bands", "passthrough", region(0, middle - 1)], ["slopes", slope, region(middle, last)]]);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const model = pw.pls({ components: Math.max(1, Math.min(6, last - 1, cal.rows - largest - 2)) });
for (const [name, step] of [["SNV alone", pw.selectRange(region(0, last))], [`SNV, then ${treated}`, branches]]) {
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), step, pw.standardScale(), model), cal, folds);
  print(`${name}: RMSECV ${Math.min(...cv.rmsecv).toFixed(4)} with ${cv.bestComponents} component${cv.bestComponents > 1 ? "s" : ""}`);
}
const { features } = await pw.fitSteps([branches], cal);
table([features[0], features.at(-1)].map(({ name, branch, axis }) => ({ name, branch, [cal.axisUnit || "axis"]: axis })));
```

## FeatureUnion

- Title: Several treatments side by side
- Stage: preprocess
- Purpose: Puts the outputs of several treatments beside each other for one model.
- Use it when: Two treatments show different things of the same spectra, such as the spectrum and its derivative, or a few band areas beside PCA scores, and one model shall use both.
- Not when: You only want the better of two treatments: compare them, it gives a simpler model. The outputs overlap in what they say, and there are more columns to fit the noise with. In PLS the output with the largest numbers or the most columns weighs most: a derivative beside a spectrum counts for next to nothing until standardScale follows.
- Also called: branch, parallel, combine, fusion, scores, bands, sklearn, concatenate
- Needs: response
- Compare with: ColumnTransformer, SPORT, PredictionEnsemble
- Evidence: compose_patworks.json#union; compose_reference.json#cases[FeatureUnion]
- Time: 7 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| branches | A list of [name, step or list of steps]. "passthrough" as step hands on the spectra as they are | | must be given | two branches |

<!-- expect: spectrum alone: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: derivative alone: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: both: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: both, then standardScale: RMSECV \d+\.\d{4} with \d+ components? -->
<!-- expect: \d+ columns, from spectrum__\S+ to slope__\S+ -->
```js
// The spectrum and its first derivative: each alone, and side by side without and with scaling.
const slope = pw.savgol({ window: 2 * Math.max(1, Math.round(cal.cols / 40)) + 1, polyOrder: 2, derivative: 1 }); // the window follows the number of channels
const both = pw.featureUnion([["spectrum", "passthrough"], ["slope", slope]]);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const model = pw.pls({ components: Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 2)) });
for (const [name, steps] of [["spectrum alone", []], ["derivative alone", [slope]], ["both", [both]], ["both, then standardScale", [both, pw.standardScale()]]]) {
  const cv = await pw.crossValidate(pw.pipeline(...steps, model), cal, folds);
  print(`${name}: RMSECV ${Math.min(...cv.rmsecv).toFixed(4)} with ${cv.bestComponents} component${cv.bestComponents > 1 ? "s" : ""}`);
}
const { features } = await pw.fitSteps([both], cal);
print(`${features.length} columns, from ${features[0].name} to ${features.at(-1).name}`);
```

## fitSteps

- Title: Apply steps without a model
- Stage: preprocess
- Purpose: Fits preprocessing on the calibration rows and applies it to others; also undoes some steps.
- Use it when: You want to look at preprocessed spectra, plot or save them, or hand them to a method that takes no pipeline. What a step learns, such as the mean spectrum of MSC, comes from the calibration and is used unchanged for new spectra.
- Not when: A model follows: put the steps in a pipeline, so that they are fitted again in every fold. Steps fitted on all samples before a cross-validation have seen the samples that are left out. Steps that learn from the reference values, such as OSC, are refused here: a fitted pipeline has preprocessed(). Only one scaling step fitted alone can be undone, such as Autoscale or MinMaxScaler; SNV and derivatives cannot. Read warnings and rowWarnings: they name samples that a step could not divide.
- Also called: transform, preprocessed spectra, inverse, undo, apply
- Needs: new spectra
- Compare with: Pipeline, Transformer
- Evidence: prep_reference.json#inverse[VastScaler mean / sample-std]; prep_details_patworks.json#warnings; prep_details_reference.json#learned

<!-- expect: \d+ new spectra, corrected with the mean spectrum of \d+ calibration spectra -->
<!-- expect: scaled and undone: largest difference 0\.0000000000 -->
```js
// MSC towards the calibration mean, then a derivative, on the new spectra; and a scaling that is undone.
const fitted = await pw.fitSteps([pw.msc(), pw.savgol({ window: 5, polyOrder: 2, derivative: 1 })], cal);
const after = await fitted.transform(fresh);
print(`${after.rows} new spectra, corrected with the mean spectrum of ${fitted.trainIds.length} calibration spectra`);
const row = (i) => Array.from(after.X.subarray(i * after.cols, (i + 1) * after.cols));
const shown = [0, Math.floor(after.rows / 2), after.rows - 1];
plot.line({ x: Array.from(after.axis), ys: shown.map(row), names: shown.map((i) => after.ids[i]), xLabel: cal.axisUnit || "axis", title: "New spectra after both steps" });
const scaler = await pw.fitSteps([pw.vastScale({ center: "mean", scaling: "sample-std" })], cal);
const back = await scaler.inverseTransform(await scaler.transform(fresh));
print(`scaled and undone: largest difference ${back.X.reduce((most, v, k) => Math.max(most, Math.abs(v - fresh.X[k])), 0).toFixed(10)}`);
```

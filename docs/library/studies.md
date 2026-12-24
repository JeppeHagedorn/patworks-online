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
- Also called: slope bias offset adjust recalibrate
- Needs: response, new spectra
- Script name: biasCorrected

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
- Also called: slope bias offset adjust update recalibrate new batch
- Needs: response, new spectra

## DomainInvariantPLS

- Title: di-PLS
- Stage: studies
- Purpose: Fits PLS so that unlabelled spectra from the new conditions look the same to it.
- Also called: domain adaptation unlabelled transfer shift nikzad
- Needs: response, new spectra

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
- Purpose: Tests that a function of yours keeps rows and values in order.
- Also called: custom function validate
- Needs: own function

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
const unit = whole && new Set(cal.groups).size > 3 ? cal.groups : cal.ids;
if (whole && unit === cal.ids) print("fewer than 4 batches: the samples are divided one by one, which makes every error look too good");
const turn = [...new Set(unit)];
const part = (...places) => cal.take(cal.ids.map((_, i) => i).filter((i) => places.includes(turn.indexOf(unit[i]) % 4)));
const [calibration, few, judges] = [part(0, 1), second(part(2)), second(part(3))];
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
- Purpose: Models how the spectra move with temperature and corrects them.
- Also called: loading space standardization temperature
- Needs: temperatures

## MetadataFunctionTransformer

- Title: Your own correction function
- Stage: studies
- Purpose: Applies a function of yours to the spectra.
- Also called: custom function javascript
- Needs: own function
- Script name: metadataFunction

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
- Purpose: Moves named peaks to their right place.
- Also called: warping shift alignment peak wavenumber calibration raman cow
- Needs: nothing

## SpectralRegistration

- Title: Correct a wavelength shift
- Stage: studies
- Purpose: Finds and removes a constant shift of the axis.
- Also called: alignment wavelength shift wavenumber calibration drift
- Needs: nothing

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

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
- Purpose: Transfers spectra through directions that both instruments share.
- Also called: calibration transfer canonical correlation instrument
- Needs: second instrument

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
- Also called: calibration transfer ds instrument spectrometer master slave primary secondary
- Needs: second instrument
- On the page: transfer-card

## DynamicOrthogonalProjection

- Title: DOP
- Stage: studies
- Purpose: Removes drift found from a few new reference samples.
- Also called: dynamic orthogonal projection drift process maintenance
- Needs: response, new spectra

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
- Purpose: Transfers spectra through the components of both instruments.
- Also called: calibration transfer sst instrument spectrometer
- Needs: second instrument
- On the page: transfer-card

## TransferOrthogonalProjection

- Title: TOP
- Stage: studies
- Purpose: Removes the directions in which instruments differ.
- Also called: transfer orthogonal projection instruments robust
- Needs: second instrument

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

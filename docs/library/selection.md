# Selection of wavelengths

## IndexSelector

- Title: Keep given wavelengths
- Stage: select
- Purpose: Keeps the variables you name.
- Use it when: The wavelengths are given: an instrument with a few filters or LEDs, or a list from another study. Put the step first in the pipeline and the later steps see what such an instrument would see: SNV on four channels is another thing than SNV on the whole spectrum. The example compares a few channels, evenly spread, with the whole spectrum.
- Not when: The list was made by looking at these reference values, with a correlation plot for example: every error from the same samples, that of cross-validation too, is then too good. Use a method that chooses again in every fold, such as CovSel. A real filter lets through a band of some nanometres, and its noise is not that of one point of a spectrometer. For a stretch of the axis use a range.
- Also called: pick wavelengths, variables, columns, filter instrument, sensor, led
- Needs: response
- Script name: selectFeatures
- Compare with: RangeSelector, CovSelSelector, SPASelector, MLR
- Evidence: upstream_preprocessing.json#cases[select_index_coordinates]

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| features | What to keep: column numbers from 0 (-1 is the last), yes or no for each column, or, with axis, values of the axis | | the wavelengths, with axis |
| axis | The axis of the spectra. features are then its values, and the nearest point to each is kept | | cal.axis |

<!-- expect: \d+ spectra, reference values with an SD of \d+\.\d{4} -->
<!-- expect: 1 channel, at [\d.]+: MLR \d+\.\d{4} -->
<!-- expect: all \d+: PLS \d+\.\d{4} at best, with \d+ components? -->
```js
// An instrument with a few channels, evenly spread, beside the whole spectrum: RMSECV of MLR on the raw channels.
// These are several tries, so the lowest number is a little too good.
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const mean = cal.y.reduce((sum, v) => sum + v, 0) / cal.rows;
print(`${cal.rows} spectra, reference values with an SD of ${Math.sqrt(cal.y.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (cal.rows - 1)).toFixed(4)}`);
for (const count of [1, 2, 4, 6, 8, 10].filter((k) => k <= most)) {
  const features = Array.from({ length: count }, (_, k) => cal.axis[Math.floor(((k + 0.5) * cal.cols) / count)]);
  const { rmse } = await validated(pw.selectFeatures({ features, axis: Array.from(cal.axis) }), pw.mlr());
  print(`${count} channel${count > 1 ? "s" : ""}, at ${features.map((a) => +a.toFixed(1)).join(", ")}: MLR ${rmse.toFixed(4)}`);
}
const full = await validated(pw.pls({ components: most }));
print(`all ${cal.cols}: PLS ${Math.min(...full.rmsecv).toFixed(4)} at best, with ${full.bestComponents} component${full.bestComponents > 1 ? "s" : ""}`);
```

## RangeSelector

- Title: Keep wavelength ranges
- Stage: select
- Purpose: Keeps one or more ranges of the axis.
- Use it when: You know which part of the spectrum to trust: leave out what is noisy, saturated, or beyond the detector or the fibre, and what cannot say anything of your analyte. This can be worth as much as an automatic selection. Cut noisy ends before SNV, which uses every point of a spectrum. The page cuts before the first step, so a derivative is less exact at the ends of the range; to cut after it, put selectRange behind it in a script.
- Not when: You try many ranges and keep the one with the lowest RMSECV: that number is then too good. Let every fold choose with interval selection, or judge with samples that took no part. A range from the literature holds for its own samples; look at your spectra first.
- Also called: window, cut, crop, region, trim, interval, wavelengths, remove region, water band, wavelength range
- Needs: nothing
- On the page: window-from
- Script name: selectRange
- Compare with: IndexSelector, intervalPLSSearch, IntervalPLSSelector
- Evidence: upstream_preprocessing.json#cases[select_range_coordinates]

## intervalPLSSearch

- Title: Interval PLS
- Stage: select
- Purpose: Fits one PLS model per wavelength interval and compares them.
- Use it when: You want to see which part of the spectrum predicts, before you choose a range. Compare the intervals with each other and with the whole spectrum. An interval that is good because the analyte absorbs there is worth more than one that is best by a hair. With few samples, a script can give splits that repeat the folds (makeSplits), for a drifting process time windows; to score by a function of your own, give intervalSteps to gridSearch. Several responses are searched together, by the mean of their errors.
- Not when: You need an error to report: the lowest of ten or twenty is too good, because the same samples chose it. Judge the range with samples that took no part, or choose again in every fold with IntervalPLSSelector. A band on the border of two intervals is cut in half; try other numbers of intervals. If two bands are needed together, no single interval shows it.
- Also called: ipls, region, wavelength selection, window, norgaard, variable selection, feature selection, interval selection
- Needs: response
- On the page: check-ipls
- Compare with: multiIntervalPLSSearch, IntervalPLSSelector, RangeSelector, intervalSteps
- Evidence: plsfam_reference.json#intervalSearch[SNV, width 100]; plsfam_patworks.json#interval[recovers the informative window]; searches_reference.json#designs.repeats.intervals; searches_patworks.json#intervals.leaveOneOut; responses_reference.json#searches.windows.rmse.scores

## intervalSteps

- Title: Intervals as steps
- Stage: select
- Purpose: Makes one range-selection step per interval, for your own search.
- Use it when: You want to compare parts of the spectrum with your own pipeline: SNV within each interval, another model, or windows that overlap or have several widths. Each step goes in the pipeline like any other. For plain interval PLS the search on the page is less work.
- Not when: You report the lowest number of the list as the error of the model: it is the best of many tries with the same samples. Use nestedValidate, or IntervalPLSSelector as a step. SNV within a narrow interval also removes height that belongs to the analyte, so an interval can look worse than it is.
- Also called: ipls, windows, moving window
- Needs: response
- Compare with: intervalPLSSearch, RangeSelector, IntervalPLSSelector, nestedValidate
- Evidence: plsfam_patworks.json#windows[intervalSteps across two widths]; plsfam_reference.json#intervalSteps

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| width | Points in each interval; a list gives intervals of each width | points | 50 | a tenth of the points |
| step | Points from the start of one interval to the start of the next: fewer than width and they overlap; a list, one for each width | points | none | leave out: side by side |
| physicalIntervals | Ranges of the axis in place of width: [[1100, 1200], [1200, 1300]] | axis units | none | leave out |
| mandatoryFeatures | Columns, from 0, that every interval gets as well | | none | leave out |
| excludedFeatures | Columns, from 0, that no interval gets | | none | leave out |

<!-- expect: all [\d.]+ to [\d.]+: \d+\.\d{4} with SNV, \d+\.\d{4} without -->
<!-- expect: the lowest of \d+ numbers is too good to report -->
```js
// RMSECV of PLS on each interval, with SNV within the interval and without, beside the whole spectrum.
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(4, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const lowest = async (size, ...steps) => Math.min(...(await validated(...steps, pw.pls({ components: Math.min(most, size) }))).rmsecv);
const both = async (size, ...steps) => [await lowest(size, ...steps, pw.snv()), await lowest(size, ...steps)].map((v) => v.toFixed(4)).join(" with SNV, ");
const ends = (from, to) => `${+cal.axis[from].toFixed(1)} to ${+cal.axis[to].toFixed(1)}`;
print(`at best with 1 to ${most} components; all ${ends(0, cal.cols - 1)}: ${await both(cal.cols)} without`);
const windows = pw.intervalSteps(cal, { width: Math.max(3, Math.ceil(cal.cols / 10)) }).filter(({ features }) => features.length > 2);
for (const step of windows) print(`${ends(step.features[0], step.features.at(-1))}: ${await both(step.features.length, step)} without`);
print(`the lowest of ${2 * windows.length} numbers is too good to report: the same samples chose the interval`);
```

## multiIntervalPLSSearch

- Title: Combine intervals
- Stage: select
- Purpose: Searches for the best combination of wavelength intervals.
- Use it when: One interval is not enough: the analyte has bands in several places, or a second interval helps to correct for something else in the sample. Forward adds an interval while the RMSECV falls; it is quick. Run the single intervals first and see whether the combination gains more than a little. A script can give it splits that repeat the folds, or time windows (makeSplits), and strategy "genetic" where there are too many combinations for "exhaustive": numGenerations (8) of populationSize (12) drawn ones, changed with mutationProbability (1 / intervals).
- Not when: You need an error to report: more combinations than single intervals are tried, so the lowest RMSECV is even more too good. Judge with samples that took no part, or choose again in every fold with IntervalPLSSelector. Forward never takes back an interval, so it can miss a pair that is good only together. Genetic can miss the best one too: try a second searchSeed.
- Also called: ipls, sipls, bipls, forward, backward, synergy, region, genetic algorithm, GA
- Needs: response
- On the page: check-ipls
- Compare with: intervalPLSSearch, IntervalPLSSelector, RangeSelector
- Evidence: plsfam_reference.json#multiSearch[forward, up to 3]; plsfam_patworks.json#interval[forward without stopping and backward keep windows 1 and 3]; searches_reference.json#designs.repeats.intervals; searches_reference.json#genetic; searches_patworks.json#intervals.leaveOneOut; responses_reference.json#searches.windows.rmse.forward

## plsSelectionWorkflow

- Title: Selection by VIP or SR as one step
- Stage: select
- Purpose: Fits PLS and keeps variables above a threshold, for stability studies.
- Use it when: You want to know whether a choice by VIP, selectivity ratio or coefficient would come out the same with other samples: give it to selectionStability. To predict with the chosen wavelengths use FoldPLSSelector, which makes the same choice as a step of a pipeline. Several responses get one choice for all.
- Not when: You take a stable choice for a good one: neighbouring wavelengths go together, so many come back even when the reference values are dealt out at random. Compare with that, as the example does. The preprocessing must be done before; give it preprocessed spectra, or start the function you pass on with it.
- Also called: vip, sr, selection, regression coefficient
- Needs: response
- Compare with: selectionStability, FoldPLSSelector, VIPSelector
- Evidence: selection_workflows_reference.json#plsSelectionWorkflow[vip defaults (> 1)]; selection_workflows_patworks.json#plsSelectionWorkflow[vipMeanSquareIsOne]; responses_reference.json#moreSteps.stability
- Time: 35 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | What ranks the wavelengths: "vip"; "sr", the selectivity ratio; "coefficient", the size of the regression coefficient times the SD of the wavelength | | "vip" | "vip" |
| numComponents | Components of the PLS model behind the ranking | components | 2 | as many as your PLS model needs |
| scale | Divides each wavelength by its SD before that PLS model | | false | false |
| threshold | Keeps what lies above it; "vip" takes 1 when topK is left out too, "sr" and "coefficient" need it or topK | | none | leave out |
| topK | Keeps this many, the highest; in place of threshold | wavelengths | none | a tenth of the wavelengths, to compare methods |

<!-- expect: vip: kept \d+ of \d+; stability -?\d+\.\d\d, with references dealt out at random (-?\d+\.\d\d|unknown, too few batches) -->
<!-- expect: sr: kept \d+ of \d+; stability -?\d+\.\d\d, with references dealt out at random (-?\d+\.\d\d|unknown, too few batches) -->
```js
// Would the same wavelengths come out with other samples? 50 times three quarters of them. Stability: 1 the same each time, 0 as if drawn by lot. Only the gap to references dealt out at random counts.
const spectra = pw.preprocess(cal, [pw.snv()]);
const stability = async (selector, y) => (await pw.selectionStability(selector, new pw.Dataset({ ...spectra, y }), { groups: whole })).chanceAdjustedStability;
const unit = whole ? cal.groups : cal.ids; // the scans of a batch that is kept whole get their values together
const units = [...new Set(unit)];
let state = whole || units.length < 10 ? 2300 : 1; // from 1 on, five of them hardly change places
const deal = () => {
  const drawn = units.map((name) => [(state = (state * 48271) % 2147483647), Array.from(cal.y).filter((_, i) => unit[i] === name)]);
  const lists = drawn.sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  const next = (list) => list[list.push(list.shift()) - 1]; // its values in turn
  return Float64Array.from(unit, (name) => next(lists[units.indexOf(name)]));
};
const dealt = units.length < 5 ? [] : Array.from({ length: 3 }, deal); // fewer than 5 batches are too few to deal out
const numComponents = Math.max(1, Math.min(4, cal.cols - 1, Math.floor(units.length / 2) - 1));
const topK = Math.max(1, Math.round(cal.cols / 10));
for (const method of ["vip", "sr", "coefficient"]) {
  const selector = pw.plsSelectionWorkflow({ method, numComponents, topK });
  const { selectedIndices } = await selector(spectra);
  let chance = 0;
  for (const y of dealt) chance += (await stability(selector, y)) / dealt.length;
  print(`${method}: kept ${selectedIndices.length} of ${cal.cols}; stability ${(await stability(selector, cal.y)).toFixed(2)}, with references dealt out at random ${dealt.length ? chance.toFixed(2) : "unknown, too few batches"}`);
}
```

## selectionStability

- Title: Is the selection stable?
- Stage: select
- Purpose: Repeats a variable selection on resampled data and counts what stays.
- Use it when: You have selected wavelengths and want to build on them: filters for an instrument, or a story about bands. It repeats the choice on parts of your samples, with all their responses. Give bandGroups as well: neighbours take each other's place from run to run, while the band can stay. Always run it on references dealt out at random too, as the example does: only the gap between the two says something.
- Not when: You want to know whether the model predicts well: a stable choice can be useless, and an unstable one can predict well. That takes cross-validation with the choice in every fold. Several scans of a sample make everything look stable, unless you give groups. The threshold is no test: with references dealt out at random some wavelengths come back often too, and parts of the spectrum still more often: for six wavelengths on beer the parts are more stable with dealt-out references than with the real ones.
- Also called: reproducible wavelengths, nogueira, jaccard, resampling, stability selection
- Needs: response
- Compare with: plsSelectionWorkflow, CovSelSelector, CARSSelector
- Evidence: selection_workflows_patworks.json#selectionStability[explicitResamplesHaveAnalyticalFrequenciesAndJaccard]; selection_workflows_reference.json#selectionStability; responses_reference.json#moreSteps.stability
- Time: 11 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numResamples | How often the choice is repeated | times | 50 | 50 |
| sampleFraction | Share of the samples, or of the batches, drawn each time | | 0.75 | 0.75 |
| resamples | Your own lists of rows, from 0, in place of random ones | | none | leave out |
| groups | Draws whole batches: true for the batches of the data, the name of another column of the samples, or a label for each sample | | none | true, when batches are kept whole |
| threshold | A wavelength chosen in at least this share of the runs is listed in stableIndices | | 0.8 | 0.8 |
| bandGroups | A label for each wavelength, such as the number of its band: counts for each band too | | none | ten equal parts, or your bands |
| seed | Start of the random draws | | 2300 | 2300 |
| errorAction | A run that fails: "error" stops, "record" leaves it out and lists it in failures | | "error" | "error" |
| weights | A weight for each row, which your function gets; the draws do not use it | | none | leave out |
| metadata | Notes on the study that your function gets as well | | none | leave out |
| sampleMetadata | Notes on each row; your function gets those of the rows drawn | | none | leave out |

<!-- expect: 1 wavelengths?: stability -?\d+\.\d\d; its part of the spectrum -?\d+\.\d\d; with references dealt out at random (-?\d+\.\d\d and -?\d+\.\d\d|unknown, too few batches) -->
<!-- expect: chosen most often of \d+: -->
```js
// CovSel, repeated 50 times on three quarters of the samples. Stability: 1 the same each time, 0 as if drawn by lot.
// References dealt out at random have nothing to do with the spectra, so only the gap to them counts. The mean of 5 deals.
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this is repeated often
const spectra = pw.preprocess(cal, [pw.snv(), pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const parts = Math.min(10, spectra.cols);
const bandGroups = Array.from({ length: spectra.cols }, (_, j) => Math.floor((j * parts) / spectra.cols)); // equal parts of the spectrum
const unit = whole ? cal.groups : cal.ids; // the scans of a batch that is kept whole get their values together
const units = [...new Set(unit)];
let state = whole || units.length < 10 ? 2300 : 1; // from 1 on, five of them hardly change places
const deal = () => {
  const drawn = units.map((name) => [(state = (state * 48271) % 2147483647), Array.from(cal.y).filter((_, i) => unit[i] === name)]);
  const lists = drawn.sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  const next = (list) => list[list.push(list.shift()) - 1]; // its values in turn
  return Float64Array.from(unit, (name) => next(lists[units.indexOf(name)]));
};
const most = Math.max(1, Math.min(6, spectra.cols - 1, Math.floor(units.length / 2) - 1));
// Change choose to your own selection: a function that gives the numbers of the columns it keeps.
const choose = (topK) => async (part) => Array.from((await pw.pipeline(pw.covSelSelector({ topK }), pw.pls({ components: 1 })).fit(part)).keptColumns);
const repeated = (topK, y) => pw.selectionStability(choose(topK), new pw.Dataset({ ...spectra, y }), { groups: whole, bandGroups });
const told = (v) => (Number.isFinite(v) ? v.toFixed(2) : "unknown (all or none kept)");
const dealt = units.length < 5 ? [] : Array.from({ length: 5 }, deal); // fewer than 5 batches are too few to deal out
let own;
for (const topK of new Set([1, 2, 4, 6].map((k) => Math.min(k, most)))) {
  own = await repeated(topK, cal.y);
  const chance = [0, 0];
  for (const y of dealt) {
    const { chanceAdjustedStability: one, bandChanceAdjustedStability: band } = await repeated(topK, y);
    [one, band].forEach((v, k) => (chance[k] += v / dealt.length));
  }
  const random = dealt.length ? chance.map(told).join(" and ") : "unknown, too few batches";
  print(`${topK} wavelength${topK > 1 ? "s" : ""}: stability ${told(own.chanceAdjustedStability)}; its part of the spectrum ${told(own.bandChanceAdjustedStability)}; with references dealt out at random ${random}`);
}
const often = Array.from(own.selectionFrequency, (share, j) => ({ share, j })).sort((a, b) => b.share - a.share).slice(0, 6).filter(({ share }) => share > 0);
print(`chosen most often of ${most}: ${often.map(({ share, j }) => `${+spectra.axis[j].toFixed(1)} (${Math.round(100 * share)} %)`).join(", ")}`);
```

## SRSelector

- Title: Selectivity ratio
- Stage: select
- Purpose: Ranks wavelengths by explained over residual variation on the target projection.
- Use it when: You want to see where the variation of the spectra goes along with the prediction. The model is turned into one direction, that of its predictions; the ratio is what that direction explains at a wavelength over what is left there. A high ratio marks a wavelength that follows the analyte and little else, which helps to explain a model. A PLS-DA model has up to one direction less than classes, several responses up to one each, never more than components; the ratio is of all together.
- Not when: You take a low ratio for useless: a wavelength that corrects for something else in the sample follows that, and the model can need it. The step keeps the choice of the model you give it, so crossValidate refuses it: its error would be too good. Use FoldPLSSelector with method "sr" to predict. A threshold of 1 is a habit, no test: on the beer spectra 26 wavelengths lie above it with 2 components, 11 with 4.
- Also called: sr, target projection, important variables, kvalheim, variable selection, feature selection
- Needs: response
- Compare with: VIPSelector, FoldPLSSelector, plsSelectionWorkflow
- Evidence: patworks_selection.json#modelSelection.cases[SRSelector_single_alg1_scale0]; patworks_selection.json#modelSelection.severalCases[SRSelector_classification]; responses_reference.json#cases[scaled]; prep_reference.json#selectors[SRSelector]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| threshold | Keeps the wavelengths with a ratio above it; 1: more explained than left | | 1 | 1, after a look at the plot |
| center | Subtracts the mean spectrum first; false: the mean counts as variation, and nearly all ratios are high | | true | true |

<!-- expect: ratio above 1: \d+ of \d+ -->
<!-- expect: crossValidate: .*FoldPLSSelector -->
<!-- expect: PLS on all \d+ wavelengths: \d+\.\d{4} at best of \d+ numbers of components -->
<!-- expect: \d components?: all \d+ wavelengths \d+\.\d{4}, the \d+ with the highest ratio \d+\.\d{4} -->
```js
// After SNV: the selectivity ratio of a PLS model at each wavelength, and PLS on the highest, chosen again in every fold.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(4, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const model = await pw.pipeline(pw.pls({ components: most })).fit(spectra);
const { scores } = await model.selectivityRatio();
plot.line({ x: Array.from(cal.axis), ys: [Array.from(scores)], names: ["selectivity ratio"], xLabel: cal.axisUnit || "axis", title: `PLS with ${most} component${most > 1 ? "s" : ""}` });
const kept = pw.srSelector(model);
const { keptColumns } = await pw.pipeline(kept, pw.pls({ components: 1 })).fit(spectra).catch(() => ({ keptColumns: [] })); // refused when no ratio is above the threshold
print(`ratio above 1: ${keptColumns.length} of ${cal.cols}`);
await validated(kept, pw.pls({ components: 1 })).catch(({ message }) => print(`crossValidate: ${message}`));
const topK = Math.max(most, Math.round(cal.cols / 10));
const highest = pw.foldPLSSelector({ method: "sr", topK, supportModel: pw.pls({ components: most }) });
const roomy = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // plain PLS may take more components
const [all, few] = await Promise.all([[[], roomy], [[highest], most]].map(async ([steps, components]) => (await validated(...steps, pw.pls({ components }))).rmsecv));
print(`PLS on all ${cal.cols} wavelengths: ${Math.min(...all).toFixed(4)} at best of ${all.length} numbers of components`);
for (let k = 1; k <= most; k++) print(`${k} component${k > 1 ? "s" : ""}: all ${cal.cols} wavelengths ${all[k - 1].toFixed(4)}, the ${topK} with the highest ratio ${few[k - 1].toFixed(4)}`);
```

## VIPSelector

- Title: VIP
- Stage: select
- Purpose: Ranks wavelengths by their share in the PLS model.
- Use it when: You want to see which wavelengths a PLS model leans on. The mean of the squared VIP is 1, so above 1 means more than the average wavelength. Compare it with the bands you know: a model that leans on noise or on a solvent band deserves a second look. Of a PLS-DA model it tells which wavelengths separate the classes, all of them together, and not which class a wavelength speaks for. A model of several responses has one VIP for all of these.
- Not when: You take 1 for a test: with reference values dealt out at random often a fifth of the wavelengths or more lies above 1 too. The VIP changes with the preprocessing and the number of components. If you remove the wavelengths below 1 and cross-validate afterwards, the error is too good; FoldPLSSelector chooses again in every fold. A high VIP is no proof that the analyte absorbs there.
- Also called: variable importance in projection, important wavelengths, wavelengths that matter, vip scores, vip of several analytes or responses, wavelengths that separate classes, variable selection, feature selection
- Needs: response
- On the page: chart-coef
- Compare with: SRSelector, FoldPLSSelector, selectionStability
- Evidence: patworks_selection.json#plsVip; patworks_selection.json#modelSelection.cases[VIPSelector_single_alg1_scale0]; patworks_selection.json#modelSelection.severalCases[VIPSelector_classification]; responses_reference.json#cases[scaled]

## CARSSelector

- Title: CARS
- Stage: select
- Purpose: Finds a small set of wavelengths by repeated PLS fits in which weak wavelengths drop out.
- Use it when: You expect a few wavelengths to carry the signal, for example to choose filters.
- Not when: You cannot check the result outside the selection: its own RMSECV is always too good. Neighbouring wavelengths can replace each other from run to run, so do not read a kept wavelength as a band assignment.
- Also called: competitive adaptive reweighted sampling, wavelength selection, variable selection, feature selection
- Needs: response
- Compare with: selectionStability, MCUVESelector, IntervalPLSSelector
- Evidence: selectors_reference.json#beer.cars
- Time: 8 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numIterations | Rounds; the number of wavelengths falls from all to two over them | rounds | 50 |
| stopIteration | Keep the wavelengths of this round, without the inner cross-validation | round | leave out |
| numComponents | Most components of the small models | components | as many as your PLS model needs |
| numFolds | Folds of the inner cross-validation | folds | 5 |
| sampleFraction | Share of the samples drawn in each round | | 0.8 |
| seed | Start of the random draws; try a few | | 2300 |
| groupField | Name of the batch column, or of another column of the samples: draws whole batches. Every training set, also inside a cross-validation, must hold at least 2 | | the batch column |
| returnSamples | Keeps the samples drawn in each round | | false |

<!-- expect: kept \d+ of \d+ -->
<!-- expect: chosen in every fold: RMSECV \d+\.\d{4} with [12] components?; full spectrum \d+\.\d{4} with [123], at best \d+\.\d{4} with \d+ -->
```js
// Which wavelengths does CARS keep, and does the model gain when they are chosen again in every fold?
const validated = (...steps) => pw.crossValidate(pw.pipeline(pw.snv(), ...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const training = [...new Set(foldIds)].map((fold) => cal.ids.flatMap((_, i) => (foldIds[i] === fold ? [] : [i]))); // the rows of each training set
const byBatch = whole && training.every((rows) => new Set(rows.map((i) => cal.groups[i])).size > 1); // whole batches are drawn when they are kept whole; that takes 2 of them
const settings = { numComponents: 3, groupField: byBatch ? cal.groupName : "" };
const cars = await pw.carsSelect(pw.preprocess(cal, [pw.snv()]), settings);
const kept = Array.from(cars.selected.axis, (a) => +a.toFixed(1));
print(`kept ${kept.length} of ${cal.cols}: ${kept.slice(0, 20).join(", ")}${kept.length > 20 ? ", ..." : ""}`);
const full = await validated(pw.pls({ components: Math.min(10, cal.cols, ...training.map((rows) => rows.length - 1)) }));
const three = Math.min(3, full.rmsecv.length); // fewer where a training set is that small
let components = 2;
const chosen = () => validated(pw.carsSelector(settings), pw.pls({ components }));
const inside = await chosen().catch(() => ((components = 1), chosen())); // 1 where a fold keeps a single wavelength
print(`chosen in every fold: RMSECV ${inside.rmse.toFixed(4)} with ${components} component${components > 1 ? "s" : ""}; full spectrum ${full.rmsecv[three - 1].toFixed(4)} with ${three}, at best ${Math.min(...full.rmsecv).toFixed(4)} with ${full.bestComponents}`);
if (whole && !byBatch) print("CARS drew samples one by one: a fold leaves fewer than 2 whole batches to draw from. Its choice can then follow a batch.");
```

## CovSelSelector

- Title: CovSel
- Stage: select
- Purpose: Picks wavelengths one by one by covariance with the responses.
- Use it when: You want a handful of wavelengths, for a filter instrument or for MLR, and to know what they lose against the whole spectrum. It takes the wavelength that varies most along with the reference values, removes what that one says from all others, and goes on; so each says something new. As a step it chooses again in every fold. Of several responses it makes one set that serves all.
- Not when: You need the best prediction from whole spectra: PLS averages the noise of all of them, a few points do not. A wavelength with small variation comes late, even when it follows the analyte closely. The number of wavelengths is a choice too: the lowest RMSECV of several numbers is a little too good. Single points suffer more from a shift of the axis between instruments.
- Also called: covariance selection, roger, few wavelengths, filter sensor, variable selection, feature selection
- Needs: response
- Compare with: SPASelector, MLR, IndexSelector, selectionStability
- Evidence: selection_workflows_patworks.json#covSel[recoversEachResponseBand]; selection_workflows_reference.json#covSel[SNV, one response, 15]; responses_reference.json#steps.covSel

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| topK | How many wavelengths; fewer than the training samples | wavelengths | 2 to 8, compared by cross-validation |
| scaleResponses | Divides each property by its SD, so that several count alike. With one property the choice stays the same | | true |
| responseWeights | A weight for each property, when there are several; 0 leaves one out | | leave out |

<!-- expect: the first \d, chosen with all samples: [\d.]+ -->
<!-- expect: 1: \d+\.\d{4}, \d+\.\d{4} -->
<!-- expect: PLS at best \d+\.\d{4}, with \d+ components? -->
```js
// After SNV: MLR on wavelengths that CovSel chooses again in every fold, beside PLS on all of them with as many components.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const all = await validated(pw.pls({ components: most }));
const counts = [1, 2, 3, 4, 6, 8].filter((k) => k <= most);
const first = await pw.pipeline(pw.covSelSelector({ topK: counts.at(-1) }), pw.pls({ components: 1 })).fit(spectra);
print(`the first ${counts.at(-1)}, chosen with all samples: ${Array.from(first.selectors[0].selectionOrder, (j) => +cal.axis[j].toFixed(1)).join(", ")}`);
print("RMSECV of MLR on that many wavelengths, of PLS with that many components");
for (const topK of counts) print(`${topK}: ${(await validated(pw.covSelSelector({ topK }), pw.mlr())).rmse.toFixed(4)}, ${all.rmsecv[topK - 1].toFixed(4)}`);
print(`PLS at best ${Math.min(...all.rmsecv).toFixed(4)}, with ${all.bestComponents} component${all.bestComponents > 1 ? "s" : ""}`);
```

## FoldPLSSelector

- Title: Keep important wavelengths, refitted per fold
- Stage: select
- Purpose: Keeps the variables with the highest VIP, coefficient or ratio, chosen again in every fold.
- Use it when: You want PLS on the wavelengths that matter and an error that includes the choice: every training fold ranks and chooses for itself. It helps most when a large part of the spectrum is noise. Compare with PLS on all wavelengths under the same folds, as the example does. Several responses get one choice for all, led by the one with the largest numbers unless the supporting model has scale: true. Before a classifier, and in screenPLSDA, a plsda() as supportModel keeps the wavelengths that separate the classes.
- Not when: You know which range to trust: cut that. Do not choose once with all samples and cross-validate afterwards: that makes the error too low, as the example shows with reference values dealt out at random. The PLS model behind the ranking needs enough components: with too few it ranks the wrong wavelengths, and the error can be several times that of plain PLS. Every method and number you try is a choice as well.
- Also called: vip threshold, top k, nested selection, leakage, regression coefficient, selectivity ratio, choose wavelengths for classification
- Needs: response
- Compare with: VIPSelector, IntervalPLSSelector, plsSelectionWorkflow, PLS
- Evidence: plsfam_reference.json#foldPlsPipeline; plsfam_patworks.json#foldPls[vip: cross-validated pipeline equals the explicit fold-1 fits]; responses_reference.json#moreSteps.foldPLS; plsda_importance_reference.json#selection
- Time: 8 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | What ranks the wavelengths: "vip"; "sr", the selectivity ratio; "coefficient", the size of the regression coefficient times the SD of the wavelength | | | "vip" |
| threshold | Keeps what lies above it. "sr" and "coefficient" need it or topK | | | 1, with "vip" |
| topK | Keeps this many, the highest; in place of threshold | wavelengths | none | leave out |
| supportModel | The PLS model behind the ranking; before a classifier a plsda(), with "vip" or "sr" | | | pw.pls({ components: as many as your PLS model needs }) |

<!-- expect: PLS on all \d+ wavelengths: \d+\.\d{4} at best of \d+ numbers of components -->
<!-- expect: \d components?: all \d+\.\d{4}; \d+ chosen in every fold \d+\.\d{4}, once with all samples \d+\.\d{4} -->
<!-- expect: references dealt out at random: chosen in every fold \d+\.\d{4}, once with all samples \d+\.\d{4}; their SD \d+\.\d{4}|dealt out at random: \d batches are too few -->
```js
// After SNV: RMSECV of PLS on all wavelengths, on those with the highest VIP in every fold, and on those chosen once (too good as a rule).
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (rows, ...steps) => pw.crossValidate(pw.pipeline(...steps), rows, folds);
const { foldIds } = await validated(spectra, pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(4, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = pw.pls({ components: most });
const topK = Math.max(most, Math.round(cal.cols / 10));
// Change the method, how many are kept, or the model behind the ranking here.
const choose = pw.foldPLSSelector({ topK, supportModel: pls });
const both = async (rows) => {
  const once = pw.selectFeatures({ features: Array.from((await pw.pipeline(choose, pls).fit(rows)).keptColumns) });
  return [(await validated(rows, choose, pls)).rmsecv, (await validated(rows, once, pls)).rmsecv];
};
const roomy = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // plain PLS may take more components
const all = (await validated(spectra, pw.pls({ components: roomy }))).rmsecv;
const [inside, once] = await both(spectra);
for (let k = 1; k <= most; k++) print(`${k} component${k > 1 ? "s" : ""}: all ${all[k - 1].toFixed(4)}; ${topK} chosen in every fold ${inside[k - 1].toFixed(4)}, once with all samples ${once[k - 1].toFixed(4)}`);
print(`PLS on all ${cal.cols} wavelengths: ${Math.min(...all).toFixed(4)} at best of ${all.length} numbers of components`);
// References dealt out at random have nothing to do with the spectra: an honest error is not below their SD. The mean of 10 deals.
const unit = whole ? cal.groups : cal.ids; // the scans of a batch that is kept whole get their values together
const units = [...new Set(unit)];
const training = [...new Set(foldIds)].map((fold) => new Set(unit.filter((_, i) => foldIds[i] !== fold)).size); // samples or batches to learn from
let state = whole || units.length < 10 ? 2300 : 1; // from 1 on, five of them hardly change places
const deal = () => {
  const drawn = units.map((name) => [(state = (state * 48271) % 2147483647), Array.from(cal.y).filter((_, i) => unit[i] === name)]);
  const lists = drawn.sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  const next = (list) => list[list.push(list.shift()) - 1]; // its values in turn
  return Float64Array.from(unit, (name) => next(lists[units.indexOf(name)]));
};
const sums = [0, 0];
if (units.length < 5 || Math.min(...training) < 2) print(`references dealt out at random: ${units.length} batches are too few to deal out`);
else {
  for (let k = 0; k < 10; k++) (await both(new pw.Dataset({ ...spectra, y: deal() }))).forEach((errors, j) => (sums[j] += errors[most - 1] / 10));
  const mean = cal.y.reduce((sum, v) => sum + v, 0) / cal.rows;
  const sd = Math.sqrt(cal.y.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (cal.rows - 1));
  print(`references dealt out at random: chosen in every fold ${sums[0].toFixed(4)}, once with all samples ${sums[1].toFixed(4)}; their SD ${sd.toFixed(4)}`);
}
```

## IntervalPLSSelector

- Title: Interval selection inside the folds
- Stage: select
- Purpose: Chooses intervals again in every fold.
- Use it when: Interval PLS shows that a part of the spectrum does better, and you want an error that includes that choice: every training fold searches for itself. An interval keeps neighbours together, which is easier to explain and to build than single points. It suits spectra of which a large part is noise. Several responses get one choice for all, by the mean of their errors.
- Not when: The samples are batches or several scans of one sample: its own inner folds divide the rows in their order and know no batches, so it can prefer an interval that recognises the batch. You already know the range: cut that; choosing within a good range can make the model worse. Each fold may choose another interval, so the error is that of the method, not of one interval.
- Also called: ipls, nested, region, leakage, sipls, bipls
- Needs: response
- Compare with: intervalPLSSearch, multiIntervalPLSSearch, FoldPLSSelector, RangeSelector
- Evidence: plsfam_reference.json#intervalSelector; plsfam_reference.json#intervalSearch[SNV, width 100]; plsfam_reference.json#multiSearch[forward, up to 3]; responses_reference.json#searches.selector
- Time: 7 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| strategy | "single" keeps the best interval; "forward" adds intervals while the inner error falls; "backward" starts with all and leaves out, which is slow with many | | "forward" |
| width | Points in each interval | points | a tenth of the points |
| step | Points from the start of one interval to the start of the next; fewer than width and they overlap | points | leave out: side by side |
| minIntervals | Fewest intervals it keeps | intervals | 1 |
| maxIntervals | Most intervals it keeps. Left out: 3, or all when there are fewer | intervals | leave out |
| components | Numbers of components the inner search tries, as a list | components | from 1 to as many as your PLS model needs |
| numFolds | Folds of the inner cross-validation, taken in turn along the rows | folds | 5 |
| modelOptions | { scale: true } divides each wavelength by its SD in the inner models; { algorithm: "simpls" } makes them another way, which gives other numbers only with several substances | | leave out |

<!-- expect: PLS on all \d+ wavelengths: \d+\.\d{4} at best of \d+ numbers of components|a fold leaves 2 samples, too few to divide again -->
<!-- expect: \d components?: all \d+\.\d{4}, intervals chosen in every fold \d+\.\d{4}|a fold leaves 2 samples, too few to divide again -->
<!-- expect: with all samples it keeps [\d.]+ to [\d.]+|a fold leaves 2 samples -->
```js
// After SNV: RMSECV of PLS on the intervals each training fold chooses for itself, beside PLS on the whole spectrum.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const training = cal.rows - largest; // the smallest training set
const numFolds = Math.max(2, Math.min(5, training));
const most = Math.max(1, Math.min(5, cal.cols - 1, training - Math.ceil(training / numFolds) - 1)); // the inner folds are smaller still
const width = Math.max(most, Math.ceil(cal.cols / 10));
const choose = pw.intervalPLSSelector({ width, components: Array.from({ length: most }, (_, k) => k + 1), numFolds });
const chosen = (components) => validated(choose, pw.pls({ components })).catch((error) => (components > 1 ? chosen(components - 1) : Promise.reject(error))); // fewer where the interval is that narrow
if (training < 3) print("a fold leaves 2 samples, too few to divide again");
else {
  const roomy = Math.min(10, cal.cols - 1, training - 1); // plain PLS may take more components
  const [all, inside] = [await validated(pw.pls({ components: roomy })), await chosen(most)];
  print(`PLS on all ${cal.cols} wavelengths: ${Math.min(...all.rmsecv).toFixed(4)} at best of ${all.rmsecv.length} numbers of components`);
  inside.rmsecv.forEach((rmsecv, k) => print(`${k + 1} component${k ? "s" : ""}: all ${all.rmsecv[k].toFixed(4)}, intervals chosen in every fold ${rmsecv.toFixed(4)}`));
  const kept = Array.from((await pw.pipeline(choose, pw.pls({ components: 1 })).fit(spectra)).keptColumns);
  const ranges = kept.reduce((list, j, k) => (k && kept[k - 1] === j - 1 ? list.at(-1).splice(1, 1, j) : list.push([j, j]), list), []);
  print(`with all samples it keeps ${ranges.map((ends) => ends.map((j) => +cal.axis[j].toFixed(1)).join(" to ")).join(" and ")}`);
}
if (whole) print("The inner folds divide the samples one by one, not in whole batches. The choice can then follow a batch.");
```

## MCUVESelector

- Title: MC-UVE
- Stage: select
- Purpose: Removes wavelengths whose coefficients are unstable.
- Use it when: Much of the spectrum is noise and you want to leave out the wavelengths whose regression coefficient changes from one part of the samples to the next. It fits PLS many times on random parts and compares the mean of each coefficient with its SD. It removes what is useless; it does not look for the fewest wavelengths. Of several responses, a wavelength stays that is stable for one of them.
- Not when: You leave numComponents at 2 while your model needs more: a coefficient can be very stable and still belong to the wrong wavelengths, and with topK the error can be several times that of plain PLS. The threshold of 1 removes little. Neighbours are stable together, so many wavelengths of one band stay. Give groupField when a sample has several scans.
- Also called: monte carlo, uninformative variable elimination, stability, uve, variable selection, feature selection
- Needs: response
- Compare with: CARSSelector, FoldPLSSelector, selectionStability
- Evidence: selectors_patworks.json#mcuve[moments equal per-draw PLS fits]; selectors_reference.json#beer.mcuve; responses_reference.json#steps.mcuve
- Time: 38 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| topK | Keeps this many, the most stable; in place of threshold | wavelengths | none | a tenth of the wavelengths |
| threshold | Keeps the wavelengths whose mean coefficient is more than this many SDs | SD | | 1; higher removes more |
| numComponents | Components of the PLS models | components | | as many as your PLS model needs |
| scale | Divides each wavelength by its SD before those models | | | false |
| numResamples | How many models | models | | 100 |
| sampleFraction | Share of the samples, or of the batches, in each model | | | 0.75 |
| seed | Start of the random draws | | | 2300 |
| groupField | Name of the batch column, or of another column of the samples: draws whole batches. Every training set, also inside a cross-validation, must hold at least 2, better many more | | | the batch column |
| returnSamples | Keeps the samples drawn for each model | | | false |

<!-- expect: all \d+ wavelengths: \d+\.\d{4} at best of \d+, with \d+ components?|a fold leaves 2 samples, too few to draw from -->
<!-- expect: mean above 1 SD \(\d+ with all samples\): \d+\.\d{4} at best of \d+, with \d+ components?|a fold leaves 2 samples -->
```js
// After SNV: RMSECV of PLS on all wavelengths, and on the stable ones, which every training fold chooses for itself.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const training = [...new Set(foldIds)].map((fold) => cal.ids.flatMap((_, i) => (foldIds[i] === fold ? [] : [i]))); // the rows of each training set
const most = Math.max(1, Math.min(4, cal.cols - 1, Math.floor(Math.min(...training.map((rows) => rows.length)) / 2) - 1));
const settings = { numComponents: most, groupField: whole && training.every((rows) => new Set(rows.map((i) => cal.groups[i])).size > 1) ? cal.groupName : "" }; // draws whole batches when they are kept whole
if (settings.groupField) await validated(pw.mcuveSelector(settings), pw.pls({ components: 1 })).catch(() => (settings.groupField = "")); // refused where they are too few or too small
const topK = Math.max(most, Math.round(cal.cols / 10));
const limit = Math.max(1, Math.min(10, cal.cols - 1, Math.min(...training.map((rows) => rows.length)) - 1)); // plain PLS may take more components
const lowest = async (steps, components = most) => {
  const result = await validated(...steps, pw.pls({ components })).catch((error) => (components > 1 ? null : Promise.reject(error)));
  if (!result) return lowest(steps, components - 1); // a fold keeps fewer wavelengths than components
  return `${Math.min(...result.rmsecv).toFixed(4)} at best of ${components}, with ${result.bestComponents} component${result.bestComponents > 1 ? "s" : ""}`;
};
const count = async (choose) => (await pw.pipeline(choose, pw.pls({ components: 1 })).fit(spectra)).keptColumns.length;
if (training.some((rows) => rows.length < 3)) print("a fold leaves 2 samples, too few to draw from");
else {
  print(`all ${cal.cols} wavelengths: ${await lowest([], limit)}`);
  const above = pw.mcuveSelector(settings);
  print(`mean above 1 SD (${await count(above)} with all samples): ${await lowest([above])}`);
  print(`the ${topK} most stable: ${await lowest([pw.mcuveSelector({ ...settings, topK })])}`);
}
if (whole && !settings.groupField) print("MC-UVE drew samples one by one: the batches of a fold are too few or too small to draw whole ones. Its choice can then follow a batch.");
```

## RecursivePLSSelector

- Title: Recursive PLS (rPLS)
- Stage: select
- Purpose: Repeats PLS with its own coefficients as weights until few wavelengths remain.
- Use it when: You want few wavelengths without fixing how many: each round multiplies every wavelength by its coefficient, so strong ones grow and weak ones fade. It needs no random draws, so it gives the same answer each time. Then compare several numbers of rounds with PLS on all wavelengths.
- Not when: You rely on the start values: the result depends strongly on the number of components and of rounds, and of the 926 wavelengths of the beer spectra 2 rounds with 3 components keep 323 and 8 rounds 3; with 7 components they keep 337 and 17. Look at how many it keeps. Trying many settings and taking the lowest RMSECV is a choice that needs samples of its own to judge.
- Also called: rpls, rinnan, recursive weighted, variable selection, feature selection
- Needs: response
- Compare with: CARSSelector, CovSelSelector, FoldPLSSelector
- Evidence: selection_workflows_patworks.json#recursivePLS[recursiveUpdateMatchesWeightedPLS]; selection_workflows_reference.json#recursivePLS[raw defaults]
- Time: 9 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components of the PLS model in each round | components | as many as your PLS model needs, or one less |
| maxIterations | Rounds; more keep fewer wavelengths | rounds | 4, then compare 2 and 8 |
| threshold | Keeps the wavelengths whose weight at the end is at least this share of the largest | | 0.01 |
| tolerance | Stops early when no weight changes more than this | | 1e-8 |

<!-- expect: PLS on all \d+ wavelengths: \d+\.\d{4} at best of \d+, with \d+ components? -->
<!-- expect: \d components? in each round, 2 rounds: keeps \d+ with all samples; chosen in every fold \d+\.\d{4} -->
```js
// After SNV: how many wavelengths rPLS keeps, and the RMSECV of PLS on those that every training fold keeps for itself.
// All of these are tries, so the lowest error is a little too good.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const limit = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const all = await validated(pw.pls({ components: limit }));
print(`PLS on all ${cal.cols} wavelengths: ${Math.min(...all.rmsecv).toFixed(4)} at best of ${limit}, with ${all.bestComponents} component${all.bestComponents > 1 ? "s" : ""}`);
for (const numComponents of new Set([3, 6].map((k) => Math.min(k, limit)))) {
  for (const maxIterations of [2, 4, 8]) {
    const choose = pw.recursivePLSSelector({ numComponents, maxIterations });
    let components = numComponents;
    const chosen = () => validated(choose, pw.pls({ components })).catch((error) => (components-- > 1 ? chosen() : Promise.reject(error))); // fewer components where a fold keeps fewer wavelengths
    const { rmsecv, bestComponents } = await chosen();
    const { keptColumns } = await pw.pipeline(choose, pw.pls({ components: 1 })).fit(spectra);
    const error = `${Math.min(...rmsecv).toFixed(4)} at best of ${components}, with ${bestComponents} component${bestComponents > 1 ? "s" : ""}`;
    print(`${numComponents} component${numComponents > 1 ? "s" : ""} in each round, ${maxIterations} rounds: keeps ${keptColumns.length} with all samples; chosen in every fold ${error}`);
  }
}
```

## SPASelector

- Title: SPA
- Stage: select
- Purpose: Picks wavelengths with little overlap.
- Use it when: You want a few wavelengths for MLR that say different things, and cannot or will not use the reference values for the choice. It starts at the wavelength with the largest variation and adds, each time, the one that the chosen ones explain least. First cut the noisy ends and smooth.
- Not when: Part of the spectrum is noise: noise overlaps with nothing, so it is chosen first, and the model can be worse than the mean. It does not know what you want to predict; CovSel does. The number of wavelengths is still chosen with the reference values, by cross-validation. This is one chain from one start; the published method tries every start and compares them on validation samples.
- Also called: successive projections algorithm, collinearity, mlr, few wavelengths, variable selection, feature selection
- Needs: response
- Compare with: CovSelSelector, MLR, IndexSelector
- Evidence: selectors_patworks.json#spa[projection chain removes collinearity]; selectors_reference.json#beer.spa
- Time: 7 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numVariables | How many wavelengths; fewer than the training samples | wavelengths | 2 to 10, compared by cross-validation |
| startIndex | Column of the first wavelength, from 0. Left out: the one that varies most | | leave out |

<!-- expect: SNV, \d wavelengths?: SPA \d+\.\d{4}, CovSel \d+\.\d{4}; PLS on all \d+\.\d{4} -->
<!-- expect: smoothed, then SNV: SPA takes [\d.]+ -->
```js
// RMSECV of MLR on wavelengths chosen by SPA and by CovSel in every fold, and of PLS on all of them with as many components.
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(8, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const points = 2 * Math.min(10, Math.floor((cal.cols - 1) / 2)) + 1; // 21, or an odd number that fits
const ways = { SNV: [pw.snv()], "smoothed, then SNV": [pw.savgol({ window: points, polyOrder: 2, derivative: 0 }), pw.snv()] };
for (const [name, steps] of Object.entries(ways)) {
  const model = await pw.pipeline(...steps, pw.spaSelector({ numVariables: most }), pw.mlr()).fit(cal);
  print(`${name}: SPA takes ${Array.from(model.keptColumns, (j) => +cal.axis[j].toFixed(1)).join(", ")}`);
  const { rmsecv } = await validated(...steps, pw.pls({ components: most }));
  for (const k of new Set([2, 4, 6, 8].map((k) => Math.min(k, most)))) {
    const [spa, covsel] = await Promise.all([pw.spaSelector({ numVariables: k }), pw.covSelSelector({ topK: k })].map(async (choose) => (await validated(...steps, choose, pw.mlr())).rmse));
    print(`${name}, ${k} wavelength${k > 1 ? "s" : ""}: SPA ${spa.toFixed(4)}, CovSel ${covsel.toFixed(4)}; PLS on all ${rmsecv[k - 1].toFixed(4)}`);
  }
}
```

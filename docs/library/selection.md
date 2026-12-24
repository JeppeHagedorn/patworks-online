# Selection of wavelengths

## IndexSelector

- Title: Keep given wavelengths
- Stage: select
- Purpose: Keeps the variables you name.
- Also called: pick wavelengths variables columns filter instrument sensor
- Needs: nothing
- Script name: selectFeatures

## RangeSelector

- Title: Keep wavelength ranges
- Stage: select
- Purpose: Keeps one or more ranges of the axis.
- Also called: window cut crop region trim interval wavelengths
- Needs: nothing
- On the page: window-from
- Script name: selectRange

## intervalPLSSearch

- Title: Interval PLS
- Stage: select
- Purpose: Fits one PLS model per wavelength interval and compares them.
- Also called: ipls region wavelength selection window norgaard
- Needs: response
- On the page: check-ipls

## intervalSteps

- Title: Intervals as steps
- Stage: select
- Purpose: Makes one range-selection step per interval, for your own search.
- Also called: ipls windows moving
- Needs: nothing

## multiIntervalPLSSearch

- Title: Combine intervals
- Stage: select
- Purpose: Searches for the best combination of wavelength intervals.
- Also called: ipls sipls bipls forward backward synergy region
- Needs: response
- On the page: check-ipls

## plsSelectionWorkflow

- Title: Selection by VIP or SR as one step
- Stage: select
- Purpose: Fits PLS and keeps variables above a threshold, for stability studies.
- Also called: vip sr selection
- Needs: response

## selectionStability

- Title: Is the selection stable?
- Stage: select
- Purpose: Repeats a variable selection on resampled data and counts what stays.
- Also called: reproducible wavelengths nogueira jaccard resampling stability selection
- Needs: response

## SRSelector

- Title: Selectivity ratio
- Stage: select
- Purpose: Ranks wavelengths by explained over residual variation on the target projection.
- Also called: sr target projection important variables kvalheim
- Needs: response

## VIPSelector

- Title: VIP
- Stage: select
- Purpose: Ranks wavelengths by their share in the PLS model.
- Also called: variable importance in projection important wavelengths
- Needs: response
- On the page: chart-coef

## CARSSelector

- Title: CARS
- Stage: select
- Purpose: Finds a small set of wavelengths by repeated PLS fits in which weak wavelengths drop out.
- Use it when: You expect a few wavelengths to carry the signal, for example to choose filters.
- Not when: You cannot check the result outside the selection: its own RMSECV is always too good. Neighbouring wavelengths can replace each other from run to run, so do not read a kept wavelength as a band assignment.
- Also called: competitive adaptive reweighted sampling, wavelength selection, variable selection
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
- Purpose: Picks wavelengths one by one by covariance with the response.
- Also called: covariance selection roger few wavelengths filter sensor
- Needs: response

## FoldPLSSelector

- Title: Keep important wavelengths, refitted per fold
- Stage: select
- Purpose: Keeps the variables with the highest VIP, coefficient or ratio, chosen again in every fold.
- Also called: vip threshold top k nested selection leakage
- Needs: response

## IntervalPLSSelector

- Title: Interval selection inside the folds
- Stage: select
- Purpose: Chooses intervals again in every fold.
- Also called: ipls nested region leakage
- Needs: response

## MCUVESelector

- Title: MC-UVE
- Stage: select
- Purpose: Removes wavelengths whose coefficients are unstable.
- Also called: monte carlo uninformative variable elimination stability
- Needs: response

## RecursivePLSSelector

- Title: Recursive PLS (rPLS)
- Stage: select
- Purpose: Repeats PLS with its own coefficients as weights until few wavelengths remain.
- Also called: rpls rinnan recursive weighted
- Needs: response

## SPASelector

- Title: SPA
- Stage: select
- Purpose: Picks wavelengths with little overlap.
- Also called: successive projections algorithm collinearity mlr few wavelengths
- Needs: nothing

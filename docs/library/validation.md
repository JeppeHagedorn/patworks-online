# Validation

## SplitConformalRegressor

- Title: Prediction intervals
- Stage: validate
- Purpose: Puts an interval around every prediction that holds the true value with the share you ask for.
- Use it when: A single number is not enough and you do not want to assume a normal error. It goes around the model you use, an average of several models (predictionEnsemble) too: write that in place of the model in the example.
- Not when: The new samples come from other conditions than the calibration; the promise then fails. All intervals have the same width. With few samples use a lower coverage: 95 % needs at least 19 samples set aside.
- Also called: conformal, uncertainty, confidence interval, error bar, coverage, prediction uncertainty
- Needs: response, new spectra
- Script name: splitConformal
- Compare with: bootstrapPLS, PredictionEnsemble, intervals
- Evidence: uncertainty_patworks.json#conformal; uncertainty_reference.json#conformal; wrapped_responses_reference.json#conformal

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| coverage | Share of new samples whose true value should lie inside | | 0.95 |
| method | Of several responses "marginal" covers each by itself, "joint" all of a sample together, as a rule with wider intervals; the same for one | | "marginal" |
| calibrationFraction | Share of the calibration samples set aside to set the width | | 0.25; more with few samples |
| seed | Which samples are set aside | | 2300 |
| groups | Keeps the scans of a batch together: true for the batches of the data, or the name of another column of the samples | | true when samples were scanned more than once |

<!-- expect: \d+ (samples|batches) set the width: every prediction \+- \d+\.\d{3} at \d+ % coverage -->
```js
// Predictions of the new spectra with an interval. The reference values of these samples are not used.
const calibrationFraction = 0.4;
const fit = async (groups) => {
  const setAside = Math.floor((groups ? new Set(cal.groups).size : cal.rows) * calibrationFraction);
  const coverage = [0.95, 0.9, 0.8, 0.7].find((c) => Math.ceil((setAside + 1) * c) <= setAside) ?? 0.5; // the highest that so few allow
  return pw.splitConformal(template, { coverage, calibrationFraction, groups }).fit(cal);
};
let byBatch = whole; // whole batches are set aside when they are kept whole
const model = await fit(byBatch).catch((error) => (whole ? fit((byBatch = false)) : Promise.reject(error))); // no when the batches that are left are too small for the model
const p = await model.predict(fresh);
print(`${model.calibrationCount} ${byBatch ? "batches" : "samples"} set the width: every prediction +- ${p.width.toFixed(3)} at ${100 * model.coverage} % coverage`);
if (whole && !byBatch) print("Samples were set aside one by one: without whole batches too few samples were left for this model. For a new batch the interval is then too narrow.");
if (!whole && new Set(cal.groups).size > 1) print("Samples are set aside one by one, but batches differ: the interval is too narrow for a new batch.");
table(p.ids.slice(0, 15).map((id, i) => ({ id, predicted: +p.values[i].toFixed(3), lower: +p.lower[i].toFixed(3), upper: +p.upper[i].toFixed(3) })));
```

## bootstrapPCA

- Title: Bootstrap of a PCA
- Stage: validate
- Purpose: Shows how certain the loadings and scores of a PCA are, by refitting it on resampled spectra.
- Use it when: You want to read bands in a loading, or a pattern in a score plot, and ask whether other samples of the same kind would have given it. Look first whether the component itself comes back: loadings.mean against loadings.original. Only then look where the band of the loading stays clear of zero. Take simultaneousLower and simultaneousUpper for that: they are made for all wavelengths of a component together.
- Not when: You read the intervals wavelength by wavelength (lower and upper): on beer they are clear of zero at hundreds of wavelengths even for a component that hardly comes back. Two components that explain nearly as much change places or mix from one refit to the next, so their loadings mean little one by one. Scans of one sample drawn one by one make everything look certain: draw whole batches. varianceExplained has no interval. New batches of another kind are not covered.
- Also called: confidence interval, loadings, scores, resampling, uncertainty, stability
- Needs: nothing
- Compare with: PCA, bootstrapPLS, scoreEllipse
- Evidence: uncertainty_reference.json#bootstrapPCA; uncertainty_patworks.json#bootstrap[degenerateJackknifeAndGlobalScoresAreLabelledHonestly]
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numBootstraps | Refits, each on spectra drawn with replacement; at least 50 | | 500 | 500; 2000 for a report |
| confidence | Level of the intervals | | 0.95 | 0.95 |
| method | How an interval comes from the refits: "percentile" takes their quantiles, "basic" mirrors them, "bc" corrects their bias, "bca" also their skewness | | "bca" | "bca" |
| resample | What is drawn: "samples", whole "groups", or a "moving-block" of consecutive spectra, for a series in time | | "samples" | "groups" when samples were scanned more than once |
| groups | true for the batches of the data, the name of another column of the samples, or one label for each. It counts with resample: "groups" | | none | true with resample: "groups" |
| blockLength (only with resample: "moving-block") | Spectra in a block; left out, the cube root of their number | spectra | none | as long as neighbours resemble each other |
| quantities | What gets intervals | | ["loadings", "scores"] | leave out |
| extraComponents | Components fitted beyond those you ask for, so that one that changes places is found again | components | 1 | 1 |
| alignment | How a refit is matched to the original: "correlation" by sign and order, "procrustes" by a rotation, after which it no longer shows that components mix | | "correlation" | "correlation" |
| procrustesMode (only with alignment: "procrustes") | What the rotation fits: the "scores", the "loadings" or "both" | | "both" | "both" |
| allowReflection (only with alignment: "procrustes") | Whether that rotation may also mirror | | true | true |
| jackknife | The refits without one sample (or batch) that "bca" needs. "auto" makes them up to 2000 samples; without them "bca" becomes "bc" | | "auto" | "auto" |
| keepBootstraps | Keeps every refit | | false | false |
| seed | Which samples are drawn | | 0 | 0 |
| maxMemoryMB | Refuses a run that needs more memory; at most 3072 | MB | 512 | 512 |

<!-- expect: component 1: \d+\.\d\d % of the variance; a refit agrees with it by \d\.\d\d; clear of zero at \d+ of \d+ wavelengths one by one, \d+ all together -->
```js
// Which components of a PCA after SNV would other samples of the same kind give again? 1 is the same loading in every refit, 0 nothing in common.
const few = (count, most) => Array.from({ length: count }, (_, i) => i).filter((i) => i % Math.ceil(count / most) === 0);
const [samples, channels] = [few(cal.rows, 100), few(cal.cols, 1000)]; // of a large set a part, or 300 refits take many minutes
const some = await (await pw.fitSteps([pw.selectFeatures({ features: channels })], cal)).transform(cal.take(samples));
if (some.X.length < cal.X.length) print(`a part of the data: ${some.rows} of ${cal.rows} samples, ${some.cols} of ${cal.cols} wavelengths; with all samples the intervals are narrower`);
const units = whole ? new Set(some.groups).size : some.rows; // whole batches are drawn when they are kept whole
const components = Math.max(1, Math.min(5, some.cols - 2, units - 3));
const boot = await pw.bootstrapPCA({ components, steps: [pw.snv()] }, some, { numBootstraps: 300, resample: whole ? "groups" : "samples", groups: whole });
const wavelengths = Array.from(some.axis.keys());
for (let k = 0; k < components; k++) {
  const [original, mean, lower, upper, low, high] = ["original", "mean", "lower", "upper", "simultaneousLower", "simultaneousUpper"].map((name) => wavelengths.map((j) => boot.loadings[name].values[j * components + k]));
  const agrees = original.reduce((sum, v, j) => sum + v * mean[j], 0);
  const clear = (from, to) => wavelengths.filter((j) => from[j] > 0 || to[j] < 0).length;
  print(`component ${k + 1}: ${(100 * boot.varianceExplained[k]).toFixed(2)} % of the variance; a refit agrees with it by ${agrees.toFixed(2)}; clear of zero at ${clear(lower, upper)} of ${some.cols} wavelengths one by one, ${clear(low, high)} all together`);
}
print(`${boot.numValid} refits, each from ${units} ${whole ? "batches" : "samples"} drawn with replacement`);
if (!whole && new Set(cal.groups).size > 1) print("Samples are drawn one by one, but batches differ: the intervals are too narrow for new batches.");
```

## bootstrapPLS

- Title: Bootstrap of a PLS model
- Stage: validate
- Purpose: Gives intervals for coefficients, VIP, loadings and predictions of a PLS model by refitting it on resampled data.
- Use it when: You want to know which parts of the regression vector, or of VIP, would come back with other samples of the same kind. Read simultaneousLower and simultaneousUpper: they are made for all wavelengths together. queryX adds an interval for the prediction of each new spectrum, and gives up no sample for it, as SplitConformalRegressor must.
- Not when: You read wavelength by wavelength (lower and upper): on beer 250 to 550 of the 926 coefficients are "clear of zero" even with shuffled reference values. With many components for few samples the intervals for all together fail too: with 4, a few coefficients stayed clear in each of 20 shuffles, with 2 in none. So shuffle yours, as the example does. Clear of zero is no proof of a band of the analyte. The intervals do not know that you chose the model. Draw scans of one sample together.
- Also called: confidence interval, prediction interval, coefficients, regression vector, vip, uncertainty, resampling, jackknife, out of bag
- Needs: response
- Compare with: SplitConformalRegressor, VIPSelector, selectionStability, bootstrapPCA
- Evidence: uncertainty_reference.json#bootstrapPLS; uncertainty_patworks.json#bootstrap[groupsRemainWholeAndJackknifeDeletesGroups]; uncertainty_patworks.json#bootstrap[jackknifePlusRanksAreTheExactOrderStatistics]; uncert2_reference.json#bootstrapGroups; uncert2_reference.json#bootstrapGaps; wrapped_responses_reference.json#bootstrap

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numBootstraps | Refits, each on samples drawn with replacement; at least 50 | | 500 | 500; 2000 for a report |
| confidence | Level of the intervals | | 0.95 | 0.95 |
| method | How an interval comes from the refits: "percentile" takes their quantiles, "basic" mirrors them, "bc" corrects their bias, "bca" also their skewness | | "bca" | "bca" |
| resample | What is drawn: "samples", whole "groups", or a "moving-block" of consecutive spectra, for a series in time. "wild-rademacher" and "wild-mammen" keep the spectra and change the residuals instead: for reference errors that differ in size | | "samples" | "groups" when samples were scanned more than once |
| groups | true for the batches of the data, the name of another column of the samples, or one label for each. It counts with resample: "groups" and with the two wild ones. A model that centres within batches (GroupCenter) then needs unseenGroup: "centroid": most draws lack a batch | | none | true with resample: "groups" |
| blockLength (only with resample: "moving-block") | Samples in a block; left out, the cube root of their number | samples | none | as long as neighbours resemble each other |
| queryX | New spectra: each gets a prediction with an interval for its reference value, in queryPrediction. At 95 % it takes 19 calibration spectra; with fewer it has no end. It counts scans, not batches: with 5 or 10 batches the interval is too narrow for a new one, also with resample: "groups". Not with the wild ones | | none | your new spectra |
| quantities | What gets intervals: "reg" are the coefficients; hold "vip" against 1, not against zero; "scores" can be added. Of several responses "reg" and "vip" have a column for each | | ["loadings", "weights", "reg", "vip"] | ["reg", "vip"] |
| alignment | How the components of a refit are matched to the original: "correlation" by sign and order, "procrustes" by a rotation. Coefficients and VIP do not depend on it | | "correlation" | "correlation" |
| procrustesMode (only with alignment: "procrustes") | What the rotation fits: the "scores", the "loadings" or "both" | | "both" | "both" |
| allowReflection (only with alignment: "procrustes") | Whether that rotation may also mirror | | true | true |
| jackknife | The refits without one sample (or batch) that "bca" needs. "auto" makes them up to 2000 samples; without them "bca" becomes "bc" | | "auto" | "auto" |
| keepBootstraps | Keeps every refit | | false | false |
| seed | Which samples are drawn | | 0 | 0 |
| maxMemoryMB | Refuses a run that needs more memory; at most 3072 | MB | 512 | 512 |

<!-- expect: as measured: (\d+ of \d+ coefficients clear of zero one by one, \d+ all together|too few samples) -->
<!-- expect: values of other samples: (\d+ of \d+ coefficients clear of zero one by one, \d+ all together|too few samples|\d batch(es)? (is|are) too few to deal out) -->
```js
// Which coefficients come back with other samples of the same kind? Then the same with the reference values dealt out at random, where none should.
const few = (count, most) => Array.from({ length: count }, (_, i) => i).filter((i) => i % Math.ceil(count / most) === 0);
const [samples, channels] = [few(cal.rows, 200), few(cal.cols, 1000)]; // of a large set a part, or the refits take many minutes
const some = await (await pw.fitSteps([pw.selectFeatures({ features: channels })], cal)).transform(cal.take(samples));
if (some.X.length < cal.X.length) print(`a part of the data: ${some.rows} of ${cal.rows} samples, ${some.cols} of ${cal.cols} wavelengths; with all samples the intervals are narrower`);
const unit = whole ? some.groups : some.ids; // the scans of a batch that is kept whole get their values together
const units = [...new Set(unit)];
let state = 1;
const place = units.map(() => (state = (state * 48271) % 2147483647));
const order = Array.from(units.keys()).sort((a, b) => place[a] - place[b]);
const from = (k) => order[whole || units.length < 10 ? (order.indexOf(k) + 1) % order.length : k]; // a few samples or batches in a random circle, each with the values of the next, so that none keeps its own
const lists = units.map((_, k) => Array.from(some.y).filter((_, i) => unit[i] === units[from(k)]));
const next = (list) => list[list.push(list.shift()) - 1]; // its values in turn
const dealt = new pw.Dataset({ ...some, y: Float64Array.from(unit, (name) => next(lists[units.indexOf(name)])) });
const least = 2 * (template.steps.at(-1).components ?? 1) + 2; // samples that a bootstrap of so many components takes
const fits = [];
for (const [name, rows] of [["as measured", some], ["values of other samples", dealt]]) {
  if (rows.rows < least) print(`${name}: too few samples, ${rows.rows}; with this number of components it takes ${least}`);
  else if (rows === dealt && whole && units.length < 5) print(`${name}: ${units.length} batch${units.length > 1 ? "es are" : " is"} too few to deal out`);
  else {
    const { regressionCoefficients: b, oobPrediction } = await pw.bootstrapPLS(template, rows, { numBootstraps: 300, resample: whole ? "groups" : "samples", groups: whole, quantities: ["reg"] }); // whole batches when they are kept whole
    const clear = (from, to) => b.original.values.filter((_, j) => from.values[j] > 0 || to.values[j] < 0).length;
    print(`${name}: ${clear(b.lower, b.upper)} of ${some.cols} coefficients clear of zero one by one, ${clear(b.simultaneousLower, b.simultaneousUpper)} all together; error of samples not drawn ${oobPrediction.rmse.toFixed(4)}`);
    fits.push(b);
  }
}
if (fits[1]) {
  const { original, simultaneousLower, simultaneousUpper } = fits[1];
  const wrong = original.values.filter((_, j) => simultaneousLower.values[j] > 0 || simultaneousUpper.values[j] < 0).length;
  if (wrong) print(`With the values of other samples none should be, but all together ${wrong} still ${wrong === 1 ? "is" : "are"}: so few prove nothing in the model as measured either.`);
  else print("With the values of other samples none is, all together, as it should be; another shuffle can still give some.");
}
if (!whole && new Set(cal.groups).size > 1) print("Samples are drawn one by one, but batches differ: the intervals are too narrow for new batches.");
if (fits.length) {
  const { original, simultaneousLower, simultaneousUpper } = fits[0];
  const ys = [original, simultaneousLower, simultaneousUpper].map(({ values }) => values);
  plot.line({ x: some.axis, ys, names: ["coefficients", "lower", "upper"], xLabel: cal.axisUnit, yLabel: "coefficient", title: "Intervals for all wavelengths together" });
}
```

## imputedCrossValidate

- Title: Cross-validation with gaps
- Stage: validate
- Purpose: Cross-validates spectra with missing readings, filling the gaps anew in each fold.
- Use it when: Some spectra lack readings, and you want the error of the model as it will be used: with the gaps filled. In each fold the filling learns from the training samples only; filling the whole table once lets the samples that judge take part. It is crossValidate with fittedImputerStep as the first step; use that step for the final model too. The option imputer says how. Compare several ways, and a model without that stretch: filled gaps in the calibration can make predictions of complete spectra worse too.
- Not when: New spectra with gaps will get no prediction: then leave the samples with gaps out here too. The RMSECV mixes samples with and without gaps, so a few bad ones hide in it; look at the samples with gaps by themselves. Where a reading is missing because of its value, as in a saturated band, no filling is right, and no cross-validation shows it. Leave out a wavelength without any reading in a training set: "mean" and "median" stop there, but "interpolate" fills it without a word.
- Also called: nan, missing values, gaps, impute, imputation, cross validation
- Needs: response
- Compare with: FittedImputer, crossValidate, IndexSelector
- Evidence: cv_patworks.json#cases[imputed leave-one-out, weighted pooled R2]; missing_patworks.json#trainingFill
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| imputer | What fills the gaps: pw.fittedImputer({ strategy: "interpolate" }) draws a line between the neighbouring wavelengths; "mean" and "median" take that of the training samples at the wavelength. Left out, the mean | | none | "interpolate" for gaps of a few points; for wider ones compare |
| method | How samples are left out: "venetian" (every fifth), "contiguous", "kfold" (at random), "loo" (one at a time) or "groups" (one batch at a time) | | "venetian" | as your model; "groups" when samples were scanned more than once |
| folds | Number of folds; not with "loo" and "groups" | | 5 | 5 |
| blockSize | Neighbours that stay together with "venetian", such as 2 for duplicates | samples | 1 | scans per sample |
| foldIds | Your own folds: a number for each sample, instead of method | | none | leave out |
| splits | Any design of makeSplits, instead of method | | none | leave out |
| groups | Checks that batches stay whole: true for the batches of the data, or the name of another column of the samples. Folds that split one are refused | | none | true, when batches are kept together |
| scoring | The number in score: "rmse", "mae", "r2", ..., or a function of yours. "auto" is the RMSE, or for classes the score of the classifier. rmse stays the RMSE | | none | leave out |
| aggregation | Of a scoring: "pooled", one score of all predictions, which "auto" is too, or "mean-fold", the mean of the scores of the folds | | none | leave out |
| weights | One weight for each sample, in the score only | | none | leave out |
| sampleWeights | Another name for weights | | none | leave out |

<!-- expect: nothing missing: RMSECV \d+\.\d{4}; the samples without a gap \d+\.\d{4}, those with one \d+\.\d{4} -->
<!-- expect: filled with interpolate: RMSECV \d+\.\d{4}; the samples without a gap \d+\.\d{4}, those with one \d+\.\d{4} -->
<!-- expect: without that stretch in any sample: (RMSECV \d+\.\d{4}|not possible) -->
```js
// Take a tenth of the wavelengths from every fourth sample, as if the instrument had failed there, and cross-validate what is left.
const width = Math.max(1, Math.round(cal.cols / 10));
const from = Math.floor((cal.cols - width) / 2);
const hit = (i) => i % 4 === 1;
const gone = (j) => j >= from && j < from + width;
const gappy = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (hit(Math.floor(k / cal.cols)) && gone(k % cal.cols) ? NaN : v)) });
const report = (name, { predictions }) => {
  const error = (keep) => {
    const squares = Array.from(predictions.values).flatMap((v, i) => (keep(i) ? [(v - cal.y[i]) ** 2] : []));
    return Math.sqrt(squares.reduce((a, b) => a + b) / squares.length).toFixed(4);
  };
  print(`${name}: RMSECV ${error(() => true)}; the samples without a gap ${error((i) => !hit(i))}, those with one ${error(hit)}`);
};
report("nothing missing", await pw.crossValidate(template, cal, folds));
for (const strategy of ["mean", "median", "interpolate"]) report(`filled with ${strategy}`, await pw.imputedCrossValidate(template, gappy, { ...folds, imputer: pw.fittedImputer({ strategy }) }));
const rest = Array.from(cal.axis.keys()).filter((j) => !gone(j));
if (rest.length > 2 && !template.steps.at(-1).pureSpectra) report("without that stretch in any sample", await pw.imputedCrossValidate(pw.pipeline(pw.selectFeatures({ features: rest }), ...template.steps), gappy, folds));
else print("without that stretch in any sample: not possible with so few wavelengths, or with pure spectra of all of them");
```

## nestedValidate

- Title: Nested cross-validation
- Stage: validate
- Purpose: Judges a search for the best model on samples that the search never used.
- Use it when: You compared preprocessings, windows or numbers of components by RMSECV and took the lowest. That lowest value is too good, the more so the more you compared and the fewer samples you have. Here the whole search runs again in every training set, and the samples left out judge what it chose. Report this error; then run the search once on all samples for the model to use. Several responses count by their mean, classifiers by right classes, without reference values.
- Not when: You want the error of one model with fixed settings; crossValidate gives that. The result belongs to the search, not to one model: each fold may choose another. If these differ much, the choice hangs on a few samples. Everything you decided by looking at these samples, such as outliers or the window, must be inside the search, or it is too good again. Whole batches must be left out on both levels. It is no test of next year's samples; windows in time on both levels come nearest.
- Also called: double cross validation, cv2, unbiased, optimism, search bias, selection bias, overfitting
- Needs: response
- Compare with: gridSearch, plsPathSearch, permutationTest, crossValidate
- Evidence: workflows_patworks.json#nestedValidate; workflows_reference.json#nestedValidate[snvAndDerivativePls]; searches_reference.json#designs.repeats.nested; searches_reference.json#inTime

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | How samples are left out of the search: "venetian" (every fifth), "contiguous", "kfold" (at random), "loo" (one at a time) or "groups" (one batch at a time) | | "venetian" | as the search; "groups" when samples were scanned more than once |
| folds | Number of folds; not with "loo" and "groups" | | 5 | 5 |
| blockSize | Neighbours that stay together with "venetian", such as 2 for duplicates | samples | 1 | scans per sample |
| foldIds | Your own folds: a number for each sample, instead of method | | none | leave out |
| splits | Any design of makeSplits, instead of method: repeats, hold-outs or time windows. A sample left out more than once counts each time | | none | leave out |
| inner | The folds inside the search: method, folds and blockSize as above, or the options of makeSplits, such as numRepeats, or method "time" with testSize. Left out, they are drawn at random; in a study with batches one batch is left out at a time, which takes long with many of them | | none | leave out |
| innerSplits | A function that gives those folds, or a design of makeSplits, for each training set, instead of inner | | none | leave out |
| numInnerFolds | Folds inside the search when inner does not say | | 3 | 3; 5 with many samples |
| innerSeed | Start of the random folds inside the search | | 2300 | another number shows how much chance matters |
| scoring | The number in score: "rmse", "mae", "r2", ..., for classes "accuracy", "balancedAccuracy" or "mcc", or a function of yours. "auto" is what the search compared | | "auto" | "auto" |
| aggregation | "pooled": one score of all predictions; "mean-fold": the mean of the scores of the folds | | "pooled" | "pooled" |
| weights | One weight for each sample, in the score, and handed to the search | | none | leave out |
| sampleWeights | Another name for weights | | none | leave out |

<!-- expect: (best of \d+ settings: RMSECV \d+\.\d{4}|too few batches) -->
<!-- expect: (the search judged on samples it did not use: RMSECV \d+\.\d{4}|too few batches) -->
```js
// Search 4 preprocessings and up to 8 components: once with the folds on screen, more than 5 of them joined to 5, and once more inside every training set of these folds.
const channels = Array.from(cal.axis.keys()).filter((j) => j % Math.ceil(cal.cols / 1000) === 0); // of more than 1000 a part, for speed
if (channels.length < cal.cols) print(`${channels.length} of ${cal.cols} wavelengths, evenly spread`);
const some = await (await pw.fitSteps([pw.selectFeatures({ features: channels })], cal)).transform(cal);
const derivative = pw.savgol({ window: 2 * Math.max(1, Math.round(some.cols / 60)) + 1, polyOrder: 2, derivative: 1 }); // the window follows the number of channels
const steps = { none: [], SNV: [pw.snv()], derivative: [derivative], "SNV, derivative": [pw.snv(), derivative] };
const model = ({ preprocessing, components }) => pw.pipeline(...steps[preprocessing], pw.pls({ components }));
const grid = { preprocessing: Object.keys(steps), components: Array.from({ length: Math.min(8, some.cols - 1) }, (_, k) => k + 1) };
const search = (rows, design) => pw.gridSearch(model, grid, rows, design);
const rows = whole ? some : new pw.Dataset({ ...some, groups: null, groupName: null }); // samples one by one unless batches are kept whole
const few = (error) => (["NESTED_INNER_SAMPLES", "NO_SUCCESSFUL_CANDIDATES", "CV_FAILED"].includes(error.code) ? null : Promise.reject(error));
const foldIds = (await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), rows, folds).catch(few))?.foldIds ?? [];
const count = new Set(foldIds).size;
if (count > 5) print(`the ${count} folds on screen are joined to 5, for speed: both errors belong to these`);
const outer = count > 5 ? { foldIds: foldIds.map((fold) => fold % 5) } : folds;
const five = (batches) => ({ foldIds: batches.map((name) => [...new Set(batches)].indexOf(name) % 5) }); // whole batches in at most 5 folds, also inside: one of many at a time takes minutes
const best = await search(rows, outer).catch(few);
const nested = best && (await pw.nestedValidate((train, inner) => search(train, whole ? five(train.groups) : inner), rows, outer).catch(few));
if (!nested) print("too few batches: a search needs at least 2 of them, and enough samples, in every training set");
else {
  print(`best of ${best.results.length} settings: RMSECV ${best.bestScore.toFixed(4)} with ${best.bestParameters.preprocessing}, components ${best.bestParameters.components}`);
  print(`the search judged on samples it did not use: RMSECV ${nested.score.toFixed(4)}`);
  table(nested.outerFolds.map(({ testIds, bestParameters, score }, k) => ({ fold: k + 1, "samples left out": testIds.length, preprocessing: bestParameters.preprocessing, components: bestParameters.components, "their RMSE": +score.toFixed(4) })));
}
if (!whole && new Set(cal.groups).size > 1) print("The folds on screen divide batches, so both errors are too low for a new batch.");
```

## permutationTest

- Title: Permutation test
- Stage: validate
- Purpose: Asks whether the model does better than chance, by fitting it to shuffled reference values.
- Use it when: There are few samples or many wavelengths, and a low error could be luck. Of a classifier the classes are shuffled, and the share of right ones is compared; reference values are then not needed. Several responses are tested together, as the values of a sample stay together.
- Not when: You want to compare two models; use the paired comparison. A small p-value does not say that the model is good enough. This call keeps the number of components in every shuffle: if you picked that number from the RMSECV curve, p comes out too low. Choosing it again in every shuffle is the honest test: the test on the page can do that, and a function of yours, which may return the result of crossValidate() or nestedValidate() as it is.
- Also called: chance, overfitting, y scrambling, randomisation, p-value, significance, chance correlation, y-randomization, response permutation
- Needs: response
- On the page: check-perm
- Compare with: nestedValidate, randomizationTest, permutation
- Evidence: workflows_patworks.json#permutationTest; workflows_reference.json#permutationTest; searches_reference.json#permutations
- Time: 26 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numPermutations | Shuffles; the smallest possible p-value is 1 / (shuffles + 1) | | 199 | 199; 999 for a report |
| cv | How the samples are divided, and the score that is compared: the options of cross-validation, with splits (repeats, hold-outs, time windows) too | | { "method": "venetian", "folds": 5 } | as your model |
| direction | Whether a high or a low score is good | | "auto" | follows the score |
| groups | Shuffles whole batches: scans of one sample stay together. true for the batches of the data, or the name of another column of the samples. The batches must be of equal size, or the test is refused. With fewer than 7 there are too few orders for a low p: 3 batches have 6, so p stays near 1/6 or above | | none | true with 7 or more batches of equal size |
| exchangeabilityBlocks | Shuffles only within these blocks, for example within a day: a label for each sample, or the name of a column of the samples | | none | "Day", if that is such a column |
| permutations | Your own shuffles instead of random ones | | none | leave out |
| shuffle | Only when you test a function of yours: what is shuffled, "y" the reference values or "classes". Left out, it is the reference values, and with them the classes when the function gives a score of classes | | none | leave out |
| returnPermutations | Keeps the shuffles used | | false | false |

<!-- expect: observed RMSECV \d+\.\d{4}, p = [01]\.\d{3} \(99 shuffles of (single samples|whole batches), smallest possible 0\.010\) -->
<!-- expect: Every shuffle keeps the settings of the model -->
```js
// The model (template) against 99 shuffles of the reference values.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const sizes = [...new Set(cal.groups)].map((batch) => cal.groups.filter((other) => other === batch).length);
const batches = sizes.length >= 7 && new Set(sizes).size === 1; // as the page, whatever the folds are: at least 7 batches, all of one size
const test = await pw.permutationTest(template, cal, { cv: folds, numPermutations: 99, groups: batches });
print(`observed RMSECV ${test.observedStatistic.toFixed(4)}, p = ${test.pValue.toFixed(3)} (99 shuffles of ${batches ? "whole batches" : "single samples"}, smallest possible 0.010)`);
if (sizes.length > 1 && !batches) print("Samples were shuffled one by one: whole batches need at least 7 of them, all of one size. Samples of a batch resemble each other, so p comes out too low.");
print("Every shuffle keeps the settings of the model. If you picked its number of components from the RMSECV curve, p comes out too low; choosing it again in every shuffle is the honest test.");
```

## assessSpectralPrecision

- Title: Scan and preparation precision
- Stage: validate
- Purpose: Splits the scatter between spectra of the same material into scans, preparations, days and more, and says what to average.
- Use it when: You must decide between more scans and more preparations for each result. Measure a few materials, several preparations of each and several scans of each preparation; give model, and it does the sums for the predicted content. Averaging scans reduces the scan part only. What is left, the floor, comes down with more preparations. averagingCheck compares means of real scans with that rule.
- Not when: You have few preparations: from 4 in all, their SD can come out at a third of the true one or at nearly twice. Read lower and upper; the decision rests on the estimate alone. Every new preparation needs a label of its own, or its scatter counts as that of the scans, and you buy scans in vain. Scans of one preparation share its label. Days or instruments count only if several were measured, and need a scope of their own. It says nothing of bias.
- Also called: repeatability, reproducibility, intermediate precision, variance components, how many scans, replicate, sampling error, gauge r&r, gage r&r, iso 5725, signal to noise, how many replicates
- Needs: repeats
- Compare with: propagateSpectralUncertainty, regressionStatistics, variogram, plotSpectralPrecision
- Evidence: precision_patworks.json#precision; precision_reference.json#precision[beer replicate study, PLS model]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| model | A fitted model, or a list of coefficients, one for each channel: the sums are then also done for the prediction of each scan | | | your model |
| responseNames | Names of what the model predicts | | | leave out |
| responseUnits | Their unit, for the tables | | | "%", or yours |
| units | The unit of the spectra, for the tables | | | "absorbance", or yours |
| axis | Axis values, if the spectra carry none | axis units | none | leave out |
| axisName | The name of the axis, for the tables | | none | leave out |
| axisUnits | Its unit, for the tables | | none | leave out |
| scansPerResult | How many scans of a preparation to try in the plan | scans | | leave out |
| preparationsPerResult | How many preparations of a result to try in the plan | | | [1, 2, 4] |
| scope | What the plan counts: "scan" only scans; "repeatability" also preparations; "intermediate" also days, analysts and instruments; "reproducibility" also laboratories | | | "intermediate" when several days were measured |
| targetSD | The SD that a result may have; without a model it is that of the spectra | response | | what the use of the result allows |
| cost | Cost of one preparation and of one scan, in any one unit: the plan then finds the cheapest | | | [10, 1] for 10 minutes and 1 |
| baselineCondition | The condition, such as "static", with which the others are compared; left out, the first | | | leave out |
| numSimulations | Draws for the intervals; 0 leaves them out | | | 1000 for a report |
| seed | Start of these draws | | | leave out |
| confidence | Level of the intervals | | | 0.95 |
| columnMap | Your own names of the columns, such as { Preparation: "Cup" }: those of the study, which may be the text of a CSV file, or of the dataset itself when the study is left out | | | leave out |
| spectralIntervals | Intervals at each wavelength too, each for itself | | | false |
| maxMemoryMB | Taken, but does nothing here | MB | | leave out |
| byMaterial | Every material by itself too: shows whether one SD holds for all | | | true with 3 or more preparations of each |

<!-- expect: Preparation: SD 0\.\d\d, between 0\.\d\d and 0\.\d\d -->
<!-- expect: More scans of one preparation cannot meet the target -->
```js
// A made-up study: 3 materials, 4 preparations of each, 4 scans of each preparation. A new preparation changes the content seen by 0.4, a scan by 0.1.
let state = 11;
const noise = () => Array.from({ length: 12 }, () => (state = (state * 48271) % 2147483647) / 2147483647).reduce((a, b) => a + b, -6);
const band = Array.from({ length: 60 }, (_, j) => Math.exp(-(((j - 30) / 8) ** 2)));
const size = band.reduce((sum, v) => sum + v * v, 0);
const X = [];
const study = { Material: [], Preparation: [] };
for (const [material, content] of [["A", 8], ["B", 10], ["C", 12]]) {
  for (const preparation of [1, 2, 3, 4]) {
    const packed = content + 0.4 * noise();
    for (let scan = 0; scan < 4; scan++) {
      X.push(band.map((v) => packed * v + 0.1 * Math.sqrt(size) * noise()));
      study.Material.push(material);
      study.Preparation.push(`${material}${preparation}`);
    }
  }
}
const model = band.map((v) => v / size); // the coefficients that read the content off such a spectrum
const { response, planning, recommendation } = await pw.assessSpectralPrecision(X, study, { model, responseUnits: "%", targetSD: 0.25, preparationsPerResult: [1, 2, 4] });
for (const { source, sd, lower, upper } of response.components) print(`${source}: SD ${sd.toFixed(2)}, between ${lower.toFixed(2)} and ${upper.toFixed(2)}`);
table(planning.map(({ preparations, scans, sd, floorSD, meetsTarget }) => ({ preparations, scans, "SD of a result": +sd.toFixed(2), "with endless scans": +floorSD.toFixed(2), "0.25 reached": meetsTarget ? "yes" : "no" })));
print(recommendation[0].decision);
```

## challengeModel

- Title: Challenge a model
- Stage: validate
- Purpose: Disturbs spectra on purpose, step by step, and finds from which size on the predictions fail, and whether T² and Q notice.
- Use it when: Before a model goes into use, you ask how much the axis may shift, or the baseline tilt, until a prediction moves by more than you can accept. Set limit beforehand, from the use of the result. Sweep both signs, with steps as fine as the drift you expect. Give calibration too: then silent failures are counted, wrong predictions that neither T² nor Q flags. Those need another check, such as a stable standard.
- Not when: You want to replace a test on the instrument: only the disturbance you name is tried, alone or combined, on spectra measured well. A range found with 20 samples can be too wide for another sample. A shift loses channels at the ends of the axis; a size that loses one the model uses fails, as nothing can be predicted. So keep the ends out of the model, and name the channels it uses in requiredChannels. After SNV a gain or an offset passes by itself.
- Also called: robustness, ruggedness, wavelength shift, noise, baseline, drift, resolution, stress test, silent failure
- Needs: response, new spectra
- Model: pls, pcr
- Compare with: compareChallenges, propagateSpectralUncertainty, HotellingT2, QResiduals, plotChallenge
- Evidence: validation_patworks.json#challenge.cases[silent shift failure]; validation_reference.json#challenge.studies[shift]; check_wrapped_responses.mjs[challengeModel() of several responses] several responses, averages and corrected models
- Time: 36 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| limit | How far a prediction may move ("MaxAbsChange"), or the highest RMSEP ("MaxRMSEP") | response | must be given | what the use of the result allows |
| criterion | "MaxAbsChange" looks at the prediction that moves most, and needs no reference values; "MaxRMSEP" at the RMSEP | | "MaxAbsChange" | "MaxAbsChange" |
| y | Reference values, for RMSEP and bias; left out, those of the spectra, if they have any | response | none | leave out |
| response | Which response is judged, where the model predicts several: its name, or its place counted from 1 | | 1 | its name |
| axis | Axis values, if the spectra carry none | axis units | none | leave out |
| axisUnits | The unit of the axis, for the record | | none | leave out |
| requiredChannels | Channels that the model uses, by number from 0; the others may be lost in a shift. That the model does not use them is checked | | none | the channels inside the ends, with a shift |
| edgePolicy | A shift that loses such a channel: "abstain" gives no prediction, "error" stops | | "abstain" | "abstain" |
| mandatoryRange | Lowest and highest size that must pass, for qualified; left out, all sizes | as the sizes | none | the drift that your instrument is allowed |
| minCoverage | Share of the spectra that must get a prediction | | 1 | 1 |
| calibration | The calibration spectra: gives the limits of T² and Q | | none | always give them |
| confidence | Level of those limits | | 0.95 | 0.95 |
| noiseSD | Noise added at every size, also at 0 | signal | 0 | 0 |
| combination | For "combined": how much of each disturbance goes with a size of 1, such as { shift: 0.5, tilt: 0.01 } | | none | leave out |
| numRepeats | Draws of the noise | | 1 | 20 with "noise" |
| repeatQuantile | Which quantile of those draws is judged | | 0.95 | 0.95 |

<!-- expect: ^(shift|tilt): downwards .*; upwards .*; at -?\d+(\.\d+)?(e-\d+)?: \d+ of \d+ predictions too far off -->
<!-- expect: tilt: downwards .*; upwards .*; at -?\d+(\.\d+)?(e-\d+)?: \d+ of \d+ predictions too far off, \d+ of them without an alarm; undisturbed, \d+ of \d+ raise one -->
```js
// How far may the instrument drift until a new prediction moves by more than half of the RMSECV? And do T² and Q notice?
const { rmse } = await pw.crossValidate(template, cal, folds);
const free = cal.cols < 20 ? 0 : 3; // channels at both ends that the model does without, so that a shift loses none it needs
const used = Array.from(cal.axis.keys()).slice(free, cal.cols - free);
const model = await pw.pipeline(pw.selectFeatures({ features: used }), ...template.steps).fit(cal);
const middle = cal.X.reduce((sum, v) => sum + v, 0) / cal.X.length;
const spread = Math.sqrt(cal.X.reduce((sum, v) => sum + (v - middle) ** 2, 0) / cal.X.length); // SD of all readings
const ends = [[0, free], [cal.cols - 1 - free, cal.cols - 1]].map(([from, to]) => Math.abs(cal.axis[to] - cal.axis[from])); // how far those three reach
const largest = { ...(free && { shift: (2 * Math.min(...ends)) / 3 }), tilt: spread / 10 }; // a few filters have no neighbours to shift to
for (const [disturbance, most] of Object.entries(largest)) {
  const sizes = [-1, -0.4, -0.2, -0.1, -0.05, -0.02, 0, 0.02, 0.05, 0.1, 0.2, 0.4, 1].map((share) => share * most);
  const { summary, boundaries } = await pw.challengeModel(model, fresh, disturbance, sizes, { limit: rmse / 2, calibration: cal, requiredChannels: used });
  const worst = summary.reduce((a, b) => (b.numSilentFailures > a.numSilentFailures ? b : a)); // the size with most silent failures
  const [down, up] = boundaries.map(({ interpretation }) => interpretation);
  const silent = `${worst.numFailedSamples} of ${worst.numSamples} predictions too far off, ${worst.numSilentFailures} of them without an alarm`;
  const still = summary.find(({ severity }) => severity === 0).numAlarms;
  print(`${disturbance}: downwards ${down}; upwards ${up}; at ${+worst.severity.toPrecision(3)}: ${silent}; undisturbed, ${still} of ${worst.numSamples} raise one`);
  if (summary.some(({ severity, status }) => status === "fail" && Math.abs(severity) < most / 40)) print(`  the smallest ${disturbance} fails already: take finer sizes to find how far it may go`);
  table(summary.map(({ severity, status, maxAbsChange, numAlarms }) => ({ [disturbance]: +severity.toPrecision(3), status, "largest change": +maxAbsChange.toFixed(3), alarms: numAlarms })));
}
```

## compareChallenges

- Title: Compare challenged models
- Stage: validate
- Purpose: Chooses between two models that were challenged in the same way: first the robust one, then the accurate one.
- Use it when: Two models predict nearly equally well, and the instrument will drift. A model that fails anywhere in the range you made mandatory is out, however low its error; of those that pass, the one with the lower RMSEP is recommended. Challenge both with the same spectra, sizes and limit. Three of them you compare two by two.
- Not when: You chose the sizes or the limit after you saw which model passes. Both must be set before, from the drift you expect and the change you can accept. The RMSEP that ranks them comes from the same few samples and says nothing of chance; see pairedModelComparison. Without reference values two models that both pass are not ranked. Passing one disturbance says nothing of another: do it for each.
- Also called: robustness, ruggedness, wavelength shift, gain, choose a model
- Needs: response
- Model: splitConformal
- Compare with: challengeModel, pairedModelComparison
- Evidence: validation_patworks.json#challenge.compare

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| names | Names of the two models, for the table and the decision | | ["A", "B"] | your names |

<!-- expect: RMSEP as measured: without preprocessing \d+\.\d{4}, with it \d+\.\d{4} -->
<!-- expect: largest change with a gain of 2 %: without preprocessing \d+\.\d{4}, with it \d+\.\d{4} -->
```js
// The model (template), and the same without its preprocessing. Every second sample (or batch) makes the models; the others are measured with a gain, as from another path length.
const divide = (unit) => [0, 1].map((k) => cal.take(cal.ids.map((_, i) => i).filter((i) => [...new Set(unit)].indexOf(unit[i]) % 2 === k)));
const batches = whole ? divide(cal.groups) : [];
const least = (Number(template.steps.at(-1).components) || 1) + 1; // samples that the model takes
const enough = whole && batches[0].rows >= least && batches[1].rows > 0;
if (whole && !enough) print("too few batches: the samples are divided one by one, which makes both errors look too good");
const [half, others] = enough ? batches : divide(cal.ids);
const steps = half.rows < least ? [...template.steps.slice(0, -1), pw.pls({ components: half.rows - 1 })] : template.steps;
if (half.rows < least) print(`${half.rows} samples make the models: PLS with ${half.rows - 1} component${half.rows > 2 ? "s" : ""} instead of the model above`);
const { rmse } = await pw.crossValidate(template, cal, folds);
const challenge = async (chain) => pw.challengeModel(await pw.pipeline(...chain).fit(half), others, "gain", [-0.05, -0.02, -0.01, 0.01, 0.02, 0.05], { limit: rmse / 2, mandatoryRange: [-0.02, 0.02] });
const names = ["without preprocessing", "with it"];
const both = [await challenge(steps.slice(-1)), await challenge(steps)];
const { procedures, decision } = await pw.compareChallenges(...both, { names });
print(`RMSEP as measured: ${procedures.map(({ procedure, nominalRMSEP }) => `${procedure} ${nominalRMSEP.toFixed(4)}`).join(", ")}`);
print(`largest change with a gain of 2 %: ${both.map(({ summary }, k) => `${names[k]} ${summary.find(({ severity }) => severity === 0.02).maxAbsChange.toFixed(4)}`).join(", ")}; allowed ${(rmse / 2).toFixed(4)}`);
print(decision);
```

## propagateSpectralUncertainty

- Title: From instrument noise to prediction error
- Stage: validate
- Purpose: Adds random noise, shift, baseline and gain errors to spectra, and shows how much each makes the predictions scatter.
- Use it when: You ask which instrument error to reduce first. Take the SDs from the specification, or scan a stable sample many times and fit each scan by least squares as the mean scan plus an offset, a tilt, a gain (a share of the mean) and a shift (a multiple of its slope): take the SD of each, and of what the fit leaves, the noise. noiseRMSD, shiftRMSD and the like are the scatter from one error alone. If the total is far below RMSECV, a better instrument will not help.
- Not when: You want the uncertainty of a prediction. It holds only the errors you put in, not that of the calibration, the reference values, the sampling or a new kind of sample: its interval is too narrow for the true content. Each spectrum gets errors of its own; a drift that all share is a case for challengeModel. The noise is independent from channel to channel, which it is not in smoothed spectra; the model must take spectra as they are measured.
- Also called: uncertainty budget, error budget, monte carlo, instrument specification, gum, noise, wavelength accuracy
- Needs: response
- Model: splitConformal
- Compare with: challengeModel, bootstrapPLS, assessSpectralPrecision, estimateDetectorNoise
- Evidence: precision_patworks.json#propagation.decomposes; precision_reference.json#propagation[beer test set, 4-LV PLS, every perturbation]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| noiseSD | Noise of each reading: one number, or one for each channel | signal | 0 | SD of what that fit leaves. The SD between the scans themselves holds the other errors too, and would count them twice |
| shiftSD | Shift of the axis, the same for all channels of a spectrum | axis units | 0 | the repeatability of the axis in the specification, or from the fit |
| baselineOffsetSD | Offset added to a spectrum | signal | 0 | from the fit of repeated scans |
| baselineSlopeSD | Tilt: this much up at one end of the axis and down at the other | signal | 0 | from the fit of repeated scans |
| multiplicativeSD | Gain, as a share: 0.01 is 1 % | | 0 | from the fit of repeated scans |
| axis | Axis values, if the spectra carry none | axis units | none | leave out |
| numSimulations | Disturbed copies of each spectrum; at least 20 | | 500 | 500 |
| confidence | Level of the interval | | 0.95 | 0.95 |
| decomposeVariance | Also each error alone; about five times the work | | true | true |
| maxBatchRows | Spectra predicted at a time; changes the memory it takes, not the result | spectra | 4096 | leave out |

<!-- expect: predictions scatter by \d+\.\d{4}: noise \d+\.\d{4}, shift \d+\.\d{4}, baseline \d+\.\d{4}, gain \d+\.\d{4}; RMSECV \d+\.\d{4} -->
```js
// What do errors of an instrument do to the model (template)? The sizes are made up: put those of your own instrument here.
const middle = cal.X.reduce((sum, v) => sum + v, 0) / cal.X.length;
const spread = Math.sqrt(cal.X.reduce((sum, v) => sum + (v - middle) ** 2, 0) / cal.X.length); // SD of all readings
const errors = { noiseSD: 0.0005 * spread, shiftSD: 0.1 * Math.abs(cal.axis[1] - cal.axis[0]), baselineOffsetSD: 0.01 * spread, baselineSlopeSD: 0.01 * spread, multiplicativeSD: 0.01 };
const ten = cal.take(cal.ids.map((_, i) => i).filter((i) => i % Math.ceil(cal.rows / 10) === 0)); // up to ten of the spectra
const { summaryTable } = await pw.propagateSpectralUncertainty(await template.fit(cal), ten, { ...errors, numSimulations: 200 });
const [{ totalAnalyticalRMSD: total, noiseRMSD, shiftRMSD, baselineRMSD, multiplicativeRMSD }] = summaryTable;
const { rmse } = await pw.crossValidate(template, cal, folds);
print(`predictions scatter by ${total.toFixed(4)}: noise ${noiseRMSD.toFixed(4)}, shift ${shiftRMSD.toFixed(4)}, baseline ${baselineRMSD.toFixed(4)}, gain ${multiplicativeRMSD.toFixed(4)}; RMSECV ${rmse.toFixed(4)}`);
```

## assessMethodPerformance

- Title: Performance of a finished method
- Stage: validate
- Purpose: Judges accuracy, precision, straight line and detection limits of an analytical method from a study with repeats, each against the limit you set.
- Use it when: A method is finished and you must show what its results are worth over their range, as ICH Q2 asks. Give one row per scan with Result and Reference, by Lab, Day and Preparation, and all scans that make one result the same ReportID. A label means one thing throughout: "Day 1" of two laboratories is two days, so call them A1 and B1. "insufficient evidence" is no failure: an interval crosses a limit, and more laboratories, days or preparations narrow it, or there is none, as without independentUnit.
- Not when: The results come from samples that made the model, or that chose it: take new ones. No limit is proposed; one that is set after the numbers were seen proves nothing. Say in independentUnit what repeats independently: with "ReportID" while laboratories differ, the interval of the bias is several times too narrow. The verdict holds at the levels that were tested, and a slope of 1 can hide a curve: look at the bias of each level.
- Also called: ich q2, q2(r2), method validation, analytical procedure, accuracy, precision, linearity, range, repeatability, intermediate precision, reproducibility, recovery, gage r&r, gauge r&r, round robin, ring trial, laboratories, system suitability, acceptance criteria, deming regression, anova
- Needs: repeats
- Compare with: assessSpectralPrecision, limitOfDetection, pairedModelComparison, SplitConformalRegressor
- Evidence: performance_patworks.json#assessments; performance_reference.json#assessment

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| units | The unit of Result and Reference, for the tables | | your unit |
| signalUnits | The unit of the column Signal | | leave out, or "AU" |
| columnMap | Which of your columns is which, such as { Result: "PAT", Reference: "HPLC" } | | the names of your file |
| independentUnit | The column that says which results are independent: the highest thing that repeats. Without it no interval of the bias is given; it takes 2 of them, those of slope and intercept take 3 | | "Lab" when there is more than one, else "Day" |
| scope | The precision that is judged, of a result under the same conditions ("repeatability"), on another day ("intermediate") or in another laboratory ("reproducibility"); "scan" leaves the preparation out | | "intermediate" |
| scansPerResult | How many scans of one preparation make one result in routine use | scans | as in your procedure |
| biasLimit | How far the mean of a level may lie from the reference; its interval must be inside | result | what the use of the result allows |
| errorLimit | How far a single new report may be off; needs independent reports. An interval that only reaches past it is already "outside criterion" | result | leave out |
| projectedErrorLimit | The same from the bias and the SD at the scope, judged alike; both are taken as known, so few repeats make it look too good | result | what the use of the result allows |
| precisionLimit | The largest SD at the scope; the upper end of its interval must be below | result | a third of the error that is allowed |
| linearityLimit | How far the mean of a level may lie from the straight line | result | half of biasLimit |
| slopeLimits | Lowest and highest slope | | leave out |
| interceptLimits | Lowest and highest intercept | result | leave out |
| checkLimit | How far a system check (Role "system-check") may be off | result | with such rows, their tolerance |
| confidence | Level of the intervals | | 0.95 |
| coverage | Share of single results that errorLimit and projectedErrorLimit speak of | | 0.95 |
| precisionByLevel | Also the precision of each level by itself | | true where the scatter grows with the content |
| numSimulations | Simulated studies for the intervals of the SDs; 0 gives none | | 1000 for a report |
| varianceRatio | Error variance of the result divided by that of the reference, for a line that allows errors in both (Deming) | | leave out |

<!-- expect: laboratories as independent: insufficient evidence; bias at 120 mg between -?\d\.\d\d and \d\.\d\d -->
<!-- expect: every preparation as independent: within supplied criteria at tested levels; bias at 120 mg between \d\.\d\d and \d\.\d\d, too narrow -->
<!-- expect: SD of a result: repeatability \d\.\d\d, intermediate \d\.\d\d, reproducibility \d\.\d\d mg -->
```js
// A made-up study: 3 levels in 4 laboratories, on 3 days each, with 2 preparations of 2 scans. Put your own here: rows like these, or the text of a CSV file.
let k = 0;
const noise = (sd) => { const v = 43758.5453 * Math.sin(++k); return sd * Math.sqrt(12) * (v - Math.floor(v) - 0.5); }; // as good as random, and the same every time
const study = [];
for (const lab of ["A", "B", "C", "D"]) {
  const ofLab = noise(0.4);
  for (const day of [1, 2, 3]) {
    const ofDay = noise(0.3);
    for (const level of [80, 100, 120]) for (const portion of ["a", "b"]) {
      const [id, ofPortion] = [[lab, day, level, portion].join("-"), noise(0.3)];
      const Result = 1.01 * level - 0.8 + ofLab + ofDay + ofPortion; // without the scan's own error
      for (const scan of [1, 2]) study.push({ Reference: level, Result: Result + noise(0.2), ReportID: id, Preparation: id, Day: lab + day, Lab: lab });
    }
  }
}
const limits = { biasLimit: 1, projectedErrorLimit: 2, precisionLimit: 1 }; // what the use of the results allows, set before the study
const options = { units: "mg", scope: "intermediate", scansPerResult: 2, ...limits };
const byLab = await pw.assessMethodPerformance(study, { ...options, independentUnit: "Lab" });
const byReport = await pw.assessMethodPerformance(study, { ...options, independentUnit: "ReportID" });
const said = ({ conclusion, levels }) => `${conclusion}; bias at 120 mg between ${levels.at(-1).biasLower.toFixed(2)} and ${levels.at(-1).biasUpper.toFixed(2)}`;
for (const warning of byLab.warnings) print(warning); // what may have been read otherwise than you meant
print(`laboratories as independent: ${said(byLab)}`);
print(`every preparation as independent: ${said(byReport)}, too narrow: the laboratories differ`);
print(`SD of a result: ${byLab.precision.slice(1).map(({ scope, sd }) => `${scope} ${sd.toFixed(2)}`).join(", ")} mg`);
table(byLab.criteria.map((c) => ({ criterion: c.characteristic, "at (mg)": Number.isNaN(c.reference) ? "all" : c.reference, from: +c.evidenceLower.toFixed(2), to: +c.evidenceUpper.toFixed(2), limit: c.limitUpper, status: c.status })));
```

## writePairedModelReport

- Title: Report of a comparison
- Stage: validate
- Purpose: Writes a comparison of two models as a page, with pictures if you ask for them, and as tables (CSV).
- Use it when: Others must see the numbers behind a decision. It takes what pairedModelComparison gives. The table paired-predictions.csv holds every sample with its reference value and both predictions, so that a reader can do the sums again. Make the comparison with specimenIds, or batches, and with an interval first: the report shows what is in it and works out nothing new.
- Not when: You need the report of a single model; summarizeWorkflow gives its numbers. The report does not say how the samples were chosen, what was left out or how many models were tried before these two: add it, or a reader takes the numbers for more than they are. It holds sample names and reference values: look before you send it.
- Also called: report, csv, html, document, export, record
- Needs: response
- Model: splitConformal
- Compare with: pairedModelComparison, writeSpectralPrecisionReport, writeMethodPerformanceReport, summarizeWorkflow, exportModel
- Evidence: uncert2_patworks.json#pairedReport[plotsAndCSVDescribeTheSamePairs]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| title | The heading of the page | | "Paired model comparison" | what was compared, and when |
| includePlots | Puts in the errors of both models, sample by sample, and the change per batch or specimen, and the tables into the page; the call then needs await | | false | true |

<!-- expect: saved: comparison\.html with 2 pictures; its tables: summary\.csv, paired-predictions\.csv.* -->
```js
// The model (template) against the same without its preprocessing, as one page.
const [first, second] = [await pw.crossValidate(template, cal, folds), await pw.crossValidate(pw.pipeline(template.steps.at(-1)), cal, folds)];
const unit = whole ? { batches: cal.groups, bootstrapUnit: "batch" } : { specimenIds: cal.ids, bootstrapUnit: "specimen" };
const comparison = await pw.pairedModelComparison(cal, first, second, { ...unit, modelNames: ["with preprocessing", "without preprocessing"], numBootstraps: 2000 });
const written = await pw.writePairedModelReport(comparison, { title: `${cal.name}: with and without preprocessing`, includePlots: true });
save(written.name, written); // one page with its pictures and tables
const parts = written["files"]; // the same page and its tables, each by itself
save("paired-predictions.csv", parts["paired-predictions.csv"]);
print(`saved: ${written.name} with ${written["figures"].length} pictures; its tables: ${written["tables"].join(", ")}`);
if (!whole && new Set(cal.groups).size > 1) print("Samples are drawn one by one, but batches differ: the intervals in the report are too narrow for new batches.");
print(parts["paired-predictions.csv"].split("\n").slice(0, 3).join("\n"));
```

## writeSpectralPrecisionReport

- Title: Report of a precision study
- Stage: validate
- Purpose: Writes the repeatability and reproducibility of spectra, and of what a model reads from them, as a page, with pictures if you ask for them, and as tables (CSV).
- Use it when: You have done assessSpectralPrecision, and others must see on what the plan for scans and preparations rests. The page has the recommendation, the sources of scatter and the plans that were tried; sd-spectra.csv has the SD at every wavelength, and settings.json what was asked for. Give it the whole result, with intervals in it: 1000 simulations or more.
- Not when: You need the accuracy, or a verdict: this one knows no reference values and no limits, see writeMethodPerformanceReport. Without includePlots the page is not whole by itself: its links lead to the tables beside it, so save them in one folder with it, under their names. exclusions.csv names the scans that were left out: look before you send it.
- Also called: report, csv, html, document, export, record, repeatability, reproducibility
- Needs: repeats
- Compare with: assessSpectralPrecision, writeMethodPerformanceReport, writePairedModelReport
- Evidence: precision_patworks.json#precision

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| includePlots | Puts in a picture for each condition, with the SD of every source over the axis and that of a result over the scans, and the tables into the page; the call then needs await | | false | true |

<!-- expect: saved: spectral-precision\.html with 1 picture; its tables: recommendation\.csv, planning\.csv, .* -->
<!-- expect: all,Preparation,12,1,1,0\.\d+ -->
```js
// A made-up study: 3 materials, 4 preparations of each, 4 scans of each preparation; the example of assessSpectralPrecision, as one page.
let state = 11;
const noise = () => Array.from({ length: 12 }, () => (state = (state * 48271) % 2147483647) / 2147483647).reduce((a, b) => a + b, -6);
const band = Array.from({ length: 60 }, (_, j) => Math.exp(-(((j - 30) / 8) ** 2)));
const X = [];
const study = { Material: [], Preparation: [] };
for (const [material, content] of [["A", 8], ["B", 10], ["C", 12]]) for (const preparation of [1, 2, 3, 4]) {
  const packed = content + 0.4 * noise();
  for (let scan = 0; scan < 4; scan++) {
    X.push(band.map((v) => packed * v + 0.3 * noise()));
    study.Material.push(material);
    study.Preparation.push(`${material}${preparation}`);
  }
}
const precision = await pw.assessSpectralPrecision(X, study, { numSimulations: 1000, targetSD: 0.2 });
const written = await pw.writeSpectralPrecisionReport(precision, { includePlots: true });
save(written.name, written); // one page with its picture and tables
const parts = written["files"]; // the same page, index.html, and its tables, each by itself
print(`saved: ${written.name} with ${written["figures"].length} picture; its tables: ${written["tables"].join(", ")}`);
print(parts["components.csv"]);
```

## accuracy

- Title: Accuracy and confusion table
- Stage: validate
- Purpose: Counts right and wrong classes: how many samples of each true class were given each class.
- Use it when: You read any classifier. Look at the table first: it shows which classes are taken for each other, and that is what you can work on. Accuracy is the share of all samples that are right. Balanced accuracy is the mean of that share over the classes, so that a small class counts as much as a large one.
- Not when: The classes differ in size and you read accuracy alone: where 90 of 100 samples are good, always saying good gives 0.90. So compare it with the share of the largest class, and balanced accuracy with 1 divided by the number of classes. Numbers from the fit say little; use the cross-validation, with whole batches left out if samples of a batch are alike. With 40 samples an accuracy of 0.85 is uncertain by about 0.11 either way.
- Also called: balanced accuracy, confusion matrix, misclassification, error rate, sensitivity, recall, error matrix
- Needs: classes
- On the page: class-confusion-cv
- Script name: classificationScore
- Compare with: classificationReport, matthewsCorrelation, pairedClassifierComparison
- Evidence: plsda_patworks.json#metrics; validation_reference.json#mcnemar

## classificationReport

- Title: Precision, recall and F1
- Stage: validate
- Purpose: Gives sensitivity, specificity, precision, F1 and MCC for each class against all others.
- Use it when: The mistakes do not weigh the same: a bad batch passed is worse than a good one sent to the laboratory. Sensitivity (recall) is the share of a class that is found; specificity the share of the others that is not taken for it; precision the share of the calls for that class that are right. Support is the number of its samples: read it first.
- Not when: A class has few samples: 5 of 5 found still allows a true sensitivity of about 0.55 (at 95 %). Precision and F1 hold only for the mixture of classes in your set: a class that is rare in production has a much lower precision there, with the same sensitivity and specificity. A sample that is not assigned counts as missed. A class that nothing was given to has no precision.
- Also called: sensitivity, specificity, false positive, false negative, f1, support, positive predictive value
- Needs: classes
- On the page: class-report-cv
- Compare with: accuracy, matthewsCorrelation, detectionPerformance, confusion
- Evidence: plsda_patworks.json#reports

## detectionPerformance

- Title: Detection performance
- Stage: validate
- Purpose: Chooses a threshold for a score that says present or absent, and counts what it finds, misses and wrongly reports.
- Use it when: A number tells how likely a contamination, a wrong material or a defect is, such as Q, a net analyte signal or a PLS prediction, and you must draw a line. The threshold is chosen on one cohort and applied unchanged to the others: only these tell what it is worth. Set maxFalsePositiveRate when a false alarm is costly; otherwise the best sum of found and rightly passed is taken (Youden's J).
- Not when: One set must do both: the rates of the samples that chose the threshold are too good. The rates have no interval here: no false alarm among 20 negatives still allows up to 14 % of them (at 95 %). precision holds only for the share of positives in your set; where they are rare, most alarms are false even with a good test. Positives stronger than those you must find flatter it. Scans of one specimen belong in one cohort, with specimenIds.
- Also called: roc, auc, false alarm, sensitivity, specificity, threshold, cut-off, youden, contamination, presence absence, two classes
- Needs: classes
- Compare with: limitOfDetection, classificationReport, fitNetAnalyteSignal, DetectionPerformancePlot
- Evidence: validation_patworks.json#detection[held-out labels a]; validation_patworks.json#detection[specimen calibration]; validation_reference.json#detection

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| cohort | The set each row belongs to, such as "calibration" or "test"; one name is that of all rows | | "calibration" | a list, one for each row |
| calibrationCohort | The set that chooses the threshold | | "calibration" | "calibration" |
| threshold | A threshold of your own; none is then chosen | score | none | the one in use, for later sets |
| maxFalsePositiveRate | Highest share of false alarms allowed when the threshold is chosen; left out, Youden's J decides | | none | what you can live with; with fewer than 20 negatives 0.05 allows no false alarm at all |
| calibrationUnit | What counts when it is chosen: each "row", or each "specimen", which needs specimenIds | | "row" | "specimen" when scans were repeated |
| specimenIds | The specimen of each row: it is found when its highest score is over the threshold | | none | the column that names the sample |
| noCall | true for each row that gets no answer; these are counted apart | | none | leave out |
| originalRows | Your own numbers of the rows, for the list of rows | | none | leave out |

<!-- expect: (Youden's J, (?:threshold -?\d+\.\d{3}|no threshold does better than never raising an alarm[^:]*): \d+ of \d+ found, \d+ false alarms? in \d+ among the samples that chose it|too few: |no threshold\. ) -->
<!-- expect: (the others: \d+ of [1-9]\d* found, \d+ false alarms? in [1-9]\d*|too few: |no threshold\. \S.*: all spectra of such a class lie in one fold) -->
```js
// Is a sample of the first class? The score is the cross-validated prediction of a PLS model for 1 (yes) and 0 (no). Half of the samples of each kind choose the threshold.
const isPositive = cal.classes.map((name) => name === cal.classes[0]);
const chooses = (unit) => {
  const found = new Set(unit.filter((_, i) => isPositive[i]));
  const kinds = [true, false].map((kind) => [...new Set(unit)].filter((name) => found.has(name) === kind)); // every second one of each kind
  return unit.map((name) => (kinds.some((names) => names.indexOf(name) % 2 === 1) ? "others" : "calibration"));
};
const both = (cohort) => ["calibration", "others"].every((part) => [true, false].every((kind) => cohort.some((name, i) => name === part && isPositive[i] === kind)));
const byBatch = whole && both(chooses(cal.groups)); // whole batches when they are kept whole
const cohort = chooses(byBatch ? cal.groups : cal.ids);
const yesNo = new pw.Dataset({ ...cal, y: Float64Array.from(isPositive, Number), classes: null, className: null });
const { foldIds } = both(cohort) ? await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), yesNo, folds) : { foldIds: [] };
const lone = [true, false].filter((kind) => new Set(foldIds.filter((_, i) => isPositive[i] === kind)).size < 2); // a kind that lies whole in one fold
const lacking = [...new Set(cal.classes.filter((_, i) => lone.includes(isPositive[i])))];
if (!both(cohort)) print(`too few: ${isPositive.filter(Boolean).length} of the first class and ${isPositive.filter((is) => !is).length} of the others; each half needs some of both`);
else if (lacking.length) print(`no threshold. ${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
else {
  if (!byBatch && new Set(cal.groups).size > 1) print(`divided one by one${whole ? ", as whole batches leave a half without one of the two kinds" : ""}: samples of a batch are in both halves, so the others look too good`);
  const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
  const components = Math.max(1, Math.min(3, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components })), yesNo, folds);
  for (const maxFalsePositiveRate of [undefined, 0.05]) {
    const { threshold, summary } = await pw.detectionPerformance(isPositive, cv.predictions.values, { cohort, maxFalsePositiveRate });
    const [chose, others] = ["calibration", "others"].map((part) => summary.find((row) => row.cohort === part));
    const line = ({ tp, fp, positives, negatives }) => `${tp} of ${positives} found, ${fp} false alarm${fp === 1 ? "" : "s"} in ${negatives}`;
    const rule = maxFalsePositiveRate ? `at most 5 % false alarms, here ${Math.floor(chose.negatives / 20)} of ${chose.negatives}` : "Youden's J";
    const none = maxFalsePositiveRate ? "no threshold with so few finds one" : "no threshold does better than never raising an alarm, so this score does not tell the two kinds apart";
    print(`${rule}, ${Number.isFinite(threshold) ? `threshold ${threshold.toFixed(3)}` : none}: ${line(chose)} among the samples that chose it`);
    print(`  the others: ${line(others)}`);
  }
}
```

## evaluate+rmse

- Title: Error statistics
- Stage: validate
- Purpose: RMSE, bias, SEP, R², slope and more, also by batch.
- Use it when: You judge any calibration. RMSE is the usual size of an error, in the unit of the reference. RMSEC comes from the fit, RMSECV from samples left out, RMSEP from a test set; only the last two tell of new samples. Bias is the mean error, SEP the scatter about it: a large bias with a small SEP often means another instrument, laboratory or season. Of several responses perResponse has each; their mean follows the one with the largest numbers.
- Not when: You chose the model by the same number: the lowest RMSECV of many is too low; see nestedValidate. The error of the reference method is in every RMSE. R² here is 1 minus the squared errors over the scatter of the references; it grows with their range and can be negative for new samples. An RMSE over all samples hides a bad batch: look at the batches one by one. The slope is that of predicted on reference, and is below 1 for a sound model with noise.
- Also called: rmsep, rmsecv, rmsec, rmse, mae, bias, sep, r2, slope, syx, error, r squared, coefficient of determination, standard error of prediction, predicted against measured, predicted vs measured, several responses, each response
- Needs: response
- On the page: tile-rmsecv
- Compare with: regressionStatistics, rpd, crossValidate, nestedValidate
- Evidence: metrics_reference.json#evaluate[one_response]; metrics_reference.json#grouped[groups]; check_responses.mjs[MetricsTest, weightedMultiresponse] the mean over two responses in PATworks' test

## limitOfDetection

- Title: Limit of detection
- Stage: validate
- Purpose: Estimates the smallest content that the model can tell from zero, and the smallest it can measure.
- Use it when: The method must find or measure low contents, and the calibration reaches down towards zero.
- Not when: All samples lie far from zero, as the extract of beer does. The numbers are then an extrapolation.
- Also called: lod, loq, detection limit, quantification limit, sensitivity
- Needs: response
- Model: pls, pcr
- Compare with: detectionPerformance
- Evidence: uncertainty_patworks.json#lod; uncertainty_reference.json#lod; responses_reference.json#cases[scaled]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| cvPredictions | Cross-validated predictions; without them the error of the references is too small | response | none | always give them |
| multiplier | Factor from noise to limit; null works it out from alpha and beta, which do nothing otherwise | | 3.3 | 3.3 |
| alpha (only with multiplier: null) | Allowed share of false alarms | | 0.05 | 0.05 |
| beta (only with multiplier: null) | Allowed share of missed samples | | 0.05 | 0.05 |
| loqFactor | Quantification limit divided by detection limit | | 10 / 3.3 | 10 / 3.3 |
| spectralVariance | Noise variance of the preprocessed spectra | squared signal | none | leave out |
| blankSpectra | Spectra of blanks, to estimate that noise from | | none | your blanks |
| responseVariance | Error variance of the reference method; a list has one for each response | squared response | none | leave out |
| test | A test set, for the older one-number limit | | none | leave out |
| response | Which response, when the model predicts several: a name, a place from 0 or a list | | none | leave out: each gets its limits, in perResponse |
| legacy | The older formulas | | false | false |

<!-- expect: detection limit \d+\.\d{3} to \d+\.\d{3}, quantification limit up to \d+\.\d{3} -->
```js
// Limits of the model (template), with the cross-validated error as the error of the references.
const fitted = await template.fit(cal);
const cv = await pw.crossValidate(template, cal, folds);
const limit = await pw.limitOfDetection(fitted, cal, { cvPredictions: cv.predictions });
print(`detection limit ${limit.lodMin.toFixed(3)} to ${limit.lodMax.toFixed(3)}, quantification limit up to ${limit.loqMax.toFixed(3)} (references from ${Math.min(...cal.y)} to ${Math.max(...cal.y)})`);
```

## matthewsCorrelation

- Title: MCC
- Stage: validate
- Purpose: One number for a confusion table that uneven classes do not flatter.
- Use it when: You must rank classifiers by one number and the classes differ in size. Take it from the cross-validation: a test set that ranks is no test any more. The Matthews correlation is 1 when all is right and about 0 for guessing, even if nearly every guess is the largest class, where accuracy is high. With two classes, -1 is all wrong. It is high only if every class is found and the calls are right.
- Not when: You want to know what goes wrong; read the confusion table. When all samples are given one class there is no value, not a 0. It depends on the mixture of classes in the set, so compare it only between models judged on the same samples. With few samples it jumps by one mistake; pairedClassifierComparison shows how many samples make a difference.
- Also called: matthews correlation coefficient, phi, unbalanced, imbalance
- Needs: classes
- On the page: ctile-cv-acc
- Compare with: accuracy, classificationReport, pairedClassifierComparison
- Evidence: plsda_patworks.json#mcc

## pairedClassifierComparison

- Title: Compare two classifiers
- Stage: validate
- Purpose: Tests whether two classifiers differ in how many samples they get right, on the same samples (McNemar's test).
- Use it when: One classifier has a higher cross-validated accuracy, and you ask whether that could be chance. Only the samples that exactly one of the two gets right count: onlyACorrect and onlyBCorrect. Give specimenIds when samples were scanned more than once: then each sample votes once, with the class most of its scans get. Read pValueMidP; pValueExact is on the safe side.
- Not when: Few samples are judged differently: with 5 of them the exact p cannot fall below 0.06, so a high p says little. The second classifier was the best of many: p is then too low. Classes of unequal size: the test counts samples, so the largest class decides; look at deltaBalancedAccuracy too. Samples of one batch resemble each other, so p is too low: where each batch is of one class, give the batches as specimenIds. Where batches hold several classes, that is refused, and a low p proves little.
- Also called: mcnemar, better, significance, paired, classification, discordant
- Needs: classes
- Compare with: accuracy, matthewsCorrelation, pairedModelComparison
- Evidence: validation_patworks.json#paired; validation_reference.json#mcnemar

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| dataset | The samples of the two cross-validations, for their ids | | none | cal |
| specimenIds | The specimen of each row. All its scans must be of one class | | none | the column that names the sample, when scans were repeated |
| modelNames | Names of the two classifiers | | ["Baseline", "Candidate"] | your names |
| classOrder | The classes in the order of the confusion tables | | none | leave out |

<!-- expect: only PLS-DA right: \d+; only k-NN right: \d+; both \d+, none \d+ of \d+ (samples|batches) -->
<!-- expect: p (= [01]\.\d{3}|< 0\.001) -->
```js
// PLS-DA against the nearest neighbours, on the same folds. Batches kept whole count once each, if all their samples are of one class.
const batchOf = (group) => cal.classes.filter((_, i) => cal.groups[i] === group);
const byBatch = whole && cal.groups.every((group) => new Set(batchOf(group)).size === 1);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 1 })), cal, folds);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const components = Math.max(1, Math.min(3, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const [first, second] = [await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components })), cal, folds), await pw.crossValidate(pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), cal, folds)];
const { summary } = await pw.pairedClassifierComparison(first, second, { dataset: cal, modelNames: ["PLS-DA", "k-NN"], ...(byBatch && { specimenIds: cal.groups }) });
const { onlyACorrect, onlyBCorrect, bothCorrect, bothWrong, units, pValueMidP, accuracyA, accuracyB, balancedAccuracyA, balancedAccuracyB } = summary;
print(`only PLS-DA right: ${onlyACorrect}; only k-NN right: ${onlyBCorrect}; both ${bothCorrect}, none ${bothWrong} of ${units} ${byBatch ? "batches" : "samples"}`);
print(`accuracy ${accuracyA.toFixed(3)} and ${accuracyB.toFixed(3)}, balanced ${balancedAccuracyA.toFixed(3)} and ${balancedAccuracyB.toFixed(3)}; p ${pValueMidP < 0.001 ? "< 0.001" : `= ${pValueMidP.toFixed(3)}`}`);
const counted = byBatch ? [...new Set(cal.groups)].map((group) => batchOf(group)[0]) : cal.classes;
const often = Math.max(...counted.map((name) => counted.filter((other) => other === name).length)) / counted.length;
print(`always the largest class: accuracy ${often.toFixed(3)}`);
if (!byBatch && new Set(cal.groups).size > 1) print(`The samples count one by one, as if they were independent${whole ? ": a batch holds several classes here" : ""}. Samples of a batch resemble each other, so p can be too low.`);
```

## pairedModelComparison

- Title: Compare two models
- Stage: validate
- Purpose: Gives the difference in RMSE, MAE and bias between two models on the same samples, with an interval.
- Use it when: A new preprocessing or model has a lower RMSECV, and you ask whether other samples of the same kind would agree. Both are cross-validated on the same folds, or splits of makeSplits (repeats, time windows), so that each sample is its own comparison. A negative deltaRMSE favours the second. Resample what is independent: whole batches, or specimens when scans were repeated. The interval says how large the gain may be, which a p-value does not.
- Not when: The second model is the best of many you tried: it was chosen because it did well on these samples, so its gain is too large and the interval does not know it. Judge the search with nestedValidate, or on new samples. The interval keeps both models as they were fitted and only draws other samples to judge them. With few batches it is too narrow: 5 are few. An interval that holds 0 does not prove that the models are equal.
- Also called: better, significance, difference, paired, bootstrap, which model
- Needs: response
- Model: crossValidate
- Compare with: randomizationTest, nestedValidate, compareChallenges, writePairedModelReport, comparison+plotPairedModelComparison
- Evidence: uncertainty_patworks.json#paired.cases[bootstrapDrawsWholeUnitsAndIsPaired]; uncertainty_patworks.json#paired.splits; uncertainty_reference.json#paired; check_responses.mjs[externalDataMatchByScanAndUseBothPredictions] two responses in PATworks' test

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| modelNames | Names of the two models | | ["Baseline", "Candidate"] | your names |
| responseNames | A name for each response in the tables; several have their own | | ["Response 1"] | leave out |
| specimenIds | The specimen of each row, for a table by specimen and for bootstrapUnit: "specimen" | | none | the ids of the samples, or their column |
| batches | The batch of each row, for a table by batch and for bootstrapUnit: "batch" | | none | the batches of the data |
| weights | One weight for each row | | none | leave out |
| numBootstraps | Draws for the intervals; 0 gives none. It needs bootstrapUnit | | 0 | 2000 |
| bootstrapUnit | What is drawn: "specimen" or "batch" | | none | "batch" when batches differ |
| confidence | Level of the intervals | | 0.95 | 0.95 |

<!-- expect: without preprocessing: RMSECV \d+\.\d{4} instead of \d+\.\d{4}; difference -?\d+\.\d{4}, between -?\d+\.\d{4} and -?\d+\.\d{4} -->
<!-- expect: with a derivative: RMSECV \d+\.\d{4} instead of \d+\.\d{4}; difference -?\d+\.\d{4}, between -?\d+\.\d{4} and -?\d+\.\d{4} -->
```js
// The model (template) against two others, on the same folds: without its preprocessing, and with a derivative before the model.
const first = await pw.crossValidate(template, cal, folds);
const [before, model] = [template.steps.slice(0, -1), template.steps.at(-1)];
const derivative = pw.savgol({ window: 2 * Math.max(1, Math.round(cal.cols / 60)) + 1, polyOrder: 2, derivative: 1 }); // the window follows the number of channels
const unit = whole ? { batches: cal.groups, bootstrapUnit: "batch" } : { specimenIds: cal.ids, bootstrapUnit: "specimen" }; // batches kept whole are drawn whole
for (const [name, steps] of [["without preprocessing", [model]], ["with a derivative", [...before, derivative, model]]]) {
  const second = await pw.crossValidate(pw.pipeline(...steps), cal, folds);
  const { summary, intervals } = await pw.pairedModelComparison(cal, first, second, { ...unit, modelNames: ["the model", name], numBootstraps: 2000 });
  const { estimate, lower, upper } = intervals.find(({ metric }) => metric === "DeltaRMSE");
  print(`${name}: RMSECV ${summary[0].rmseB.toFixed(4)} instead of ${summary[0].rmseA.toFixed(4)}; difference ${estimate.toFixed(4)}, between ${lower.toFixed(4)} and ${upper.toFixed(4)}`);
}
print(`drawn ${whole ? `from ${new Set(cal.groups).size} whole batches` : `from ${cal.rows} samples`}; a negative difference favours the second model`);
if (!whole && new Set(cal.groups).size > 1) print("Samples are drawn one by one, but batches differ: the intervals are too narrow for new batches.");
```

## randomizationTest

- Title: Randomisation test
- Stage: validate
- Purpose: Tests whether two models differ in their errors on the same samples, as van der Voet does.
- Use it when: The RMSECV curve is flat and you want no more components than the data support. On the page the rule takes the fewest whose cross-validation errors are not significantly larger than at the lowest RMSECV (p of 0.05 or more). In a script it compares any two models on the same samples; give groups, so that the scans or samples of a batch count as one unit.
- Not when: You take "not significant" for "equal": with few samples even a large difference stays above 0.05, and the rule takes too few components. With 2 to 4 batches p cannot get below 0.05, so the rule always takes 1: use the lowest RMSECV and look at the curve. In a script the test is two-sided unless you give tail; then 5 batches are too few as well. Testing many models against each other finds a "better" one by chance. How large a gain is, pairedModelComparison tells.
- Also called: van der voet, number of components, significance, parsimony, permutation, sign test, how many components, number of factors, latent variables
- Needs: response
- On the page: grid-rule
- Compare with: pairedModelComparison, crossValidate, permutationTest
- Evidence: workflows_patworks.json#randomizationTest[enumeratesEverySignPatternForFewUnits]; check_responses.mjs[testsEachResponseColumn] two responses in PATworks' test

## regressionStatistics

- Title: Full regression table
- Stage: validate
- Purpose: All error statistics of a set of predictions, by cohort and by batch, with bootstrap intervals.
- Use it when: An RMSEP goes into a report and needs an interval. In a script give batches and numBootstraps, such as 2000: whole batches are drawn again, so the interval tells how the number would change with other batches of the same kind. byBatch shows a batch that is off. With specimenIds repeated scans count once, and repeatability gives the SD between scans of one specimen.
- Not when: You have few batches: from 5 the interval is too narrow, and from one there is none. It holds the model as it was fitted and does not cover a new season or instrument, nor that the model was chosen on these samples. It is an interval for the RMSE, bias or slope, not for a single prediction; that is splitConformal. The error of the reference method is in all of them.
- Also called: confidence interval, rmse, bias, slope, syx, repeatability, validation table, by batch, r squared, standard error of prediction, predicted against measured
- Needs: response
- On the page: tile-rmsep
- Compare with: evaluate+rmse, pairedModelComparison, SplitConformalRegressor, assessSpectralPrecision, residuals+YResidualsPlot+plotRegressionResiduals
- Evidence: metrics_patworks.json#regressionStatistics[wholeBatchBootstrapMatchesHandResamplingAndPreservesRNG]; metrics_reference.json#regressionStatistics[cohorts_batches_bootstrap]

## rpd

- Title: RPD
- Stage: validate
- Purpose: Standard deviation of the reference values divided by the error of prediction.
- Use it when: You ask whether a model does better than always answering the mean: about 1 means it does not, 3 that its error is a third of the scatter of the references. The page divides by the RMSE, bias included; many papers divide by the SEP, which gives a higher number when there is bias. Say which one, and whether it is of the cross-validation or of a test set.
- Not when: You compare studies. RPD holds nothing that R² does not: for many samples RPD² = 1 / (1 - R²), so 3 is R² 0.89 and 2 is 0.75. Both rise with the range: a few samples of extreme content can double them while the error stays the same. Limits from papers, such as 3 for control, are no law; compare the RMSE with the error that your use allows. With skewed references the SD says little.
- Also called: ratio of performance to deviation, sd, sep, rer, rpdcv, rpdp
- Needs: response
- On the page: tile-rpdcv
- Compare with: evaluate+rmse, regressionStatistics
- Evidence: metrics_patworks.json#rpd[std over rmse]; check_metrics.mjs[RPDCV = the pooled score] the same number as from crossValidate

## summarizeWorkflow

- Title: Summary of a model
- Stage: validate
- Purpose: Collects steps, data, errors and warnings of a fitted model, of numbers or of classes, in one record, also as JSON.
- Use it when: You hand a model over, or keep a record of it. Give crossValidation and test: without them it knows only the error of the fit, and warns. It warns of fewer than 4 samples for each component, of a test error more than twice that of the fit, and of samples whose reference value may be wrong. The JSON holds no spectra. Of several responses every error is their mean. An average of models or a corrected one is one step.
- Not when: You take a list without warnings for a good model. It does not compare RMSECV with the error of the fit: on beer the one is almost nine times the other, and nothing is said. It cannot know whether folds divided your batches; groups are only counted. A sample it suspects is one to look up in the laboratory, not one to delete. It is no report for people, and writePairedModelReport makes none of a single model.
- Also called: report, overview, record, json, warnings, overfitting, audit
- Needs: response
- Model: pls, pcr, mlr, huberPls, kernelPls, locallyWeightedPls, lssvm, knnRegression, sport, cls
- Compare with: writePairedModelReport, regressionStatistics, sampleDiagnostics, recipe
- Evidence: modelsel_patworks.json#cases[summarizeWorkflow without validation]; check_metrics.mjs[scoring \"rpd\" and summarizeWorkflow] the errors, and RPD of each stage; check_responses.mjs[summarizeWorkflow() of a model of several responses] the means over several; check_responses.mjs[rpdIsAveragedPerResponse] with several responses; check_wrapped_responses.mjs[summarizeWorkflow() of combined and corrected models] those of averages and corrected models

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| test | Samples that made no part of the model, with reference values | | none | your test set, once the model is final |
| crossValidation | What crossValidate gave for the same model | | none | always give it |
| groups | true for the batches of the data, the name of another column, or a label for each sample: they are counted, nothing more | | none | true with batches |
| confidence | Level of the limits by which it picks out samples | | 0.95 | 0.95 |
| responseUnits | The unit of the response, for the record | | none | leave out |
| axisUnits | The unit of the axis, for the record | | none | leave out |
| prettyJSON | Indents the JSON | | true | true |

<!-- expect: fit alone: RMSEC \d+\.\d{4}; .*MissingValidationCohort -->
<!-- expect: with the cross-validation: RMSEC \d+\.\d{4}, RMSECV \d+\.\d{4}; (warnings: |no warning) -->
```js
// The record of the model (template), without and with its cross-validation.
const fitted = await template.fit(cal);
const crossValidation = await pw.crossValidate(template, cal, folds);
const names = ({ warnings }) => (warnings.length ? `warnings: ${warnings.map(({ code }) => code.split(":").at(-1)).join(", ")}` : "no warning");
const alone = await pw.summarizeWorkflow(fitted, cal, { groups: whole });
print(`fit alone: RMSEC ${alone.summary.performance.calibration.rmse.toFixed(4)}; ${names(alone.summary)}`);
const { summary, json } = await pw.summarizeWorkflow(fitted, cal, { groups: whole, crossValidation });
print(`with the cross-validation: RMSEC ${summary.performance.calibration.rmse.toFixed(4)}, RMSECV ${summary.performance.crossValidation.rmse.toFixed(4)}; ${names(summary)}`);
for (const { message, remediation } of summary.warnings) print(`- ${message} ${remediation}`);
save("model-summary.json", json);
```

## fitNetAnalyteSignal

- Title: Net analyte signal
- Stage: validate
- Purpose: Finds the part of a pure spectrum that the background cannot imitate, and measures new spectra by it.
- Use it when: You have spectra of the substance and of samples without it, but no series of known contents, and ask whether a new sample holds some. The signal is 1 for the reference spectrum; applyNetAnalyteSignal gives it for new spectra, and with evaluationBlanks also signal over noise. referenceNetFraction tells how much of the spectrum is left for the search: near 0, the background hides the substance.
- Not when: The new samples hold something that no blank held: it counts as signal, and nothing warns you. The blanks must show all that varies, so many batches count more than many scans. The limit from the blanks is good only if evaluationBlanks were not among them. With as many blanks as wavelengths nothing is left: set numBackgroundComponents. The signal follows the content only where absorbance does. With reference values, PLS is the better choice.
- Also called: nas, selectivity, sensitivity, figures of merit, lorber, target detection, screening, contamination, adulteration
- Needs: pure spectra
- Compare with: detectionPerformance, limitOfDetection, CLS, EPO, PLS
- Evidence: adaptation_patworks.json#nas[referenceScaleAndBlankRMS]; adaptation_reference.json#nas

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| evaluationBlanks | Other spectra without the substance: their signal is the noise | | none | always give some, from other batches |
| numBackgroundComponents | Directions of the background that are taken away; left out, as many as the blanks have, noise included | | none | the number of things that vary in the blanks |

<!-- expect: reference: \d+ % of its spectrum is left -->
<!-- expect: 5 % of it: signal 0\.05\d, -->
<!-- expect: nothing in it, but something new: signal 0\.0[4-6]\d, -->
```js
// Made-up spectra: a substance on a background of two others that vary. 20 blanks, 10 more to measure the noise, 3 spectra with the substance.
let state = 11;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
const channels = Array.from({ length: 80 }, (_, j) => j);
const band = (centre, width) => channels.map((j) => Math.exp(-(((j - centre) / width) ** 2)));
const [substance, first, second, other] = [band(40, 6), band(30, 10), band(60, 15), band(46, 5)];
const scan = (content = 0, unknown = 0) => {
  const [a, b] = [1 + random(), 1 + random()];
  return channels.map((j) => content * substance[j] + unknown * other[j] + a * first[j] + b * second[j] + 0.002 * noise());
};
const some = (count, content) => Array.from({ length: count }, () => scan(content));
const model = await pw.fitNetAnalyteSignal(some(3, 1), some(20), { evaluationBlanks: some(10), numBackgroundComponents: 2 });
print(`reference: ${(100 * model.referenceNetFraction).toFixed(0)} % of its spectrum is left`);
const samples = { "nothing in it": scan(), "5 % of it": scan(0.05), "half of it": scan(0.5), "nothing in it, but something new": scan(0, 0.1) };
const { signal, signalToError } = await pw.applyNetAnalyteSignal(model, Object.values(samples));
const plain = (spectrum) => spectrum.reduce((sum, v, j) => sum + v * substance[j], 0) / substance.reduce((sum, v) => sum + v * v, 0); // the pure spectrum itself as the measure
Object.entries(samples).forEach(([name, spectrum], i) => print(`${name}: signal ${signal[i].toFixed(3)}, ${signalToError[i].toFixed(1)} x the noise; without taking the background away ${plain(spectrum).toFixed(3)}`));
```

## recipe

- Title: Write a recipe file
- Stage: validate
- Purpose: Saves every step and setting of an analysis as a text file (JSON).
- Use it when: You have a method to keep, to hand over or to use on next year's data. All settings are written out, also those you left alone, with the wavelength window, what was left out and why, the folds, and a fingerprint of the data file. Store it with the report: it says what was done, exactly.
- Not when: You need the model itself: a recipe has no spectra and no coefficients, and must be fitted again; for predictions elsewhere use exportModel. Keep the data file too, as the same recipe on other data is another model. A step can carry spectra of its own, such as a reference: those are in the file. Names of samples left out are in it: look before you send it. A function of your own cannot be written; say in words what it does.
- Also called: save, json, method, settings, reproducible, documentation, parameters
- Needs: response
- On the page: export-panel
- Compare with: openRecipe, exportModel, summarizeWorkflow
- Evidence: check_open_recipe.mjs[a page recipe with batches, exclusions, a split and a blind-mode log: every field kept] what is written comes back

## openRecipe

- Title: Open a recipe file
- Stage: validate
- Purpose: Reads a recipe back as a pipeline, and refuses one that would not run exactly as written.
- Use it when: A colleague sent a method, or you want last year's on new data. On the page it sets the controls, fits the model and says in notes what differs: other spectra, another window, another response. The page does not show a recipe of several responses; a script takes it. In a script you get the unfitted template with the window, the exclusions and the folds beside it; apply the window first, or it is another model.
- Not when: You expect the old numbers from other data: only the method is taken over. Its number of components and its window were chosen for its own spectra, so validate again. A window of 15 points covers another width on an axis with other steps; the page says so. Folds and samples left out belong to the study they were made on. A fingerprint tells whether it is the same file; without one, check it yourself.
- Also called: load, json, method, settings, reuse, transfer a method
- Needs: files
- On the page: recipe-open
- Compare with: recipe, exportModel
- Evidence: check_recipe_page.mjs[pw.recipe() of the beer example: RMSEP 0.7921665930, and nothing to say] a recipe from a script gives the same number on the page; check_open_recipe.mjs[every step of web/contract.js is here] every step and model goes through a recipe

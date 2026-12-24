# Validation

## SplitConformalRegressor

- Title: Prediction intervals
- Stage: validate
- Purpose: Puts an interval around every prediction that holds the true value with the share you ask for.
- Use it when: A single number is not enough and you do not want to assume a normal error.
- Not when: The new samples come from other conditions than the calibration; the promise then fails. All intervals have the same width. With few samples use a lower coverage: 95 % needs at least 19 samples set aside.
- Also called: conformal, uncertainty, confidence interval, error bar, coverage
- Needs: response, new spectra
- Script name: splitConformal
- Compare with: bootstrapPLS
- Evidence: uncertainty_patworks.json#conformal; uncertainty_reference.json#conformal

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| coverage | Share of new samples whose true value should lie inside | | 0.95 |
| method | "joint" counts for several responses; the same as "marginal" for one | | "marginal" |
| calibrationFraction | Share of the calibration samples set aside to set the width | | 0.25; more with few samples |
| seed | Which samples are set aside | | 2300 |
| groups | Keeps the scans of a batch together: true for the batches of the data, the name of another column of the samples, or a label for each sample | | true when samples were scanned more than once |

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
table(p.ids.slice(0, 15).map((id, i) => ({ id, predicted: +p.values[i].toFixed(3), lower: +p.lower[i].toFixed(3), upper: +p.upper[i].toFixed(3) })));
```

## bootstrapPCA

- Title: Bootstrap of a PCA
- Stage: validate
- Purpose: Shows how certain loadings and explained variances are.
- Also called: confidence loadings resampling uncertainty
- Needs: nothing

## bootstrapPLS

- Title: Bootstrap of a PLS model
- Stage: validate
- Purpose: Gives intervals for coefficients, VIP and predictions by refitting resampled data.
- Also called: confidence interval coefficients vip uncertainty resampling jackknife
- Needs: response

## imputedCrossValidate

- Title: Cross-validation with gaps
- Stage: validate
- Purpose: Cross-validates spectra with missing readings, filling them inside each fold.
- Also called: nan missing gaps impute
- Needs: response

## nestedValidate

- Title: Nested cross-validation
- Stage: validate
- Purpose: Judges a search on samples the search never used.
- Also called: double cross validation cv unbiased optimism search bias
- Needs: response

## permutationTest

- Title: Permutation test
- Stage: validate
- Purpose: Asks whether the model does better than chance, by fitting it to shuffled reference values.
- Use it when: There are few samples or many wavelengths, and a low error could be luck.
- Not when: You want to compare two models; use the paired comparison. A small p-value does not say that the model is good enough. This call keeps the number of components in every shuffle: if you picked that number from the RMSECV curve, p comes out too low. Choosing it again in every shuffle is the honest test; the test on the page can do that.
- Also called: chance, overfitting, y scrambling, randomisation, p-value, significance
- Needs: response
- On the page: check-perm
- Compare with: nestedValidate, randomizationTest
- Evidence: workflows_patworks.json#permutationTest; workflows_reference.json#permutationTest
- Time: 26 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numPermutations | Shuffles; the smallest possible p-value is 1 / (shuffles + 1) | | 199 | 199; 999 for a report |
| cv | How the samples are divided, and the score that is compared | | { "method": "venetian", "folds": 5 } | as your model |
| direction | Whether a high or a low score is good | | "auto" | follows the score |
| groups | Shuffles whole batches: scans of one sample stay together. true for the batches of the data, or the name of another column of the samples. The batches must be of equal size, or the test is refused. With fewer than 7 there are too few orders for a low p: 3 batches have 6, so p stays near 1/6 or above | | none | true with 7 or more batches of equal size |
| exchangeabilityBlocks | Shuffles only within these blocks, for example within a day: a label for each sample, or the name of a column of the samples | | none | "Day", if that is such a column |
| permutations | Your own shuffles instead of random ones | | none | leave out |
| returnPermutations | Keeps the shuffles used | | false | false |

<!-- expect: observed RMSECV \d+\.\d{4}, p = [01]\.\d{3} \(99 shuffles of (single samples|whole batches), smallest possible 0\.010\) -->
<!-- expect: Every shuffle keeps the settings of the model on screen -->
```js
// The model on screen against 99 shuffles of the reference values.
const sizes = [...new Set(cal.groups)].map((batch) => cal.groups.filter((other) => other === batch).length);
const batches = sizes.length >= 7 && new Set(sizes).size === 1; // as the page, whatever the folds are: at least 7 batches, all of one size
const test = await pw.permutationTest(template, cal, { cv: folds, numPermutations: 99, groups: batches });
print(`observed RMSECV ${test.observedStatistic.toFixed(4)}, p = ${test.pValue.toFixed(3)} (99 shuffles of ${batches ? "whole batches" : "single samples"}, smallest possible 0.010)`);
if (sizes.length > 1 && !batches) print("Samples were shuffled one by one: whole batches need at least 7 of them, all of one size. Samples of a batch resemble each other, so p comes out too low.");
print("Every shuffle keeps the settings of the model on screen. If you picked its number of components from the RMSECV curve, p comes out too low; choosing it again in every shuffle is the honest test.");
```

## assessSpectralPrecision

- Title: Scan and preparation precision
- Stage: validate
- Purpose: Splits the variation into scans, preparations and days, and says how many are needed.
- Also called: repeatability reproducibility variance components how many scans replicate precision
- Needs: repeats

## challengeModel

- Title: Challenge a model
- Stage: validate
- Purpose: Shifts, tilts and adds noise to spectra and finds where the model fails.
- Also called: robustness wavelength shift noise baseline drift stress test ruggedness
- Needs: response

## compareChallenges

- Title: Compare challenged models
- Stage: validate
- Purpose: Puts several challenged models side by side.
- Also called: robustness wavelength shift compare
- Needs: response

## propagateSpectralUncertainty

- Title: From instrument noise to prediction error
- Stage: validate
- Purpose: Carries noise, shift and baseline error through the model.
- Also called: uncertainty budget monte carlo instrument specification gum
- Needs: response

## writeValidationReport

- Title: Reports as files
- Stage: validate
- Purpose: Writes a model comparison or a precision study as tables and a page.
- Also called: report csv html document
- Needs: response
- Script name: writePairedModelReport

## accuracy

- Title: Accuracy and confusion table
- Stage: validate
- Purpose: Counts right and wrong classes.
- Also called: balanced accuracy confusion matrix misclassification sensitivity
- Needs: classes
- On the page: class-confusion-cv
- Script name: classificationScore

## classificationReport

- Title: Precision, recall and F1
- Stage: validate
- Purpose: Gives sensitivity and specificity for every class.
- Also called: sensitivity specificity false positive false negative f1
- Needs: classes
- On the page: class-report-cv

## detectionPerformance

- Title: Detection performance
- Stage: validate
- Purpose: Gives detection and false-alarm rates, with intervals.
- Also called: roc auc false alarm limit sensitivity contamination
- Needs: classes

## evaluate+rmse

- Title: Error statistics
- Stage: validate
- Purpose: RMSE, bias, SEP, R2, slope and more, also by batch.
- Also called: rmsep rmsecv rmse mae bias sep r2 slope error
- Needs: response
- On the page: tile-rmsecv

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
- Evidence: uncertainty_patworks.json#lod; uncertainty_reference.json#lod

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| cvPredictions | Cross-validated predictions; without them the error of the references is too small | response | none | always give them |
| multiplier | Factor from noise to limit; null works it out from alpha and beta, which do nothing otherwise | | 3.3 | 3.3 |
| alpha (only with multiplier: null) | Allowed share of false alarms | | 0.05 | 0.05 |
| beta (only with multiplier: null) | Allowed share of missed samples | | 0.05 | 0.05 |
| loqFactor | Quantification limit divided by detection limit | | 10 / 3.3 | 10 / 3.3 |
| spectralVariance | Noise variance of the preprocessed spectra | squared signal | none | leave out |
| blankSpectra | Spectra of blanks, to estimate that noise from | | none | your blanks |
| responseVariance | Error variance of the reference method | squared response | none | leave out |
| test | A test set, for the older one-number limit | | none | leave out |
| response | Which response, when the model has several | | none | leave out for one |
| legacy | The older formulas | | false | false |

<!-- expect: detection limit \d+\.\d{3} to \d+\.\d{3}, quantification limit up to \d+\.\d{3} -->
```js
// Limits of the model on screen, with the cross-validated error as the error of the references.
const fitted = await template.fit(cal);
const cv = await pw.crossValidate(template, cal, folds);
const limit = await pw.limitOfDetection(fitted, cal, { cvPredictions: cv.predictions });
print(`detection limit ${limit.lodMin.toFixed(3)} to ${limit.lodMax.toFixed(3)}, quantification limit up to ${limit.loqMax.toFixed(3)} (references from ${Math.min(...cal.y)} to ${Math.max(...cal.y)})`);
```

## matthewsCorrelation

- Title: MCC
- Stage: validate
- Purpose: One number for a confusion table that uneven classes do not flatter.
- Also called: matthews correlation coefficient unbalanced imbalance
- Needs: classes
- On the page: ctile-test-acc

## pairedClassifierComparison

- Title: Compare two classifiers
- Stage: validate
- Purpose: Tests two classifiers on the same samples.
- Also called: mcnemar better significance
- Needs: classes

## pairedModelComparison

- Title: Compare two models
- Stage: validate
- Purpose: Gives the difference in RMSE on the same samples, with an interval.
- Also called: better significance bootstrap difference paired
- Needs: response

## randomizationTest

- Title: Randomisation test
- Stage: validate
- Purpose: Tests whether two sets of errors differ, as van der Voet does.
- Also called: van der voet number of components significance parsimony
- Needs: response
- On the page: grid-rule

## regressionStatistics

- Title: Full regression table
- Stage: validate
- Purpose: All error statistics by group, with bootstrap intervals.
- Also called: confidence interval rmse bias slope syx repeatability
- Needs: response
- On the page: tile-rmsep

## rpd

- Title: RPD
- Stage: validate
- Purpose: Standard deviation of the references divided by the error.
- Also called: ratio performance deviation sd sep
- Needs: response
- On the page: tile-rpdcv

## summarizeWorkflow

- Title: Summary of a model
- Stage: validate
- Purpose: Collects data, errors and warnings of a fitted model.
- Also called: report overview warnings overfitting
- Needs: response

## fitNetAnalyteSignal

- Title: Net analyte signal
- Stage: validate
- Purpose: The part of a pure spectrum that the background cannot imitate.
- Also called: nas selectivity sensitivity figures of merit lorber
- Needs: pure spectra

## recipe

- Title: Write a recipe file
- Stage: validate
- Purpose: Saves every step and setting of a pipeline as a file.
- Also called: save json method settings reproducible
- Needs: response
- On the page: export-panel

## openRecipe

- Title: Open a recipe file
- Stage: validate
- Purpose: Reads a recipe back as a pipeline, and refuses one that is not exact.
- Also called: load json method settings
- Needs: files
- On the page: recipe-open

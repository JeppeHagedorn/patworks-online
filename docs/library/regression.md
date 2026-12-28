# Regression models

## Pipeline

- Title: Pipeline
- Stage: model
- Purpose: Chains preprocessing steps and one model, so that everything is refitted inside every fold.
- Use it when: Any step comes before the model. What a step learns, such as the mean spectrum of MSC or the choice of wavelengths, then comes from the training samples alone, in every fold. A usual order: remove spikes, smooth or take a derivative, correct scatter, choose wavelengths, scale, fit the model.
- Not when: You made a choice by eye on all samples before, such as wavelengths or samples left out: the folds do not repeat it, and RMSECV comes out too low. It matters most for whatever looks at the reference values, such as OSC or CARS; put it in the pipeline as a step. To take the best of many pipelines is a choice too: judge the winner by nested cross-validation or on new samples.
- Also called: chain, workflow, recipe, combine, sequence, leakage
- Needs: response
- On the page: recipe-card
- Compare with: fitSteps, crossValidate, nestedValidate
- Evidence: workflows_reference.json#gridSearch[snvSelectedMlr]

## PLS

- Title: PLS
- Stage: model
- Purpose: The standard linear calibration for spectra.
- Use it when: You predict a content or a property from spectra: many wavelengths that overlap, few samples. Take it first, and let every other model beat it under the same folds. Choose the number of components by cross-validation, with all scans of a sample or batch in one fold; where the curve is flat, take fewer. It fits several responses with shared components: compare a model of each. Where samples lack a reference value, missingY "omit" leaves them out of the model, not out of the steps before it.
- Not when: The relation is curved (look at the inner relation, then try locally weighted or kernel PLS), or some reference values may be wrong (Huber PLS). RMSEC falls with every component and cannot choose their number. A spectrum unlike the calibration still gets a value, so look at its T² and Q. The coefficients are not the spectrum of the analyte.
- Also called: partial least squares, pls1, pls2, one model for all responses, samples without a reference value, missingY, unlabelled samples, projection to latent structures, calibration, latent variables, regression, simpls, ikpls, lv, factors, pls regression, regression coefficients, quantification, predict content of new samples
- Needs: response
- On the page: model
- Compare with: PCR, MLR, LocallyWeightedPLS, HuberPLS
- Evidence: patworks_reference.json#pls.cases[univariate_alg1_centered]; beer_reference.json#cases[SNV, 1100-1328 nm]; pls2_patworks_reference.json#cases[multivariate_alg1_centered]; responses_reference.json#cases[scaled]; responses_reference.json#joint.simpls

<!-- expect: .+: RMSECV \d+\.\d{4} SD with \d+ components? in one model of both, from \d+ of \d+ samples; \d+\.\d{4} SD with \d+ in one of its own, from \d+ -->
<!-- expect: made up: RMSECV \d+\.\d{4} SD with \d+ components? in one model of both, from \d+ of \d+ samples; \d+\.\d{4} SD with \d+ in one of its own, from \d+ -->
```js
// One model of two responses, beside a model of each. The second is made up: half your reference values, half one wavelength.
const inSD = (values) => {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const sd = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1)) || 1;
  return values.map((v) => (v - mean) / sd);
};
const scan = (i) => (whole ? cal.groups.indexOf(cal.groups[i]) : i); // the scans of one batch are one sample, with one value
const first = inSD(cal.ids.map((_, i) => cal.y[scan(i)]));
const channel = inSD(cal.ids.map((_, i) => cal.X[scan(i) * cal.cols + Math.floor(cal.cols / 2)]));
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const left = (rows) => Math.min(...foldIds.map((fold) => foldIds.filter((other, i) => other !== fold && rows[i]).length)); // to learn from, in the smallest training set
const gap = (i, k) => left(cal.ids) > 5 && i % k === 1; // some values of both are taken away, where enough are left
const { y, responseName, responseUnit, ...rest } = cal;
const responseNames = [responseName || "reference value", "made up"];
const Y = Float64Array.from(cal.ids.flatMap((_, i) => [gap(i, 7) ? NaN : first[i], gap(i, 6) ? NaN : (first[i] + channel[i]) / 2]));
const both = new pw.Dataset({ ...rest, Y, responseNames });
const model = pw.pipeline(pw.snv(), pw.pls({ components: Math.max(1, Math.min(10, cal.cols - 1, left(both.hasReference()) - 1)), missingY: "omit" }));
const together = await pw.crossValidate(model, both, { ...folds, scoring: "r2" });
const count = (which) => both.hasReference(which).filter(Boolean).length;
for (const [j, name] of responseNames.entries()) {
  const alone = await pw.crossValidate(model, both.response(name), folds);
  const best = together.bestComponentsPerResponse[j];
  const shared = `${together.rmsecvPerResponse[j][best - 1].toFixed(4)} SD with ${best} component${best > 1 ? "s" : ""}`;
  print(`${name}: RMSECV ${shared} in one model of both, from ${count()} of ${cal.rows} samples; ${Math.min(...alone.rmsecv).toFixed(4)} SD with ${alone.bestComponents} in one of its own, from ${count(name)}`);
}
```

## MLR

- Title: MLR
- Stage: model
- Purpose: Least squares on a few wavelengths.
- Use it when: You have a few channels: a filter instrument, or wavelengths chosen for one. The formula is one factor for each channel and a constant, easy to explain and to build in. Take many more samples than channels, and channels that say different things. Put the choice of wavelengths in the pipeline as a step, so that every fold chooses again. Several responses are each fitted by themselves.
- Not when: The channels are about as many as the samples: noise then goes straight into the factors, and the error can be several times that of PLS. With whole spectra it fits the calibration exactly, so RMSEC is 0 and says nothing. Neighbouring wavelengths say nearly the same; their factors become large with opposite signs. Wavelengths chosen once with all samples make the error too low, as the example shows with references dealt out at random.
- Also called: multiple linear regression, ols, ordinary least squares, few wavelengths, filter instrument
- Needs: response
- Compare with: CovSelSelector, SPASelector, IndexSelector, PLS
- Evidence: selection_reference.json#mlr; model_api_reference.json#mlr.raw; responses_reference.json#separate.mlr
- Time: 8 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| scale | Divides each channel by its SD first. The predictions change only where channels repeat each other or are as many as the samples | | false |
| fitIntercept | Adds a constant to the formula. false: a spectrum of zeros gives 0 | | true |

<!-- expect: 1: \d+\.\d{4}, \d+\.\d{4}, \d+\.\d{4} -->
<!-- expect: references dealt out at random, \d wavelengths?: chosen in every fold \d+\.\d{4}, once with all samples \d+\.\d{4}; their SD \d+\.\d{4}|dealt out at random: \d batches are too few -->
```js
// After SNV: MLR on wavelengths that CovSel picks, again in every fold or once with all samples, beside PLS with as many components.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (rows, ...steps) => pw.crossValidate(pw.pipeline(...steps), rows, folds);
const { foldIds } = await validated(spectra, pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const both = async (rows, topK) => {
  // Change the selector here; it must choose again in every fold.
  const choose = pw.covSelSelector({ topK });
  const once = Array.from((await pw.pipeline(choose, pw.mlr()).fit(rows)).keptColumns);
  const errors = [await validated(rows, choose, pw.mlr()), await validated(rows, pw.selectFeatures({ features: once }), pw.mlr())];
  return errors.map(({ rmse }) => rmse);
};
print("RMSECV of PLS; of MLR, wavelengths chosen in every fold; of MLR, chosen once with all samples (too good as a rule)");
const pls = await validated(spectra, pw.pls({ components: most }));
for (let k = 1; k <= most; k++) print(`${k}: ${[pls.rmsecv[k - 1], ...(await both(spectra, k))].map((v) => v.toFixed(4)).join(", ")}`);
// References dealt out at random have nothing to do with the spectra: an honest error is not below their SD. The mean of 20 deals.
const unit = whole ? cal.groups : cal.ids; // the scans of a batch that is kept whole get their values together
const units = [...new Set(unit)];
const training = [...new Set(foldIds)].map((fold) => new Set(unit.filter((_, i) => foldIds[i] !== fold)).size); // samples or batches to learn from
const few = Math.min(most, Math.max(1, Math.floor(cal.cols / 2)), Math.min(...training) - 1);
let state = whole || units.length < 10 ? 2300 : 1; // from 1 on, five of them hardly change places
const deal = () => {
  const drawn = units.map((name) => [(state = (state * 48271) % 2147483647), Array.from(cal.y).filter((_, i) => unit[i] === name)]);
  const lists = drawn.sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  const next = (list) => list[list.push(list.shift()) - 1]; // its values in turn
  return Float64Array.from(unit, (name) => next(lists[units.indexOf(name)]));
};
const sums = [0, 0];
if (units.length < 5 || few < 1) print(`references dealt out at random: ${units.length} batches are too few to deal out`);
else {
  for (let k = 0; k < 20; k++) (await both(new pw.Dataset({ ...spectra, y: deal() }), few)).forEach((v, j) => (sums[j] += v / 20));
  const mean = cal.y.reduce((sum, v) => sum + v, 0) / cal.rows;
  const sd = Math.sqrt(cal.y.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (cal.rows - 1));
  print(`references dealt out at random, ${few} wavelength${few > 1 ? "s" : ""}: chosen in every fold ${sums[0].toFixed(4)}, once with all samples ${sums[1].toFixed(4)}; their SD ${sd.toFixed(4)}`);
}
```

## PCR

- Title: PCR
- Stage: model
- Purpose: Least squares on principal component scores.
- Use it when: You want the components to depend on the spectra alone: the scores are those of a PCA, the same for every response, and only the last step looks at the reference values. So several responses in one model get the values they get alone. It is also a check of PLS: at their best numbers of components the two usually predict about equally well.
- Not when: You want few components. They come in the order of the variation in the spectra, not of their use: water, scatter or temperature first, a small content late, and PCR often needs more components than PLS. A component in between may add nothing, so do not stop at the first rise of RMSECV. Curved relations and wrong reference values trouble it as they do PLS.
- Also called: principal component regression, pca, scores
- Needs: response
- On the page: model
- Compare with: PLS, PCA, MLR
- Evidence: selection_reference.json#pcr; model_api_reference.json#pcr.snv; responses_reference.json#separate.pcr

## HuberPLS

- Title: Huber PLS
- Stage: model
- Purpose: PLS that gives less weight to samples with large residuals.
- Use it when: A few reference values may be wrong, such as swapped samples or typing errors, and you cannot trace them all. Samples whose residual is large against the others count less, round by round. Its weights are a list of samples to look at: details.trainingWeights of the fitted pipeline.
- Not when: The spectrum itself is odd: a sample far from the others pulls the model towards it, keeps a small residual and its full weight. Many components hide a wrong value too. Much of the spectrum is noise: on whole beer spectra with 4 of 40 references wrong it often loses to PLS at 2 components and gains about a tenth at 4; at 1100 to 1328 nm the error more than halves. With right references it can lose too, as hard samples lose weight. Judge both on references you trust.
- Also called: robust, wrong references, outlier, irls, m-estimator, reweighted, robust regression, robust pls
- Needs: response
- Compare with: PLS, RobustPLS, StudentizedResiduals, mccvOutlierMap
- Evidence: regressors_patworks.json#huberPls[a response outlier is down-weighted]; regressors_reference.json#huber
- Time: 5 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| components | Components of the PLS model | components | as many as PLS needs |
| scale | Divides each channel by its SD first, as in PLS | | false |
| tuningConstant | Samples with a residual above this lose weight; smaller is stricter, Infinity is plain PLS | robust SDs of the residuals | 1.345 |
| maxIterations | Most rounds of fitting and weighing | rounds | 100 |
| tolerance | Stops when no weight changes by more than this | | 0.000001 |

<!-- expect: \d+ of \d+ (samples|batches) given a wrong reference, 3 SD too high or too low -->
<!-- expect: \d components?, references as they are: PLS \d+\.\d{4}, Huber PLS \d+\.\d{4}; with the wrong ones: PLS \d+\.\d{4}, Huber PLS \d+\.\d{4} -->
<!-- expect: weight below 0\.5: \d+ of the \d+ spectr(a|um) with a wrong reference, \d+ of the \d+ others -->
```js
// After SNV: every eleventh reference value is made wrong on purpose. The errors are always counted against the true values.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this method is slow
const spectra = pw.preprocess(cal, [pw.snv(), pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const unit = whole ? cal.groups : cal.ids; // whole batches where they are kept whole
const units = [...new Set(unit)];
const wrong = units.filter((_, i) => i % 11 === Math.min(3, units.length - 1)); // 11, so that they do not all lie in one of 5 or 10 folds
const mean = cal.y.reduce((sum, v) => sum + v, 0) / cal.rows;
const sd = Math.sqrt(cal.y.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (cal.rows - 1));
const spoilt = new pw.Dataset({ ...spectra, y: cal.y.map((v, i) => v + 3 * sd * [0, 1, -1][wrong.includes(unit[i]) ? 1 + (wrong.indexOf(unit[i]) % 2) : 0]) });
print(`${wrong.length} of ${units.length} ${whole ? "batches" : "samples"} given a wrong reference, 3 SD too high or too low`);
const error = async (model, rows) => {
  const { predictions } = await pw.crossValidate(pw.pipeline(model), rows, folds);
  return Math.sqrt(predictions.values.reduce((sum, v, i) => sum + (v - cal.y[i]) ** 2, 0) / cal.rows).toFixed(4);
};
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(4, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
for (const components of new Set([Math.min(2, most), most])) {
  const pair = async (rows) => `PLS ${await error(pw.pls({ components }), rows)}, Huber PLS ${await error(pw.huberPls({ components }), rows)}`;
  print(`${components} component${components > 1 ? "s" : ""}, references as they are: ${await pair(spectra)}; with the wrong ones: ${await pair(spoilt)}`);
}
const { details } = await pw.pipeline(pw.huberPls({ components: most })).fit(spoilt);
const low = (bad) => cal.ids.filter((_, i) => wrong.includes(unit[i]) === bad && details.trainingWeights[i] < 0.5).length;
const bad = unit.filter((name) => wrong.includes(name)).length;
print(`weight below 0.5: ${low(true)} of the ${bad} spectr${bad > 1 ? "a" : "um"} with a wrong reference, ${low(false)} of the ${cal.rows - bad} others`);
```

## KernelPLS

- Title: Kernel PLS
- Stage: model
- Purpose: PLS for curved relations, through a kernel.
- Use it when: One relation holds for all samples but is curved, as with strong absorption or a detector that saturates, and preprocessing did not make it straight. Choose the kernel, its width and the number of components together by cross-validation, and keep it only if it clearly beats PLS under the same folds. Several responses share its components, and the one with the largest numbers leads.
- Not when: You have few samples, or must predict outside the range of the calibration: far from it the rbf kernel falls back to one constant value. There are no coefficients to read. Noise and scatter count in the distances too, so a good range of wavelengths and preprocessing matter more than the kernel. The automatic width is only a start, often too small for spectra, as the example shows on beer.
- Also called: nonlinear, rbf, gaussian, polynomial, curved, k-pls, nonlinear model
- Needs: response
- Compare with: PLS, LocallyWeightedPLS, LSSVM, plsInnerRelations
- Evidence: regressors_patworks.json#kernelPls[rbf and polynomial kernels fit a quadratic response]; regressors_reference.json#kernelPls; responses_reference.json#joint.kernelPls
- Time: 20 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| components | Components of the model | components | 2, then 4 and 6 |
| kernel | "rbf" follows any smooth curve, "polynomial" one of the given degree; "linear" is plain PLS | | "rbf" |
| kernelScale | Width of the kernel: how far apart two spectra may be and still count as alike. "auto" follows the calibration spectra: for "rbf" 0.7 times the median distance between two of them. Larger is smoother and nearer to PLS | units of the preprocessed spectra | "auto", then 3 and 10 times that width (details.fittedKernelScale) |
| degree (only with kernel: "polynomial") | Degree of the polynomial | | 2 |
| offset (only with kernel: "polynomial") | Constant in it; larger gives the lower degrees more say | | 1 |
| scale | Divides each channel by its SD before the distances | | false |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?; references bent on purpose \d+\.\d{4} with \d+ -->
<!-- expect: rbf, automatic width: RMSECV \d+\.\d{4} with \d; bent \d+\.\d{4} with \d -->
<!-- expect: rbf, 10 times as wide: RMSECV \d+\.\d{4} with \d; bent \d+\.\d{4} with \d -->
```js
// After SNV: PLS against two kernels, on your references and on references bent on purpose. Each line shows the best of its tries, so each is a little too good.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this method is slow
const spectra = pw.preprocess(cal, [pw.snv(), pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const [low, high] = [Math.min(...cal.y), Math.max(...cal.y)];
const bent = new pw.Dataset({ ...spectra, y: cal.y.map((v) => low + (v - low) ** 2 / (high - low || 1)) });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = async (rows) => {
  const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: most })), rows, folds);
  return `${Math.min(...cv.rmsecv).toFixed(4)} with ${cv.bestComponents}`;
};
const straight = await pls(spectra);
print(`PLS: RMSECV ${straight} component${straight.endsWith(" 1") ? "" : "s"}; references bent on purpose ${await pls(bent)}`);
const width = (await pw.pipeline(pw.kernelPls({ components: 1 })).fit(spectra)).details.fittedKernelScale;
const best = async (rows, kernelScale) => {
  const errors = [];
  for (const components of new Set([2, 4, 6].map((k) => Math.min(k, most)))) errors.push([(await pw.crossValidate(pw.pipeline(pw.kernelPls({ components, kernelScale })), rows, folds)).rmse, components]);
  const [rmse, components] = errors.sort((a, b) => a[0] - b[0])[0];
  return `${rmse.toFixed(4)} with ${components}`;
};
for (const [name, scale] of [["automatic width", "auto"], ["10 times as wide", 10 * width]]) print(`rbf, ${name}: RMSECV ${await best(spectra, scale)}; bent ${await best(bent, scale)}`);
```

## KNN regression

- Title: k-NN regression
- Stage: model
- Purpose: Predicts the mean response of the nearest spectra.
- Use it when: You want a baseline without a formula, or have a large library that covers what you will measure closely. It follows any curve, and you can show the samples a value comes from: neighbors(dataset) of the fitted pipeline names them. It gives several responses at once, from the same neighbours. A PLS model that does not beat it needs another look.
- Not when: You have tens of samples: the mean of the nearest few is coarse, and PLS usually predicts better. A prediction never leaves the range of the calibration references, so high contents come out too low and low ones too high. What varies most in the spectra decides who is near, which may be water or scatter, not the analyte. If other scans of the same sample or batch are among the neighbours, the error is too good: keep them in one fold.
- Also called: nearest neighbour, nearest neighbor, knn, library, local, similarity
- Needs: response
- Script name: knnRegression
- Compare with: LocallyWeightedPLS, PLS
- Evidence: classifiers_reference.json#knnRegression[beer SNV extract, k 3]; responses_reference.json#separate.knn
- Time: 6 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| neighbors | How many of the nearest spectra are averaged. Scans of one sample count one by one: average them first, or take as many times more | spectra | 3, then 1 and 5 |
| distance | "euclidean" compares the spectra point by point; "cosine" ignores their size, and after SNV gives the same neighbours; "mahalanobis" counts every direction by its variation and suits a few channels or PCA scores | | "euclidean" |
| distanceWeight | "equal", or the nearest count more: "inverse" of the distance, "squaredinverse" of its square | | "equal" |
| scale | Divides each channel by its SD before the distances | | false |
| regularization (only with distance: "mahalanobis") | From 0 to 1: from the full covariance to none. Where 0 cannot be calculated, the least that can is taken | | 0 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: 1 nearest: RMSECV \d+\.\d{4}; predictions from -?\d+\.\d{2} to -?\d+\.\d{2} -->
<!-- expect: references from -?\d+\.\d{2} to -?\d+\.\d{2} -->
```js
// After SNV: the mean of the nearest samples, against PLS on the same folds. All of these are tries, so the lowest error is a little too good. See how far the predictions reach.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (model) => pw.crossValidate(pw.pipeline(model), spectra, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const training = cal.rows - largest; // samples in the smallest training set
const most = Math.max(1, Math.min(10, cal.cols - 1, training - 1));
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
for (const neighbors of new Set([1, 3, 5, 10].map((k) => Math.min(k, training)))) {
  const { rmse, predictions } = await validated(pw.knnRegression({ neighbors }));
  print(`${neighbors} nearest: RMSECV ${rmse.toFixed(4)}; predictions from ${Math.min(...predictions.values).toFixed(2)} to ${Math.max(...predictions.values).toFixed(2)}`);
}
print(`references from ${Math.min(...cal.y).toFixed(2)} to ${Math.max(...cal.y).toFixed(2)}`);
```

## LocallyWeightedPLS

- Title: Locally weighted PLS
- Stage: model
- Purpose: Fits a small PLS model near each new sample.
- Use it when: One straight line does not fit all samples: the relation bends over a wide range, or products and raw materials each have their own. For each new sample a PLS model is fitted in which calibration samples count more the nearer they are. It takes samples all over the range you will meet. Several responses share the neighbours and the components.
- Not when: Plain PLS is as good under the same folds: it is one model, with coefficients to look at, and easier to keep under control. In a sparse region the local model rests on a few samples, and one wrong reference moves it. T² and Q of one model do not exist here. Neighbours that are scans of the same sample or batch make the error too good; keep them in one fold.
- Also called: local, lwr, lw-pls, locally weighted regression, nonlinear, just in time, clusters
- Needs: response
- Compare with: PLS, KernelPLS, KNN regression, plsInnerRelations
- Evidence: regressors_patworks.json#lwPls[a curved response is followed better than by global PLS]; regressors_reference.json#lwPls; responses_reference.json#joint.locallyWeightedPls
- Time: 25 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| components | Components of every local model; fewer than one PLS model for all needs | components | 2, then 4 |
| numNeighbors | Uses only this many of the nearest spectra; must exceed components. Infinity takes all. Fewer is also faster. Scans of one sample count one by one: average them first, or take as many times more | spectra | Infinity; 50 with several hundred samples |
| localization | How fast the weight falls with the distance. Smaller is more local; Infinity weighs all neighbours alike | | 1, then 3 and 0.3 |
| distanceSpace | "scores": nearness in the scores of a PLS model of all samples, so what does not matter for the response counts less. "x": in the spectra themselves | | "scores" |
| distance | "euclidean", or "mahalanobis", which gives every direction the same say | | "euclidean" |
| numGlobalComponents (only with distanceSpace: "scores") | Components of that model for all; null is the same number as components | components | null |
| scale | Divides each channel by its SD first | | false |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?; references bent on purpose \d+\.\d{4} with \d+ -->
<!-- expect: localization 1: RMSECV \d+\.\d{4} with \d; bent \d+\.\d{4} with \d -->
```js
// After SNV: one PLS model for all against local ones, on your references and on references bent on purpose.
// Each line shows the best of its tries, so each is a little too good.
const spectra = pw.preprocess(cal, [pw.snv()]);
const [low, high] = [Math.min(...cal.y), Math.max(...cal.y)];
const bent = new pw.Dataset({ ...spectra, y: cal.y.map((v) => low + (v - low) ** 2 / (high - low || 1)) });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = async (rows) => {
  const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: most })), rows, folds);
  return `${Math.min(...cv.rmsecv).toFixed(4)} with ${cv.bestComponents}`;
};
const straight = await pls(spectra);
print(`PLS: RMSECV ${straight} component${straight.endsWith(" 1") ? "" : "s"}; references bent on purpose ${await pls(bent)}`);
const best = async (rows, localization) => {
  const errors = [];
  for (const components of new Set([2, 4].map((k) => Math.min(k, most)))) errors.push([(await pw.crossValidate(pw.pipeline(pw.locallyWeightedPls({ components, localization, numNeighbors: 50 })), rows, folds)).rmse, components]);
  const [rmse, components] = errors.sort((a, b) => a[0] - b[0])[0];
  return `${rmse.toFixed(4)} with ${components}`;
};
for (const localization of [3, 1, 0.3]) print(`localization ${localization}: RMSECV ${await best(spectra, localization)}; bent ${await best(bent, localization)}`);
```

## LSSVM

- Title: LS-SVM
- Stage: model
- Purpose: Kernel regression for curved relations.
- Use it when: The relation is curved, the calibration has some tens to some thousands of samples, and cross-validation shows a clear gain over PLS. Two numbers must be tuned together: gamma, and the width of the kernel. It is the same as kernel ridge regression with a constant. Several responses share both numbers; where one needs others, fit it alone.
- Not when: You take the defaults: gamma and width are only starting points, and scaling, which is on, can hurt spectra after SNV. Far outside the calibration the rbf kernel falls back to one constant. A wrong reference counts with its square. A good range and preprocessing matter more than the kernel. The model gives leave-one-out errors at no cost, but they leave out one scan, not a sample or batch, so repeats make them too good.
- Also called: least squares support vector machine, nonlinear, rbf, kernel ridge, krr, svm, svm regressor, nonlinear model
- Needs: response
- Compare with: KernelPLS, PLS, LocallyWeightedPLS
- Evidence: regressors_patworks.json#lssvm[equals kernel ridge with an unpenalised bias]; regressors_reference.json#lssvm; responses_reference.json#separate.lssvm
- Time: 34 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| gamma | How closely the model follows the calibration; larger is closer, and at last fits the noise | | 100, 10000 and 1000000; go on where the last is best |
| kernel | "linear" gives a straight relation; "rbf" follows any smooth curve; "polynomial" one of the given degree; "sigmoid" is rarely of use for spectra | | "linear" and "rbf", to see if a curve helps |
| kernelScale | Width of the kernel: how far apart two spectra may be and still count as alike. "auto" is 0.7 times the median distance between two calibration spectra. Larger is smoother | units of the preprocessed spectra | "auto", then 3 and 10 times that width (details.fittedKernelScale) |
| degree (only with kernel: "polynomial") | Degree of the polynomial | | 2 |
| coef0 | Constant in "polynomial" and "sigmoid"; the other kernels have none | | 1 |
| scale | Divides each channel by its SD first. After SNV, MSC or a derivative this makes channels without signal as large as the bands | | false for spectra |
| cacheSizeMB | Memory for one block of a prediction. The result is the same | MB | 128 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: rbf, scale true: gamma 100 \d+\.\d{4}, 10000 \d+\.\d{4}, 1000000 \d+\.\d{4} -->
<!-- expect: rbf 10 times as wide, scale false: gamma 100 \d+\.\d{4}, 10000 \d+\.\d{4}, 1000000 \d+\.\d{4} -->
```js
// After SNV: does a curved kernel beat the linear one, and both of them PLS? RMSECV for three values of gamma; the lowest of so many tries is a little too good.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this method is slow
const spectra = pw.preprocess(cal, [pw.snv(), pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const validated = (model) => pw.crossValidate(pw.pipeline(model), spectra, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const width = (await pw.pipeline(pw.lssvm({ scale: false })).fit(spectra)).details.fittedKernelScale;
const kernels = { "linear, scale false": { kernel: "linear", scale: false }, "rbf, scale true": {}, "rbf, scale false": { scale: false }, "rbf 10 times as wide, scale false": { scale: false, kernelScale: 10 * width } };
for (const [name, options] of Object.entries(kernels)) {
  const errors = [];
  for (const gamma of [100, 10000, 1000000]) errors.push(`${gamma} ${(await validated(pw.lssvm({ gamma, ...options }))).rmse.toFixed(4)}`);
  print(`${name}: gamma ${errors.join(", ")}`);
}
```

## MultiBlockRegressor

- Title: Several instruments in one model
- Stage: model
- Purpose: Joins blocks of data by sample id and fits one model.
- Use it when: The same samples were measured in several ways, such as NIR and Raman, or spectra and process data, and each way knows something the other does not. Rows are matched by sample id, not by order, and each block has its own preprocessing, which reads the batches of that block. Compare with each block alone, under the same folds, as the example does. diagnostics() of the fitted model gives the residuals of new samples. Several responses fit together.
- Not when: One block alone is as good: a second instrument costs money and can fail, and without it there is no prediction. Blocks in other units or with more channels weigh more; start with "unit-variance". The page's cross-validation and pw.crossValidate do not take several blocks: write the folds as in the example, with whole batches in one fold.
- Also called: multiblock, data fusion, sensor fusion, nir and raman, process data, low-level fusion
- Needs: response, blocks
- Compare with: joinSpectra, SPORT, FeatureUnion, PLS
- Evidence: regressors_patworks.json#multiBlock[shuffled blocks predict in the first block's order (response 1)]; regressors_reference.json#multiBlock; wrapped_responses_reference.json#blocks
- Time: 19 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| estimator | The model on the joined blocks, not yet fitted | | pw.pls with 2 to 6 components |
| preprocessing | Steps for each block by its name: { nir: [pw.snv()] }. A block without steps is centred | | SNV or a derivative for spectra |
| join | "strict" refuses samples that are missing in a block; "inner" uses those that are in all of them | | "strict" |
| blockScaling | "unit-variance" gives every block the same total variation; "none" leaves them as measured. No effect with an estimator that scales every channel | | "unit-variance" |

<!-- expect: first block alone: RMSECV \d+\.\d{4} -->
<!-- expect: second block alone: RMSECV \d+\.\d{4} -->
<!-- expect: both, "unit-variance": RMSECV \d+\.\d{4} -->
```js
// Two instruments made from your own spectra: the first half of the axis, and the second half in units 1000 times as large.
// Change blocks to your own two datasets; their ids say which rows are the same sample.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const half = Math.ceil(cal.cols / 2);
const block = (inside, factor) => new pw.Dataset({ ...cal, X: cal.X.filter((_, k) => inside(k % cal.cols)).map((v) => factor * v), axis: cal.axis.filter((_, j) => inside(j)) });
const blocks = { first: block((j) => j < half, 1), second: block((j) => j >= half, 1000) };
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const rowsOf = (fold, held) => cal.ids.map((_, i) => i).filter((i) => (foldIds[i] === fold) === held);
const training = [...new Set(foldIds)].map((fold) => rowsOf(fold, false).length);
const most = Math.max(1, Math.min(4, Math.floor(cal.cols / 2), Math.min(...training) - 1));
const tries = [...new Set([Math.min(2, most), most])];
print(`with ${tries.join(" and ")} component${most > 1 ? "s" : ""}:`);
const rmsecv = async (names, components, blockScaling) => {
  const part = (rows) => Object.fromEntries(names.map((name) => [name, blocks[name].take(rows)]));
  let sum = 0;
  for (const fold of new Set(foldIds)) {
    const [fit, judge] = [rowsOf(fold, false), rowsOf(fold, true)];
    const model = pw.multiBlockRegressor({ estimator: pw.pls({ components }), blockScaling });
    const fitted = await model.fit(part(fit), { y: fit.map((i) => cal.y[i]), sampleIds: fit.map((i) => cal.ids[i]) });
    const { values } = await fitted.predict(part(judge));
    judge.forEach((i, k) => (sum += (values[k] - cal.y[i]) ** 2));
  }
  return Math.sqrt(sum / cal.rows).toFixed(4);
};
for (const [name, names, scaling] of [["first block alone", ["first"], "none"], ["second block alone", ["second"], "none"], ['both, "none"', ["first", "second"], "none"], ['both, "unit-variance"', ["first", "second"], "unit-variance"]]) {
  const errors = [];
  for (const components of tries) errors.push(await rmsecv(names, components, scaling));
  print(`${name}: RMSECV ${errors.join(" and ")}`);
}
```

## PredictionEnsemble

- Title: Average several models
- Stage: model
- Purpose: Combines models by a mean, a median or weights from cross-validation.
- Use it when: Several models that differ, for example in preprocessing, are about equally good, and you do not want to bet on one. Errors that differ from model to model partly cancel in the mean. Fix the members before you look at the results. Several responses are averaged each by itself.
- Not when: One member is clearly best: the mean then lies between it and the others. Members that are nearly the same, such as PLS with 4 and with 5 components, make the same errors, and nothing cancels. An average hides which member is wrong on a new sample; look at the members too. Several models must be kept up instead of one.
- Also called: ensemble, stacking, consensus, combine, committee, averaging
- Needs: response
- Compare with: SPORT, FeatureUnion, PLS, SplitConformalRegressor
- Evidence: regressors_patworks.json#ensemble[CV weights come from out-of-fold errors]; regressors_reference.json#ensemble; wrapped_responses_reference.json#ensemble
- Time: 22 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| method | "mean", or "median", which one bad member moves less; it needs 3 members to differ from the mean, and takes no weights | | "mean" |
| weights | A fixed weight for each member; they are divided by their sum. Not together with cvWeighting | | null: all the same |
| cvWeighting | Weighs each member by its error in a cross-validation inside the training samples: half the squared error, twice the weight. Of several responses the one with the largest numbers decides | | false |
| numWeightFolds (only with cvWeighting: true) | Folds of that cross-validation | folds | 3 |
| seed (only with cvWeighting: true) | Start of the random folds | | 2300 |
| groups (only with cvWeighting: true) | Keeps whole batches in one of those folds: true for the batches of the data, or the name of another column of the samples. Every training set must then hold at least 2 | | true when a batch holds several scans |

<!-- expect: raw: RMSECV \d+\.\d{4} -->
<!-- expect: derivative: RMSECV \d+\.\d{4} -->
<!-- expect: mean: RMSECV \d+\.\d{4} -->
<!-- expect: median: RMSECV \d+\.\d{4} -->
<!-- expect: (weighted: RMSECV \d+\.\d{4}; weights with all samples: raw \d\.\d\d, |too few samples in a training set) -->
```js
// Three PLS models that differ only in the preprocessing: each alone, and combined.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const model = pw.pls({ components: Math.max(1, Math.min(4, cal.cols - 1, Math.floor((cal.rows - largest) / 2) - 1)) }); // the weights are found on a part of a training set
const slope = pw.savgol({ window: 2 * Math.max(1, Math.round(cal.cols / 40)) + 1, polyOrder: 2, derivative: 1 }); // the window follows the number of channels
const members = { raw: pw.pipeline(model), SNV: pw.pipeline(pw.snv(), model), derivative: pw.pipeline(slope, model) };
const show = async (name, one) => print(`${name}: RMSECV ${(await pw.crossValidate(one, cal, folds)).rmse.toFixed(4)}`);
for (const [name, member] of Object.entries(members)) await show(name, member);
const all = Object.values(members);
await show("mean", pw.predictionEnsemble(all, { groups: whole }));
await show("median", pw.predictionEnsemble(all, { method: "median", groups: whole }));
const weigh = async (groups) => {
  const weighted = pw.predictionEnsemble(all, { cvWeighting: true, groups });
  const { rmse } = await pw.crossValidate(weighted, cal, folds);
  const { memberWeights } = await weighted.fit(cal);
  print(`weighted: RMSECV ${rmse.toFixed(4)}; weights with all samples: ${Object.keys(members).map((name, i) => `${name} ${memberWeights[i].toFixed(2)}`).join(", ")}`);
};
const alone = () => (print("too few whole batches in a training set to find weights: samples are drawn one by one"), weigh(false));
if (cal.rows - largest < 3) print("too few samples in a training set to find weights");
else await (whole ? weigh(true).catch(alone) : weigh(false));
```

## SPORT

- Title: SPORT
- Stage: model
- Purpose: Combines several preprocessings, one after another, in one PLS model.
- Use it when: Two preprocessings each show something the other hides, and you want to see what the second adds. PLS is fitted on the first view; each next view explains only what is left. contributions(dataset) of the fitted pipeline splits every prediction over the views.
- Not when: One preprocessing with as many components is as good: compare, as the example does. All numbers of components for all views are many tries, and the best of many is too good; settle on it by nested cross-validation or judge it on new samples. The order matters: what the views share goes to the first. For different instruments use MultiBlockRegressor.
- Also called: sequential preprocessing through orthogonalization, preprocessing fusion, boosting, so-pls, roger
- Needs: response
- Compare with: PLS, FeatureUnion, PredictionEnsemble, MultiBlockRegressor
- Evidence: regressors_patworks.json#sport[two correlated views match independent scalar regressions]; regressors_reference.json#sport
- Time: 9 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| views | A list with the steps of each view; [] is the spectra as they are. Any step will do that is not fitted yet; a selector learns from the training samples alone, in every fold | | [[pw.snv()], [a derivative]] |
| components | How many components each view gets, in the order of the views; 0 leaves a view out | components | [2, 2], then [3, 1] and [1, 3] |

<!-- expect: SNV alone: RMSECV \d+\.\d{4} with \d components?, \d+\.\d{4} at best of \d -->
<!-- expect: derivative alone: RMSECV \d+\.\d{4} with \d components?, \d+\.\d{4} at best of \d -->
<!-- expect: SNV \d \+ derivative \d: RMSECV \d+\.\d{4} -->
<!-- expect: predictions vary by \d+\.\d{4} \(SD\) through SNV and by \d+\.\d{4} through the derivative -->
```js
// SNV and a first derivative: each alone, and one after the other with as many components in all. All of these are tries, so the lowest error is a little too good.
const slope = pw.savgol({ window: 2 * Math.max(1, Math.round(cal.cols / 40)) + 1, polyOrder: 2, derivative: 1 }); // the window follows the number of channels
const views = [[pw.snv()], [slope]];
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const total = Math.min(4, most);
for (const [name, steps] of [["SNV", views[0]], ["derivative", views[1]]]) {
  const { rmsecv } = await pw.crossValidate(pw.pipeline(...steps, pw.pls({ components: most })), cal, folds);
  print(`${name} alone: RMSECV ${rmsecv[Math.min(total, rmsecv.length) - 1].toFixed(4)} with ${total} component${total > 1 ? "s" : ""}, ${Math.min(...rmsecv).toFixed(4)} at best of ${most}`);
}
for (let first = Math.min(1, total - 1); first <= Math.max(0, total - 1); first++) {
  const { rmse } = await pw.crossValidate(pw.pipeline(pw.sport({ views, components: [first, total - first] })), cal, folds);
  print(`SNV ${first} + derivative ${total - first}: RMSECV ${rmse.toFixed(4)}`);
}
const fitted = await pw.pipeline(pw.sport({ views, components: [Math.ceil(total / 2), Math.floor(total / 2)] })).fit(cal);
const { values } = await fitted.contributions(cal); // row by row, one value for each view
const spread = (view) => Math.sqrt(cal.ids.reduce((sum, _, i) => sum + values[2 * i + view] ** 2, 0) / (cal.rows - 1)).toFixed(4); // their mean is 0 in the calibration
print(`predictions vary by ${spread(0)} (SD) through SNV and by ${spread(1)} through the derivative`);
```

## Leverage

- Title: Leverage
- Stage: model
- Purpose: How much a sample can pull the model.
- Use it when: You want to know which samples lie at the edge of the calibration, and whether a new one lies outside it: a leverage above all calibration samples is extrapolation. The leverages of the calibration add up to the number of components plus one; 2 to 3 times their mean is a common line for a second look.
- Not when: You look for errors. A high leverage is no fault: the samples with the lowest and highest content have it, and the model needs them. Never leave a sample out for it alone. It knows neither the reference value (see the studentized residual) nor a band the model does not use (see Q).
- Also called: hat, hat value, influence, extreme sample, extrapolation, edge of the range
- Needs: response
- On the page: diagnostics-panel
- Script name: FittedPipeline.regressionInfluence
- Compare with: HotellingT2, StudentizedResiduals, CooksDistance, QResiduals
- Evidence: outliers_reference.json#cases[pls_leverage]; diagnostics_independent.json#cases[pls4_snv]

## CooksDistance

- Title: Cook's distance
- Stage: model
- Purpose: How much the model changes when a sample is left out.
- Use it when: You want to know on which samples the model rests. It joins the pull of a sample with its residual: both must be there to give a high value. A model of several responses has one for each. Look first at the sample far above the others, and at its spectrum, reference value and laboratory record.
- Not when: You want a test. The line at 4/N is a habit, and a few good samples lie above it in most calibrations. A high value is a reason to look, not to leave out; leave out only what has a cause you can name. Several wrong samples can hide each other. The value on the page keeps the components as they are; regressionInfluence with method "refit" builds them again without each sample.
- Also called: influence, influential, outlier, cook, d, leave one out
- Needs: response
- On the page: diagnostics-panel
- Compare with: Leverage, StudentizedResiduals, regressionInfluence, mccvOutlierMap, distances+DistancesPlot
- Evidence: diagnostics_patworks.json#regressionInfluence[plsPathMatchesDeletedCalibrationScoreRegressions]; diagnostics_independent.json#cases[pls4_snv]; diagnostics_independent.json#cases[pls24_snv_response2]; check_responses.mjs[plsPipelineRefitsMatchIndependentManualPredictions] with several responses

## StudentizedResiduals

- Title: Studentized residuals
- Stage: model
- Purpose: Residuals corrected for the pull of each sample.
- Use it when: You look for wrong reference values. A sample that pulls the model gets a smaller residual than it deserves; divided by its expected spread, residuals of all samples can be compared. Beyond 2 deserves a look, beyond 3 a new laboratory value. With several responses each has its own, and they share one limit.
- Not when: You expect none beyond 2: about 1 good sample in 20 is. At the edge of the calibration a wrong reference can still hide, because the components turn towards it: look at the error in cross-validation too. A large residual may also come from the spectrum or from a curved relation. Do not leave out samples until none is beyond the line: there are always new ones.
- Also called: wrong reference, outlier, y residual, standardized residual, laboratory error, residual plot, standardized residuals
- Needs: response
- On the page: diagnostics-panel
- Compare with: Leverage, CooksDistance, HuberPLS, mccvOutlierMap
- Evidence: diagnostics_patworks.json#studentizedResiduals[studentizedMatchesOrdinaryLeastSquaresWithIntercept]; diagnostics_independent.json#cases[pls4_snv]; diagnostics_independent.json#cases[pls24_snv_response2]; check_responses.mjs[studentizedMultipleResponsesFlattenSampleFirst] with several responses

## regressionInfluence

- Title: Influence table
- Stage: model
- Purpose: Leverage, residual and Cook's distance of every sample.
- Use it when: You want the three numbers side by side, for a report or to sort. High leverage with a small residual: a sample at the edge that fits, and helps. Low leverage with a large residual: the reference value is suspect, and the model hardly suffers. Both high: this sample shapes the model; check it first. With several responses there is a table for each, and the leverage is the same in all.
- Not when: You judge new samples: the table is about the calibration. For those use T², Q and the prediction interval. With as many components as samples nearly everything fits, and the residuals say nothing.
- Also called: influence plot, outlier, williams plot, leverage, cook, table
- Needs: response
- On the page: diagnostics-panel
- Compare with: Leverage, CooksDistance, StudentizedResiduals, sampleDiagnostics, RegressionInfluencePlot
- Evidence: diagnostics_patworks.json#regressionInfluence[ordinaryLeastSquaresMatchesActualDeletedCaseRefits]; diagnostics_independent.json#cases[mlr_snv]; check_responses.mjs[plsPathMatchesDeletedCalibrationScoreRegressions] with several responses

## sampleDiagnostics

- Title: Which samples need a look?
- Stage: model
- Purpose: One table of every outlier measure, with a word for each sample.
- Use it when: You have a first model and want a short list of samples to look at. "Good leverage": at the edge, but it fits. "Spectral residual": something in the spectrum the model does not know. "Influential assay suspect": the reference value does not fit and the sample moves the model. Of a model of several responses it is about one of them: say which with response.
- Not when: You want a verdict: the word follows from fixed limits, with nothing known about the sample. At 95 % limits about 1 good sample in 20 lies beyond each of them. Change nothing before you have found a cause. After a sample is left out all limits move and others come up; stop after the first round unless you find causes. The words depend on the number of components.
- Also called: outlier, triage, suspicious sample, good leverage, bad leverage, archetype
- Needs: response
- On the page: diagnostics-panel
- Compare with: regressionInfluence, HotellingT2, QResiduals, mccvOutlierMap, OutlierTriagePlot
- Evidence: diagnostics_patworks.json#sampleDiagnostics[matchesIndependentReference]; diagnostics_independent.json#cases[pls24_snv_response2]; check_responses.mjs[missingTestReferenceGivesNaN] with several responses

## modelContributions

- Title: Which wavelengths caused the alarm?
- Stage: model
- Purpose: Splits T2 and Q of a sample over the wavelengths.
- Use it when: A sample has a high T² or Q and you want to know where in the spectrum. A high Q in one narrow place points to a new band or a spike; spread over the whole spectrum, to a baseline, scatter or noise. Compare with the usual share at each wavelength in the calibration, as the example does: noisy regions always have a large one. A model of several responses, and a plsda(), has one T² and Q for all of them.
- Not when: You take the largest wavelength for the cause. The model fits what it can of a new band with its own loadings, so part of the band shows up elsewhere, or in T² instead of Q. A derivative turns one band into several. T² can be split in more than one way; this is one of them. A sample below both limits has nothing to explain; that is no proof that nothing foreign is there.
- Also called: contribution plot, why, outlier, fault diagnosis, alarm, q residual, t2, contributions
- Needs: response
- Model: pls, pcr
- Compare with: QResiduals, HotellingT2, sampleDiagnostics, InfluenceExplorer
- Evidence: validation_reference.json#contributions; validation_reference.json#contributions.pcr; responses_reference.json#cases[scaled]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| convention | Only "native": squares that add up to Q and T² of the sample | | "native" | leave out |

<!-- expect: a foreign band is put at [\d.]+ -->
<!-- expect: a band of 1 % of the height of the spectrum: T² \d+\.\d\d \(limit \d+\.\d\d\)(, Q \S+ \(limit \S+\))?: (no alarm, nothing to explain|.* above the limit) -->
<!-- expect: its largest share of T² is at \S+|\d+ % of Q lies within the band, its largest share at \S+ -->
```js
// A foreign band grows on one of your calibration spectra until a limit is passed. Does its place come out?
// Change odd to the spectrum that raised your alarm, and the lines that make the band can go.
const fitted = await template.fit(cal);
const own = await fitted.modelContributions(cal);
const { rows, limits } = await fitted.diagnostics(cal); // 95 % limits. That of Q is taken from the calibration spectra: new ones, also ordinary ones, pass it more often than 1 time in 20
const inside = rows.map((_, i) => i).filter((i) => rows[i].t2 < limits.t2).sort((a, b) => rows[a].q - rows[b].q);
const sample = inside[Math.floor(inside.length / 2)]; // an ordinary spectrum: half of them have a lower Q
const row = cal.X.subarray(sample * cal.cols, (sample + 1) * cal.cols);
const height = Math.max(...row) - Math.min(...row);
const centre = cal.axis[Math.floor(cal.cols / 3)];
const width = Math.abs(cal.axis.at(-1) - cal.axis[0]) / 60;
const band = row.map((_, j) => height * Math.exp(-(((cal.axis[j] - centre) / width) ** 2) / 2));
const hasQ = Number.isFinite(limits.q);
print(`a foreign band is put at ${+centre.toFixed(1)}${hasQ ? "" : ". Q is 0: the model has as many components as the spectra have directions, and nothing is left to split"}`);
let [found, odd, alarm] = [null, null, []];
for (const share of [1, 2, 5, 10, 20, 50, 100]) {
  odd = new pw.Dataset({ ...cal.take([sample]), X: row.map((v, j) => v + (share / 100) * band[j]) });
  const [{ t2, q }] = (await fitted.diagnostics(odd)).rows;
  alarm = [t2 > limits.t2 && "T²", hasQ && q > limits.q && "Q"].filter(Boolean);
  const values = `T² ${t2.toFixed(2)} (limit ${limits.t2.toFixed(2)})${hasQ ? `, Q ${q.toPrecision(3)} (limit ${limits.q.toPrecision(3)})` : ""}`;
  print(`a band of ${share} % of the height of the spectrum: ${values}: ${alarm.length ? `${alarm.join(" and ")} above the limit` : "no alarm, nothing to explain"}`);
  found = await fitted.modelContributions(odd);
  if (alarm.length) break;
}
const [q, t2] = [found.qContributions[0], found.t2Contributions[0]].map((part) => Array.from(part));
const at = (part) => +found.axis[part.indexOf(Math.max(...part))].toFixed(1);
if (alarm.includes("T²")) print(`its largest share of T² is at ${at(t2)}`);
if (alarm.includes("Q")) {
  const usual = q.map((_, j) => own.qContributions.reduce((sum, part) => sum + part[j], 0) / cal.rows); // of the calibration spectra
  const near = q.reduce((sum, v, j) => sum + (Math.abs(found.axis[j] - centre) <= 2 * width ? v : 0), 0);
  print(`${((100 * near) / found.qResiduals[0]).toFixed(0)} % of Q lies within the band, its largest share at ${at(q)}`);
  print(`compared with the usual share at each wavelength, the largest is at ${at(q.map((v, j) => v / (usual[j] || Infinity)))}`);
  plot.line({ x: Array.from(found.axis), ys: [q, usual], names: ["share of Q", "mean of the calibration"], xLabel: cal.axisUnit || "axis", title: "Where Q comes from" });
}
```

## plsInnerRelations

- Title: Inner relation: T against U
- Stage: model
- Purpose: Shows whether each component is linear in the response.
- Use it when: You wonder whether PLS is the right model. For each component it gives the score t of the spectra and u, what is left of the response. A straight cloud is right; a bend that is clear in one of the first components says that a curved model, a transformed response or a narrower range may help. A point by itself is a sample to look at. With several responses u joins what is left of all.
- Not when: You want proof of a good model. In the calibration the slope is 1 by construction, and late components can look tight because they follow noise; only cross-validation says how well it predicts. With few samples a bend comes by chance: see the share the example prints. It can also come from two groups of samples. PLS can use further components to follow a slight curve, so a bend is a reason to try, not to change.
- Also called: t u scores, nonlinearity, curvature, linearity, inner relation, scores plot
- Needs: response
- Model: pls
- Compare with: PLS, LocallyWeightedPLS, KernelPLS, innerRelation+InnerRelationsPlot
- Evidence: validation_patworks.json#innerRelations; validation_reference.json#contributions.inner; responses_reference.json#cases[scaled]; check_responses.mjs[defaultScoresUseEarlierResponseResiduals] with several responses

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | Which components to return, such as [1, 3]; left out, all of them | components | none | leave out |
| yScoreMode | How u is made. "deflated": what earlier components left of the response, slope 1 in the calibration. "unit-direction": the same in units of the response. "direct-scores": that, against t of unit length. "projection": the response itself in other units, nothing taken off | | "deflated" | "deflated" |

<!-- expect: component 1: r -?\d+\.\d{2}, a curve explains \d+ % of the rest; -->
<!-- expect: by chance a curve explains (about \d+ % of the rest, with \d+ (samples|batches)|an unknown share: fewer than 3 batches) -->
```js
// The template's PLS model on your references and on references bent on purpose: is u against t straight?
const [low, high] = [Math.min(...cal.y), Math.max(...cal.y)];
const bent = new pw.Dataset({ ...cal, y: cal.y.map((v) => low + (v - low) ** 2 / (high - low || 1)) });
const centred = (list) => list.map((v) => v - list.reduce((sum, w) => sum + w, 0) / list.length);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const without = (a, b) => a.map((v, i) => v - (dot(a, b) / dot(b, b)) * b[i]);
const relations = [];
for (const rows of [cal, bent]) relations.push(await (await template.fit(rows)).plsInnerRelations(rows));
const straightness = ({ xScores, yScores }, k) => {
  const [t, u] = [xScores, yScores].map((scores) => centred(scores.map((row) => row[k])));
  const [rest, square] = [without(u, t), without(centred(t.map((v) => v * v)), t)]; // what a line leaves of u, and what is new in t²
  const share = (100 * dot(rest, square) ** 2) / (dot(square, square) * dot(rest, rest));
  return `r ${(dot(t, u) / Math.sqrt(dot(t, t) * dot(u, u))).toFixed(2)}, a curve explains ${share.toFixed(0)} % of the rest`;
};
relations[0].components.forEach((component, k) => print(`component ${component}: ${straightness(relations[0], k)}; references bent on purpose: ${straightness(relations[1], k)}`));
const count = new Set(whole ? cal.groups : cal.ids).size; // the scans of a batch that is kept whole count as one
print(`by chance a curve explains ${count < 3 ? "an unknown share: fewer than 3 batches" : `about ${(100 / (count - 2)).toFixed(0)} % of the rest, with ${count} ${whole ? "batches" : "samples"}`}`);
const [t, u] = [relations[0].xScores, relations[0].yScores].map((scores) => scores.map((row) => row[0]));
plot.scatter({ x: t, y: u, xLabel: "t, component 1", yLabel: "u, component 1", title: "Inner relation" });
```

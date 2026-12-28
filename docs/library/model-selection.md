# Splits, searches and screens

## crossValidate

- Title: Cross-validation
- Stage: compare
- Purpose: Predicts every calibration sample by a model that has not seen it.
- Use it when: You compare models or choose the number of components. All that learns, such as MSC, scaling or a selector of wavelengths, learns again in every fold. Divide the samples as the model will be used: whole batches out, if new batches will come. Otherwise venetian blinds spread every fold over the whole set, contiguous blocks keep neighbours in time together, and one at a time suits very few samples. Of several responses, rmsecvPerResponse judges each. splits takes folds that repeat, of classes too; groups refuses folds that cut a batch.
- Not when: Scans of one sample or batch lie in different folds: the model has then seen what it predicts, and the error is far too low. Keep batches whole. You chose the lowest of many errors: it is too good, because the same samples chose it. Nested validation, or test samples that chose nothing, give an honest one. Wavelengths chosen beforehand with all samples spoil it in the same way. A new instrument or season needs samples of its own.
- Also called: cv, rmsecv, rmsep, validation, venetian blinds, leave one out, folds, k-fold, leave batch out, leave group out, number of components, how many components, latent variables, rmsecv of each response
- Needs: something to predict
- On the page: cv-method
- Compare with: makeSplits, nestedValidate, permutationTest
- Evidence: cv_patworks.json#cases[the default score is the pooled RMSECV]; beer_reference.json#cases[SNV, 1100-1328 nm]; searches_reference.json#designs.repeats.classifiers

## makeSplits

- Title: Make folds
- Stage: splits
- Purpose: Builds folds by group, class, time or at random; for time a column of the samples can give the order.
- Use it when: The folds must follow the samples. The page keeps your batches whole; a script can also spread the classes evenly ("stratified"), or let the past predict the future ("time", or "group-time" for whole batches). Any column of the samples can give the groups by its name. For time, orderBy names the column that gives the order. Numbers and times need no more; text needs orderAs: "number", "time" or "label".
- Not when: The samples are independent and in no order: the folds of the page will do. With few batches the error depends on which batch is out, and other folds of the same batches do not help; only more batches do. Lots called 1.9 and 1.10 are read as numbers, so 1.10 comes first: give orderAs "label". "time" without orderBy takes the rows as they stand.
- Also called: cross validation design, group, batch, stratified, holdout, time series, venetian, chronological order, lot, k-fold, leave batch out, leave one batch out, leave one out, leave group out, train test split, training set, validation set, test set
- Needs: nothing
- On the page: batch-controls
- Compare with: crossValidate, selectSamples
- Evidence: modelsel_patworks.json#designs[forward time windows with a gap]; modelsel_patworks.json#splitChecks[unequal groups stay together]

## plsPathSearch

- Title: Compare preprocessings over components
- Stage: compare
- Purpose: Scores several recipes at every component count on the same folds.
- Use it when: You hesitate between a few preprocessings. Take a few with a physical reason, and one without any: SNV or MSC for scatter, a derivative for a baseline or bands that overlap. All meet the same folds. Look at the whole curve: where two are nearly as good, take the simpler, and the fewest components at which the curve is flat. Several responses count by their mean. The van der Voet rule on the page takes few; in a script scoreTolerance does, in reference units, and splits takes folds that repeat.
- Not when: You need the error of new samples. The lowest of many RMSECV is too good, since the same samples chose it; nested validation judges the whole search. The best stands at the largest number of components: let the search go further first. Other settings, such as a window, vary too: grid search. A recipe holds wavelengths chosen with all samples: choose them again in every fold.
- Also called: which preprocessing, best, grid search, optimise, optimize, how many components, number of components, number of factors, latent variables, lv
- Needs: response
- On the page: check-grid
- Compare with: gridSearch, screenPLS, nestedValidate, plsdaPathSearch
- Evidence: modelsel_patworks.json#cases[ScoreTolerance on ties]; modelsel_patworks.json#cases[a Pipeline of steps is one option]; searches_reference.json#designs.repeats

## selectSamples

- Title: Kennard-Stone and DUPLEX
- Stage: splits
- Purpose: Chooses samples that cover the spectra evenly.
- Use it when: You divide one set into calibration and test, or choose from many spectra the samples that go to the laboratory. Kennard-Stone takes the two spectra farthest apart, then always the one farthest from all chosen, so the calibration reaches the edges. DUPLEX chooses for calibration and test in turn, so both reach them. Neither needs reference values; { on: "y" } covers those instead. Preprocess first: what varies most decides who is far. Keep the scans of a sample or batch together.
- Not when: You want to know the error of new samples from a Kennard-Stone division. The calibration took the extremes, so the test samples lie inside and are easy: with 26 of the 40 beer samples and 3 components after SNV, RMSEP is 0.38, at random 1.2 on average. DUPLEX is fairer; samples measured later, or a whole new batch, are best. Odd spectra are far from all others and are chosen first, so look for outliers before.
- Also called: sample selection, calibration test split, design, representative, train test split, training set, validation set, test set, hold-out, representative samples, sample size, ks
- Needs: nothing
- On the page: split-card
- Compare with: makeSplits, selectAssayBatch, nextReferenceSample
- Evidence: sample_selection_reference.json#datasets; responses_reference.json#steps.samples

## gridSearch

- Title: Grid search
- Stage: compare
- Purpose: Scores every combination of settings by cross-validation.
- Use it when: Several settings depend on each other, such as the window of a derivative and the number of components, and you can name a few values of each. All are judged on the same folds, and the best is fitted on all samples. If the best value ends its list, lengthen it. The page compares ten fixed recipes; your own values need a script. With few samples, give splits that repeat the folds (makeSplits); for a drifting process, time windows. Several responses count by their mean, classifiers by right classes.
- Not when: You need the error of new samples: the lowest of many is too good, and the more combinations, the more so. Nested validation judges the search as a whole. Only the number of components varies: comparing over components does all of them in one fit, and so does the search for PLS-DA. There are more than 1000 combinations: it refuses; draw random settings instead. One class is rare: compare by the balanced accuracy or MCC, as the accuracy hardly counts it.
- Also called: optimise, optimize, tune, hyperparameter, settings, best window, missing reference values
- Needs: something to predict
- On the page: check-grid
- Compare with: plsPathSearch, randomSearch, parameterGrid, nestedValidate
- Evidence: workflows_reference.json#gridSearch[snvSavgolPls]; workflows_patworks.json#gridSearch.cases; searches_reference.json#designs.repeats; searches_patworks.json#repeatedRows; searches_reference.json#designs.repeats.classifierGrids

## nextReferenceSample

- Title: Which sample to analyse next
- Stage: splits
- Purpose: Ranks unmeasured samples by what their reference would add.
- Use it when: Spectra are cheap and reference values dear, and you can have one sample analysed, fit the model again and then choose the next. It takes the sample whose spectrum and predicted value are both far from every calibration sample. Give it the scores of the PLS model in place of the spectra: then only what the model uses counts as distance.
- Not when: You have no reference values yet: begin with Kennard-Stone. The laboratory takes several samples at once: choose a batch, because the second of this list often resembles the first. The set must show the error of new samples: samples chosen as extremes do not. An odd spectrum looks useful too, so look at Q and T² first. On a good range a few samples suffice, and random ones do as well: so on beer at 1100 to 1328 nm.
- Also called: active learning, greedy sampling, igs, assay, lab, next reference
- Needs: response, new spectra
- Compare with: selectAssayBatch, selectSamples
- Evidence: selection_workflows_patworks.json#nextReferenceSample[reproducesPairedDistanceProducts]; selection_workflows_reference.json#nextReferenceSample
- Time: 8 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | "igs" multiplies the distance in the spectra by that in the predicted value; "gsx" takes the spectra alone, "gsy" the predicted value alone | | "igs" | "igs"; "gsx" while the model predicts badly |
| calibrationGroups | Which rows of the calibration are scans of one sample: a name for each row, or the name of a column of the samples. The scans are averaged and must have one reference value. Give it together with poolGroups | | none | leave out with one scan of each sample |
| poolGroups | The same for the samples to choose from; all scans of the chosen one are returned | | none | leave out with one scan of each sample |

<!-- expect: \d+ with a reference: RMSEP \d+\.\d{4}; \d+ more at random \d+\.\d{4}, chosen one by one \d+\.\d{4}|too few samples to try it out -->
<!-- expect: of the \d+ new samples? analyse \S.* first -->
```js
// Which of the new samples goes to the laboratory?
// Change the preprocessing to your own.
const steps = [pw.snv()];
const samples = pw.preprocess(whole ? cal.average({ by: cal.groupName }) : cal, steps); // a batch kept whole counts as one sample: its mean
const start = Math.min(6, Math.floor(samples.rows / 4));
const components = Math.max(1, Math.min(3, samples.cols - 1, start - 2)); // fixed beforehand
const pls = pw.pipeline(pw.pls({ components }));
const scores = async (model, part) => {
  const { scores: values, columns: cols } = await model.transform(part);
  return { values, cols };
};
const next = async (known, others) => {
  const model = await pls.fit(known);
  return pw.nextReferenceSample(await scores(model, known), known.y, await scores(model, others), await model.predict(others));
};
const others = pw.preprocess(whole ? fresh.average({ by: fresh.groupName }) : fresh, steps);
print(`of the ${others.rows} new sample${others.rows > 1 ? "s" : ""} analyse ${others.ids[(await next(samples, others)).rows[0]]} first`);
// From here on only a trial on your calibration, which you can leave out: a few samples have a reference, others get one.
// A third is kept aside to judge and chooses nothing. Means of 12 random divisions.
let state = 1;
const shuffled = (list) => list.map((v) => [(state = (state * 48271) % 2147483647), v]).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
const more = Math.min(8, Math.floor(samples.rows / 5));
if (samples.rows < 12) print("too few samples to try it out");
else {
  const sums = [0, 0, 0];
  for (let k = 0; k < 12; k++) {
    const order = shuffled(samples.ids.map((_, i) => i));
    const aside = samples.take(order.splice(0, Math.floor(samples.rows / 3)));
    const known = order.splice(0, start);
    const error = async (rows) => (await pw.evaluate(aside, await (await pls.fit(samples.take(rows))).predict(aside))).rmse / 12;
    sums[0] += await error(known);
    for (let draw = 0; draw < 5; draw++) sums[1] += (await error(known.concat(shuffled(order).slice(0, more)))) / 5;
    const [have, left] = [known.slice(), order.slice()];
    for (let step = 0; step < more; step++) have.push(...left.splice((await next(samples.take(have), samples.take(left))).rows[0], 1));
    sums[2] += await error(have);
  }
  const [none, random, chosen] = sums.map((v) => v.toFixed(4));
  print(`${start} with a reference: RMSEP ${none}; ${more} more at random ${random}, chosen one by one ${chosen} (${components} component${components > 1 ? "s" : ""})`);
}
```

## parameterGrid

- Title: List of settings
- Stage: compare
- Purpose: Writes out every combination of settings for a search.
- Use it when: You prepare a grid search or a random search and want to see and thin the list first. It gives an ordinary list, one entry for each combination: filter out what makes no sense, count what is left, or add entries of your own. A single value in place of a list stays fixed. Space values that act by factors that way: 1e3, 1e5, 1e7 for the lambda of a smoother.
- Not when: The number runs away: four settings of five values are 625 combinations, each cross-validated, and above 1000 the list is refused. More tries also make the lowest error look better than it is. If you cannot tell which values matter, draw them with random settings. A value that is itself a list needs brackets of its own, [[1100, 1300]], or its numbers are tried one by one.
- Also called: combinations, settings, grid, hyperparameter
- Needs: response
- Compare with: gridSearch, randomSearch, sampleParameters, stepGrid
- Evidence: workflows_reference.json#parameterGrid; workflows_patworks.json#gridSearch.parameterGrid
- Time: 6 s

<!-- expect: \d+ combinations, \d+ after the filter; the first: \{"window":\d+,"derivative":0,"components":1\} -->
<!-- expect: SNV and PLS alone: RMSECV \d+\.\d{4} with \d components?; the best of the \d+: \d+\.\d{4} with \{ -->
```js
// Every combination of three settings of SNV, Savitzky-Golay and PLS, thinned, then judged on the same folds.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const windows = [...new Set([0.02, 0.05, 0.1].map((part) => 2 * Math.max(1, Math.round((part * cal.cols) / 2)) + 1))]; // odd numbers of points, as parts of the axis
const every = pw.parameterGrid({ window: windows, derivative: [0, 1, 2], components: Array.from({ length: most }, (_, k) => k + 1) });
const settings = every.filter(({ window, derivative }) => derivative < 2 || window > windows[0]); // no second derivative with the narrowest window: too much noise
print(`${every.length} combinations, ${settings.length} after the filter; the first: ${JSON.stringify(settings[0])}`);
const model = ({ window, derivative, components }) => pw.pipeline(pw.snv(), pw.savgol({ window, polyOrder: 2, derivative }), pw.pls({ components }));
const plain = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: most })), cal, folds);
const { bestScore, bestParameters } = await pw.gridSearch(model, settings, cal, folds);
const alone = `${Math.min(...plain.rmsecv).toFixed(4)} with ${plain.bestComponents} component${plain.bestComponents > 1 ? "s" : ""}`;
print(`SNV and PLS alone: RMSECV ${alone}; the best of the ${settings.length}: ${bestScore.toFixed(4)} with ${JSON.stringify(bestParameters)}`);
const atEnd = [windows.length > 1 && (bestParameters.window === windows.at(-1) || (bestParameters.window === windows[0] && windows[0] > 3)) && "window", most === 6 && bestParameters.components === most && "number of components"].filter(Boolean);
if (atEnd.length) print(`Its ${atEnd.join(" and its ")} stand${atEnd.length > 1 ? "" : "s"} at an end of the list: make the list longer before you trust the winner.`);
print("Each is the lowest of its tries, so a little too good, the more tries the more.");
```

## plsdaPathSearch

- Title: Compare PLS-DA recipes
- Stage: compare
- Purpose: Scores several recipes for classes at every component count on the same folds.
- Use it when: The samples belong to classes and you hesitate between a few preprocessings. Each is judged with every number of components on the same folds, by balanced accuracy: the share found right in each class, averaged, so a large class cannot hide a small one. Compare the best with the share that chance gives, 0.5 with two classes, 0.33 with three, and with the recipe without preprocessing.
- Not when: You need the rate for new samples: the best of many tries is too good. With the classes of the beer spectra dealt out at random the best of 30 tries still reached 0.40 on average, where chance gives 0.33. Judge the whole search on samples it did not see, as the example does. A class has fewer samples than there are folds: some folds cannot show it. The classes are cut from a number: predict the number.
- Also called: which preprocessing, classification, search, balanced accuracy
- Needs: classes
- Compare with: PLSDA, screenPLSDA, plsPathSearch, classificationReport
- Evidence: plsda_patworks.json#plsda.pathSearch; modelsel_patworks.json#cases[plsdaPathSearch over partial repeated splits]
- Time: 11 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | How the folds are made, as for cross-validation: "venetian", "contiguous", "kfold" at random, "loo", or "groups", whole batches | | "venetian" | the folds on screen |
| folds | How many | folds | 5 | 5 to 10 |
| blockSize | Rows that stay together in venetian blinds | rows | 1 | 1 |
| foldIds | The fold of each row, in place of method | | none | from makeSplits, as "stratified" |
| splits | A whole design of makeSplits, also one that repeats | | none | leave out |
| seed (only with method: "kfold") | Start of the random folds | | 0 | leave out |
| groups | Refuses folds that split a batch: true for the batches of the data, or the name of another column of the samples | | none | true, when batches are kept whole |
| scoring | "balancedAccuracy", "accuracy", "mcc", or a function of yours, which needs direction | | "balancedAccuracy" | "balancedAccuracy" |
| scoreTolerance | Takes the fewest components whose score lies within this difference of the best | share | none | 0.02 |
| direction | Whether a high or a low score is good | | "auto" | leave out |
| aggregation | "auto" gives one score over all samples left out; "mean-fold" the mean of the scores of the folds, which shake when a fold holds few of a class | | "auto" | "auto" |
| weights | A weight for each row, used in the score only | | none | leave out |
| modelOptions | Options of the PLS-DA model: { scale: true } divides each wavelength by its SD; { algorithm: 2 } is faster with many more samples than wavelengths and gives the same | | none | leave out |
| errorAction | A combination that fails: "record" goes on and notes it, "error" stops | | "record" | "record" |
| refit | Fits the best recipe on all samples: bestEstimator | | true | true |

<!-- expect: \d+ spectra; the largest class for all of them: \d+ right -->
<!-- expect: no preprocessing: balanced accuracy \d\.\d\d at best, with \d components? -->
<!-- expect: on the (folds on screen|\d+ folds on screen, joined to 5): balanced accuracy \d\.\d\d at best without preprocessing, \d\.\d\d for the best of the tries|the search as a whole could not be judged: \S -->
<!-- expect: the search as a whole, on samples it did not see: \d+ right, balanced accuracy \d\.\d\d|the search as a whole could not be judged: \S -->
```js
// PLS-DA after five preprocessings, each with 1 to 6 components, on the same folds; then the whole search on samples it did not see.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 1 })), cal, folds);
const outer = foldIds.map((fold) => fold % 5); // the folds on screen, joined to at most 5: the search as a whole is judged on these, or it takes very long
const largest = Math.max(...outer.map((fold) => outer.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const components = Array.from({ length: most }, (_, k) => k + 1);
// Change the next lines to your own recipes.
const slope = (derivative) => pw.savgol({ window: 2 * Math.max(1, Math.round(cal.cols / 40)) + 1, polyOrder: 2, derivative }); // the window follows the number of channels
const recipes = { "no preprocessing": [], SNV: [pw.snv()], "first derivative": [slope(1)], "second derivative": [slope(2)], "first derivative, SNV": [slope(1), pw.snv()] };
// From here on nothing needs a change.
const search = (rows, split) => pw.plsdaPathSearch(Object.values(recipes), components, rows, { ...split, ...(whole && { groups: true }) });
const right = (labels) => labels.filter((label, i) => label === cal.classes[i]).length;
const common = Math.max(...cal.classes.map((name) => cal.classes.filter((other) => other === name).length));
print(`${cal.rows} spectra; the largest class for all of them: ${common} right`);
const lackingIn = (ids) => [...new Set(cal.classes)].filter((name) => new Set(ids.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
const lacking = lackingIn(foldIds);
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
const { results, bestPredictions, bestIndex } = await search(cal, folds);
Object.keys(recipes).forEach((name, k) => {
  const [best] = results.filter(({ candidate, status }) => candidate === k && status === "passed").sort((a, b) => b.selectionScore - a.selectionScore || a.components - b.components);
  if (!best) print(`${name}: no model could be fitted in every fold`);
  else print(`${name}: balanced accuracy ${best.selectionScore.toFixed(2)} at best, with ${best.components} component${best.components > 1 ? "s" : ""}`);
});
print(`the best of these ${results.length} tries: ${right(bestPredictions.labels)} right, and the same samples chose it`);
// Each fold in turn is left out of the search, which divides the others again.
const count = new Set(foldIds).size;
const where = count > 5 ? `on the ${count} folds on screen, joined to 5` : "on the folds on screen";
const five = (batches) => ({ foldIds: batches.map((name) => [...new Set(batches)].indexOf(name) % 5) }); // whole batches in at most 5 folds: one of many at a time takes very long
const labels = [];
const outside = async (fold) => {
  const [train, test] = [false, true].map((out) => cal.ids.map((_, i) => i).filter((i) => (outer[i] === fold) === out));
  const { bestEstimator } = await search(cal.take(train), whole ? five(cal.take(train).groups) : { method: "venetian", folds: Math.min(4, train.length) });
  (await bestEstimator.predict(cal.take(test))).labels.forEach((label, k) => (labels[test[k]] = label));
};
try {
  const again = count > 5 ? (await search(cal, { foldIds: outer })).results : results;
  const plain = Math.max(...again.filter(({ candidate, status }) => candidate === 0 && status === "passed").map(({ selectionScore }) => selectionScore));
  for (const fold of new Set(outer)) await outside(fold);
  const unknown = lackingIn(outer).filter((name) => !lacking.includes(name));
  if (unknown.length) print(`${unknown.join(", ")}: once the folds are joined, all spectra of such a class lie in one, and none of them can be right`);
  print(`${where}: balanced accuracy ${plain.toFixed(2)} at best without preprocessing, ${again[bestIndex].selectionScore.toFixed(2)} for the best of the tries`);
  print(`the search as a whole, on samples it did not see: ${right(labels)} right, balanced accuracy ${pw.classificationScore(cal.classes, labels, { metric: "balancedAccuracy" }).value.toFixed(2)}`);
} catch (error) {
  print(`the search as a whole could not be judged: ${error.message}`);
}
```

## randomSearch

- Title: Random search
- Stage: compare
- Purpose: Tries a random part of the combinations of settings.
- Use it when: There are more combinations than you can wait for, and you cannot tell which settings matter. Of 20 drawn, one or more belong to the best tenth of the list in about nine of ten cases, however long the list is. Give it the list of all combinations; none is drawn twice. A study with classes alone will do for a classifier. The list of settings stops at 1000: beyond that, draw random settings from ranges. The same seed draws the same ones.
- Not when: All combinations can be tried: grid search. Its luck is not a finding: another seed gives another winner, and trying seeds until the error is low is one more search on the same samples. The lowest error is too good here as well; nested validation repeats the whole search in every fold. A list with only poor values stays poor: look at where the best ones lie, and list more values there.
- Also called: optimise, optimize, tune, hyperparameter, random, settings
- Needs: response
- Compare with: gridSearch, parameterGrid, sampleParameters, nestedValidate
- Evidence: selection_workflows_patworks.json#randomSearch[finiteRandomSearchIsReproducible]; selection_workflows_reference.json#draws.randomSearch

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numCandidates | How many combinations are drawn; all of a list shorter than 10 | combinations | 10 | 20 |
| seed | Start of the draw of the combinations | | 2300 | leave out |
| splitSeed (only with method: "kfold") | Start of the random folds | | 0 | leave out |
| method | How the folds are made, as for cross-validation: "venetian", "contiguous", "kfold" at random, "loo", or "groups", whole batches | | "venetian" | the folds on screen |
| folds | How many | folds | 5 | 5 to 10 |
| blockSize | Rows that stay together in venetian blinds | rows | 1 | 1 |
| foldIds | The fold of each row, in place of method | | none | from makeSplits |
| splits | Any design of makeSplits, instead of method: repeats, hold-outs or time windows. A sample left out more than once counts each time | | none | leave out |
| groups | Refuses folds that split a batch: true for the batches of the data, or the name of another column of the samples | | none | true, when batches are kept whole |
| scoring | What is compared: "auto" is the RMSE, of classifiers the share of right classes; the name of another measure, such as "mae", "r2" or "mcc"; or a function of yours, which needs direction | | "auto" | "auto" |
| direction | Whether a high or a low score is good | | "auto" | leave out |
| aggregation | "auto" and "pooled" give one error over all samples left out; "mean-fold" the mean of the errors of the folds | | "auto" | "auto" |
| weights | A weight for each row, used in the score only | | none | leave out |
| sampleWeights | Another name for weights | | none | leave out |
| errorAction | A combination that fails: "record" goes on and notes it, "error" stops | | "record" | "record" |
| refit | Fits the best one on all samples: bestEstimator | | true | true |
| allowNonconvergedEM | Counts also a model whose gaps were filled by a calculation that stopped too early | | false | false |

<!-- expect: SNV and PLS alone: RMSECV \d+\.\d{4} at best -->
<!-- expect: \d+ of \d+ combinations, seed 2300: \d+\.\d{4} with \{ -->
<!-- expect: on the (folds on screen|\d+ folds on screen, joined to 5): SNV and PLS alone \d+\.\d{4} at best; the winner of seed 2300 \d+\.\d{4}; the search as a whole, on samples it did not see: \d+\.\d{4}|the search as a whole could not be judged: \S -->
```js
// A part of all combinations of scatter correction, Savitzky-Golay and PLS; then the whole search on samples it did not see.
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this fits many models
const spectra = pw.preprocess(cal, [pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), spectra, folds);
const outer = foldIds.map((fold) => fold % 5); // the folds on screen, joined to at most 5: the search as a whole is judged on these, or it takes very long
const largest = Math.max(...outer.map((fold) => outer.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, spectra.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
// Change the next lines to your own settings.
const windows = [...new Set([0.02, 0.05, 0.1, 0.2].map((part) => 2 * Math.max(1, Math.round((part * spectra.cols) / 2)) + 1))]; // odd numbers of points, as parts of the axis
const settings = pw.parameterGrid({ scatter: ["none", "SNV"], window: windows, derivative: [0, 1, 2], components: Array.from({ length: most }, (_, k) => k + 1) });
const model = ({ scatter, window, derivative, components }) => pw.pipeline(...(scatter === "SNV" ? [pw.snv()] : []), pw.savgol({ window, polyOrder: 2, derivative }), pw.pls({ components }));
// From here on nothing needs a change.
const numCandidates = Math.min(20, settings.length);
const foldsOf = ({ seed, ...split }) => (seed === undefined ? split : { ...split, splitSeed: seed }); // here seed is that of the draw, splitSeed that of the folds
const plain = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: most })), spectra, folds);
print(`SNV and PLS alone: RMSECV ${Math.min(...plain.rmsecv).toFixed(4)} at best`);
let winner = null; // with seed 2300
for (const seed of [2300, 1, 2]) {
  const { bestScore, bestParameters } = await pw.randomSearch(model, settings, spectra, { ...foldsOf(folds), numCandidates, seed });
  winner ??= bestParameters;
  print(`${numCandidates} of ${settings.length} combinations, seed ${seed}: ${bestScore.toFixed(4)} with ${JSON.stringify(bestParameters)}`);
}
const samples = whole ? spectra : new pw.Dataset({ ...spectra, groups: null }); // nested validation splits no batch that it knows of
const winners = [];
const search = async (train, inner) => {
  const found = await pw.randomSearch(model, settings, train, { ...foldsOf(whole ? five(train.groups) : inner), numCandidates });
  winners.push(JSON.stringify(found.bestParameters));
  return found;
};
const five = (batches) => ({ foldIds: batches.map((name) => [...new Set(batches)].indexOf(name) % 5) }); // whole batches in at most 5 folds: one of many at a time takes very long
const count = new Set(foldIds).size;
const where = count > 5 ? `on the ${count} folds on screen, joined to 5` : "on the folds on screen";
try {
  const alone = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: most })), spectra, { foldIds: outer });
  const best = await pw.crossValidate(model(winner), spectra, { foldIds: outer });
  const { score } = await pw.nestedValidate(search, samples, { foldIds: outer });
  print(`${where}: SNV and PLS alone ${Math.min(...alone.rmsecv).toFixed(4)} at best; the winner of seed 2300 ${best.rmse.toFixed(4)}; the search as a whole, on samples it did not see: ${score.toFixed(4)}`);
  const same = winners.every((settings) => settings === JSON.stringify(winner));
  if (same) print("Every part of the samples chose the winner too, so the last two numbers are the same. Where the parts choose differently, the last is higher as a rule.");
} catch (error) {
  print(`the search as a whole could not be judged: ${error.message}`);
}
```

## sampleParameters

- Title: Draw random settings
- Stage: compare
- Purpose: Draws settings from ranges, evenly or by factors.
- Use it when: A setting is a number on a scale and you do not know even its size: the lambda of a smoother or baseline, a regularization. "loguniform" draws as many between 10 and 100 as between 10 000 and 100 000; "uniform" spreads evenly, "integer" draws whole numbers, both ends included, "categorical" one of your values. The list goes to grid search in place of a grid.
- Not when: A few values will do: write them out. "uniform" from 1 to 1 000 000 draws nine of ten above 100 000, so it hardly tries the small ones. Draws do not know of each other, so whole numbers and names can come twice. Windows must be odd: draw a whole number k and take 2k + 1. As in every search, the lowest error is too good.
- Also called: random, distribution, loguniform, hyperparameter
- Needs: response
- Compare with: parameterGrid, randomSearch, gridSearch
- Evidence: selection_workflows_patworks.json#sampleParameters[numericRangesAndCategoriesRespectDescriptors]; selection_workflows_reference.json#draws.sampleParameters
- Time: 8 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numCandidates | How many settings are drawn | settings | 10 | 20, then more around the best |
| seed | Start of the draw | | 2300 | leave out |

<!-- expect: 20 settings, lambda from \S+ to \S+ -->
<!-- expect: SNV and PLS alone: RMSECV \d+\.\d{4} at best; smoothed first, the best of 20: \d+\.\d{4} with lambda \S+ and \d components? -->
```js
// The lambda of a Whittaker smoother before SNV, drawn by factors from 1 to 1e10, together with the number of components.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(2, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const ranges = { lambda: { type: "loguniform", lower: 1, upper: 1e10 }, components: { type: "integer", lower: 1, upper: most } };
const settings = await pw.sampleParameters(ranges, { numCandidates: 20 });
const short = (lambda) => lambda.toExponential(0);
const lambdas = settings.map(({ lambda }) => lambda);
print(`20 settings, lambda from ${short(Math.min(...lambdas))} to ${short(Math.max(...lambdas))}`);
const model = ({ lambda, components }) => pw.pipeline(pw.whittaker({ lambda }), pw.snv(), pw.pls({ components }));
const { results, bestScore, bestParameters } = await pw.gridSearch(model, settings, cal, folds);
const plain = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: most })), cal, folds);
const with_ = ({ lambda, components }) => `lambda ${short(lambda)} and ${components} component${components > 1 ? "s" : ""}`;
print(`SNV and PLS alone: RMSECV ${Math.min(...plain.rmsecv).toFixed(4)} at best; smoothed first, the best of 20: ${bestScore.toFixed(4)} with ${with_(bestParameters)}`);
const passed = results.filter(({ status }) => status === "passed").sort((a, b) => a.score - b.score);
for (const { score, parameters } of passed.slice(1, 4)) print(`then ${score.toFixed(4)} with ${with_(parameters)}`);
print("The lowest of 20 tries is a little too good; look for more draws around the best ones, and go further where the best stands at an end.");
```

## screeningPlan

- Title: Plan a preprocessing screen
- Stage: compare
- Purpose: Lists every recipe a screen would try, for you to check and thin.
- Use it when: You prepare a large screen and want to read the list of recipes before you wait for it. A stage is a place in the order, such as derivative, scatter or scaling, with a few choices; null leaves the place empty. The plan is an ordinary list: filter it, add recipes, give it columns of your own, then hand it to the screen in place of the stages. Those columns come back in the results.
- Not when: You compare a handful of recipes: compare them over components. The stages run in the order you write them, and SNV before a derivative is another recipe than SNV after it: that takes a second plan. Four stages of five choices are 625 recipes, each with every number of components; most will be nonsense, such as two scatter corrections. Strike them out: each try left in makes the lowest error look better than it is.
- Also called: screening, recipes, list, exclude
- Needs: nothing
- Compare with: screenPLS, screenPLSDA, stepGrid
- Evidence: selection_workflows_patworks.json#screening.named; selection_workflows_patworks.json#screening.exclude; selection_workflows_patworks.json#screening.random

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| exclude | A function of the names and the steps of one recipe, by stage, that is true for a recipe to leave out | | none | one, for the pairs that make no sense |
| labels | Names of your own for the choices of a stage: { scaling: ["none", "autoscale"] }, one for each choice | | none | leave out |
| mode | "grid" lists all recipes; "random" draws some, and needs await pw.loadExtras() first | | "grid" | "grid" |
| maxPipelines | More recipes than this are refused | recipes | 250000 | leave out |
| numPipelines (only with mode: "random") | How many recipes are drawn | recipes | 500 | 100 |
| seed (only with mode: "random") | Start of the draw | | 2300 | leave out |
| axis | The axis, for names of intervals in its units | axis units | none | cal.axis with intervals |

<!-- expect: \d+ recipes in all, \d+ without autoscaling alone -->
<!-- expect: Raw -->
<!-- expect: with 6 numbers of components: \d+ models -->
```js
// Three stages. The first choice of each, null, leaves the stage empty.
const width = 2 * Math.max(1, Math.round(cal.cols / 40)) + 1; // follows the number of channels
const stages = {
  derivative: [null, ...pw.stepGrid(pw.savgol, { window: width, polyOrder: 2, derivative: [1, 2] })],
  scatter: [null, pw.snv(), pw.msc()],
  scaling: [null, pw.standardScale()],
};
const all = pw.screeningPlan(stages, {});
const plan = pw.screeningPlan(stages, { exclude: (names, steps) => steps.scaling !== null && steps.derivative === null && steps.scatter === null });
print(`${all.length} recipes in all, ${plan.length} without autoscaling alone:`);
for (const { recipe } of plan) print(recipe);
print(`with 6 numbers of components: ${6 * plan.length} models to compare`); // pw.screenPLS(plan, [1, 2, 3, 4, 5, 6], cal, folds)
```

## screenPLS

- Title: Screen many preprocessings
- Stage: compare
- Purpose: Runs every combination of preprocessing stages and ranks them.
- Use it when: The kind of spectra is new to you and nothing tells which preprocessing suits it. It tries every combination of your stages with each number of components, and ranks by two numbers: RMSECV, and its ratio to RMSEC, which is high when a model fits noise. Sort the models by RMSECV and look at what the best twenty have in common, rather than at the first; then compare a few recipes with a physical reason over components. A script can give splits that repeat the folds (makeSplits).
- Not when: You need the error of new samples: the lowest of hundreds of RMSECV is too good. For beer at 1100 to 1328 nm the winner shows 0.115, but the screen as a whole, by nested validation, 0.171, worse than the 0.161 of SNV and PLS alone. A handful of recipes will do: compare them over components. Never put wavelengths chosen with all samples into a stage; a selector, such as FoldPLSSelector, chooses again in every fold.
- Also called: screening, automatic, best recipe, search, best preprocessing, compare preprocessing
- Needs: response
- Compare with: plsPathSearch, screeningPlan, nestedValidate, screenPLSDA
- Evidence: selection_workflows_reference.json#screenPLS[default]; selection_workflows_reference.json#screenPLS[1se]; selection_workflows_patworks.json#screening.screens; searches_patworks.json#screen; searches_reference.json#designs.repeats.screens.values; responses_reference.json#searches.screens.plain
- Time: 14 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| choose | What puts the models in order, the good group first: "fewest-components", and among equals the lowest RMSECV, or "lowest-rmsecv" | | "fewest-components" | "fewest-components" |
| rmsecvTolerance | The good group: RMSECV at most this share above the lowest. "1se" takes one standard error of the lowest instead, which is wide with few samples | share | 0.05 | 0.05 |
| maxRatio | The good group: RMSECV at most this many times RMSEC. If no model with so low an error has that, the group is made of those of them that no other beats in both numbers | | 1.25 | 1.25 |
| topK | How many models, in that order, are kept in elitePool with their predictions, besides those that no other beats in both numbers | models | 25 | 25 |
| method | How the folds are made, as for cross-validation: "venetian", "contiguous", "kfold" at random, "loo", or "groups", whole batches | | "venetian" | the folds on screen |
| folds | How many | folds | 5 | 5 to 10 |
| blockSize | Rows that stay together in venetian blinds | rows | 1 | 1 |
| foldIds | The fold of each row, in place of method | | none | from makeSplits |
| splits | Any design of makeSplits, instead of method: repeats, hold-outs or time windows. A sample left out more than once counts each time | | none | leave out |
| splitSeed (only with method: "kfold") | Start of the random folds | | 0 | leave out |
| groups | Keeps batches whole: true for the batches of the data, or the name of another column of the samples. Folds that split one are refused | | none | true, when batches are kept whole |
| exclude | As in the plan of a screen: true for a recipe to leave out. Not together with a plan | | none | leave out; thin a plan instead |
| labels | Names of your own for the choices of a stage. Not together with a plan | | none | leave out |
| mode | "grid" runs all recipes, "random" draws some | | "grid" | "grid" |
| maxPipelines | More recipes than this are refused | recipes | 250000 | leave out |
| numPipelines (only with mode: "random") | How many recipes are drawn | recipes | 500 | 100 |
| seed (only with mode: "random") | Start of the draw of the recipes | | 2300 | leave out |
| modelOptions | Options of the PLS model: { scale: true } divides each wavelength by its SD; { algorithm: "simpls" } is another way to the model, which gives other numbers only with several substances | | none | leave out |
| refit | Fits the first model on all samples: bestEstimator | | true | true |
| errorAction | A recipe that fails: "record" goes on and notes it, "error" stops | | "record" | "record" |
| weights | A weight for each row, used in the errors only | | none | leave out |

<!-- expect: SNV and PLS alone: RMSECV \d+\.\d{4} at best -->
<!-- expect: \d+ models; chosen: \S.*, \d components?: RMSECV \d+\.\d{4}, \d+\.\d\d times RMSEC -->
<!-- expect: on the (folds on screen|\d+ folds on screen, joined to 5): SNV and PLS alone \d+\.\d{4} at best; the chosen model \d+\.\d{4}; the screen as a whole, on samples it did not see: \d+\.\d{4}|the screen as a whole could not be judged: \S -->
```js
// 42 recipes with 1 to 6 components, on the same folds; then the whole screen on samples it did not see.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this fits many models
const spectra = pw.preprocess(cal, [pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), spectra, folds);
const outer = foldIds.map((fold) => fold % 5); // the folds on screen, joined to at most 5: the screen as a whole is judged on these, or it takes very long
const largest = Math.max(...outer.map((fold) => outer.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, spectra.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
// Change the next lines to your own stages; null leaves a stage out.
const components = Array.from({ length: most }, (_, k) => k + 1);
const windows = [...new Set([0.02, 0.05, 0.1].map((part) => 2 * Math.max(1, Math.round((part * spectra.cols) / 2)) + 1))]; // odd numbers of points, as parts of the axis
const stages = {
  derivative: [null, ...pw.stepGrid(pw.savgol, { window: windows, polyOrder: 2, derivative: [1, 2] })],
  scatter: [null, pw.snv(), pw.msc()],
  scaling: [null, pw.standardScale()],
};
// From here on nothing needs a change.
const foldsOf = ({ seed, ...split }) => (seed === undefined ? split : { ...split, splitSeed: seed }); // here seed is that of the draw, splitSeed that of the folds
const screen = (rows, split) => pw.screenPLS(stages, components, rows, { ...foldsOf(split), ...(whole && { groups: true }) });
const plain = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: most })), spectra, folds);
print(`SNV and PLS alone: RMSECV ${Math.min(...plain.rmsecv).toFixed(4)} at best`);
const { models, bestModelId } = await screen(spectra, folds);
const ranked = models.filter(({ rank }) => rank !== null).sort((a, b) => a.rmsecv - b.rmsecv);
const show = ({ recipe, numComponents, rmsecv, ratio }) => `${recipe}, ${numComponents} component${numComponents > 1 ? "s" : ""}: RMSECV ${rmsecv.toFixed(4)}, ${ratio.toFixed(2)} times RMSEC`;
print(`${models.length} models; chosen: ${show(ranked.find(({ rank }) => rank === 1))}`);
print("The five lowest:");
for (const model of ranked.slice(0, 5)) print(show(model));
const samples = whole ? spectra : new pw.Dataset({ ...spectra, groups: null }); // nested validation splits no batch that it knows of
const count = new Set(foldIds).size;
const where = count > 5 ? `on the ${count} folds on screen, joined to 5` : "on the folds on screen";
const five = (batches) => ({ foldIds: batches.map((name) => [...new Set(batches)].indexOf(name) % 5) }); // whole batches in at most 5 folds: one of many at a time takes very long
try {
  const { rmsecv: alone } = count > 5 ? await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: most })), spectra, { foldIds: outer }) : plain;
  const again = count > 5 ? (await screen(spectra, { foldIds: outer })).models : models;
  const { score } = await pw.nestedValidate((train, inner) => screen(train, whole ? five(train.groups) : inner), samples, { foldIds: outer });
  print(`${where}: SNV and PLS alone ${Math.min(...alone).toFixed(4)} at best; the chosen model ${again[bestModelId].rmsecv.toFixed(4)}; the screen as a whole, on samples it did not see: ${score.toFixed(4)}`);
} catch (error) {
  print(`the screen as a whole could not be judged: ${error.message}`);
}
```

## screenPLSDA

- Title: Screen many preprocessings, classes
- Stage: compare
- Purpose: Runs every combination of preprocessing stages with PLS-DA.
- Use it when: The kind of spectra is new to you, the samples belong to classes, and nothing tells which preprocessing separates them. It tries every combination of your stages with each number of components, and ranks by the balanced error: the share of each class that is wrong, averaged. Sort the models by it and look at what the best twenty have in common, rather than at the first; then compare a few recipes over components. A script can give splits that repeat the folds (makeSplits).
- Not when: You need the rate for new samples: the best of hundreds is too good. With the classes of the beer spectra dealt out at random the best of 252 models still reached 0.48 on average, where chance gives 0.33. Judge the whole screen on samples it did not see, as the example does. A class is missing from a training set: that recipe fails. Steps that learn from reference values are refused: there are none. To choose wavelengths in a stage, take foldPLSSelector with a plsda() as supportModel.
- Also called: screening, automatic, best recipe, classification, search
- Needs: classes
- Compare with: plsdaPathSearch, screenPLS, screeningPlan, PLSDA
- Evidence: screen_plsda_reference.json#screens[plain]; screen_plsda_reference.json#screens[weighted]; searches_reference.json#designs.repeats.screens.classes
- Time: 21 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| choose | What puts the models in order, the good group first: "fewest-components", and among equals the lowest error, or "lowest-error" | | "fewest-components" | "fewest-components" |
| errorTolerance | The good group: balanced error at most this much above the lowest. "1se" takes one standard error of the lowest instead, which is wide with few samples | share | 0.02 | 0.02 |
| maxRatio | The good group: the error of cross-validation at most this many times that of the fit, both on the class memberships 0 and 1. If no model with so low an error has that, the group is made of those of them that no other beats in both numbers | | 1.25 | 1.25 |
| topK | How many models, in that order, are kept in elitePool with their predictions, besides those that no other beats in both numbers | models | 25 | 25 |
| method | How the folds are made: "stratified" spreads each class over them; also "venetian", "contiguous", "kfold", "loo", and "groups", whole batches. With the option groups and no method, venetian blinds of whole batches | | "stratified" | the folds on screen |
| folds | How many; "stratified" makes no more than the smallest class has samples | folds | 5 | 5 |
| blockSize (only with method: "venetian") | Rows that stay together in venetian blinds | rows | 1 | 1 |
| foldIds | The fold of each row, in place of method | | none | from makeSplits |
| splits | Any design of makeSplits, instead of method: repeats, hold-outs or time windows. A sample left out more than once counts each time | | none | leave out |
| splitSeed | Start of the random folds of "stratified" and "kfold" | | 2300 | leave out |
| groups | Keeps batches whole: true for the batches of the data, or the name of another column of the samples. Folds that split one are refused | | none | true, when batches are kept whole |
| exclude | As in the plan of a screen: true for a recipe to leave out. Not together with a plan | | none | leave out; thin a plan instead |
| labels | Names of your own for the choices of a stage. Not together with a plan | | none | leave out |
| mode | "grid" runs all recipes, "random" draws some | | "grid" | "grid" |
| maxPipelines | More recipes than this are refused | recipes | 250000 | leave out |
| numPipelines (only with mode: "random") | How many recipes are drawn | recipes | 500 | 100 |
| seed (only with mode: "random") | Start of the draw of the recipes | | 2300 | leave out |
| modelOptions | Options of the PLS-DA model: { scale: true } divides each wavelength by its SD; { algorithm: 2 } is faster with many more samples than wavelengths and gives the same | | none | leave out |
| refit | Fits the first model on all samples: bestEstimator | | true | true |
| errorAction | A recipe that fails: "record" goes on and notes it, "error" stops | | "record" | "record" |
| weights | A weight for each row, used in the errors only | | none | leave out |

<!-- expect: \d+ spectra; the largest class for all of them: \d+ right; SNV and PLS-DA alone: \d+ at best -->
<!-- expect: \d+ models; chosen: \S.*, \d components?: \d+ right, balanced error \d\.\d\d|no screen\. \S.*: all spectra of such a class lie in one fold -->
<!-- expect: on the (folds on screen|\d+ folds on screen, joined to 5): SNV and PLS-DA alone \d+ right at best; the chosen model \d+; the screen as a whole, on samples it did not see: \d+ right|the screen as a whole could not be judged: \S|no screen\. -->
```js
// 42 recipes with 1 to 6 components, on the same folds; then the whole screen on samples it did not see.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this fits many models
const spectra = pw.preprocess(cal, [pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 1 })), spectra, folds);
const outer = foldIds.map((fold) => fold % 5); // the folds on screen, joined to at most 5: the screen as a whole is judged on these, or it takes very long
const largest = Math.max(...outer.map((fold) => outer.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, spectra.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
// Change the next lines to your own stages; null leaves a stage out.
const components = Array.from({ length: most }, (_, k) => k + 1);
const windows = [...new Set([0.02, 0.05, 0.1].map((part) => 2 * Math.max(1, Math.round((part * spectra.cols) / 2)) + 1))]; // odd numbers of points, as parts of the axis
const stages = {
  derivative: [null, ...pw.stepGrid(pw.savgol, { window: windows, polyOrder: 2, derivative: [1, 2] })],
  scatter: [null, pw.snv(), pw.msc()],
  scaling: [null, pw.standardScale()],
};
// From here on nothing needs a change.
const foldsOf = ({ seed, ...split }) => (seed === undefined ? split : { ...split, splitSeed: seed }); // here seed is that of the draw, splitSeed that of the folds
const screen = (rows, split) => pw.screenPLSDA(stages, components, rows, { ...foldsOf(split), ...(whole && { groups: true }) });
const right = (labels) => labels.filter((label, i) => label === cal.classes[i]).length;
const common = Math.max(...cal.classes.map((name) => cal.classes.filter((other) => other === name).length));
const alone = async (split) => Math.max(...(await Promise.all(components.map(async (k) => right((await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components: k })), spectra, split)).predictions.labels)))));
const plain = await alone(folds);
print(`${cal.rows} spectra; the largest class for all of them: ${common} right; SNV and PLS-DA alone: ${plain} at best`);
const show = ({ recipe, numComponents, accuracyCV, balancedErrorCV }) => {
  const right = `${Math.round(accuracyCV * cal.rows)} right, balanced error ${balancedErrorCV.toFixed(2)}`;
  return `${recipe}, ${numComponents} component${numComponents > 1 ? "s" : ""}: ${right}`;
};
const lackingIn = (ids) => [...new Set(cal.classes)].filter((name) => new Set(ids.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
const lacking = lackingIn(foldIds);
let screened = null;
if (lacking.length) print(`no screen. ${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
else {
  screened = await screen(spectra, folds);
  const { models } = screened;
  const ranked = models.filter(({ rank }) => rank !== null).sort((a, b) => a.balancedErrorCV - b.balancedErrorCV);
  print(`${models.length} models; chosen: ${show(ranked.find(({ rank }) => rank === 1))}`);
  print("The five lowest:");
  for (const model of ranked.slice(0, 5)) print(show(model));
}
// Each fold in turn is left out of the screen, which divides the others again.
const count = new Set(foldIds).size;
const where = count > 5 ? `on the ${count} folds on screen, joined to 5` : "on the folds on screen";
const five = ({ groups, classes }) => { // whole batches in at most 5 folds: one of many at a time takes very long. The rarest class first, each batch where fewest of its class are, so that they go to different folds
  const held = [...new Set(classes)].map((kind) => [...new Set(groups.filter((_, i) => classes[i] === kind))]).sort((a, b) => a.length - b.length);
  const parts = [[], [], [], [], []];
  for (const its of held) {
    for (const name of its.filter((one) => !parts.flat().includes(one))) {
      const full = parts.map((part) => cal.rows * part.filter((one) => its.includes(one)).length + part.length);
      parts[full.indexOf(Math.min(...full))].push(name);
    }
  }
  return { foldIds: groups.map((name) => parts.findIndex((part) => part.includes(name))) };
};
const labels = [];
const outside = async (fold) => {
  const [train, test] = [false, true].map((out) => cal.ids.map((_, i) => i).filter((i) => (outer[i] === fold) === out));
  const { bestEstimator } = await screen(spectra.take(train), whole ? five(spectra.take(train)) : {});
  (await bestEstimator.predict(spectra.take(test))).labels.forEach((label, k) => (labels[test[k]] = label));
};
const unknown = lackingIn(outer);
const unit = whole ? cal.groups : cal.ids;
const few = [...new Set(cal.classes)].filter((name) => outer.some((fold) => new Set(unit.filter((_, i) => outer[i] !== fold && cal.classes[i] === name)).size < 2)); // too few of a class left without one of those folds
try {
  if (!lacking.length && unknown.length) print(`the screen as a whole could not be judged: ${unknown.join(", ")}: once the folds are joined, all spectra of such a class lie in one`);
  else if (!lacking.length && few.length)
    print(`the screen as a whole could not be judged: ${few.join(", ")}: one fold is left out before the rest is divided again, so it takes at least three ${whole ? "batches" : "samples"} of a class, in different folds also once many folds are joined to 5`);
  else if (!lacking.length) {
    for (const fold of new Set(outer)) await outside(fold);
    const again = count > 5 ? (await screen(spectra, { foldIds: outer })).models : screened.models;
    const chosen = Math.round(again[screened.bestModelId].accuracyCV * cal.rows);
    print(`${where}: SNV and PLS-DA alone ${count > 5 ? await alone({ foldIds: outer }) : plain} right at best; the chosen model ${chosen}; the screen as a whole, on samples it did not see: ${right(labels)} right`);
  }
} catch (error) {
  print(`the screen as a whole could not be judged: ${error.message}`);
}
```

## selectAssayBatch

- Title: Choose a batch of samples to analyse
- Stage: splits
- Purpose: Picks samples to analyse that add the most together.
- Use it when: You have a calibration with few samples, many spectra without reference values, and a laboratory that takes several samples at once. It divides the others into as many clusters as you want samples, and takes from each one that is typical of it and unlike the calibration. So the chosen ones differ from each other too. Preprocess first: distances between the spectra decide.
- Not when: You have no calibration yet: Kennard-Stone. Samples come one at a time and you can fit again after each: choose the next sample. The reference values of the calibration play no part in the choice, so it cannot see which contents are missing. The set must show the error of new samples: samples chosen to be unlike do not. Odd spectra may be chosen: look at Q and T² first. On a good range random samples do as well, as on beer at 1100 to 1328 nm.
- Also called: active learning, assay, lab, batch, sample selection
- Needs: response, new spectra
- Compare with: nextReferenceSample, selectSamples
- Evidence: selection_workflows_patworks.json#selectAssayBatch[knownInputsAndGroupingForBatchSelection]; selection_workflows_reference.json#selectAssayBatch[raw spectra, pairs, 4]
- Time: 12 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| batchSize | How many samples are chosen | samples | 4 | as many as the laboratory takes |
| noise | Variance of the noise of one reference value, as a share of the variance of all of them; the larger, the less a calibration sample says about those near it | share | 0.01 | 0.01 |

<!-- expect: \d+ with a reference: RMSEP \d+\.\d{4}; \d+ more at random \d+\.\d{4}, by Kennard-Stone \d+\.\d{4}, as a batch \d+\.\d{4}|too few samples to try it out -->
<!-- expect: of the \d+ new samples? analyse \S -->
```js
// Which of the new samples goes to the laboratory?
// Change the preprocessing to your own.
const steps = [pw.snv()];
const samples = pw.preprocess(whole ? cal.average({ by: cal.groupName }) : cal, steps); // a batch kept whole counts as one sample: its mean
const others = pw.preprocess(whole ? fresh.average({ by: fresh.groupName }) : fresh, steps);
const { ids } = await pw.selectAssayBatch(samples, others, others.ids, { batchSize: Math.min(4, others.rows) });
print(`of the ${others.rows} new sample${others.rows > 1 ? "s" : ""} analyse ${ids.join(", ")}`);
// From here on only a trial on your calibration, which you can leave out: a few samples have a reference, others get one.
// A third is kept aside to judge and chooses nothing. Means of 12 random divisions.
let state = 1;
const shuffled = (list) => list.map((v) => [(state = (state * 48271) % 2147483647), v]).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
const start = Math.min(6, Math.floor(samples.rows / 4));
const batchSize = Math.min(8, Math.floor(samples.rows / 5));
const components = Math.max(1, Math.min(3, samples.cols - 1, start - 2)); // fixed beforehand
if (samples.rows < 12) print("too few samples to try it out");
else {
  const sums = [0, 0, 0, 0];
  for (let k = 0; k < 12; k++) {
    const order = shuffled(samples.ids.map((_, i) => i));
    const aside = samples.take(order.splice(0, Math.floor(samples.rows / 3)));
    const known = order.splice(0, start);
    const others = samples.take(order);
    const error = async (more) => (await pw.evaluate(aside, await (await pw.pipeline(pw.pls({ components })).fit(samples.take(known.concat(more)))).predict(aside))).rmse / 12;
    const rowsOf = (ids) => ids.map((id) => samples.ids.indexOf(id));
    sums[0] += await error([]);
    for (let draw = 0; draw < 5; draw++) sums[1] += (await error(shuffled(order).slice(0, batchSize))) / 5;
    sums[2] += await error(rowsOf((await pw.selectSamples(others, { count: batchSize })).ids));
    sums[3] += await error(rowsOf((await pw.selectAssayBatch(samples.take(known), others, others.ids, { batchSize })).ids));
  }
  const [none, random, even, batch] = sums.map((v) => v.toFixed(4));
  print(`${start} with a reference: RMSEP ${none}; ${batchSize} more at random ${random}, by Kennard-Stone ${even}, as a batch ${batch} (${components} component${components > 1 ? "s" : ""})`);
}
```

## stepGrid

- Title: One step with several settings
- Stage: compare
- Purpose: Writes out one preprocessing step with every combination of its options.
- Use it when: You want to try a step with several windows, orders or strengths in a comparison over components or in a stage of a screen. It gives a list of steps. Settings that cannot run, such as a derivative above the polynomial order, are left out, and so is one of two that give the same result, as a Savitzky-Golay filter does with order 2 and 3 for smoothing and for the second derivative.
- Not when: You count on one step for each combination: look at the length of the list, because what cannot run disappears without a word. The settings of a model: list of settings. A long list of windows that differ by two points: they give nearly the same result, and each try more makes the lowest error look better than it is. Choose them by factors, such as 7, 11, 21, narrower than the bands you want to keep.
- Also called: grid, savitzky-golay, windows, variants
- Needs: response
- Compare with: parameterGrid, plsPathSearch, screeningPlan
- Evidence: workflows_reference.json#stepGrid; workflows_patworks.json#stepGrid[prunesInvalidCombinations]
- Time: 8 s

<!-- expect: \d+ combinations, \d+ steps -->
<!-- expect: SNV alone: RMSECV \d+\.\d{4} with \d components? -->
<!-- expect: then window \d+, polynomial order \d, derivative \d: \d+\.\d{4} with \d components? -->
```js
// A Savitzky-Golay filter with three windows, two polynomial orders and three derivatives after SNV, each with 1 to 6 components on the same folds.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const windows = [...new Set([0.02, 0.05, 0.1].map((part) => 2 * Math.max(1, Math.round((part * cal.cols) / 2)) + 1))]; // odd numbers of points, as parts of the axis
const steps = pw.stepGrid(pw.savgol, { window: windows, polyOrder: [1, 2], derivative: [0, 1, 2] });
print(`${windows.length * 2 * 3} combinations, ${steps.length} steps`);
const recipes = [[pw.snv()], ...steps.map((step) => [pw.snv(), step])];
const { results } = await pw.plsPathSearch(recipes, Array.from({ length: most }, (_, k) => k + 1), cal, { ...folds, ...(whole && { groups: true }) });
const best = recipes.map((_, k) => results.filter(({ candidate, status }) => candidate === k && status === "passed").sort((a, b) => a.score - b.score)[0]);
const show = ({ score, components }) => `${score.toFixed(4)} with ${components} component${components > 1 ? "s" : ""}`;
print(`SNV alone: RMSECV ${show(best[0])}`);
const ranked = best.slice(1).filter(Boolean).sort((a, b) => a.score - b.score);
for (const row of ranked.slice(0, 5)) {
  const [, { window, polyOrder, derivative }] = recipes[row.candidate];
  print(`then window ${window}, polynomial order ${polyOrder}, derivative ${derivative}: ${show(row)}`);
}
const chosen = recipes[ranked[0].candidate][1].window;
const atEnd = [windows.length > 1 && (chosen === windows.at(-1) || (chosen === windows[0] && windows[0] > 3)) && "window", most === 6 && ranked[0].components === most && "number of components"].filter(Boolean);
if (atEnd.length) print(`Its ${atEnd.join(" and its ")} stand${atEnd.length > 1 ? "" : "s"} at an end of the list: make the list longer before you trust the winner.`);
print(`The best of ${results.length} tries is a little too good.`);
```

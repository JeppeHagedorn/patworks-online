# Random forests and gradient boosting

## RandomForest regression

- Title: random forest for a number
- Stage: model
- Purpose: Regression by the mean of many decision trees, each grown on its own random draw of the calibration and split at thresholds of single variables.
- Use it when: Tens of variables, such as process data, band areas or PCA scores, act through thresholds and through each other, so that no straight relation fits. Their scale does not matter, and useless ones do little harm. Each tree leaves out about a third of the samples: predicting those gives an error without a cross-validation (details.oobError), and shows which variables matter. It needs little tuning. Try it beside PLS to see if there is more than a straight relation to find.
- Not when: You have whole spectra and a straight relation: on beer its error was 1.6 to 2.8 times that of PLS in cross-validation, depending on the folds, and more than twice on the test samples. A prediction is a mean of calibration values, so high contents come out too low, low ones too high, and none lies outside the calibration. With replicates or several scans of a batch the out-of-bag error is too good: cross-validate with whole batches. Neighbouring wavelengths share their importance, and another seed can name others.
- Also called: random forest, random forest regressor, forest model, decision tree, decision trees, regression tree, cart, bagging, ensemble, machine learning, nonlinear, thresholds, out of bag, oob, variable importance, feature importance
- Needs: response
- Script name: randomForestRegressor
- Compare with: PLS, KNN regression, LSSVM, KernelPLS
- Evidence: trees_reference.json#forests[beer]; trees_patworks.json#cases.response
- Time: 18 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numTrees | Trees in the forest. More do not overfit: they take longer, and make the out-of-bag error and the importances steadier | | 100; 500 for importances |
| numPredictorsToSample | Variables that each split may choose from, drawn anew each time: "auto" is a third of them, "all" every one, or a number. Fewer make the trees more different from each other | variables | "auto", then a tenth and "all" |
| minLeafSize | Fewest samples at the end of a branch. Larger is smoother | samples | 5; 1 to 3 with fewer than 50 samples |
| maxDepth | Most splits from the root to a leaf; null is no limit | splits | null |
| maxNumSplits | Most splits in a tree; null is no limit | splits | null |
| numBins | How finely a variable is cut: at most this many steps of equal numbers of samples; null allows a cut between any two samples | | 256 |
| bootstrap | Each tree gets a sample of the rows, drawn with replacement. false gives each tree every row: no out-of-bag error, and trees that differ only by the variables they draw | | true |
| permutationImportance | Also measures each variable by what shuffling it among the left-out samples does to the error (details.oobPermutationImportance) | | true for a few hundred variables |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: random forest on \d+ PCA scores?: RMSECV \d+\.\d{4} -->
<!-- expect: random forest on whole spectra: RMSECV \d+\.\d{4} -->
<!-- expect: out-of-bag error \d+\.\d{4} -->
```js
// After SNV: PLS at its best and random forests on PCA scores and on whole spectra, on the same folds. Then what one forest says of itself.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const validated = (...steps) => pw.crossValidate(pw.pipeline(pw.snv(), ...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const numComponents = Math.min(6, most);
const onScores = [pw.pca({ numComponents, solver: "auto" }), pw.randomForestRegressor({ minLeafSize: 3 })];
print(`random forest on ${numComponents} PCA score${numComponents > 1 ? "s" : ""}: RMSECV ${(await validated(...onScores)).rmse.toFixed(4)}`);
const tenth = { minLeafSize: 3, numPredictorsToSample: Math.ceil(cal.cols / 10) }; // sooner than a third, and often no worse
print(`random forest on whole spectra: RMSECV ${(await validated(pw.randomForestRegressor(tenth))).rmse.toFixed(4)}`);
const { details, outputAxis } = await pw.pipeline(pw.snv(), pw.randomForestRegressor({ ...tenth, permutationImportance: true })).fit(cal);
const worth = Array.from(details.oobPermutationImportance);
const top = worth.indexOf(Math.max(...worth));
print(`out-of-bag error ${details.oobError.toFixed(4)}, from one fit; most useful at ${Number(outputAxis[top].toPrecision(6))} ${cal.axisUnit}`);
```

## RandomForest classification

- Title: random forest for classes
- Stage: model
- Purpose: Classification by the votes of many decision trees, each grown on its own random draw of the calibration and split at thresholds of single variables.
- Use it when: A class consists of several groups, or lies around another, so that no straight border parts it: with one class on both sides of the other, PLS-DA called 50 of 90 drawn samples right in cross-validation, the forest 77. Best with tens of variables, such as process data, band areas or PCA scores; their scale does not matter. The samples that each tree leaves out give an error without cross-validation (details.oobError), and show which are taken for another class (oobLabels). predict() gives the share of the votes for every class.
- Not when: Few samples, and classes that a straight border parts: of 40 beers in three groups by extract, LDA on six PCA scores called 19 to 25 right in cross-validation, depending on borders and folds, the forest on whole spectra 12 to 23; on those scores neither was always ahead. That is with spread or random folds of groups of like size; with contiguous folds, in the order of the file, all did worse: LDA 9 to 19, the forest 2 to 9. A sample of no known class still gets one; SIMCA can say none. A class of few samples loses votes; no weights help it. Vote shares are no probabilities. With replicates the out-of-bag error is too good: cross-validate with whole batches.
- Also called: random forest, random forest classifier, forest model, decision tree, decision trees, classification tree, cart, bagging, ensemble, machine learning, identification, out of bag, oob, variable importance, feature importance, gini, entropy
- Needs: classes
- Script name: randomForestClassifier
- Compare with: PLSDA, KNN classification, DiscriminantAnalysis, SIMCA
- Evidence: trees_reference.json#forests[beer in thirds]; trees_patworks.json#cases.classes
- Time: 14 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numTrees | Trees in the forest. More do not overfit: they take longer, and make the out-of-bag error and the importances steadier | | 100; 500 for importances |
| numPredictorsToSample | Variables that each split may choose from, drawn anew each time: "auto" is the square root of their number, "all" every one, or a number. Fewer make the trees more different from each other | variables | "auto", then a tenth |
| minLeafSize | Fewest samples at the end of a branch. Larger is smoother, and gives shares less near to 0 and 1 | samples | 1 |
| maxDepth | Most splits from the root to a leaf; null is no limit | splits | null |
| maxNumSplits | Most splits in a tree; null is no limit | splits | null |
| splitCriterion | What a split is to lower: "gini", the chance that two samples of a branch differ in class, or "entropy". Seldom matters | | "gini" |
| numBins | How finely a variable is cut: at most this many steps of equal numbers of samples; null allows a cut between any two samples | | 256 |
| bootstrap | Each tree gets a sample of the rows, drawn with replacement. false gives each tree every row: no out-of-bag error, and trees that differ only by the variables they draw | | true |
| permutationImportance | Also measures each variable by what shuffling it among the left-out samples does to the error (details.oobPermutationImportance) | | true for a few hundred variables |

<!-- expect: \d+ spectra; the largest class for all of them: \d+ right; PLS-DA: \d+ at best with 1 to \d components? -->
<!-- expect: random forest: \d+ right on whole spectra, \d+ on \d PCA scores? -->
<!-- expect: out of bag, from one fit: \d+ of \d+ right; the surest wrong one -->
```js
// After SNV: random forests on whole spectra and on PCA scores beside PLS-DA, in cross-validation. Then what one forest says of the samples its trees left out.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const spectra = pw.preprocess(cal, [pw.snv()]);
const count = (labels) => labels.filter((label, i) => label === cal.classes[i]).length;
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const right = async (...steps) => count((await validated(...steps)).predictions.labels);
const { foldIds } = await validated(pw.plsda({ components: 1 }));
const training = cal.rows - Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length)); // the smallest training set
const most = Math.max(1, Math.min(6, cal.cols - 1, training - 1));
const pls = await Promise.all(Array.from({ length: most }, (_, k) => right(pw.plsda({ components: k + 1 }))));
const common = Math.max(...cal.classes.map((name) => cal.classes.filter((other) => other === name).length));
print(`${cal.rows} spectra; the largest class for all of them: ${common} right; PLS-DA: ${Math.max(...pls)} at best with 1 to ${most} component${most > 1 ? "s" : ""}`);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
const forest = pw.randomForestClassifier();
print(`random forest: ${await right(forest)} right on whole spectra, ${await right(pw.pca({ numComponents: most, solver: "auto" }), forest)} on ${most} PCA score${most > 1 ? "s" : ""}`);
const { details, classes } = await pw.pipeline(forest).fit(spectra);
const wrong = details.oobLabels.flatMap((label, i) => (label === null || label === cal.classes[i] ? [] : [{ i, label, share: details.oobProbabilities[i * classes.length + classes.indexOf(label)] }]));
const surest = wrong.sort((a, b) => b.share - a.share)[0];
print(`out of bag, from one fit: ${details.numOutOfBag - wrong.length} of ${details.numOutOfBag} right; the surest wrong one: ${surest ? `${cal.ids[surest.i]}, ${cal.classes[surest.i]}, which ${(100 * surest.share).toFixed(0)} % of the votes call ${surest.label}` : "none"}`);
```

## GradientBoosting regression

- Title: gradient boosting for a number
- Stage: model
- Purpose: Regression by a sum of many small decision trees, each made for what the trees before it still get wrong.
- Use it when: Tens of variables, such as process data, band areas or PCA scores, act through thresholds and through each other, so that no straight relation fits, and you can tune it. Tuned, it is often nearer than a random forest: on six PCA scores of the beers its error in cross-validation was 1.1 to 1.4 (spread folds), that of the forest 1.8 to 2.0. Their scale does not matter. predictStages() shows from one fit what every further tree does to the test samples; details.impurityImportance shows which variables the trees go by.
- Not when: You have whole spectra and a straight relation: on beer its error was then 1.6 to 3.0 times that of PLS, depending on the folds. Nor as it comes: details.trainLoss falls with every tree and says nothing of new samples, so choose numTrees, maxDepth and learningRate by cross-validation. High contents come out too low, low ones too high, and hardly any lies outside the calibration. validationFraction holds out single samples, even where batches stay whole, and with 40 beers it cost more than it gave. There is no out-of-bag error.
- Also called: gradient boosting, gradient boosting regressor, boosted trees, boosting, gbm, gbrt, xgboost, stochastic gradient boosting, decision trees, ensemble, machine learning, nonlinear, thresholds, early stopping, variable importance, feature importance
- Needs: response
- Script name: gradientBoostingRegressor
- Compare with: RandomForest regression, PLS, LSSVM, KNN regression
- Evidence: boosting_reference.json#cases[beer]; trees_patworks.json#cases.boosting
- Time: 38 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numTrees | Trees that are added up, one after the other. Too many can fit the noise: choose it by cross-validation, or let validationFraction end them | | 50 to 300 |
| learningRate | How much of each tree is added, above 0 and at most 1. Half of it needs about twice the trees, and often predicts a little better | | 0.1 |
| maxDepth | Most splits from the root to a leaf: 1 lets no variable act through another, 2 lets pairs do; null is no limit | splits | 2 or 3 |
| minLeafSize | Fewest samples at the end of a branch. Larger is smoother | samples | 1; 3 to 5 with noisy references |
| maxNumSplits | Most splits in a tree; null is no limit | splits | null |
| numPredictorsToSample | Variables that each split may choose from, drawn anew each time: "all", or a number. Fewer make the trees more different from each other, and are faster on spectra | variables | "all"; a tenth of a spectrum |
| subsample | Share of the samples that each tree is made from, drawn anew each time without replacement. Below 1 often predicts better | | 1, then 0.5 |
| numBins | How finely a variable is cut: at most this many steps of equal numbers of samples; null allows a cut between any two samples | | 256 |
| validationFraction | Share of the samples that no tree learns from: their error says when to stop. They are single samples, also where batches are kept whole | | 0; 0.2 with more than 100 samples |
| numIterationsNoChange (only with validationFraction: 0.2) | Trees without a smaller error of the samples held out before it stops; those up to the least error are kept | | 10 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: boosted trees on \d+ PCA scores?: RMSECV \d+\.\d{4} with \d+ trees of depth \d, at best of 6 settings -->
<!-- expect: boosted trees on whole spectra: RMSECV \d+\.\d{4} -->
<!-- expect: \d+ % of what the trees explain is by PC\d+ -->
```js
// After SNV: PLS at its best and boosted trees at their best on PCA scores, then on whole spectra, on the same folds. Then which score the trees go by.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const validated = (...steps) => pw.crossValidate(pw.pipeline(pw.snv(), ...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const numComponents = Math.min(6, most);
const onScores = (o) => pw.pipeline(pw.snv(), pw.pca({ numComponents, solver: "auto" }), pw.gradientBoostingRegressor({ ...o, subsample: 0.5 }));
const { bestScore, bestParameters: best, bestEstimator } = await pw.gridSearch(onScores, { numTrees: [50, 200], maxDepth: [1, 2, 3] }, cal, folds);
print(`boosted trees on ${numComponents} PCA score${numComponents > 1 ? "s" : ""}: RMSECV ${bestScore.toFixed(4)} with ${best.numTrees} trees of depth ${best.maxDepth}, at best of 6 settings`);
const tenth = { ...best, subsample: 0.5, numPredictorsToSample: Math.ceil(cal.cols / 10) };
print(`boosted trees on whole spectra: RMSECV ${(await validated(pw.gradientBoostingRegressor(tenth))).rmse.toFixed(4)}`);
const gains = Array.from(bestEstimator.details.impurityImportance);
const total = gains.reduce((sum, gain) => sum + gain, 0);
const top = gains.indexOf(Math.max(...gains));
print(`${(100 * gains[top] / (total || 1)).toFixed(0)} % of what the trees explain is by PC${top + 1}`);
```

## GradientBoosting classification

- Title: gradient boosting for classes
- Stage: model
- Purpose: Classification by a sum of many small decision trees for each class, each made for what the trees before it still get wrong.
- Use it when: A class consists of several groups, or lies around another, so that no straight border parts it: with one class on both sides of the other, PLS-DA called 50 of 90 drawn samples right in cross-validation, boosted trees 79. Best with tens of variables, such as process data, band areas or PCA scores; their scale does not matter. predictStages() shows from one fit what every further stage does to the test samples; details.impurityImportance shows which variables the trees go by.
- Not when: Few samples, and classes that a straight border parts: of 40 beers in three groups by extract, LDA on six PCA scores called 19 to 25 right in cross-validation, depending on borders and folds, boosted trees 9 to 25, about as many as PLS-DA. That is with spread or random folds of groups of like size; with contiguous folds, in the order of the file, it was LDA 9 to 19, boosted trees 8 to 15, PLS-DA 14 to 20. Probabilities go to 0 and 1 with every stage: after 500, wrong calls still got 0.8 to 0.9. A sample of no known class gets one too. A class of few samples loses to the others. validationFraction holds out single samples, even where batches stay whole.
- Also called: gradient boosting, gradient boosting classifier, boosted trees, boosting, gbm, gbdt, xgboost, stochastic gradient boosting, decision trees, ensemble, machine learning, identification, log loss, cross-entropy, early stopping, variable importance, feature importance
- Needs: classes
- Script name: gradientBoostingClassifier
- Compare with: RandomForest classification, DiscriminantAnalysis, PLSDA, KNN classification, SIMCA
- Evidence: boosting_reference.json#cases[beer in thirds]; trees_patworks.json#cases.boostedClasses
- Time: 45 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numTrees | Stages: in each every class gets a tree, two classes share one. More make the probabilities surer, not righter: choose it by cross-validation, or let validationFraction end them | | 30 to 100 |
| learningRate | How much of each tree is added, above 0 and at most 1. Half of it needs about twice the stages | | 0.1 |
| maxDepth | Most splits from the root to a leaf: 1 lets no variable act through another, 2 lets pairs do; null is no limit | splits | 1 to 3 |
| minLeafSize | Fewest samples at the end of a branch. Larger is smoother, and keeps the probabilities further from 0 and 1 | samples | 1 |
| maxNumSplits | Most splits in a tree; null is no limit | splits | null |
| numPredictorsToSample | Variables that each split may choose from, drawn anew each time: "all", or a number. Fewer make the trees more different from each other, and are faster on spectra | variables | "all"; a tenth of a spectrum |
| subsample | Share of the samples that the trees of a stage are made from, drawn anew each time without replacement; a small class can be missing from it | | 1 |
| numBins | How finely a variable is cut: at most this many steps of equal numbers of samples; null allows a cut between any two samples | | 256 |
| validationFraction | Share of the samples of every class that no tree learns from: what the model thinks of them says when to stop. They are single samples, also where batches are kept whole | | 0; 0.2 with more than 100 samples |
| numIterationsNoChange (only with validationFraction: 0.2) | Stages without a smaller loss of the samples held out before it stops; those up to the least loss are kept | | 10 |

<!-- expect: \d+ spectra; the largest class for all of them: \d+ right; PLS-DA: \d+ at best with 1 to \d components? -->
<!-- expect: boosted trees on \d PCA scores?: \d+ right with depth 1, \d+ with 2, \d+ with 3; on whole spectra \d+|cannot be judged on these folds: one of the training sets holds a single class -->
<!-- expect: \d+ % after 10 stages, \d+ % after 50 -->
```js
// After SNV: boosted trees on PCA scores and on whole spectra beside PLS-DA, in cross-validation. Then how sure such a model is of what it was made from.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const right = async (...steps) => (await validated(...steps)).predictions.labels.filter((label, i) => label === cal.classes[i]).length;
const { foldIds } = await validated(pw.plsda({ components: 1 }));
const training = cal.rows - Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length)); // the smallest training set
const most = Math.max(1, Math.min(6, cal.cols - 1, training - 1));
const pls = await Promise.all(Array.from({ length: most }, (_, k) => right(pw.plsda({ components: k + 1 }))));
const common = Math.max(...cal.classes.map((name) => cal.classes.filter((other) => other === name).length));
print(`${cal.rows} spectra; the largest class for all of them: ${common} right; PLS-DA: ${Math.max(...pls)} at best with 1 to ${most} component${most > 1 ? "s" : ""}`);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
const scores = pw.pca({ numComponents: most, solver: "auto" });
const boosted = (maxDepth, more) => pw.gradientBoostingClassifier({ numTrees: 50, maxDepth, ...more });
if (foldIds.some((fold) => new Set(cal.classes.filter((_, i) => foldIds[i] !== fold)).size < 2)) print("boosted trees cannot be judged on these folds: one of the training sets holds a single class");
else {
  const [one, two, three] = [await right(scores, boosted(1)), await right(scores, boosted(2)), await right(scores, boosted(3))];
  const direct = await right(boosted(2, { subsample: 0.5, numPredictorsToSample: Math.ceil(cal.cols / 10) })); // sooner than all variables, and often no worse
  print(`boosted trees on ${most} PCA score${most > 1 ? "s" : ""}: ${one} right with depth 1, ${two} with 2, ${three} with 3; on whole spectra ${direct}`);
}
const { details } = await pw.pipeline(scores, boosted(2)).fit(spectra);
const sure = (stages) => (100 * Math.exp(-details.trainLoss[stages - 1])).toFixed(0);
print(`the calibration gets its own class with a probability of ${sure(10)} % after 10 stages, ${sure(50)} % after 50: no measure of new samples`);
```

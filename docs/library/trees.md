# Random forests

## RandomForest regression

- Title: random forest for a number
- Stage: model
- Purpose: Regression by the mean of many decision trees, each grown on its own random draw of the calibration and split at thresholds of single variables.
- Use it when: Tens of variables, such as process data, band areas or PCA scores, act through thresholds and through each other, so that no straight relation fits. Their scale does not matter, and useless ones do little harm. Each tree leaves out about a third of the samples: predicting those gives an error without a cross-validation (details.oobError), and shows which variables matter. It needs little tuning. Try it beside PLS to see if there is more than a straight relation to find.
- Not when: You have whole spectra and a straight relation: on beer its error was 1.6 to 1.8 times that of PLS in cross-validation and more than twice on the test samples. A prediction is a mean of calibration values, so high contents come out too low, low ones too high, and none lies outside the calibration. With replicates or several scans of a batch the out-of-bag error is too good: cross-validate with whole batches. Neighbouring wavelengths share their importance, and another seed can name others.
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
- Use it when: A class lies between others or consists of several groups, so that PLS-DA cannot part it: of 40 beers with low, middle and high extract, PLS-DA called 15 right in cross-validation, the forest 34. Best with tens of variables, such as process data, band areas or PCA scores; their scale does not matter. The samples that each tree leaves out give an error without a cross-validation (details.oobError), and show which samples are taken for another class (oobLabels). predict() gives the share of the votes for every class.
- Not when: Few samples and classes that a straight border parts: on the same beers LDA on six PCA scores called 19 of 20 test samples right, the forest 16. A sample of no known class still gets one; SIMCA can say none. A class of few samples loses votes to the others, and there are no weights against it. The share of the votes is no probability for routine. With replicates or several scans of a batch the out-of-bag error is too good: cross-validate with whole batches.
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

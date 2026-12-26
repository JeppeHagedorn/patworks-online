# Random forests

## RandomForest regression

- Title: random forest for a number
- Stage: model
- Purpose: Regression by the mean of many decision trees, each grown on its own random draw of the calibration and split at thresholds of single variables.
- Use it when: Tens of variables, such as process data, band areas or PCA scores, act through thresholds and through each other, so that no straight relation fits. Their scale does not matter, and useless ones do little harm. Each tree leaves out about a third of the samples: predicting those gives an error without a cross-validation (details.oobError), and shows which variables matter. It needs little tuning. Try it beside PLS to see if there is more than a straight relation to find.
- Not when: You have whole spectra and a straight relation: on beer its error was 1.7 times that of PLS in cross-validation and 2.3 times on the test samples. A prediction is a mean of calibration values, so high contents come out too low, low ones too high, and none lies outside the calibration. With replicates or several scans of a batch the out-of-bag error is too good: cross-validate with whole batches. Neighbouring wavelengths share their importance, and another seed can name others.
- Also called: random forest, random forest regressor, forest model, decision tree, decision trees, regression tree, cart, bagging, ensemble, machine learning, nonlinear, thresholds, out of bag, oob, variable importance, feature importance
- Needs: response
- Script name: randomForestRegressor
- Compare with: PLS, KNN regression, LSSVM, KernelPLS
- Evidence: trees_reference.json#forests[beer]; trees_patworks.json#cases.response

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
// Change the scores, minLeafSize and numPredictorsToSample.
const validated = (...steps) => pw.crossValidate(pw.pipeline(pw.snv(), ...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const numComponents = Math.min(6, most);
const forest = pw.randomForestRegressor({ minLeafSize: 3 });
print(`random forest on ${numComponents} PCA score${numComponents > 1 ? "s" : ""}: RMSECV ${(await validated(pw.pca({ numComponents }), forest)).rmse.toFixed(4)}`);
print(`random forest on whole spectra: RMSECV ${(await validated(forest)).rmse.toFixed(4)}`);
const { details, outputAxis } = await pw.pipeline(pw.snv(), pw.randomForestRegressor({ minLeafSize: 3, permutationImportance: true })).fit(cal);
const worth = Array.from(details.oobPermutationImportance);
const top = worth.indexOf(Math.max(...worth));
print(`out-of-bag error ${details.oobError.toFixed(4)}, from one fit; most useful at ${Number(outputAxis[top].toPrecision(6))} ${cal.axisUnit}`);
```

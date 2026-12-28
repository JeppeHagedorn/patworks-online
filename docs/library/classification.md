# Classification

## DiscriminantAnalysis

- Title: Classification by LDA, QDA or regularised
- Stage: model
- Purpose: Separates classes by their means and covariances.
- Use it when: Every sample belongs to one of a few known classes and you have few inputs: peak areas, band ratios, or the scores of a PCA that stands before it in the pipeline. LDA is the first choice: all classes share one covariance. QDA lets each class have its own, so it needs many more samples in every class than inputs; pooling and regularization lie in between. Every direction is weighed by its spread within the classes, which PLS-DA does not do.
- Not when: You give it whole spectra: with more wavelengths than samples it names every calibration sample correctly, even when the class names are dealt out at random, and only cross-validation shows it. A sample of no known class still gets one, often with a probability near 1; where that can happen, use SIMCA. PCA keeps the largest variation, which need not separate the classes, so compare several numbers of components.
- Also called: lda, qda, rda, linear discriminant analysis, quadratic, fisher, pca-lda, classification
- Needs: classes
- Compare with: PLSDA, SIMCA, KNN classification
- Evidence: classifiers_patworks.json#properties.fisher; classifiers_reference.json#da[beer SNV, linear (shrunk)]; classifiers_reference.json#crossValidation[beer SNV LDA (shrunk)]
- Time: 32 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| type | "linear": one covariance for all classes (LDA). "quadratic": one for each (QDA) | | "linear" |
| pooling (only with type: "quadratic") | From 0 to 1: from each class's own covariance to the common one, which is LDA | | 0.5, when a class has few samples |
| regularization | From 0 to 1: from the covariance as it is to the same spread in all directions. Where 0 cannot be calculated, the least that can is taken | | 0; more when classes are small |
| priors | How common each class is: "empirical" as in the calibration, "uniform" all the same, or one number for each class in the order of the alphabet | | the shares you expect in routine, such as [0.9, 0.1]; "uniform" when you do not know them |

<!-- expect: \d+ spectra; the largest class for all of them: \d+ right -->
<!-- expect: \d components?: PLS-DA \d+ right, LDA on PCA scores \d+, QDA on PCA scores \d+|cannot be judged on these folds: one of the training sets holds a single class -->
<!-- expect: LDA on whole spectra \(\d+ of \d+ channels\): \d+ right in the calibration, (\d+|unknown) in cross-validation -->
```js
// After SNV: LDA and QDA on PCA scores beside PLS-DA, in cross-validation. The highest of so many tries is a little too good.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const spectra = pw.preprocess(cal, [pw.snv()]);
const right = ({ labels }) => labels.filter((label, i) => label === cal.classes[i]).length;
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const { foldIds } = await validated(pw.plsda({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
print(`${cal.rows} spectra; the largest class for all of them: ${Math.max(...cal.classes.map((name) => cal.classes.filter((other) => other === name).length))} right`);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
const single = foldIds.some((fold) => new Set(cal.classes.filter((_, i) => foldIds[i] !== fold)).size < 2);
if (single) print("LDA and QDA cannot be judged on these folds: one of the training sets holds a single class");
else for (const k of new Set([2, 4, 6].map((k) => Math.min(k, most)))) {
  const scores = pw.pca({ numComponents: k, solver: "auto" }); // "auto": the same scores, much sooner on large studies
  const models = [[pw.plsda({ components: k })], [scores, pw.discriminantAnalysis()], [scores, pw.discriminantAnalysis({ type: "quadratic" })]];
  const [pls, lda, qda] = await Promise.all(models.map(async (steps) => right((await validated(...steps)).predictions)));
  print(`${k} component${k > 1 ? "s" : ""}: PLS-DA ${pls} right, LDA on PCA scores ${lda}, QDA on PCA scores ${qda}`);
}
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this takes minutes otherwise
const channels = Array.from({ length: Math.ceil(cal.cols / every) }, (_, k) => k * every);
const direct = [pw.selectFeatures({ features: channels }), pw.discriminantAnalysis()];
const known = right(await (await pw.pipeline(...direct).fit(spectra)).predict(spectra));
print(`LDA on whole spectra (${channels.length} of ${cal.cols} channels): ${known} right in the calibration, ${single ? "unknown" : right((await validated(...direct)).predictions)} in cross-validation`);
```

## KNN classification

- Title: k-NN classification
- Stage: model
- Purpose: Gives a sample the class of its nearest spectra.
- Use it when: You want a baseline without a formula, or a class consists of several separate groups, such as a material from three suppliers, which one mean cannot describe. You can show the samples a decision comes from: neighbors(dataset) of the fitted pipeline names them. A better model should beat it under the same folds.
- Not when: The classes differ in a small feature: what varies most in the spectra, such as scatter or water, decides who is near. The scores of a PCA with the distance "mahalanobis" give each direction the same say. A material that is in no class still gets one. If other scans of the same sample or batch are among the neighbours, it finds the sample, not the class; keep them in one fold. A class with many samples wins votes by its number.
- Also called: knn, nearest neighbour, nearest neighbor, library search, identification, similarity
- Needs: classes
- Compare with: DiscriminantAnalysis, PLSDA, SIMCA, KNN regression
- Evidence: classifiers_patworks.json#knn; classifiers_reference.json#knn[beer SNV, k 3]; classifiers_reference.json#crossValidation[beer SNV k-NN 3]
- Time: 25 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| neighbors | How many of the nearest spectra vote. If classes have the same number of votes, the nearest decides. Scans of one sample vote one by one: average them first, or take as many times more | spectra | 3, then 1 and 5 |
| distance | "euclidean" compares the spectra point by point; "cosine" ignores their size, and after SNV gives the same neighbours; "mahalanobis" counts every direction by its variation and suits a few channels or PCA scores | | "euclidean" on spectra, "mahalanobis" on PCA scores |
| distanceWeight | "equal", or the nearest count more: "inverse" of the distance, "squaredinverse" of its square | | "equal" |
| scale | Divides each channel by its SD before the distances | | false |
| regularization (only with distance: "mahalanobis") | From 0 to 1: from the full covariance to none. Where 0 cannot be calculated, the least that can is taken | | 0 |

<!-- expect: \d+ spectra; the largest class for all of them: \d+ right; PLS-DA: \d+ at best with 1 to \d components? -->
<!-- expect: 1 nearest: \d+ right on whole spectra, \d+ on \d PCA scores? -->
```js
// After SNV: the class of the nearest spectra, on whole spectra and on PCA scores, in cross-validation.
// All of these are tries, so the highest number is a little too good.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const spectra = pw.preprocess(cal, [pw.snv()]);
const validated = (...steps) => pw.crossValidate(pw.pipeline(...steps), spectra, folds);
const right = async (...steps) => (await validated(...steps)).predictions.labels.filter((label, i) => label === cal.classes[i]).length;
const { foldIds } = await validated(pw.plsda({ components: 1 }));
const training = cal.rows - Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length)); // the smallest training set
const most = Math.max(1, Math.min(4, cal.cols - 1, training - 1));
const pls = await Promise.all(Array.from({ length: most }, (_, k) => right(pw.plsda({ components: k + 1 }))));
const common = Math.max(...cal.classes.map((name) => cal.classes.filter((other) => other === name).length));
print(`${cal.rows} spectra; the largest class for all of them: ${common} right; PLS-DA: ${Math.max(...pls)} at best with 1 to ${most} component${most > 1 ? "s" : ""}`);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
for (const neighbors of new Set([1, 3, 5, 9].map((k) => Math.min(k, training)))) {
  const onScores = await right(pw.pca({ numComponents: most, solver: "auto" }), pw.knn({ neighbors, distance: "mahalanobis" }));
  print(`${neighbors} nearest: ${await right(pw.knn({ neighbors }))} right on whole spectra, ${onScores} on ${most} PCA score${most > 1 ? "s" : ""}`);
}
```

## PLSDA

- Title: PLS-DA
- Stage: model
- Purpose: Classification through PLS on the class memberships.
- Use it when: Every sample belongs to one of a few known classes, you have whole spectra, and you want one model with loadings to look at (latentVariables in a script, with the coefficients of each class). PLS looks for the directions that separate the classes; a sample gets the class whose mean score is nearest. Choose the number of components by cross-validation, with all scans of a sample in one fold, and count the errors of each class.
- Not when: A sample may be of none of the classes: it gets one all the same; use SIMCA. The Q residual misses a blend of them. The classes are parts of a number, such as low and high content: predict the number with PLS and cut that. The distance to the class means is a plain one, so the components with the largest scores decide, and later ones may change nothing; where a small feature separates the classes, compare discriminant analysis on PCA scores. The probabilities are distances in other words.
- Also called: pls-da, plsda, discriminant analysis, classes, classification, supervised
- Needs: classes
- On the page: model
- Compare with: DiscriminantAnalysis, SIMCA, KNN classification, PLS, plsdaPathSearch
- Evidence: plsda_patworks.json#plsda.threeClasses; plsda_reference.json#models[beer SNV, centred, 5 LV]

## SIMCA

- Title: SIMCA
- Stage: model
- Purpose: One PCA model per class; a sample may fit one class, several or none.
- Use it when: You must be able to say "this is none of the known materials", as in identity tests.
- Not when: The classes overlap and every sample must get a class; PLS-DA or discriminant analysis separate them better.
- Also called: class model, identity, authentication, soft independent modelling, raw material identification, authenticity, one class, class modelling
- Needs: classes
- Compare with: PLSDA, DiscriminantAnalysis, classScores
- Evidence: classifiers_patworks.json#simca; classifiers_reference.json#crossValidation[beer SNV SIMCA 2 PCs]
- Time: 5 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| components | Components of each class model; one number, or one per class | components | 2, then compare |
| confidence | Share of a class that its limits should accept | | 0.95 |
| scale | Divides each wavelength by its standard deviation within the class | | false for spectra |
| rule | Which limits a sample must meet: T2, Q, both, or their combined distance | | "both" |
| predictionRule | "strict": a class only when exactly one accepts. "mostprobable": always the nearest class | | "strict" |

<!-- expect: cross-validated: \d+ of \d+ in the right class only, \d+ in none or several|these folds cannot judge it: .*at least three training rows -->
```js
// How many samples does exactly the right class accept, when they were not in the class models?
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 1 })), cal, folds);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.simca({ components: 2 })), cal, folds).catch(({ message }) => print(`these folds cannot judge it: ${message}`));
const given = cv?.predictions.labels ?? [], right = given.filter((label, i) => label === cal.classes[i]).length, none = given.filter((label) => label === null).length;
if (cv) print(`cross-validated: ${right} of ${cal.rows} in the right class only, ${none} in none or several`);
```

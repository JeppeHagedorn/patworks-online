# Support vector machines

## SVR

- Title: support vector regression
- Stage: model
- Purpose: Regression for curved relations that lets small errors be and counts large ones by their size, not its square.
- Use it when: The relation is curved, or a few reference values may be wrong: each sample can pull at the model only as hard as boxConstraint allows. Put PCA in front, with about as many scores as PLS needs components, then tune boxConstraint and the kernel by cross-validation. Several responses get a machine each and share the options; where one needs others, fit it alone.
- Not when: You give it whole spectra with the defaults: much worse than PLS on beer. Three numbers must be tuned together (boxConstraint, epsilon, kernelScale), and the best of many tries looks better than it is: on 6 scores of beer the RMSECV was a tenth lower than that of PLS at its best, the error on the test samples a tenth higher. Keep samples aside to judge it. Far outside the calibration the rbf kernel gives one constant, without a warning. PLS is quicker and easier to explain.
- Also called: support vector machine regression, svm, svm regressor, support vector regressor, svr, epsilon svr, nu svr, nonlinear, nonlinear model, rbf, kernel, machine learning
- Needs: response
- Compare with: LSSVM, PLS, KernelPLS, HuberPLS
- Evidence: svm_reference.json#beer.regression; svm_patworks.json#line
- Time: 38 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| type | What sets the tube, within which an error costs nothing: "epsilon" its width, "nu" the share of samples outside it | | "epsilon" |
| boxConstraint | Price of an error outside the tube. Larger follows the calibration more closely, wrong references too, and takes more steps | | 1, 10 and 100; go on where the last is best and maxIterations suffices |
| epsilon (only with type: "epsilon") | Half the width of the tube. Near the error of the reference method is a good size | SD of the response | 0.1 |
| nu (only with type: "nu") | At most this share of the samples lies outside the tube, and at least this share carries the model | share, above 0 to 1 | 0.5 |
| kernel | "linear" gives a straight relation; "rbf" follows any smooth curve; "polynomial" one of the given degree; "sigmoid" is rarely of use for spectra | | "linear" and "rbf", to see if a curve helps |
| kernelScale | Width of the kernel: how far apart two samples may be and still count as alike. "auto" is 0.7 times the median distance between two calibration samples. Larger is smoother | units of what reaches the model, in SDs with scale: true | "auto", then half and twice that width (details.fittedKernelScale) |
| degree (only with kernel: "polynomial") | Degree of the polynomial | | 2 |
| coef0 | Constant in "polynomial" and "sigmoid"; the other kernels have none | | 1 |
| scale | Divides each variable by its SD first. On scores this makes small components count as much as large ones | | true; false for whole spectra after SNV |
| tolerance | When the solver stops: the largest error left in its conditions. Smaller changes the predictions little | SD of the response | 0.001 |
| maxIterations | Most steps of the solver. You are warned when it stops there, in a cross-validation or search too: what it says then can be far off, so raise this | steps | 100000 |
| cacheSizeMB | Memory for the kernel. Less is slower with thousands of samples; the result is the same within the tolerance | MB | 128 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: SVR on \d scores?, rbf: penalty 1 \d+\.\d{4}, 10 \d+\.\d{4}, 100 \d+\.\d{4} -->
<!-- expect: \d+ of \d+ samples carry the model; the errors of the others are at most \d+\.\d+ -->
```js
// After SNV: SVR on the scores of a PCA, straight and curved, at three penalties, and PLS at its best on the same folds.
// The lowest of so many tries is a little too good. Change the scores, the penalties and, in svr(), epsilon and kernelScale.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const spectra = pw.preprocess(cal, [pw.snv()]);
const withPls = (components) => pw.crossValidate(pw.pipeline(pw.pls({ components })), spectra, folds);
const { foldIds } = await withPls(1);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = await withPls(most);
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const numComponents = Math.min(6, most);
const scores = (samples) => pw.fitSteps([pw.pca({ numComponents, solver: "auto" })], samples);
const penalties = [1, 10, 100];
const models = ["linear", "rbf"].flatMap((kernel) => penalties.map((boxConstraint) => pw.svr({ kernel, boxConstraint })));
const [squares, unfinished] = [models.map(() => 0), models.map(() => 0)];
for (const fold of new Set(foldIds)) {
  const [rest, part] = [(f) => f !== fold, (f) => f === fold].map((test) => spectra.take(foldIds.map((_, i) => i).filter((i) => test(foldIds[i]))));
  const pca = await scores(rest); // learned without the part that is left out, once for all the models
  const [known, left] = [await pca.transform(rest), await pca.transform(part)];
  for (const [k, model] of models.entries()) {
    const fitted = await pw.pipeline(model).fit(known);
    (await fitted.predict(left)).values.forEach((value, i) => (squares[k] += (value - part.y[i]) ** 2));
    if (!fitted.details.converged) unfinished[k]++;
  }
}
["linear", "rbf"].forEach((kernel, k) => print(`SVR on ${numComponents} score${numComponents > 1 ? "s" : ""}, ${kernel}: penalty ${penalties.map((penalty, i) => `${penalty} ${Math.sqrt(squares[penalties.length * k + i] / cal.rows).toFixed(4)}`).join(", ")}`));
models.forEach(({ kernel, boxConstraint }, k) => unfinished[k] && print(`${kernel}, penalty ${boxConstraint}: the solver stopped before it was done in ${unfinished[k]} of ${new Set(foldIds).size} folds; raise maxIterations before you trust that number`));
const { details, warnings } = await pw.pipeline(pw.svr({ boxConstraint: 10 })).fit(await (await scores(spectra)).transform(spectra));
print(`rbf, penalty 10: ${details.coefficients.length} of ${cal.rows} samples carry the model; the errors of the others are at most ${details.fittedEpsilon.toPrecision(3)}`);
warnings.forEach((warning) => print(warning));
```

## SVMDA

- Title: support vector classification
- Stage: model
- Purpose: Draws the boundary between two classes from the samples next to it alone, with the widest margin, for each pair of classes.
- Use it when: The classes touch or are bent around each other, so that their means and spreads say too little. Samples deep inside their class do not count, so a class may be long or lie in several groups. Put PCA in front, then tune boxConstraint and the kernel by cross-validation. On beer with three classes that touch, a straight boundary on 5 scores named 15 or 16 of 20 test samples correctly, LDA 12 and PLS-DA 7 or 8.
- Not when: LDA or PLS-DA does as well: they say why, and have less to tune. The best of many tries looks too good: on beer the winner of the cross-validation (rbf, 29 of 40) named 13 or 14 of 20 test samples, the defaults 16. A sample of no known class still gets one: use SIMCA where that can happen. Probabilities are rough with few samples: on beer another seed moved them by up to 0.16, and for up to two test samples the most probable class was not their label.
- Also called: svm, svm classification, svm classifier, svc, svm-da, support vector machine, support vector classifier, c-svc, nu-svc, one vs one, kernel, rbf, machine learning, classification, class probabilities
- Needs: classes
- Compare with: DiscriminantAnalysis, PLSDA, KNN classification, SIMCA
- Evidence: svm_reference.json#beer.classes; svm_reference.json#threeClouds.cases; svm_patworks.json#classifiers.threeClasses
- Time: 18 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| type | What the margin costs: "c" a price for each sample inside it or on the wrong side, "nu" limits the share of such samples | | "c" |
| boxConstraint (only with type: "c") | That price. Larger follows the calibration more closely, wrong labels too | | 1, 10 and 100; go on where the last is best |
| classWeights (only with type: "c") | Multiplies the price for each class: null leaves it, "balanced" makes a small class count as much as a large one, or one number for each class in the order of fitted.classes (capitals before small letters, numbers by size) | | null; "balanced" when a class is small and matters as much |
| nu (only with type: "nu") | At most this share of the samples of a pair lies inside the margin, and at least this share draws the boundary. At most twice the share of the smaller class. Where the classes overlap more than it allows there is no margin, and the labels mean nothing: you are warned, so raise it | share, above 0 to 1 | 0.5 |
| kernel | "linear" gives a straight boundary; "rbf" one of any smooth shape; "polynomial" one of the given degree; "sigmoid" is rarely of use for spectra | | "linear" and "rbf", to see if a curve helps |
| kernelScale | Width of the kernel: how far apart two samples may be and still count as alike. "auto" is 0.7 times the median distance between two calibration samples. Larger is smoother | units of what reaches the model, in SDs with scale: true | "auto", then half and twice that width (details.fittedKernelScale) |
| degree (only with kernel: "polynomial") | Degree of the polynomial | | 2 |
| coef0 | Constant in "polynomial" and "sigmoid"; the other kernels have none | | 1 |
| probability | Adds class probabilities to predict(). They are learned from samples left out of five further fits of every machine, so fitting takes longer; the labels stay the same, and the most probable class can be another | | false |
| seed (only with probability: true) | Which samples are left out together | | 2300 |
| solver | How the solution is found. Both find the best one, but at a small price more than one boundary can be best, and a sample near it can get another label. "platt" is for type "c" alone | | "auto" |
| scale | Divides each variable by its SD first. On scores this makes small components count as much as large ones | | true; false for whole spectra after SNV |
| tolerance | When the solver stops: the largest error left in its conditions | | 0.001 |
| maxIterations | Most steps of the solver for a pair of classes. You are warned when it stops there, in a cross-validation too: what it says then can be far off, so raise this | steps | 100000 |
| cacheSizeMB | Memory for the kernel. Less is slower with thousands of samples; the result is the same within the tolerance | MB | 128 |

<!-- expect: \d+ spectra; the largest class for all of them: \d+ right; PLS-DA: \d+ at best with 1 to \d components? -->
<!-- expect: SVMDA, rbf: price 1 \d+, price 10 \d+, price 100 \d+ right|cannot be judged on these folds: one of the training sets holds a single class -->
```js
// After SNV: SVMDA on the scores of a PCA, straight and curved, at three prices, beside LDA and PLS-DA, in cross-validation.
// The highest of so many tries is a little too good. Change the scores, the prices and, in svmda(), kernelScale.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const spectra = pw.preprocess(cal, [pw.snv()]);
const plsda = (components) => pw.crossValidate(pw.pipeline(pw.plsda({ components })), spectra, folds);
const { foldIds } = await plsda(1);
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(5, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const common = Math.max(...cal.classes.map((name) => cal.classes.filter((other) => other === name).length));
const pls = Math.round(Math.max(...(await plsda(most)).curve.accuracy) * cal.rows);
print(`${cal.rows} spectra; the largest class for all of them: ${common} right; PLS-DA: ${pls} at best with 1 to ${most} component${most > 1 ? "s" : ""}`);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
const prices = [1, 10, 100];
const models = [pw.discriminantAnalysis(), ...["linear", "rbf"].flatMap((kernel) => prices.map((boxConstraint) => pw.svmda({ kernel, boxConstraint })))];
const right = models.map(() => 0);
const parts = [...new Set(foldIds)].map((fold) => [(f) => f !== fold, (f) => f === fold].map((test) => spectra.take(foldIds.map((_, i) => i).filter((i) => test(foldIds[i])))));
const scores = (samples) => pw.fitSteps([pw.pca({ numComponents: most, solver: "auto" })], samples);
if (parts.some(([rest]) => new Set(rest.classes).size < 2)) print("LDA and SVMDA cannot be judged on these folds: one of the training sets holds a single class");
else {
  for (const [rest, part] of parts) {
    const pca = await scores(rest); // learned without the part that is left out, once for all the models
    const [known, left] = [await pca.transform(rest), await pca.transform(part)];
    for (const [k, model] of models.entries()) right[k] += (await (await pw.pipeline(model).fit(known)).predict(left)).labels.filter((label, i) => label === part.classes[i]).length;
  }
  print(`On ${most} PCA score${most > 1 ? "s" : ""}: LDA ${right[0]} right`);
  ["linear", "rbf"].forEach((kernel, k) => print(`SVMDA, ${kernel}: ${prices.map((price, i) => `price ${price} ${right[1 + prices.length * k + i]}`).join(", ")} right`));
}
if (new Set(cal.classes).size > 1) {
  const { details, warnings } = await pw.pipeline(pw.svmda({ kernel: "rbf", boxConstraint: 10 })).fit(await (await scores(spectra)).transform(spectra));
  const used = new Set(details.binaryModels.flatMap(({ supportIndices }) => supportIndices));
  print(`rbf, price 10: ${used.size} of ${cal.rows} spectra draw the boundaries between ${details.classPairs.map((pair) => pair.join(" and ")).join(", ")}`);
  warnings.forEach((warning) => print(warning));
}
```

## OneClassSVM

- Title: boundary around the calibration
- Stage: explore
- Purpose: Draws a boundary around the calibration spectra, of any shape, and says which samples are outside.
- Use it when: Good samples form several groups or a bent cloud (products, process states), so that one T² limit is too wide between them. Put PCA in front, with few scores, and choose the width of the kernel so that good samples that were left out stay inside. The score says how far out a sample is, but with the rbf kernel it levels off at 1: a sample somewhat outside and an entirely foreign one can have the same.
- Not when: You count on nu. With the automatic width 4 to 9 of the 40 calibration samples of beer were outside, not 2 (many lie on the boundary itself), and 7 good ones when left out; three times as wide, 1 to 3 and 3. Whole spectra are worse: 30 of 40 left out. It sees only the scores: a foreign band that Q finds can stay inside, so look at Q too. For one round cloud T² and Q do as well. Nothing cross-validates it, as it predicts no value.
- Also called: one class svm, ocsvm, support vector data description, svdd, novelty detection, outlier detection, anomaly, abnormal samples, svm, unsupervised, applicability domain
- Needs: response
- Compare with: HotellingT2, QResiduals, SIMCA, BatchMonitor
- Evidence: svm_reference.json#beer.oneClass; svm_reference.json#cloud.cases
- Time: 6 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| nu | Share of the calibration samples that may lie outside; at least this share makes the boundary. With a narrow kernel many more lie on the boundary itself, and some of those count as outside | share, above 0 to 1 | 0.05 |
| kernel | "rbf" follows any shape; the others draw a boundary that is open or passes through, and are rarely of use here. "linear" finds none where the data are centred, as by scale: true or pca(): you are warned | | "rbf" |
| kernelScale | Width of the kernel: how far apart two samples may be and still count as alike. "auto" is 0.7 times the median distance between two calibration samples. Larger is smoother and wider | units of what reaches the model, in SDs with scale: true | 3 times the automatic width (details.fittedKernelScale) |
| degree (only with kernel: "polynomial") | Degree of the polynomial | | 2 |
| coef0 | Constant in "polynomial" and "sigmoid"; the other kernels have none | | 1 |
| scale | Divides each variable by its SD first. On scores this makes small components count as much as large ones | | true |
| tolerance | When the solver stops. Samples on the boundary itself fall on either side by less than this | | 0.001 |
| maxIterations | Most steps of the solver. You are warned when it stops there (details.convergence) | steps | 100000 |
| cacheSizeMB | Memory for the kernel. Less is slower with thousands of samples; the result is the same within the tolerance | MB | 128 |

<!-- expect: automatic width \d+\.\d+, nu 0\.05: \d+ of \d+ calibration samples outside; when left out, \d+ -->
<!-- expect: 3 times as wide, nu 0\.05: \d+ of \d+ calibration samples outside; when left out, \d+ -->
```js
// After SNV, on the scores of a PCA: how many calibration samples are outside of the boundary they make, and how many when they are left out.
// Here all are taken for good samples, so few should be. When many of those left out are, the boundary is too narrow.
const spectra = pw.preprocess(cal, [pw.snv()]);
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), spectra, folds);
const rows = (test) => foldIds.map((_, i) => i).filter((i) => test(foldIds[i]));
const parts = [...new Set(foldIds)].map((fold) => [rows((f) => f !== fold), rows((f) => f === fold)].map((part) => spectra.take(part)));
const most = Math.min(cal.cols, ...parts.map(([rest]) => rest.rows)) - 1; // the smallest training set, less one
const numComponents = Math.max(1, Math.min(4, most));
const scores = (samples) => pw.fitSteps([pw.pca({ numComponents, solver: "auto" })], samples);
const own = await (await scores(spectra)).transform(spectra);
const apart = []; // [the samples that make the boundary, those left out], on scores learned without them
for (const [rest, part] of parts) {
  const pca = await scores(rest);
  apart.push([await pca.transform(rest), await pca.transform(part)]);
}
const boundary = (samples, options) => pw.pipeline(pw.oneClassSvm(options)).fit(samples);
const outside = ({ ids, labels }) => ids.filter((_, i) => labels[i] === -1);
const width = (await boundary(own, {})).details.fittedKernelScale;
for (const [name, kernelScale] of [[`automatic width ${width.toFixed(2)}`, width], ["3 times as wide", 3 * width]]) {
  for (const nu of [0.05, 0.2]) {
    const beyond = outside(await (await boundary(own, { nu, kernelScale })).predict(own));
    const left = [];
    for (const [rest, part] of apart) left.push(...outside(await (await boundary(rest, { nu, kernelScale })).predict(part)));
    print(`${name}, nu ${nu}: ${beyond.length} of ${cal.rows} calibration samples outside; when left out, ${left.length}${left.length && left.length < 6 ? ` (${left.join(", ")})` : ""}`);
  }
}
```

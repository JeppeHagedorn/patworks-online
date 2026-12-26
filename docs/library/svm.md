# Support vector machines

## SVR

- Title: support vector regression
- Stage: model
- Purpose: Regression for curved relations that lets small errors be and counts large ones by their size, not its square.
- Use it when: The relation is curved, or a few reference values may be wrong: each sample can pull at the model only as hard as boxConstraint allows. Put PCA in front, with about as many scores as PLS needs components, then tune boxConstraint and the kernel by cross-validation.
- Not when: You give it whole spectra with the defaults: much worse than PLS on beer. Three numbers must be tuned together (boxConstraint, epsilon, kernelScale), and the best of many tries looks better than it is: on 6 scores of beer the RMSECV was a tenth lower than that of PLS at its best, the error on the test samples a tenth higher. Keep samples aside to judge it. Far outside the calibration the rbf kernel gives one constant, without a warning. PLS is quicker and easier to explain.
- Also called: support vector machine regression, svm, svm regressor, support vector regressor, svr, epsilon svr, nu svr, nonlinear, nonlinear model, rbf, kernel, robust regression, machine learning
- Needs: response
- Compare with: LSSVM, PLS, KernelPLS, HuberPLS
- Evidence: svm_reference.json#beer.regression; svm_patworks.json#line

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| type | What sets the tube, within which an error costs nothing: "epsilon" its width, "nu" the share of samples outside it | | "epsilon" |
| boxConstraint | Price of an error outside the tube. Larger follows the calibration more closely, wrong references too | | 1, 10 and 100; go on where the last is best |
| epsilon (only with type: "epsilon") | Half the width of the tube. Near the error of the reference method is a good size | SD of the response | 0.1 |
| nu (only with type: "nu") | At most this share of the samples lies outside the tube, and at least this share carries the model | share, above 0 to 1 | 0.5 |
| kernel | "linear" gives a straight relation; "rbf" follows any smooth curve; "polynomial" one of the given degree; "sigmoid" is rarely of use for spectra | | "linear" and "rbf", to see if a curve helps |
| kernelScale | Width of the kernel: how far apart two samples may be and still count as alike. "auto" is 0.7 times the median distance between two calibration samples. Larger is smoother | units of what reaches the model, in SDs with scale: true | "auto", then half and twice that width (details.fittedKernelScale) |
| degree (only with kernel: "polynomial") | Degree of the polynomial | | 2 |
| coef0 | Constant in "polynomial" and "sigmoid"; the other kernels have none | | 1 |
| scale | Divides each variable by its SD first. On scores this makes small components count as much as large ones | | true; false for whole spectra after SNV |
| tolerance | When the solver stops: the largest error left in its conditions. Smaller changes the predictions little | SD of the response | 0.001 |
| maxIterations | Most steps of the solver. You are warned when it stops there (details.convergence) | steps | 100000 |
| cacheSizeMB | Memory for the kernel. Less is slower with thousands of samples; the result is the same within the tolerance | MB | 128 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: SVR on \d scores?, rbf: penalty 1 \d+\.\d{4}, 10 \d+\.\d{4}, 100 \d+\.\d{4} -->
<!-- expect: \d+ of \d+ samples carry the model; the errors of the others are at most \d+\.\d+ -->
```js
// After SNV: SVR on the scores of a PCA, straight and curved, at three penalties, and PLS at its best on the same folds.
// The lowest of so many tries is a little too good. Change the scores, the penalties and, in svr(), epsilon and kernelScale.
const validated = (...steps) => pw.crossValidate(pw.pipeline(pw.snv(), ...steps), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const largest = Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(10, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const numComponents = Math.min(6, most);
for (const kernel of ["linear", "rbf"]) {
  const errors = [];
  for (const boxConstraint of [1, 10, 100]) errors.push(`${boxConstraint} ${(await validated(pw.pca({ numComponents }), pw.svr({ kernel, boxConstraint }))).rmse.toFixed(4)}`);
  print(`SVR on ${numComponents} score${numComponents > 1 ? "s" : ""}, ${kernel}: penalty ${errors.join(", ")}`);
}
const { details, warnings } = await pw.pipeline(pw.snv(), pw.pca({ numComponents }), pw.svr({ boxConstraint: 10 })).fit(cal);
print(`rbf, penalty 10: ${details.coefficients.length} of ${cal.rows} samples carry the model; the errors of the others are at most ${details.fittedEpsilon.toPrecision(3)}`);
warnings.forEach((warning) => print(warning));
```

## OneClassSVM

- Title: boundary around the calibration
- Stage: explore
- Purpose: Draws a boundary around the calibration spectra, of any shape, and says which samples are outside.
- Use it when: Good samples form several groups or a bent cloud (products, process states), so that one T² limit is too wide between them. Put PCA in front, with few scores, and choose the width of the kernel so that good samples that were left out stay inside. The score says how far out a sample is.
- Not when: You count on nu. With the automatic width 7 of the 40 calibration samples of beer were outside, not 2, and 7 good ones when they were left out; three times as wide, 2 and 3. Whole spectra are worse: 30 of 40. It sees only what the scores show: a foreign band that Q finds can stay inside, so look at Q as well. For one round cloud T² and Q do the same and say why. Nothing cross-validates it, as it predicts no value.
- Also called: one class svm, ocsvm, support vector data description, svdd, novelty detection, outlier detection, anomaly, abnormal samples, svm, unsupervised, applicability domain
- Needs: response
- Compare with: HotellingT2, QResiduals, SIMCA, BatchMonitor
- Evidence: svm_reference.json#beer.oneClass; svm_reference.json#cloud.cases

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| nu | Share of the calibration samples that may lie outside; at least this share makes the boundary. With a narrow kernel many more lie on the boundary itself, and some of those count as outside | share, above 0 to 1 | 0.05 |
| kernel | "rbf" follows any shape; the others draw a boundary that is open or passes through, and are rarely of use here | | "rbf" |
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
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 1 })), cal, folds);
const rows = (test) => foldIds.map((_, i) => i).filter((i) => test(foldIds[i]));
const parts = [...new Set(foldIds)].map((fold) => [rows((f) => f !== fold), rows((f) => f === fold)].map((part) => cal.take(part)));
const most = Math.min(cal.cols, ...parts.map(([rest]) => rest.rows)) - 1; // the smallest training set, less one
const numComponents = Math.max(1, Math.min(4, most));
const fit = (samples, options) => pw.pipeline(pw.snv(), pw.pca({ numComponents }), pw.oneClassSvm(options)).fit(samples);
const outside = ({ ids, labels }) => ids.filter((_, i) => labels[i] === -1);
const width = (await fit(cal, {})).details.fittedKernelScale;
for (const [name, kernelScale] of [[`automatic width ${width.toFixed(2)}`, width], ["3 times as wide", 3 * width]]) {
  for (const nu of [0.05, 0.2]) {
    const own = outside(await (await fit(cal, { nu, kernelScale })).predict(cal));
    const left = [];
    for (const [rest, part] of parts) left.push(...outside(await (await fit(rest, { nu, kernelScale })).predict(part)));
    print(`${name}, nu ${nu}: ${own.length} of ${cal.rows} calibration samples outside; when left out, ${left.length}${left.length && left.length < 6 ? ` (${left.join(", ")})` : ""}`);
  }
}
```

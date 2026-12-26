# Support vector machines

## SVR

- Title: support vector regression
- Stage: model
- Purpose: Regression for curved relations that lets small errors be and counts large ones by their size, not its square.
- Use it when: The relation is curved, or a few reference values may be wrong: each sample can pull at the model only as hard as boxConstraint allows. Put PCA in front, with about as many scores as PLS needs components, then tune boxConstraint and the kernel by cross-validation. On beer, on 6 scores after SNV, the error in cross-validation was about a tenth lower than that of PLS at its best.
- Not when: You give it whole spectra and take the defaults: on beer that was much worse than PLS. Three numbers are to be tuned together (boxConstraint, epsilon, kernelScale), and the best of many tries looks better than it is, so keep samples aside to judge it. Far outside the calibration the rbf kernel falls back to one constant, without a warning. It gives no uncertainty for a prediction. PLS is quicker, easier to explain and the usual first choice.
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

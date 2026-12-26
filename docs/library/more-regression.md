# More regression models

## GaussianProcess

- Title: Gaussian process regression
- Stage: model
- Purpose: Follows any smooth relation and gives every prediction an error bar of its own.
- Use it when: The relation is curved, you have some tens to a few hundred samples, and it matters which predictions to trust: the interval is narrow near calibration samples and wide where there are none. Give it a few scores instead of spectra: a scatter correction, pca() with about 4 components, then this model. On whole beer spectra after SNV it predicts left-out samples better from 4 scores than PLS does with up to 10 components.
- Not when: The relation is straight: on beer from 1100 to 1328 nm PLS is better. You take the intervals on trust: they hold only if the model is right. On whole beer spectra 31 of 40 left-out samples lie in their 95 % interval, where 38 should. Count it on your own samples, as the example does; splitConformal() around this model needs no such assumption. Far from the calibration it predicts the calibration mean. ard: true with many scores fits chance. The time grows with the cube of the number of samples: 200 take a second, 800 half a minute.
- Also called: gp, gpr, kriging, nonlinear regression, bayesian, kernel, uncertainty, error bar, prediction interval, confidence interval, extrapolation
- Needs: response
- Compare with: LSSVM, KernelPLS, PLS, SplitConformalRegressor
- Evidence: regression_patworks.json#gaussianProcess.density; regression_reference.json#gaussianProcess.fixed; regression_reference.json#gaussianProcess.search
- Time: 13 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| kernel | How smooth the relation is: "squaredexponential" has no kinks at all, "matern52" is rougher and "matern32" rougher still | | "squaredexponential", then "matern52" |
| ard | Gives each variable a length scale of its own, so that a score that says nothing is left out | | true for up to 5 scores, false for more |
| lengthScale | How far a variable may move before the response is another; with ard: true also a list. The search starts here | SDs of the variable | "auto", the median distance between two samples over √2 |
| signalSD | How far the response strays from its mean. The search starts here | SDs of the response | "auto", 1 |
| noiseSD | The error of one reference value. The search starts here | SDs of the response | "auto", 0.1 |
| optimize | Searches the three numbers above that make the calibration most likely; false takes them as they are | | true |
| minNoiseSD (only with optimize: true) | The search takes no smaller error of the reference than this | SDs of the response | the SD of repeated reference analyses over the SD of the response |
| numRestarts (only with optimize: true) | Searches from random starts too, and keeps the best end. Each takes as long as the first | | 2; 5 with ard: true |
| scale | Divides each variable by its SD first | | true for scores |
| maxIterations (only with optimize: true) | Most steps of each search; you are told when they did not suffice | steps | 200 |
| tolerance (only with optimize: true) | How flat the likelihood must be to stop | | 1e-5 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: Gaussian process on \d+ scores?( of at most 200 samples)?: RMSECV \d+\.\d{4}, \d+ of \d+ samples in their 95 % interval \(± \d+\.\d+ on average\) -->
```js
// After SNV, a few scores of a PCA: the error, and how many of the samples left out lie in their own 95 % interval.
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const validated = (model) => pw.crossValidate(pw.pipeline(pw.snv(), model), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const training = [...new Set(foldIds)].map((fold) => foldIds.flatMap((other, i) => (other === fold ? [] : [i])));
const most = Math.max(1, Math.min(10, cal.cols - 1, Math.min(...training.map((rows) => rows.length)) - 1));
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const numComponents = Math.min(4, most);
for (const ard of [false, true]) {
  let [squares, inside, width] = [0, 0, 0];
  for (const rows of training) {
    const every = Math.ceil(rows.length / 200); // evenly spread: more samples take long
    const fitted = await pw.pipeline(pw.snv(), pw.pca({ numComponents }), pw.gaussianProcess({ ard })).fit(cal.take(rows.filter((_, k) => k % every === 0)));
    const left = cal.take(foldIds.flatMap((_, i) => (rows.includes(i) ? [] : [i])));
    const { values, lower, upper } = await fitted.predictInterval(left);
    left.y.forEach((y, i) => ((squares += (values[i] - y) ** 2), (inside += y >= lower[i] && y <= upper[i]), (width += (upper[i] - lower[i]) / 2)));
  }
  const model = ard ? "... with a length scale for each" : `Gaussian process on ${numComponents} score${numComponents > 1 ? "s" : ""}${training[0].length > 200 ? " of at most 200 samples" : ""}`;
  print(`${model}: RMSECV ${Math.sqrt(squares / cal.rows).toFixed(4)}, ${inside} of ${cal.rows} samples in their 95 % interval (± ${(width / cal.rows).toFixed(2)} on average)`);
}
if (!whole && new Set(cal.groups).size > 1) print("The folds divide batches: for a new batch the errors are too low and the intervals too narrow.");
```

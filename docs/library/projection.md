# Rotated, sparse and kernel PCA

## orthomax

- Title: varimax rotation of loadings
- Stage: explore
- Purpose: Turns the components of a PCA, PLS, PCR or PLS-DA so that each has large loadings at few wavelengths and small ones elsewhere.
- Use it when: You want to name components. PCA mixes the bands of several constituents into one loading, because it looks for the largest variation; a rotation deals the same variation out so that each component keeps to its own region. Nothing is lost: the components together describe the spectra as before, and a model predicts as before.
- Not when: You want the spectra of the constituents: the turned loadings are still at right angles to one another, with negative parts; MCR looks for spectra. The first component no longer holds the most. Another number of components gives other loadings, so choose it first, and leave the noisy ones out. The methods differ only where loadings differ in length: a PCA's do not, so all four give the same, unless normalize is true.
- Also called: varimax, quartimax, equamax, parsimax, factor rotation, rotate loadings, simple structure, interpretable loadings, turn factors, kaiser
- Needs: nothing
- Compare with: PCA, RotatedPCA, RotatedPredictor, SparsePCA, MCR
- Evidence: projection_patworks.json#rotations[two factors under quartimax reach the best of all angles]; projection_reference.json#rotations

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | What counts as simple. "varimax": every component large at few wavelengths. "quartimax": every wavelength on few components, so that one may gather nearly all. "equamax" and "parsimax" lie further to the other side, and even the components out | | "varimax" | "varimax" |
| gamma | The weight behind the method, in its place: 0 is quartimax, 1 varimax, larger evens out more | | none | leave it out |
| normalize | Looks at every wavelength as if all components together explained it equally well. Wavelengths that hold only noise then count as much as the bands; one that is constant is left as it is, if you give the fitted model and not its loadings | | false | false for spectra |
| tolerance | The search ends when a round over all pairs of components adds less than this share to the criterion | | 0.000001 | 0.000001 |
| maxIterations | Most rounds; the result says whether it ended before (information.converged) | rounds | 1000 | 1000 |

<!-- expect: component 1: 80 % of its loading lies at \d+ of \d+ wavelengths, after the rotation at \d+ -->
<!-- expect: together they hold \d+\.\d\d % of the variation, before and after -->
```js
// After SNV: up to 3 components, and at how many wavelengths 80 % of each loading lies, before and after the rotation.
const spectra = pw.preprocess(cal, [pw.snv()]);
const all = await pw.pca({ numComponents: Math.min(3, cal.rows - 1, cal.cols), solver: "auto" }).fit(spectra); // "auto": the same, much sooner on large studies
const k = all.explainedVariance.filter((v) => v > 1e-12 * all.explainedVariance[0]).length; // those that vary at all
const pca = await pw.pca({ numComponents: k, solver: "auto" }).fit(spectra);
const { rotated, rotation } = await pw.orthomax({ X: pca.loadings, rows: cal.cols }, { method: "varimax" });
const wavelengths = (loadings, component) => {
  const squares = Array.from({ length: cal.cols }, (_, j) => loadings[j * k + component] ** 2).sort((a, b) => b - a);
  let [sum, count] = [0, 0];
  while (sum < 0.8 && count < cal.cols) sum += squares[count++]; // (a loading has length 1)
  return count;
};
for (let c = 0; c < k; c++) print(`component ${c + 1}: 80 % of its loading lies at ${wavelengths(pca.loadings, c)} of ${cal.cols} wavelengths, after the rotation at ${wavelengths(rotated, c)}`);
const held = (component) => pca.explainedVarianceRatio.reduce((sum, share, a) => sum + share * rotation[a * k + component] ** 2, 0);
const shares = Array.from({ length: k }, (_, c) => held(c));
print(`together they hold ${(100 * shares.reduce((a, b) => a + b)).toFixed(2)} % of the variation, before and after; the turned ones ${shares.map((v) => (100 * v).toFixed(1)).join(" + ")} %`);
```

## RotatedPCA

- Title: rotated PCA
- Stage: explore
- Purpose: PCA with its components turned so that each has large loadings at few wavelengths. Residuals, T² and Q stay the same.
- Use it when: You want to say what a component is, or to give a model scores that each stand for a region of the spectrum. It is PCA and orthomax in one step, and works in a pipeline. A PCA that is fitted already is turned by pw.orthomax(fitted), or by a rotation of your own with pw.rotatedPca.fromPca(fitted, rotation).
- Not when: You look for groups in a score plot: the first two components no longer hold the most variation, and turned scores are correlated, so the plot shows a slanted cloud. (T² and its limit, in diagnostics, take that into account.) You want fewer wavelengths: small loadings are not zero, SparsePCA makes zeros. Behind mlr() or another linear model it changes no prediction. Other numbers of components give other components, not one more.
- Also called: varimax PCA, rotated principal components, rotated scores, simple structure, factor rotation, interpretable components
- Needs: nothing
- Compare with: PCA, orthomax, SparsePCA, MCR
- Evidence: projection_patworks.json#turned; projection_reference.json#rotatedPca
- Time: 21 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components that are kept, and turned together: noisy ones among them mix with the others | | those that show a band, often 2 to 5 |
| method | What counts as simple. The loadings of a PCA have one length, and there all four give the same, unless normalize is true | | "varimax" |
| gamma | The weight behind the method, in its place: 0 is quartimax, 1 varimax | | leave it out |
| normalize | Looks at every wavelength as if all components together explained it equally well; those that hold only noise then count as much as the bands, a constant one is left as it is | | false for spectra |
| tolerance | The search ends when a round over all pairs of components adds less than this share | | 0.000001 |
| maxIterations | Most rounds; a warning says when they were too few | rounds | 1000 |

<!-- expect: T² of .+: \d+\.\d\d by PCA, \d+\.\d\d by the turned one -->
<!-- expect: component 1: largest at .+, before the rotation at .+ -->
```js
// After SNV, up to 3 components: the same model, but where does each component have its largest loading?
const spectra = pw.preprocess(cal, [pw.snv()]);
const all = await pw.pca({ numComponents: Math.min(3, cal.rows - 1, cal.cols), solver: "auto" }).fit(spectra); // "auto": the same, much sooner on large studies
const numComponents = all.explainedVariance.filter((v) => v > 1e-12 * all.explainedVariance[0]).length; // those that vary at all
const pca = await pw.pca({ numComponents, solver: "auto" }).fit(spectra);
const turned = await pw.rotatedPca({ numComponents }).fit(spectra);
const [before, after] = [await pca.diagnostics(spectra), await turned.diagnostics(spectra)];
print(`T² of ${cal.ids[0]}: ${before.hotellingT2[0].toFixed(2)} by PCA, ${after.hotellingT2[0].toFixed(2)} by the turned one`);
const peak = (loadings, c) => {
  let best = 0;
  for (let j = 1; j < cal.cols; j++) if (Math.abs(loadings[j * numComponents + c]) > Math.abs(loadings[best * numComponents + c])) best = j;
  return `${cal.axis[best]} ${cal.axisUnit}`;
};
for (let c = 0; c < numComponents; c++) {
  const share = (model) => `${(100 * model.explainedVarianceRatio[c]).toFixed(1)} %`;
  print(`component ${c + 1}: largest at ${peak(turned.loadings, c)}, before the rotation at ${peak(pca.loadings, c)}; it holds ${share(turned)}, before ${share(pca)}`);
}
```

## RotatedPredictor

- Title: rotated PLS, PCR or PLS-DA
- Stage: model
- Purpose: A fitted PLS, PCR or PLS-DA in turned components: other scores, loadings and weights, the same predictions.
- Use it when: You want to explain a model you already trust. Its later components are corrections of the earlier ones and seldom show one band each; turned ones often do. pw.orthomax(fitted) finds the rotation and gives this; pw.rotatedPredictor(fitted, rotation) takes a rotation of your own. T², Q and their limits stay as they were, and explainedYVarianceRatio says how much of the response each turned component carries, of several responses together.
- Not when: You want better predictions: they are the same to the last digit, and so is the error. You want to know whether fewer components would do: the turned ones have no order, and the shares are those of the old ones dealt out anew, not what a smaller model explains. Choose the number of components first. For which wavelengths matter as a whole, VIP and the coefficients need no rotation.
- Also called: rotated PLS, varimax PLS, rotated latent variables, rotated PCR, interpretable PLS, rotated weights
- Needs: response
- Compare with: orthomax, PLS, VIPSelector, RotatedPCA
- Evidence: projection_patworks.json#turned

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| rotationInformation | Whatever you want to keep beside a rotation of your own, as an object. orthomax fills it in with how its search went | | {} | leave it out |

<!-- expect: largest difference between the predictions of the \d+ samples: 0 -->
<!-- expect: turned component 1: largest weight at .+; \d+\.\d % of the variation of .+ -->
```js
// PLS after SNV with up to 3 components, and the same model in turned ones: where does each have its largest weight?
let fitted = await pw.pipeline(pw.snv(), pw.pls({ components: Math.min(3, cal.rows - 2, cal.cols) })).fit(cal);
if (fitted.maxStableComponents < fitted.components) fitted = await pw.pipeline(pw.snv(), pw.pls({ components: fitted.maxStableComponents })).fit(cal);
const { rotation } = await pw.orthomax(fitted);
const rotated = await pw.rotatedPredictor(fitted, rotation);
const [one, other] = [await fitted.predict(cal), await rotated.predict(cal)];
print(`largest difference between the predictions of the ${cal.rows} samples: ${Math.max(...one.values.map((v, i) => Math.abs(v - other.values[i])))}`);
const k = rotated.numComponents;
for (let c = 0; c < k; c++) {
  let best = 0;
  for (let j = 1; j < cal.cols; j++) if (Math.abs(rotated.weights[j * k + c]) > Math.abs(rotated.weights[best * k + c])) best = j;
  print(`turned component ${c + 1}: largest weight at ${cal.axis[best]} ${cal.axisUnit}; ${(100 * rotated.explainedYVarianceRatio[c]).toFixed(1)} % of the variation of ${cal.responseName}`);
}
```

## SparsePCA

- Title: sparse PCA
- Stage: explore
- Purpose: PCA whose loadings are exactly zero at most wavelengths, so that each component points at a few.
- Use it when: You want to know which few wavelengths carry the variation, as for a sensor with some channels, or components that are easy to name. l1Bound sets how few: a component explains less the tighter it is. Lower it while the share of the variation hardly falls.
- Not when: You want to predict or to choose wavelengths for a calibration: it never sees the response; use a selector for PLS. Neighbouring wavelengths say nearly the same, and which of them stay is partly chance: read a region, not a single wavelength. The components are not at right angles, their scores are correlated (diagnostics takes that into account, and has the limits of T² and Q), and what one explains counts only beyond the earlier ones. For simple loadings without zeros take RotatedPCA.
- Also called: spca, sparse principal components, lasso PCA, l1, penalized PCA, witten, nonnegative PCA, sparse loadings, variable selection
- Needs: nothing
- Compare with: PCA, RotatedPCA, MCR, CovSelSelector
- Evidence: projection_patworks.json#sparse; projection_reference.json#sparse
- Time: 41 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components that are kept, fewer than samples | | 2 or 3 |
| l1Bound | Largest sum of the absolute loadings of a component, from 1 (one wavelength) to the square root of their number (PCA). One number, or one for each component. null: half that root, or 1 | | null, then lower in steps |
| algorithm | "deflation" finds one component after the other. "als" fits them together: it is no published method, may explain a little more, and may stop early; it says so | | "deflation" |
| nonnegative | Lets no loading fall below zero, as for spectra that add up. A loading that needs both signs is then lost | | false |
| orthogonalScores | Keeps the scores of the search apart. Those of transform() are fitted anew and stay correlated | | false |
| center | Takes the mean spectrum off. Without it the first component mostly describes the mean | | true |
| scale | Divides every variable by its spread. For variables of different kinds; in spectra it raises noise | | false for spectra |
| initialLoadings | Where the search starts, one row for each wavelength. null: the loadings of PCA | | null |
| tolerance | The search ends when a round moves the loadings less than this | | 0.00000001 |
| maxIterations | Most rounds for each component; a warning says when they were too few | rounds | 1000 |

<!-- expect: PCA: \d+ of \d+ wavelengths, \d+\.\d % of the variation -->
<!-- expect: l1Bound \d+\.\d\d: \d+ of \d+ wavelengths, \d+\.\d % of the variation -->
```js
// After SNV: with how few wavelengths do two components still hold most of the variation?
const spectra = pw.preprocess(cal, [pw.snv()]);
const pca = await pw.pca({ numComponents: Math.min(2, cal.rows - 1, cal.cols), solver: "auto" }).fit(spectra); // "auto": the same, much sooner on large studies
const numComponents = pca.explainedVariance.filter((v) => v > 1e-12 * pca.explainedVariance[0]).length;
const total = (shares) => `${(100 * shares.reduce((a, b) => a + b)).toFixed(1)} % of the variation`;
print(`PCA: ${cal.cols} of ${cal.cols} wavelengths, ${total(pca.explainedVarianceRatio)}`);
const root = Math.sqrt(cal.cols);
for (const part of [0.8, 0.5, 0.25, 0.1]) {
  const l1Bound = Math.max(1, part * root);
  const model = await pw.sparsePca({ numComponents, l1Bound }).fit(spectra);
  const used = cal.axis.filter((_, j) => Array.from({ length: numComponents }, (_, c) => model.loadings[j * numComponents + c]).some((v) => v !== 0));
  print(`l1Bound ${l1Bound.toFixed(2)}: ${used.length} of ${cal.cols} wavelengths, ${total(model.explainedVarianceRatio)}; from ${used[0]} to ${used[used.length - 1]} ${cal.axisUnit}`);
}
```

## KernelPCA

- Title: kernel PCA
- Stage: explore
- Purpose: PCA for structure that is curved: its components come from how alike the spectra are, not from the wavelengths.
- Use it when: Samples lie along a bow or in rings in the score plot of PCA, or a model behind PCA leaves a curved residual. The scores can feed a simple model, which then follows the curve: set it beside PCA with the same number of components, in the same cross-validation. A linear kernel gives PCA's own scores.
- Not when: You want to know which wavelengths matter: there are no loadings, no way back to a spectrum and no Q. A new sample unlike all calibration samples gets scores near one point under "rbf", in the midst of the others, and nothing warns: keep T² and Q of a PCA beside it. The shares are of the variation that the kernel sees, so they do not compare with PCA's. The calibration spectra stay in the model.
- Also called: kpca, nonlinear PCA, kernel principal components, rbf, gaussian kernel, kernel trick, curved
- Needs: response
- Compare with: PCA, KernelPLS, LSSVM, RotatedPCA
- Evidence: projection_patworks.json#kernel; projection_reference.json#kernel
- Time: 43 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components that are kept. There can be more than wavelengths, but fewer than samples | | 2 to look; more before a model |
| kernel | "rbf": alike when near. "polynomial": also products of wavelengths. "linear": PCA | | "rbf" |
| kernelScale | For "rbf" the distance over which spectra count as alike; "auto" is the median distance of two calibration spectra over the square root of 2. For "polynomial" the size of a spectrum that counts as 1; "auto" is their usual size. Small rbf width: every sample stands alone. Large: close to PCA | units of the spectra | "auto", then half and twice it |
| degree (only with kernel: "polynomial") | Highest power | | 2 |
| offset (only with kernel: "polynomial") | How much the lower powers count; 0 leaves them out | | 1 |
| scale | Divides every variable by its spread first. For variables of different kinds; in spectra it raises noise | | false for spectra |

<!-- expect: \d+ components?: RMSECV .+ with PCA, .+ with kernel PCA -->
```js
// Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
// 2 and 4 components after SNV, then a linear model of them: straight ones (PCA) against curved ones, in the same folds.
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const training = cal.rows - Math.max(...foldIds.map((fold) => foldIds.filter((other) => other === fold).length)); // the smallest training set
const most = Math.min(4, cal.cols, training - 1);
const errorOf = async (step) => (await pw.crossValidate(pw.pipeline(pw.snv(), step, pw.mlr()), cal, folds)).rmse;
for (const numComponents of new Set([Math.min(2, most), most])) {
  const plain = await errorOf(pw.pca({ numComponents, solver: "auto" })); // "auto": the same scores, much sooner on large studies
  const curved = await errorOf(pw.kernelPca({ numComponents }));
  print(`${numComponents} component${numComponents > 1 ? "s" : ""}: RMSECV ${plain.toPrecision(3)} with PCA, ${curved.toPrecision(3)} with kernel PCA`);
}
```

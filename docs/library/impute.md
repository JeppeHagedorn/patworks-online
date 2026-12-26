# Filling gaps from a model

## PCAImputer

- Title: Fill missing readings from the other channels
- Stage: preprocess
- Purpose: Fills missing readings (NaN) with what a principal component model of the calibration spectra expects there from the readings that are present.
- Use it when: A block of neighbouring channels is missing in some spectra, or the variables have no order, so that a line between neighbours says nothing. Put it first in the pipeline: each fold then fills its own training samples, and the held-out ones from them. Compare numbers of components by cross-validation, with FittedImputer among the candidates.
- Not when: Single readings are missing in smooth spectra: FittedImputer with "interpolate" needs no model. It cannot fill a channel that no calibration sample has. It is not always better than averages: in the example on beer 3 components came nearest (a typical error of 0.00758 against 0.0123 for averages), 1 was a little nearer than averages and 2 no nearer, and 4 did not settle and were worse. You are warned of that, and searches leave such a setting out. Every round fits a model, so hundreds of spectra with thousands of channels take minutes.
- Also called: nan, missing values, gaps, impute, imputation, pca imputation, em, iterative, trimmed score regression, tsr, missing block
- Needs: nothing
- Script name: pcaImputerStep
- Compare with: FittedImputer, PCA, gridSearch
- Evidence: impute_reference.json#beer.cases; impute_reference.json#beer.columnMeans; impute_patworks.json#newRows

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components of the model that fills the gaps; at least two fewer than the calibration samples, and fewer than the channels | | 1 to 5, by cross-validation |
| maxIterations | Most rounds of filling and fitting again. Where it stops here, it did not settle, and more rounds can make it worse | rounds | 500 |
| tolerance | It has settled when a round changes the filled readings by less than this share | | 1e-8 |

<!-- expect: averages: typical error \d+(\.\d+)?(e-?\d+)? at \d+ gaps -->
<!-- expect: (1 component: typical error \d+(\.\d+)?(e-?\d+)?, settled after \d+ rounds|not tried: too few samples or channels) -->
```js
// Take a block of channels away from every third spectrum, fill it, and compare with what was measured.
// (Of a large study the first 100 spectra and some 200 channels, evenly spread: every round fits a model.)
const channels = Array.from({ length: Math.min(200, cal.cols) }, (_, k) => Math.floor((k * cal.cols) / Math.min(200, cal.cols)));
const some = cal.take(Array.from({ length: Math.min(100, cal.rows) }, (_, i) => i));
const X = Float64Array.from({ length: some.rows * channels.length }, (_, k) => some.X[Math.floor(k / channels.length) * some.cols + channels[k % channels.length]]);
const complete = new pw.Dataset({ ...some, axis: Float64Array.from(channels, (j) => some.axis[j]), X });
const [from, to] = [Math.floor(channels.length / 3), Math.max(Math.floor(channels.length / 3) + 1, Math.floor(channels.length / 2))];
const cut = Float64Array.from(X);
for (let i = 1; i < some.rows; i += 3) cut.fill(NaN, i * channels.length + from, i * channels.length + to);
const gaps = Array.from(cut.keys()).filter((k) => Number.isNaN(cut[k]));
const filledBy = async (step) => {
  const fitted = await pw.fitSteps([step], new pw.Dataset({ ...complete, X: cut }));
  const squares = gaps.reduce((sum, k) => sum + (fitted.transformed.X[k] - X[k]) ** 2, 0);
  return [Number(Math.sqrt(squares / gaps.length).toPrecision(3)), fitted.stepDetails[0]];
};
print(`averages: typical error ${(await filledBy(pw.fittedImputerStep()))[0]} at ${gaps.length} gaps`);
const most = Math.min(4, some.rows - 2, channels.length - 1);
if (most < 1) print("not tried: too few samples or channels");
for (let numComponents = 1; numComponents <= most; numComponents++) {
  const [error, { converged, numIterations }] = await filledBy(pw.pcaImputerStep({ numComponents }));
  print(`${numComponents} component${numComponents > 1 ? "s" : ""}: typical error ${error}, ${converged ? "settled" : "not settled"} after ${numIterations} rounds`);
}
```

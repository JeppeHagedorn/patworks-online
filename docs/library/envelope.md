# The predictor envelope

## PredictorEnvelope

- Title: predictor envelope
- Stage: model
- Purpose: Regression on the few directions of smooth spectra that hold all they say of the response, found by maximum likelihood.
- Use it when: Spectra are smooth and samples are few, and PLS keeps improving with more components because large variation that has nothing to do with the response takes the first ones. Each spectrum is first written as numBasis cosine curves, which removes noise. On the beer spectra after SNV, 24 curves with 4 dimensions predict new samples with half the error of PLS with 4 components.
- Not when: The bands are narrow: 24 curves cannot draw them, and more curves need more samples. As many curves as samples fit any response exactly, and the dimension no longer matters; you are warned then. The error jumps about from one dimension and one numBasis to the next, so a low one found by trying many is partly luck: keep samples aside to judge it. PLS is quicker and the usual first choice. One response only.
- Also called: envelope regression, cook, likelihood, dimension reduction, sufficient, smooth basis, cosine basis, dct
- Needs: response
- Compare with: PLS, PCR, KernelPLS
- Evidence: envelope_patworks.json#cases[at full dimension it is ordinary least squares]; envelope_reference.json#cases

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| dimension | Directions the model keeps, as the components of PLS; at the rank of the curves it is ordinary least squares | | 1 to 10, by cross-validation |
| numBasis | Cosine curves each spectrum is written as. More of them draw narrower bands and need more samples | | half the number of samples, 24 at most |
| maxIterations | Most steps of the search. It rarely settles on spectra (details.converged), and where it stops is part of the model; ten times as many changed the errors on beer little | steps | 100 |

<!-- expect: PLS: RMSECV \d+\.\d{4} with \d+ components?, at best of \d+ -->
<!-- expect: envelope on \d+ curves: (RMSECV \d+\.\d{4} with dimension \d+, at best of \d+|not tried, a training set has one reference value only) -->
```js
// After SNV: the envelope and PLS, each at its best on the same folds, and the envelope on half as many curves.
const validated = (model) => pw.crossValidate(pw.pipeline(pw.snv(), model), cal, folds);
const { foldIds } = await validated(pw.pls({ components: 1 }));
const training = [...new Set(foldIds)].map((fold) => foldIds.flatMap((other, i) => (other === fold ? [] : [i])));
const smallest = Math.min(...training.map((rows) => rows.length));
const most = Math.max(1, Math.min(10, cal.cols - 1, smallest - 1));
const pls = await validated(pw.pls({ components: most }));
print(`PLS: RMSECV ${Math.min(...pls.rmsecv).toFixed(4)} with ${pls.bestComponents} component${pls.bestComponents > 1 ? "s" : ""}, at best of ${most}`);
const varied = training.every((rows) => rows.some((i) => cal.y[i] !== cal.y[rows[0]])); // the envelope needs a response that varies
const curves = Math.max(2, Math.min(24, cal.cols, Math.floor(smallest / 2)));
for (const numBasis of new Set([curves, Math.max(2, Math.floor(curves / 2))])) {
  const errors = [];
  for (let dimension = 1; varied && dimension <= Math.min(10, numBasis - 1); dimension++) errors.push((await validated(pw.predictorEnvelope({ dimension, numBasis }))).rmse);
  const best = Math.min(...errors);
  print(`envelope on ${numBasis} curves: ${varied ? `RMSECV ${best.toFixed(4)} with dimension ${errors.indexOf(best) + 1}, at best of ${errors.length}` : "not tried, a training set has one reference value only"}`);
}
```

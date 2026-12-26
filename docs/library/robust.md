# Robust models

## RobustPCA

- Title: robust PCA
- Stage: explore
- Purpose: PCA of the samples that agree with one another, so that a few bad ones do not turn it, and a list of those that lie outside.
- Use it when: Bad samples may be among the calibration data. A few of them turn ordinary PCA towards themselves and then look normal: a weak band added to 5 of the 40 beer spectra put none of the 5 outside ordinary PCA with 3 components, and all 5 outside this one. Look at each sample it names before you leave any out.
- Not when: You want a list to delete: outside means unlike most, not wrong, and 9 of the 40 good beer spectra lie outside. Samples are few: of 20 simulated good ones about 21 % were outside at alpha 0.75, of 40 about 10 %, of 400 about 5 %; ordinary PCA stayed at 2 to 6 %. Trust those most that stay outside with other seeds. When more than the share 1 - alpha is bad, it follows the bad ones. It looks at spectra only: a wrong reference value stays unseen.
- Also called: robpca, robust principal components, hubert, rousseeuw, minimum covariance determinant, mcd, outlier, outlier detection, remove outliers, masking, bad samples, contaminated
- Needs: nothing
- Compare with: PCA, mccvOutlierMap, HotellingT2, QResiduals
- Evidence: robust_patworks.json#models[partial coverage finds an exact plane and leaves out the rows off it]; robust_patworks.json#mcd; robust_reference.json#cases; robust_reference.json#seeds

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Directions the model keeps, at most half the number of samples | | 2 to 5 |
| alpha | Share of the samples the model rests on, 0.5 to 1. It holds when at most the rest is bad; at 1 nothing is left out and it is ordinary PCA | | 0.75; 0.5 when much may be bad |
| confidence | Level of the two distance limits: of good, normally distributed samples about 1 - confidence exceed each | | 0.975 |
| numTrials | Random directions that are looked at, each through two samples, and random starts of the search. From n (n - 1) / 2 of them on, every pair of samples is used, and the seed changes little | | 250; more when seeds disagree |
| seed | Start of the random numbers: the same number gives the same result | | 0, and then others: samples that are outside with every seed are the ones to look at |
| useMCD | Searches the data directly where they have at most 20 dimensions and more than five samples for each, as after a choice of a few wavelengths. No effect on spectra | | true |

<!-- expect: ordinary PCA: \d+ of \d+ samples outside -->
<!-- expect: robust PCA: \d+ of \d+ samples outside with each of 3 seeds: .+; \d+ more with some -->
```js
// After SNV: which samples lie outside the plane of 2 components that most samples share? And with other seeds?
const spectra = pw.preprocess(cal, [pw.snv()]);
const numComponents = Math.max(1, Math.min(2, cal.cols - 1, Math.floor(cal.rows / 4)));
const numTrials = Math.min(1000, Math.max(250, (cal.rows * (cal.rows - 1)) / 2)); // every pair, up to 45 samples
const outside = async (options) => (await pw.robustPca({ numComponents, numTrials, ...options }).fit(spectra)).outliers;
const plain = await outside({ alpha: 1 }); // nothing left out: ordinary PCA, with limits of the same kind
print(`ordinary PCA: ${plain.length} of ${cal.rows} samples outside: ${plain.join(", ") || "none"}`);
const runs = [await outside({ seed: 0 }), await outside({ seed: 1 }), await outside({ seed: 2 })];
const always = runs[0].filter((id) => runs.every((run) => run.includes(id)));
print(`robust PCA: ${always.length} of ${cal.rows} samples outside with each of 3 seeds: ${always.join(", ") || "none"}; ${new Set(runs.flat()).size - always.length} more with some`);
```

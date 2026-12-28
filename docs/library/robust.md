# Robust models

## RobustPCA

- Title: robust PCA
- Stage: explore
- Purpose: PCA of the samples that agree with one another, so that a few bad ones do not turn it, and a list of those that lie outside.
- Use it when: Bad samples may be among the calibration data. A few of them turn ordinary PCA towards themselves and then look normal: a weak band added to 5 of the 40 beer spectra put none of the 5 outside ordinary PCA with 3 components, and all 5 outside this one. Look at each sample it names before you leave any out.
- Not when: You want a list to delete: outside means unlike most, not wrong, and 9 of the 40 good beer spectra lie outside. Samples are few: of 20 simulated good ones 21 % were outside with 2 components and 34 % with 5, of 40 10 and 20 %; ordinary PCA stayed at 2 to 5 %. Trust those most that stay outside with other seeds. When more than the share 1 - alpha is bad, it follows the bad ones. A wrong reference value stays unseen.
- Also called: robpca, robust principal components, hubert, rousseeuw, minimum covariance determinant, mcd, outlier, outlier detection, remove outliers, masking, bad samples, contaminated
- Needs: nothing
- Compare with: PCA, RobustPLS, mccvOutlierMap, HotellingT2, QResiduals
- Evidence: robust_patworks.json#models[partial coverage finds an exact plane and leaves out the rows off it]; robust_patworks.json#mcd; robust_reference.json#cases; robust_reference.json#seeds
- Time: 5 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Directions the model keeps, at most half the number of samples | | 2 to 5 |
| alpha | Share of the samples the model rests on, 0.5 to 1. It holds when at most the rest is bad; at 1 nothing is left out and it is ordinary PCA | | 0.75; 0.5 when much may be bad |
| confidence | Level of the two distance limits: of good, normally distributed samples about 1 - confidence exceed each | | 0.975 |
| numTrials | Random directions that are looked at, each through two samples, and random starts of the search. From n (n - 1) / 2 of them on, every pair of samples is used, and the seed changes little. At most a million | | 250; more when seeds disagree |
| seed | Start of the random numbers: the same number gives the same result | | 0, and then others: samples that are outside with every seed are the ones to look at |
| useMCD | Searches the data directly where they have at most 20 dimensions and more than five samples for each, as after a choice of a few wavelengths. No effect on spectra | | true |

<!-- expect: ordinary PCA: \d+ of \d+ samples outside -->
<!-- expect: robust PCA: \d+ of \d+ samples outside with each of 3 seeds: .+; \d+ more with some -->
```js
// After SNV: which samples lie outside the plane of 2 components that most samples share? And with other seeds?
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this method is slow
const spectra = pw.preprocess(cal, [pw.snv(), pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) })]);
const numComponents = Math.max(1, Math.min(2, cal.cols - 1, Math.floor(cal.rows / 4)));
const numTrials = Math.min(1000, Math.max(250, (cal.rows * (cal.rows - 1)) / 2)); // every pair, up to 45 samples
const outside = async (options) => (await pw.robustPca({ numComponents, numTrials, ...options }).fit(spectra)).outliers;
const plain = await outside({ alpha: 1 }); // nothing left out: ordinary PCA, with limits of the same kind
print(`ordinary PCA: ${plain.length} of ${cal.rows} samples outside: ${plain.join(", ") || "none"}`);
const runs = [await outside({ seed: 0 }), await outside({ seed: 1 }), await outside({ seed: 2 })];
const always = runs[0].filter((id) => runs.every((run) => run.includes(id)));
print(`robust PCA: ${always.length} of ${cal.rows} samples outside with each of 3 seeds: ${always.join(", ") || "none"}; ${new Set(runs.flat()).size - always.length} more with some`);
```

## RobustPLS

- Title: robust PLS
- Stage: model
- Purpose: PLS fitted to the samples that agree with one another, and a list of those that do not, with what is wrong with each: the spectrum, the reference value or both.
- Use it when: Some calibration samples may have a wrong reference value, a wrong spectrum or both, and you cannot trace them. With 4 wrong values and a band in 5 other spectra of the 40 beers at 1100 to 1328 nm, 2 components put all 9 outside and predicted new samples with less than half the error of PLS. Huber PLS found the wrong values, and none of the bands. Give it only the range that carries the property.
- Not when: You would give it whole spectra: on those of the beers it found 0 or 1 of the same 4 wrong values, with 2.4 to 4.1 times the error of PLS; Huber PLS stayed near PLS. The samples are good: after SNV it left the weakest and strongest beers out, with three times the error of PLS. Most references are blanks: it refuses or warns. Samples are few: of 20 good ones 13 % lay outside with 2 components, 18 % with 5. Compare it with PLS by cross-validation.
- Also called: rsimpls, robust pls, robust regression, robust partial least squares, hubert, vanden branden, wrong references, outlier, outlier detection, bad leverage, outlier map, masking, contaminated
- Needs: response
- Compare with: PLS, HuberPLS, RobustPCA, mccvOutlierMap
- Evidence: robust_patworks.json#regressions[full coverage is least squares]; robust_patworks.json#regressions[partial coverage finds an exact plane and leaves out the rows off it]; robust_pls_reference.json#cases; robust_pls_reference.json#seeds
- Time: 10 s

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| numComponents | Components of the model, at most half the number of samples | components | as many as PLS needs |
| robustComponents | Directions of spectra and response together in which the samples that agree are searched, at least numComponents. Left out: 10, or numComponents plus the number of responses if that is more, but at most as many as the data have and half the number of samples. They are searched together, so another unit of the reference values (% or fraction) puts other samples outside, and of several responses the one with the largest numbers weighs most | components | leave it out |
| alpha | Share of the samples the model rests on, 0.5 to 1. It holds when at most the rest is bad; at 1 nothing is left out and it is PLS | | 0.75; 0.5 when much may be bad |
| confidence | Level of the limits of the distances: of good, normally distributed samples about 1 - confidence exceed each | | 0.975 |
| numTrials | Random directions that are looked at, each through two samples, and random starts of the search. From n (n - 1) / 2 of them on, every pair of samples is used, and the seed changes little. At most a million | | 250; more when seeds disagree |
| seed | Start of the random numbers: the same number gives the same result | | 0, and then others: the model changes with it, on whole beer spectra by up to 3 % extract in one prediction |

<!-- expect: \d+ components?: PLS puts \d+ of \d+ samples outside, robust PLS \d+ with each of 3 seeds and \d+ more with some -->
<!-- expect: a reference value off the line: .+ -->
<!-- expect: off the line, and a spectrum far from the others: .+ -->
<!-- expect: a spectrum of another shape: .+ -->
```js
// After SNV: which samples disagree with what most of them share, with each of 3 seeds, and in what?
// If you know the range that carries the property, put pw.selectRange({ start, end }) before pw.snv(): whole spectra can hide wrong values.
const numComponents = Math.max(1, Math.min(3, cal.cols - 1, Math.floor(cal.rows / 6)));
const numTrials = Math.min(1000, Math.max(250, (cal.rows * (cal.rows - 1)) / 2)); // every pair, up to 45 samples
const every = cal.cols > 1000 ? Math.ceil(cal.cols / 500) : 1; // above 1000 channels only some, evenly spread: this method is slow
const thin = pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % every === 0) });
const fit = (options) => pw.pipeline(pw.snv(), thin, pw.robustPls({ numComponents, numTrials, ...options })).fit(cal);
const plain = await fit({ alpha: 1 }); // nothing left out: PLS, with limits of the same kind
const runs = [await fit({ seed: 0 }), await fit({ seed: 1 }), await fit({ seed: 2 })];
const always = runs[0].outliers.filter((id) => runs.every((run) => run.outliers.includes(id)));
const some = new Set(runs.flatMap((run) => run.outliers)).size - always.length;
print(`${numComponents} component${numComponents > 1 ? "s" : ""}: PLS puts ${plain.outliers.length} of ${cal.rows} samples outside, robust PLS ${always.length} with each of 3 seeds and ${some} more with some`);
const { rows } = await runs[0].sampleDiagnostics(cal, { confidence: 0.975, trainingRows: cal.ids });
const kinds = { "a reference value off the line": "vertical-outlier", "off the line, and a spectrum far from the others": "bad-leverage", "a spectrum of another shape": "spectral-residual" };
for (const [what, archetype] of Object.entries(kinds)) {
  const those = rows.filter((row) => always.includes(row.id) && row.archetype === archetype);
  print(`${what}: ${those.map((row) => row.id).join(", ") || "none"}`);
}
```

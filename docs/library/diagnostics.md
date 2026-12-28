# Exploring the data, and outliers

## PCA

- Title: PCA, scores and loadings
- Stage: explore
- Purpose: Finds the main directions in the spectra: scores, loadings, T² and Q.
- Use it when: You look at new spectra for the first time: do samples form groups, follow the batches or the order of measuring, or lie alone? Look at components 1 and 2, then at the next ones; point at a sample to see its name, T² and Q. No reference value is used. In a script pw.pca gives the loadings too, with the limits of T² and Q in its diagnostics, and can stand in front of a classifier.
- Not when: You want to predict: the components follow what varies most, not the content. In beer from 400 to 2250 nm, after SNV, the first holds 90 % of the variation, and its correlation with the extract is 0.16. Use PLS. Samples that lie together in two components can be far apart in the others or in Q. One odd sample can make a component of its own. What you see depends on the preprocessing. The sign of a component means nothing; another program may turn the plot over.
- Also called: principal component analysis, scores, loadings, explore, score plot, explained variance, clusters, scree plot, loadings plot, biplot, number of components
- Needs: nothing
- On the page: chart-scores
- Compare with: scoreEllipse, HotellingT2, QResiduals, PLS, bootstrapPCA
- Evidence: models_reference.json#pca; models_patworks.json#pca; outliers_independent.json#cases[pca4_snv_c0.95]

## spectralDistance

- Title: Distance between spectra
- Stage: explore
- Purpose: Measures how alike every spectrum of one set is to every spectrum of another, by six methods.
- Use it when: You look for the most similar spectrum: in a library of materials, among the calibration samples of a doubtful prediction, or between two instruments. Take "correlation" when path length or packing changes size and offset; Euclidean distance after SNV gives the same order. "spectral-angle" leaves out the size only: a small offset upsets it.
- Not when: You want a yes or no without a limit of your own: there is always a nearest spectrum, also for a material the library does not hold. Set the limit from new scans of the same materials on other days, and from the materials that must not pass; then check it on others. A small difference in a narrow band drowns in the whole spectrum. Near does not mean equal in content. For "is it inside the calibration?" T² and Q have limits already.
- Also called: similarity, spectral angle, sam, correlation, cosine, euclidean, mahalanobis, library, match, hqi, identity, nearest neighbour
- Needs: nothing
- Compare with: SIMCA, KNN classification, HotellingT2, QResiduals, kernelTwoSampleTest
- Evidence: validation_patworks.json#spectralDistance[spectral angle]; validation_patworks.json#spectralDistance[mahalanobis ridge 0.3]; validation_reference.json#spectralDistance[beer spectral angle]; validation_reference.json#spectralDistance[beer mahalanobis ridge 0.01]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | "euclidean" and "manhattan" count size and offset. "cosine" and "spectral-angle" leave the size out and give the same order; the angle is in radians. "correlation", 1 - r, leaves out the offset too. "mahalanobis" counts a difference for less where the calibration spectra vary much | | "euclidean" | "correlation" |
| calibration | The spectra that say what varies, for "mahalanobis"; preprocessed as the others, and other samples than those you compare | | none | your calibration spectra |
| regularization (only with method: "mahalanobis") | Share of the largest variance that is added in every direction. It must be above 0 when there are fewer spectra than wavelengths. A small one lets directions that hold only noise decide; a large one comes close to Euclidean distance | | 0 | 0.01, and compare with "correlation" |

<!-- expect: as measured, euclidean: \d+ of \d+ find their own sample; \d+ of \d+ others are inside the limit -->
<!-- expect: as measured, spectral-angle: \d+ of \d+ find their own sample; \d+ of \d+ others are inside the limit -->
<!-- expect: as measured, correlation: \d+ of \d+ find their own sample; \d+ of \d+ others are inside the limit -->
<!-- expect: after SNV, euclidean: \d+ of \d+ find their own sample; \d+ of \d+ others are inside the limit -->
```js
// Every sample is scanned a second time, made up: up to 10 % more or less light path, another offset, a little noise. Is the nearest spectrum its own first scan?
const p = cal.cols;
const samples = cal.ids.map((_, i) => i).filter((i) => i % Math.ceil(cal.rows / 200) === 0); // of a large study a part
const first = cal.take(samples);
if (first.rows < cal.rows) print(`${first.rows} of the ${cal.rows} samples`);
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647 - 0.5;
const size = first.X.slice(0, p).reduce((a, b) => Math.max(a, b)) - first.X.slice(0, p).reduce((a, b) => Math.min(a, b));
const change = samples.map(() => [1 + 0.2 * random(), 0.1 * size * random()]);
const moved = new pw.Dataset({ ...first, X: first.X.map((v, k) => change[Math.floor(k / p)][0] * v + change[Math.floor(k / p)][1]) });
const second = await pw.augmentation.addNoise({ scale: size / 2000, seed: 1 }).fitTransform(moved);
const same = (i, k) => i === k || (whole && first.groups[i] === first.groups[k]); // scans of one batch count as the same
const [a, b] = [second, first].map((rows) => pw.preprocess(rows, [pw.snv()]));
for (const [name, x, y, options] of [
  ["as measured, euclidean", second, first, {}],
  ["as measured, spectral-angle", second, first, { method: "spectral-angle" }],
  ["as measured, correlation", second, first, { method: "correlation" }],
  ["after SNV, euclidean", a, b, {}],
]) {
  const { distances } = await pw.spectralDistance(x, y, options);
  const least = (row, i, own) => row.reduce((low, d, k) => (same(i, k) === own ? Math.min(low, d) : low), Infinity);
  const [own, other] = [true, false].map((which) => distances.map((row, i) => least(row, i, which)));
  const limit = Math.max(...own); // the largest distance of a second scan to its own sample: it lets them all pass
  const others = other.filter((d) => d < Infinity);
  print(`${name}: ${own.filter((d, i) => d < other[i]).length} of ${first.rows} find their own sample; ${others.filter((d) => d <= limit).length} of ${others.length} others are inside the limit`);
}
```

## DModX

- Title: DModX
- Stage: explore
- Purpose: Distance of a sample to the model plane, as a multiple of what is usual in the calibration.
- Use it when: You know DModX from other software, or want Q as a number without a unit: 1 is a usual calibration sample, 2 has twice its residual SD. For new samples it puts the spectra in the same order as Q, so it finds the same ones. You see it when you point at a sample in the outlier plot, and in the export "Outlier statistics".
- Not when: You take its limit for 1 false alarm in 20. The limit counts every wavelength as independent, but neighbours in a spectrum go together. With 926 wavelengths it is 1.04, and 15 of the 40 calibration samples of beer are above it (SNV, 4 components). Judge by Q and its limit, or by the DModX of good samples that were left out. The plot, and beyond in a script, look at T² and Q only.
- Also called: distance to model, residual sd, simca, umetrics, outlier, dmod
- Needs: response
- On the page: chart-outliers
- Script name: FittedPipeline.diagnostics
- Compare with: QResiduals, HotellingT2, latentDiagnostics
- Evidence: outliers_independent.json#cases[pls4_snv_c0.95]; outliers_reference.json#cases[pls_dmodx]

## HotellingT2

- Title: Hotelling T²
- Stage: explore
- Purpose: How far a sample lies from the centre of the model, in the directions the model uses.
- Use it when: You ask whether a sample is more extreme than the calibration: a higher or lower content, or more of another variation the model knows. Its prediction is then an extrapolation. The plot has two limits: the lower one for the samples of the model, the higher one for new samples. In a script confidence sets their level.
- Not when: You want a verdict: at 95 % about 1 good sample in 20 lies beyond. Samples at the ends of the range have a high T², and the model needs them. Leave samples out and the limits move, so others lie beyond. The limits take each row as a sample of its own: with 20 scans of each of 10 batches, about 3 in 10 scans of new good batches lay beyond in a made-up test with 4 components. Something the model has never seen shows in Q.
- Also called: t2, t-squared, mahalanobis, outlier, limit, extreme, extrapolation, control limit, 95 percent limit, applicability domain, model range, outlier detection
- Needs: response
- On the page: chart-outliers
- Script name: FittedPipeline.diagnostics
- Compare with: QResiduals, Leverage, scoreEllipse, sampleDiagnostics, BatchMonitor
- Evidence: outliers_independent.json#cases[pls4_snv_c0.95]; outliers_reference.json#cases[pls_hotellingt2]

## QResiduals

- Title: Q residuals
- Stage: explore
- Purpose: How much of a spectrum the model cannot describe.
- Use it when: You ask whether a spectrum holds something the calibration never showed: another raw material, a bubble, a new interferent, a wavelength axis that moved far. Look at it before you trust a prediction; T² can be small all the while. In a script modelContributions tells at which wavelengths the rest lies.
- Not when: You count on 1 false alarm in 20: good new samples exceed the limit more often, as it comes from the samples of the fit. On beer 7 of 40 samples that were left out did with 4 components, 18 with 7. A small Q does not make a prediction right: what looks like the analyte stays inside the model. A small shift of the axis hardly shows: 1 nm on beer spoiled all 20 test predictions, and Q flagged 3. Guard the axis with a stable standard; see challengeModel.
- Also called: spe, squared prediction error, residual variance, outlier, jackson, mudholkar, unknown component, rss, control limit, 95 percent limit, reconstruction error, spectral residual, outlier detection
- Needs: response
- On the page: chart-outliers
- Script name: FittedPipeline.diagnostics
- Compare with: HotellingT2, DModX, modelContributions, BatchMonitor, latentDiagnostics, challengeModel
- Evidence: outliers_independent.json#cases[pls4_snv_c0.95]; outliers_reference.json#cases[pls_q_jackson_mudholkar]

## mccvOutlierMap

- Title: Outliers by repeated splitting
- Stage: explore
- Purpose: Finds samples that are predicted badly, or very differently, whichever samples train the model.
- Use it when: You suspect wrong reference values, or outliers that hide each other in one single fit.
- Not when: You want a rule for leaving samples out. A flag is a reason to look at the sample, not to remove it.
- Also called: monte carlo cross validation, outlier, wrong reference, masking, swamping, outlier detection
- Needs: response
- Compare with: StudentizedResiduals, sampleDiagnostics, plotMCCVOutliers
- Evidence: validation_patworks.json#mccv; validation_reference.json#mccv
- Time: 17 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numResamples | Random splits | splits | 250 | 250 |
| sampleFraction | Share of the samples, or of the batches, that trains the model in each split. At least 2 must be left out: with 1, a sample always meets the same model, and the SD of its error is only rounding | | 0.8 | 0.8; with 4 to 7 whole batches 1 - 2 / batches |
| groups | Keeps the scans of a batch together: true for the batches of the data, the name of another column of the samples, or a label for each sample. Needs at least 4 batches, and with fewer than 8 a smaller sampleFraction, so that 2 are left out | | none | true when samples were scanned more than once |
| thresholdZ | How far from the middle a sample must lie to be flagged | robust SD | 3 | 3 |

<!-- expect: \d+ of \d+ samples stand out -->
```js
// Error of every sample over 250 random splits: high mean = suspicious reference, high spread = pulls the model.
const batches = new Set(cal.groups).size;
const draw = (groups, units) => pw.mccvOutlierMap(template, cal, { groups, sampleFraction: Math.min(0.8, 1 - 2 / units) }); // leaves at least 2 out: with 1, a sample always meets the same model
let map = whole && batches >= 4 ? await draw(true, batches) : null; // fewer cannot be split again and again
const byBatch = map !== null && map.rows.every((r) => r.testCount > 1 && r.errorSD > 1e-9 * r.meanAbsError); // no when the batches that are left are too small for the model, or a sample always meets the same one
if (!byBatch) map = await draw(false, cal.rows);
print(`${map.flaggedIds.length} of ${cal.rows} samples stand out${map.flaggedIds.length ? `: ${map.flaggedIds.join(", ")}` : ""}`);
if (whole && !byBatch) print(`Samples were drawn one by one: ${batches < 4 ? `whole batches need at least 4 of them, and there are ${batches}` : "with 2 batches left out, the others hold too few samples for this model"}. A batch that is wrong as a whole can then stay hidden.`);
table(map.rows.slice().sort((a, b) => b.meanAbsError - a.meanAbsError).slice(0, 5).map((r) => ({ id: r.id, "mean error": +r.meanAbsError.toFixed(3), "SD of error": +r.errorSD.toFixed(3), verdict: r.category })));
plot.scatter({ x: map.rows.map((r) => r.meanAbsError), y: map.rows.map((r) => r.errorSD), labels: map.rows.map((r) => r.id), xLabel: "mean absolute error", yLabel: "SD of the error", title: "Outlier map" });
```

## scoreEllipse

- Title: Ellipse for a score plot
- Stage: explore
- Purpose: Gives the region of a score plot in which most new samples of the same kind should fall.
- Use it when: You show a score plot and want a line that says which samples lie far out. The ellipse is the T² limit of the two components drawn, for a sample that was not in the model; at 95 % about 1 good sample in 20 lies outside. points tells for new samples which side they are on. With one component you get an interval.
- Not when: You judge a sample by one plot: it can lie inside this ellipse and far out in the next two components, or outside the model altogether, which only Q shows. Two groups give one large ellipse, empty in the middle; draw one for each. It takes every row as a sample of its own: made from 20 scans of each of 10 batches, it left out about twice as many good new ones as it says, in a made-up test. Outside is a reason to look, not to remove.
- Also called: confidence ellipse, scores, hotelling, t2, score plot, limit
- Needs: nothing
- Compare with: PCA, HotellingT2, QResiduals, bootstrapPCA
- Evidence: diagnostics_patworks.json#scoreEllipse[limitAndRadiiFollowTheirClosedForm]; diagnostics_patworks.json#scoreEllipse[flagsPointsOutsideAndTakesOneComponent]
- Time: 28 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | The two columns of the scores that you draw, counted from 1; one gives an interval | | [1, 2] | [1, 2], then [3, 4] |
| confidence | Share of new samples of the same kind that should fall inside | | 0.95 | 0.95 |
| points | Scores of other samples, with the same columns; the answer for each is in outside. The ellipse does not change with them | | none | the scores of your new spectra |
| numVertices | Points on the curve | points | 241 | 241 |

<!-- expect: components 1 and 2: \d+ of \d+ outside -->
<!-- expect: not in the PCA: \d+ of \d+ outside the ellipse of components 1 and 2; 5 % would be \d+\.\d -->
```js
// Which samples lie outside the 95 % ellipse of components 1 and 2, and which outside that of 3 and 4? Then samples that were not in the PCA.
const spectra = pw.preprocess(cal, [pw.snv()]);
const judge = async (rows, others, cols, pairs) => {
  const model = await pw.pca({ numComponents: cols }).fit(rows);
  const [own, points] = [(await model.transform(rows)).scores, (await model.transform(others)).scores];
  const options = { points: { X: points, rows: others.rows, cols }, numVertices: 40 };
  return Promise.all(pairs.map(async (components) => ({ own, ...(await pw.scoreEllipse({ X: own, rows: rows.rows, cols }, { components, ...options })) })));
};
const pairs = [[1, 2], [3, 4]].filter(([, last]) => last < Math.min(cal.rows, cal.cols));
const cols = 2 * pairs.length;
for (const [k, { outside, curve, own }] of (await judge(spectra, spectra, cols, pairs)).entries()) {
  const names = cal.ids.filter((_, i) => outside[i]);
  print(`components ${pairs[k].join(" and ")}: ${names.length} of ${cal.rows} outside${names.length ? `: ${names.slice(0, 10).join(", ")}${names.length > 10 ? ", ..." : ""}` : ""}`);
  const [x, y] = pairs[k].map((c, axis) => cal.ids.map((_, i) => own[i * cols + c - 1]).concat(curve.map((point) => point[axis])));
  plot.scatter({ x, y, labels: cal.ids.map((id, i) => (outside[i] ? id : "")).concat(curve.map(() => "")), xLabel: `component ${pairs[k][0]}`, yLabel: `component ${pairs[k][1]}`, title: "Scores after SNV; the ring of dots is the 95 % ellipse" });
}
// Five times a fifth of the samples is left out, whole batches when they are kept whole.
const parts = (unit) => {
  const turn = [...new Set(unit)];
  return [0, 1, 2, 3, 4].map((k) => cal.ids.map((_, i) => i).filter((i) => turn.indexOf(unit[i]) % 5 === k)).filter((part) => part.length);
};
const byBatch = whole && new Set(cal.groups).size > 2 && parts(cal.groups).every((part) => cal.rows - part.length > 3);
if (whole && !byBatch) print("too few batches: the scans are left out one by one, which makes the ellipse look better than it is");
const step = Math.ceil(cal.cols / 1000); // five more fits on thousands of wavelengths take a minute
const thin = pw.selectFeatures({ features: Array.from({ length: cal.cols }, (_, i) => i).filter((i) => i % step === 0) });
const some = step > 1 ? await (await pw.fitSteps([thin], spectra)).transform(spectra) : spectra;
let count = 0;
for (const part of parts(byBatch ? cal.groups : cal.ids)) {
  const rest = cal.ids.map((_, i) => i).filter((i) => !part.includes(i));
  count += (await judge(some.take(rest), some.take(part), 2, [[1, 2]]))[0].outside.filter(Boolean).length;
}
print(`not in the PCA: ${count} of ${cal.rows} outside the ellipse of components 1 and 2; 5 % would be ${(0.05 * cal.rows).toFixed(1)}${byBatch ? `. These are scans of ${new Set(cal.groups).size} batches only` : ""}${step > 1 ? ` (counted on 1 in ${step} wavelengths)` : ""}`);
```

## latentDiagnostics

- Title: T² and Q at every component count
- Stage: explore
- Purpose: Gives T² and Q of every sample with 1, 2, 3, ... components of one fitted model.
- Use it when: You want to see what each component does to the samples. Q of one sample drops at once and its T² jumps: that component describes this sample alone. Q of new spectra stays high while it falls in the calibration: more components no longer help them. test takes such spectra, best samples that were left out of the fit. A model of several responses has one T² and Q for all of them; a fitted pw.pca gives the same.
- Not when: You choose the number of components: take the error of the cross-validation. Its limits are the 95th percentile of the samples of the fit, so about 5 % of these are always above them. Of 40 beers left out, 15 are above that of Q with 4 components and 31 with 10; above the limit of the outlier plot, which lies higher, 7 with 4. For new samples take a limit from many samples that were left out, as in the example: one odd sample moves it far.
- Also called: number of components, overfitting, q, t2, spe, path, latent variables, outlier limits, how many components, number of factors, lv, lvs, rank, model complexity
- Needs: response
- Compare with: QResiduals, HotellingT2, crossValidate, BatchMonitor, LatentDiagnosticsPlot
- Evidence: diagnostics_patworks.json#latentDiagnostics[plsPrefixesMatchIndependentFits (Algorithm=1)]; diagnostics_patworks.json#latentDiagnostics[percentilesAreTakenOnlyFromTheExplicitReference]; responses_reference.json#cases[scaled]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| test | Spectra to judge with the same model and limits | | none | samples that were left out |
| validation | A second set, kept apart in the result | | none | leave out |
| components | Which numbers of components to give; left out, all that the model has | components | none | leave out |
| confidence | Which percentile of the samples is taken as the limit | | 0.95 | 0.95 |

<!-- expect: 1 component: Q above the limit for \d+ % of the samples in the fit and \d+ of \d+ left out -->
<!-- expect: RMSECV \d+\.\d{4} -->
```js
// PLS after SNV with 1, 2, 3, ... components: how often are samples that were left out above the limits, and what does that say of the limits?
const parts = (unit) => {
  const turn = [...new Set(unit)];
  return [0, 1, 2, 3, 4].map((k) => cal.ids.map((_, i) => i).filter((i) => turn.indexOf(unit[i]) % 5 === k)).filter((part) => part.length);
};
const byBatch = whole && new Set(cal.groups).size > 2 && parts(cal.groups).every((part) => cal.rows - part.length > 3);
if (whole && !byBatch) print("too few batches: the scans are left out one by one, which makes the limits look better than they are");
const divided = parts(byBatch ? cal.groups : cal.ids); // five times a fifth, whole batches when they are kept whole
const most = Math.max(1, Math.min(10, cal.cols - 2, cal.rows - Math.max(...divided.map((part) => part.length)) - 2));
const found = Array.from({ length: most }, () => ({ own: [], q: [], t2: [], squares: 0 }));
for (const part of divided) {
  const [left, rest] = [cal.take(part), cal.take(cal.ids.map((_, i) => i).filter((i) => !part.includes(i)))];
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: most })).fit(rest);
  const d = await fitted.latentDiagnostics(undefined, { test: left }); // no first argument: the samples of the fit give the limits
  const { values } = await fitted.predictPath(left);
  d.components.forEach((count, k) => {
    const at = found[count - 1];
    at.own.push(...d.calibration.q.map((q) => q[k] / d.qLimit[k]));
    at.q.push(...d.test.q.map((q) => q[k] / d.qLimit[k]));
    at.t2.push(...d.test.t2.map((t2) => t2[k] / d.t2Limit[k]));
    at.squares += values[count - 1].reduce((sum, v, i) => sum + (v - left.y[i]) ** 2, 0);
  });
}
const above = (list) => list.filter((v) => v > 1).length;
const units = byBatch ? new Set(cal.groups).size : cal.rows; // 95 % of fewer than 19 cannot be told
const rows = found.map(({ own, q, t2, squares }, k) => {
  const high = units < 19 ? "" : `; a limit from the samples left out is ${q.sort((a, b) => a - b)[Math.ceil(0.95 * (q.length + 1)) - 1].toFixed(1)} x as high`;
  return { components: k + 1, own: Math.round((100 * above(own)) / own.length), q: above(q), t2: above(t2), of: q.length, rmsecv: Math.sqrt(squares / q.length).toFixed(4), high };
}).filter(({ of }) => of === cal.rows);
if (byBatch) print(`left out are whole batches, ${units} in all: their scans do not count as samples of their own`);
for (const r of rows.filter(({ components }) => [1, Math.min(4, most), most].includes(components))) {
  const name = `${r.components} component${r.components > 1 ? "s" : ""}`;
  print(`${name}: Q above the limit for ${r.own} % of the samples in the fit and ${r.q} of ${r.of} left out, T² for ${r.t2}; RMSECV ${r.rmsecv}${r.high}`);
}
table(rows.map((r) => ({ components: r.components, "Q above, in the fit (%)": r.own, "Q above, left out": r.q, "T² above, left out": r.t2, RMSECV: r.rmsecv })));
```

## kernelTwoSampleTest

- Title: Do two sets of spectra differ?
- Stage: explore
- Purpose: Tests whether two sets of spectra could come from the same population, looking at all wavelengths together.
- Use it when: You ask one question of a whole set: does this month, site or instrument give other spectra than before? It can also see a change in how wavelengths go together, which the mean spectrum does not show. The p-value is the share of random divisions of all the spectra into two sets that differ as much. Give both sets the same preprocessing.
- Not when: You want proof that nothing changed: a high p can mean too few samples. On beer 20 against 20 samples give p = 0.075 for a shift of one point, which moves the predictions by 2.6 times the RMSECV. A small p does not say that the model fails: another range of content is enough. Name the sample of each scan in the two lists of specimens, or p is small though nothing changed. Tested weekly, about 1 good week in 20 gives p below 0.05.
- Also called: mmd, maximum mean discrepancy, gretton, drift, distribution shift, similarity test, new batch, season, permutation test, population
- Needs: new spectra
- Compare with: BatchMonitor, spectralDistance, HotellingT2, QResiduals, ResidualControlChart
- Evidence: adaptation_patworks.json#kernel[agreesWithOffDiagonalFormulaForUnequalGroups]; adaptation_patworks.json#kernel[repeatedScansBecomeOneIndependentSpectrumPerSpecimen]; adaptation_reference.json#kernel
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numPermutations | Random divisions for the p-value; with 0 there is no p-value. The lowest possible p is 1 / (divisions + 1), and higher when there are few samples | | 0 | 199; 999 for a report |
| referenceSpecimenIds | The sample or batch of each spectrum of the first set: scans of one are averaged and count once. Give both lists or none; no name may be in both | | none | the batches, when samples were scanned more than once |
| newSpecimenIds | The same for the second set | | none | as for the first |
| kernelScale | Distance at which two spectra count as different; left out, the median distance between all of them | units of the spectra | none | leave out; do not try values until p is small |
| seed | Start of the random divisions | | 2300 | 2300 |
| maxKernelBytes | Refuses a run that needs more memory: 24 bytes for each pair of spectra | bytes | 268435456 | leave out |

<!-- expect: two halves of the calibration: (p = [01]\.\d{3}|too few) -->
<!-- expect: the second half moved by one point: (p = [01]\.\d{3}|too few) -->
<!-- expect: the new spectra: (p = [01]\.\d{3}|too few|\d+ of the batches? are on both sides) -->
```js
// After SNV: two halves of the calibration, every second sample in each, which should not differ; the same with every spectrum of the second half moved by one point; then the new spectra.
const unit = (rows) => (whole ? rows.groups : rows.ids);
const compare = async (name, a, b) => {
  const [first, second] = [a, b].map((rows) => [...new Set(unit(rows))]);
  const [n, m] = [first.length, second.length];
  const both = whole ? first.filter((batch) => second.includes(batch)).length : 0;
  if (both) return print(`${name}: ${both} of the batches are on both sides, so the two sets are not independent`);
  if (Math.min(n, m) < 2) return print(`${name}: too few, ${n} against ${m} ${whole ? "batches" : "samples"}`);
  const [reference, incoming] = [a, b].map((rows) => pw.preprocess(rows, [pw.snv()]));
  const specimens = whole ? { referenceSpecimenIds: a.groups, newSpecimenIds: b.groups } : {}; // scans of a batch count once
  const { pValue } = await pw.kernelTwoSampleTest(reference, incoming, { numPermutations: 199, ...specimens });
  const ways = Array.from({ length: Math.min(n, m) }, (_, k) => (n + m - k) / (k + 1)).reduce((product, v) => product * v, 1); // of dividing them so
  print(`${name}: p = ${pValue.toFixed(3)} (${n} against ${m} ${whole ? "batches" : "samples"}, the largest difference there can be gives about ${Math.max(1 / 200, (n === m ? 2 : 1) / ways).toFixed(3)})`);
  if (!whole && new Set(cal.groups).size > 1) print("  each sample counts by itself, but samples of a batch resemble each other: p can be too low");
};
const turn = [...new Set(unit(cal))];
const half = (k) => cal.take(cal.ids.map((_, i) => i).filter((i) => turn.indexOf(unit(cal)[i]) % 2 === k));
const [one, two] = turn.length > 1 ? [half(0), half(1)] : [cal, cal.take([])];
await compare("two halves of the calibration", one, two);
await compare("the second half moved by one point", one, new pw.Dataset({ ...two, X: two.X.map((v, k) => ((k + 1) % cal.cols ? two.X[k + 1] : v)) }));
await compare("the new spectra", cal, fresh);
```

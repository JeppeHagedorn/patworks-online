# Exploring the data, and outliers

## PCA

- Title: PCA
- Stage: explore
- Purpose: Finds the main directions in the spectra: scores, loadings, T2 and Q.
- Also called: principal component analysis scores loadings explore
- Needs: nothing
- On the page: chart-scores

## spectralDistance

- Title: Distance between spectra
- Stage: explore
- Purpose: Measures how alike spectra are, by six methods.
- Also called: similarity spectral angle mapper sam correlation mahalanobis library match hqi
- Needs: nothing

## DModX

- Title: DModX
- Stage: explore
- Purpose: Distance of a sample to the model plane.
- Also called: distance to model residual sd simca umetrics outlier
- Needs: response
- On the page: chart-outliers
- Script name: FittedPipeline.diagnostics

## HotellingT2

- Title: Hotelling T2
- Stage: explore
- Purpose: How far a sample lies from the centre of the model.
- Also called: t2 t-squared mahalanobis outlier limit extreme
- Needs: response
- On the page: chart-outliers
- Script name: FittedPipeline.diagnostics

## QResiduals

- Title: Q residuals
- Stage: explore
- Purpose: What the model cannot describe in a spectrum.
- Also called: spe squared prediction error residual variance outlier jackson mudholkar unknown component
- Needs: response
- On the page: chart-outliers
- Script name: FittedPipeline.diagnostics

## mccvOutlierMap

- Title: Outliers by repeated splitting
- Stage: explore
- Purpose: Finds samples that are predicted badly, or very differently, whichever samples train the model.
- Use it when: You suspect wrong reference values, or outliers that hide each other in one single fit.
- Not when: You want a rule for leaving samples out. A flag is a reason to look at the sample, not to remove it.
- Also called: monte carlo cross validation, outlier, wrong reference, masking, swamping
- Needs: response
- Compare with: StudentizedResiduals, sampleDiagnostics
- Evidence: validation_patworks.json#mccv; validation_reference.json#mccv
- Time: 17 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| numResamples | Random splits | splits | 250 | 250 |
| sampleFraction | Share of the samples that trains the model in each split | | 0.8 | 0.8 |
| groups | Keeps the scans of a batch together; needs at least 4 batches | | none | true when samples were scanned more than once |
| thresholdZ | How far from the middle a sample must lie to be flagged | robust SD | 3 | 3 |

<!-- expect: \d+ of \d+ samples stand out -->
```js
// Error of every sample over 250 random splits: high mean = suspicious reference, high spread = pulls the model.
const batches = new Set(cal.groups).size;
const groups = whole && batches >= 4; // fewer cannot be split again and again
const map = await pw.mccvOutlierMap(template, cal, { groups });
print(`${map.flaggedIds.length} of ${cal.rows} samples stand out${map.flaggedIds.length ? `: ${map.flaggedIds.join(", ")}` : ""}`);
if (whole && !groups) print(`Samples were drawn one by one: whole batches need at least 4 of them, and there are ${batches}. A batch that is wrong as a whole can then stay hidden.`);
table(map.rows.slice().sort((a, b) => b.meanAbsError - a.meanAbsError).slice(0, 5).map((r) => ({ id: r.id, "mean error": +r.meanAbsError.toFixed(3), "SD of error": +r.errorSD.toFixed(3), verdict: r.category })));
plot.scatter({ x: map.rows.map((r) => r.meanAbsError), y: map.rows.map((r) => r.errorSD), labels: map.rows.map((r) => r.id), xLabel: "mean absolute error", yLabel: "SD of the error", title: "Outlier map" });
```

## scoreEllipse

- Title: Ellipse for a score plot
- Stage: explore
- Purpose: Draws the T2 limit around scores.
- Also called: confidence ellipse scores hotelling
- Needs: nothing

## latentDiagnostics

- Title: T2 and Q at every component count
- Stage: explore
- Purpose: Shows how the outlier limits move with model size.
- Also called: number of components overfitting q t2
- Needs: response

## kernelTwoSampleTest

- Title: Do two sets of spectra differ?
- Stage: explore
- Purpose: Tests whether new spectra come from the same population.
- Also called: mmd drift distribution shift similarity test new batch season
- Needs: new spectra

# Figures

## spectra+SpectraPlot

- Title: figure of the spectra
- Stage: explore
- Purpose: Draws every spectrum over the axis, coloured by what you name, or the mean of each group with its standard deviation.
- Use it when: You want to see spectra that the chart of the page does not show: after steps of your own, of some samples only, two sets under each other, or as a mean per batch or class. A line that leaves the others is a sample to look at: tap it for its name. Colours in the order of the response where the lines spread mean that the band there says something of it. The CSV under the figure holds every spectrum.
- Not when: You want to know which samples are outliers: a line can look ordinary and be one, so look at T² and Q. Of more than maxLines spectra only some are drawn, so the odd one can be missing; the note says how many. More than seven groups cannot be told apart by colour: the others are grey. The mean of a group hides its members, and a standard deviation of 2 or 3 spectra says little.
- Also called: figure, chart, overlay, mean spectrum, average spectrum, look at the spectra
- Needs: nothing
- Compare with: PCA, HotellingT2, QResiduals
- Evidence: plots_patworks.json#spectra.cases[the mean of each group, and a shaded range]; plots_reference.json#spectra.byRole

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| colorBy | "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample. Text and at most 10 different whole numbers are groups; other numbers lie on a scale; grey has no value | | none | "response" |
| summary | "mean" draws the mean of each group and ± 1 standard deviation around it, in place of the spectra | | "none" | "none"; "mean" with many samples |
| exclude | Ranges of the axis to shade: [1400, 1500], or a list of them. It leaves nothing out of the figure or its numbers | axis units | none | what the model does not see |
| maxLines | Most spectra drawn, evenly spread, with the mean of all and lines at ± 1 standard deviation from it. The file has every one | lines | 200 | 200 |

<!-- expect: as measured: \S.* lies farthest from the mean, \d+\.\d times as far as usual -->
<!-- expect: after SNV: \S.* lies farthest from the mean, \d+\.\d times as far as usual -->
```js
// The calibration spectra as measured and after SNV, and the one that lies farthest from the mean: find its line.
const sets = { "as measured": cal, "after SNV": pw.preprocess(cal, [pw.snv()]) };
const colorBy = cal.y.some(Number.isFinite) ? "response" : cal.classes ? "class" : undefined;
for (const [title, set] of Object.entries(sets)) {
  plot(await pw.plots.spectra(set, { colorBy, title: `Spectra ${title}` }));
  const { tables } = await pw.plots.spectra(set, { summary: "mean" }); // the numbers of a figure, without drawing it
  const mean = tables[0].matrix.values;
  const distance = set.ids.map((_, i) => Math.sqrt(mean.reduce((sum, m, j) => sum + (set.X[i * set.cols + j] - m) ** 2, 0)));
  const usual = distance.slice().sort((a, b) => a - b)[Math.floor(set.rows / 2)];
  const far = distance.indexOf(Math.max(...distance));
  print(`${title}: ${set.ids[far]} lies farthest from the mean, ${(distance[far] / usual).toFixed(1)} times as far as usual`);
}
```

## correlation

- Title: figure of the correlation with the response
- Stage: explore
- Purpose: Draws how strongly each variable follows the response, r from -1 to 1 over the axis, and marks the strongest.
- Use it when: You want to see where along the axis the response shows itself, before you choose a range or a preprocessing. Broad bands of high r, positive or negative, are where a model can learn; draw it once as measured and once after a step, and see whether the step brings the bands out. With a fitted pipeline as the first argument it is that of the spectra as they reach its model. y takes another value of the samples, such as a temperature: what else do the spectra follow?
- Not when: You want to choose single wavelengths by it: of hundreds, some follow any response by chance, the more so with few samples, and scattered peaks of high r say just that. A low r does not make a wavelength useless: a model may need it to take away what disturbs the others. A high one can come from something that varies along with the response. r sees straight lines alone, and one extreme sample can make it.
- Also called: correlogram, correlation spectrum, pearson, r, informative wavelengths, figure, chart
- Needs: response
- Compare with: spectra+SpectraPlot, loadings+LoadingsPlot, correlationLoadings
- Evidence: plots_patworks.json#correlation.pearson; plots_patworks.json#correlation.pairwise; plots_reference.json#correlation.gaps

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| response | The name of the response, of several; not needed with a model that is of one alone | | none | leave out |
| y | What to correlate with, in place of the response: the name of a column of the file that holds numbers, that of a response, or a list with one value per sample. A sample without a value is left out | | none | leave out |
| exclude | Ranges of the axis to shade: [1400, 1500], or a list of them. It leaves nothing out of the figure or its numbers | axis units | none | what the model does not see |

<!-- expect: as measured: r is -?\d\.\d\d at \S+, and beyond 0\.5 in \d+ of \d+ variables -->
<!-- expect: after SNV: r is -?\d\.\d\d at \S+, and beyond 0\.5 in \d+ of \d+ variables -->
```js
// Where along the axis do the spectra follow the response, as measured and after SNV?
const sets = { "as measured": cal, "after SNV": pw.preprocess(cal, [pw.snv()]) };
for (const [title, set] of Object.entries(sets)) {
  const figure = await pw.plots.correlation(set, { title: `Correlation with the response, ${title}` });
  plot(figure);
  const [places, r] = figure.tables[0].columns.map(({ values }) => Array.from(values));
  const at = r.reduce((best, v, j) => (Math.abs(v) > Math.abs(r[best]) || Number.isNaN(r[best]) ? j : best), 0);
  print(`${title}: r is ${r[at].toFixed(2)} at ${+places[at].toPrecision(6)}, and beyond 0.5 in ${r.filter((v) => Math.abs(v) > 0.5).length} of ${r.length} variables`);
}
```

## scores+ScoresPlot+addConfidenceEllipse

- Title: figure of the scores
- Stage: explore
- Purpose: Draws two components of a PCA or a model against each other, coloured by what you name, with the T² limit or an ellipse around each group.
- Use it when: You want to see how samples lie to each other on two components of a PCA of any kind (rotated, sparse, robust, kernel, also at the end of fitSteps) or of a PLS, PCR or PLS-DA, or new samples on those of a calibration. Colours that run from one side to the other mean that these components follow the response. Samples outside the dashed limit have their names beside them (the 12 farthest, as far as there is room; the table says which others are): look at their spectra. Give new samples as the dataset, and the limit stays that of the calibration.
- Not when: You want a verdict on one sample. At 95 % about 1 good sample in 20 lies outside; one inside can lie far out in the next components, or in Q. PLS and PLS-DA were fitted to pull the calibration samples apart: how far apart they look here says nothing of new ones, so cross-validate. ellipse: "group" is no limit but the spread of a group, and from 3 or 4 samples it says little. The sign of a component means nothing.
- Also called: score plot, scatter plot, pca plot, clusters, groups, t1 t2, confidence ellipse, hotelling, figure, chart
- Needs: nothing
- Compare with: PCA, scoreEllipse, HotellingT2, QResiduals, spectra+SpectraPlot
- Evidence: plots_patworks.json#scores.limit; plots_patworks.json#scores.whitened; plots_patworks.json#drawn.cases[scores_components_ellipse]; plots_reference.json#scores.limits; plots_reference.json#scores.ellipses

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | The two components that are drawn, counted from 1. A model with one component is drawn over the number of the sample, whatever you give | | [1, 2] | [1, 2], then [1, 3] |
| colorBy | "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample. Text and at most 10 different whole numbers are groups, nine with a colour and a shape of their own; other numbers lie on a scale; grey has no value | | none | "response" |
| ellipse | true draws the T² limit of the model for a new sample; "group" an ellipse around each group of colorBy that would hold the share confidence of a large group; false nothing | | true | true; "group" with classes |
| confidence | Share of good samples inside of the limit, or of a group inside of its ellipse | | 0.95 | 0.95 |

<!-- expect: \d+ of \d+ samples are outside the limit; 5 % would be \d+\.\d -->
<!-- expect: the centres of .+ and .+ are \d+\.\d\d times the length of an ellipse apart -->
```js
// The spectra after SNV on the first two components of a PCA: do they follow the reference, and which sample lies far out?
const spectra = pw.preprocess(cal, [pw.snv()]);
const model = await pw.pca({ numComponents: cal.cols > 3 ? 3 : 2 }).fit(spectra);
const known = cal.y.some(Number.isFinite);
const figure = await pw.plots.scores(model, spectra, { colorBy: known ? "response" : cal.classes ? "class" : undefined });
plot(figure);
print(`${figure.info.numOutside ?? 0} of ${cal.rows} samples are outside the limit; 5 % would be ${(0.05 * cal.rows).toFixed(1)}`);
// The same samples in groups: their classes, or the lower and the upper half of the reference (without one: of their order).
const values = Array.from(known ? cal.y : cal.ids.keys());
const middle = values.slice().sort((a, b) => a - b)[Math.floor(cal.rows / 2)];
const colorBy = cal.classes ? "class" : values.map((v) => (v < middle ? "lower half" : "upper half"));
const grouped = await pw.plots.scores(model, spectra, { colorBy, ellipse: "group" });
plot(grouped);
const pairs = (grouped.info.ellipses ?? []).flatMap((a, k, all) => all.slice(k + 1).map((b) => ({ a, b, apart: Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) / Math.max(a.width, b.width) })));
const [{ a, b, apart } = {}] = pairs.sort((one, other) => other.apart - one.apart);
if (a) print(`the centres of ${a.group} and ${b.group} are ${apart.toFixed(2)} times the length of an ellipse apart`); // under 1 the two lie over each other
```

## loadings+LoadingsPlot

- Title: figure of the loadings
- Stage: explore
- Purpose: Draws the loadings, or the weights, of a model over the axis, a line for each component, with the share of the variance that each explains.
- Use it when: You want to know what a component is made of. Its peaks and dips are the bands that rise and fall together in it: compare them with the spectra of what the samples contain, or of water and scatter. A component whose line is noise all along describes noise: the model has one too many. For PLS, kind: "weights" shows where the spectra vary with the response, the loadings what else varies with that. A line has gaps where the steps before the model left variables out.
- Not when: You want to know which variables matter for the prediction: use vip() or the coefficients; a large loading can be of something that the response does not follow. The sign of a component of a PCA is arbitrary, so compare shapes, not signs. After a derivative the peaks are those of the derivative, not of the spectra. More than seven lines cannot be told apart: take the map of loadingsHeatmap.
- Also called: loading plot, weights, p1, components, spectral pattern, eigenvectors, figure, chart
- Needs: response
- Model: pls
- Compare with: loadingsHeatmap, correlationLoadings, PCA, VIPSelector, spectra+SpectraPlot
- Evidence: plots_patworks.json#loadings.lines; plots_patworks.json#loadings.weights; plots_patworks.json#drawn.cases[loadings_multiple]; plots_reference.json#loadings.pls

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | The components that are drawn, counted from 1: a number or a list of at most seven. Without it the first three. A component keeps its colour whichever are beside it | | none | leave out, then [4, 5, 6] |
| kind | "loadings", or "weights": the X weights of a PLS or a PLS-DA, which other models do not have | | "loadings" | "loadings" |
| exclude | Ranges of the axis to shade: [1400, 1500], or a list of them. It leaves nothing out of the figure or its numbers | axis units | none | leave out |

<!-- expect: LV1 is largest at \S+, and explains \d+\.\d % of the spectra and \d+\.\d % of the response -->
```js
// What each latent variable of the model is made of, and where along the axis it is largest.
const fitted = await template.fit(cal);
const figure = await pw.plots.loadings(fitted, cal, {});
plot(figure);
plot(await pw.plots.loadings(fitted, cal, { kind: "weights", components: 1 })); // where the spectra vary with the response
const { columns, values } = figure.tables[0].matrix;
const { explainedX, explainedY, components } = figure.info;
for (const [k, c] of components.entries()) {
  const line = Array.from(values.slice(k * columns.length, (k + 1) * columns.length));
  const at = line.reduce((best, v, j) => (Math.abs(v) > Math.abs(line[best]) ? j : best), 0);
  print(`LV${c} is largest at ${+columns[at].toPrecision(6)}, and explains ${explainedX[k].toFixed(1)} % of the spectra and ${explainedY[k].toFixed(1)} % of the response`);
}
```

## loadingsHeatmap

- Title: map of the loadings
- Stage: explore
- Purpose: Draws the loadings of up to ten components, or of those you name, as a map: the axis across, a row for each component, blue below zero and red above it.
- Use it when: You want to see many components at once: where along the axis each is at work, and from which one on the rows are nothing but fine stripes, which is noise. Broad patches of one colour are bands. A tap on the map says the place, the component and the value. normalize: "component" brings each row to the same strength, so that the shape of a weak one is seen beside a strong one.
- Not when: You want to read values or shapes of a few components: lines show them better, so use loadings. With normalize: "component" the colours of two rows cannot be compared, and a row of noise looks as strong as the first component. The sign of a component of a PCA is arbitrary: blue in one model can be red in the next. On a narrow screen several wavelengths share a pixel, and the strongest of them is seen.
- Also called: heat map, heatmap, many components, colour map, diverging, figure, chart
- Needs: nothing
- Compare with: loadings+LoadingsPlot, scree+ExplainedVariancePlot, PCA
- Evidence: plots_patworks.json#loadings.heatmap; plots_reference.json#loadings.pls

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | The components that are drawn, counted from 1: a number or a list. Without it all, at most the first ten | | none | leave out |
| kind | "loadings", or "weights": the X weights of a PLS or a PLS-DA, which other models do not have | | "loadings" | "loadings" |
| normalize | "component" divides each component by its largest absolute value, so that weak ones are seen; the table has what each was divided by | | "none" | "none", then "component" |

<!-- expect: PC\d+ is the least steady: its loadings change by \d+ % of their size from one variable to the next, those of PC1 by \d+ % -->
```js
// The components of a PCA after SNV: from which one on is there only noise?
const spectra = pw.preprocess(cal, [pw.snv()]);
const model = await pw.pca({ numComponents: Math.min(8, cal.cols - 1, cal.rows - 1) }).fit(spectra);
const figure = await pw.plots.loadingsHeatmap(model, spectra, { normalize: "component" });
plot(figure);
plot(await pw.plots.loadingsHeatmap(model, spectra, {})); // as they are
// How much each row changes from one variable to the next: little in bands, much in noise.
const { columns, values } = figure.tables[0].matrix;
const unsteady = figure.info.components.map((_, k) => {
  const row = Array.from(values.slice(k * columns.length, (k + 1) * columns.length));
  const sum = (list) => list.reduce((total, v) => total + Math.abs(v), 0);
  return Math.round((100 * sum(row.slice(1).map((v, j) => v - row[j]))) / sum(row));
});
const most = unsteady.indexOf(Math.max(...unsteady));
print(`PC${most + 1} is the least steady: its loadings change by ${unsteady[most]} % of their size from one variable to the next, those of PC1 by ${unsteady[0]} %`);
```

## scree+ExplainedVariancePlot

- Title: figure of the explained variance
- Stage: explore
- Purpose: Draws how much of the variance of the spectra each component explains, as bars, and the sum so far as a line; for PLS and PLS-DA that of the response or the classes beside it.
- Use it when: You want to see how many components carry the structure of the spectra: where the bars become small and stay so, the rest is detail or noise. For PLS look at both: a component with little of X and much of Y is where the response is found; one with much of X and little of Y describes something else, such as scatter. threshold draws a line, and the figure says how many components reach it.
- Not when: You want to choose the number of components of a model that predicts: the share of Y only grows, also when the model learns noise, so cross-validate. A high share of X is no merit either: scatter alone can make 99 %, and the band you need can lie in the last percent. A share such as 95 % is a habit, not a rule. Of a kernel PCA it is of what the kernel sees.
- Also called: scree plot, elbow, cumulative variance, how many components, eigenvalues, r2x, r2y, figure, chart
- Needs: response
- Model: pls
- Compare with: PCA, crossValidate, loadings+LoadingsPlot, loadingsHeatmap
- Evidence: plots_patworks.json#loadings.scree; plots_patworks.json#drawn.cases[variance_custom]; plots_reference.json#loadings.pls

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| threshold | A share of the variance: a dashed line there, and how many components reach it, of X and of Y, in the figure and in info.reachedX and info.reachedY (null where all of them do not) | share, 0 to 1 | none | 0.95 |

<!-- expect: \d+ LV explain \d+\.\d % of the spectra and \d+\.\d % of the response; the cross-validation leaves \d+\.\d % of it unexplained -->
```js
// What the components of the model explain of its calibration, and what a cross-validation leaves of the response.
const fitted = await template.fit(cal);
const figure = await pw.plots.scree(fitted, { threshold: 0.95 });
plot(figure);
plot(await pw.plots.scree(await pw.pca({ numComponents: Math.min(6, cal.cols, cal.rows - 1) }).fit(cal))); // the spectra alone, as measured
const { numComponents, cumulativeX, cumulativeY } = figure.info;
const cv = await pw.crossValidate(template, cal, folds);
const mean = cal.y.reduce((a, b) => a + b, 0) / cal.rows;
const left = (100 * cv.rmse ** 2) / (cal.y.reduce((sum, v) => sum + (v - mean) ** 2, 0) / cal.rows);
print(`${numComponents} LV explain ${cumulativeX.at(-1).toFixed(1)} % of the spectra and ${cumulativeY.at(-1).toFixed(1)} % of the response; the cross-validation leaves ${left.toFixed(1)} % of it unexplained`);
```

## biplot

- Title: figure of samples and variables together
- Stage: explore
- Purpose: Draws the samples and the variables on two components of a model in one figure: points for the samples, arrows for the variables.
- Use it when: The variables are few and have names, such as measured properties, the features of bands or a filter instrument: a sample that lies far along an arrow is high in that variable, one on the other side low. Arrows in one direction rise together, opposite ones against each other, at a right angle they have nothing to do with each other. Which variables set a group of samples apart?
- Not when: The variables are the wavelengths of a spectrum: neighbours say the same, and their arrows lie in a bundle. Use loadings, or correlationLoadings. The two components can leave much out; their shares stand at the axes. The arrows are drawn longer or shorter by one factor, which the legend says: only their directions and their lengths beside each other count.
- Also called: scores and loadings, gabriel, arrows, vectors, which variables, figure, chart
- Needs: nothing
- Compare with: scores+ScoresPlot+addConfidenceEllipse, loadings+LoadingsPlot, correlationLoadings, PCA
- Evidence: plots_patworks.json#loadings.biplot; plots_patworks.json#loadings.largest; plots_reference.json#loadings.biplot

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | The two components that are drawn, counted from 1 | | [1, 2] | [1, 2] |
| scaling | "scores": the distances between samples are true. "loadings": of a PCA, the length of an arrow is the spread of its variable, and the angle between two their correlation. "symmetric": halfway, neither quite true | | "symmetric" | "symmetric" |
| colorBy | Colours the samples, as in the figure of the scores: "response", "role", "group", "class", a column of the file or a list | | none | "class" or "response" |
| maxVariables | How many variables are drawn, those with the longest arrows; the table has all. "all" draws every one, more than 30 as one line in their order | variables | 30 | 30 |
| variableLabels | Names for the variables, one for each that reaches the model, in place of their own or their places on the axis | | none | leave out |
| showArrows | false draws a diamond at the end of each arrow in place of the arrow | | true | true |

<!-- expect: the longest arrow is that of \S+; \S.* lies farthest along it, \S.* farthest against it -->
```js
// Some forty wavelengths after SNV as variables, and the samples: which wavelength pulls them apart most?
const step = Math.ceil(cal.cols / 40);
const spectra = pw.preprocess(cal, [pw.snv(), pw.selectFeatures({ features: Array.from(cal.axis.keys()).filter((j) => j % step === 0) })]);
const model = await pw.pca({ numComponents: 2 }).fit(spectra);
const colorBy = cal.y.some(Number.isFinite) ? "response" : cal.classes ? "class" : undefined;
const figure = await pw.plots.biplot(model, spectra, { colorBy });
plot(figure);
const [samples, variables] = figure.tables.map(({ columns }) => columns.map(({ values }) => Array.from(values)));
const longest = variables[3].indexOf(Math.max(...variables[3]));
// A sample times the arrow: how high it is in that variable, as far as the two components show it.
const along = samples[0].map((_, i) => samples[1][i] * variables[1][longest] + samples[2][i] * variables[2][longest]);
const [most, least] = [Math.max(...along), Math.min(...along)].map((v) => samples[0][along.indexOf(v)]);
print(`the longest arrow is that of ${variables[0][longest]}; ${most} lies farthest along it, ${least} farthest against it`);
```

## correlationLoadings

- Title: figure of the correlation loadings
- Stage: explore
- Purpose: Draws each variable by its correlation with two components, within a circle on which all of its variance is explained, with the response or the classes beside them.
- Use it when: You want to know how much of each variable two components explain, weak bands beside strong ones: loadings show the strong ones alone. On the outer circle a variable is explained whole, beyond the inner one by more than half, in the middle not at all. Variables that lie near the response, or right across from it, carry it. The names of the best explained are written, and a tap says any other.
- Not when: The variables are few and you want to see the samples too: use biplot. A variable in the middle can still be explained by the next components. Noise is drawn as large as signal, since every variable has the same weight here: a wavelength that hardly varies can lie far out by chance with few samples. Neighbouring wavelengths lie in a chain; a place on the axis is easier to find in loadings.
- Also called: correlation circle, circle of correlations, explained variables, unit circle, martens, figure, chart
- Needs: response
- Model: pls
- Compare with: loadings+LoadingsPlot, biplot, correlation, scree+ExplainedVariancePlot
- Evidence: plots_patworks.json#loadings.correlationLoadings; plots_patworks.json#loadings.responses; plots_reference.json#loadings.pls

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | The two components that are drawn, counted from 1 | | [1, 2] | [1, 2], then [1, 3] |
| colorBy | "explained": by the share of the variable that the two components explain; "none": all in one colour | | "explained" | "explained" |
| highlight | Whose names are written: "outer", the best explained beyond the inner circle, at most 20; "all"; "none"; or a list of names or places on the axis, such as [1450, 1940] | | "outer" | "outer" |
| variableLabels | Names for the variables, one for each that reaches the model, in place of their own or their places on the axis | | none | leave out |
| showResponses | Draws the response of a PLS, or the classes of a PLS-DA, at their correlations with the two components | | true | true |

<!-- expect: LV1 and LV2 explain more than half of \d+ of \d+ variables; the response correlates by -?\d\.\d\d and -?\d\.\d\d with them -->
```js
// How much of each variable do the first two latent variables of the model explain, and where is the response?
const two = pw.pipeline(...template.steps.slice(0, -1), { ...template.steps.at(-1), components: 2 }); // two of them, also where the model has one
const fitted = await two.fit(cal);
const figure = await pw.plots.correlationLoadings(fitted, cal, {});
plot(figure);
const { numOuter, responseCorrelations: [response = [NaN, NaN]] } = figure.info;
print(`LV1 and LV2 explain more than half of ${numOuter} of ${figure.tables[0].columns[0].values.length} variables; the response correlates by ${response.map((r) => r.toFixed(2)).join(" and ")} with them`);
```

## coefficients

- Title: figure of the regression vector
- Stage: model
- Purpose: Draws the regression coefficients of a model over the axis: what each variable adds to the prediction, per unit of its signal.
- Use it when: You want to see what a model does with a spectrum. The prediction is the spectrum, as the steps before the model leave it, times this line, plus a constant. Smooth waves at bands you know are a good sign; a line that jumps from one wavelength to the next is a model with too many components, or with too few samples. Compare it for one component more and one less: what matters stays.
- Not when: You take a large coefficient for an important wavelength: where the signal hardly varies a large one does little, so look at plots.importance too. Nor is its sign that of the band: coefficients also take away what other substances add there. After a derivative the line belongs to the derivative. How sure each one is, plots.bootstrap shows.
- Also called: regression coefficients, b vector, beta, b-coefficients, weights of the wavelengths, figure, chart
- Needs: response
- Model: pls, pcr, huberPls
- Compare with: importance, bootstrap+plotBootstrapCI, loadings+LoadingsPlot, PLS
- Evidence: plots_patworks.json#uses.coefficients; plots_reference.json#uses.coefficients

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| response | Of a model of several responses the name of the one that is drawn; without it such a model is refused | | none | leave out |
| exclude | Ranges of the axis to shade: [1400, 1500], or a list of them. It leaves nothing out of the figure or its numbers | axis units | none | leave out |

<!-- expect: \d+ components?: the largest coefficient is at \S+, and from one variable to the next they change by \d+ % of their size -->
```js
// The regression vector with few components and with those of the model: when does it begin to jump?
const last = template.steps.at(-1);
for (const components of new Set([1, last.components])) {
  const fitted = await pw.pipeline(...template.steps.slice(0, -1), { ...last, components }).fit(cal);
  const figure = await pw.plots.coefficients(fitted, cal, {});
  plot(figure);
  const [places, b] = figure.tables[0].columns.map(({ values }) => Array.from(values));
  const sum = (list) => list.reduce((total, v) => total + Math.abs(v), 0);
  const largest = b.reduce((best, v, j) => (Math.abs(v) > Math.abs(b[best]) ? j : best), 0);
  const jumps = Math.round((100 * sum(b.slice(1).map((v, j) => v - b[j]))) / sum(b));
  print(`${components} component${components > 1 ? "s" : ""}: the largest coefficient is at ${+places[largest].toPrecision(6)}, and from one variable to the next they change by ${jumps} % of their size`);
}
```

## importance

- Title: figure of VIP or the selectivity ratio
- Stage: select
- Purpose: Draws how much a PLS or PLS-DA model leans on each variable, over the axis: the VIP with a line at 1, or the selectivity ratio.
- Use it when: You want to know which parts of the spectrum a PLS model leans on, and compare them with the bands you know. The two answer different questions. VIP: where do the components that explain the response have their weight? The mean of its square is 1. Selectivity ratio: how much of what varies at a wavelength goes with the prediction? A wavelength high in both is a good candidate for a filter.
- Not when: You take 1 for a test: with reference values dealt out at random many wavelengths lie above it too. How sure a VIP is, plots.bootstrap shows. If you leave out what is below the line and cross-validate afterwards, the error is too good; FoldPLSSelector chooses again in every fold. Models without such components have neither: see plots.coefficients.
- Also called: vip plot, variable importance in projection, selectivity ratio, important wavelengths, target projection, figure, chart
- Needs: response
- Model: pls
- Compare with: VIPSelector, SRSelector, coefficients, bootstrap+plotBootstrapCI, regions+FeatureSelectionPlot
- Evidence: plots_patworks.json#uses.importance; plots_reference.json#uses.vip; plots_reference.json#uses.sr

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| method | "vip", or "sr" for the selectivity ratio: that of the samples in the dataset, and without a dataset that of the samples the model was fitted on | | "vip" | "vip", then "sr" |
| threshold | Where the dashed line stands, and what counts as above it. Without it 1 for the VIP and no line for the ratio; null draws none | | none | leave out |
| exclude | Ranges of the axis to shade: [1400, 1500], or a list of them. It leaves nothing out of the figure or its numbers | axis units | none | leave out |

<!-- expect: \d+ of \d+ variables have a VIP above 1, most of all \S+; the selectivity ratio is largest at \S+ -->
```js
// Which part of the spectrum does the model lean on, by VIP and by the selectivity ratio?
const fitted = await template.fit(cal);
const vip = await pw.plots.importance(fitted, cal, {});
const ratio = await pw.plots.importance(fitted, cal, { method: "sr" });
plot(vip, ratio);
const [first, second] = [vip, ratio].map(({ tables: [{ columns: [{ values: places }, { values }] }] }) => +places[Array.from(values).indexOf(Math.max(...values))].toPrecision(6));
print(`${vip.info.numAbove} of ${vip.tables[0].columns[1].values.length} variables have a VIP above 1, most of all ${first}; the selectivity ratio is largest at ${second}`);
```

## contributions

- Title: figure of why a sample is unusual
- Stage: model
- Purpose: Draws what each variable adds to the Q or the T² of one sample, beside what it adds on average.
- Use it when: A sample lies outside a limit and you want to know where in the spectrum. For Q, a high narrow place is a new band or a spike; a part everywhere is a baseline, scatter or noise. For T², it is where the sample has more or less than usual of what the model knows. Read the line against the grey one: noisy regions always add much, so only what stands out from the average counts. Then look at the spectrum itself there.
- Not when: You take the largest wavelength for the cause: the model fits what it can of a new band with its own loadings, so a part of it shows elsewhere, or in T² instead of Q. A sample within both limits has nothing to explain. After a derivative one band gives several peaks. Of a plsda() they say why a sample is unusual, not why it was given a class.
- Also called: contribution plot, why, outlier, fault diagnosis, alarm, q residual, hotelling, spe, figure, chart
- Needs: response
- Model: pls, pcr
- Compare with: modelContributions, QResiduals, HotellingT2, scores+ScoresPlot+addConfidenceEllipse
- Evidence: plots_patworks.json#uses.contributions; plots_reference.json#uses.contributions; check_plsda.mjs[whose sums are T² and Q of diagnostics] of a PLS-DA

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| row | The sample: its name as text, or its number, counted from 1. A number that is also the name of another sample is refused | | must be given | the name of the sample |
| statistic | "q", what the model leaves over of the spectrum, or "t2", how far it lies from the centre within the model | | "q" | the one that raised the alarm |
| calibration | A dataset for the grey line. Without it the calibration samples among the data, and without those all of them | | none | cal, when you draw a new sample |
| exclude | Ranges of the axis to shade: [1400, 1500], or a list of them. It leaves nothing out of the figure or its numbers | axis units | none | leave out |

<!-- expect: \S.* has the highest (Q|T²), \d+\.\d times the average; most of it comes from \S+ -->
```js
// The calibration sample that fits the model worst, and where in its spectrum.
const fitted = await template.fit(cal);
const { rows } = await fitted.diagnostics(cal);
const total = rows.reduce((sum, { q }) => sum + q, 0);
const signal = cal.X.reduce((sum, v) => sum + v * v, 0);
const statistic = total > 1e-20 * signal ? "q" : "t2"; // with as many components as the spectra have directions nothing is left over
const worst = rows.reduce((most, row) => (row[statistic] > most[statistic] ? row : most));
const figure = await pw.plots.contributions(fitted, cal, { row: worst.id, statistic });
plot(figure);
const { total: own, averageTotal, top5 } = figure.info;
print(`${worst.id} has the highest ${statistic === "q" ? "Q" : "T²"}, ${(own / averageTotal).toFixed(1)} times the average; most of it comes from ${+top5[0].toPrecision(6)}`);
```

## stability

- Title: figure of how stable a selection is
- Stage: select
- Purpose: Draws in how large a share of the resamples a selection chose each variable, over the axis, with the mean spectrum behind.
- Use it when: You have run selectionStability and want to see where along the spectrum the choice comes back. High and narrow: the same variables each time. A low broad hill: neighbours take each other's place, and the band is what you can trust, not the wavelength. Peaks at bands of the mean spectrum that you know are worth more than peaks on a flat, noisy part.
- Not when: You take the threshold for a test: a share of 0.8 is no p-value, and with reference values dealt out at random some variables come back often too; selectionStability shows how to compare. Stable is not good: whether the model predicts takes a cross-validation with the choice in every fold. Several scans of one sample make every choice look stable, unless whole batches are drawn.
- Also called: selection frequency, stability selection, how often chosen, reproducible variables, figure, chart
- Needs: response
- Compare with: selectionStability, regions+FeatureSelectionPlot, importance
- Evidence: plots_patworks.json#uses.stability

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| threshold | A share of the resamples: a dashed line, and which variables reach it. Without it that of the result; a list of shares has none; null draws none | share, 0 to 1 | none | leave out |
| meanSpectrum | Whether the mean spectrum of the data stands behind, scaled from its lowest value, 0, to its highest, 1 | | true | true |

<!-- expect: \d+ of \d+ variables were chosen in at least 80 % of \d+ resamples, most often \S+ -->
```js
// The tenth of the variables with the highest VIP, chosen anew on twenty parts of the samples: which come back?
const units = new Set(whole ? cal.groups : cal.ids).size;
const choose = await pw.plsSelectionWorkflow({ topK: Math.ceil(cal.cols / 10), numComponents: Math.max(1, Math.min(2, cal.cols, Math.floor(units / 2) - 1)) });
const result = await pw.selectionStability(choose, cal, { numResamples: 20, groups: whole }); // whole batches when they are kept whole
const figure = await pw.plots.stability(result, cal, {});
plot(figure);
const often = Array.from(result.selectionFrequency);
print(`${figure.info.numStable} of ${cal.cols} variables were chosen in at least 80 % of ${figure.info.numResamples} resamples, most often ${+cal.axis[often.indexOf(Math.max(...often))].toPrecision(6)}`);
```

## regions+FeatureSelectionPlot

- Title: figure of the selected ranges
- Stage: select
- Purpose: Shades over the mean spectrum the wavelengths that a selection kept: of a fitted model, a search or a list of your own.
- Use it when: A step or a search has chosen variables and you want to see where they lie. It takes a fitted model with such steps, and brings two one after the other back to the axis; the result of intervalPLSSearch, multiIntervalPLSSearch, carsSelect and their like, or of vip(); or true and false for each variable. Do the ranges lie on bands of what you measure, or on the noisy end of the spectrum?
- Not when: You want to know whether the choice is good: that takes a cross-validation with the choice in every fold, and the RMSECV of a search is too good, as the same samples chose. Or whether it would come back: plots.stability. A single line among many is a wavelength that a neighbour could replace.
- Also called: selected variables, selected ranges, interval, support, mask, excluded regions, figure, chart
- Needs: response
- Compare with: intervalPLSSearch, CARSSelector, RangeSelector, stability, importance
- Evidence: plots_patworks.json#uses.regions; plots_patworks.json#drawn.cases[selection_descending]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |

<!-- expect: the best interval, \S+ to \S+, has \d+ of \d+ variables and an RMSECV of \d+\.\d+; the VIP of the whole spectrum is above 1 in \d+ regions? -->
```js
// Where does interval PLS find the response, and where does a PLS of the whole spectrum have its weight?
const width = Math.max(2, Math.ceil(cal.cols / 10));
const search = await pw.intervalPLSSearch(cal, Object.assign({ width, components: [1, 2] }, folds));
const interval = await pw.plots.regions(search, cal, {});
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 1 })).fit(cal);
const important = await pw.plots.regions(await model.vip(), cal);
plot(interval, important);
const [low, high] = [interval.info.regions[0].low, interval.info.regions[0].high].map((v) => +v.toPrecision(6));
const best = `the best interval, ${low} to ${high}, has ${interval.info.numSelected} of ${cal.cols} variables and an RMSECV of ${search.bestScore.toPrecision(4)}`;
const { length } = important.info.regions;
print(`${best}; the VIP of the whole spectrum is above 1 in ${length} region${length === 1 ? "" : "s"}`);
```

## bootstrap+plotBootstrapCI

- Title: figure of the bootstrap intervals
- Stage: validate
- Purpose: Draws an estimate of bootstrapPLS or bootstrapPCA over the axis with its intervals, those of each variable by itself and those of all together, and marks what lies clear of the line.
- Use it when: You want to see which parts of a regression vector, a VIP or a loading would come back with other samples of the same kind. Look at the wide grey band first: it holds for all wavelengths together, and where it leaves out zero (for VIP: lies above 1) the shape is more than chance. A broad band that is wide everywhere says that there are too few samples for so many components.
- Not when: You count the marked points: they follow the narrow band, that of each wavelength by itself, and of hundreds many are clear of zero by chance. bands: "simultaneous" marks by the other. The intervals do not know that you chose the steps or the number of components. Scans of one sample drawn one by one make them too narrow: resample whole batches.
- Also called: confidence band, confidence interval, uncertainty, error band, significant wavelengths, sup-t, figure, chart
- Needs: response
- Model: bootstrapPLS
- Compare with: bootstrapPLS, bootstrapPCA, coefficients, importance, loadings+LoadingsPlot
- Evidence: plots_patworks.json#uses.bootstrap

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| quantity | "vip", "coefficients" (or "reg"), "loadings", "weights" or "scores", as far as the result has it. "auto" takes the first of these that it has | | "auto" | "coefficients" |
| column (only with quantity: "loadings") | The component of loadings, and also of weights and scores, counted from 1, or a list of at most six, each in a panel of its own. Of VIP and coefficients it is the place of the response, where there are several | | 1 | 1 |
| bands | "pointwise": the interval of each variable by itself. "simultaneous": that of all together. "both" draws both, and marks by the first | | "both" | "both", then "simultaneous" |
| threshold | Marks what has its whole interval above this value, and draws a line there. Without it 1 for the VIP; for the others marked is what leaves out zero | | none | leave out |

<!-- expect: too few samples, \d+: |of \d+ coefficients \d+ leave out zero each by itself, \d+ all together; of the VIP \d+ and \d+ lie above 1 -->
```js
// Which coefficients would come back with other samples of the same kind?
const few = (count, most) => Array.from({ length: count }, (_, i) => i).filter((i) => i % Math.ceil(count / most) === 0);
const some = await (await pw.fitSteps([pw.selectFeatures({ features: few(cal.cols, 1000) })], cal)).transform(cal.take(few(cal.rows, 200))); // of a large set a part
const components = Math.min(2, template.steps.at(-1).components);
const least = 2 * components + 2;
if (some.rows < least) print(`too few samples, ${some.rows}: a bootstrap of ${components} component${components > 1 ? "s" : ""} takes ${least}`);
else {
  const model = pw.pipeline(...template.steps.slice(0, -1), { ...template.steps.at(-1), components });
  const result = await pw.bootstrapPLS(model, some, { numBootstraps: 200, resample: whole ? "groups" : "samples", groups: whole, quantities: ["reg", "vip", "loadings"] }); // whole batches when they are kept whole
  const coefficients = await pw.plots.bootstrap(result, some, { quantity: "coefficients" });
  const vip = await pw.plots.bootstrap(result, some, {});
  plot(coefficients, vip, await pw.plots.bootstrap(result, some, { quantity: "loadings" }));
  const [{ numPointwise: [one], numSimultaneous: [all] }, { info }] = [coefficients.info, vip];
  print(`of ${coefficients.tables[0].columns[1].values.length} coefficients ${one} leave out zero each by itself, ${all} all together; of the VIP ${info.numPointwise[0]} and ${info.numSimultaneous[0]} lie above 1`);
}
```

## splits+plotCVSplits

- Title: figure of the folds of a cross-validation
- Stage: splits
- Purpose: Draws which samples each fold or split trains on and which it tests, and counts the batches that are on both sides.
- Use it when: You want to be sure what an error rests on before you believe it. Give the result of a cross-validation or a design, and groupBy the batch, the day or the sample a scan is of: a column that changes from training to test inside one group means that the model was tested on what it had almost seen. Look also for samples never tested, or many times, and for a fold with very few. Samples that share a pixel have a mixed colour.
- Not when: You want to know which design is best before you make one: cvSchemes puts several beside each other. The figure sees only the groups you name: without groupBy it cannot tell that two rows are scans of one tablet. That no group is torn does not make the folds like the future; for that they follow time.
- Also called: fold map, cross validation design, leakage, data leak, train test map, which samples are tested, nested cross validation folds, figure, chart
- Needs: response
- Compare with: makeSplits, cvSchemes, crossValidate, nestedValidate
- Evidence: plots_patworks.json#plans.splits

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| groupBy | "group", "class", the name of a column of the file or a list with one value per sample: the samples stand in its order, "batch 6" before "batch 16", and each split says how many groups it has in training and in test | | none | "group" in a study with batches |
| innerOf | Shows the inner splits of this outer split, from 1. 0 shows the outer ones | | 0 | 1 |

<!-- expect: \d+ folds, \d+ to \d+ samples in each -->
<!-- expect: (no batch is on both sides|\d+ of \d+ folds have a batch on both sides) -->
```js
// Who is tested when, on the folds on screen: is a batch, here five neighbours where the study has none, on both sides?
const batch = cal.groups ?? cal.ids.map((_, i) => `row ${5 * Math.floor(i / 5) + 1} on`);
const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const figure = await pw.plots.splits(cv, cal, { groupBy: batch });
plot(figure);
const { sharedGroups } = figure.info;
const tested = figure.tables[1].columns.find(({ name }) => name === "Test").values;
print(`${tested.length} folds, ${Math.min(...tested)} to ${Math.max(...tested)} samples in each`);
const torn = sharedGroups.filter((count) => count > 0).length;
print(torn ? `${torn} of ${tested.length} folds have a batch on both sides: the error is too low for a new batch` : "no batch is on both sides");
// A search that is judged on samples it did not see divides each training set again: groupBy has no part in that here.
const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ components }) => pw.pipeline(pw.pls({ components })), { components: [1] }, train, inner), cal.take(Array.from({ length: Math.min(cal.rows, 60) }, (_, i) => i)), { folds: 3 }).catch(() => null);
if (nested) plot(await pw.plots.splits(nested, undefined, { innerOf: 1 }));
```

## cvSchemes

- Title: figure of several ways to divide the samples
- Stage: splits
- Purpose: Puts cross-validation designs beside each other, a row for each, with the split that tests each sample and the batches that each design tears.
- Use it when: You choose how to cross-validate and want to see what "venetian", "contiguous", "random" and "group" mean for your own samples. With groupBy each row says how many batches have samples in training and test of one split: where the model must work on a new batch, take a design with none. Of two designs without torn batches the one with more folds trains on more samples.
- Not when: You want the details of one design: splits shows training, test and gap of each fold. A colour is the number of a fold and no more: the same colour in two rows is not the same fold. A design that looks tidy here can still be easy: neighbours in time are alike, so blinds through a run give an error that is too low, also without batches.
- Also called: compare cross validation, venetian blinds, contiguous blocks, random subsets, leave one batch out, fold map, which folds, figure, chart
- Needs: nothing
- Compare with: makeSplits, splits+plotCVSplits, crossValidate
- Evidence: plots_patworks.json#plans.schemes

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| groupBy | "group", "class", the name of a column or a list: the samples stand in its order, and each design says how many groups it tears | | none | "group" in a study with batches |
| numFolds | Folds of the designs that are named by a method; "loo" has one per sample | | 5 | 5 |
| seed | Start of the random numbers for "random", "group" and "stratified" | | 2300 | 2300 |
| groups | What "group" and "group-time" keep together: a list, a column, or true for the batches of the study. Without it the groups of groupBy, else those of the study | | none | leave out |
| labels | What "stratified" spreads over the folds: a list, a column, or true. Without it the classes of the study | | none | leave out |

<!-- expect: venetian tears \d+ of \d+ batches, contiguous \d+, random \d+, group 0 -->
```js
// Four ways to divide the samples: which keep a batch, here five neighbours where the study has none, on one side?
const batch = cal.groups ?? cal.ids.map((_, i) => Math.floor(i / 5));
const names = [...new Set(batch)];
const numFolds = Math.min(5, names.length, cal.rows);
if (numFolds < 2) print("venetian tears 0 of 1 batches, contiguous 0, random 0, group 0: one batch cannot be divided by batch");
else {
  const figure = await pw.plots.cvSchemes(cal, ["venetian", "contiguous", "random", "group"], { groupBy: batch, numFolds });
  plot(figure);
  const [venetian, contiguous, random, group] = figure.info.sharedGroups;
  print(`venetian tears ${venetian} of ${names.length} batches, contiguous ${contiguous}, random ${random}, group ${group}`);
}
```

## cvCurve

- Title: figure of the error over the number of components
- Stage: compare
- Purpose: Draws the error of the cross-validation, and that of the calibration beside it, against the number of components.
- Use it when: You decide how many components a model gets. The error of the calibration always falls; that of the cross-validation falls, turns flat and may rise. Take the first number at which it is flat, not the very lowest: two points further for a gain in the third figure is noise. Where the two lines part, the model begins to learn what does not hold for other samples. A lowest value at the end of the line says that you have not tried enough.
- Not when: The cross-validation divides scans of one sample or one batch: the line then falls for too long. You want to compare preprocessings: candidates draws a line for each. The value at the chosen number is no error to report, since it was chosen by it. A line that jumps up and down has too few samples to choose anything.
- Also called: rmsecv plot, rmsec, press, elbow, scree of errors, number of latent variables, number of factors, overfitting, figure, chart
- Needs: response
- Compare with: crossValidate, plsPathSearch, candidates+plotPLSComponentSelection, scree+ExplainedVariancePlot
- Evidence: plots_patworks.json#plans.curve; plots_reference.json#plans.rmsecv

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| candidate | Another recipe of a search than the one it chose, counted from 0 in the order they were given; its own best number is marked | | none | leave out |
| response | Of a cross-validation of several responses the name of the one whose RMSE is drawn: it must be given then. Another score, as with scoring: "r2", is the mean over them, as every score of a search is, and has none | | none | leave out |

<!-- expect: lowest RMSECV \S+ with \d+ of \d+ components; within 5 % of it from \d+ on; RMSEC there \S+ -->
```js
// How many components? The error of samples left out, and of the samples in the model, with 1 to 8 of them.
const rough = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...rough.foldIds.map((fold) => rough.foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(8, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: most })), cal, folds);
const figure = await pw.plots.cvCurve(cv, cal, {});
plot(figure);
const { values, calibration, best } = figure.info;
const first = Array.from(values).findIndex((value) => value <= 1.05 * values[best - 1]) + 1;
print(`lowest RMSECV ${values[best - 1].toPrecision(3)} with ${best} of ${most} components; within 5 % of it from ${first} on; RMSEC there ${calibration[first - 1].toPrecision(3)}`);
// Of a search, the recipe that lost.
const search = await pw.plsPathSearch([[], [pw.snv()]], Array.from({ length: most }, (_, k) => k + 1), cal, folds);
plot(await pw.plots.cvCurve(search, cal, { candidate: 1 - search.bestCandidate, title: "The other recipe" }));
```

## candidates+plotPLSComponentSelection

- Title: figure of the candidates of a search
- Stage: compare
- Purpose: Draws the score of every preprocessing that a search tried against the number of components, with the chosen one marked.
- Use it when: You searched over preprocessings and components and want to see how sure the choice is. Lines that run together say that the preprocessing hardly matters: take the simplest. One that is lower everywhere is better; one that is lower at a single point is luck. A line that needs two components fewer for the same error is the better model. compare draws a second search, on other folds say, as diamonds: does the same one win?
- Not when: The search has no setting for the number of components: tuning draws other settings. With more than seven lines some are grey. Do not read a difference of a few per cent: other folds would turn it round, and pairedModelComparison says whether it is more than chance. The lowest point of many is too low to report.
- Also called: compare preprocessing, which preprocessing, model selection curves, rmsecv of several, tolerance, figure, chart
- Needs: response
- Compare with: plsPathSearch, gridSearch, cvCurve, tuning, searchPath
- Evidence: plots_patworks.json#plans.candidates

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| topK | Lines that are drawn, those with the best score; the chosen one is always among them | lines | 8 | 8; 3 to see little |
| componentParameter | The setting that stands along the axis, in a grid where it has a name of its own. It finds components, numComponents, lv and the like by itself | | none | leave out |
| compare | The result of another search of the same candidates, drawn as diamonds | | none | the same search on other folds |

<!-- expect: chosen: .+ with \d+ components?, RMSECV \S+; the best of the others: .+, \S+ -->
```js
// Four recipes on the same folds: how far apart are they, and does the choice hang on one point?
const rough = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...rough.foldIds.map((fold) => rough.foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(6, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const width = 2 * Math.max(1, Math.round(cal.cols / 60)) + 1; // follows the number of channels
const slope = pw.savgol({ window: width, polyOrder: 2, derivative: 1 });
const components = Array.from({ length: most }, (_, k) => k + 1);
const search = await pw.plsPathSearch([[], [pw.snv()], [slope], [slope, pw.snv()]], components, cal, folds);
const figure = await pw.plots.candidates(search, cal, {});
plot(figure);
const { labels, ranking, bestScores, chosen, chosenComponents, chosenScore } = figure.info;
const other = ranking.find((k) => k !== chosen);
print(`chosen: ${labels[chosen]} with ${chosenComponents} component${chosenComponents > 1 ? "s" : ""}, RMSECV ${chosenScore.toPrecision(3)}; the best of the others: ${labels[other]}, ${bestScores[other].toPrecision(3)}`);
```

## searchPath

- Title: figure of how a search came to its model
- Stage: compare
- Purpose: Draws the stages of a search as columns of options, each in the colour of the best score any model with it reached, and the way of the chosen model through them.
- Use it when: You screened many pipelines and want to know which choices mattered. A column whose boxes have one colour hardly changed the result: leave that stage out next time. A column with one box far better than the rest is where the gain is. The thin lines are the next best models: when they run through many boxes, many ways lead to nearly the same error.
- Not when: You want to see the scores themselves: candidates and screening draw them. A box shows the best of all models with that option, so an option that was tried in more models has had more chances. A setting that helps only together with another one looks good by itself here. The scores are those the search chose by, and too good.
- Also called: search tree, decision path, parallel coordinates, which choices mattered, screening stages, figure, chart
- Needs: response
- Compare with: screenPLS, plsPathSearch, gridSearch, candidates+plotPLSComponentSelection, screening+ScreeningRatioPlot+ScreeningInspector
- Evidence: plots_patworks.json#plans.path

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| topK | Thin lines for so many of the next best models; 0 for none | models | 10 | 10 |
| maxNodes | Boxes in a column, 2 to 24; the options beyond stand together in one | boxes | 12 | 12 |
| chosen | Another model to trace: its modelId in a screen, else its place in the results, from 0 | | none | leave out |

<!-- expect: the way: .+; the stage that mattered most: \w[\w ]*, \S+ between its best and its worst option -->
```js
// Which stage of a small screen made the difference?
const rough = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...rough.foldIds.map((fold) => rough.foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(5, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const width = 2 * Math.max(1, Math.round(cal.cols / 60)) + 1; // follows the number of channels
const stages = { derivative: [null, pw.savgol({ window: width, polyOrder: 2, derivative: 1 })], scatter: [null, pw.snv(), pw.msc()], scaling: [null, pw.standardScale()] };
const screen = await pw.screenPLS(stages, Array.from({ length: most }, (_, k) => k + 1), cal, { foldIds: rough.foldIds });
const figure = await pw.plots.searchPath(screen, {});
plot(figure);
const { chosenOptions, stageNames, spread } = figure.info;
const top = spread.indexOf(Math.max(...spread));
print(`the way: ${chosenOptions.join(", ")}; the stage that mattered most: ${stageNames[top]}, ${spread[top].toPrecision(2)} between its best and its worst option`);
```

## tuning

- Title: figure of the score over the settings of a search
- Stage: compare
- Purpose: Draws the cross-validated score of a search over one setting as a line, or over two as a map, with the chosen one marked.
- Use it when: You tried a grid of settings and ask whether the best one stands on a plain or on a peak. A wide area in one colour is good news: the setting is not critical, and the choice will hold. A single good cell among poor ones is luck. When the chosen cell lies at the edge, widen the grid. The bars of a line are the spread between the folds; differences smaller than they are not worth a decision.
- Not when: More than two settings vary and you do not see the others: each place shows the best over them, and the note names them. You want lines over the number of components: candidates. The bars are no confidence interval of the score: folds share most of their samples. The best score of many is too good, the more so the larger the grid.
- Also called: hyperparameter, grid search heatmap, response surface of settings, score map, sensitivity to settings, best window, figure, chart
- Needs: response
- Compare with: gridSearch, randomSearch, candidates+plotPLSComponentSelection, searchPath
- Evidence: plots_patworks.json#plans.tuning

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| parameters | The name of one setting, or a list of two. Without it the first two that vary | | none | leave out; then one alone |
| logScale | "auto": a log axis for a setting above zero whose largest value is more than 100 times its smallest. "none", or the names of the settings that get one | | "auto" | "auto" |

<!-- expect: chosen: window \d+ with \d+ components?, RMSECV \S+; \d+ of \d+ settings lie within 10 % of it -->
```js
// Window of a derivative and number of components: a plain, or a peak?
const rough = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...rough.foldIds.map((fold) => rough.foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(5, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const windows = [...new Set([0.01, 0.02, 0.04, 0.08].map((part) => 2 * Math.max(1, Math.round((part * cal.cols) / 2)) + 1))]; // odd numbers of points, as parts of the axis
const grid = { window: windows, components: Array.from({ length: most }, (_, k) => k + 1) };
const model = ({ window, components }) => pw.pipeline(pw.savgol({ window, polyOrder: 2, derivative: 1 }), pw.pls({ components }));
const search = await pw.gridSearch(model, grid, cal, folds);
plot(await pw.plots.tuning(search, cal, {}));
plot(await pw.plots.tuning(search, cal, { parameters: "components" })); // the best window for each
const { bestScore, bestParameters: best, results } = search;
print(`chosen: window ${best.window} with ${best.components} component${best.components > 1 ? "s" : ""}, RMSECV ${bestScore.toPrecision(3)}; ${results.filter(({ score }) => score <= 1.1 * bestScore).length} of ${results.length} settings lie within 10 % of it`);
```

## screening+ScreeningRatioPlot+ScreeningInspector

- Title: figure of a screen of pipelines
- Stage: compare
- Purpose: Draws every model of a screen by its cross-validated error and by how many times larger that is than the error of the calibration.
- Use it when: You screened tens to thousands of pipelines and look for one that predicts well without fitting too closely. The good ones are at the lower left. A model with the same error as another and a lower ratio promises more for new samples. colorBy a stage shows whether one option fills the good corner. panels: "all" shows what the chosen model predicts, and which wavelengths the best models agree on.
- Not when: You take the lowest point for the error of the model: of hundreds one is low by luck, so test the chosen one on other samples, or judge the whole screen by nestedValidate. The ratio alone says little: a model that learns nothing has a ratio near 1. When the calibration error is near zero the ratio is large for every model with many components, and means only that.
- Also called: overfit ratio, pareto front, sweet spot, bias variance, model cloud, compare many models, figure, chart
- Needs: response
- Compare with: screenPLS, screenPLSDA, searchPath, nestedValidate
- Evidence: plots_patworks.json#plans.screening

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| colorBy | A column of screen.models: "numComponents", "numVariables", "r2CV", "family" (the preprocessing), "varSelection" or the name of a stage; a list with one value per model; null for one colour | | "numComponents" | the name of a stage |
| chosen | Another model to mark, by its modelId | | none | leave out |
| panels | "all" adds predicted against measured values of the marked model and how often the best models use each variable; it needs the samples that were screened. "cloud" is the first panel alone | | "cloud" | "all" once you have a favourite |
| response (only with panels: "all") | Of several responses the name of the one whose predictions are drawn; the errors of the screen are means over all of them | | none | leave out |

<!-- expect: \d+ models, \d+ within both limits; chosen: .+, \d+ components?, RMSECV \S+, \S+ times RMSEC -->
```js
// A small screen: where are the models that predict well and do not fit too closely?
const rough = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
const largest = Math.max(...rough.foldIds.map((fold) => rough.foldIds.filter((other) => other === fold).length));
const most = Math.max(1, Math.min(5, cal.cols - 1, cal.rows - largest - 1)); // the smallest training set, less one
const width = 2 * Math.max(1, Math.round(cal.cols / 60)) + 1; // follows the number of channels
const stages = { derivative: [null, pw.savgol({ window: width, polyOrder: 2, derivative: 1 })], scatter: [null, pw.snv(), pw.msc()], scaling: [null, pw.standardScale()] };
const screen = await pw.screenPLS(stages, Array.from({ length: most }, (_, k) => k + 1), cal, { foldIds: rough.foldIds });
const figure = await pw.plots.screening(screen, cal, {});
plot(figure, await pw.plots.screening(screen, cal, { colorBy: "scatter", panels: "all" }));
const { info } = figure;
const { recipe, numComponents, rmsecv, ratio } = screen.models[info.chosenModelId];
print(`${info.numModels} models, ${info.numSweetSpot} within both limits; chosen: ${recipe}, ${numComponents} component${numComponents > 1 ? "s" : ""}, RMSECV ${rmsecv.toPrecision(3)}, ${ratio.toPrecision(3)} times RMSEC`);
```

## preprocessing+PreprocessingInspector

- Title: figure of the spectra after each step
- Stage: preprocess
- Purpose: Draws the spectra as they are, and once more after every preprocessing step of a fitted pipeline, up to what reaches the model.
- Use it when: You want to see what a step does before you trust it. After SNV the spectra should lie closer together, but not where your analyte absorbs. After a derivative look at the noise: a comb of spikes means that the window is too narrow. colorBy: "response" shows whether the order of the samples becomes clearer from step to step. The last panel is what the model sees; a wavelength that is only noise there will not help it.
- Not when: You judge a preprocessing by its looks: smooth spectra can have lost the signal, so compare the cross-validated errors. After centring each line is a difference from the mean spectrum, not a spectrum. Of new samples show the calibration samples with them, or give these as calibration, since some steps learn from them.
- Also called: before and after, effect of preprocessing, step by step, treated spectra, transformed spectra, check derivative, figure, chart
- Needs: nothing
- Compare with: spectra+SpectraPlot, pipeline, plsPathSearch
- Evidence: plots_patworks.json#plans.preprocessing

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| steps | Which panels: 0 for the spectra as they are, 1 after the first step, and so on; a number or a list | | none | leave out |
| colorBy | "response", "role", "group", "class", the name of a column or a list, as in the figure of the spectra | | none | "response" |
| exclude | Ranges of the axis to shade: [1400, 1500], or a list of them | axis units | none | what the model does not see |
| calibration | The samples the pipeline was fitted on, for figures of other samples. It is not needed when they are among those that are drawn, or when no step learned from them | | none | leave out |

<!-- expect: spread between the samples, in parts of the whole signal: \S+ at first, \S+ after \w+, \S+ after \w+ -->
```js
// SNV and a derivative, one after the other: how much of the difference between the samples is left after each?
const width = 2 * Math.max(1, Math.round(cal.cols / 60)) + 1; // follows the number of channels
const fitted = await pw.fitSteps([pw.snv(), pw.savgol({ window: width, polyOrder: 2, derivative: 1 })], cal);
const figure = await pw.plots.preprocessing(fitted, cal, { colorBy: cal.groups ? "group" : undefined });
plot(figure);
// The deviation of the samples from their mean, against how far the mean spectrum itself goes up and down.
const parts = figure.tables.map(({ matrix: { columns, values } }) => {
  const rows = values.length / columns.length;
  const means = Array.from(columns, (_, j) => Array.from({ length: rows }, (_, i) => values[i * columns.length + j]).reduce((sum, v) => sum + v, 0) / rows);
  const size = (list) => Math.sqrt(list.reduce((sum, v) => sum + v * v, 0) / list.length);
  const centre = means.reduce((sum, v) => sum + v, 0) / means.length;
  return size(Array.from(values, (v, k) => v - means[k % columns.length])) / size(means.map((v) => v - centre));
});
print(`spread between the samples, in parts of the whole signal: ${parts[0].toPrecision(2)} at first, ${parts[1].toPrecision(2)} after SNV, ${parts[2].toPrecision(2)} after SG${width}`);
```

## pipeline

- Title: figure of how a model was built
- Stage: model
- Purpose: Draws a fitted pipeline as boxes, from the data through every step to the model, with the settings, what each step learned and how many variables go on.
- Use it when: You document a model, or check one that somebody else made: is the order of the steps what you meant, how many wavelengths are left, does a step learn from the calibration samples? Put it at the head of a report, with the cross-validation as predictions, and the reader has the recipe and its error in one picture. Boxes in another colour choose or compute variables; everything after them sees only what they pass on.
- Not when: You want to see the spectra after each step: preprocessing draws them. The boxes say what was done, not whether it was right. A selection in a box was made with all calibration samples; the cross-validation is fair only if it chose again in every fold, as crossValidate of the whole pipeline does.
- Also called: flow chart, workflow diagram, recipe, model documentation, block diagram, steps of the model, figure, chart
- Script name: plots.pipeline
- Needs: response
- Model: crossValidate
- Compare with: preprocessing+PreprocessingInspector, searchPath, crossValidate
- Evidence: plots_patworks.json#plans.pipeline

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| orientation | "vertical": one box below the other. "horizontal": side by side, for two or three steps. "auto" stands them up from four boxes on | | "auto" | "auto" |
| predictions | The result of a cross-validation of this model, or a list with one prediction per sample, for the RMSECV beside the RMSEC. For regressions alone: a classifier has neither, and the option is refused | | none | the cross-validation |

<!-- expect: \d+ steps before the model, \d+ of \d+ variables reach it; RMSEC \S+, RMSECV \S+ -->
```js
// The model in boxes, with a selection of the middle of the spectrum before it, and its two errors.
const middle = pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j >= Math.floor(cal.cols / 6) && j < Math.ceil((5 * cal.cols) / 6)) });
const steps = [middle, ...template.steps.slice(0, -1)];
const model = pw.pipeline(...(cal.cols > 30 ? steps : template.steps.slice(0, -1)), template.steps.at(-1)); // a few channels stay as they are
const fitted = await model.fit(cal);
const cv = await pw.crossValidate(model, cal, folds);
const figure = await pw.plots.pipeline(fitted, cal, { predictions: cv });
plot(figure);
const out = figure.tables[0].columns.find(({ name }) => name === "Variables in").values;
const [rmsec, rmsecv] = [figure.info.metrics.rmse[0], figure.info.metrics.rmsecv[0]];
print(`${model.steps.length - 1} steps before the model, ${out.at(-1)} of ${out[0]} variables reach it; RMSEC ${rmsec.toPrecision(3)}, RMSECV ${rmsecv.toPrecision(3)}`);
```

## shapley+plotImportance

- Title: figure of what drives a prediction
- Stage: model
- Purpose: Draws the result of permutationShapley or permutationImportance: which bands the model relies on, or what each of them adds to the prediction of one sample.
- Use it when: You want to show why a sample got its value, or which bands a model of any kind needs. Look at view "sample" first: blue bands raise the prediction above the base value, orange ones lower it, and all together give the prediction. The summary shows how far each band moves predictions on average; with signed: true also in which direction. For the importance the stroke on a bar is the deviation between the repeats: a bar no longer than its stroke is no evidence of anything.
- Not when: You take a bar for a cause. It describes the model, and bands that rise and fall together share what one of them does. Bars of wide bands are larger because they hold more: compare bands of equal width. For pls() the regression vector and VIP are quicker and say it for each wavelength (coefficients, importance). The Shapley values have no stroke; the deviations are in the table.
- Also called: shap plot, waterfall, feature importance plot, explain prediction, variable importance, bar chart, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: permutationShapley, permutationImportance, importance, effects
- Evidence: plots_patworks.json#later.shapley; plots_patworks.json#later.importance

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| view | "summary": all samples together. "sample": the parts of the prediction of one, from permutationShapley | | "summary" | "sample" for one that surprises |
| sample (only with view: "sample") | The name of the sample, or its number among those explained, counted from 1 | | 1 | its name |
| signed | true adds the mean of the Shapley values with their sign: near zero while the bar is long, a band raises some samples and lowers others | | false | true |
| layout | "axis" draws every band where it lies. "bars" one below the other, the largest on top; of more than 40 those. "auto": "axis" for more than 30 variables | | "auto" | "auto" |

<!-- expect: \S.*: base -?[\d.]+ and all parts give -?[\d.]+, the prediction is -?[\d.]+ -->
<!-- expect: largest part: \S.* -->
```js
// Why does the model predict most for this sample? Its parts over up to 10 bands, along the axis and by their size.
const fitted = await template.fit(cal);
const predicted = Array.from((await fitted.predict(cal)).values);
const highest = predicted.indexOf(Math.max(...predicted)); // or the place of the sample you want to know about
const others = predicted.map((_, i) => i).filter((i) => i !== highest);
const background = cal.take(predicted.map((_, i) => i).filter((i) => i % Math.ceil(cal.rows / 20) === 0)); // up to 20 that stand for all
const count = Math.min(10, cal.cols);
const edge = (k) => Math.round((k * cal.cols) / count);
const bands = Array.from({ length: count }, (_, k) => Array.from({ length: edge(k + 1) - edge(k) }, (_, j) => edge(k) + j));
const parts = await pw.permutationShapley(fitted, cal.take([highest, ...others.slice(0, 2)]), background, { variableGroups: bands, numPermutations: 16 });
const figure = await pw.plots.shapley(parts, cal, { view: "sample", layout: "axis" });
plot(figure);
plot(await pw.plots.shapley(parts, cal, { view: "sample", layout: "bars" }));
const [names, , , , , values] = figure.tables[0].columns.map((column) => column.values);
const all = parts.baseValue + values.reduce((sum, v) => sum + v, 0);
print(`${cal.ids[highest]}: base ${parts.baseValue.toPrecision(4)} and all parts give ${all.toPrecision(4)}, the prediction is ${parts.prediction[0].toPrecision(4)}`);
const largest = values.reduce((k, v, i) => (Math.abs(v) > Math.abs(values[k]) ? i : k), 0);
print(`largest part: ${names[largest]}, ${values[largest].toPrecision(3)}`);
```

## effects

- Title: figure of the effect of one variable
- Stage: model
- Purpose: Draws how the prediction changes with the value of one variable, from partialDependence, accumulatedLocalEffects or both.
- Use it when: You want to see the shape of what a model learned at one wavelength or one measure: straight, bent, or flat beyond some value. Draw both kinds together: where they part, the variable moves with others and the ALE is the one to believe. Grey lines that run side by side say that the variable does the same for every sample; lines that cross say that it depends on the others. The strokes at the bottom show where samples are: away from them the curve is a guess.
- Not when: The model is linear on the spectra as they are: the line is straight, and its slope is the coefficient. One wavelength changed by itself is a spectrum that never occurs, so for spectra explain bands (permutationShapley). A curve is no cause. The lines of the samples start at different heights and can hide a small effect: ice: false shows it alone.
- Also called: pdp, partial dependence plot, ale plot, ice curves, individual conditional expectation, response curve, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: partialDependence, accumulatedLocalEffects, shapley+plotImportance, coefficients
- Evidence: plots_patworks.json#later.effects

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| ice | A grey line for each sample behind a partial dependence | | true | true, then false for a small effect |
| maxICE | Most of these lines, spread evenly over the samples; 0 to 1000 | lines | 200 | 200 |
| centered | true moves the partial dependence, with the lines, so that its mean is zero; false leaves it. Without either only beside an ALE, which lies around zero | | none | leave out |
| rug | A stroke at the bottom for each value in the data, when the dataset is given | | true | true |

<!-- expect: from the lowest to the highest value at \S+: PDP -?[\d.e-]+, ALE -?[\d.e-]+ -->
```js
// What the value in the middle of the spectrum does to the prediction, with and without the lines of the samples.
const fitted = await template.fit(cal);
const at = Math.floor(cal.cols / 2); // or the column you want to know about, counted from 0
const pdp = await pw.partialDependence(fitted, cal, { feature: at });
const ale = await pw.accumulatedLocalEffects(fitted, cal, { feature: at });
plot(await pw.plots.effects(pdp, cal));
const figure = await pw.plots.effects([pdp, ale], cal, { ice: false });
plot(figure);
const change = (curve) => (curve.at(-1) - curve[0]).toPrecision(3);
print(`from the lowest to the highest value at ${cal.axis[at]}: PDP ${change(pdp.partialDependence)}, ALE ${change(ale.effects)}`);
```

## embedding

- Title: figure of a map of the samples
- Stage: explore
- Purpose: Draws the samples on a map of umap or tsne, coloured by what you name, with new samples on it, and says whether neighbours are alike.
- Use it when: You made a map and want to see which samples lie together, and whether that goes with the class, the batch or the reference value. The line below says how many of the nearest are of the same class, and how many would be by chance: far above it, the spectra tell the classes apart. Colour by batch too: where the batches lie apart, the day or the instrument shows in the spectra. umap() also puts new samples on the map, with the old ones in grey.
- Not when: You read distances: how far groups lie apart, how large and how dense they are says nothing, and another seed moves them. Only who is beside whom counts, and trustworthiness says how far that is kept. A new sample always gets a place beside something, also when it is like nothing: judge outliers by T² and Q. A map is no classifier, and looks well apart sooner than a model on new samples is.
- Also called: umap plot, t-sne plot, tsne plot, map of samples, clusters, neighbourhood purity, figure, chart
- Needs: nothing
- Compare with: UMAP, TSNE, trustworthiness, scores+ScoresPlot+addConfidenceEllipse
- Evidence: plots_patworks.json#later.embedding; plots_reference.json#map
- Time: 5 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | Which two coordinates of the map | | [1, 2] | [1, 2] |
| colorBy | "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample | | none | "class" or "group" |
| neighbors | How many of the nearest samples are asked for their group. Groups only: with colours on a scale nothing is counted | samples | 5 | 5 |
| showReference | true draws the samples that the map was made from in grey behind new ones | | false | true for new samples |

<!-- expect: \d+(\.\d+)? % of the 5 nearest are in the same half, \d+(\.\d+)? % by chance -->
```js
// A map of the spectra after SNV. Do samples with high values lie among their own?
const own = (list) => list.filter(Number.isFinite).sort((a, b) => a - b);
const values = Array.from(cal.y.some(Number.isFinite) ? cal.y : cal.ids.map((_, i) => cal.X[i * cal.cols]));
const middle = own(values)[Math.floor(own(values).length / 2)];
const half = values.map((v) => (v >= middle ? "high" : "low"));
const map = await pw.fitSteps([pw.snv(), pw.umap({ numNeighbors: Math.min(10, cal.rows - 1) })], cal);
const figure = await pw.plots.embedding(map, cal, { colorBy: half });
plot(figure);
const { purity, chancePurity, numNeighbors } = figure.info;
print(`${(100 * purity).toFixed(0)} % of the ${numNeighbors} nearest are in the same half, ${(100 * chancePurity).toFixed(0)} % by chance`);
```

## multiwayLoadings

- Title: figure of the components of an array
- Stage: explore
- Purpose: Draws what each component of a PARAFAC or Tucker looks like along one mode of the array, or its amount in each sample.
- Use it when: You fitted fluorescence landscapes, or other arrays, and want to see whether the components are what you expect: one smooth peak in emission and one in excitation for each dye. Draw every mode, and compare the peaks with spectra of pure substances. The mode of the samples shows the scores, as good as concentrations after a calibration with a few known samples. Two components with nearly the same line, one up and one down, mean that there is one too many.
- Not when: The model is a tucker(): its components are turned at will, and only all of them together mean something; a single line is no spectrum of anything. The size of a line says nothing by itself, since the scores carry it. For the number of components look at the core consistency of the models first (PARAFAC). A line drawn is no proof that the substance is in the samples.
- Also called: parafac loadings, emission spectrum, excitation spectrum, eem, fluorescence components, mode, figure, chart
- Needs: nothing
- Compare with: PARAFAC, Tucker, loadings+LoadingsPlot
- Evidence: plots_patworks.json#later.multiway

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| mode | Which mode of the array, counted from 1. The mode of the samples shows their scores | | none | each in turn |
| axis | Where the entries of the mode stand, one number each; without it the labels that the array has, else 1, 2, 3 | that of the mode | none | labels in the array |
| axisLabel | What stands under the axis | | none | "Emission (nm)" |
| components | A number or a list, from 1: which components, at most seven | | none | leave out |

<!-- expect: component 1 is highest at \d+ nm; component 2 is highest at \d+ nm -->
```js
// Landscapes made up of two dyes: which emission does each component have?
const band = (x, at, width) => Math.exp(-(((x - at) / width) ** 2));
const emission = Array.from({ length: 25 }, (_, j) => 300 + 8 * j);
const excitation = Array.from({ length: 12 }, (_, k) => 230 + 8 * k);
const amounts = Array.from({ length: 10 }, (_, i) => [1 + Math.sin(i), 1 + Math.cos(2.3 * i)]);
const cells = amounts.flatMap(([a, b]) => emission.flatMap((em) => excitation.map((ex) => a * band(em, 350, 35) * band(ex, 254, 18) + b * band(em, 430, 40) * band(ex, 290, 20))));
const model = await pw.parafac({ numComponents: 2 }).fit({ data: cells, shape: [10, 25, 12], labels: [null, emission, excitation] });
const figure = await pw.plots.multiwayLoadings(model, { mode: 2, axisLabel: "Emission (nm)" });
plot(figure);
plot(await pw.plots.multiwayLoadings(model, { mode: 3, axisLabel: "Excitation (nm)" }));
plot(await pw.plots.multiwayLoadings(model, { mode: 1 })); // how much of each is in every sample
const { values } = figure.tables[0].matrix;
const highest = (c) => { const line = Array.from(values.slice(25 * (c - 1), 25 * c)); return emission[line.indexOf(Math.max(...line))]; };
print([1, 2].map((c) => `component ${c} is highest at ${highest(c)} nm`).join("; "));
```

## plotTargetDetection

- Title: figure of a target found in an image
- Stage: explore
- Purpose: Draws where a target was found: its score, the decision and the residual of every pixel, or of every spectrum in a list.
- Use it when: You ran iterativeTargetDetection, or a fitted detector on the next image, and want to see where the material lies. Specks in one place are more likely a particle than single pixels strewn over the image, which look like false alarms. Compare the three: a pixel with a high score and a high residual holds something, but perhaps not your target. "No-call" in a region of its own is another material: look at its spectra.
- Not when: You need numbers of particles or an amount: the figure counts pixels only. The colours of the score run from the lowest to the highest of this image, so an image without the target looks as lively as one with it: read the decision. How often such calls are wrong needs images of which you know the truth (detectionPerformance).
- Also called: detection map, chemical image, score map, decision map, where is the target, hyperspectral, figure, chart
- Script name: plots.targetDetection
- Needs: pure spectra
- Compare with: iterativeTargetDetection, applyTargetDetection, scoreTargetTiles
- Evidence: plots_patworks.json#later.detection

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| target | Which target: its name, or its number, counted from 1 | | 1 | its name |

<!-- expect: detected \d+ pixels, the first in row 5 and column 6 -->
```js
// A made-up image of 20 x 20 pixels with a speck of a target of 3 x 3 pixels in it.
let state = 11;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const channels = Array.from({ length: 40 }, (_, j) => j);
const target = channels.map((j) => 0.2 + Math.exp(-(((j - 20) / 2.5) ** 2)));
const inSpeck = (row, column) => row >= 5 && row <= 7 && column >= 6 && column <= 8;
// The pixels of an image stand column by column: down the first, then down the second.
const spectra = Array.from({ length: 400 }, (_, i) => {
  const [row, column] = [(i % 20) + 1, Math.floor(i / 20) + 1];
  const level = 0.8 + 0.4 * random();
  return channels.map((j) => level * (1 + 0.02 * j) + 0.01 * (random() + random() - 1) + (inSpeck(row, column) ? 0.4 * target[j] : 0));
});
const other = channels.map((j) => 0.2 + Math.exp(-(((j - 8) / 2.5) ** 2))); // is not in the image
const found = await pw.iterativeTargetDetection(spectra, [target, other], { imageSize: [20, 20], targetNames: ["polymer", "starch"] });
const figure = await pw.plots.targetDetection(found, { target: "polymer" });
plot(figure);
const [row, column, , decision] = figure.tables[0].columns.map(({ values }) => values);
const first = decision.indexOf("detected");
print(`detected ${figure.info.counts.detected} pixels, the first in row ${row[first]} and column ${column[first]}`);
```

## plotMethodPerformance

- Title: figure of what a method is worth
- Stage: validate
- Purpose: Draws the errors of a finished method over its range, with the limits that were set, and how far its results scatter within a day, between days and between laboratories.
- Use it when: You ran assessMethodPerformance and must show the result. On the left look at the mean line first: one that bends or climbs is an error that more measurements do not take away. The orange dashes, or the strokes, must stay between the limits. On the right the steps say where the scatter comes from: a large step from repeatability to intermediate is one of days, and measuring twice on one day does not help against it. "N/E" means that the study cannot tell; the note says what is missing.
- Not when: The study is not planned yet: decide the limits first (assessMethodPerformance). The verdict is not in the picture, which shows neither the interval of the mean nor the criteria for slope and straight line: read the table of criteria. Strokes that end short of a limit are no proof when there are few of them.
- Also called: accuracy profile, error plot, method validation plot, precision plot, ich q2, reproducibility, figure, chart
- Script name: plots.methodPerformance
- Needs: repeats
- Compare with: assessMethodPerformance, writeMethodPerformanceReport, assessSpectralPrecision
- Evidence: plots_patworks.json#later.performance

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| condition | Which of the conditions in the study, by its name; without it the first | | none | each in turn |

<!-- expect: SD within a preparation, on one day and on several: \d\.\d+, \d\.\d+, \d\.\d+ mg -->
```js
// A made-up study: 3 levels in 3 laboratories on 3 days each, 2 preparations of 2 scans. Put your own here, as in assessMethodPerformance.
let k = 0;
const noise = (sd) => { const v = 43758.5453 * Math.sin(++k); return sd * Math.sqrt(12) * (v - Math.floor(v) - 0.5); };
const study = [];
for (const lab of ["A", "B", "C"]) {
  const ofLab = noise(0.4);
  for (const day of [1, 2, 3]) {
    const ofDay = noise(0.4);
    for (const level of [80, 100, 120]) for (const portion of ["a", "b"]) {
      const [id, ofPortion] = [[lab, day, level, portion].join("-"), noise(0.3)];
      for (const scan of [1, 2]) study.push({ Reference: level, Result: 1.01 * level - 0.8 + ofLab + ofDay + ofPortion + noise(0.2), ReportID: id, Preparation: id, Day: lab + day, Lab: lab });
    }
  }
}
const found = await pw.assessMethodPerformance(study, { units: "mg", scope: "intermediate", scansPerResult: 2, projectedErrorLimit: 2, precisionLimit: 1, independentUnit: "Lab" });
const figure = await pw.plots.methodPerformance(found, {}); // { condition: "..." } for one of several
plot(figure);
const sd = figure.tables[1].columns.find(({ name }) => name === "SD").values;
print(`SD within a preparation, on one day and on several: ${Array.from(sd).slice(0, 3).map((v) => v.toFixed(2)).join(", ")} mg`);
```

## predicted+PredictedVsActualPlot

- Title: figure of predicted and measured values
- Stage: validate
- Purpose: Draws what a model predicts against what was measured, with the line where both are equal and the errors of each set.
- Use it when: You want to see where a model errs, not only how much. Points along a line that is less steep than the grey one: high values are predicted too low and low ones too high. A set beside the line has a bias. A bend asks for another model, a single point far off for a look at the sample. Draw the calibration and the cross-validation in one figure: the further they lie apart, the more the model has learned that does not hold for others.
- Not when: You want one number to choose a model by, or have no measured values. R² grows with the range of the samples: one high sample can make a poor model look good. A narrow cloud on the line says nothing of the model outside the range. The error of the calibration is always too small; report the one of new samples. Of measured values that are uncertain themselves, a part of the scatter is theirs.
- Also called: parity plot, observed against predicted, measured vs predicted, rmsep, rmsecv, r2, bias, slope, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: crossValidate, regressionStatistics, evaluate+rmse, spectra+SpectraPlot, scores+ScoresPlot+addConfidenceEllipse
- Evidence: plots_patworks.json#predicted.roles; plots_patworks.json#predicted.numbered; plots_patworks.json#drawn.cases[predicted_categorical]; plots_reference.json#predicted.metrics

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| response | Which response is shown, where the data have several: its name, or its place from 0; left out, the first. It is found in what predicts by its name, in capitals or not where no other is written alike | | none | its name |
| metrics | The errors under the figure: "full" has RMSE, SEP, bias, R², slope, Syx and SD/RMSE of each set, "compact" RMSE, R² and bias, "none" nothing. The tables always have all of them; more than two sets have one line each | | "full" | "full"; "compact" for a slide |
| colorBy | Colours the samples of one set, as in the figure of the spectra: "response", "group", "class", a column of the file or a list. Two sets have the colours of the sets, and it is refused | | none | "group": is one batch off? |

<!-- expect: RMSEC \S+, RMSECV \S+: \d+\.\d times as large; slopes \S+ and \S+ -->
<!-- expect: \S.* is farthest off in cross-validation: \S+ in place of \S+ -->
```js
// The model on the samples it was fitted on, and on each of them left out: how far do the two lie apart?
const fitted = await template.fit(cal);
const cv = await pw.crossValidate(template, cal, folds);
const figure = await pw.plots.predicted({ calibration: fitted, "cross-validation": cv }, cal, {});
plot(figure);
const [own, left] = figure.info.metrics;
print(`RMSEC ${own.rmse.toPrecision(3)}, RMSECV ${left.rmse.toPrecision(3)}: ${(left.rmse / own.rmse).toFixed(1)} times as large; slopes ${own.slope.toFixed(2)} and ${left.slope.toFixed(2)}`);
// The samples left out alone, each batch in its colour where there are some.
const alone = await pw.plots.predicted(cv, cal, { colorBy: cal.groups ? "group" : undefined, title: "Cross-validation" });
plot(alone);
const [, sample, measured, found, residual] = alone.tables[0].columns.map(({ values }) => values);
const worst = residual.reduce((k, value, i) => (Math.abs(value) > Math.abs(residual[k]) ? i : k), 0);
print(`${sample[worst]} is farthest off in cross-validation: ${found[worst].toPrecision(3)} in place of ${measured[worst].toPrecision(3)}`);
```

## residuals+YResidualsPlot+plotRegressionResiduals

- Title: figure of the residuals
- Stage: validate
- Purpose: Draws what a model predicts minus what was measured, for each sample, over the prediction, the measured value, the order or the time.
- Use it when: You want to know whether the errors are chance. A bend asks for another model, a funnel says that the error grows with the level, a slope over time or order is drift. With limits, about 1 good sample in 20 lies outside: look at those far out. Use the cross-validation or new samples. What regressionStatistics() gives, as the only argument, is drawn with a panel for each cohort (options response, cohorts and unit).
- Not when: You want to judge a model by the residuals of its own calibration: they are too small. Over the measured value residuals nearly always fall from left to right, also of a good model, because a model pulls towards the mean; over the prediction they do not. The limits hold only if the errors are alike everywhere. With fewer than about 20 samples a pattern is easily seen where there is none.
- Also called: residual plot, error plot, drift, heteroscedasticity, curvature, trend, bias, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: predicted+PredictedVsActualPlot, blandAltman, QQPlot, regressionStatistics
- Evidence: plots_patworks.json#residuals.limits; plots_patworks.json#residuals.cohorts; plots_patworks.json#drawn.cases[residuals_x_band]; plots_reference.json#residuals

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| versus | What lies along the axis: "predicted", "reference" (measured), "order" (the place in the data), "time" (a column), or a list with one number per sample | | "predicted" | "predicted", then "order" |
| timeColumn | The column with times or numbers for versus: "time"; without it the one called Time. Times are hours after the first | | none | the column of your file |
| limits | Lines at the bias and at 2 standard deviations around it; those outside have their names beside them | | false | true |
| addConfidenceBand | A grey band around zero, not around the bias: true is 2 standard deviations, a number so many | standard deviations | false | false |
| response | Of several responses the name of the one that is drawn; not needed where the model or the data have one alone | | none | leave out |
| colorBy | Colours the samples: "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample. Text and at most 10 different whole numbers are groups; other numbers lie on a scale | | none | "group": is one batch off? |

<!-- expect: \d+ of \d+ samples are outside bias ± 2 SD; by chance about \d+\.\d -->
<!-- expect: the residuals and their order: r = -?\d\.\d\d -->
```js
// Each sample predicted by a model that did not see it: is its error chance, or does it follow the level or the order?
const cv = await pw.crossValidate(template, cal, folds);
const figure = await pw.plots.residuals(cv, cal, { limits: true, colorBy: cal.groups ? "group" : undefined });
plot(figure);
const { n, numOutside } = figure.info;
print(`${numOutside} of ${n} samples are outside bias ± 2 SD; by chance about ${(0.05 * n).toFixed(1)}`);
const over = await pw.plots.residuals(cv, cal, { versus: "order", title: "Residuals in the order of the data" });
plot(over);
const [{ x, y }] = over.panels[0].marks.filter(({ mark }) => mark === "points");
const mean = (list) => list.reduce((sum, v) => sum + v, 0) / n;
const [mx, my] = [mean(x), mean(y)];
const sum = (a, ma, b, mb) => a.reduce((total, v, i) => total + (v - ma) * (b[i] - mb), 0);
print(`the residuals and their order: r = ${(sum(x, mx, y, my) / Math.sqrt(sum(x, mx, x, mx) * sum(y, my, y, my))).toFixed(2)}`); // near 0: no drift
```

## blandAltman

- Title: figure of the agreement of two methods
- Stage: validate
- Purpose: Draws the difference between prediction and measured value, or between two methods, over the mean of the two, with the range in which about 19 of 20 differences lie.
- Use it when: You ask whether the model can take the place of the reference method, or whether two instruments or two models give the same. The bias is what they differ by on average; the limits say how far apart they are for a single sample. Set these against what your use can bear: no figure decides that. Two lists of numbers, blandAltman(first, second), are compared as they are.
- Not when: You want one number to choose a model by. The limits are wrong where the difference grows with the level, which the figure shows as a funnel or a slope. With fewer than about 30 samples the limits themselves are uncertain. The reference has an error too, and it is part of the difference. Of the samples a model was fitted on, the agreement is always too good.
- Also called: agreement, limits of agreement, method comparison, tukey mean difference, compare two instruments, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: predicted+PredictedVsActualPlot, residuals+YResidualsPlot+plotRegressionResiduals, pairedModelComparison
- Evidence: plots_patworks.json#agreement.limits; plots_reference.json#agreement

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| response | Of several responses the name of the one that is drawn; not needed where the model or the data have one alone | | none | leave out |
| colorBy | Colours the samples: "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample. Text and at most 10 different whole numbers are groups; other numbers lie on a scale | | none | "group" |

<!-- expect: a prediction lies between -?\d\S* below and -?\d\S* above the reference for about 95 % of the samples; bias -?\d\S* -->
```js
// Could the model take the place of the reference method? Each sample is predicted by a model that did not see it.
const cv = await pw.crossValidate(template, cal, folds);
const figure = await pw.plots.blandAltman(cv, cal, { colorBy: cal.groups ? "group" : undefined });
plot(figure);
const { bias, limits: [low, high] } = figure.info;
print(`a prediction lies between ${(-low).toPrecision(3)} below and ${high.toPrecision(3)} above the reference for about 95 % of the samples; bias ${bias.toPrecision(2)}`);
```

## QQPlot

- Title: figure of residuals against a normal distribution
- Script name: plots.qq
- Stage: validate
- Purpose: Draws the residuals in order of size against what a normal distribution would give, with the line they would lie on.
- Use it when: You want to use a limit that takes errors to be normal, as ± 2 standard deviations or the limits of agreement do. Points on the line: it holds. Ends that turn away from it, up on the right and down on the left: more large errors than normal, and such limits are too narrow. One point far off at an end is a sample to look at. Give a model and samples, or your own list of residuals.
- Not when: You have few samples: under about 20 almost anything looks normal. The band holds each point by itself, so with 40 points a few outside are to be expected. A prediction itself does not need normal errors; for intervals without that assumption use SplitConformalRegressor. It does not show drift or a bend: draw the residuals.
- Also called: normality, normal probability plot, quantile plot, gaussian errors, heavy tails, qq plot, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: ResidualDistributionPlot, residuals+YResidualsPlot+plotRegressionResiduals, SplitConformalRegressor
- Evidence: plots_patworks.json#qq.band; plots_patworks.json#drawn.cases[qq_default]; plots_reference.json#qq

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| addConfidenceBand | A band in which each point lies with this probability if the errors are normal; true is 0.95. Those outside have their names beside them | | false | true |
| response | Of several responses the name of the one that is drawn; not needed where the model or the data have one alone | | none | leave out |

<!-- expect: R² of the line \S+; \d+ of \d+ residuals are outside the band -->
```js
// Are the errors of cross-validation normal, so that ± 2 standard deviations mean what they say?
const cv = await pw.crossValidate(template, cal, folds);
const figure = await pw.plots.qq(cv, cal, { addConfidenceBand: true });
plot(figure);
const { n, rValue, numOutside } = figure.info;
print(`R² of the line ${(rValue ** 2).toFixed(3)}; ${numOutside} of ${n} residuals are outside the band`); // a few may be
```

## ResidualDistributionPlot

- Title: histogram of the residuals
- Script name: plots.residualDistribution
- Stage: validate
- Purpose: Draws how the residuals are spread, as a histogram with the normal curve of the same mean and standard deviation.
- Use it when: You want to show at a glance how large the errors are and on which side. A histogram beside 0 is a bias; two humps are often two groups of samples, such as batches or instruments; a long tail on one side (skewness far from 0) is a few samples that err alike. Kurtosis above 0 means more very small and very large errors than normal. Give a model and samples, or your own list of residuals.
- Not when: You have fewer than about 30 samples: the bars depend on where the bins begin, so try another number of bins before you believe a hump. To judge whether errors are normal the Q-Q figure is sharper. The histogram does not say at which level or when the errors arise. The residuals of a calibration are too small.
- Also called: histogram, error distribution, skewness, kurtosis, bell curve, bins, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: QQPlot, residuals+YResidualsPlot+plotRegressionResiduals
- Evidence: plots_patworks.json#distribution.moments; plots_patworks.json#drawn.cases[distribution_default]; plots_reference.json#distribution

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| bins | A number of bars, their edges as a list, or a rule for the width: "auto", "fd", "doane", "scott", "rice", "sturges", "sqrt" or "stone" | | "auto" | "auto", then a number |
| density | true draws bars whose areas add up to 1, with the normal curve; false how many samples each holds, without it | | true | true |
| response | Of several responses the name of the one that is drawn; not needed where the model or the data have one alone | | none | leave out |

<!-- expect: \d+ residuals: mean -?\d\S*, SD \d\S*, skewness -?\d\S* -->
```js
// How large are the errors of cross-validation, and are they alike on both sides?
const cv = await pw.crossValidate(template, cal, folds);
const figure = await pw.plots.residualDistribution(cv, cal, {});
plot(figure);
const { n, mean, sd, skewness } = figure.info;
print(`${n} residuals: mean ${mean.toPrecision(2)}, SD ${sd.toPrecision(3)}, skewness ${skewness.toFixed(2)}`);
```

## intervals

- Title: figure of prediction intervals
- Stage: validate
- Purpose: Draws each prediction with its interval against the measured value, and how many of the intervals hold it.
- Use it when: You give an interval with each prediction and want to know whether it is honest: of 90 % intervals about 9 in 10 should hold the measured value of new samples. Those that miss have another colour and their names. It draws splitConformal() and gaussianProcess(), bootstrapPLS() with queryX, and with lower and upper those of another method. Of propagateSpectralUncertainty() it draws what the errors given for the spectra do to each prediction: that need not hold the measured value, as the error of the model is not in it.
- Not when: The samples were used to make the intervals: they then hold too often. With 20 samples the share itself is uncertain by about 7 points on either side at 90 %, so 80 or 100 % is no surprise. The share is an average: intervals can hold well in the middle and miss at the ends, which the figure shows and the number does not.
- Also called: uncertainty of a prediction, predictions with intervals, coverage, conformal, confidence, figure, chart
- Needs: response
- Model: splitConformal
- Compare with: SplitConformalRegressor, GaussianProcess, predicted+PredictedVsActualPlot
- Evidence: plots_patworks.json#intervals.model; plots_reference.json#intervals

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| lower | The lower end of each interval, one number per sample, together with upper: for a model that gives none | as the response | none | leave out |
| upper | The upper end of each | as the response | none | leave out |
| coverage | The share of samples that the intervals should hold: asked of the model, or beside limits of your own only written | | none | leave out: that of the model |
| response | Of several responses the name of the one that is drawn; not needed where the model or the data have one alone | | none | leave out |

<!-- expect: \d+ % of \d+ samples lie in their intervals, where \d+ % should -->
```js
// A model with intervals from three quarters of the samples, tried on the others: are its intervals honest?
const attempt = async (apartBy, groups) => {
  const part = apartBy === "batch" ? cal.groups : cal.ids;
  const names = [...new Set(part)];
  const small = cal.rows < 12; // then every one that the model can have counts
  const apart = new Set(names.filter((_, k) => k % (small ? 6 : 4) === 1));
  const [train, test] = [false, true].map((away) => cal.take(cal.ids.map((_, i) => i).filter((i) => apart.has(part[i]) === away)));
  const calibrationFraction = small ? 0.25 : 0.4;
  const setAside = Math.floor((groups ? new Set(train.groups).size : train.rows) * calibrationFraction);
  const coverage = [0.9, 0.8, 0.7].find((c) => Math.ceil((setAside + 1) * c) <= setAside) ?? 0.5; // the highest that so few allow
  const model = await pw.splitConformal(template, { coverage, calibrationFraction, groups }).fit(train);
  return pw.plots.intervals(model, test, {});
};
// Whole batches are tried and set aside when they are kept whole, as far as there are enough for the model.
const ways = whole ? [["batch", true], ["sample", true], ["sample", false]] : [["sample", false]];
let [figure, k] = [null, 0];
for (; k < ways.length - 1 && !figure; k += figure ? 0 : 1) figure = await attempt(...ways[k]).catch(() => null);
figure ??= await attempt(...ways[k]);
plot(figure);
const { n, coverage, nominalCoverage } = figure.info;
print(`${(100 * coverage).toFixed(0)} % of ${n} samples lie in their intervals, where ${(100 * nominalCoverage).toFixed(0)} % should`);
if (whole && k > 0) print("The samples were divided one by one, as there are too few batches for this model: for a new batch the intervals hold less often.");
if (!whole && new Set(cal.groups).size > 1) print("The samples were divided one by one, but batches differ: for a new batch the intervals hold less often.");
```

## innerRelation+InnerRelationsPlot

- Title: figure of X scores against Y scores
- Stage: model
- Purpose: Draws, for a component of a PLS model, the score of the spectra against the part of the reference values that it has to explain.
- Use it when: You ask what a component of a PLS model does. Points along the line: the component carries the response. A bend: the response does not follow the spectra in a straight line, and more components, another preprocessing or a method that is not linear may help. One point far off pulls the component to itself. The first component can look poor and later ones good: each has only what the others left. Test samples that leave the line of the calibration say that the component does not hold for them.
- Not when: You want to know how well the model predicts: the slope of the calibration is 1 because of how the scores are made, and says nothing. Use the cross-validation. The last components of a model with too many look poor here, or good by chance alone. Models other than pls() have no such scores; those of one of several responses are of all together. Samples with reference values of another response alone are refused.
- Also called: inner relation, t against u, x scores y scores, linearity, latent variable, nonlinear, figure, chart
- Needs: response
- Model: pls
- Compare with: plsInnerRelations, scores+ScoresPlot+addConfidenceEllipse, predicted+PredictedVsActualPlot
- Evidence: plots_patworks.json#inner.scores; plots_patworks.json#inner.heldOut; plots_reference.json#inner

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | The component that is drawn, counted from 1, or a list of them: a panel each | | 1 | [1, 2] |
| colorBy | Colours the samples: "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample. Text and at most 10 different whole numbers are groups; other numbers lie on a scale. Without it the parts of the study have theirs, where there are several | | none | "group" |

<!-- expect: LV1: R² \d\S* -->
```js
// What the first two components of the model do: does what is left of the response follow the score of the spectra?
const fitted = await template.fit(cal);
const figure = await pw.plots.innerRelation(fitted, cal, { components: fitted.components > 1 ? [1, 2] : 1, colorBy: cal.groups ? "group" : undefined });
plot(figure);
for (const { component, r2, n } of figure.info.lines) print(`LV${component}: R² ${r2.toFixed(3)} for ${n} samples`);
```

## outlierMap

- Title: figure of T² against Q
- Stage: explore
- Purpose: Draws how far each spectrum lies from the middle of the model against how much of it the model does not describe, with a limit for each.
- Use it when: You have a PCA, a sparse PCA, PLS, PCR or PLS-DA, rotated or not, and ask which samples are unusual, and in which way. Far to the right, below the limit of Q: an extreme sample that the model describes, often a useful one ("good leverage"). High up: something in the spectrum that the model does not know. Both: look at that sample first. Then ask why, with influence() or contributions.
- Not when: You want a rule for leaving samples out. Of good samples about 1 in 20 lies beyond each 95 % limit. The line of T² is the one for new samples, for every point: for samples that the model was fitted on it is generous, and outlierTriage() has their own. Two groups in the data make limits that hold for neither. A robust model has other distances: LatentDiagnosticsPlot.
- Also called: outlier, residual distance, score distance, leverage plot, hotelling, spe, figure, chart
- Needs: nothing
- Compare with: distances+DistancesPlot, HotellingT2, QResiduals, scores+ScoresPlot+addConfidenceEllipse
- Evidence: plots_patworks.json#outliers.map; plots_reference.json#outliers

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| calibration | Other samples whose spectra set the limit of Q, a dataset | | none | leave out |
| confidence | The share of good samples that each limit should hold | | 0.95 | 0.95 |
| qLimitMethod | How the limit of Q is made: "jackson-mudholkar", "chi-square" or "percentile" of the samples the model was fitted on | | "jackson-mudholkar" | "jackson-mudholkar" |
| colorBy | Colours the samples: "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample. Text and at most 10 different whole numbers are groups; other numbers lie on a scale | | none | "role": are the new samples like the others? |
| numLabels | Of so many samples outside the names are written, the farthest first | samples | 5 | 5 |

<!-- expect: \d+ of \d+ samples are outside a limit; by chance about \d+\.\d -->
```js
// Which spectra are unlike the others, and in which way? A PCA after SNV, without any reference value.
const spectra = pw.preprocess(cal, [pw.snv()]);
const model = await pw.pca({ numComponents: cal.cols > 3 ? 3 : 1 }).fit(spectra);
const figure = await pw.plots.outlierMap(model, spectra, { colorBy: cal.groups ? "group" : undefined });
plot(figure);
const { numOutside, quadrants } = figure.info;
print(`${numOutside} of ${cal.rows} samples are outside a limit; by chance about ${(2 * 0.05 * cal.rows).toFixed(1)}`); // two limits of 95 %
for (const { quadrant, n } of quadrants) if (n) print(`${quadrant}: ${n}`);
```

## distances+DistancesPlot

- Title: figure of a distance of each sample
- Stage: explore
- Purpose: Draws one bar for each sample, its Hotelling T², its Q residual or its Cook's distance, with the limit.
- Use it when: You want to see each sample by itself, in the order of the data: which are over the limit, by how much, and whether they come together, which points to a day, a batch or a drift. "cooks" shows how far the model would move without each sample it was fitted on.
- Not when: You want to know in which way a sample is unusual: T² against Q in one figure says that. The line 4/n of Cook's distance is a habit, not a limit: with it some samples stand out in nearly every good calibration. Two outliers together can hide each other from it. New samples have no Cook's distance.
- Also called: outlier, hotelling, spe, influence, bar chart of the samples, sample by sample, figure, chart
- Needs: response
- Model: pls, pcr
- Compare with: outlierMap, HotellingT2, QResiduals, CooksDistance
- Evidence: plots_patworks.json#outliers.distances; plots_patworks.json#outliers.cooks; plots_reference.json#outliers

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| statistic | What the bars are: "t2", "q", or "cooks" of pls(), pcr() or mlr() | | "t2" | "q", then "cooks" |
| calibration | As in outlierMap(): other samples that set the limit of Q. With "cooks" the samples that the model was fitted on, if they are not in the data | | none | leave out |
| confidence | The share of good samples that the limit of T² or Q should hold; not for "cooks" | | 0.95 | 0.95 |
| qLimitMethod (only with statistic: "q") | How the limit of Q is made: "jackson-mudholkar", "chi-square" or "percentile" of the samples the model was fitted on | | "jackson-mudholkar" | "jackson-mudholkar" |
| response (only with statistic: "cooks") | Of a model of several responses the name of the one whose reference values count; without it such a model is refused | | none | leave out |
| colorBy | Colours the samples: "response", "role", "group", "class", the name of a column of the file, or a list with one value per sample. Text and at most 10 different whole numbers are groups; other numbers lie on a scale | | none | "group" |
| numLabels | Of so many samples over the limit the names are written, the highest first | samples | 5 | 5 |

<!-- expect: \d+ of \d+ samples are over the limit of Q -->
<!-- expect: \d+ of \d+ would move the model more than 4/n -->
```js
// How much of each spectrum the model does not describe, and which samples the model leans on.
const model = await template.fit(cal);
const colorBy = cal.groups ? "group" : undefined;
const q = await pw.plots.distances(model, cal, { statistic: "q", colorBy });
plot(q);
print(`${q.info.numOutside} of ${cal.rows} samples are over the limit of Q`);
const cook = await pw.plots.distances(model, cal, { statistic: "cooks", colorBy });
plot(cook);
print(`${cook.info.numOutside} of ${cal.rows} would move the model more than 4/n = ${cook.info.limit.toFixed(3)}: a line to look from, not a limit`);
```

## LatentDiagnosticsPlot

- Title: figure of T² and Q with fewer components
- Stage: explore
- Purpose: Draws T² against Q, and each over the samples, with the first so many components of a model that is already fitted.
- Use it when: You wonder whether a sample is unusual or the model has too few components. A sample high in Q with 2 components and inside with 4 has something that the third or fourth describes; one that stays outside has something that no component knows. Its second table counts for each number how many samples are outside. It also takes robustPls() and robustPca().
- Not when: You want limits for new samples: these are percentiles of the samples the model was fitted on, so at 95 % 1 in 20 of those is outside by construction. The other figures of T² and Q have limits for new ones. It does not choose the number of components: cross-validation does.
- Also called: number of latent variables, outlier, component count, figure, chart
- Needs: response
- Model: pls, pcr
- Script name: plots.latentDiagnostics
- Compare with: latentDiagnostics, outlierMap, OutlierTriagePlot
- Evidence: plots_patworks.json#outliers.latent; plots_reference.json#outliers.path

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | How many, from the first on, are taken together | components | none | leave out: all, then fewer |
| confidence | The share of the samples of the model that lies below each line | | 0.95 | 0.95 |

<!-- expect: with \d+ components? \d+ of \d+ samples (is|are) outside a limit -->
```js
// Is a sample unusual, or are there too few components for it? The same model with half of its components and with all.
const model = await template.fit(cal);
const all = await pw.plots.latentDiagnostics(model, cal, {});
const half = Math.max(1, Math.floor(all.info.component / 2));
for (const figure of half < all.info.component ? [await pw.plots.latentDiagnostics(model, cal, { components: half }), all] : [all]) {
  plot(figure);
  const { component, numOutside } = figure.info;
  print(`with ${component} component${component > 1 ? "s" : ""} ${numOutside} of ${cal.rows} samples ${numOutside === 1 ? "is" : "are"} outside a limit`);
}
```

## RegressionInfluencePlot

- Title: figure of the influence of each sample
- Stage: model
- Purpose: Draws how far a regression would move without each of its samples, and the residual of each over its leverage.
- Use it when: You ask which samples the model leans on. Look at both panels: a high bar with a large residual is a sample that pulls the model to itself, so check its reference value; high leverage with a small residual is an end of the range that fits. It takes pls(), pcr() and mlr(). With "refit" everything, the preprocessing too, is fitted again without each.
- Not when: You judge new samples: they have no influence, and are left out here. The line 4/n is a habit, not a limit. Two wrong samples together can hide each other; repeated splitting, mccvOutlierMap(), finds those. Do not leave a sample out because it stands out: find the cause first.
- Also called: cook, leverage, outlier, williams plot, residual against leverage, jackknife, figure, chart
- Needs: response
- Model: pls, pcr, mlr
- Script name: plots.regressionInfluence
- Compare with: regressionInfluence, CooksDistance, OutlierTriagePlot, plotMCCVOutliers
- Evidence: plots_patworks.json#outliers.influence; plots_reference.json#outliers.refitted

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | How many, from the first on, are taken together; not for mlr() | components | none | leave out: all |
| method | "conditional" keeps the scores and the preprocessing; "refit" fits everything again without each sample, slower and closer to the truth | | "conditional" | "conditional" |
| response | Of a model of several responses the name of the one whose reference values count; without it such a model is refused | | none | leave out |

<!-- expect: the model leans most on .+: Cook's distance \S+, leverage \S+ -->
```js
// Which samples does the model lean on, and do these fit?
const model = await template.fit(cal);
const figure = await pw.plots.regressionInfluence(model, cal, {});
plot(figure);
const [names, cook, leverage, residual] = ["Sample", "Cook's distance", "Leverage", "Residual"].map((name) => figure.tables[0].columns.find((column) => column.name === name).values);
const most = cook.reduce((best, v, i) => (v > (cook[best] || 0) ? i : best), 0);
print(`the model leans most on ${names[most]}: Cook's distance ${cook[most].toPrecision(3)}, leverage ${leverage[most].toPrecision(3)}, measured − fitted ${residual[most].toPrecision(3)}`);
print(`${figure.info.numAbove} of ${cal.rows} samples are above 4/n = ${figure.info.threshold.toFixed(3)}`);
```

## OutlierTriagePlot

- Title: figure that sorts unusual samples
- Stage: model
- Purpose: Draws T² against Q, each over its limit, with a colour for what is the matter with a sample and a size for its Cook's distance.
- Use it when: You have a pls() or pcr() model and want one picture of which samples need a look, and what to look for: at the spectrum, at the reference value, or at nothing (good leverage: an extreme sample that fits). Each part of a study has the limit of T² that is right for it, so both limits lie at 1. Give the whole study to see new samples beside the calibration.
- Not when: You want a verdict. The classes follow from fixed limits, with nothing known about a sample; at 95 % about 1 good sample in 20 is beyond each. "Suspect reference value" of a new sample says only that its prediction is off by more than 2 standard deviations. Leaving samples out moves all limits, and others come up.
- Also called: triage, outlier, suspicious sample, wrong reference value, bubble chart, archetype, figure, chart
- Needs: response
- Model: pls, pcr
- Script name: plots.outlierTriage
- Compare with: sampleDiagnostics, outlierMap, RegressionInfluencePlot
- Evidence: plots_patworks.json#outliers.triage; plots_reference.json#outliers.classes

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| confidence | The share of good samples that the limits of T² and of Q should hold | | 0.95 | 0.95 |
| response | Of a model of several responses the name of the one whose reference values count; without it such a model is refused | | none | leave out |

<!-- expect: \d+ inlier, \d+ good leverage, \d+ spectral residual, \d+ influential assay suspect -->
```js
// Which samples need a look, and what is there to look for: the spectrum or the reference value?
const model = await template.fit(cal);
const figure = await pw.plots.outlierTriage(model, cal, {});
plot(figure);
const { counts } = figure.info;
print(["inlier", "good-leverage", "spectral-residual", "influential-assay-suspect"].map((kind) => `${counts[kind]} ${kind.replaceAll("-", " ")}`).join(", "));
const [names, kinds] = [0, 6].map((k) => figure.tables[0].columns[k].values);
const suspect = names.filter((_, i) => kinds[i] === "influential-assay-suspect");
if (suspect.length) print(`look at the reference value of ${suspect.slice(0, 5).join(", ")}`);
```

## InfluenceExplorer

- Title: figure of why a sample is unusual
- Stage: model
- Purpose: Draws where samples that you name lie in T² and Q, their spectra, and which wavelengths their Q and T² come from.
- Use it when: Another figure has shown that a sample is unusual, and you ask why. A Q from one narrow place points to a new band or a spike; from everywhere, to scatter, a baseline or noise. Name an ordinary sample beside it: noisy places have a large part in every sample. "signed" shows whether something is too high or too low there.
- Not when: You take the highest wavelength for the cause. The model fits what it can of a new band with its own components, so part of it shows up elsewhere, or in T². The contributions are of the spectra after the preprocessing: with a derivative one band is several. T² can be split in other ways too.
- Also called: contributions, why, fault diagnosis, outlier, spectra of samples, t2 contribution, q contribution, figure, chart
- Needs: response
- Model: pls, pcr
- Script name: plots.influence
- Compare with: modelContributions, outlierMap, sampleDiagnostics
- Evidence: plots_patworks.json#outliers.explorer; plots_reference.json#outliers.contributions

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| samples | The samples to look at, at most 7: their names, or their numbers counted from 1 | | none | the farthest one, and an ordinary one |
| contributionMode | "squared": the parts add up to Q and T²; "signed": the same before they are squared | | "squared" | "squared" |
| thresholds | Limits to draw on the map, { q: 0.1, t2: 12 }; none are made up | | none | those of outlierMap() |

<!-- expect: the Q of .+ comes most from \S+ -->
```js
// Which sample is described worst by the model, and where in its spectrum? Beside it the sample in the middle.
const model = await template.fit(cal);
const map = await pw.plots.outlierMap(model, cal, {});
const q = Array.from(map.tables[0].columns.find(({ name }) => name === "Q").values);
const order = cal.ids.map((_, i) => i).sort((a, b) => q[b] - q[a]);
const samples = [order[0], order[Math.floor(cal.rows / 2)]].map((i) => cal.ids[i]);
const { qLimit, t2Limit } = map.info;
const figure = await pw.plots.influence(model, cal, { samples, thresholds: [qLimit, t2Limit].every(Number.isFinite) ? { q: qLimit, t2: t2Limit } : undefined });
plot(figure);
const [worst] = figure.info.samples;
print(`the Q of ${worst.sample} comes most from ${+worst.largestQ.toPrecision(6)}`);
```

## plotMCCVOutliers

- Title: figure of the outliers by repeated splitting
- Stage: explore
- Purpose: Draws what repeated splitting found: how large the error of each sample is when it is left out, and how much that depends on the other samples.
- Use it when: You have the result of that and want to see how far a flagged sample is from the others. Far to the right: badly predicted whichever samples train the model, so check its reference value first. High up: its prediction depends on whether some few samples are in the model, as at an end of the range. A clear gap says more than the lines.
- Not when: You want a rule for leaving samples out: the lines lie three robust deviations above the median, and in small or uneven data good samples are beyond them. An error that grows with the level puts the high samples to the right, though nothing is wrong with them.
- Also called: monte carlo, mccv, outlier, wrong reference value, mean and spread of the error, figure, chart
- Needs: response
- Model: mccvOutlierMap
- Script name: plots.mccvOutliers
- Compare with: mccvOutlierMap, RegressionInfluencePlot, OutlierTriagePlot
- Evidence: plots_patworks.json#outliers.carlo

<!-- expect: \d+ of \d+ samples are flagged; the one farthest out is .+ -->
```js
// The error of every sample whenever it was left out, over 250 random splits: which are badly predicted whatever the others are?
const batches = new Set(cal.groups).size;
const draw = (groups, units) => pw.mccvOutlierMap(template, cal, { groups, sampleFraction: Math.min(0.8, 1 - 2 / units) }); // leaves at least 2 out: with 1, a sample always meets the same model
let result = whole && batches >= 4 ? await draw(true, batches) : null;
const byBatch = result !== null && result.rows.every((r) => r.testCount > 1 && r.errorSD > 1e-9 * r.meanAbsError);
if (!byBatch) result = await draw(false, cal.rows);
const figure = await pw.plots.mccvOutliers(result, {});
plot(figure);
const far = ({ meanAbsError, errorSD }) => Math.max(meanAbsError / result.meanCutoff, errorSD / result.sdCutoff) || 0;
const farthest = result.rows.reduce((best, row) => (far(row) > far(best) ? row : best));
print(`${figure.info.numFlagged} of ${cal.rows} samples are flagged; the one farthest out is ${farthest.id} (${farthest.category})`);
if (whole && !byBatch) print("The samples were drawn one by one, as there are too few batches: one that is wrong as a whole can then stay hidden.");
```

## comparison+plotPairedModelComparison

- Title: figure of two models on the same samples
- Stage: validate
- Purpose: Draws the error of each sample with one model against its error with another, or the change in RMSE of each batch.
- Use it when: You have the paired comparison of two models and want to see where the gain comes from. Points below the line are samples that the second model predicts better. With view: "groups", a gain that comes from one batch alone shows as one long bar among bars on both sides: it may not come back with the next batch. Of repeated folds each sample is there once for every repeat, and a bar for a split says its repeat and fold.
- Not when: You want to know whether the gain holds for other samples: read the interval under the figure, and an interval that holds 0 leaves that open. With view: "groups" a batch of a few scans has a bar as long as that of many, so look at its number of pairs. If the second model is the best of many you tried, it looks better than it is.
- Also called: paired errors, compare two calibrations, which model is better, batch by batch, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: pairedModelComparison, randomizationTest, predicted+PredictedVsActualPlot
- Evidence: plots_patworks.json#compared.paired; plots_patworks.json#compared.small

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| view | "errors": a point for each sample. "groups": a bar for each batch, specimen or split | | "errors" | both, one after the other |
| level (only with view: "groups") | What the bars are of: "batch", "specimen" or "split"; "auto" takes batches where the comparison was given them, then specimens, then the splits | | "auto" | "auto" |
| response | The name of the response, where the comparison has several | | none | |

<!-- expect: with a derivative .+ of \d+ samples have a smaller error; the RMSE changes by -?\d\S* -->
```js
// The model (template) with a derivative before it, against the model as it is, on the same folds: which samples and which batches gain?
const [before, model] = [template.steps.slice(0, -1), template.steps.at(-1)];
const derivative = pw.savgol({ window: 2 * Math.max(1, Math.round(cal.cols / 60)) + 1, polyOrder: 2, derivative: 1 }); // the window follows the number of channels
const [first, second] = [await pw.crossValidate(template, cal, folds), await pw.crossValidate(pw.pipeline(...before, derivative, model), cal, folds)];
const unit = whole ? { batches: cal.groups, bootstrapUnit: "batch" } : { specimenIds: cal.ids, bootstrapUnit: "specimen" }; // batches kept whole are drawn whole
const result = await pw.pairedModelComparison(cal, first, second, { ...unit, modelNames: ["the model", "with a derivative"], numBootstraps: 1000 });
const figure = await pw.plots.comparison(result, {});
plot(figure);
plot(await pw.plots.comparison(result, { view: "groups", level: whole ? "batch" : "split" }));
const { fractionBetterB, pairs, deltaRMSE } = figure.info;
print(`with a derivative ${Math.round(fractionBetterB * pairs)} of ${pairs} samples have a smaller error; the RMSE changes by ${deltaRMSE.toFixed(4)}`);
if (!whole && new Set(cal.groups).size > 1) print("Samples are drawn one by one, but batches differ: the interval is too narrow for new batches.");
```

## permutation

- Title: figure of a permutation test
- Stage: validate
- Purpose: Draws the score of the model among the scores of the same model fitted to shuffled reference values.
- Use it when: You have run a permutation test and want to show how far the model is from chance. The solid line is the model, the bars are the shuffles; beyond the dashed line p is at most alpha. A line far from all bars says more than the p-value, which cannot be lower than 1 / (shuffles + 1).
- Not when: You ask whether the model is good enough: far from chance can still be a large error. With too few shuffles no score reaches alpha, there is no dashed line, and the figure says so: 19 are the least for 0.05. If you picked the number of components by the same RMSECV, the line stands too far out unless every shuffle picks it again.
- Also called: chance, y scrambling, p-value, critical value, null distribution, figure, chart
- Needs: response
- Model: permutationTest
- Compare with: permutationTest, nestedValidate
- Evidence: plots_patworks.json#compared.permutation
- Time: 26 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| alpha | The level of the dashed line: a score beyond it has a p-value of at most this | | 0.05 | 0.05 |
| numBins | How many bars; left out, the root of the number of shuffles, at least 5 | | none | leave out |

<!-- expect: RMSECV \d+\.\d{4}; for p of at most 0\.05 it has to be below \d+\.\d{4} -->
```js
// The model (template) against 99 shuffles of the reference values. Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first.
const sizes = [...new Set(cal.groups)].map((batch) => cal.groups.filter((other) => other === batch).length);
const batches = sizes.length >= 7 && new Set(sizes).size === 1; // at least 7 batches, all of one size
const test = await pw.permutationTest(template, cal, { cv: folds, numPermutations: 99, groups: batches });
const figure = await pw.plots.permutation(test, {});
plot(figure);
const { observed } = figure.info;
const { criticalValue } = (await pw.plots.permutation(test, { alpha: 0.05 })).info;
print(`RMSECV ${observed.toFixed(4)}; for p of at most 0.05 it has to be below ${criticalValue.toFixed(4)}`);
if (sizes.length > 1 && !batches) print("Samples were shuffled one by one: whole batches need at least 7 of them, all of one size. Samples of a batch resemble each other, so p comes out too low.");
print("Every shuffle keeps the settings of the model. If you picked its number of components from the RMSECV curve, p comes out too low.");
```

## classScores

- Title: figure of the distances to two classes
- Stage: validate
- Purpose: Draws how far each sample is from two classes of a SIMCA or PLS-DA model.
- Use it when: You want to see whether two classes come apart, and which samples are near the border. With SIMCA each distance is over its limit: left of the upright line a sample fits the one class, below the level line the other. At the lower left it fits both, at the upper right neither, which is where an unknown material belongs. With PLS-DA a sample gets the class whose side of the line it is on.
- Not when: You count errors: draw the confusion matrix. The samples the model was fitted on lie closer to their class than new ones, so judge with others. PLS-DA has no limits: a sample of neither class is still on one side of the line. Samples of a third class are drawn too, and are nobody's error.
- Also called: coomans plot, class distances, class membership, between two classes, figure, chart
- Needs: classes
- Compare with: SIMCA, PLSDA, confusion, outlierMap
- Evidence: plots_patworks.json#classes.simca; plots_patworks.json#classes.plsda; classifiers_reference.json#simca[beer SNV, 2 PCs]; plsda_reference.json#models[beer SNV, centred, 5 LV]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| classes | The two classes; left out, the first two of the model | | none | the two that are mistaken for each other |
| truth | The true class of each sample, for the colours, in place of that of the data | | none | leave out |
| logScale | "auto" takes logarithmic axes when a distance is above 20; "none" and "all" decide it | | "auto" | "auto" |

<!-- expect: \d+ of \d+ samples (fit only \S.*, \d+ fit both|are nearer to \S.*) -->
```js
// How do two classes come apart? SIMCA needs at least 3 samples of each class; with fewer, PLS-DA.
const names = [...new Set(cal.classes)];
const enough = names.every((name) => cal.classes.filter((other) => other === name).length > 3) && cal.cols > 3;
const model = await pw.pipeline(enough ? pw.simca({ components: 1 }) : pw.plsda({ components: 1 })).fit(cal);
const figure = await pw.plots.classScores(model, cal, {});
plot(figure);
const { info } = figure;
print(enough ? `${info.numOnlyA} of ${cal.rows} samples fit only ${info.classes[0]}, ${info.numBoth} fit both` : `${info.numNearerA} of ${cal.rows} samples are nearer to ${info.classes[0]}`);
print("These are the samples the model was fitted on: new ones lie farther away.");
```

## confusion

- Title: figure of a confusion matrix
- Stage: validate
- Purpose: Draws how many samples of each true class were given to each class.
- Use it when: You want to see which classes are mistaken for which: read along a row, from the true class to what was predicted. The colour is the share of that row, so a small class counts as much as a large one. Give a cross-validation and the data, a fitted classifier with samples it has not seen, or what confusionMatrix gives. Samples that a strict SIMCA gives to no class or to several have a column of their own.
- Not when: The samples are those the model was fitted on: their errors are too few. A share of a class with few samples says little: 5 of 5 right still allows one in three wrong. A single accuracy hides a class that is never found; look at every row.
- Also called: classification errors, misclassified, error matrix, contingency table, figure, chart
- Needs: classes
- Compare with: accuracy, classificationReport, classScores
- Evidence: plots_patworks.json#classes.confusion

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| truth | The true class of each sample in place of that of the data | | none | leave out |
| classes | The order of the classes; left out, that of the model | | none | from low to high, where they have an order |

<!-- expect: \d+ of \d+ samples in the right class -->
```js
// Which classes are mistaken for which, when each sample is judged by a model that did not see it?
const cv = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 1 })), cal, folds);
const figure = await pw.plots.confusion(cv, cal, {});
plot(figure);
const { accuracy, numSamples } = figure.info;
print(`${Math.round(accuracy * numSamples)} of ${numSamples} samples in the right class`);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(cv.foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
```

## DetectionPerformancePlot

- Title: figure of what a score finds and wrongly reports
- Stage: validate
- Purpose: Draws the ROC and the precision-recall curve of a score, the threshold in use, and what was decided of each row.
- Use it when: You have chosen a threshold for a score and want to see what another would give. On the ROC curve every point is a threshold: up is more found, right is more false alarms. Where the curve is flat, a stricter threshold costs nothing. With a second set of samples, two curves that lie apart say that the threshold does not carry over. The lowest panel shows whether the errors come together, as in one batch.
- Not when: Positives are rare in use: the ROC curve does not show it, and precision holds only for the share of positives in your set. With few positives the curves go in large steps, and the area under them is uncertain. A threshold and its numbers from the same samples are too good.
- Also called: roc curve, auc, precision recall curve, sensitivity, specificity, operating point, figure, chart
- Needs: classes
- Script name: plots.detectionPerformance
- Compare with: detectionPerformance, confusion, classificationReport
- Evidence: plots_patworks.json#compared.detection; validation_reference.json#detection

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| unit | What the curves count: each "row", or each "specimen", which counts as found when its highest score is over the threshold and needs specimenIds in the result | | "row" | "specimen" when scans were repeated |

<!-- expect: (ROC area [01](\.\d+)?: \d+ of \d+ found|no curve\. \S.*: all spectra of such a class lie in one fold) -->
```js
// Is a sample of the first class? The score is the cross-validated prediction of a PLS model for 1 (yes) and 0 (no).
const isPositive = cal.classes.map((name) => name === cal.classes[0]);
const yesNo = new pw.Dataset({ ...cal, y: Float64Array.from(isPositive, Number), classes: null, className: null });
const { foldIds } = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 1 })), cal, folds);
const lacking = [...new Set(cal.classes)].filter((name) => new Set(foldIds.filter((_, i) => cal.classes[i] === name)).size < 2); // classes that lie whole in one fold
if (lacking.length) print(`no curve. ${lacking.join(", ")}: all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two ${whole ? "batches" : "samples"} of a class, in different folds.`);
else {
  const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), yesNo, folds);
  const result = await pw.detectionPerformance(isPositive, cv.predictions.values, { specimenIds: whole ? cal.groups : cal.ids });
  const figure = await pw.plots.detectionPerformance(result, {});
  plot(figure);
  const [{ rocArea, tp, positives, fp, negatives }] = figure.info.cohorts;
  print(`ROC area ${+rocArea.toFixed(3)}: ${tp} of ${positives} found, ${fp} false alarm${fp === 1 ? "" : "s"} in ${negatives}`);
  print("These samples chose the threshold too, so the numbers are too good.");
}
```

## trajectory

- Title: figure of the predictions over time
- Stage: predict
- Purpose: Draws predictions in the order of time or of the samples, one line for each batch, with control limits if you want them.
- Use it when: You follow a process or the errors of a model and ask whether something drifts. With "shewhart" every sample is judged by itself against fixed limits, which finds a single wrong one; "ewma" and "cusum" add up small deviations in one direction, and find a slow change sooner. Hollow points are the laboratory values. Draw a list of errors without the dataset: with it the laboratory values are drawn among them. With groupBy each batch has limits of its own, from its first half.
- Not when: The rows are not in the order in which they were measured: name a column with the time. The reference is all samples unless you say otherwise, so a drift widens the limits that should find it: give a period known to be good. A process that is meant to rise, such as a fermentation, leaves fixed limits without any fault. After the first alarm of "ewma" or "cusum" the next samples alarm too: look for the first one.
- Also called: time series, trend plot, run chart, process, individuals chart, batches, figure, chart
- Needs: response
- Model: crossValidate
- Compare with: plotResidualControlChart, ResidualControlChart, residuals+YResidualsPlot+plotRegressionResiduals
- Evidence: plots_patworks.json#process.trajectory; plots_reference.json#process.chart

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| timeColumn | The column with times or numbers along the axis; without it the one called Time, else the order of the samples. Times are hours after the first | | none | the column of your file |
| groupBy | The name of a column, or "group": a line, and a chart, for each of its values | | none | "group" |
| chart | "none", "ewma" (a moving mean and its limits), "cusum" (sums of small deviations) or "shewhart" (fixed limits) | | "none" | "shewhart" |
| chartReference | For every chart: the samples that give the mean and the SD: names, numbers from 1, or true and false for each; without it all, or the first half of each batch | | none | a period known to be good |
| target | For every chart: the value in the middle, in place of the mean of the reference | response | none | 0 for errors |
| lambda (only with chart: "ewma") | Weight of the newest sample; small finds slow drift | | 0.2 | 0.2 |
| limitMultiplier | Width of the limits of "shewhart" and "ewma" | SD | 3 | 3 |
| allowance (only with chart: "cusum") | Deviation that the sums forgive at each sample | SD | 0.5 | 0.5 |
| decisionInterval (only with chart: "cusum") | A sum above it is an alarm | SD | 5 | 5 |
| response | The name of one response of several | | none | leave out |

<!-- expect: \d+ of \d+ errors are outside ± \d+\.\d+ -->
```js
// Errors of the cross-validation in the order of the data: the first half sets the limits.
const cv = await pw.crossValidate(template, cal, folds);
const errors = Array.from(cv.predictions.values, (v, i) => v - cal.y[i]);
const half = Math.ceil(errors.length / 2);
const figure = await pw.plots.trajectory(errors, { chart: "shewhart", chartReference: errors.map((_, i) => i < half), target: 0 });
figure.panels[0].y.label = "Predicted minus measured";
plot(figure);
const { numAlarms, referenceScale } = figure.info;
print(`${numAlarms} of ${errors.length} errors are outside ± ${(3 * referenceScale).toFixed(3)}`); // 3 standard deviations of the first half
```

## plotResidualControlChart

- Title: figure of a control chart of residuals
- Stage: predict
- Purpose: Draws the EWMA and the CUSUM that residualControlChart() worked out, with their limits and alarms.
- Use it when: You keep a chart of the errors of a model in use and want to see both statistics themselves. The upper panel has each error as a grey point and their moving mean as a line; the lower one adds up what is above and what is below the mean of the reference period. A sum that climbs steadily is a bias: follow it back to where it left zero, which is about when the change began.
- Not when: You want the predictions themselves over time, or a line for each batch: draw the trajectory. The chart knows no times and draws the checks in the order in which it was given them. It starts at the first check of the last update; the ones before are not in it.
- Also called: ewma plot, cusum plot, spc chart, drift, bias alarm, figure, chart
- Needs: response, order of time
- Model: crossValidate
- Script name: plots.residualControlChart
- Compare with: ResidualControlChart, trajectory
- Evidence: monitoring_patworks.json#controlChart.recurrences

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| response | The number of the column that is drawn, from 1; needed when the chart follows several responses | | none | leave out |

<!-- expect: first alarm: EWMA (none|check \d+), CUSUM (none|check \d+) -->
```js
// Cross-validated errors in the order of the data: the first half sets the limits, the second half is charted.
const cv = await pw.crossValidate(template, cal, folds);
const errors = Array.from(cv.predictions.values, (v, i) => v - cal.y[i]);
const half = Math.ceil(errors.length / 2);
const chart = pw.residualControlChart().fit(errors.slice(0, half));
const figure = await pw.plots.residualControlChart(chart.update(errors.slice(half)), {});
plot(figure);
const { firstEwmaAlarm: ewma, firstCusumAlarm: cusum } = figure.info;
print(`first alarm: EWMA ${ewma > 0 ? `check ${ewma}` : "none"}, CUSUM ${cusum > 0 ? `check ${cusum}` : "none"}`);
```

## transfer

- Title: figure of two instruments
- Stage: studies
- Purpose: Draws how the same samples differ on two instruments along the axis, before and after a transfer.
- Use it when: The same samples were measured on two instruments and you ask where they differ, and whether a transfer mends it. A line away from zero is an offset or a gain that all samples share; a wide band says that the difference changes from sample to sample, which no constant correction takes off. What is left after the transfer should be a flat line with a thin band. Samples are paired by their names, if both sets have the same.
- Not when: You ask whether the predictions agree: small differences at the wrong wavelengths matter, large ones elsewhere do not, so compare the predictions too. Samples that the transfer learned from always look good afterwards; judge with others. Two sets of different samples show the samples, not the instruments. Without equal names the first is set against the first, and nothing can warn you.
- Also called: instrument difference, master and slave, second instrument, mean difference spectrum, figure, chart
- Needs: second instrument
- Compare with: DirectStandardization, PiecewiseDirectStandardization, spectra+SpectraPlot
- Evidence: plots_patworks.json#process.transfer.paired; plots_reference.json#process.transfer

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| view | "difference": the mean difference and ± 1 SD; "spectra": the spectra themselves, at most 200 | | "difference" | "difference" |

<!-- expect: RMS difference \S+ before and \S+ after, on \d+ samples? the transfer has not seen -->
```js
// A second instrument, made up: 5 % more signal and an offset. Half of the samples teach the transfer, the others judge it.
const [n, p] = [cal.rows, cal.cols];
const spread = Math.max(...cal.X.map(Math.abs));
const other = new pw.Dataset({ ...cal, name: "second", X: cal.X.map((v, k) => 1.05 * v + 0.02 * spread * (1 + (k % p) / p)) });
const groups = cal.groups && new Set(cal.groups).size > 1 ? cal.groups : cal.ids;
const learn = new Set([...new Set(groups)].filter((_, k) => k % 2 === 0));
const [own, rest] = [true, false].map((yes) => [...cal.ids.keys()].filter((i) => learn.has(groups[i]) === yes));
const fitted = await pw.piecewiseDirectStandardization({ windowLength: 3 }).fit({ primary: cal.take(own), secondary: other.take(own) });
const judged = other.take(rest);
const figure = await pw.plots.transfer(cal.take(rest), judged, await fitted.transform(judged));
plot(figure);
const { rmsBefore, rmsAfter, numPairs } = figure.info;
print(`RMS difference ${rmsBefore.toPrecision(3)} before and ${rmsAfter.toPrecision(3)} after, on ${numPairs} sample${numPairs > 1 ? "s" : ""} the transfer has not seen`);
```

## plotSpectralRegistration

- Title: figure of the alignment of one spectrum
- Stage: studies
- Purpose: Draws one spectrum beside the reference and as it is aligned, and how far each anchor peak lay from its place.
- Use it when: You align spectra by their peaks and want to see that the right ones were found. Every point on the measured spectrum is a peak that was considered, a pale upright line where it should be. An anchor called missing had no peak that stood out enough within maxShift; one called ambiguous had two that are as good. Look at a few spectra, among them the worst, before you align them all.
- Not when: You want the shifts of all spectra: register() gives them as a table. A small displacement does not prove that the peak is the same substance. Displacements that go up and down from one anchor to the next speak of peaks that were mistaken or that move with the content, not of the axis. A registration by one shift for all, spectralRegistration(), has no such figure.
- Also called: peak alignment, warping, shift, wavenumber axis, anchor peaks, figure, chart
- Needs: nothing
- Script name: plots.spectralRegistration
- Compare with: PiecewiseSpectralRegistration, SpectralRegistration
- Evidence: plots_patworks.json#process.registration; adaptation_patworks.json#piecewise[oppositeSubchannelShiftsBeatGlobalShiftOnHeldoutSpectra]

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| row | The sample, by its name or by its number from 1; needed when the data have several | | none | the one with the largest shift |

<!-- expect: C: Ring \+3\.\d, Amide -2\.\d cm-1 -->
```js
// Two Raman bands made up: the reference, and three samples whose bands have moved. The third is drawn.
const axis = Float64Array.from({ length: 401 }, (_, j) => 1000 + j);
const bands = (a, b) => Array.from(axis, (v) => Math.exp(-(((v - a) / 6) ** 2)) + 0.7 * Math.exp(-(((v - b) / 8) ** 2)));
const made = (rows, ids) => new pw.Dataset({ name: "made up", axis, axisName: "Raman shift", axisUnit: "cm-1", X: Float64Array.from(rows.flat()), y: new Float64Array(rows.length).fill(NaN), ids, roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i) });
const registration = await pw.piecewiseSpectralRegistration({ anchorWindows: [[1080, 1120], [1280, 1320]], anchorNames: ["Ring", "Amide"], maxShift: 8, minProminence: 0.05 }).fit(made([bands(1100, 1300)], ["reference"]));
const samples = made([bands(1101, 1300), bands(1098, 1302), bands(1103.4, 1297.7)], ["A", "B", "C"]);
const figure = await pw.plots.spectralRegistration(registration, samples, { row: "C" });
plot(figure);
const { sample, anchorNames, displacements } = figure.info;
print(`${sample}: ${anchorNames.map((name, k) => `${name} ${displacements[k] > 0 ? "+" : ""}${displacements[k].toFixed(1)}`).join(", ")} cm-1`);
```

## designSpace+plotDesignSpace

- Title: figure of a plan and its response
- Stage: studies
- Purpose: Draws the runs of a plan over two factors, the fitted response as a map under them, or the probability that all limits are met.
- Use it when: You want to see where runs were made, and what the model says between them. Along a line on the map the response is the same: lines close together are a steep place, a ring is a top or a bottom. Given the result of designSpaceMC(), the map is the probability, and the line encloses the settings that are reliable enough; the option designRuns draws runs over it. A larger point is a setting that was run several times.
- Not when: You read a value where no run is near, as in a corner: the model extrapolates there, and the map does not say so. With more than two factors you see one slice, at the settings written under it: draw another with fixed, or with fixedValues of designSpaceMC(). A fitted surface has no error on the map; ask predict() for the interval. For parts of a mixture, which sum to one, only the runs are drawn.
- Also called: contour plot, response surface plot, doe, operating region, qbd, sweet spot, figure, chart
- Needs: plan
- Compare with: fitResponseSurface, designSpaceMC, design
- Evidence: plots_patworks.json#process.designSpace.surface; plots_patworks.json#process.designSpace.probability; plots_reference.json#process.surface

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| factors | The names of the two factors to draw; without it the first two that are numbers | | none | the two that matter most |
| fixed | Settings of the other factors, such as { Time: 30 }; without it the middle of their range, or the first label | | none | where you will run |
| gridSize | Points of the map along each axis | | 60 | leave out |
| response | The number of a response, from 1; needed when the surface has several | | none | leave out |

<!-- expect: the yield goes from 7\d\.\d to 9\d\.\d %; lines at 78 to 90 %, 2 apart -->
```js
// Yields in % of 12 runs, a faced central composite plan; the yield has to be at least 86.
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const plan = await pw.doe.design(factors, { family: "central-composite", centerPoints: 4, model: "quadratic" });
const yields = [79.7, 77, 79, 85.8, 81.9, 87.4, 85.4, 87.9, 92.2, 91.4, 91, 91.7]; // in the order of plan.physicalRuns
const surface = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, yields, { model: "quadratic" });
const figure = await pw.plots.designSpace(plan, surface, {});
figure.panels[0].scale.label = "Yield (%)";
plot(figure);
const [low, high] = figure.info.responseRange;
const { levels } = figure.info;
print(`the yield goes from ${low.toFixed(1)} to ${high.toFixed(1)} %; lines at ${levels[0]} to ${levels.at(-1)} %, ${levels[1] - levels[0]} apart`);
// Where is a future run at least 86 %? const space = await pw.doe.designSpaceMC(surface, [[86, null]]); plot(await pw.plots.designSpace(space, { designRuns: plan.physicalRuns }));
```

## landscape

- Title: figure of a matrix as a map
- Stage: explore
- Purpose: Draws a table of numbers as colours: a fluorescence landscape, an image, or what a model leaves over.
- Use it when: Each sample is a table, as excitation by emission, or a number belongs to each pixel of an image. Lines of equal value (contours) show the shape of a peak, which colours alone hide. For residuals take diverging: what is grey is explained, and a pattern in blue and red is not. Give several maps the same colorLimits, or their colours cannot be compared. A mask draws a line around pixels, such as those with an alarm.
- Not when: You want to read values: a tap gives them, and so does the table. Spectra of many samples are easier to compare as lines. One very high value makes all others look alike: cut it off with colorLimits. Contours of noisy numbers are a tangle. Of three-way data one sample is drawn: the one you name, else the first.
- Also called: heat map, eem, image map, colour map, contour, false colour, figure, chart
- Needs: blocks
- Compare with: PARAFAC, spectra+SpectraPlot
- Evidence: plots_patworks.json#process.landscape.image; plots_patworks.json#process.landscape.study; plots_patworks.json#process.landscape.mask

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| sample | Of three-way data: the sample, by its name or its number from 1; without it the first | | none | the one you ask about |
| sampleMode | Which dimension of three-way data holds the samples, from 1 | | none | leave out |
| xAxis | The place of each column, such as wavelengths | | none | the wavelengths |
| yAxis | The place of each row; with one of the two, y goes up | | none | the wavelengths |
| diverging | Zero is grey, blue lies below it and red above | | false | true for residuals |
| colorLimits | The values of the first and the last colour, [low, high] | as the values | none | the same for all maps |
| contours | How many lines of equal value, at even steps; or a list of values | | 0 | 6 |
| mask | true for each value to draw a line around, as a table of the same size | | none | leave out |
| kind | "image": square pixels, the first row at the top. "spectral": the panel is filled and y goes up. "auto" is "spectral" when there is an axis | | "auto" | "auto" |

<!-- expect: highest at emission 3[4-6]\d nm, excitation 27\d nm -->
```js
// Three samples of two dyes, made up: emission by excitation. The second is drawn, and what is left of it without the mean.
const [emission, excitation] = [Array.from({ length: 40 }, (_, i) => 300 + 5 * i), Array.from({ length: 20 }, (_, j) => 240 + 5 * j)];
const band = (v, at, width) => Math.exp(-(((v - at) / width) ** 2));
const amounts = [[1, 0.5], [2, 0.8], [0.6, 1.5]];
const table3 = (a, b) => emission.map((em) => excitation.map((ex) => 50 * (a * band(em, 350, 30) * band(ex, 275, 15) + b * band(em, 420, 35) * band(ex, 310, 18))));
const samples = { data: amounts.flatMap(([a, b]) => table3(a, b).flat()), shape: [3, 40, 20], labels: [["A", "B", "C"], emission, excitation] };
const figure = await pw.plots.landscape(samples, { sample: "B", contours: 6 });
Object.assign(figure.panels[0].x, { label: "Excitation (nm)" });
Object.assign(figure.panels[0].y, { label: "Emission (nm)" });
plot(figure);
const { values } = figure.tables[0].matrix;
const top = values.indexOf(Math.max(...values));
print(`highest at emission ${emission[Math.floor(top / 20)]} nm, excitation ${excitation[top % 20]} nm`);
const mean = table3(1.2, 2.8 / 3).flat();
plot(await pw.plots.landscape({ X: values.map((v, k) => v - mean[k]), rows: 40, cols: 20 }, { xAxis: excitation, yAxis: emission, diverging: true, title: "B minus the mean" }));
```

## plotChallenge

- Title: figure of a challenged model
- Stage: validate
- Purpose: Draws how far a disturbance of the spectra moves the predictions, up to where it passes, and whether T² and Q notice.
- Use it when: You have disturbed spectra on purpose with challengeModel() and want to see how the error grows. The green part, around zero, is what the model bears. A black diamond is the dangerous kind: predictions are wrong and T² and Q stay silent for some or all of them. On the right compare the line of failures with that of the alarms: alarms should rise first. The pale level line is the share of false alarms to expect without any disturbance.
- Not when: You tried only a few large sizes: between the last that passes and the first that fails the limit can be anywhere, so take finer steps there. The figure is of the spectra you gave; another sample may fail sooner. Whether T² and Q notice is known only if challengeModel() was given the calibration.
- Also called: robustness plot, ruggedness, stress test, wavelength shift, silent failure, figure, chart
- Needs: response, new spectra
- Model: pls, pcr
- Script name: plots.challenge
- Compare with: challengeModel, compareChallenges
- Evidence: plots_patworks.json#process.challenge; validation_patworks.json#challenge.cases[silent shift failure]

<!-- expect: tilt: \d+ of \d+ sizes fail, \d+ of them without an alarm for every wrong prediction -->
```js
// A baseline that tilts more and more, both ways: how much does the model bear before a prediction moves by half of the RMSECV?
const { rmse } = await pw.crossValidate(template, cal, folds);
const model = await template.fit(cal);
const middle = cal.X.reduce((sum, v) => sum + v, 0) / cal.X.length;
const spread = Math.sqrt(cal.X.reduce((sum, v) => sum + (v - middle) ** 2, 0) / cal.X.length); // SD of all readings
const sizes = [-1, -0.5, -0.2, -0.1, -0.05, -0.02, 0, 0.02, 0.05, 0.1, 0.2, 0.5, 1].map((share) => (share * spread) / 10);
const result = await pw.challengeModel(model, fresh, "tilt", sizes, { limit: rmse / 2, calibration: cal });
const figure = await pw.plots.challenge(result, {});
plot(figure);
print(`tilt: ${figure.info.numFailed} of ${sizes.length} sizes fail, ${figure.info.numSilent} of them without an alarm for every wrong prediction`);
```

## plotSpectralPrecision

- Title: figure of scan and preparation precision
- Stage: validate
- Purpose: Draws how much repeated spectra differ from scan to scan and from preparation to preparation, and what averaging gains.
- Use it when: You have used assessSpectralPrecision() and must decide how often to scan. In the second panel follow a line to the right: where it is flat, more scans are time lost, and the dashed floor shows what they can never reach. If the floor lies above the target, prepare the sample again instead. The first panel says at which wavelengths they differ. With two conditions, such as at rest and moving, a third has what differs.
- Not when: The upright lines, the intervals, are long: with few preparations the SD can be twice as large as drawn. The numbers of scans beyond those you made are projections, and hold only if scans are independent. A bias does not appear.
- Also called: variance components plot, repeatability plot, number of scans, noise spectrum, figure, chart
- Needs: repeats
- Script name: plots.spectralPrecision
- Compare with: assessSpectralPrecision, spectra+SpectraPlot
- Evidence: plots_patworks.json#process.precision; precision_patworks.json#precision

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| condition | The condition to draw, when the study has several; without it the first | | none | the one you will use |
| response | The name of the prediction that is planned; needed when the model has several responses | | none | leave out |

<!-- expect: rest: one scan SD 0\.\d+ %, endless scans 0\.\d+ % -->
<!-- expect: moving: one scan SD 0\.\d+ %, endless scans 0\.\d+ % -->
```js
// A made-up study: 6 preparations of one material, 4 scans of each, at rest and moving. Moving, more of the sample is seen, and preparations differ less.
let state = 11;
const noise = () => Array.from({ length: 12 }, () => (state = (state * 48271) % 2147483647) / 2147483647).reduce((a, b) => a + b, -6);
const band = Array.from({ length: 60 }, (_, j) => Math.exp(-(((j - 30) / 8) ** 2)));
const size = band.reduce((sum, v) => sum + v * v, 0);
const X = [];
const study = { Material: [], Preparation: [], Condition: [] };
for (const [condition, between] of [["rest", 0.4], ["moving", 0.15]]) {
  for (let cup = 1; cup <= 6; cup++) {
    const packed = 10 + between * noise();
    for (let scan = 0; scan < 4; scan++) {
      X.push(band.map((v) => packed * v + 0.2 * Math.sqrt(size) * noise()));
      study.Material.push("A"), study.Preparation.push(`${condition} ${cup}`), study.Condition.push(condition);
    }
  }
}
const model = band.map((v) => v / size); // the coefficients that read the content off such a spectrum
const result = await pw.assessSpectralPrecision(X, study, { model, responseUnits: "%", targetSD: 0.25 });
plot(await pw.plots.spectralPrecision(result, {}));
for (const condition of ["rest", "moving"]) {
  const { tables } = await pw.plots.spectralPrecision(result, { condition });
  const [sd, floor] = ["SD (%)", "Floor"].map((name) => tables[0].columns.find((one) => one.name === name).values[0]);
  print(`${condition}: one scan SD ${sd.toFixed(2)} %, endless scans ${floor.toFixed(2)} %`);
}
```

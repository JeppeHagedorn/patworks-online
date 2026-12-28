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
- Use it when: You want to see how samples lie to each other on two components of a PCA, PLS, PCR or PLS-DA, or new samples on those of a calibration. Colours that run from one side to the other mean that these components follow the response. Samples outside the dashed limit have their names beside them (the 12 farthest, as far as there is room; the table says which others are): look at their spectra. Give new samples as the dataset, and the limit stays that of the calibration.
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
- Not when: You want to choose the number of components of a model that predicts: the share of Y only grows, also when the model learns noise, so cross-validate. A high share of X is no merit either: scatter alone can make 99 %, and the band you need can lie in the last percent. A share such as 95 % is a habit, not a rule.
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
const two = pw.pipeline(...template.steps.slice(0, -1), pw.pls({ components: 2 })); // two of them, also where the model has one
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
- Model: pls, pcr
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
  const fitted = await pw.pipeline(...template.steps.slice(0, -1), last.op === "pcr" ? pw.pcr({ components }) : pw.pls({ components })).fit(cal);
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
- Purpose: Draws how much a PLS model leans on each variable, over the axis: the VIP with a line at 1, or the selectivity ratio.
- Use it when: You want to know which parts of the spectrum a PLS model leans on, and compare them with the bands you know. The two answer different questions. VIP: where do the components that explain the response have their weight? The mean of its square is 1. Selectivity ratio: how much of what varies at a wavelength goes with the prediction? A wavelength high in both is a good candidate for a filter.
- Not when: You take 1 for a test: with reference values dealt out at random many wavelengths lie above it too. How sure a VIP is, plots.bootstrap shows. If you leave out what is below the line and cross-validate afterwards, the error is too good; FoldPLSSelector chooses again in every fold. Other models than pls() have neither: look at plots.coefficients.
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
- Not when: You take the largest wavelength for the cause: the model fits what it can of a new band with its own loadings, so a part of it shows elsewhere, or in T² instead of Q. A sample within both limits has nothing to explain. After a derivative one band gives several peaks. plsda() has no such numbers here.
- Also called: contribution plot, why, outlier, fault diagnosis, alarm, q residual, hotelling, spe, figure, chart
- Needs: response
- Model: pls, pcr
- Compare with: modelContributions, QResiduals, HotellingT2, scores+ScoresPlot+addConfidenceEllipse
- Evidence: plots_patworks.json#uses.contributions; plots_reference.json#uses.contributions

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
- Also called: selection frequency, stability selection, how often chosen, reproducible wavelengths, figure, chart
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
- Purpose: Shades over the mean spectrum the ranges that a selection kept: of a fitted model, a search or a list of your own.
- Use it when: A step or a search has chosen variables and you want to see where they lie. It takes a fitted model with such steps, and brings two one after the other back to the axis; the result of intervalPLSSearch, multiIntervalPLSSearch, carsSelect and their like, or of vip(); or true and false for each variable. Do the ranges lie on bands of what you measure, or on the noisy end of the spectrum?
- Not when: You want to know whether the choice is good: that takes a cross-validation with the choice in every fold, and the RMSECV of a search is too good, as the same samples chose. Or whether it would come back: plots.stability. A single line among many is a wavelength that a neighbour could replace.
- Also called: selected wavelengths, selected variables, interval, support, mask, wavelength selection, excluded regions, figure, chart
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
- Model: pls
- Compare with: bootstrapPLS, bootstrapPCA, coefficients, importance, loadings+LoadingsPlot
- Evidence: plots_patworks.json#uses.bootstrap

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| quantity | "vip", "coefficients" (or "reg"), "loadings", "weights" or "scores", as far as the result has it. "auto" takes the first of these that it has | | "auto" | "coefficients" |
| column (only with quantity: "loadings") | The component of loadings, and also of weights and scores, counted from 1, or a list of at most six, each in a panel of its own. VIP and coefficients have one column | | 1 | 1 |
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
  const model = pw.pipeline(...template.steps.slice(0, -1), pw.pls({ components }));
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
- Use it when: You want to be sure what an error rests on before you believe it. Give the result of a cross-validation or a design, and groupBy the batch, the day or the sample a scan is of: a column that changes from training to test inside one group means that the model was tested on what it had almost seen. Look also for samples that are never tested, or many times, and for a fold with very few samples.
- Not when: You want to know which design is best before you make one: cvSchemes puts several beside each other. The figure sees only the groups you name: without groupBy it cannot tell that two rows are scans of one tablet. That no group is torn does not make the folds like the future; for that they follow time.
- Also called: fold map, cross validation design, leakage, data leak, train test map, which samples are tested, nested cross validation folds, figure, chart
- Needs: response
- Compare with: makeSplits, cvSchemes, crossValidate, nestedValidate
- Evidence: plots_patworks.json#plans.splits

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| groupBy | "group", "class", the name of a column of the file or a list with one value per sample: the samples stand in its order, and each split says how many groups it has in training and in test | | none | "group" in a study with batches |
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
| response | The name of the response that is drawn, of a cross-validation of several | | none | must be given when there are several |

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
- Also called: hyperparameter, grid search heatmap, response surface of settings, score map, sensitivity to settings, optimise window, figure, chart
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

- Title: figure of a material found in an image
- Stage: explore
- Purpose: Draws where a target was found: its score, the decision and the residual of every pixel, or of every spectrum in a list.
- Use it when: You ran iterativeTargetDetection, or a fitted detector on the next image, and want to see where the material lies. Specks in one place are more likely a particle than single pixels strewn over the image, which look like false alarms. Compare the three: a pixel with a high score and a high residual holds something, but perhaps not your target. "No-call" in a region of its own is another material: look at its spectra.
- Not when: You need numbers of particles or an amount: the figure counts pixels only. The colours of the score run from the lowest to the highest of this image, so an image without the target looks as lively as one with it: read the decision. How often such calls are wrong needs images of which you know the truth (detectionPerformance).
- Also called: detection map, chemical image, score map, decision map, find material, hyperspectral, figure, chart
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
- Also called: accuracy profile, error plot, method validation plot, precision plot, ich q2, repeatability, reproducibility, figure, chart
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

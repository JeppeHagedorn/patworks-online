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
- Use it when: You give an interval with each prediction and want to know whether it is honest: of 90 % intervals about 9 in 10 should hold the measured value of new samples. Those that miss have another colour and their names. Then look at the width: intervals that always hold because they are wide help nobody. It draws splitConformal() and gaussianProcess(), and with lower and upper the limits of any other method.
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
- Not when: You want to know how well the model predicts: the slope of the calibration is 1 because of how the scores are made, and says nothing. Use the cross-validation. The last components of a model with too many look poor here, or good by chance alone. Models other than pls() have no such scores.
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
- Use it when: You have a PCA, PLS, PCR or PLS-DA model and ask which samples are unusual, and in which way. Far to the right, below the limit of Q: an extreme sample that the model describes, often a useful one ("good leverage"). High up: something in the spectrum that the model does not know. Both: look at that sample first. Then ask why, with influence() or contributions.
- Not when: You want a rule for leaving samples out. Of good samples about 1 in 20 lies beyond each 95 % limit. The line of T² is the one for new samples, for every point: for samples that the model was fitted on it is generous, and outlierTriage() has their own. Two groups in the data make limits that hold for neither.
- Also called: outlier, residual distance, score distance, leverage plot, hotelling, spe, figure, chart
- Needs: nothing
- Compare with: distances+DistancesPlot, HotellingT2, QResiduals, scores+ScoresPlot+addConfidenceEllipse
- Evidence: plots_patworks.json#outliers.map; plots_reference.json#outliers

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| calibration | Other samples whose spectra set the limit of Q, a dataset. For a PCA with new samples alone: the samples it was fitted on. Not for plsda() | | none | leave out |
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
- Model: pls, pcr
- Script name: plots.regressionInfluence
- Compare with: regressionInfluence, CooksDistance, OutlierTriagePlot, plotMCCVOutliers
- Evidence: plots_patworks.json#outliers.influence; plots_reference.json#outliers.refitted

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| components | How many, from the first on, are taken together; not for mlr() | components | none | leave out: all |
| method | "conditional" keeps the scores and the preprocessing; "refit" fits everything again without each sample, slower and closer to the truth | | "conditional" | "conditional" |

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

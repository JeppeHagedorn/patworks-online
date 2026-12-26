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
| maxLines | Most spectra drawn, evenly spread, with the mean ± 1 standard deviation of all. The file has every one | lines | 200 | 200 |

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
- Purpose: Draws the samples on two components of a PCA or a model, coloured by what you name, with the T² limit or an ellipse around each group.
- Use it when: You want to see how samples lie to each other in a model of your own: on two components of a PCA, PLS, PCR or PLS-DA, or new samples on those of a calibration. Colours that run from one side to the other mean that these components follow the response. Samples outside the dashed limit have their names beside them: look at their spectra. Give new samples as the dataset, and the limit stays that of the calibration.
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

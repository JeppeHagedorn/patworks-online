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

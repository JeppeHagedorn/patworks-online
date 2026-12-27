# Explaining a fitted model

## PredictionGateway

- Title: Which number is explained
- Stage: model
- Purpose: Fixes the one number that an explanation is about: a response, or the score of one class of a classifier.
- Use it when: The model is a classifier, which has a score for each class, or it predicts several responses, or you want to know what a class score means before you explain it: scoreDefinition says so. The gateway then goes in the place of the model. A function of yours, which gets a dataset and returns one number per spectrum, is explained in the same way: a sum of two models, or the output of a model of several blocks.
- Not when: The model has one response: give the model itself to permutationImportance or permutationShapley. No score is a calibrated probability; those of knn() are shares of a few votes and move in steps, so small effects do not show. With two classes and one component plsda() gives all samples beyond their class mean the same score, and an explanation finds nothing there: take two components. A model that ends in a transfer or a correction is explained with it, as are all its steps.
- Also called: explainability, explainable, class score, which output, target, interpret model, black box
- Needs: classes
- Compare with: permutationImportance, permutationShapley, PLSDA
- Evidence: explain_patworks.json#gateway[the score of a class, in the order of the model's classes]; check_explain.mjs[the score of a class against independent calculations] the class scores are those that independent calculations in Python give for the same models

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| classLabel | The class whose score is explained; every classifier needs it, unless its labels are explained | | none | the class you care about |
| response | Which response, for a model that predicts several: 0 is the first | | none | leave out |
| predictionType | "numeric" explains a number, "labels" the predicted class itself, which only permutationImportance takes | | "numeric" | leave out |

<!-- expect: score of .+: PLSDA .*not a probability -->
<!-- expect: least like .+ among its own samples: \S+ \(-?\d -->
```js
// What the score of one class is, and which samples of that class have the lowest.
const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(cal);
const classLabel = cal.classes[0];
const gateway = await pw.predictionGateway(fitted, { classLabel });
print(`score of ${classLabel}: ${gateway.scoreDefinition}`);
const { ids, values } = await gateway.predict(cal);
const own = ids.map((id, i) => [id, values[i]]).filter((_, i) => cal.classes[i] === classLabel).sort((a, b) => a[1] - b[1]);
print(`least like ${classLabel} among its own samples: ${own.slice(0, 3).map(([id, score]) => `${id} (${score.toPrecision(3)})`).join(", ")}`);
```

## permutationImportance

- Title: Which bands does the model need?
- Stage: model
- Purpose: Shuffles a band between the spectra and tells how much worse the fitted model then predicts.
- Use it when: You want to know what a fitted model rests on: the band you expect, or a region that only noise or another substance can explain. Any model will do, also one without coefficients. Shuffle bands and not single wavelengths: neighbours say the same, so one of them alone is hardly missed. Take samples with reference values that the model has not seen, as the example does.
- Not when: You look for the wavelengths of a new model: what this one needs, another band may replace. After SNV or MSC every band counts a little, because it takes part in the scaling of all others. Shuffled spectra are mixtures that nobody measured, and with few samples the numbers jump: a band whose value is less than twice its standard deviation may be nothing. A band that is important need not be the cause. Fill the gaps of spectra first (FittedImputer), also for models that do it.
- Also called: variable importance, feature importance, important wavelengths, which wavelengths matter, breiman, shuffle, explain model, interpret, explainability, black box
- Needs: response
- Model: crossValidate
- Compare with: permutationShapley, VIPSelector, PredictionGateway
- Evidence: explain_patworks.json#importance; explain_reference.json#importance
- Time: 9 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| variableGroups | The bands: a list with for each the places of its variables, counted from 0, or a range on the axis such as { start: 1200, end: 1300 }. No variable in two of them; they need not hold all. Left out, every variable is one by itself | | none | 10 to 20 bands |
| variableGroupNames | A name for each band; without them "group_1", "group_2" and so on | | none | the range of each band |
| numRepeats | Shuffles of each band; more of them give a steadier mean | | 10 | 10 |
| rowBlocks | Samples change places only within a block: one label per sample, the name of a column, or true for the batches. For samples that are alike only within a day or a batch | | none | leave out |
| scoring | What is compared: the name of a metric, or a function (reference, predicted, weights) => number. "auto" is "rmse", or "accuracy" for labels | | "auto" | leave out |
| direction | "minimize" when a low score is good, "maximize" when a high one is; "auto" knows it of a metric by name, and a function of yours needs it | | "auto" | leave out |
| weights | One number per sample: how much it counts in the score | | none | leave out |
| sampleWeights | The same, by its name in PATworks | | none | leave out |
| reference | The true values, one per sample, in place of those of the data; for the score of a class they must be given, and for the labels of OneClassSVM (1 inside, -1 outside) | | none | leave out |
| response | Which response, for a model that predicts several: 0 is the first | | none | leave out |
| classLabel | The class whose score is explained, of a classifier | | none | leave out |
| predictionType | "labels" explains the predicted classes of a classifier, scored by the share that is right | | "numeric" | "labels" for a classifier |
| maxEvaluations | Most predictions the run may ask for; one that needs more is refused before it starts | | 100000 | leave out |

<!-- expect: (?:error of .* as measured: \d+\.\d{3}|nothing to shuffle: .*) -->
<!-- expect: (?:needed most: \S+ to \S+ .*, error \+?-?\d+\.\d{3} ± \d+\.\d{3}|nothing to shuffle: .*) -->
```js
// The model is fitted on every second sample (or batch, where batches are kept whole); in the others each of 10 bands is shuffled. How much larger does the error get?
const batches = whole ? cal.groups : cal.ids;
const turn = [...new Set(batches)];
const [half, others] = [0, 1].map((k) => cal.take(cal.ids.map((_, i) => i).filter((i) => turn.indexOf(batches[i]) % 2 === k)));
const [model, before] = [template.steps.at(-1), template.steps.slice(0, -1)];
const fewer = Number.isInteger(model.components) && { components: Math.min(model.components, Math.max(1, half.rows - 2), cal.cols) }; // half the samples may be few
if (new Set(half.y).size < 2 || others.rows < 2) print("nothing to shuffle: one of the halves has a single sample or a single reference value");
else {
  const fitted = await pw.pipeline(...before, { ...model, ...fewer }).fit(half);
  const count = Math.min(10, cal.cols);
  const edge = (k) => Math.round((k * cal.cols) / count);
  const bands = Array.from({ length: count }, (_, k) => Array.from({ length: edge(k + 1) - edge(k) }, (_, j) => edge(k) + j));
  const { baselineScore, meanImportance, standardDeviation, groupRanges } = await pw.permutationImportance(fitted, others, { variableGroups: bands });
  print(`error of ${others.rows} spectra as measured: ${baselineScore.toFixed(3)}`);
  const rows = groupRanges.map(({ start, end }, k) => ({ band: `${+start.toFixed(1)} to ${+end.toFixed(1)}`, more: meanImportance[k], sd: standardDeviation[k] })).sort((a, b) => b.more - a.more);
  const said = ({ band, more, sd }) => `${band} ${cal.axisUnit}, error ${more < 0 ? "" : "+"}${more.toFixed(3)} ± ${sd.toFixed(3)}`;
  print(`needed most: ${said(rows[0])}`);
  print(`needed least: ${said(rows.at(-1))}`);
  table(rows.map(({ band, more, sd }) => ({ band, "larger error": +more.toFixed(3), "standard deviation": +sd.toFixed(3) })));
}
```

## permutationShapley

- Title: Why this prediction?
- Stage: model
- Purpose: Divides the difference between one prediction and the mean prediction of a background over the bands of the spectrum.
- Use it when: One sample has a prediction that surprises, or somebody asks where its value comes from. The parts of the bands add up to the whole difference. The answer is always "compared with what": as background take calibration samples, or those that this one should resemble.
- Not when: You ask what the model needs in general: permutationImportance answers that. The parts describe the model and are no causes: it predicts mixtures of two spectra that nobody measured, and bands that rise and fall together divide what one of them causes. After SNV or MSC a band also gets a share of what others do, through the scaling. The standard deviation is that of the orders in which the bands are replaced, not of the prediction. Fill the gaps of spectra first (FittedImputer), also for models that do it.
- Also called: shap, shapley values, explain prediction, why this value, contribution, local explanation, feature attribution, explainability, black box
- Needs: response
- Model: crossValidate
- Compare with: permutationImportance, modelContributions, PredictionGateway
- Evidence: explain_patworks.json#shapley; explain_reference.json#shapley; explain_reference.json#exact
- Time: 5 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| variableGroups | The bands: a list with for each the places of its variables, counted from 0, or a range on the axis such as { start: 1200, end: 1300 }. Together they hold every variable once; at most 32. Left out, every variable is one by itself | | none | 10 to 20 bands |
| variableGroupNames | A name for each band; without them "group_1", "group_2" and so on | | none | the range of each band |
| numPermutations | Orders in which the bands are replaced, 512 at most. More of them bring the parts nearer to the exact values | | 64 | 64 |
| response | Which response, for a model that predicts several: 0 is the first | | none | leave out |
| classLabel | The class whose score is explained; a classifier needs it | | none | leave out |
| maxEvaluations | Most predictions the run may ask for; one that needs more is refused before it starts | | 200000 | leave out |

<!-- expect: \S.*: predicted -?\d+\.\d{3}, the others -?\d+\.\d{3} on average -->
<!-- expect: largest part: \S+ to \S+ .*: [+-]\d+\.\d{3} -->
<!-- expect: all parts together: [+-]\d+\.\d{3}, the whole difference -->
```js
// Why does the model predict most for this sample? The difference from up to 40 others, divided over 10 bands.
const fitted = await template.fit(cal);
const predicted = Array.from((await fitted.predict(cal)).values);
const highest = predicted.indexOf(Math.max(...predicted)); // or the place of the sample you want to know about
const others = predicted.map((_, i) => i).filter((i) => i !== highest);
const background = cal.take(others.filter((_, i) => i % Math.ceil(others.length / 40) === 0));
const count = Math.min(10, cal.cols);
const edge = (k) => Math.round((k * cal.cols) / count);
const bands = Array.from({ length: count }, (_, k) => Array.from({ length: edge(k + 1) - edge(k) }, (_, j) => edge(k) + j));
const found = await pw.permutationShapley(fitted, cal.take([highest]), background, { variableGroups: bands });
const [parts, spread] = [found.values[0], found.standardDeviation[0]];
const signed = (v) => `${v < 0 ? "-" : "+"}${Math.abs(v).toFixed(3)}`;
print(`${cal.ids[highest]}: predicted ${found.prediction[0].toFixed(3)}, the others ${found.baseValue.toFixed(3)} on average`);
const rows = found.groupRanges.map(({ start, end }, k) => ({ band: `${+start.toFixed(1)} to ${+end.toFixed(1)}`, part: parts[k], error: spread[k] / Math.sqrt(found.numPermutations) })).sort((a, b) => Math.abs(b.part) - Math.abs(a.part));
print(`largest part: ${rows[0].band} ${cal.axisUnit}: ${signed(rows[0].part)}`);
print(`all parts together: ${signed(parts.reduce((sum, v) => sum + v, 0))}, the whole difference`);
table(rows.map(({ band, part, error }) => ({ band, part: +part.toFixed(3), "standard error": +error.toFixed(3) })));
```

## partialDependence

- Title: What one wavelength does to the prediction
- Stage: model
- Purpose: Gives one wavelength a series of values in every spectrum and shows how the prediction follows.
- Use it when: You want to see whether a model answers a variable with a straight line, a bend or a step, as kernelPls() or knnRegression() may. Every spectrum has a curve of its own; where these are not parallel, the answer depends on the rest of the spectrum. It suits a few channels best: a filter instrument, or chosen wavelengths.
- Not when: You ask which bands matter: permutationImportance and permutationShapley change whole bands. Neighbouring wavelengths rise and fall together, and a spectrum with one of them changed alone is one that nobody measures. A model of hundreds of wavelengths divides its answer over all of them, so the curve of one is often nearly flat, though the band counts. It shows how the model calculates and not what the sample does. Fill the gaps of spectra first (FittedImputer), also for models that do it.
- Also called: pdp, ice, partial dependence plot, individual conditional expectation, response curve, effect of a variable, what if, sensitivity, is my model linear, explainability, black box
- Needs: response
- Model: crossValidate
- Compare with: accumulatedLocalEffects, permutationImportance, permutationShapley
- Evidence: explain_patworks.json#dependence; explain_reference.json#dependence
- Time: 6 s

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| feature | The variable, by its place among the columns, counted from 0: cal.axis.indexOf(1400) is that of 1400 nm. Where the axis has no value of exactly 1400 that gives -1, which is refused, and cal.axis.findIndex((v) => Math.abs(v - 1400) < 2) is the first within 2 nm | | 0 | a wavelength you know |
| grid | The values it gets, each larger than the one before, at most 128. Left out, they are quantiles of what the spectra have there | units of the spectra | none | leave out |
| numGridPoints (only with grid: null) | How many quantiles, from the lowest value to the highest; equal ones count once | | 15 | leave out |
| variableGroups | Bands that belong together, as in permutationImportance: a variable of one of them is then refused | | none | leave out |
| response | Which response, for a model that predicts several: 0 is the first | | none | leave out |
| classLabel | The class whose score is explained; a classifier needs it | | none | leave out |
| maxEvaluations | Most predictions the run may ask for; one that needs more is refused before it starts | | 100000 | leave out |

<!-- expect: most of \d+ places?: \S+ .*, where the values go from \S+ to \S+ -->
<!-- expect: the mean prediction goes from -?\d+\.\d{3} to -?\d+\.\d{3}, (along a straight line|with a bend) -->
<!-- expect: between the spectra the change is -?\d+\.\d{3} to -?\d+\.\d{3} -->
```js
// At which of 10 wavelengths does the prediction move most, from the lowest to the highest value seen there? And how does it get there?
const fitted = await template.fit(cal);
const count = Math.min(10, cal.cols);
const places = Array.from({ length: count }, (_, k) => Math.floor(((k + 0.5) * cal.cols) / count));
const found = [];
for (const feature of places) {
  const { grid, partialDependence } = await pw.partialDependence(fitted, cal, { feature, numGridPoints: 2 });
  found.push({ feature, change: Math.abs(partialDependence.at(-1) - partialDependence[0]), from: grid[0], to: grid.at(-1) });
}
const { feature, from, to } = found.reduce((a, b) => (b.change > a.change ? b : a));
const { grid, ice, partialDependence, axisValue } = await pw.partialDependence(fitted, cal, { feature });
const [first, last] = [partialDependence[0], partialDependence.at(-1)];
print(`most of ${count} place${count > 1 ? "s" : ""}: ${+axisValue.toFixed(1)} ${cal.axisUnit}, where the values go from ${from.toPrecision(4)} to ${to.toPrecision(4)}`);
const line = Array.from(grid, (v) => first + ((last - first) * (v - from)) / (to - from || 1));
const bend = Math.max(...line.map((v, k) => Math.abs(partialDependence[k] - v)));
print(`the mean prediction goes from ${first.toFixed(3)} to ${last.toFixed(3)}, ${bend > 0.05 * Math.abs(last - first) ? "with a bend" : "along a straight line"}`);
const changes = ice.map((curve) => curve.at(-1) - curve[0]);
print(`between the spectra the change is ${Math.min(...changes).toFixed(3)} to ${Math.max(...changes).toFixed(3)}`);
table(Array.from(grid, (value, k) => ({ value: +value.toPrecision(4), "mean prediction": +partialDependence[k].toFixed(3), lowest: +Math.min(...ice.map((curve) => curve[k])).toFixed(3), highest: +Math.max(...ice.map((curve) => curve[k])).toFixed(3) })));
```

## accumulatedLocalEffects

- Title: What one wavelength does near the measured spectra
- Stage: model
- Purpose: Moves one wavelength of every spectrum only to the edges of its own bin, and adds the mean changes of the prediction up to a curve.
- Use it when: You want the curve of partialDependence without spectra that lie far from all measured ones: no value moves further than its bin. That matters where wavelengths rise and fall together and the model is no straight line. It asks for two predictions per spectrum, so every wavelength of a study can have its turn.
- Not when: You ask which bands matter: that is permutationImportance. Of a model of hundreds of wavelengths the curve of one is as flat here as in partialDependence. The curve is a mean: that the answer differs between spectra does not show. A bin of few spectra is uncertain, and nothing says how much; take fewer bins then. Levels on two sides of an empty bin cannot be compared. Fill the gaps of spectra first (FittedImputer), also for models that do it.
- Also called: ale, ale plot, accumulated effects, effect of a variable, local effect, response curve, correlated variables, sensitivity, is my model linear, explainability, black box
- Needs: response
- Model: crossValidate
- Compare with: partialDependence, permutationImportance, permutationShapley
- Evidence: explain_patworks.json#effects; explain_reference.json#effects

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| feature | The variable, by its place among the columns, counted from 0: cal.axis.indexOf(1400) is that of 1400 nm. Where the axis has no value of exactly 1400 that gives -1, which is refused, and cal.axis.findIndex((v) => Math.abs(v - 1400) < 2) is the first within 2 nm | | 0 | a wavelength you know |
| edges | The edges of the bins, each larger than the one before, at most 129, with every value of the spectra between them. Left out, they are quantiles, so that every bin has about as many spectra | units of the spectra | none | leave out |
| numBins (only with edges: null) | How many bins; equal quantiles are one edge, so there can be fewer | | 10 | 5 with fewer than 50 spectra |
| variableGroups | Bands that belong together, as in permutationImportance: a variable of one of them is then refused | | none | leave out |
| response | Which response, for a model that predicts several: 0 is the first | | none | leave out |
| classLabel | The class whose score is explained; a classifier needs it | | none | leave out |
| maxEvaluations | Most predictions the run may ask for; one that needs more is refused before it starts | | 100000 | leave out |

<!-- expect: most of \d+ places?: \S+ .*, in \d+ bins? of \d+( to \d+)? spectra(, and \d+ empty)? -->
<!-- expect: the effect goes from -?\d+\.\d{3} to -?\d+\.\d{3}, with mean 0 over the spectra( of each run of bins)? -->
```js
// At which of 10 wavelengths do the changes from bin to bin add up to most? And what is the curve there?
const fitted = await template.fit(cal);
const count = Math.min(10, cal.cols);
const found = [];
for (let k = 0; k < count; k++) {
  const effect = await pw.accumulatedLocalEffects(fitted, cal, { feature: Math.floor(((k + 0.5) * cal.cols) / count), numBins: 5 });
  found.push({ ...effect, sum: effect.localDifferences.reduce((sum, change) => sum + (Math.abs(change) || 0), 0) });
}
const { axisValue, edges, binCounts, localDifferences, effects, segment, hasGaps } = found.reduce((a, b) => (b.sum > a.sum ? b : a));
const filled = Array.from(binCounts).filter((n) => n > 0);
const [least, most] = [Math.min(...filled), Math.max(...filled)];
print(`most of ${count} place${count > 1 ? "s" : ""}: ${+axisValue.toFixed(1)} ${cal.axisUnit}, in ${filled.length} bin${filled.length > 1 ? "s" : ""} of ${least < most ? `${least} to ` : ""}${most} spectra${hasGaps ? `, and ${binCounts.length - filled.length} empty` : ""}`);
const known = effects.filter(Number.isFinite);
print(`the effect goes from ${Math.min(...known).toFixed(3)} to ${Math.max(...known).toFixed(3)}, with mean 0 over the spectra${hasGaps ? " of each run of bins" : ""}`);
table(Array.from(binCounts, (spectra, k) => ({ from: +edges[k].toPrecision(4), to: +edges.at(k + 1 - edges.length).toPrecision(4), spectra, change: spectra ? +localDifferences[k].toFixed(3) : "", effect: spectra ? +effects[k].toFixed(3) : "", run: segment[k] || "" })));
```

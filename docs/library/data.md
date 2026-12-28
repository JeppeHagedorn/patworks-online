# Data, files and export

## Curation

- Title: Leave out samples and ranges
- Stage: data
- Purpose: Excludes a sample or a wavelength range with a reason, and keeps the log.
- Use it when: You know that a spectrum is wrong: a bubble, an empty cell, two samples exchanged. Or a range carries nothing: too little light, or noise at the ends of the detector. Write the reason; it goes into the log, the saved analysis and the script.
- Not when: The only reason is that the sample fits badly. Then the error gets smaller and new samples are predicted no better: a sample left out is not counted in RMSECV. First look for what went wrong with it. If you find nothing, keep it, or report the error with it and without it. Ranges that you choose by trying which gives the lowest error belong inside the validation: use RangeSelector or nestedValidate.
- Also called: exclude, remove, delete, outlier, sample, mask, wavelength, log, reason, audit, plan, remove outliers, bad samples, bad spectra, leave out
- Needs: nothing
- On the page: selection-text
- Compare with: RangeSelector, latentDiagnostics, StudentizedResiduals
- Evidence: samples_patworks.json#curation; check_samples.mjs[A plan of what to leave out: pw.curation()] the script it writes leaves out the same

## SpectralData

- Title: Dataset
- Stage: data
- Purpose: Holds spectra, axis, one or several responses, ids, roles, batches, classes and any other column about the samples, and cuts, joins, sorts and averages them together.
- Use it when: In a script you need part of a study, or more about its samples: one range, one instrument, from cold to warm, or repeat scans averaged. Reference values, batches, classes and other columns stay with their spectra. With several responses, Y and responseNames hold them; pls(), kernelPls(), robustPls() and locallyWeightedPls() fit them together, also behind osc() or covSelSelector(); pcr(), mlr(), lssvm(), svr(), gaussianProcess() and knnRegression() each alone, other models take response("Fat"). whereReferences("Fat") keeps the samples that have a value; average() takes the mean of those there are.
- Not when: You average rows that are not scans of one sample: average() goes by the name alone. Take out bad scans and cosmic rays before you average. Averaging makes noise smaller, not a difference between days or fillings. Scans you do not average must stay together in the cross-validation: withGroups("SampleID") for the data and { method: "groups" } for the folds. Words such as low and high have no order, so sortBy() refuses them. window() may take one channel outside its limits at each end.
- Also called: spectraldata, container, resample, table, rows, subset, window, select, ids, column, metadata, temperature, operator, time, join, sort, order, average, replicates, withSamples, withGroups, where, average scans, several responses, multiple responses, multiresponse, missing reference values, whereReferences, hasReference
- Needs: nothing
- Script name: Dataset
- Compare with: stack, readTable, removeCosmicRays, makeSplits
- Evidence: samples_patworks.json#average; samples_patworks.json#join; samples_reference.json#average; samples_reference.json#order; check_responses.mjs[A dataset with several responses] what PATworks' tests give and refuse; check_responses.mjs[Its rows averaged, stacked and written] its replicates with gaps

<!-- expect: \d+ scans of \d+ samples, averaged to \d+ spectra; noise \d\.\d\d % of the range of the data before, \d\.\d\d % after -->
```js
// Three scans of every sample, made from its spectrum with noise, with a temperature that is made up as well.
const [low, high] = cal.X.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
const noise = (n) => { const v = 43758.5453 * Math.sin(n); return 0.02 * (high - low) * (v - Math.floor(v) - 0.5); };
const scan = (k) => new pw.Dataset({ ...cal, ids: cal.ids.map((id) => `${id} scan ${k}`), X: cal.X.map((v, i) => v + noise(3 * i + k)) });
const scans = pw.datasets.stack([scan(1), scan(2), scan(3)]).withSamples([
  { name: "SampleID", values: [1, 2, 3].flatMap(() => cal.ids) },
  { name: "Temperature", values: [1, 2, 3].flatMap(() => cal.ids.map((_, i) => 20 + (7 * i) % 11)), unit: "C" },
]);
const good = scans.take([...scans.ids.keys()].slice(1)).sortBy("Temperature"); // without the first scan, from cold to warm
const mean = good.average({ by: "SampleID" });
const column = (rows, name) => Array.from(rows.column(name).values);
const error = (rows) => { // the noise left, as a share of the range of the data
  const from = column(rows, "SampleID").map((id) => cal.ids.indexOf(id) * cal.cols);
  return (100 * Math.sqrt(rows.X.reduce((sum, v, i) => sum + (v - cal.X[from[Math.floor(i / cal.cols)] + i % cal.cols]) ** 2, 0) / rows.X.length) / (high - low)).toFixed(2);
};
print(`${good.rows} scans of ${good.withGroups("SampleID").groupNames().length} samples, averaged to ${mean.rows} spectra; noise ${error(good)} % of the range of the data before, ${error(mean)} % after`);
table(mean.ids.map((id, i) => ({ id, temperature: column(mean, "Temperature")[i], scans: column(mean, "NumReplicates")[i] })).filter(({ id, scans }, i) => i < 3 || scans < 3));
```

## load+loadStudy

- Title: Built-in studies (beer, iris)
- Stage: data
- Purpose: Opens an example study: beer (near-infrared, 40 calibration and 20 test samples) or iris (150 flowers).
- Use it when: You want to try a method before you have data of your own, or show a colleague a result you can both repeat. Beer: 60 near-infrared spectra from 400 to 2250 nm, with the original extract in % Plato. Iris: four measures of 150 flowers of three species, for classifiers; in a script, datasets.load("iris"). Coffee and a fermentation have their own entries. datasets.load("tablets") says why others are not here and where to find them; some open from your own file. Each has warnings in .source.notes. datasets.loadStudy gives plain arrays.
- Not when: You want to know what suits your own data. Beer is 60 samples from one instrument, without batches or repeat scans, and the test beers lie inside the range of the calibration: errors are lower than you should expect in a process. Above 1358 nm the mean absorbance is over 3, so hardly any light is left there; that is almost half of the points. Iris is no spectrum: do not smooth it or take derivatives. Its flowers stand species by species: no contiguous folds.
- Also called: example, demo, data, sample, dataset, nir, public data, iris, flowers, corn, tablets, barley, straw, glucose, dorrit, fermentation, tensor, eem, fluorescence
- Needs: nothing
- On the page: study-beer
- Script name: datasets.load
- Compare with: loadCoffee, loadFermentationTrain, loadFermentationTest, fromCSV, readTable, readMAT
- Evidence: beer_reference.json#cases

## loadCoffee

- Title: Coffee from three countries (chemotools)
- Stage: data
- Purpose: Opens an example study with classes: 60 infrared spectra of brewed coffee, 20 of each of three coffees, from Ethiopia, Brazil and Vietnam.
- Use it when: You want to try a classifier or PCA on spectra with classes, or to show how easily a class can mean something else. Take SNV, then a first derivative, as the tutorial of chemotools does. The study is 1 MB and needs a network: the page fetches it when a script asks for it, and the offline copy does not have it. The notes in .source say what to beware of.
- Not when: You want to know whether spectra tell where a coffee comes from. There is one coffee from each country; the Ethiopian and the Brazilian were brewed as espresso, the Vietnamese in a moka pot. A model may tell the coffee, the brewing or the order of measuring: the 20 spectra of each stand together in the file. No cross-validation of these rows can show that. The axis is the place in the spectrum, 0 to 1840: the files give no wavenumbers.
- Also called: example, demo, public data, coffee, origin, authenticity, food, espresso, infrared, mid infrared, ftir, atr, chemotools, classes, classification example
- Needs: nothing
- Compare with: load+loadStudy, loadFermentationTrain, PLSDA, PCA
- Evidence: check_example_studies.mjs[each as NumPy reads it] every value as NumPy reads it in the files of chemotools

<!-- expect: Ethiopia, rows 1 to 20 of the file: score 1 from -?\d\.\d+ to -?\d\.\d+ -->
<!-- expect: Vietnam, rows 41 to 60 of the file: score 1 from -?\d\.\d+ to -?\d\.\d+ -->
```js
// Do the three coffees stand apart in the first component?
const coffee = await pw.datasets.loadCoffee();
const chain = await pw.fitSteps([pw.snv(), pw.savgol({ window: 21, polyOrder: 1, derivative: 1 }), pw.pca({ numComponents: 2 })], coffee);
const scores = await chain.transform(coffee);
const [first, second] = [0, 1].map((k) => coffee.ids.map((_, i) => scores.X[2 * i + k]));
plot.scatter({ x: first, y: second, labels: coffee.classes, xLabel: "score 1", yLabel: "score 2", title: "60 spectra of three coffees" });
for (const country of new Set(coffee.classes)) {
  const [from, to] = [coffee.classes.indexOf(country), coffee.classes.lastIndexOf(country)];
  const own = first.slice(from, to + 1);
  print(`${country}, rows ${from + 1} to ${to + 1} of the file: score 1 from ${Math.min(...own).toFixed(3)} to ${Math.max(...own).toFixed(3)}`);
}
print("They may differ by country, by brewing or by the order of measuring: with one coffee from each country these data cannot tell.");
```

## loadFermentationTrain

- Title: Fermentation calibration (chemotools)
- Stage: data
- Purpose: Opens an example study: 21 infrared spectra with glucose in g/L, made to calibrate for a yeast fermentation.
- Use it when: You want to practise what the calibration for a process asks of you: which range, which preprocessing, how many components. Take data.window(950, 1500), then a first derivative and PLS, as the tutorial of chemotools does. The notes in .source say where the study comes from and what to beware of.
- Not when: You want to know how good such a model is in a process. chemotools calls these spectra synthetic, and also spiked: measured on samples made for the calibration, it seems, and not taken during a run, so their error is not that of one. Do not use the whole range. Between 600 and 800 cm-1 its values fall to -147, and from 1799 cm-1 on they are all 0. With 21 spectra the error itself is uncertain.
- Also called: example, demo, public data, fermentation, bioprocess, yeast, glucose, infrared, mid infrared, ir, ftir, atr, chemotools, wavenumber range
- Needs: nothing
- Compare with: loadFermentationTest, load+loadStudy, loadCoffee, fromCSV
- Evidence: check_example_studies.mjs[each as NumPy reads it] every value as NumPy reads it in the files of chemotools

<!-- expect: all wavenumbers, 1047 channels: error of 7 mixtures \d+\.\d g/L -->
<!-- expect: 950 to 1500 cm-1, 410 channels: error of 7 mixtures \d\.\d g/L -->
```js
// Every third mixture is predicted from the others: with all wavenumbers, and with the range in which sugars absorb.
const mixtures = await pw.datasets.loadFermentationTrain();
const model = pw.pipeline(pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.pls({ components: 3 }));
const third = (rows, is) => rows.take(rows.ids.map((_, i) => i).filter((i) => (i % 3 === 2) === is));
for (const [range, rows] of [["all wavenumbers", mixtures], ["950 to 1500 cm-1", mixtures.window(950, 1500)]]) {
  const judged = third(rows, true);
  const { rmse } = await pw.evaluate(judged, await (await model.fit(third(rows, false))).predict(judged));
  print(`${range}, ${rows.cols} channels: error of ${judged.rows} mixtures ${rmse.toFixed(1)} ${rows.responseUnit}`);
}
print("They were made for the calibration: how far the model is off in a real fermentation they cannot tell; loadFermentationTest() has one.");
```

## loadFermentationTest

- Title: Fermentation run with HPLC results (chemotools)
- Stage: data
- Purpose: Opens an example study: 1629 infrared spectra taken during one yeast fermentation of 34 hours, and a table of 34 analyses by HPLC, at times of their own.
- Use it when: You want to see what a calibration does in a process, spectrum after spectrum, or to try monitoring on a real run. Fit a model to loadFermentationTrain, predict spectra, and set the result beside hplc.columns.glucose by time. The study is 6.3 MB and needs a network: the page fetches it when a script asks for it, and the offline copy does not have it. The notes in spectra.source say what to beware of.
- Not when: You need a reference value for each spectrum. The files do not say when a spectrum was taken; chemotools gives 1.25 minutes from one to the next, and in one place 1.5, and the error hangs on it. The last three spectra are empty, with every value 1: leave them out. The glucose ends at exactly 4 g/L, as if 4 had been added to it. Outside 950 to 1500 cm-1 the values are wild. And it is one run: how the next one goes it cannot tell.
- Also called: example, demo, public data, fermentation, bioprocess, yeast, ethanol, glucose, xylose, hplc, online, real time, time series, process monitoring, infrared, mid infrared, ir, ftir, atr, chemotools
- Needs: nothing
- Compare with: loadFermentationTrain, load+loadStudy, replayReferenceRun, kalmanModel
- Evidence: check_example_studies.mjs[each as NumPy reads it] every value as NumPy reads it in the files of chemotools

<!-- expect: 7 mixtures, predicted from the others: error 1\.4 g/L -->
<!-- expect: the fermentation, a spectrum every 1\.25 minutes: error 5\.7 g/L at 34 HPLC samples -->
<!-- expect: the fermentation, a spectrum every 1\.5 minutes: error 10\.9 g/L at 34 HPLC samples -->
<!-- expect: At the start the model says 65\.5 g/L, and HPLC 44\.4 -->
```js
// Glucose during a real fermentation, from a model of mixtures that were made for it, beside the results of the laboratory.
const { spectra, hplc } = await pw.datasets.loadFermentationTest();
const mixtures = (await pw.datasets.loadFermentationTrain()).window(950, 1500);
const only = (set, keep) => set.take(set.ids.map((_, i) => i).filter(keep));
const model = pw.pipeline(pw.step("LinearBaseline"), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.pls({ components: 6 }));
const judged = only(mixtures, (i) => i % 3 === 2);
const { rmse } = await pw.evaluate(judged, await (await model.fit(only(mixtures, (i) => i % 3 !== 2))).predict(judged));
print(`7 mixtures, predicted from the others: error ${rmse.toFixed(1)} g/L`);
const run = only(spectra, (i) => i < 1626).window(950, 1500); // the last three are empty
const { values } = await (await model.fit(mixtures)).predict(run);
const { time, glucose } = hplc.columns; // hours, g/L
const at = (minutes) => Array.from(time, (hour) => values[Math.min(Math.round((60 * hour) / minutes), run.rows - 1)]);
for (const minutes of [1.25, 1.5]) { // from one spectrum to the next: chemotools gives both, the files neither
  const off = at(minutes).map((v, k) => v - glucose[k]);
  print(`the fermentation, a spectrum every ${minutes} minutes: error ${Math.sqrt(off.reduce((sum, v) => sum + v * v, 0) / off.length).toFixed(1)} g/L at ${off.length} HPLC samples`);
}
print(`At the start the model says ${values[0].toFixed(1)} g/L, and HPLC ${glucose[0].toFixed(1)}: an error among mixtures is not the error in the process.`);
plot.line({ x: Array.from(time), ys: [at(1.25), at(1.5), Array.from(glucose)], names: ["model, 1.25 minutes", "model, 1.5 minutes", "HPLC"], xLabel: "hour", yLabel: "glucose, g/L", title: "One fermentation" });
```

## loadBjerringGranules

- Title: Granules at two humidities (Bjerring)
- Stage: data
- Purpose: Opens an open near-infrared study of 216 vials of granules, each measured before and after it stood at a controlled humidity, from its four files.
- Use it when: You want to see what moisture does to a real calibration, and what helps: preprocessing, transfer, or both states in one model (.source.notes has the line that stacks them; keep the two rows of a vial in one fold). Get Granules.zip from ucphchemometrics.com/granulesnir, unpack it (tap it on an iPad), attach the four .mat files under their own names, and call datasets.loadBjerringGranules(files). It gives two studies, ambient and controlled, with the same vials in one order; each spectrum is the mean of three scans, the response is in % w/w.
- Not when: You want to know how a calibration does on granules of a new make. There are 18 makes with 12 vials each, and the test vials given with the study are of the same makes as those for calibration. Validate with whole makes left out; .source.notes has the line that makes them the groups. The humidities are those of the controlled state, also in the ambient one. The files are not on this page, because no licence comes with them.
- Also called: example, demo, granules, granulate, moisture, humidity, api, tablets, paired, desiccator, public data
- Needs: files
- On the page: script-files-input
- Compare with: load+loadStudy, readMAT, SpectralData
- Evidence: check_example_studies.mjs[reorderedMoistureViewsJoinByVial] the numbers of PATworks' own test

## subtractReference

- Title: Reference arithmetic
- Stage: data
- Purpose: Subtracts a dark or background spectrum, divides by a white, or scales every spectrum by a factor of its own.
- Use it when: The spectra are raw counts. Subtract the dark spectrum from the sample and from the white with subtractReference(), divide the one by the other with divideByReference(), then take -log10 for absorbance. scaleByFactor() corrects a known dilution or path length, addOffset() a known offset.
- Not when: The file already holds absorbance or reflectance: the instrument has done this. The dark or the white was taken with another integration time or on another day. Subtracting one solvent spectrum from all absorbance spectra does not change a PLS model, unless SNV, MSC or another step that works spectrum by spectrum with a size of its own comes after it. For a background that differs from sample to sample use EMSC or a baseline.
- Also called: dark, white, background, blank, ratio, reflectance, dilution
- Needs: external spectra
- Compare with: IntensityConverter, MetadataFunctionTransformer, EMSC
- Evidence: transfer_patworks.json#helpers

<!-- expect: dark forgotten, a white for each sample: absorbance off by up to 0\.[1-9]\d+, after SNV 0\.\d+ -->
<!-- expect: dark subtracted, a white for each sample: absorbance off by up to 0\.000, after SNV 0\.000 -->
```js
// Raw counts, made from the spectra as if these were absorbances from 0 to 1.5: a detector that counts in the dark too, and a lamp that fades evenly, by 20 % from the first sample to the last.
const [low, high] = cal.X.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
const truth = new pw.Dataset({ ...cal, X: cal.X.map((v) => (1.5 * (v - low)) / (high - low)) });
const p = cal.cols;
const dark = Array.from({ length: p }, () => 40);
const lamp = Array.from({ length: p }, (_, j) => 1000 + (500 * j) / p);
const lit = cal.ids.map((_, i) => 1 - (0.2 * i) / (cal.rows - 1)); // what is left of the lamp at each sample
const perSample = (value) => lit.map((share) => lamp.map((v, j) => value(share * v, j))); // a row for each sample, a column for each channel
const raw = new pw.Dataset({ ...cal, X: truth.X.map((a, i) => dark[i % p] + lit[Math.floor(i / p)] * lamp[i % p] * 10 ** -a) });
const white = perSample((v, j) => v + dark[j]);
const net = perSample((v) => v); // the same whites after their dark is subtracted
const light = pw.subtractReference(raw, dark);
const show = (name, ratio) => {
  const got = new pw.Dataset({ ...cal, X: ratio.X.map((v) => -Math.log10(v)) });
  const off = ([a, b]) => a.X.reduce((most, v, i) => Math.max(most, Math.abs(v - b.X[i])), 0).toFixed(3);
  print(`${name}: absorbance off by up to ${off([got, truth])}, after SNV ${off([got, truth].map((rows) => pw.preprocess(rows, [pw.snv()])))}`);
};
show("dark forgotten, a white for each sample", pw.divideByReference(raw, white));
show("dark subtracted, only the first white", pw.divideByReference(light, net[0]));
show("dark subtracted, a white for each sample", pw.divideByReference(light, net));
```

## XAxisInterpolator

- Title: Put spectra on another axis
- Stage: data
- Purpose: Reads spectra off at the wavelengths or wavenumbers of another data set, by interpolation.
- Use it when: Two instruments, or two settings of one, store other wavelengths, and a model or a data set needs one axis for all. Read the new spectra off at the points of the calibration. Or let the pipeline do it: with interpolateAxisStep({ commonXAxis }) as its first step it takes spectra of either. In a script data.resample(other) is the short way: on the axis of another dataset, straight between two points, and refused outside.
- Not when: The new spectra do not cover the whole range of the model: nothing is extrapolated, and points outside become gaps. Then fit the model again on the range that both have. It moves no band and makes none sharper or broader: when the two instruments place a band differently use SpectralRegistration, and for the other differences a transfer such as PiecewiseDirectStandardization. Beside sharp Raman bands and steps "cubic" can swing over; take "pchip".
- Also called: interpolate, resample, wavelengths, wavenumber, grid, nm, cm-1
- Needs: nothing
- On the page: transfer-interpolate
- Script name: interpolateAxis
- Compare with: SpectralRegistration, PiecewiseDirectStandardization, FeatureSchema, SpectralData
- Evidence: transfer_patworks.json#interpolation; transfer_reference.json#interpolation

## readJCAMP

- Title: Read JCAMP-DX
- Stage: data
- Purpose: Reads .jdx and .dx files.
- Use it when: The instrument or its software can export JCAMP-DX. It is text, and most programs can write it, so it is also the way out when another format is refused. Open all files at once, together with one table of reference values.
- Not when: The files hold lists of peaks instead of whole spectra; export the spectra. All files must have the same axis, point for point, and hold the same quantity: absorbance and transmittance are taken as they are and never converted. The id of a spectrum is its title, or its file name when titles are missing or repeat; the table must use that one.
- Also called: import, open, file, jdx, dx, jcamp
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromJCAMP
- Compare with: readSPC, importSpectra, withReferences
- Evidence: check_io.mjs[x ${d.cols}, every value)] files that another program wrote from the description of the format come back value for value

## readSPC

- Title: Read SPC
- Stage: data
- Purpose: Reads Thermo Galactic .spc files.
- Use it when: The software saves .spc files, one spectrum or a whole series in each. Open them together with one table of reference values.
- Not when: The file is of the old SPC format, or of the rare kind with its bytes in reverse: both are refused. Save it again as new SPC or as JCAMP-DX. Spectra of a series get the name of the file with #1, #2 and so on, and the table needs a row for each. Scans of one sample need one batch name in that table, else the cross-validation tests on a sample it has seen.
- Also called: import, open, file, grams, thermo, galactic
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromSPC
- Compare with: readJCAMP, importSpectra, withReferences
- Evidence: check_io.mjs[x ${d.cols}, every value)] files that another program wrote from the description of the format come back value for value; check_xlsx.mjs[sortByTime: SPC spectra in acquisition order] importSpectra can put a series in the order of time

## readMAT

- Title: Read a MATLAB file
- Stage: data
- Purpose: Reads the variables of a .mat file: numbers, texts, cells and structs, by name.
- Use it when: The spectra are in a .mat file of MATLAB or Octave. Attach it to the script cell. The result has every variable by name: the numbers of a matrix are in .data, row after row, and its size is in .shape; the ids of samples are a plain list if they are rows of letters, in .cells if they are a cell, and in .data if they are strings. Look at that first, then say which matrix holds the spectra, which the wavelengths and which the reference values.
- Not when: The file is of version 7.3, which MATLAB needs above 2 GB and some people have as their default: save it again with "-v7". Tables, dates and categories of MATLAB are not read; they come as { unsupported: "table" }, and the rest of the file opens. In MATLAB, table2array(T) and string(c) turn them into what is read. Nothing tells spectra in columns from spectra in rows: with as many samples as wavelengths, draw one before you go on.
- Also called: import, open, file, mat, matlab, matlab file, octave, scipy, workspace, eigenvector, pls toolbox, dataset object, struct
- Needs: files
- Compare with: load+loadStudy, readTable, SpectralData, withReferences
- Evidence: check_mat.mjs[1. Every value, against SciPy] files with every kind of value, read as other programs read them; check_mat.mjs[2. PATworks' objects of class dataset] the numbers of PATworks' own test

<!-- expect: X is \d+ x \d+, axis is 1 x \d+; every value as it was: yes -->
```js
// A small MAT file with the spectra, made here, and read again. For a file of your own, attach it and begin at readMAT, with its bytes in place of made.
const join = async (...parts) => new Uint8Array(await new Blob(parts).arrayBuffer());
const text = (letters) => new TextEncoder().encode(letters);
const part = (type, values) => join(new Uint32Array([type, values.byteLength]), values, new Uint8Array(-values.byteLength & 7));
const matrix = async (name, rows, cols, at) => part(14, await join(
  await part(6, new Uint32Array([6, 0])), await part(5, new Int32Array([rows, cols])), await part(1, text(name)),
  await part(9, Float64Array.from({ length: rows * cols }, (_, k) => at(k % rows, Math.floor(k / rows)))))); // MATLAB keeps columns together
const made = await join(text("MATLAB 5.0 MAT-file".padEnd(124)), new Uint8Array([0, 1, 73, 77]),
  await matrix("X", cal.rows, cal.cols, (i, j) => cal.X[i * cal.cols + j]), await matrix("axis", 1, cal.cols, (i, j) => cal.axis[j]));

const { X, axis } = await pw.datasets.readMAT(made);
print(`X is ${X.shape.join(" x ")}, axis is ${axis.shape.join(" x ")}; every value as it was: ${X.data.every((v, i) => Object.is(v, cal.X[i])) ? "yes" : "no"}`);
const [rows] = X.shape;
const spectra = new pw.Dataset({ ...cal, X: X.data, axis: axis.data, ids: Array.from({ length: rows }, (_, i) => `row ${i + 1}`), samples: null });
print(`A dataset of ${spectra.rows} spectra from ${spectra.axis[0]} to ${spectra.axis[spectra.cols - 1]} ${spectra.axisUnit}`);
```

## FeatureSchema

- Title: Check the axis of new spectra
- Stage: data
- Purpose: Refuses new spectra whose channels are not those of the calibration, or puts them back in order.
- Use it when: New spectra come in from files and a model must not be used on the wrong channels. A fitted model already refuses an axis with other values. This also looks at the unit, forgives values that were rounded in the file, and puts channels that arrive in another order back in place.
- Not when: The axis really differs, by a shift or another step. A tolerance does not move the spectra: it gives them the wavelengths of the calibration as they are. Use interpolateAxis for another step. An instrument that has drifted still writes the same axis, and this finds nothing: measure a standard, and look at the Q residuals.
- Also called: wavelength, order, mismatch, axis, guard, unit, tolerance
- Needs: nothing
- Compare with: XAxisInterpolator, SpectralRegistration, QResiduals
- Evidence: augment_patworks.json#featureSchema

| Option | What it does | Unit | Start with |
| --- | --- | --- | --- |
| alignment | "strict" refuses channels in another order; "reorder" puts them back in the order of the calibration | | "strict"; "reorder" when a file runs from high to low and the calibration from low to high |
| axisTolerance | How far a wavelength may lie from that of the calibration. It must stay below half the distance between two channels | axis units | 0; for rounded values one unit of the last digit that the file writes, such as 0.01 for 1100.25 |

<!-- expect: axis off by 0\.01 step, as by rounding: as it is refused; tolerance 0\.05 step passes, spectra off by 0\.0 %; .*reorder refused -->
<!-- expect: another instrument, off by 0\.4 step: as it is refused; tolerance 0\.05 step refused; tolerance 0\.45 step passes, spectra off by \d+\.\d %; reorder refused -->
<!-- expect: channels in reverse: .*reorder passes, spectra off by 0\.0 % -->
```js
// The calibration spectra come in as if they were new, with an axis that is not quite the same. What passes, and is it right?
const p = cal.cols;
const gap = cal.axis.reduce((least, v, j) => (j ? Math.min(least, Math.abs(v - cal.axis[j - 1])) : least), Infinity); // the smallest distance between two channels
const range = cal.X.reduce((most, v) => Math.max(most, v), -Infinity) - cal.X.reduce((least, v) => Math.min(least, v), Infinity);
const moved = (steps) => cal.axis.map((v) => v + steps * gap);
const come = {
  "axis off by 0.01 step, as by rounding": { axis: moved(0.01) },
  "another instrument, off by 0.4 step": { axis: moved(0.4), X: pw.interpolateAxis(cal, { commonXAxis: moved(0.4), left: null, right: null }).X },
  "channels in reverse": { axis: cal.axis.slice().reverse(), X: cal.X.map((_, i) => cal.X[i - (i % p) + (p - 1 - (i % p))]) },
};
const settings = { "as it is": {}, "tolerance 0.05 step": { axisTolerance: 0.05 * gap }, "tolerance 0.45 step": { axisTolerance: 0.45 * gap }, reorder: { alignment: "reorder" } };
for (const [what, fields] of Object.entries(come)) {
  const said = [];
  for (const [name, options] of Object.entries(settings)) {
    const schema = await pw.featureSchema(options).fit(cal);
    const got = await schema.transform(new pw.Dataset({ ...cal, ...fields })).catch((error) => { if (error.code !== "AXIS_MISMATCH") throw error; });
    said.push(got ? `${name} passes, spectra off by ${((100 * got.X.reduce((most, v, i) => Math.max(most, Math.abs(v - cal.X[i])), 0)) / range).toFixed(1)} %` : `${name} refused`);
  }
  print(`${what}: ${said.join("; ")}`);
}
print("off by: the largest error, in % of the range of the data");
```

## importSpectra

- Title: Read any supported file
- Stage: data
- Purpose: Chooses the reader from the name of the file.
- Use it when: A script reads files of several kinds, one at a time: the ending of the name chooses the reader. In the page, Open spectra does the same for JCAMP-DX, SPC, OPUS and MRSpectra files, all at once and with their table of reference values.
- Not when: You need reference values: it brings none, so add them with withReferences. In an instrument file, channels with a gap in one spectrum are dropped, so two files can end up with different axes; missingVariables: "error" refuses them instead. A table needs a column beside the spectra, such as SampleID: with nothing but numbers in the first row, these are read as a spectrum and the axis becomes 1, 2, 3.
- Also called: import, open, file, any, format, automatic
- Needs: files
- On the page: spectra-open
- Compare with: readJCAMP, readSPC, readOPUS, readTable, stack
- Evidence: check_xlsx.mjs[importSpectra: each format to its reader] each file goes to its reader unchanged

## exportModel

- Title: Model as a Python file
- Stage: predict
- Purpose: Writes a fitted model as a small Python program with its limits.
- Use it when: The model must predict on a computer without this page. For a colleague who should be able to check it there, use exportBundle(model, spectra), which adds test spectra with their answers and a program that compares.
- Not when: Others may not see the numbers of the model: they show the mean of your calibration spectra and how these vary. Nor for steps it cannot write, such as beads(); it says which one. A pls(), pcr(), mlr(), lssvm() or svr() of several substances gives a list of numbers, in the order of report.responseNames: the names are not in the file. A fitted pca() or fitSteps() gives transform(): the scores, or the spectrum after the steps. Of the classifiers only svmda() can be written: classify() gives the class, decision() its numbers.
- Also called: export, deploy, python, hand over, numpy, code, deployment, code generation
- Needs: response
- Model: pls, pcr
- Evidence: export_patworks.json#limits; export_reference.json#cases.LimitsBeerPCR

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| calibration | The samples the model was fitted on, unchanged and in the same order. Adds assess(), which returns T², Q and leverage with their limits and says when a spectrum lies beyond one | | none | cal |
| limitMethod | Where the T² and Q limits come from. "parametric": the limits this page applies to new spectra, so that both flag the same ones. "percentile": the distances of the calibration samples themselves | | "parametric" | "parametric"; "percentile" for a PCR without intercept |
| confidence | Share of spectra like the calibration samples that should stay below each limit | | 0.95 | 0.95 |
| alignment | What the program asks about the wavelengths of a spectrum. "positional": nothing, it takes the numbers in the order of your calibration. "strict": they must come with the spectrum and be those of your calibration, else it is refused. "reorder": the same, but in any order | | "positional" | "strict", unless the other program cannot send wavelengths |
| axisTolerance (only with alignment: "strict") | How far a wavelength may lie from that of the calibration. It works in the same way with alignment: "reorder"; "positional" does not look at the wavelengths | axis units | 0 | 0; more only if the instrument writes rounded wavelengths |
| filename | Name of the file, which is also the name to import in Python | | "Calibration.py" | a name of your own, such as "beer_model.py" |
| language | The language of the program; Python is the only one | | "python" | leave out |
| allowTrainingData | Accepts a program that holds single calibration spectra. An lssvm(), svr() or svmda() needs it, unless its kernel is "linear": it compares each new spectrum with yours | | false | false; true only if everyone who gets the file may see your spectra |
| allowNonconvergedEM | Writes a model whose gaps were filled by a calculation that stopped too early | | false | false: fill the gaps in another way |

<!-- expect: \d+ lines of Python for spectra of \d+ points -->
<!-- expect: T2 [\d.]+ \(F-prediction\), Q [\d.e+-]+ \(Jackson-Mudholkar\), leverage [\d.]+ \(calibration-percentile\)|No limits -->
```js
// The model (template) as a Python file, with the limits that this page uses for new spectra,
// which refuses a spectrum on other wavelengths than those of the calibration.
const fitted = await template.fit(cal);
const write = (calibration) => pw.exportModel(fitted, { calibration, alignment: "strict", filename: "my_model.py" });
const { source, report } = await write(cal).catch((error) => {
  if (!/ExportLimit/.test(`${error.message} ${error.errorId}`)) throw error;
  return write(); // no residual left to judge a new spectrum by, so no limits
});
save(report.file, source);
const d = report.domain;
print(`${report.file}: ${source.split("\n").length} lines of Python for spectra of ${report.numFeaturesIn} points`);
print(d
  ? `Limits at ${100 * d.confidence} %: T2 ${d.t2Limit.toFixed(2)} (${d.t2LimitRule}), Q ${d.qLimit.toExponential(2)} (${d.qLimitRule}), leverage ${d.leverageLimit.toFixed(3)} (${d.leverageLimitRule})`
  : "No limits: with so few channels the components leave no residual to judge a new spectrum by");
const unit = report.requiredMetadata.includes("XAxisUnits") ? `, "XAxisUnits": ${JSON.stringify(cal.axisUnit)}` : "";
print(`In Python: import my_model; axis = {"XAxis": [...]${unit}}`);
print(`my_model.predict(spectrum, axis)${d ? ", or my_model.assess(spectrum, axis) for the limits as well" : ""}`);
```

## readMRSpectra

- Title: Read MRSpectra
- Stage: data
- Purpose: Reads Raman spectra from .mrspectra files with the .json file beside each.
- Use it when: The Raman software saves a .mrspectra file with a .json file of the same name. Pick both, for every measurement, together with one table of reference values.
- Not when: The .json file is lost: the numbers cannot be read without it. One file can hold many scans or channels of one sample, and each becomes a spectrum. Give those of one sample the same batch in the table, or average them in a script after removeCosmicRays; else the cross-validation tests on a sample it has seen. Points that are missing in one spectrum are dropped from all.
- Also called: import, open, file, raman, json, sidecar
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromMRSpectra
- Compare with: removeCosmicRays, SpectralData, importSpectra
- Evidence: check_readers.mjs[x ${d.cols}, every value)] files that another program wrote from the description of the format come back value for value

## readOPUS

- Title: Read Bruker OPUS
- Stage: data
- Purpose: Reads the files of Bruker instruments: .0, .1 or .opus.
- Use it when: The spectra come from a Bruker instrument as .0, .1 or .opus files. Open them together with one table of reference values; the id of a spectrum is the name of its file.
- Not when: The files hold several spectra each and you have not checked which one is read. A processed spectrum goes before a raw one, and of two of one kind the last is taken; files that would give different kinds are refused. Choose in a script with block, such as "a" for absorbance or "scsm" for the single beam of the sample. Series in one file are refused: export them as JCAMP-DX.
- Also called: import, open, file, bruker, ftir
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromOPUS
- Compare with: readJCAMP, importSpectra, withReferences
- Evidence: check_readers.mjs[x ${d.cols}, every value)] files that another program wrote from the description of the format come back value for value

## readTable

- Title: Read a table or workbook
- Stage: data
- Purpose: Reads CSV, TSV and Excel files with one spectrum per row, repeat scans of one sample too, and keeps every other column with its sample.
- Use it when: In a script: the data are in an Excel workbook (datasets.fromXLSX), a table has several reference values (name them in a list: response: ["Fat", "Moisture"]), or a sample was scanned several times under one id. repeatedIds: "number" keeps the scans apart as S1#1 and S1#2, with S1 in the column SampleID to average or to keep them together by.
- Not when: You want to open the file in the page: Open spectra takes no workbook and no repeated ids. Save the sheet as CSV with one row for each spectrum. Nothing is guessed here: without response: "Fat" there are no reference values, and without role or group no test samples and no batches. The first row must hold the wavelengths as numbers, not as "1100 nm".
- Also called: import, open, file, csv, xlsx, excel, text, metadata, column, repeated ids, replicates, duplicate samples, several responses, several reference columns
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromTable
- Compare with: fromCSV, SpectralData, withReferences
- Evidence: check_xlsx.mjs[PATworks' own tests of readTable and importSpectra] the tables of its tests, as CSV and as workbook; check_readers.mjs[x ${d.cols}, every value)] tables written by another program, some with several responses

## fromCSV

- Title: Read your own CSV
- Stage: data
- Purpose: Reads one row per sample with wavelengths as column names, and keeps other columns with their samples when you ask for them.
- Use it when: Your spectra are in one table: a row for each spectrum, the wavelengths as column names, and a column with the reference value. Add a column "role" with calibration or test, and "batch" when samples belong together. This is the shortest way into the page.
- Not when: The table has scans of one sample and no batch column: the cross-validation then tests on samples it has seen. Without "role" every row is calibration, and there is no test. Reference values of several substances: the page asks which one to use, a script names one with response, or several in a list, which pls() fits together. Workbooks: save the sheet as CSV first. Each id may occur once.
- Also called: import, open, file, csv, excel, text, own data, metadata, column, temperature, operator
- Needs: files
- On the page: spectra-open
- Compare with: readTable, withReferences, makeSplits
- Evidence: check_io.mjs[SPC -> toCSV -> fromCSV keeps ids, roles, axis, X and y bit for bit] nothing changes on the way out and in; check_samples.mjs[Which columns the readers keep] the other columns; check_responses.mjs[Its references read from files] several responses

## withReferences

- Title: Join a reference table
- Stage: data
- Purpose: Adds responses, roles, batches, classes and other columns to spectra by id.
- Use it when: The spectra come from the instrument and the reference values from the laboratory. The table has an id column and a column of reference values; "role" and "batch" are optional. In the page, pick the table together with the spectra; with more columns, it asks what each one is. In a script, name them with response (a list for several), group and samples, or leave some out with ignore.
- Not when: The ids of the two do not match exactly: "s1" is not "S1". A spectrum without a row stops everything. A row without a spectrum is left out, and the page says so: check that number, for it can be a measurement you forgot to open. Repeat scans of a sample need a row each and one batch.
- Also called: lab values, reference, merge, metadata, column, several responses
- Needs: files
- On the page: spectra-open
- Compare with: fromCSV, SpectralData, stack
- Evidence: check_io.mjs[withReferences: a one-spectrum file matches by file name with or without extension] and what is refused; check_samples.mjs[Joining, choosing, ordering and averaging rows] other columns; check_responses.mjs[Its references read from files] several responses

## withClasses

- Title: Make classes from a number
- Stage: data
- Purpose: Cuts the reference values into named classes.
- Use it when: The answer you need is pass or fail, and the limits were fixed beforehand, by a specification for example. A value equal to a limit belongs to the class above it. You can then compare PLS-DA with a regression on the same samples.
- Not when: You have the numbers and could predict them: a regression uses how far a sample is from the limit, and you can put the limit on the prediction. Samples close to a limit fall into either class through the error of the reference method alone, so no model gets them all right. Never move a limit to get a better score. Check that every class has enough samples, and enough batches.
- Also called: threshold, limits, pass, fail, low, high
- Needs: response
- On the page: class-source
- Compare with: PLSDA, PLS, classificationReport
- Evidence: check_samples.mjs[withGroups() and withClasses() by name] classes from a column; check_wasm.mjs[one cut at 15] a model on classes cut from beer

## stack

- Title: Join data sets
- Stage: data
- Purpose: Puts the spectra of several files, instruments or days under one another.
- Use it when: Spectra of several days, instruments or kinds of file must go into one model. A model that has seen the differences between days copes better with a new day. Where a file has several reference values, they are matched by name, with a gap where another file lacks one.
- Not when: The days or instruments differ and you only join them: this corrects nothing. Look with kernelTwoSampleTest, correct with a transfer, and test by leaving out a whole day. Batches with one name in two files become one batch, so "batch 1" of Monday and of Tuesday have to get other names first. Files with one reference value each must have the same one, name and unit. The axes must agree in every point; the example shows how to bring them together.
- Also called: merge, concatenate, append, combine, several responses
- Needs: files
- Compare with: SpectralData, XAxisInterpolator, kernelTwoSampleTest, withReferences
- Evidence: samples_patworks.json#stacking; check_io.mjs[stack: another axis is AXIS_MISMATCH] what is refused; check_responses.mjs[Its rows averaged, stacked and written] several responses

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| name | Name of the joined data set. Without it, the names of the parts with + between them | | none | leave out |
| axisName | Name of the axis. Without it, that of the first part | | none | leave out |
| groupName | Name of the column of batches. Needed when the parts have different names for it, such as lot and batch | | none | leave out; "batch" when it is asked for |

<!-- expect: as they are: refused, AXIS_MISMATCH -->
<!-- expect: on one axis: day 1 \+ day 2, \d+ spectra; batches: batch 1, batch 2, batch 3 -->
<!-- expect: day named first: day 1, batch 1; .*day 2, batch 3 -->
```js
// The calibration samples as if they were measured on two days: batch names start again each day, and the axis of the second is off by a tenth of a step.
const rows = [...cal.ids.keys()];
const day = (name, own) => new pw.Dataset({ ...cal.take(own), name, groups: own.map((_, i) => `batch ${1 + (i % 3)}`), groupName: "batch" });
const first = day("day 1", rows.slice(0, cal.rows / 2));
const other = day("day 2", rows.slice(cal.rows / 2));
const onAxis = (part, axis) => pw.interpolateAxis(part, { commonXAxis: axis, left: null, right: null });
const second = onAxis(other, cal.axis.map((v, j) => v + 0.1 * (j ? v - cal.axis[j - 1] : cal.axis[1] - v)));
try { pw.datasets.stack([first, second]); } catch (error) { print(`as they are: refused, ${error.code}`); }
const back = onAxis(second, cal.axis);
const all = pw.datasets.stack([first, back]);
print(`on one axis: ${all.name}, ${all.rows} spectra; batches: ${all.groupNames().join(", ")}`);
const named = (part) => new pw.Dataset({ ...part, groups: part.groups.map((batch) => `${part.name}, ${batch}`) });
print(`day named first: ${pw.datasets.stack([named(first), named(back)]).groupNames().join("; ")}`);
```

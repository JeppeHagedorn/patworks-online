# Data, files and export

## Curation

- Title: Leave out samples and ranges
- Stage: data
- Purpose: Excludes a sample or a wavelength range with a reason, and keeps the log.
- Also called: exclude remove delete outlier sample mask wavelength log reason audit plan
- Needs: nothing
- On the page: selection-text

## SpectralData

- Title: Dataset
- Stage: data
- Purpose: Holds spectra, axis, response, ids, roles, batches, classes and any other column about the samples, and cuts, joins, sorts and averages them together.
- Also called: spectraldata container table rows subset window select ids column metadata temperature operator time join sort order average replicates withSamples withGroups where
- Needs: nothing
- Script name: Dataset

## load+loadStudy

- Title: Built-in study (beer)
- Stage: data
- Purpose: Opens the beer NIR study: 40 calibration and 20 test samples.
- Also called: example demo data sample dataset nir
- Needs: nothing
- On the page: study-beer
- Script name: datasets.load

## subtractReference

- Title: Reference arithmetic
- Stage: data
- Purpose: Subtracts or divides by a reference, or scales by a factor per spectrum.
- Also called: dark white background blank ratio reflectance dilution
- Needs: external spectra

## XAxisInterpolator

- Title: Put spectra on another axis
- Stage: data
- Purpose: Interpolates to common wavelengths.
- Also called: interpolate resample wavelengths wavenumber grid nm cm-1
- Needs: nothing
- On the page: transfer-interpolate
- Script name: interpolateAxis

## readJCAMP

- Title: Read JCAMP-DX
- Stage: data
- Purpose: Reads .jdx and .dx files.
- Also called: import open file jdx dx jcamp
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromJCAMP

## readSPC

- Title: Read SPC
- Stage: data
- Purpose: Reads Thermo Galactic .spc files.
- Also called: import open file grams thermo galactic
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromSPC

## FeatureSchema

- Title: Check the axis of new spectra
- Stage: data
- Purpose: Refuses spectra whose wavelengths are not those of the calibration.
- Also called: wavelength order mismatch axis guard
- Needs: nothing

## importSpectra

- Title: Read any supported file
- Stage: data
- Purpose: Chooses the reader from the file.
- Also called: import open file
- Needs: files
- On the page: spectra-open

## exportModel

- Title: Model as a Python file
- Stage: predict
- Purpose: Writes a fitted model as a small Python program with its limits.
- Use it when: The model must predict on a computer without this page. For a colleague who should be able to check it there, use exportBundle(model, spectra), which adds test spectra with their answers and a program that compares.
- Not when: Others may not see the numbers of the model: they show the mean of your calibration spectra and how these vary. Nor for steps it cannot write, such as EMSC or a baseline that is fitted to each spectrum; it says which one.
- Also called: export, deploy, python, hand over, numpy, code
- Needs: response
- Model: pls, pcr
- Evidence: export_patworks.json#limits; export_reference.json#cases.LimitsBeerPCR

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| calibration | The samples the model was fitted on, unchanged and in the same order. Adds assess(), which returns T², Q and leverage with their limits and says when a spectrum lies beyond one | | none | cal |
| limitMethod | Where the T² and Q limits come from. "parametric": the limits this page applies to new spectra, so that both flag the same ones. "percentile": the distances of the calibration samples themselves | | "parametric" | "parametric"; "percentile" for a PCR without intercept |
| confidence | Share of spectra like the calibration samples that should stay below each limit | | 0.95 | 0.95 |
| filename | Name of the file, which is also the name to import in Python | | "Calibration.py" | a name of your own, such as "beer_model.py" |
| language | The language of the program; only Python so far | | "python" | leave out |
| allowTrainingData | Accepts a program that holds single calibration spectra. No model that can be written here needs it | | false | leave out |
| allowNonconvergedEM | Writes a model whose gaps were filled by a calculation that stopped too early | | false | false: fill the gaps in another way |

<!-- expect: \d+ lines of Python for spectra of \d+ points -->
<!-- expect: T2 [\d.]+ \(F-prediction\), Q [\d.e+-]+ \(Jackson-Mudholkar\), leverage [\d.]+ \(calibration-percentile\)|No limits -->
```js
// The model on screen as a Python file, with the limits that this page uses for new spectra.
const fitted = await template.fit(cal);
const write = (calibration) => pw.exportModel(fitted, { calibration, filename: "my_model.py" });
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
print(`In Python: import my_model; my_model.predict(spectrum)${d ? ", or my_model.assess(spectrum) for the limits as well" : ""}`);
```

## readMRSpectra

- Title: Read MRSpectra
- Stage: data
- Purpose: Reads .mrspectra files with their sidecar.
- Also called: import open file markes
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromMRSpectra

## readOPUS

- Title: Read Bruker OPUS
- Stage: data
- Purpose: Reads OPUS files.
- Also called: import open file bruker ftir
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromOPUS

## readTable

- Title: Read a table or workbook
- Stage: data
- Purpose: Reads CSV, TSV and Excel files with one spectrum per row, repeat scans of one sample too, and keeps every other column with its sample.
- Also called: import open file csv xlsx excel text metadata column repeated ids replicates
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromTable

## fromCSV

- Title: Read your own CSV
- Stage: data
- Purpose: Reads one row per sample with wavelengths as column names, and keeps other columns with their samples when you ask for them.
- Also called: import open file csv excel text own data metadata column temperature operator
- Needs: files
- On the page: spectra-open

## withReferences

- Title: Join a reference table
- Stage: data
- Purpose: Adds responses, roles, batches, classes and other columns to spectra by id.
- Also called: lab values reference merge metadata column
- Needs: files
- On the page: spectra-open

## withClasses

- Title: Make classes from a number
- Stage: data
- Purpose: Cuts the response into named classes.
- Also called: threshold limits pass fail low high
- Needs: response
- On the page: class-source

## stack

- Title: Join data sets
- Stage: data
- Purpose: Puts spectra of several readers or days under one another.
- Also called: merge concatenate append combine
- Needs: files

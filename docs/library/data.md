# Data, files and export

## Curation

- Title: Leave out samples and ranges
- Stage: data
- Purpose: Excludes a sample or a wavelength range with a reason, and keeps the log.
- Also called: exclude remove delete outlier sample mask wavelength log reason audit
- Needs: nothing
- On the page: selection-text
- Script name: none

## SpectralData

- Title: Dataset
- Stage: data
- Purpose: Holds spectra, axis, response, ids, roles, batches and classes, and cuts them together.
- Also called: spectraldata container table rows subset window select ids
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
- Also called: export deploy python hand over numpy code
- Needs: response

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
- Purpose: Reads CSV, TSV and Excel files with one spectrum per row.
- Also called: import open file csv xlsx excel text
- Needs: files
- On the page: spectra-open
- Script name: datasets.fromTable

## fromCSV

- Title: Read your own CSV
- Stage: data
- Purpose: Reads one row per sample with wavelengths as column names.
- Also called: import open file csv excel text own data
- Needs: files
- On the page: spectra-open

## withReferences

- Title: Join a reference table
- Stage: data
- Purpose: Adds responses, roles, batches and classes to spectra by id.
- Also called: lab values reference merge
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

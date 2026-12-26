# PATworks capabilities in the port

Every public function and class of PATworks (the MATLAB toolbox, commit 004e1f4) and where it stands in this port. The list of names comes from the source itself (`tools/list_upstream_functions.py` writes `tools/fixtures/upstream_functions.json`), and `tools/check_porting.mjs` fails when one has no row here, when a row names one that does not exist, or when a count below is off. What a method that works here is for, when to use it and when not is in the [Library](library/README.md), with its options and a tested example where the page has no control for it; `tools/check_library.mjs` fails when a row that is ported or partly ported has no entry there.

What each status means:

- **ported**, **partly ported**: it works here; the note says how to call it and what is missing, if anything. The README says what each piece is checked against.
- **planned, wave N**: scheduled in docs/INTEGRATION_PLAN.md, which describes the packages (A1 to A17).
- **waiting for a real need**: could be ported, and will be when a study asks for it.
- **excluded**: not to be ported, with the reason.
- **page view**: a plot or app window of PATworks whose question a view of the page answers today; the note names the element (`index.html#…`, `monitor.html#…`) or the drawing code (`plot.js#…`). The page fits PLS, PCR and PLS-DA, so a page view covers those models. Other models come with a recipe only, and with less to see (`index.html#recipe-card`; the rows `Model` and `Classification` below name them).
- **page view in part**: the page answers some of it; the note says what is missing.
- **no page view yet**: nothing on the page shows it. The note names the function that gives the numbers, to use from a script, where there is one.

A page view reproduces the question a PATworks plot answers, not its options or its look. A plot is ported when `pw.plots` answers the same question with the same numbers, from a script and in the Library; its look and MATLAB's linked windows are not. *Value* is the inventory's judgement of its worth for process analytics (core, high, medium, low); *browser* how well it suits WebAssembly in a browser; rows added in wave 10 were not judged (–). No status claims equality with MATLAB, which has not been run.

Summary: 206 ported, 47 partly ported, 0 in progress, 9 planned, 4 waiting for a real need, 21 excluded, 20 page view, 36 page view in part, 42 no page view yet (of 385).

The 385 rows name 405 of the 410 public functions and classes; the other 5 are old names kept for compatibility, noted at the row of the current name.

**Changed in b882c28 (release 1.2.0) and not taken over yet.** The port was held to 432f9a3 before; 004e1f4, which it is held to now, differs from b882c28 in three dates and a status note alone. What b882c28 changed, one line per piece of work; a line goes with the commit that takes it over:

- `PCAImputer`, a new step (wave 12).

## patworks

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `Pipeline` | ported | core | easy |  |
| `Transformer` | ported | core | easy | `pw.step(name, options)` and the named steps; fit and transform of steps on their own: `pw.fitSteps` |
| `doctor` | excluded | low | hard | it looks for mixed or extra PATworks copies on the MATLAB path; there is no such path here. The page's build identity is in `web/pkg/build.json` |
| `Curation` | ported | – | – | `await pw.curation()` (`web/curation-plan.js`): ranges and rows with reasons, put back again, `keepRows`, `keepColumns`, `apply` and `generateCode` (JavaScript). Ids are unique in a `Dataset`, so an occurrence other than 1 is `UNKNOWN_SCAN`. The page excludes calibration samples with a reason and axis ranges, and keeps the log (`index.html#curation`, in *Save analysis* and in the generated code) |
| `GettingStarted` | excluded | – | – | a MATLAB walkthrough on simulated spectra; the page opens on the beer study, and docs/SCRIPT_RECIPES.md holds tested examples |
| `inspect` | page view in part | – | – | opens the inspector of a fitted PCA or PLS model; see `inspector.PCAInspector` and `inspector.PLSInspector` below: `index.html#chart-scores`, `index.html#chart-outliers` |
| `setup` | excluded | – | – | adds PATworks to the MATLAB path; the module is imported instead |
| `SpectralData` | partly ported | – | – | `pw.Dataset` (spectra, axis and units, one or several responses with missing values, a class column, ids, roles, groups; `take`, `window`, `role`, `select`; `response`, `hasReference` and `whereReferences`, by name or by position from 0), its table of samples with any column (`samples`, `column`, `withSamples`, `withoutSamples`, `withGroups`, `join`, `where`, `sortBy`, `average`; kept by the readers, `stack` and `toCSV`; named wherever labels are taken) and `pw.datasets`; several responses averaged, stacked (matched by name; two datasets of one response each under two names stay refused) and written by `toCSV`, and read by `fromCSV`, `withReferences`, `fromTable` and `fromXLSX`; missing: several responses in the models other than `pls()` and in what a fitted pipeline does beside predicting and scoring (VIP, influence and the like), which say so, `resample`, MATLAB's indexing |
| `version` | excluded | – | – | the version of the MATLAB copy; here `pw.API_VERSION` and `pw.buildId` |

## patworks.preprocessing

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `AirPLS` | ported | medium | easy |  |
| `ArPLS` | ported | high | easy |  |
| `AsLS` | ported | high | easy |  |
| `BandNormalizer` | ported | medium | easy |  |
| `EMSC` | ported | high | easy | more design terms than variables refused (TooManyTerms) |
| `HampelFilter` | ported | medium | easy | transform as the step `pw.hampel()`; `despike` with every replaced point as `pw.hampelDespike()` |
| `IndexSelector` | ported | core | easy |  |
| `IntensityConverter` | ported | medium | easy |  |
| `LinearBaseline` | ported | low | easy |  |
| `MeanCenter` | ported | core | easy |  |
| `MeanFilter` | ported | low | easy |  |
| `MedianFilter` | ported | low | easy |  |
| `MSC` | ported | core | easy |  |
| `NonNegativeClip` | ported | low | easy |  |
| `NorrisWilliamsDerivative` | ported | high | easy |  |
| `ParetoScaler` | ported | medium | easy |  |
| `PCAImputer` | planned, wave 12 | – | – | new in b882c28: gaps filled from a PCA fitted to the calibration rows by EM, in new rows by trimmed score regression, refitted per fold. The arithmetic is here already (`pw.pca` with `missingX: "em"`); the pipeline step around it, its report of folds that did not converge and its refusals are missing |
| `PeakNormalizer` | ported | medium | easy |  |
| `PolynomialBaseline` | ported | high | easy |  |
| `RangeNormalizer` | ported | low | easy |  |
| `RangeSelector` | ported | core | easy |  |
| `RNV` | ported | medium | easy |  |
| `RubberbandBaseline` | ported | medium | easy |  |
| `SavGol` | ported | core | easy |  |
| `SNV` | ported | core | easy |  |
| `StandardScaler` | ported | core | easy |  |
| `VectorNormalizer` | ported | medium | easy |  |
| `WhittakerFilter` | ported | medium | easy | with selectLambda |
| `BackgroundFit` | ported | medium | moderate | `pw.backgroundFit`, a step of any pipeline. The background is given as rows, or as a dataset with the axis of the spectra; a background inside the baseline gets amount 0 and a warning |
| `BEADS` | ported | low | moderate | `pw.beads`, a step of any pipeline, with both solvers. `"original"` stops with an error where its last round is off by more than 0.0005 of the height; on counts, at order 2 or a low cutoff, an answer that passes can still be off by more (0.015 was seen), and `"pcg"` is the solver for these; the lambdas are in the units of the data, and `pw.fitStep` warns when they are too small for them |
| `BlockScaler` | ported | medium | easy | pw.blockScale; inverseTransform on `pw.fitSteps([step])` |
| `CenteredVectorNormalizer` | ported | low | easy | pw.centeredVectorNormalize |
| `ConstantBaseline` | ported | low | easy | index positions 0-based; pw.constantBaseline |
| `DirectOrthogonalization` | partly ported | medium | moderate | `pw.directOrthogonalization`; pipeline step refitted on every training fold; one response in pipelines (raw `OrthogonalFilter` binding: several); refused (`UNSUPPORTED_PIPELINE`) in `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines, `plsdaPathSearch` and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold; `bootstrapPLS` refits it on every replicate, `bootstrapPCA` refuses it: no responses); `preprocess()` and `selectSamples` refuse it (`INVALID_OPTION`); directions beyond the residual's rank removed as zero (PATworks: arbitrary) |
| `EISC` | ported | low | moderate | one response column; without `constituentSpectra` refused before the classifiers and in `plsdaPathSearch` (`INVALID_STEP`: class labels, as PATworks) |
| `EPO` | ported | high | moderate | `pw.epo` with `xExternal` / `externalSampleIDs` as step options (PATworks' fit metadata; its older `SampleIDs` field is `externalSampleIDs` here); pipeline step refitted on every training fold, the external spectra whole in each; in `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines (fit, predict, crossValidate refitting it per fold) and refitted on every replicate of `bootstrapPLS` / `bootstrapPCA` (wave 8); in `plsdaPathSearch` candidates, `screenPLS` and `screenPLSDA`, and alone in `fitSteps` (wave 10); in `batchMonitor`, refitted in every held-out fit (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold); `preprocess()` refuses it (`INVALID_OPTION`); allowed in `selectSamples` steps (learns no references) |
| `estimateDetectorNoise` | ported | low | moderate | `pw.estimateDetectorNoise()`: methods "darks" and "photonTransfer"; the result is the `noiseModel` of `pw.removeCosmicRays()` |
| `FeatureModeScaler` | ported | low | easy | pw.featureModeScale; fiberCenters and inverseTransform (with the centres) on `pw.fitSteps([step])` |
| `FittedImputer` | partly ported | medium | easy | a fitted object (pw.fittedImputer) and a pipeline step (pw.fittedImputerStep, refitted per fold; in `fitSteps` too): as the first step before any model it lets fit, predict and crossValidate take NaN spectra, and so the transform, score and predictionDiagnostics (PATworks Pipeline transform/score/diagnostics) and latentDiagnostics (every cohort) of fitted pls()/pcr()/mlr() pipelines; sampleDiagnostics, studentizedResiduals, regressionInfluence, cooksDistance, modelContributions, plsInnerRelations and limitOfDetection refuse NaN (NON_FINITE), as their PATworks functions (finite matrices only); as the first step also in gridSearch, randomSearch, nestedValidate, plsPathSearch, plsdaPathSearch, screenPLS, permutationTest, splitConformal, predictionEnsemble (in every member) and selectSamples on NaN spectra, refitted in each of their fits (PATworks takes them in the first three, and in permutationTest when X is a SpectralData, not a plain matrix); the interval searches, mccvOutlierMap, the deletion refit and batchMonitor take the step on complete spectra; missing: bootstrapPLS and bootstrapPCA (refused, UNSUPPORTED_PIPELINE; wave 10, package A3) |
| `GaussianSmoother` | ported | low | easy |  |
| `GLSW` | ported | high | moderate | `pw.glsw`, every Mode/Normalization/Center/ApplyMean; `xExternal`, `externalSampleIDs`, `xReference` as step options, grouped mode on `dataset.groups`; pipeline step refitted on every training fold; in `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines and refitted on every replicate of `bootstrapPLS` / `bootstrapPCA`, the rows' groups resampled with them (wave 8); in `plsdaPathSearch` candidates, `screenPLS` and `screenPLSDA`, and alone in `fitSteps` (wave 10); in `batchMonitor`, refitted in every held-out fit (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold); `preprocess()` refuses it (`INVALID_OPTION`); allowed in `selectSamples` steps (learns no references) |
| `GroupCenter` | partly ported | medium | easy | a fitted object (pw.groupCenter) and a pipeline step (pw.groupCenterStep, in `fitSteps` too) on dataset.groups (`withGroups` makes any column the groups), refitted per fold in crossValidate, gridSearch and screenPLS (the dataset's groups sliced per fold); both modes before every model and in plsdaPathSearch, refitted per fold, the held-out rows with their groups; predict, transform, score and the diagnostics (sampleDiagnostics, latentDiagnostics, limitOfDetection, summarizeWorkflow's triage) take the rows' groups; refitted per fold in the interval searches and per split in mccvOutlierMap, and without each row in the deletion refit and batchMonitor, too; missing: bootstrapPLS and bootstrapPCA (refused, UNSUPPORTED_PIPELINE; wave 10, package A3); no MetadataField (one groups list per dataset) |
| `IModPolyBaseline` | ported | medium | easy |  |
| `LOWESSSmoother` | ported | low | easy |  |
| `MinMaxScaler` | ported | low | easy | pw.minMaxScale; inverseTransform on `pw.fitSteps([step])` |
| `ModifiedSincFilter` | ported | medium | easy |  |
| `normalizationReport` | ported | medium | easy | every normaliser; no FeatureNames column; pw.normalizationReport |
| `OPLEC` | ported | medium | moderate | one response column; warnings in `warnings`; refused before the classifiers and in `plsdaPathSearch` (`INVALID_STEP`: class labels, as PATworks) |
| `OPLSFilter` | partly ported | medium | easy | `pw.oplsFilter`; pipeline step refitted on every training fold; one response in pipelines (raw `OrthogonalFilter` binding: several); refused (`UNSUPPORTED_PIPELINE`) in `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines, `plsdaPathSearch` and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold; `bootstrapPLS` refits it on every replicate, `bootstrapPCA` refuses it: no responses); `preprocess()` and `selectSamples` refuse it (`INVALID_OPTION`) |
| `OSC` | partly ported | medium | moderate | `pw.osc`, wold / sjoblom / fearn; pipeline step refitted on every training fold; one response in pipelines (raw `OrthogonalFilter` binding: several); refused (`UNSUPPORTED_PIPELINE`) in `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines, `plsdaPathSearch` and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold; `bootstrapPLS` refits it on every replicate, `bootstrapPCA` refuses it: no responses); `preprocess()` and `selectSamples` refuse it (`INVALID_OPTION`); fearn beyond min(n, p) components refused |
| `PoissonScaler` | ported | medium | easy | pw.poissonScale; scaleFactors and inverseTransform (rowFactors) on `pw.fitSteps([step])`, divisors also through normalizationReport |
| `PQN` | ported | medium | easy | pw.pqn; dilutionFactors and inverseTransform (factors) on `pw.fitSteps([step])`, also through normalizationReport |
| `PSplineSmoother` | ported | low | easy | Lambda=0 on a singular system: dense LU fallback (arbitrary numbers, as MATLAB's `\`) |
| `ReferenceBaseline` | ported | medium | easy | index End exclusive and 0-based; pw.referenceBaseline |
| `removeCosmicRays` | ported | medium | moderate | `pw.removeCosmicRays()`: pair, replicates and ubs; `groups` is a list or the name of a column. Compares the repeat scans of one group, so it is a repair before modelling (in PATworks too), not a pipeline step. The ten full matrices are typed lists and `inspect(row)`; without `Aggregate` |
| `SIMCADerivative` | ported | medium | easy |  |
| `SNIPBaseline` | ported | medium | easy |  |
| `SpectralBandFeatures` | ported | medium | easy | a pipeline step, and on its own with `pw.fitStep`; a dataset has no unit of intensity, so the features have none (FeatureUnits) and bands of mixed units are not refused (BandUnits) |
| `SplineBaseline` | ported | low | easy | Indices 0-based |
| `SubsetSNV` | ported | medium | easy | pw.subsetSNV |
| `TopHatBaseline` | ported | low | easy |  |
| `VastScaler` | ported | low | easy | pw.vastScale; inverseTransform on `pw.fitSteps([step])` |
| `VSN` | ported | medium | hard | `pw.vsn`, a step of any pipeline, fitted again in every fold. The fit draws random pairs of spectra with the port's own generator, so the weights of a seed are not MATLAB's; the transform from given weights has no random part |
| `WaveletDenoiser` | ported | low | easy |  |

## decomposition

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `PCA` | partly ported | core | easy | `pw.pca()`: NumComponents as a count, a variance fraction or all, Whiten, Solver "full" and "covariance_eigh" (and the port's "auto"), StoreCovariance, MissingX "em" (EM imputation, with `converged`, `lastRelativeChange`, `maxAbsImputed` and `maxAbsObserved`) and "tsr"/"pmp" for new rows with gaps (rank-deficient rows by minimum norm without squaring the condition number), transform, transformLatent, inverseTransform, diagnostics, modelContributions; missing: Solver "randomized" (MATLAB's `randn` stream; Seed, Oversamples, PowerIterations), MissingX "em" in a pipeline step (as a step, `pw.pca()` takes complete spectra); note: "covariance_eigh" is O(p³) (about 53 s at 786 × 2729) and each "em" iteration is a full exact PCA (1.8–3 s at 786 × 2729, up to MaxIterations = 500) |
| `Autoencoder` | excluded | low | hard | needs far more spectra than a typical calibration has (PATworks' own help asks for hundreds of spectra or more, and recommends PCA for tens of them). It could be ported: PATworks trains it with its own MATLAB code (`+internal/+nn`), and the Deep Learning Toolbox is only an optional faster backend |
| `ConvAutoencoder` | excluded | low | unsuitable | needs far more spectra than a typical calibration has (PATworks' own help asks for hundreds of spectra or more, and recommends PCA for tens of them). It could be ported: PATworks trains it with its own MATLAB code (`+internal/+nn`), and the Deep Learning Toolbox is only an optional faster backend |
| `KernelPCA` | ported | low | moderate | `pw.kernelPca()`, on its own (`.fit(dataset)`: scores, eigenvalues, dual coefficients, `transform`) and as a pipeline step, every option. No inverse transform and no Q, as PATworks. Not in a branch of `columnTransformer()` or `featureUnion()`, as every step of a later family |
| `MCR` | ported | high | moderate | `pw.mcr`: masks, closure, known and initial spectra, MATLAB-stream random starts, history, predict, score; no NJobs (one thread) or Execution records |
| `orthomax` | ported | low | easy | `pw.orthomax()` for a matrix of loadings, a fitted `pca()` or `rotatedPca()` (gives a rotated PCA) and a fitted `pls()`, `pcr()` or `plsda()` pipeline (gives a rotated predictor, its steps kept): Method (varimax, quartimax, equamax, parsimax), Gamma, Normalize, Tolerance, MaxIterations, with the rotation, the history of the criterion and why the search ended. Columns of equal length (every rotation of a PCA's loadings) keep their order here, where PATworks' sort goes by the last bits of the lengths; with Normalize a variable of which the model holds no more than rounding (a constant one) does not count, where PATworks leaves out loadings of exactly zero only; StopReason and Redistribution of its information are left out (the first repeats TerminationReason, the second is third_party/NOTICE.md). Fitted preprocessing that ends with a PCA is refused with a pointer to the step `pw.rotatedPca()` (PATworks rotates the last step) |
| `RobustPCA` | ported | medium | hard | `pw.robustPca()`, on its own (`.fit(dataset)`: distances, limits, outliers, diagnostics of other rows, `inverseTransform`) and as a pipeline step, every option (Cutoff and RandomState too). Its random subsets (`mt19937ar`, `randperm(n,k)`) are other draws than MATLAB for the same seed; with Alpha = 1 nothing is trimmed and it equals `pw.pca()`. NumTrials at most 1000000. The rounding of orthogonal distances is that of PATworks now; the rule kept there for models saved by its 1.0.0 is left out. Not in a branch of `columnTransformer()` or `featureUnion()`, as every step of a later family |
| `RotatedPCA` | ported | low | easy | `pw.rotatedPca()`, on its own (`.fit(dataset)`: loadings, scores with their covariance, shares, diagnostics, contributions, `inverseTransform`) and as a pipeline step, every option but NJobs; `pw.rotatedPca.fromPca(fitted, R)`. Always the exact PCA. T² and Q without limits: PATworks' HotellingT2, QResiduals and DModX take this model too, here they do not (scoreEllipse takes its scores). Rows with gaps are refused, as in PATworks, also where the PCA that was turned takes them. Not in a branch of `columnTransformer()` or `featureUnion()`, as every step of a later family |
| `RotatedPredictor` | ported | low | easy | `pw.rotatedPredictor(fitted, R)`, or `pw.orthomax(fitted)`, of a fitted `pls()`, `pcr()` or `plsda()` pipeline; the predictions are the pipeline's own. Coef and Intercept of PLS-DA are left out, as `plsda()` does not give them; T² and Q without the limits that PATworks' HotellingT2, QResiduals and DModX give; the response scores of `transform(dataset, { yScores: true })` are for one response, as `pls()` |
| `SparsePCA` | ported | low | easy | `pw.sparsePca()`, on its own (`.fit(dataset)`: loadings, scores, diagnostics, contributions, `inverseTransform`, how the search went) and as a pipeline step, every option but NJobs. T² and Q without limits: PATworks' HotellingT2, QResiduals and DModX take this model too, here they do not (scoreEllipse takes its scores). With Nonnegative the search starts from loadings whose sign is PCA's here (the largest is positive), where PATworks takes the sign LAPACK happens to give. Not in a branch of `columnTransformer()` or `featureUnion()`, as every step of a later family |
| `TSNE` | ported | low | moderate | `pw.tsne(dataset, options)`: exact t-SNE with every option but NJobs and BlockSize, which change no result; the map, its KL and what it was after every step, the probabilities, the widths, and `objective(coordinates)` with the gradient. A function, no pipeline step: it cannot place new rows, and `transform` takes the training rows only, as PATworks. From the PCA start no random number is drawn; the random start has other normal numbers than MATLAB's `randn`. A map can be mirrored, and rounding grows over hundreds of steps: judged by how well it keeps neighbours |
| `UMAP` | ported | low | hard | `pw.umap()`, on its own (`.fit(dataset)`: map, graph, neighbours, widths, curve, `transform`) and as a pipeline step, every option but NJobs and BlockSize, which change no result. Other normal numbers than MATLAB's `randn` and another method for the eigenvectors, so the map of a seed is not MATLAB's: judged by how well it keeps neighbours. Not in a branch of `columnTransformer()` or `featureUnion()`, as every step of a later family |

## regression

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `PLS` | partly ported | core | easy | every Algorithm for one response (`pls({ algorithm })`: "ikpls1", "ikpls2", "simpls", "dspls", with PATworks' score scale), Scale, transform, score, predictAllComponents as `fitted.predictPath()`, the explained variance ratios as `explainedX` and `explainedY`, `latentVariables()`; several responses by "ikpls1" and "ikpls2": fit, predict, predictAllComponents, transform, score and diagnostics(X, Y) as `predictionDiagnostics()` of a dataset with several, crossValidate, gridSearch, randomSearch, plsPathSearch, nestedValidate, permutationTest, recipe, openRecipe, exportModel and exportBundle, not yet the other methods of a fitted pipeline; crossValidate's fold and partition routes and the refitting workflows fit algorithm 1 in their folds (crossValidate's split loop, for a design that is not a partition, and its loop for several responses or rows without a reference refit the chosen algorithm); MissingX "em" with MaxIterations and Tolerance, StoreCovariance and CovarianceFactor, and "tsr"/"pmp" for new rows with gaps in predict, transform and diagnostics (`pls({ missingX, maxIterations, tolerance, storeCovariance })`; the report is the fitted object's `imputation`); MissingY "omit" in a fit (`pls({ missingY })`, with NumOmittedRows as `numOmittedRows` and the rows as `omittedIds`) and in crossValidate, gridSearch and randomSearch; missing: the second output of transform(X, Y) and inverseTransform, single precision |
| `MLR` | ported | medium | easy | one response, FitIntercept, Scale; JS `mlr()` in pipelines and crossValidate; diagnostics(X, Y) as `fitted.predictionDiagnostics()` (`diagnostics()` is the port's outlier API, refused for MLR), `fitted.score()`; NJobs not applicable (one thread) |
| `PCR` | ported | medium | easy | one response, FitIntercept, Scale; JS `pcr()` in pipelines, crossValidate with the RMSECV per component, transform, `latentVariables()` (XScores, XLoadings, variances, ScoreCoefficients), diagnostics(X, Y) as `fitted.predictionDiagnostics()`, score; `diagnostics()` reads it as the PCA of X; NJobs not applicable (one thread) |
| `bayesianCLS` | ported | low | hard | `pw.bayesianCLS(spectra, pureSpectra, options)`: every option but NJobs, every result but Execution. Other draws than MATLAB for the same seed: each chain has its own `mt19937ar` stream, started from the seed and the number of the chain, with normal numbers by the polar method, where PATworks takes substreams of `mrg32k3a`; the chi-square numbers are drawn as gammas (Marsaglia and Tsang). Three limits that PATworks gives as fixed numbers (the smallest residual, 1e-15; the smallest starting amount, 1e-6; the least ridge of the start, `eps`) go with the size of the spectra here, so that units do not matter. Refused here: a pure spectrum that is zero, or is taken out by the baseline, unless the sum or a prior settles its amount. Pure spectra that depend on each other to rounding take the eigenvalue route of PATworks also where a Cholesky factor passes by chance. Added: `warnings` for chains that have not settled, spectra without noise and pure spectra that depend on each other (with every constraint; on the simplex, given the sum) |
| `BiasCorrectedRegressor` | ported | high | easy | one response in JS (`pw.biasCorrected`, wrapping any fitted pipeline or correction), q responses in Rust; least-squares and robust, `Input="predictions"`; statistics; `score` (R²); no `diagnostics()` (use `pw.evaluate`) |
| `CLS` | ported | high | moderate | `pw.fitCLS` (every algorithm, IOT with EstimateScale; a dataset with several responses gives the concentrations, by name), `pw.cls()` in pipelines (fixed library or one analyte); no NJobs or Execution records; the axis guard is the dataset's |
| `CNN1D` | excluded | low | unsuitable | needs far more spectra than a typical calibration has (PATworks' own help asks for hundreds of spectra or more, and recommends PLS for tens of them). It could be ported: PATworks trains it with its own MATLAB code (`+internal/+nn`), and the Deep Learning Toolbox is only an optional faster backend |
| `ConsistencyRegressor` | ported | low | moderate | `pw.consistencyRegressor(options).fitPaired(first, second, y)`: two datasets with the same samples row for row, `y` (of the first unless given) with NaN for the samples without a reference value; every option. `predict(dataset, { view: "second" })` adds ViewOffset. A model of two datasets, so no step of `pw.pipeline()`, as PATworks (fitPaired, not fit). The made-up pairs (SyntheticCount) are other ones than MATLAB's for the same seed: `mt19937ar` as there, but normal numbers by the polar method |
| `correctBias` | ported | high | easy | `pw.correctBias(model, dataset, options)` |
| `DomainInvariantPLS` | ported | medium | moderate | `pw.domainInvariantPls({ components, regularization, preprocessing }).fit(source, target)`: labelled source and unlabelled target datasets; predictions centred on the target (default) or source mean; one response; no Metadata/persistence |
| `GaussianProcess` | partly ported | low | hard | pipeline model `pw.gaussianProcess()` with every option; `fitted.predictInterval(dataset, { coverage, includeNoise })` gives the SDs of predict and the limits of predictInterval, `fitted.diagnostics(dataset)` the residuals over the SDs and the metrics, `details` the kernel settings, their likelihood and every search. The random starts of a seed are other ones than MATLAB's (`mt19937ar`, not a substream of `mrg32k3a`); without restarts there are none. Missing: several responses (PATworks takes a response matrix; datasets carry one), `score` with weights (`pw.evaluate` gives it) |
| `GradientBoosting` | waiting for a real need | low | moderate | could be ported. Meant for a moderate number of variables: PATworks' own help recommends PLS for full spectra with a linear response. The draws of a seed (`mrg32k3a`) would not be MATLAB's |
| `HuberPLS` | ported | medium | easy | pipeline model `pw.huberPls()` (fit, predict, transform, crossValidate refitting every fold); TuningConstant (Inf = PLS), MaxIterations, Tolerance, Scale; training weights and convergence in `details` |
| `KernelPLS` | partly ported | low | easy | pipeline model `pw.kernelPls()`; rbf, polynomial and linear kernels, KernelScale auto or fixed, Degree, Offset, Scale; transform gives the scores; missing: several responses (PATworks takes a response matrix, and since b882c28 solves for its response weights instead of iterating; here the model takes one) |
| `KNN` | ported | low | easy | Euclidean, cosine and shrunk Mahalanobis distances, equal / 1/d / 1/d² weights, Scale, findNeighbors; q responses in Rust and the `KnnRegressorModel` binding, one in JS: `pw.knnRegression()` ends a pipeline (crossValidate refits per fold, evaluate); `diagnostics()` refused (`pw.evaluate` gives the residuals and metrics) |
| `LocallyWeightedPLS` | partly ported | medium | easy | pipeline model `pw.locallyWeightedPls()`; NumNeighbors, Localization, DistanceSpace scores/x, Euclidean or Mahalanobis, NumGlobalComponents, Scale; `localDetails()` gives neighbours and weights; missing: several responses (PATworks takes a response matrix; here the model takes one) |
| `LSSVM` | partly ported | medium | easy | pipeline model `pw.lssvm()`; linear, rbf, polynomial and sigmoid kernels, Gamma, KernelScale, Degree, Coef0, Scale; closed-form leave-one-out residuals; missing: several responses (PATworks takes a response matrix; here the model takes one) |
| `MLP` | excluded | low | hard | needs far more spectra than a typical calibration has (PATworks' own help asks for hundreds of spectra or more, and recommends PLS for tens of them). It could be ported: PATworks trains it with its own MATLAB code (`+internal/+nn`), and the Deep Learning Toolbox is only an optional faster backend |
| `MultiBlockRegressor` | partly ported | medium | easy | `pw.multiBlockRegressor({ estimator, preprocessing, join, blockScaling }).fit(blocks, { y, sampleIds })`: named blocks matched by sample id, strict or inner join, per-block preprocessing, unit-variance block scaling, any model step or pipeline as estimator; no Metadata functions; missing: several responses (PATworks' fit takes a response matrix; `y` here is one response) |
| `PACLS` | ported | medium | easy | `pw.fitPACLS` (supplied, reduced, residual and prediction-time shapes; a dataset with several responses gives the concentrations, by name), `pw.pacls()` in pipelines (fixed library or one analyte) |
| `PairedBarlowRegressor` | ported | low | hard | `pw.pairedBarlowRegressor(options).fitPaired(first, second, y)`, as `ConsistencyRegressor`: two datasets with the same samples row for row; every option. One linear model for both views. No step of `pw.pipeline()`, as PATworks (fitPaired, not fit). Nothing in it is random. `details.converged` says whether the descent ended before `epochs`, which PATworks does not report. The principal components come from the port's own decomposition, so a column of the encoder's basis may have the other sign than in PATworks; predictions, coefficients and losses do not depend on it |
| `PredictionEnsemble` | partly ported | low | easy | `pw.predictionEnsemble(members, { method, weights, cvWeighting, numWeightFolds, seed, groups })`; mean, fixed weights, CV weights (1/MSE; `groups` true or the name of a column), median; crossValidate, gridSearch and permutationTest refit it per fold; CV-weight folds are this port's shuffled k-fold (not MATLAB's stream); missing: several responses (PATworks' fit takes a response matrix; here the ensemble takes one, whatever its members take) |
| `PredictorEnvelope` | ported | low | hard | pipeline model `pw.predictorEnvelope()`: Dimension, NumBasis, MaxIterations; one response, as PATworks. `fitted.transform()` gives the envelope scores; ObjectivePath, TrainingRank and Basis are fields. Whether the descent converged is said too, with a warning when it did not (PATworks does not say) |
| `RandomForest` | waiting for a real need | low | hard | could be ported. Meant for a moderate number of variables: PATworks' own help recommends PLS for full spectra with a linear response. The draws of a seed (`mrg32k3a`) would not be MATLAB's |
| `RobustPLS` | ported | medium | hard | JS `pw.robustPls()` at the end of a pipeline, every option (RobustComponents, Cutoff and RandomState too); q responses in Rust, one in JS. A fitted one has the samples outside, `details` (distances, limits, both covariances, route), `transform`, `inverseTransform`, `reconstruct`, `diagnostics`, `score`, `sampleDiagnostics` and `latentDiagnostics`; no `regressionInfluence` (PATworks' refuses it). Its random subsets (`mt19937ar`) are other draws than MATLAB for the same seed, so near the limits other samples can be outside; with Alpha = 1 nothing is trimmed and it equals `pw.pls()`. Refused where PATworks goes on: a fit whose samples all have one reference value (it would predict that value, or rounding). NumTrials at most 1000000. No legacy loading of models saved by PATworks 1.0.0 |
| `SBC` | ported | medium | easy | `pw.sbc({ analyteSpectrum, numNoiseComponents, regularization, center, scale, concentrationOffset }).fit(noise)`; coefficients, unit response, noise SD, noise eigenvalues and rank in `details`; fit takes no responses, so `NoiseCalibrationOnly` cannot arise; no `diagnostics`/`score` (use `pw.evaluate`) |
| `SplitConformalRegressor` | partly ported | medium | easy | JS `pw.splitConformal()` around a pls/pcr/mlr, huberPls/kernelPls/locallyWeightedPls/lssvm/sport, cls/pacls or knnRegression pipeline (wave 8: the last three): makeSplits hold-out on MATLAB's `mt19937ar`, whole groups (`groups: true` or the name of a column, for GroupField), marginal and joint scores (several responses in Rust, one in JS), `fitCalibration`, finite-sample quantile; no `predictionEnsemble()`, arbitrary MATLAB estimators, SampleMetadataFields or saved models |
| `SPORT` | ported | medium | easy | pipeline model `pw.sport({ views, components })`: views are lists of unsupervised preprocessing steps; per-view contributions; no selector steps inside views |
| `SVR` | planned, wave 14 | low | moderate | package A14. An SMO solver without random numbers, checked by its optimality conditions |

## classification

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `CNN1D` | excluded | low | unsuitable | needs far more spectra than a typical calibration has (PATworks' own help asks for hundreds of spectra or more, and recommends PLS-DA for tens of them). It could be ported: PATworks trains it with its own MATLAB code (`+internal/+nn`), and the Deep Learning Toolbox is only an optional faster backend |
| `DiscriminantAnalysis` | ported | medium | easy | LDA, QDA, Pooling and Regularization (Friedman's RDA, shrinkage raised along PATworks' ladder), priors; predict, predictProba, decisionFunction, diagnostics, Coefficients and Constants; JS `pw.discriminantAnalysis()` in pipelines, crossValidate and evaluate |
| `GradientBoosting` | waiting for a real need | low | moderate | could be ported. Meant for a moderate number of variables: PATworks' own help recommends PLS-DA for full spectra. The draws of a seed (`mrg32k3a`) would not be MATLAB's |
| `KNN` | ported | low | easy | the distances, weights and ties of `regression.KNN`'s entry; predict, predictProba (vote shares), findNeighbors; JS `pw.knn()` in pipelines, crossValidate and evaluate, `neighbors()` |
| `MLP` | excluded | low | hard | needs far more spectra than a typical calibration has (PATworks' own help asks for hundreds of spectra or more, and recommends PLS-DA for tens of them). It could be ported: PATworks trains it with its own MATLAB code (`+internal/+nn`), and the Deep Learning Toolbox is only an optional faster backend |
| `PLSDA` | partly ported | high | easy | indicator PLS2 (algorithms 1 and 2, Scale), centroids, predict, predictProba, decisionFunction, predictClassPath (JS `fitted.predictPath()`), score; JS `pw.plsda()` in pipelines, crossValidate and plsdaPathSearch, labels as `dataset.classes`; `fitted.sampleDiagnostics()`; MissingX "em" in the fit, "tsr" and "pmp" in predict (`plsda({ missingX, maxIterations, tolerance })`); missing: single precision, diagnostics() (scores and Q; refused) |
| `RandomForest` | waiting for a real need | low | hard | could be ported. Meant for a moderate number of variables: PATworks' own help recommends PLS-DA for full spectra. The draws of a seed (`mrg32k3a`) would not be MATLAB's |
| `SIMCA` | ported | high | moderate | class PCAs, Q (Jackson–Mudholkar, moment fallback, floor) and T² limits, the four rules, strict and most-probable labels, diagnostics, per-class components; JS `pw.simca()` in pipelines, crossValidate and evaluate (membership report); a strict label not assigned is `null` (PATworks: `""`, with numeric classes turned into text), scored as text as `SIMCA.score` does, in crossValidate too (where PATworks' crossValidate would raise InvalidLabels for numeric classes); crossValidate counts notAssigned, ambiguous and rejected; no NJobs (classes fitted in turn) |
| `SVMDA` | planned, wave 14 | medium | moderate | package A14. Only the class probabilities draw random numbers (their inner folds); the machines are checked by their optimality conditions |

## modelSelection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `crossValidate` | partly ported | core | easy | PLS1, PCR or MLR after a preprocessing chain, pooled and per-group scoring; several responses by `pls()` ("ikpls1", "ikpls2"), scored by the mean over them, with the curve of each (`rmsecvPerResponse`), and rows without a reference (MissingY "omit": predicted, not scored; `unscoredIds`), refitted per fold on every design; PLS-DA with pooled accuracy, balanced accuracy and MCC per component count; predefined folds (`foldIds`: whole numbers from 0 coded by sorted value, text by first appearance, as resolveSplits) on every route; any `pw.makeSplits` design as `splits` (fold k = split k; a partition runs as its fold ids, whatever the scoring options, with the split and pooled predictions added when one is given; holdout, repeats, time windows and partial designs refit regression, cls and pacls pipelines on each split, with scoring, aggregation, weights, split and pooled predictions, testCounts, isPartition); no `Groups` refusal (a warning), Metadata, ReturnModels; non-partition designs not for classifier pipelines; `scoring` (a metric name, "rpd" / "rpdsep" and their aliases included, or a function), `weights` / `sampleWeights` and `aggregation` honoured for every pipeline kind and design, unknown option names refused (wave 9); no `Scoring="model"`; `emConverged` / `emConvergence` of pls() and plsda() with missingX "em", which have no curve over components (wave 10) |
| `makeSplits` | ported | core | easy | JS `pw.makeSplits`: every method (kfold/random, group, stratified, venetian and contiguous with Labels, loo, predefined, holdout, time, group-time), Groups, Labels/Classes, partial FoldIDs locks, NumRepeats, time options (and `orderBy`, a column that orders the rows in time first, with `orderAs` for text and labels: not in PATworks), on MATLAB's `mt19937ar` stream (makeSplits uses only full `randperm(stream, n)`, which the port reproduces); 0-based rows; crossValidate's own `method: "kfold"` keeps the port's older generator |
| `plsPathSearch` | partly ported | core | easy | JS `pw.plsPathSearch` over gridSearch: several recipes, PLS component paths shared per fold, scoring (names or a callback), direction, aggregation, ScoreTolerance (absolute), modelOptions.scale, refit, errorAction, groups check (GROUP_LEAKAGE), weights; NaN spectra for recipes that start with an imputer (PATworks takes complete spectra only); designs that are partitions only (foldIds or split options), no Metadata, NJobs; several responses, scored by the mean over them; the same component path for PCR through crossValidate |
| `selectSamples` | ported | high | easy | Kennard-Stone and DUPLEX on X, preprocessed X, PCA scores or y, by row or group; JS `pw.selectSamples`, `assignRoles` |
| `bootstrapPCA` | partly ported | medium | moderate | JS `pw.bootstrapPCA` (components, optional preprocessing steps, orthogonal filters and smoothers refitted on every replicate; steps that need responses refused with MissingResponse): the bootstrapPLS machinery, loadings and scores, ExtraComponents; resamples from one `mt19937ar` stream, not PATworks' mrg32k3a substreams (other draws for a seed); no Metadata, NJobs; selector, GroupCenter and FittedImputer steps refused |
| `bootstrapPLS` | partly ported | medium | moderate | JS `pw.bootstrapPLS` (PLS1 pipelines, orthogonal filters and smoothers refitted on every replicate and jackknife set, as PATworks refits the whole pipeline; wave 8): samples, groups, moving-block and wild resampling, correlation/Procrustes alignment, percentile/basic/BC/BCa with jackknife, sup-t bands, OOB and jackknife+ predictions; resamples from one `mt19937ar` stream, not PATworks' mrg32k3a substreams (other draws for a seed); no Metadata/SampleMetadata, NJobs; selector steps (VIPSelector/SRSelector included) refused up front, GroupCenter and FittedImputer steps refused (UNSUPPORTED_PIPELINE) |
| `gridSearch` | partly ported | high | easy | JS `pw.gridSearch` over pipelines (preprocessing options, selector options refitted per fold — FoldPLS, IntervalPLS, CARS, MC-UVE, SPA, CovSel, rPLS through crossValidate's chain route — and components; pipelines ending with the wave-7 regressors, `knnRegression()`, `cls()` or `pacls()`, pls/pcr/mlr pipelines with orthogonal filters, and `predictionEnsemble` refitted per fold), named metrics or a callback, pooled or mean-fold, weights, record/error, refit; shared row-wise prefixes and component paths; at most 1000 candidates; no `Scoring="model"`, classifiers, `Groups` refusal (a warning), `Metadata`, `NJobs`; grid folds fit IKPLS 1 whatever the `pls()` algorithm (PATworks fits the candidate's own; about 4e-15 relative on beer), but the candidate's own with several responses and with rows without a reference (MissingY "omit": predicted, not scored; `bestCV.unscoredIds`), where candidates alike but for the count share a fit as well; NaN spectra for candidates that start with a FittedImputer or impute (missingX "em"), others recorded as failed with `errorId`; a candidate with a fold whose imputation did not converge is failed (`EM_NOT_CONVERGED`) unless `allowNonconvergedEM` (waves 9 and 10) |
| `imputedCrossValidate` | ported | low | easy | JS `pw.imputedCrossValidate`: every model of crossValidate, several responses and MissingY "omit" too, the imputer fitted per fold (crossValidate with the imputer first; "interpolate" along the axis, PATworks along the variable numbers); crossValidate's options, `splits` included (any makeSplits design, the imputer refitted per split; scoring, aggregation and weights on every design); groups that a design splits are warned of, as by crossValidate, not refused; the models of the folds are not returned |
| `intervalPLSSearch` | partly ported | high | easy | JS `pw.intervalPLSSearch` (the page's Model checks card uses it): windows of `Width`/`Step` or `PhysicalIntervals`, mandatory and excluded features, preprocessing fitted per fold on the full spectrum (`steps`, `preprocessingCandidates`; every step that keeps all variables, those that learn from the references or read the groups too), counts from one coefficient path, any regression scoring, pooled or mean-fold, ErrorAction, refit; exact IKPLS fits (no batched engines); fold ids only (no partial `Splits`), no `SampleWeights`, callback scoring, `NJobs`, PLS options other than `Scale`, `Work`/`Execution` reports, `Groups` leakage check (a warning) |
| `intervalSteps` | ported | medium | easy | JS `pw.intervalSteps`: one `selectFeatures` step per window (one or several widths, steps, `physicalIntervals`, mandatory and excluded features), 0-based variables |
| `multiIntervalPLSSearch` | partly ported | high | moderate | JS `pw.multiIntervalPLSSearch` (the page's Model checks card uses it): forward, backward and exhaustive combinations, `MinIntervals`/`MaxIntervals`, `ImprovementTolerance`, `StopOnNoImprovement`, `MaxCandidates`, refit; no `Strategy="genetic"` (MATLAB `randperm` stream: `NOT_PORTED`); otherwise the limits of `intervalPLSSearch` |
| `nestedValidate` | partly ported | high | easy | JS `pw.nestedValidate` with any search callback; outer folds from split options or `foldIds`; groups kept at both levels (default inner: leave one group out); `innerSplits` (InnerSplitsFcn) and inner `labels`/`foldIds` given for every original row and sliced (`foldIds` without a method: locks on the default kfold, as buildInnerSplits), inner designs by `pw.makeSplits` with the training rows' groups and the outer fold's seed; inner and outer designs must be partitions (time, holdout and repeated inner designs refused, NESTED_INNER_DESIGN); default inner k-fold on the port's stream; NaN spectra for candidates that fill them, the gaps passed on to `innerSplits`, a warning for an outer fit whose imputation did not converge (waves 9 and 10); several responses, scored by the mean over them or by a function of lists of rows, and matched by name in what the chosen model predicts; no Metadata/SampleMetadata |
| `nextReferenceSample` | ported | medium | easy | JS `pw.nextReferenceSample` (igs, gsx, gsy, specimen groups as lists or names of columns); without groups the specimen ids are 0-based rows |
| `parameterGrid` | ported | medium | easy | JS `pw.parameterGrid`; at most 1000 combinations |
| `permutationTest` | partly ported | high | moderate | JS `pw.permutationTest` with a pipeline template (selector steps refitted per fold and shuffle) or a workflow function, exchangeability blocks and groups (lists or names of columns), supplied orders; MATLAB `mt19937ar` row orders (`randperm` as sorted `rand`: four published outputs up to n = 10 reproduced, MATLAB not run); the values of several responses move in whole rows, in a template as in a function; at most 100000 shuffles; a template takes NaN spectra behind a leading FittedImputer, `missingX` "em" only inside a workflow function (PATworks takes both in a SpectralData, neither in a plain matrix) |
| `plsCVWorkflow` | excluded | low | easy | `pw.permutationTest` takes the pipeline itself as its template and prepares each fold once, which is what this function is for |
| `plsdaPathSearch` | partly ported | medium | easy | candidates x counts over fold ids, preprocessing refitted per fold, pooled or mean-fold, weights, ScoreTolerance, ErrorAction, refit; JS `pw.plsdaPathSearch`; scoring callbacks (explicit direction), `foldIds` and any `pw.makeSplits` design as `splits` (stratified, partial and repeated: testCounts, split predictions), `groups` check (GROUP_LEAKAGE), smoother, GroupCenter and FittedImputer candidates refitted on each split (NaN spectra behind the imputer; PATworks takes complete ones only); SPASelector, EPO and GLSW candidates refitted on each split (wave 10); the selectors and orthogonal filters that learn from a response refused (UNSUPPORTED_PIPELINE: they refuse class labels), and EISC without `constituentSpectra` and OPLEC (INVALID_STEP: they need a numeric response); no Metadata |
| `plsSelectionWorkflow` | ported | low | easy | JS `pw.plsSelectionWorkflow`; selectionStability fits it per subsample (PATworks' batched PLS1 route gives the same selections) |
| `randomSearch` | partly ported | low | easy | JS `pw.randomSearch` over gridSearch; the draw is on `mt19937ar` but not MATLAB's `randperm(n, k)`, so the candidates differ; `seed` is the draw's, `splitSeed` the folds'; NaN spectra and `allowNonconvergedEM` as in gridSearch (wave 9), and so several responses and rows without a reference |
| `reconstructScreenedPipeline` | excluded | low | easy | a `pw.screenPLS` or `pw.screenPLSDA` result keeps the steps of every recipe in `plan`, so any screened model is `pw.pipeline(...)` of its row and `pls()` or `plsda()` with its count |
| `sampleParameters` | ported | low | easy | JS `pw.sampleParameters`, PATworks' draws on `mt19937ar` |
| `screeningPlan` | ported | medium | easy | JS `pw.screeningPlan` (rows to filter, concatenate, extend); several steps as one option with `pw.stepChain` (PATworks: a Pipeline of steps), labelled by its steps joined with "+"; random mode draws from `mt19937ar`, not `mrg32k3a`: other pipelines than PATworks for the same seed |
| `screenPLS` | partly ported | high | moderate | JS `pw.screenPLS`: plans or stages (`pw.stepChain` options), every statistic, Pareto front, sweet spot, both choose rules, 1se, weights, elite pool, refit; one response; fold-id designs (`foldIds` too), `groups` (venetian folds over whole groups by default, GROUP_LEAKAGE for given folds that split one); the dataset's groups sliced per fold for GroupCenter, GLSW and selectors with `groupField`; nuisance spectra of EPO and GLSW; no repeated designs, Metadata, NJobs; random mode not PATworks' draw; no inspector or plots |
| `screenPLSDA` | partly ported | medium | moderate | JS `pw.screenPLSDA` on `dataset.classes`: plans or stages, every statistic, the balanced error's Pareto front and sweet spot, both choose rules, 1se, weights, elite pool with class labels, refit; folds stratified on the classes unless another design is asked for; fold-id designs only, as `screenPLS`; EPO and GLSW with their nuisance spectra and groups; a step that learns from a numeric response is refused before the first fit (PATworks fails its pipelines, or fits on numeric class codes); no repeated designs, Metadata, NJobs, inspector or plots |
| `selectAssayBatch` | ported | low | moderate | JS `pw.selectAssayBatch` (`poolIds` a list or the name of a column); clusters 0-based |
| `selectionStability` | partly ported | medium | easy | JS `pw.selectionStability` with any selector, resamples, groups, bands, errorAction, `metadata` (to every call; its xAxis kept, the dataset's axis by default) and `sampleMetadata` (sliced to each subset); random subsets are not MATLAB's `randperm(n, k)` draws |
| `stepGrid` | ported | medium | easy | JS `pw.stepGrid` (factory or step name, `filter`), equivalent Savitzky-Golay filters dropped |

## validation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `assessMethodPerformance` | ported | high | moderate | JS `pw.assessMethodPerformance` (study as columns, rows or the text of a CSV file, decimal commas too; ColumnMap; every limit, table and refusal); a workbook is saved as CSV first; IDs of a file stay as written ("01" is not "1"; MATLAB's `readtable` may take such a column for numbers), and `warnings` points two such out, and a column that is not read because its name differs in a capital; the precision does not depend on the unit (PATworks' `lsqnonneg` has a fixed tolerance and finds no variance in results of about 1e-6 and below); the intervals of the precision come from mt19937ar `rand` through the inverse normal (other draws than MATLAB's `randn` for the same seed); no InterruptFcn, no Version in the options |
| `assessSpectralPrecision` | ported | high | moderate | JS `pw.assessSpectralPrecision` (study as columns or rows, ColumnMap, join on dataset ids; a fitted pipeline or coefficients as Model; ByMaterial, SpectralIntervals); bootstrap normals as the inverse CDF of mt19937ar `rand` (other draws than MATLAB's `randn`); no study file names, Samples table or plotSpectralPrecision |
| `challengeModel` | ported | high | easy | JS `pw.challengeModel` (any fitted pipeline or correction with predict; T² and Q alarms with the model's own calibration rows); noise from mt19937ar blocks instead of mrg32k3a substreams (other draws than PATworks); no Metadata |
| `compareChallenges` | ported | medium | easy | JS `pw.compareChallenges` |
| `propagateSpectralUncertainty` | ported | medium | easy | JS `pw.propagateSpectralUncertainty` (any model with predict); one mt19937ar stream instead of mrg32k3a substreams (other draws; independent of MaxBatchRows); no Metadata |
| `writeMethodPerformanceReport` | partly ported | low | easy | JS `pw.writeMethodPerformanceReport` (`web/reports.js`): one page that holds everything, with PATworks' 14 CSV tables and settings.json inside it and beside it, as content to save; `title` is the port's own; no pictures yet (then `IncludePlots`), no .mat file |
| `writeModelReport` | planned, wave 13 | low | easy | package A12: the model's description, its diagnostics and the evidence of its cross-validation |
| `writePairedModelReport` | partly ported | low | easy | JS `pw.writePairedModelReport`: comparison.html and the CSV tables with PATworks' column names, as content; no PNG plots or .mat |
| `writeSpectralPrecisionReport` | partly ported | low | easy | JS `pw.writeSpectralPrecisionReport`: index.html, settings.json and the CSV tables, as content; no PNG plots or .mat |
| `writeValidationReport` | planned, wave 13 | low | easy | package A12: `pw.crossValidate` results have no FoldScores and Splits fields as PATworks' do |
| `methodPerformanceApp` | no page view yet | – | – | the numbers: `pw.assessMethodPerformance` |
| `plotChallenge` | no page view yet | – | – | the numbers: `pw.challengeModel` |
| `plotMethodPerformance` | no page view yet | – | – | the numbers: `pw.assessMethodPerformance` |
| `plotSpectralPrecision` | no page view yet | – | – | the numbers: `pw.assessSpectralPrecision` |

## metrics

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `accuracy / balancedAccuracy / confusionMatrix` | ported | medium | easy | SampleWeights, ClassOrder, numeric or text labels; JS `pw.accuracy`, `pw.balancedAccuracy`, `pw.confusionMatrix`, `pw.classificationScore` |
| `classificationReport` | ported | medium | easy | labels (not assigned included) and membership matrices; JS `pw.classificationReport` |
| `detectionPerformance` | ported | low | easy | JS `pw.detectionPerformance` (cohorts, specimens, no-calls, fixed or capped thresholds) |
| `evaluate / definition` | ported | core | easy | every regression metric, "rpd" and "rpdsep" included, with SampleWeights, scoring by group (pooled, equal-group, mean-group); one metric of a response matrix with its details (VectorAsSamples; Label, Denominator, ReferenceSD, PredictionError for the ratios) as `pw.evaluateMetric`; several responses by name in both, the mean and each (`perResponse`, `perOutput`); the classification metrics with SampleWeights and ClassOrder (JS `pw.evaluate` of class predictions, `pw.classificationScore`); definition complete, with the aliases "rpdc", "rpdcv", "rpdp" |
| `limitOfDetection` | ported | medium | easy | JS `pw.limitOfDetection` for fitted pls/pcr/mlr pipelines, every option (multiplier from alpha/beta, blanks, CV predictions, test set, legacy); one response; Metadata/BlankMetadata/TestMetadata have no counterpart: the datasets carry their rows' ids and groups, which is all the transform-time metadata a pipeline step of the port reads (the GroupCenter step, `pw.groupCenterStep`, reads the rows' groups; PATworks' XAxisInterpolator, LoadingSpaceStandardization and MetadataFunctionTransformer are not pipeline steps here; composites pass the rows' groups to their branches) |
| `matthewsCorrelation` | ported | medium | easy | Gorodkin's R_K, NaN when undefined, ClassMCC; JS `pw.matthewsCorrelation`, `pw.classificationScore` |
| `pairedClassifierComparison` | ported | low | easy | JS `pw.pairedClassifierComparison`: two tables of predictions, or two `crossValidate` results of `plsda()` with the dataset they ran on (`options.dataset` replaces SampleInfo; nestedValidate results not accepted) |
| `pairedModelComparison` | partly ported | high | easy | JS `pw.pairedModelComparison(dataset, a, b)` of crossValidate/nestedValidate results or predictions: summaries by specimen and batch, weights, cluster bootstrap on `mt19937ar` (PATworks' draws); a row for each of several responses; references from the dataset (both runs' references agree by construction); its report is `pw.writePairedModelReport`; no repeated or embargoed splits: `crossValidate({ splits })` results of designs that are not partitions (holdout, repeats, time windows) are refused (`PAIR_EVIDENCE` naming the design) |
| `randomizationTest` | ported | high | easy | exact and random sign patterns on MATLAB's `mt19937ar`, groups, loss, tail; JS `pw.randomizationTest`, several responses in `perResponse`; the page's van der Voet rule for the number of components uses it (tail left, whole groups) |
| `regressionStatistics` | ported | core | easy | all outputs, the RPD and ReferenceSD columns and the RPD interval row included; bootstrap on MATLAB's mt19937ar stream; replicates × responses × 9 at most 2^24 |
| `rpd` | ported | high | easy | JS `pw.rpd` (denominator "rmse" or "sep", weights, vectorAsSamples) with evaluate's details |
| `rmse / mse / mae / r2 / sep / slope / syx (via evaluate)` | ported | core | easy | with SampleWeights; several responses in `pw.evaluate` and `pw.evaluateMetric`; from PATworks' scale- and offset-stable moments (`agreementMoments`, Rust `agreement`) |
| `spectralDistance` | ported | medium | easy | JS `pw.spectralDistance`, all six methods |
| `trustworthiness` | ported | low | easy | `pw.trustworthiness(data, map, { numNeighbors })`, with the continuity; the map as coordinates, as the result of a `transform()`, or a fitted `tsne()` or `umap()`, which is judged in its own centred and scaled space. Refused too when data and map name other samples. No random numbers |

## featureSelection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `SRSelector` | partly ported | medium | easy | PLS1; JS `fitted.selectivityRatio()` on a `pls()` pipeline, and `pw.srSelector(fitted)` as a pipeline step (the model's regression vector, ratios of the rows reaching it; refused, FittedTemplate, as PATworks, by crossValidate of every pipeline kind, permutationTest, gridSearch, screenPLS (as a stage option), splitConformal and predictionEnsemble; before the regression models and, wave 10, the classifiers for fit and predict; alone in `fitSteps`); no PLS2/PLS-DA |
| `VIPSelector` | partly ported | high | easy | PLS1; JS `fitted.vip()` on a `pls()` pipeline, and `pw.vipSelector(fitted)` as a pipeline step (the model's VIP; refused, FittedTemplate, as PATworks, by crossValidate of every pipeline kind, permutationTest, gridSearch, screenPLS (as a stage option), splitConformal and predictionEnsemble; before the regression models and, wave 10, the classifiers for fit and predict; alone in `fitSteps`); no PLS2/PLS-DA |
| `CARSSelector` | ported | high | moderate | JS `pw.carsSelect`, `pw.carsSelector` (pipeline step; not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples` or `batchMonitor`); `groupField` names any column of the dataset, one for all steps of a pipeline; seeded draws are not PATworks' (MATLAB's `randperm(n, k)` is not reproduced: same distributions, other subsets); PATworks' faster fold-Gram engine is not needed for the same numbers: every fit is exact here |
| `CovSelSelector` | ported | medium | easy | pipeline step `pw.covSelSelector` (the dataset's response), refitted per fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines, `plsdaPathSearch`, `selectSamples` or `batchMonitor`); `pw.covSel` for several responses |
| `FoldPLSSelector` | partly ported | high | easy | pipeline step `pw.foldPLSSelector`, refitted in every fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples` or `batchMonitor`; in the deletion refit only in a branch, as in PATworks); vip, sr, coefficient, Threshold/TopK; PLS1 supporting model given as `supportModel: pls()`; no PLS-DA, RobustPLS or HuberPLS as supporting model, `ModelFactory` |
| `IntervalPLSSelector` | partly ported | high | easy | pipeline step `pw.intervalPLSSelector` (forward, backward, single), refitted in every fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples` or `batchMonitor`); `ModelOptions` takes `Scale` only; `components` as `Components` (a number is that count alone) |
| `MCUVESelector` | partly ported | medium | moderate | JS `pw.mcuveSelect`, `pw.mcuveSelector` (pipeline step; not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples` or `batchMonitor`); `groupField` as in CARS; seeded draws are not PATworks' (as CARS); several responses in Rust only; batched PLS1 not ported (exact fits) |
| `RecursivePLSSelector` | ported | medium | easy | pipeline step `pw.recursivePLSSelector`, refitted per fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines, `plsdaPathSearch`, `selectSamples` or `batchMonitor`); `pw.recursivePLS` with the weight path |
| `SPASelector` | ported | medium | easy | JS `pw.spaSelect`, `pw.spaSelector` (pipeline step, before every model and in `plsdaPathSearch`, `screenPLSDA` and `fitSteps`: it learns no response; in `batchMonitor` too) |

## outliers

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `DModX` | ported | high | easy | PCA, PLS, PLS2, PCR (with intercept); workset factor; JS `fitted.diagnostics()` |
| `HotellingT2` | ported | core | easy | prediction and calibration limits; PCA, PLS, PLS2, PCR (with intercept); JS `fitted.diagnostics()`; page outlier panel |
| `Leverage` | ported | medium | easy | PCA, PLS, PLS2, PCR (with intercept); in JS a column of `fitted.regressionInfluence()` for MLR, PCR and PLS |
| `QResiduals` | ported | core | easy | Jackson-Mudholkar, Box chi-square and percentile limits, PATworks' eigenvalue cutoff and scaling in extreme units; JS `fitted.diagnostics()`, whose `warnings` name an undefined limit (T² and DModX too); page outlier panel |
| `CooksDistance` | ported | high | easy | conditional and refit, Components, Threshold; MLR, PCR, PLS (one or more responses); JS `fitted.cooksDistance()` |
| `mccvOutlierMap` | ported | high | moderate | JS `pw.mccvOutlierMap` (a component count or a pipeline of any steps and pls/pcr/mlr; groups); splits from mt19937ar, not PATworks' mrg32k3a substreams (other splits for the same seed); steps that read the rows' groups get those of each split (PATworks passes the metadata of all rows, so such splits fail there); no NJobs, Metadata |
| `OneClassSVM` | planned, wave 14 | low | hard | package A14. No random numbers, checked by its optimality conditions |
| `scoreEllipse` | ported | medium | easy | one or two components, points; JS `pw.scoreEllipse()`; curve may start at another point (eigenvector signs) |
| `StudentizedResiduals` | ported | high | easy | PLS, one or more responses; JS `fitted.studentizedResiduals()` |

## diagnostics

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `latentDiagnostics` | ported | high | easy | PCA, PLS, PCR, RobustPCA and RobustPLS (these two with the whole robust covariance of the scores); JS `fitted.latentDiagnostics()`, of `pw.robustPca().fit()` too, raw `PcaModel.latentDiagnostics`; NaN in any cohort behind a leading FittedImputer, as PATworks; old name in PATworks: `inspector.latentDiagnostics` |
| `modelContributions` | ported | high | easy | JS `fitted.modelContributions()` of pls() and pcr() (with intercept) pipelines, of `pw.pca()` models and of one class of a simca() pipeline (`{ class }`, ClassRequired / UnknownClass); a class given to a pls() or pcr() pipeline or a `pw.pca()` model is INVALID_OPTION with PATworks' ClassOption id; old name in PATworks: `inspector.modelContributions` |
| `plsInnerRelations` | partly ported | medium | easy | JS `fitted.plsInnerRelations()`, all four YScoreMode, every PLS Algorithm; PLS1 only (no several responses); old name in PATworks: `inspector.plsInnerRelations` |
| `regressionInfluence` | ported | high | easy | conditional and refit with RefitRows; MLR, PCR, PLS; no NJobs or metadata; JS `fitted.regressionInfluence()`; old name in PATworks: `inspector.regressionInfluence` |
| `sampleDiagnostics` | ported | core | easy | PLS, PCR, PLS-DA (class `response`, Class and PredictedClass columns), KernelPLS (feature-space leverage, studentized residual) and RobustPLS (score and orthogonal distances, standardized residual, the places of the robust outlier maps); ids instead of SampleID/Occurrence, no Unavailable tables; JS `fitted.sampleDiagnostics()` |
| `sampleDiagnosticsSupport` | excluded | low | easy | tells which columns of `sampleDiagnostics` a model has; `fitted.sampleDiagnostics()` itself refuses other models with a typed error, and leaves empty what a model does not have |
| `summarizeWorkflow` | partly ported | medium | easy | JS `pw.summarizeWorkflow(fitted, calibration, { test, crossValidation, groups, confidence })` of pls/pcr/mlr and plsda() pipelines: model (with PATworks' Algorithm), data, calibration / CV / test metrics with RPD from the shared metrics (RPDLabel, RPDDenominator, ReferenceSD, RPDPerOutput, NumSamples), the outlier triage of pls() from sampleDiagnostics (GroupCenter pipelines included: the rows' groups), the warnings and JSON text; no explained variance of PLS, no other estimators, no Metadata (the augmenter warning cannot arise: pipelines refuse augmenters); old name in PATworks: `inspector.summarizeWorkflow` |

## monitoring

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `movingBlockSD` | ported | high | easy |  |
| `alignMeasurements` | ported | high | easy | JS `pw.alignMeasurements`; numbers or Dates as times, no durations |
| `BatchMonitor` | ported | high | easy | JS `pw.batchMonitor`, with any steps that learn no reference values before it and a spectrum-by-spectrum stream; axis checked by equality (no FeatureSchema units) |
| `kalmanFilter` | ported | medium | easy | JS `pw.kalmanFilter`, `pw.kalmanStream`; F(dt), Q(dt) as JavaScript functions |
| `kalmanModel` | ported | medium | easy | JS `pw.kalmanModel` |
| `kernelTwoSampleTest` | ported | medium | easy | JS `pw.kernelTwoSampleTest`; permutation subsets drawn by a partial Fisher-Yates shuffle on mt19937ar (MATLAB's `randperm(s, n, k)` is unpublished): same null distribution, other draws |
| `replayReferenceRun` | partly ported | medium | easy | JS `pw.replayReferenceRun` (tables as rows or columns, numeric or Date clocks, 0-based rows, components and channels): every option but `SpectralWindow` above 1 (MATLAB's `smoothdata` LOESS, refused); the CLS library fit is its own least-squares projector; no `LibraryModel` object; `traceRunPrediction` not ported |
| `ResidualControlChart` | ported | high | easy | JS `pw.residualControlChart`, with a check-by-check stream |
| `traceRunPrediction` | excluded | low | easy | filters a `pw.replayReferenceRun` result, whose `predictions`, `calibrations` (with their `assayIds`) and `assays` already hold everything it returns |
| `variogram` | ported | medium | easy | JS `pw.variogram`, every option; one series per column |

## adaptation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `CanonicalCorrelationTransfer` | ported | medium | easy | `NumComponents`, `NumCanonical`, rank-deficiency warning; JS `pw.canonicalCorrelationTransfer()` (a transfer method); refuses a fit without the primary standards |
| `checkMetadataFunction` | ported | low | easy | JavaScript `pw.checkMetadataFunction`; the 13 chemotools reference cases |
| `DirectStandardization` | ported | high | easy | `BackgroundCorrection`; JS `pw.directStandardization().fit({ primary, secondary })`; refuses a fit without the primary standards (PATworks: identity) |
| `DynamicOrthogonalProjection` | ported | medium | easy | `KernelScale` or Silverman's rule; JS `pw.dynamicOrthogonalProjection().fit({ primary: calibration, secondary: new samples })` |
| `LoadingSpaceStandardization` | partly ported | medium | easy | JS `pw.loadingSpaceStandardization()`: every option but `TemperatureField` (temperatures passed per call); not a pipeline step, so not refitted inside cross-validation folds (a step that reads a column of `dataset.samples` comes in wave 12) |
| `MetadataFunctionTransformer` | partly ported | medium | easy | JavaScript `pw.metadataFunction` (your function, or the four helper names; `Validate`); not a pipeline step (one that reads a column of `dataset.samples` comes in wave 12) |
| `PiecewiseDirectStandardization` | ported | core | easy | every option, double-window pooling, through-origin maps, the unstable-window warning; coefficients always in band form (`Storage` recorded only) |
| `PiecewiseSpectralRegistration` | ported | medium | easy | JS `pw.piecewiseSpectralRegistration()`: `register` with statuses and candidates, `transform` strict; not a pipeline step |
| `SpectralRegistration` | ported | medium | easy | JS `pw.spectralRegistration()`, MATLAB's `fminbnd` ported; `register` with shifts; not a pipeline step |
| `SpectralSpaceTransform` | ported | high | easy | `WithMean`, `WithStd`; JS `pw.spectralSpaceTransform()` |
| `subtractReference / divideByReference / scaleByFactor / addOffset` | ported | medium | easy | JavaScript (`pw.subtractReference` and the like) on datasets, and as helper names of `pw.metadataFunction` |
| `TransferOrthogonalProjection` | ported | medium | easy | `Basis` means or differences; JS `pw.transferOrthogonalProjection()` (a transfer method); refuses a fit without the primary standards |
| `XAxisInterpolator` | ported | high | easy | linear, cubic (not-a-knot), pchip, fills, descending and per-row axes; JS `pw.interpolateAxis`; no `NJobs` |

## io

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `readJCAMP` | ported | high | easy | `pw.datasets.fromJCAMP` (`web/jcamp.js`); the page opens JCAMP-DX files with a reference table |
| `readSPC` | ported | high | easy | `pw.datasets.fromSPC` (`web/spc.js`); the page opens SPC files with a reference table, the script cell hands them to scripts as bytes |
| `FeatureSchema` | ported | high | easy | `pw.featureSchema()`: strict or reorder, axisTolerance, names, axis and units; a fitted object with transform and transformMetadata, not a pipeline step (datasets carry axis and unit; names and per-variable units through metadata); NaN passes fit and transform unchanged |
| `importSpectra` | ported | high | easy | `pw.datasets.importSpectra` (async): one file, the reader by extension or `method` (jcamp, spc, opus, mrspectra, table, text: a tidy table told from a plain numeric matrix by its header, CSV or `.xlsx`), MissingVariables after JCAMP-DX/SPC/OPUS, the Metadata overlay, SortByTime, MaxBytes, the retired engine, SHA-256 in `source.import`; returns a Dataset; the page opens the five instrument formats, tables and workbooks from code only |
| `exportModel / exportBundle` | partly ported | high | moderate | `pw.exportModel`, `pw.exportBundle` (in PATworks since 432f9a3): PLS, PCR and MLR pipelines as Python source after SNV, MSC, SavGol, NorrisWilliams, MeanFilter, MeanCenter, Standard/Pareto/Vast/BlockScaler, GroupCenter (centroid), Range/IndexSelector, every fitted selector and a leading FittedImputer; T², Q and leverage limits (`limitMethod`: those of `diagnostics()` for a new spectrum, or percentiles of the calibration rows), manifest, probes and verify.py, the training-data guard, the refusal of a PLS whose imputation did not converge (`allowNonconvergedEM`); returned as text, not written to disk. A PLS of several responses gives an output for each (ExportBundleTest's own case of two); their names are in the report and in no file. Not yet scheduled: Java, PCA, SVR, SVM and LS-SVM, EMSC, EISC, PQN and the other row steps, FeatureSchema alignment |
| `readMRSpectra` | ported | medium | easy | `pw.datasets.fromMRSpectra` (`web/mrspectra.js`): `{ name, bytes, json }` per file, MissingVariables; opened by the page with its sidecar and a reference table |
| `readOPUS` | ported | high | easy | `pw.datasets.fromOPUS` (`web/opus.js`): Block, SingleChannel, timestamps, every block and parameter section in `source`; opened by the page (the automatic block) with a reference table, handed to scripts as bytes |
| `readTable` | partly ported | core | easy | `pw.datasets.fromTable` (CSV/TSV/TXT text, `web/table.js`) and `pw.datasets.fromXLSX` (`.xlsx`/`.xlsm` workbooks, `web/workbook.js`, a named or numbered sheet): SpectraColumns, SampleIDColumn, ResponseColumns (one or several, with one unit or one for each), MetadataColumns, Role and group columns, every other column in `dataset.samples`, dates as ISO text, TRUE/FALSE-only spectrum and response columns refused (MATLAB logical). Missing: no MATLAB table input (no such thing in JS) or legacy `.xls` |

## detection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `applyTargetDetection` | ported | low | moderate | JS `pw.applyTargetDetection` (`web/imaging.js`): the model or the whole result of `pw.iterativeTargetDetection`, also read from JSON; Mask, Axis and AxisUnits. Results saved by PATworks before its models had a FormatVersion are not read |
| `fitNetAnalyteSignal / applyNetAnalyteSignal` | ported | medium | easy | JS `pw.fitNetAnalyteSignal` (a plain-data model, axis recorded from datasets), `pw.applyNetAnalyteSignal` |
| `iterativeTargetDetection` | ported | low | moderate | JS `pw.iterativeTargetDetection` (`web/imaging.js`): one row per pixel with imageSize; Mask, TargetNames, Axis and AxisUnits, ClutterComponents, Method, MaxCondition, LowThreshold, HighThreshold, Confidence, MaxIterations. The model is plain data. The deprecated aliases (QConfidence, XAxis, TerminationReason) are left out |
| `scoreTargetTiles` | ported | low | moderate | JS `pw.scoreTargetTiles` (`web/imaging.js`): imageSize, TileHeight, Sink (rows from 0, and a tile with the numbers of its pixels), Mask, Axis and AxisUnits. Results per pixel, in the order of the spectra, instead of maps |
| `spectralSimilarity` | ported | medium | easy | JS `pw.spectralSimilarity` (`web/imaging.js`): SAM, GSAM and ACE of any spectra against any targets, Clutter, Regularization; Center, UndefinedSamples and UndefinedTargets in the result. `pw.spectralDistance` covers distances between spectra |
| `StreamingRX` | ported | low | easy | JS `pw.streamingRx` (`web/imaging.js`): NumProjections, WarmupLines, Momentum, UpdateLimit, Regularization, Seed; `score(lines, { imageSize })` gives the distances and the next detector, with Mean, Covariance, Projection and LinesSeen. The projection of a seed is drawn as MATLAB documents its generator, not compared with it |
| `unmixSuccessiveProjection` | ported | low | moderate | JS `pw.unmixSuccessiveProjection` (`web/imaging.js`): one row per pixel, column by column of the image, with imageSize; Mask, MaxIterations, Tolerance, TileSize. Pixel numbers from 0. `pw.mcr` resolves mixtures without pure pixels |

## multiway

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `MLPCA` | ported | low | moderate | `pw.mlpca()`: `fit(X, standardDeviations)`, transform, inverseTransform, reconstruct, diagnostics; no random numbers. No pipeline step, as in PATworks: a pipeline has no place for the standard deviations. The solves run one after the other (no `NJobs`) |
| `MultiwayPCA` | ported | medium | easy | `pw.multiwayPCA()`: PATworks' unfolding, centred full-SVD PCA, transform, inverseTransform, diagnostics; arrays in C order |
| `NPLS` | ported | low | moderate | `pw.npls()`: every option of PATworks, one or several responses, three modes or more; `fit(array, Y)` and `crossValidate(array, Y, ...)` on arrays `{ data, shape, labels }`, and with `featureShape` a model of every pipeline route for one response. A gap must be filled first, as in PATworks |
| `PARAFAC` | ported | low | moderate | `pw.parafac()`: every option of PATworks (it has no constraints), NaN by `missingX: "em"`; core consistency is added. Arrays `{ data, shape, labels }` in C order, three modes or more |
| `Tucker` | ported | low | moderate | `pw.tucker()`: HOSVD and HOOI with every option of PATworks, NaN by `missingX: "em"`; the same arrays |

## augmentation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `AddNoise` | ported | medium | easy | `pw.augmentation.addNoise`; Gaussian draws by the polar method (NumPy's legacy normals), not MATLAB's Ziggurat; exponential and Poisson noise are MATLAB's draws |
| `Augmenter (base) + seedGlobalRandomState` | ported | low | moderate | PATworks' internal RandomState as `pw.augmentation.randomState`: MATLAB's mt19937ar stream (rand bit for bit), getState/setState, the draws; `pw.augmentation.augment()` stacks copies with ids; augmenters are not pipeline steps |
| `BaselineShift` | ported | low | easy |  |
| `FractionalShift` | ported | low | easy | every padding mode; MATLAB's spline |
| `GaussianBroadening` | ported | low | easy | kernel radius at most 10^6 points |
| `IndexShift` | ported | low | easy |  |
| `ScatterShift` | ported | medium | easy | Order at most 64 |
| `SpectrumScale` | ported | low | easy |  |

## doe

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `asca` | ported | medium | easy | `pw.doe.asca`: one or two crossed factors; scores and loadings with the PCA's sign convention |
| `design` | ported | low | moderate | `pw.doe.design`: all seven families, blocks, whole plots, forced and centre runs, `constraint`. Fractional factorial, central composite, Box-Behnken and D-optimal are own code from the literature (MATLAB's Statistics Toolbox in PATworks). Not compared with MATLAB; see README, Differences |
| `designSpaceMC` | ported | low | moderate | `pw.doe.designSpaceMC`: same method, other draws than MATLAB's `mrg32k3a`; misspelled `fixedValues` are refused |
| `desirability / optimizeCandidates` | ported | low | easy | `pw.doe.desirability`, `pw.doe.optimizeCandidates` (constraint as a function of row objects) |
| `FactorSchema` | ported | low | easy | `pw.doe.factorSchema`: encode, decode, toStruct; tables as row objects or columns |
| `fitResponseSurface / ResponseSurfaceModel` | ported | low | moderate | `pw.doe.fitResponseSurface`, `predict` with mean and prediction intervals |
| `joinSpectra / planRunSheet / exportPlan` | ported | low | easy | `pw.doe.joinSpectra`, `pw.doe.planRunSheet`, `pw.doe.exportPlan` (CSV or JSON text; nothing written to disk) on plans of `pw.doe.design` or the caller's own (fields left out are filled in as design does without randomisation) |
| `modelMatrix / diagnostics` | ported | low | moderate | `pw.doe.modelMatrix`, `pw.doe.diagnostics` of a plan { schema, physicalRuns, model, terms } |

## compose

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `ColumnTransformer` | ported | – | – | a pipeline step, `pw.columnTransformer([[name, step, columns], …], { remainder, prefixFeatureNames })`: a branch is a step, a list of steps, "passthrough" or "drop", and may hold composites; columns by 0-based index, mask, axis range (the port's own) or, behind a step that computes features, name; everything that learns is refitted per fold on every route that refits whole pipelines, and a fitted pipeline names each feature with its branch, column and wavelength (its `features`); Metadata.Branches is given as the options of a branch's steps; names given with the data are not taken, a dataset has wavelengths |
| `FeatureUnion` | ported | – | – | a pipeline step, `pw.featureUnion([[name, step], …], { prefixFeatureNames })`: the outputs of every branch on all columns, side by side; the rest as `ColumnTransformer` |
| `MatlabEstimator` | excluded | – | – | wraps the SVM and tree functions of MATLAB's Statistics and Machine Learning Toolbox |

## explain

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `accumulatedLocalEffects` | ported | – | – | `pw.accumulatedLocalEffects(model, dataset, { feature, edges, numBins, ... })`: every option but Metadata, and its limit of 128 bins; the feature counts from 0; `onProgress`; two calls of the model in all, where PATworks makes two per bin, with as many predictions; where the quantiles fall is worked out in whole numbers and not rounded, so that for some numbers of rows and bins a value at an edge is in the bin after it, where PATworks' formula puts it in the one before |
| `mathworksAvailable` | excluded | – | – | asks whether MATLAB's own explainers are installed |
| `mathworksExplain` | excluded | – | – | calls MATLAB's own `shapley` and `lime` explainers; `pw.permutationShapley()` is there |
| `partialDependence` | ported | – | – | `pw.partialDependence(model, dataset, { feature, grid, numGridPoints, ... })`: every option but Metadata, and its limit of 128 values; the feature counts from 0; `onProgress`; as in PATworks one variable, never a group; the places of the quantiles as in `accumulatedLocalEffects` |
| `permutationImportance` | ported | – | – | `pw.permutationImportance(model, dataset, { variableGroups, numRepeats, seed, ... })`: every option but Metadata; columns count from 0, and a group may be a range `{ start, end }` on the axis; the reference values are those of the dataset, or `reference`; `onProgress`; the row orders are MATLAB's documented method on the same stream, compared with published output for up to 10 rows only |
| `permutationShapley` | ported | – | – | `pw.permutationShapley(model, dataset, background, { variableGroups, numPermutations, seed, ... })`: every option but Metadata, and its limits (32 spectra, 64 of the background, 32 groups, 512 permutations); columns count from 0, and a group may be a range `{ start, end }` on the axis; `onProgress`; many coalitions go to the model in one call, so Work.PredictionCalls is smaller than in PATworks and PredictionRows the same; the group orders are MATLAB's documented method on the same stream, compared with published output for up to 10 groups only |
| `plotImportance` | no page view yet | – | – | its numbers are there: `pw.permutationImportance()` and `pw.permutationShapley()` |
| `PredictionGateway` | ported | – | – | `pw.predictionGateway(model, { response, classLabel, predictionType })`: the one output to explain, of any fitted model or a function of a dataset; `response` counts from 0; Metadata is not there, as a dataset carries its axis, groups and columns; discriminantAnalysis() has a class score too, its posterior, where PATworks asks for a function |

## report

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `calibration` | planned, wave 13 | – | – | package A12; the page exports tables only (`index.html#export-panel`) |
| `classification` | planned, wave 13 | – | – | package A12 |
| `Report` | planned, wave 13 | – | – | package A12 |

## datasets

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `load` | partly ported | – | – | `pw.datasets.load("beer")` and `load("iris")`, the name in any case; for every other study it says which function gives it, as with `loadCoffee`, or why it is not on this page and which file of PATworks it is (`web/example-studies.js`). `load("tablets", { file })` makes the dataset of your own copy, which must have the SHA-256 of PATworks' file; so do barley, straw and glucose. `tools/check_own_studies.mjs` compares them with load.m written in Python and with PATworks' tests. `tools/check_glucose.mjs` runs glucose as b882c28 loads it, 728 spectra of 37 batches; missing as a dataset: corn, which has four responses (package A8; `SEVERAL_RESPONSES` until then); `loadStudy` gives its arrays from your own copy |
| `loadBjerringGranules` | ported | – | – | `pw.datasets.loadBjerringGranules(files)`, the four MAT files of your own copy by name. Two datasets with the same vials, `ambient` and `controlled`, where PATworks has a table of vials, two matrices and an axis; without `SourceFolder`. Held to PATworks' `GranuleViewsTest.m`; the real files against a Python version of the function (`tools/check_own_studies.mjs`) |
| `loadCoffee` | ported | – | – | `pw.datasets.loadCoffee()`. One dataset with the spectra and the countries as classes (`className` "Origin"), where PATworks gives two tables, or a matrix with `Output`; its `info` is in the dataset and in `source`. The page fetches it when it is asked for (1 MB), and no offline copy has it. As in PATworks, `load` and `loadStudy` refuse the name; here they say which function gives it. Held to `DatasetsTest.m`, to the files of chemotools by SHA-256 and to what NumPy reads in them (`tools/check_example_studies.mjs`) |
| `loadFermentationTest` | ported | – | – | `pw.datasets.loadFermentationTest()`. `{ spectra, hplc, aligned: false }`: the spectra as a dataset without a response, and the HPLC samples as a table with their own times, where PATworks gives two tables, or two matrices with `Output`; its `info` is in the two and in `spectra.source`. As in PATworks nothing pairs them; `source.notes` says what chemotools tells of the time between two spectra, and that the last three are empty. The page fetches it when it is asked for (6.3 MB), and no offline copy has it. As in PATworks, `load` and `loadStudy` refuse the name; here they say which function gives it. Held to `DatasetsTest.m`, to the files of chemotools by SHA-256 and to what NumPy reads in them (`tools/check_example_studies.mjs`) |
| `loadFermentationTrain` | ported | – | – | `pw.datasets.loadFermentationTrain()`. One dataset with the spectra, the axis and the glucose, where PATworks gives two tables, or a matrix with `Output`; its `info` is in the dataset and in `source`. The units are those of chemotools' tutorial: the files state none. As in PATworks, `load` and `loadStudy` refuse the name; here they say which function gives it. Held to `DatasetsTest.m`, to the files of chemotools by SHA-256 and to what NumPy reads in them (`tools/check_example_studies.mjs`) |
| `loadStudy` | ported | – | – | `pw.datasets.loadStudy("beer")` and `loadStudy("iris")`; the other six, with the tensor of dorrit, from your own copy: `loadStudy("dorrit", { file })`, which must have the SHA-256 of PATworks' file. Held to `PublicStudiesTest.m` and to what SciPy reads (`tools/check_own_studies.mjs`). Without `Provenance` and `SourceFile`; `splitDescription` is in words of this page |

## utils

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `allDisplays` | excluded | – | – | lists the MATLAB classes and functions that have a counterpart in the Python package chemotools |
| `allEstimators` | excluded | – | – | lists the MATLAB classes and functions that have a counterpart in the Python package chemotools |
| `allFunctions` | excluded | – | – | lists the MATLAB classes and functions that have a counterpart in the Python package chemotools |

## plot

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `biplot` | no page view yet | – | – | the numbers: `pw.pca` |
| `blandAltman` | no page view yet | – | – | the page plots residuals against the measured value only |
| `bootstrap` | no page view yet | – | – | the numbers: `pw.bootstrapPLS`, `pw.bootstrapPCA` |
| `candidates` | page view in part | – | – | `index.html#chart-grid-pls`, `index.html#chart-grid-pcr`: one cross-validation curve per preprocessing chain, the selected one thicker, each with its component count marked (`index.html#grid-table` lists them); missing: candidates of your own, the result of `pw.plsPathSearch` or `pw.gridSearch`, a tolerance line |
| `classScores` | no page view yet | – | – | the Coomans plot; the numbers: `pw.simca` |
| `coefficients` | page view | – | – | `index.html#chart-coef`: PLS and PCR |
| `comparison` | no page view yet | – | – | the numbers: `pw.pairedModelComparison` |
| `confusion` | page view | – | – | `index.html#class-confusion-cv`, `index.html#class-confusion-test`: PLS-DA, counts |
| `contributions` | no page view yet | – | – | the numbers: `fitted.modelContributions()` |
| `correlation` | no page view yet | – | – | nor a function for its numbers |
| `correlationLoadings` | no page view yet | – | – | nor a function for its numbers |
| `cvCurve` | page view | – | – | `index.html#chart-rmse` (RMSEC and RMSECV), `index.html#chart-class-cv` (PLS-DA) |
| `cvSchemes` | no page view yet | – | – | the designs themselves: `pw.makeSplits` |
| `designSpace` | no page view yet | – | – | the numbers: `pw.doe.fitResponseSurface`, `pw.doe.designSpaceMC` |
| `distances` | page view in part | – | – | T² and Q of every sample as one map (`index.html#chart-outliers`) and as columns with Cook's distance (`index.html#table-diagnostics`); per spectrum in order for a new sequence (`monitor.html#chart-tq`); no bars per calibration sample |
| `effects` | no page view yet | – | – | its numbers are there: `pw.partialDependence()` and `pw.accumulatedLocalEffects()` |
| `embedding` | no page view yet | – | – | its maps are there: `pw.tsne()` and `pw.umap()` |
| `importance` | page view in part | – | – | VIP of one variable at a time, when you point at `index.html#chart-coef`, and of all in the CSV export; not drawn; no selectivity ratio (`fitted.selectivityRatio()`) |
| `innerRelation` | no page view yet | – | – | the numbers: `fitted.plsInnerRelations()` |
| `intervals` | no page view yet | – | – | the numbers: `pw.splitConformal` |
| `landscape` | no page view yet | – | – | a general colour map of a matrix |
| `loadings` | no page view yet | – | – | the PCA loadings are only a CSV export; the numbers: `pw.pca` |
| `loadingsHeatmap` | no page view yet | – | – | the numbers: `pw.pca` |
| `multiwayLoadings` | no page view yet | – | – | the numbers: `factors` of `pw.parafac`, `pw.tucker` and `pw.npls`, one matrix per mode with its labels |
| `outlierMap` | page view | – | – | `index.html#chart-outliers`: PLS and PCR, with both 95 % limits |
| `permutation` | page view | – | – | `index.html#chart-perm`: histogram with the observed value; the p-value is in the text, the critical value is not drawn |
| `pipeline` | no page view yet | – | – | the page describes the chain in words only |
| `Plot` | page view | – | – | the object every PATworks plot returns; the page draws with `plot.js#Chart`. A function of `pw.plots` gives plain data in its place: `tables` (its `Data`), `info` and what to draw, which `plot(figure)` draws in the script cell. Names and units come from the data: options that only write another label or place the window (`YLabel`, `Axis`, `Labels`, `Parent`, `Visible`, …) are refused by name, `title` and `subtitle` are taken |
| `predicted` | ported | – | – | `pw.plots.predicted`: predicted against reference values of any fitted regression, of a cross-validation, or of predictions of your own, several sets in one figure, with the line of equal values and RMSE, SEP, bias, R², slope, Syx and SD/RMSE of each. A dataset with calibration and test samples is split into its two sets; the names of sets are the keys of an object, in place of `Names` and `Predictions`; one response. In the page: `index.html#chart-predicted`, with RMSE, RPD, R² and bias in the tiles above, and SEP of the test set (`index.html#tile-sep`) |
| `preprocessing` | page view in part | – | – | `index.html#view-raw`, `index.html#view-model` switch `index.html#chart-spectra` between the raw spectra and those after the last step; not after each step |
| `regions` | page view in part | – | – | `index.html#chart-ipls`: the chosen intervals of interval PLS, as bars of RMSECV, not over a spectrum; other selectors are not on the page |
| `residuals` | page view in part | – | – | `index.html#chart-residuals`: against the measured value; not against prediction, order or time |
| `scores` | ported | – | – | `pw.plots.scores`: the samples on any two components of `pls()`, `pcr()`, `plsda()`, `kernelPls()`, `huberPls()` or `pw.pca()`, coloured by the response, a part of the study, a class, a batch, a column or values of your own, with the T² limit for a new sample (`pw.scoreEllipse`), and which lie outside. PLS-DA says its share of X alone; `huberPls()` keeps no scores of its calibration, so it needs the samples and has no limit. In the page: `index.html#chart-scores` (PCA, any two of its first six components, coloured by the response, the class or a column of the file) and `index.html#chart-class-scores` (PLS-DA), both without the limit |
| `scree` | page view in part | – | – | `index.html#table-lv`: cumulative X and y variance of PLS and PCR, as a table; not drawn, and not for the PCA |
| `screening` | no page view yet | – | – | the numbers: `pw.screenPLS`, `pw.screenPLSDA` |
| `searchPath` | no page view yet | – | – | the numbers: `pw.plsPathSearch`, `pw.gridSearch`, `pw.screenPLS`, `pw.screenPLSDA` |
| `shapley` | no page view yet | – | – | its numbers are there: `pw.permutationShapley()` and `pw.permutationImportance()` |
| `spectra` | ported | – | – | `pw.plots.spectra`: every spectrum, coloured by the response, a part of the study, a class, a batch, a column or values of your own, or the mean of each group with ± 1 SD (n − 1), and ranges to shade; of more than 200 spectra (`maxLines`) so many are drawn, evenly spread, with the mean ± SD of all, where PATworks draws every one. In the page: `index.html#chart-spectra`, coloured by the response, the class or a column of the file (*Colour by*) |
| `splits` | page view in part | – | – | `index.html#batch-card`: for a study with batches, which batches train and which are held out in every fold, with a batch on both sides outlined; by batch, not by sample; missing: studies without batches (there the fold of each sample is a column of the predictions CSV), repeats and gaps |
| `stability` | no page view yet | – | – | the numbers: `pw.selectionStability` |
| `trajectory` | page view in part | – | – | `monitor.html#chart-pred`, `monitor.html#chart-ewma`, `monitor.html#chart-cusum`: one sequence at a time, not one line per batch |
| `transfer` | page view in part | – | – | `index.html#chart-transfer`: one transfer standard at a time, before and after; no mean difference along the axis |
| `tuning` | no page view yet | – | – | the numbers: `pw.gridSearch` |

## plotting

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `addConfidenceEllipse` | ported | – | – | `pw.plots.scores(…, { ellipse: "group" })` draws one around each group, by its mean and covariance and the chi-square radius √(−2 ln(1 − `confidence`)), and gives its numbers in `info.ellipses`; the radius is given as a confidence, not as `NStd`. The limit for a new sample is another: `pw.scoreEllipse` |
| `annotatePoints` | page view in part | – | – | names the selected sample in `index.html#chart-spectra` and samples with a Cook's distance above 4/N in `index.html#chart-diagnostics`; other charts name a sample when you point at it |
| `BasePlot` | page view | – | – | base class of the older plots; the page draws with `plot.js#Chart` |
| `calculateYLimForXLim` | page view | – | – | the y range fits what is shown (`plot.js#padded`); `index.html#view-model` shows the window alone |
| `DetectionPerformancePlot` | no page view yet | – | – | ROC and precision-recall curves; the numbers: `pw.detectionPerformance` |
| `Display` | page view | – | – | interface of the older plots; the page draws with `plot.js#Chart` |
| `DistancesPlot` | page view in part | – | – | as `plot.distances`: `index.html#chart-outliers`, `index.html#table-diagnostics` |
| `ExplainedVariancePlot` | page view in part | – | – | as `plot.scree`: `index.html#table-lv`, not drawn |
| `FeatureSelectionPlot` | page view | – | – | `index.html#chart-spectra` shades the excluded ranges and dims what lies outside the window |
| `getColorsFromLabels` | page view | – | – | one colour and shape per class, or per entry of a column with up to eight: `index.html#class-legend-spectra`, `index.html#class-legend-pca` |
| `InfluenceExplorer` | page view in part | – | – | `index.html#chart-outliers` linked with `index.html#chart-spectra` by selecting a sample; no contributions |
| `InnerRelationsPlot` | no page view yet | – | – | the numbers: `fitted.plsInnerRelations()` |
| `isDisplayable` | page view | – | – | tests for the `Display` interface; the page has one chart class, `plot.js#Chart` |
| `LatentDiagnosticsPlot` | page view in part | – | – | `index.html#chart-outliers` at the component count chosen with `index.html#lv`; no T² and Q over the counts (`fitted.latentDiagnostics()`) |
| `linkSelections` | page view | – | – | a sample selected in one chart is selected in all: `index.html#selection-text` |
| `LoadingsPlot` | no page view yet | – | – | the PCA loadings are only a CSV export; the numbers: `pw.pca` |
| `OutlierTriagePlot` | page view in part | – | – | `index.html#table-diagnostics`: T², Q, Cook's distance and the triage of every sample, sortable; `index.html#chart-outliers` draws T² against Q without the triage; missing: the map with the samples coloured by their triage and sized by Cook's distance, and its 3-D view |
| `plotBootstrapCI` | no page view yet | – | – | the numbers: `pw.bootstrapPLS`, `pw.bootstrapPCA` |
| `plotCVSplits` | page view in part | – | – | `index.html#batch-card`: for a study with batches, which batches train and which are held out in every fold, with a batch on both sides outlined; by batch, not by sample; missing: studies without batches (there the fold of each sample is a column of the predictions CSV), repeats and gaps |
| `plotDesignSpace` | no page view yet | – | – | the numbers: `pw.doe.designSpaceMC` |
| `plotMCCVOutliers` | no page view yet | – | – | the numbers: `pw.mccvOutlierMap` |
| `plotPairedModelComparison` | no page view yet | – | – | the numbers: `pw.pairedModelComparison` |
| `plotPLSComponentSelection` | page view in part | – | – | `index.html#chart-grid-pls` and `index.html#chart-grid-pcr` draw one curve per chain of the page's fixed list, with the best and the selected one marked; `index.html#chart-rmse` draws RMSEC and RMSECV of the chain in use; missing: the result of a search run in a script (`pw.plsPathSearch`, `pw.plsdaPathSearch`) |
| `plotRegressionResiduals` | page view | – | – | `index.html#chart-residuals`: cross-validation, excluded and test samples |
| `plotResidualControlChart` | page view | – | – | `monitor.html#chart-ewma`, `monitor.html#chart-cusum` |
| `plotSpectralRegistration` | no page view yet | – | – | the numbers: `pw.spectralRegistration` |
| `plotTargetDetection` | no page view yet | – | – | the engine has the results (`pw.iterativeTargetDetection`); the map of the calls is not drawn yet |
| `PredictedVsActualPlot` | ported | – | – | as `plot.predicted`: `pw.plots.predicted`, coloured by a class, a batch or a value where it shows one set; missing: `ColorMode`: at most ten whole numbers are always groups. In the page: `index.html#chart-predicted` |
| `QQPlot` | no page view yet | – | – | nor a function for its numbers |
| `RegressionInfluencePlot` | page view in part | – | – | `index.html#chart-diagnostics`: studentized residual against leverage, with Cook's distance above 4/N marked and its values in the table; no Cook's distance plot |
| `ResidualDistributionPlot` | no page view yet | – | – | nor a function for its numbers |
| `ScoresPlot` | ported | – | – | `pw.plots.scores`, as `plot.scores`: of a fitted model, not of a matrix of scores. `ConfidenceEllipse`, an ellipse of the data, is `ellipse: "group"`; the names beside the points are those of the samples outside the limit (`Annotations`), and a tap says every other; missing: `ColorMode`: at most ten whole numbers are always groups. In the page: `index.html#chart-scores`, `index.html#chart-class-scores` |
| `ScreeningRatioPlot` | no page view yet | – | – | the numbers: `pw.screenPLS`, `pw.screenPLSDA` |
| `SelectionLink` | page view | – | – | as `plotting.linkSelections`: `index.html#selection-text` |
| `setupFigure` | page view | – | – | the page draws with `plot.js#Chart` |
| `SpectraPlot` | ported | – | – | `pw.plots.spectra`, as `plot.spectra`. The mean ± SD behind the lines (`ShowEnvelope`) comes by itself with more than `maxLines` spectra, else as a figure of its own (`summary: "mean"`); the axis falls where that of the data does, and `figure.panels[0].x.domain.reverse()` before `plot(figure)` turns it round (`ReverseX`); missing: `ColorMode`: at most ten whole numbers are always groups. In the page: `index.html#chart-spectra` |
| `Style` | page view | – | – | colours and fonts from `web/style.css`, read by `plot.js#readTheme` |
| `YResidualsPlot` | page view in part | – | – | as `plot.residuals`: `index.html#chart-residuals`, against the measured value only |

## inspector

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `InspectorPlotConfig` | page view | – | – | figure sizes; the page's charts fit their cards (`plot.js#Chart`) |
| `PCAInspector` | page view in part | – | – | `index.html#chart-scores`; the page draws no loadings, explained variance or T²/Q map of the PCA (T² and Q show when you point at a sample) |
| `PLSInspector` | page view in part | – | – | `index.html#chart-predicted`, `index.html#chart-residuals`, `index.html#chart-outliers`, `index.html#chart-diagnostics`, `index.html#chart-coef`, `index.html#chart-spectra`, linked by the selected sample; no scores, loadings or explained-variance plot of the PLS model |
| `PreprocessingInspector` | page view in part | – | – | as `plot.preprocessing`: `index.html#view-raw`, `index.html#view-model`, not after each step |
| `ScreeningInspector` | no page view yet | – | – | the numbers: `pw.screenPLS` |

## app

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `Classification` | page view in part | – | – | PLS-DA: `index.html#chart-class-cv`, `index.html#class-confusion-cv`, `index.html#class-report-cv`, `index.html#chart-class-scores`. SIMCA, k-NN and discriminant analysis from a recipe only (`index.html#recipe-open`): their measures, confusion matrices and each sample's score for its own class, nothing to set; no Coomans plot |
| `Compare` | page view in part | – | – | `index.html#check-grid`: leaderboard of PATworks' five default recipes and five more by PLS and PCR (rank, count, RMSECV, RMSEC, R2CV, BiasCV, ReferenceSD, RPDCV, status), CV curves, lowest RMSECV or van der Voet rule, Use candidate, Stop keeping finished candidates, code and CSV. Missing: own recipes and grids, LSSVM and KNN candidates, the fold RMSE range, the predicted-vs-reference and residual views of a candidate, undo |
| `CVScheme` | page view in part | – | – | `index.html#cv-method`, `index.html#cv-folds` choose the design; no map of the folds, no check for groups in both parts, no second design |
| `Data` | page view | – | – | `index.html#chart-spectra` (drag to set the window or exclude a range), `index.html#curation` (exclude calibration samples with a reason) and `index.html#samples-card` (every sample with the columns of the file, for a file with several) |
| `Diagnostics` | page view in part | – | – | `index.html#chart-diagnostics`, `index.html#table-diagnostics`, `index.html#chart-outliers`; no contributions, inner relations or explanations |
| `Explore` | page view in part | – | – | `index.html#chart-scores`: PCA scores only; no loadings, ellipse, rotated or sparse PCA, UMAP or t-SNE |
| `Model` | page view in part | – | – | `index.html#model`, `index.html#lv`, `index.html#chart-rmse`, `index.html#chart-predicted`, `index.html#chart-residuals`: PLS and PCR. MLR, k-NN regression, Huber, kernel and locally weighted PLS, LS-SVM, SPORT, CLS and PACLS from a recipe only (`index.html#recipe-open`): their predictions and errors, nothing to set |
| `Predict` | page view in part | – | – | the monitoring view's prediction card (`monitor.html#predict-table`, `monitor.html#predict-influence`, `monitor.html#chart-card`): T², Q, range and chart flags with PATworks' reasons, next flagged, RMSEP/bias/SEP/R²/RPDP, T² against Q, order column, fit-residual spread, CSV; blind mode added. PLS and PCR, one response, calibrations fitted in the view or from a saved analysis; no order column from a reference table, no figure export |
| `Preprocessing` | page view in part | – | – | `index.html#pre-spikes`, `index.html#pre-baseline`, `index.html#pre-scatter`, `index.html#pre-filter`, `index.html#pre-scaling`: one step of each kind in a fixed order, redrawn at once; no free order. The app's saved recipes: JSON with a model (`index.html#export-panel`), opened from code by `pw.openRecipe`, and in the page by `index.html#recipe-open` (`index.html#recipe-card`: what differs from its own spectra, one Undo) for every model a recipe can end in; steps these controls cannot show are listed and fitted as they are (`index.html#recipe-steps`), not edited |
| `Validation` | page view in part | – | – | the tiles (`index.html#tile-rmsec`, `index.html#tile-rmsecv`, `index.html#tile-rmsep`), `index.html#chart-predicted`, `index.html#chart-residuals`; no comparison with a baseline, method performance or report |
| `VariableSelection` | page view in part | – | – | `index.html#check-ipls`: interval PLS only; no other selector, no selection frequency |
| `Workbench` | page view in part | – | – | the whole page is one workflow with its script (`index.html#code-panel`); no stages, status, hand-offs or undo |
| `WorkflowState` | page view in part | – | – | `index.html#analysis-save`, `index.html#analysis-open` keep the settings, exclusions and results in a file and refit it; no stages marked out of date |
| `replayStudy` | excluded | – | – | runs the MATLAB script of an exported study again; the page checks its own files the same way when it opens one (`index.html#analysis-open` refits and compares every prediction) |

## Steps a route refuses, and why

<!-- refusals: written by tools/check_contract.mjs --write -->

Refused pairs of a step and a route, from `web/contract.js`. "build" is `pw.pipeline(...)`; a pair it refuses is not listed again for the routes behind it. A name in brackets is an option of the step.

- augmenter: an augmenter is applied to the calibration data first, with pw.augmentation.augment
- fitted-model: the step holds a model fitted on all its rows, so rows held out, or left out of a replicate, would have been seen (a view of sport() and domainInvariantPls() take unfitted steps only)
- labels: the step learns from a numeric response, and a classifier is fitted on class labels
- no-response: the step learns from reference values, which the route does not have
- columns: the step changes the number of variables, or chooses them anew in every refit
- rows: the step reads the rows' groups or missing values, which do not reach it there
- samples: the step filters along the samples, so a prediction would depend on the samples predicted with it
- keeps-model: the step keeps the model it chose the variables with, and PATworks takes no such step there outside a branch, although this one is refitted without each row
- features: the step's output is a table of features, not spectra
- missing: the step fills missing values, which the steps around it do not take
- chain: the route runs the start module's plain steps, and this one is fitted in the engine's chain
- family: the route hands its steps to the engine in one piece, and a step of a later family is fitted between the engine's

| Where | Steps | Before | Reason | In PATworks | Opens with |
|---|---|---|---|---|---|
| build | EISC, OPLEC, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector, OSC, OPLSFilter, DirectOrthogonalization, FeatureUnion(y) | plsda, simca, knn, discriminantAnalysis | labels | refused too | stays refused |
| build | PCA(em) | any model it reaches | missing | runs | A3 |
| fit | RangeSelector, IndexSelector, SIMCADerivative, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, VIPSelector, SRSelector | cls(library), pacls(library) | columns | refused too | stays refused |
| fit, crossValidate, crossValidate(splits), gridSearch, permutationTest, splitConformal, predictionEnsemble | SpectralBandFeatures, PCA, RobustPCA, RotatedPCA, SparsePCA, KernelPCA, UMAP | cls(library), pacls(library) | features | refused too | stays refused |
| fit | ColumnTransformer, FeatureUnion, FeatureUnion(y), FeatureUnion(VIPSelector) | cls(library), pacls(library) | features | runs | stays refused |
| crossValidate, crossValidate(splits), gridSearch, permutationTest, splitConformal, predictionEnsemble | RangeSelector, IndexSelector, SIMCADerivative, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector | cls(library), pacls(library) | columns | refused too | stays refused |
| crossValidate, crossValidate(splits) | VIPSelector, SRSelector, FeatureUnion(VIPSelector) | any model it reaches | fitted-model | refused too | stays refused |
| crossValidate, crossValidate(splits), gridSearch, permutationTest, splitConformal, predictionEnsemble | ColumnTransformer, FeatureUnion, FeatureUnion(y) | cls(library), pacls(library) | features | runs | stays refused |
| gridSearch, permutationTest, splitConformal, predictionEnsemble | VIPSelector, SRSelector, FeatureUnion(VIPSelector) | pls, pcr, mlr, knnRegression, cls, pacls, cls(library), pacls(library), huberPls, kernelPls, lwpls, lssvm, sport, predictorEnvelope | fitted-model | refused too | stays refused |
| bootstrapPLS | FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, PCA, FeatureUnion, FeatureUnion(y) | pls | columns | refused too | stays refused |
| bootstrapPLS | VIPSelector, FeatureUnion(VIPSelector) | pls | fitted-model | runs | stays refused |
| bootstrapPLS | SRSelector | pls | fitted-model | refused too | stays refused |
| bootstrapPLS | GroupCenter(within), GroupCenter(centroid), FittedImputer | pls | rows | runs | A3 |
| bootstrapPLS | every step of a later family | pls | family | runs | stays refused |
| bootstrapPCA | EISC, OPLEC, OSC, OPLSFilter, DirectOrthogonalization | its own model or none | no-response | refused too | stays refused |
| bootstrapPCA | FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, PCA, FeatureUnion, FeatureUnion(y) | its own model or none | columns | refused too | stays refused |
| bootstrapPCA | VIPSelector, FeatureUnion(VIPSelector) | its own model or none | fitted-model | runs | stays refused |
| bootstrapPCA | SRSelector | its own model or none | fitted-model | refused too | stays refused |
| bootstrapPCA | GroupCenter(within), GroupCenter(centroid), FittedImputer | its own model or none | rows | runs | A3 |
| bootstrapPCA, plsdaPathSearch, screenPLS, screenPLSDA, intervalPLSSearch, multiIntervalPLSSearch, batchMonitor, selectSamples, preprocess, fitSteps, sportView, normalizationReport, multiBlockRegressor, domainInvariantPls | PCA(em) | its own model or none | missing | runs | A3 |
| bootstrapPCA, screenPLS, screenPLSDA, intervalPLSSearch, multiIntervalPLSSearch, batchMonitor, preprocess, multiBlockRegressor, domainInvariantPls | every step of a later family | its own model or none | family | runs | stays refused |
| plsdaPathSearch, screenPLSDA | EISC, OPLEC, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector, OSC, OPLSFilter, DirectOrthogonalization, FeatureUnion(y) | its own model or none | labels | refused too | stays refused |
| plsdaPathSearch, intervalPLSSearch, multiIntervalPLSSearch, sportView, domainInvariantPls | VIPSelector, SRSelector, FeatureUnion(VIPSelector) | its own model or none | fitted-model | refused too | stays refused |
| screenPLS, screenPLSDA, batchMonitor | VIPSelector, SRSelector, FeatureUnion(VIPSelector) | its own model or none | fitted-model | runs | stays refused |
| intervalPLSSearch, multiIntervalPLSSearch | RangeSelector, IndexSelector, SIMCADerivative, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector | its own model or none | columns | refused too | stays refused |
| intervalPLSSearch, multiIntervalPLSSearch | SpectralBandFeatures, PCA | its own model or none | features | refused too | stays refused |
| intervalPLSSearch, multiIntervalPLSSearch | ColumnTransformer, FeatureUnion, FeatureUnion(y) | its own model or none | features | runs | stays refused |
| mccvOutlierMap | VIPSelector, SRSelector, FeatureUnion(VIPSelector) | pls, pcr, mlr | fitted-model | refused too | stays refused |
| mccvOutlierMap, deletionRefit | every step of a later family | pls, pcr, mlr | family | runs | stays refused |
| deletionRefit | FoldPLSSelector | pls, pcr, mlr | keeps-model | refused too | stays refused |
| deletionRefit | VIPSelector, SRSelector | pls, pcr, mlr | fitted-model | refused too | stays refused |
| deletionRefit | FeatureUnion(VIPSelector) | pls, pcr, mlr | fitted-model | runs | stays refused |
| batchMonitor, selectSamples, preprocess, fitSteps | EISC, OPLEC, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector, OSC, OPLSFilter, DirectOrthogonalization, FeatureUnion(y) | its own model or none | no-response | refused too | stays refused |
| preprocess | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC(constituents), SpectralBandFeatures, BackgroundFit, BEADS, VSN, SPASelector, VIPSelector, SRSelector, EPO, GLSW, GLSW(grouped), FeatureUnion(VIPSelector) | its own model or none | chain | runs | stays refused |
| preprocess | PCA, ColumnTransformer, FeatureUnion | its own model or none | features | runs | stays refused |
| sportView, domainInvariantPls | SavGol(samples) | its own model or none | samples | refused too | stays refused |
| sportView | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC, EISC(constituents), OPLEC, SpectralBandFeatures, BackgroundFit, BEADS, VSN, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW, GLSW(grouped), GroupCenter(within), GroupCenter(centroid), FittedImputer, PCA, ColumnTransformer, FeatureUnion, FeatureUnion(y), RobustPCA, RotatedPCA, SparsePCA, KernelPCA, UMAP | its own model or none | chain | runs | stays refused |
| normalizationReport | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC, EISC(constituents), OPLEC, SpectralBandFeatures, BackgroundFit, BEADS, VSN, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, VIPSelector, SRSelector, OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW, GLSW(grouped), GroupCenter(within), GroupCenter(centroid), FittedImputer, PCA, ColumnTransformer, FeatureUnion, FeatureUnion(y), FeatureUnion(VIPSelector), RobustPCA, RotatedPCA, SparsePCA, KernelPCA, UMAP | its own model or none | chain | runs | stays refused |
| multiBlockRegressor | CARSSelector(groups), GLSW(grouped), GroupCenter(within), GroupCenter(centroid) | its own model or none | rows | runs | A5 |
| domainInvariantPls | GroupCenter(within) | its own model or none | rows | runs | A5 |

<!-- end of refusals -->

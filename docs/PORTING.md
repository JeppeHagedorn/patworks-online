# PATworks capabilities in the port

Every public capability of PATworks (the MATLAB toolbox, commit 987286c), as inventoried from its source, tests and fixtures, and where it stands in this port. *Value* is the inventory's judgement of its worth for process analytics (core, high, medium, low); *browser* how well it suits WebAssembly in a browser. Batches are the porting plan's (in priority order): 1 pipeline and preprocessing, 2 outlier diagnostics, 3 PLS family and selection, 4 model-selection workflows, 5 baselines and Raman preprocessing, 6 calibration transfer and monitoring, 7 identification and mixtures. "Not planned for the browser" gives the reason (no reproducible random stream, research-grade optimisers, imaging, and so on).

Summary: 68 not yet scheduled, 12 planned, 48 not planned for the browser, 22 later, 69 ported, 24 partly ported, 0 in progress (of 243). Status as of this commit; the README says what each ported piece is checked against.

## patworks

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `Pipeline` | ported | core | easy |  |
| `Transformer` | ported | core | easy |  |

## patworks.preprocessing

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `AirPLS` | ported | medium | easy |  |
| `ArPLS` | ported | high | easy |  |
| `AsLS` | ported | high | easy |  |
| `BandNormalizer` | ported | medium | easy |  |
| `EMSC` | ported | high | easy | more design terms than variables refused (TooManyTerms) |
| `HampelFilter` | ported | medium | easy | transform; despike details not returned |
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
| `BackgroundFit` | not planned for the browser | medium | moderate | L-XL effort, and they need replicate/dark data in the data model. Revisit if Raman users ask. |
| `BEADS` | not planned for the browser | low | moderate | L-XL effort, and they need replicate/dark data in the data model. Revisit if Raman users ask. |
| `BlockScaler` | not yet scheduled | medium | easy |  |
| `CenteredVectorNormalizer` | not yet scheduled | low | easy |  |
| `ConstantBaseline` | later | low | easy |  |
| `DirectOrthogonalization` | later | medium | moderate |  |
| `EISC` | not yet scheduled | low | moderate |  |
| `EPO` | later | high | moderate |  |
| `estimateDetectorNoise` | not planned for the browser | low | moderate | L-XL effort, and they need replicate/dark data in the data model. Revisit if Raman users ask. |
| `FeatureModeScaler` | not yet scheduled | low | easy |  |
| `FittedImputer` | not yet scheduled | medium | easy |  |
| `GaussianSmoother` | not yet scheduled | low | easy |  |
| `GLSW` | later | high | moderate | external parameter orthogonalisation family, with EPO |
| `GroupCenter` | not yet scheduled | medium | easy |  |
| `IModPolyBaseline` | not yet scheduled | medium | easy |  |
| `LOWESSSmoother` | not yet scheduled | low | easy |  |
| `MinMaxScaler` | later | low | easy |  |
| `ModifiedSincFilter` | later | medium | easy |  |
| `normalizationReport` | not yet scheduled | medium | easy |  |
| `OPLEC` | not yet scheduled | medium | moderate |  |
| `OPLSFilter` | later | medium | easy |  |
| `OSC` | later | medium | moderate |  |
| `PoissonScaler` | not yet scheduled | medium | easy |  |
| `PQN` | not yet scheduled | medium | easy |  |
| `PSplineSmoother` | not yet scheduled | low | easy |  |
| `ReferenceBaseline` | later | medium | easy |  |
| `removeCosmicRays` | not planned for the browser | medium | moderate | L-XL effort, and they need replicate/dark data in the data model. Revisit if Raman users ask. |
| `SIMCADerivative` | not yet scheduled | medium | easy |  |
| `SNIPBaseline` | not yet scheduled | medium | easy |  |
| `SpectralBandFeatures` | not yet scheduled | medium | easy |  |
| `SplineBaseline` | planned, batch 6 | low | easy | Calibration transfer and process monitoring |
| `SubsetSNV` | not yet scheduled | medium | easy |  |
| `TopHatBaseline` | not yet scheduled | low | easy |  |
| `VastScaler` | not yet scheduled | low | easy |  |
| `VSN` | not planned for the browser | medium | hard | bit parity needs MATLAB mrg32k3a randi/randperm. Port the transform-from-fitted-weights only if asked. |
| `WaveletDenoiser` | not yet scheduled | low | easy |  |

## decomposition

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `PCA` | partly ported | core | easy | Solver="full", NumComponents as a count; no whitening, fraction counts or missing values |
| `Autoencoder` | not planned for the browser | low | hard | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `ConvAutoencoder` | not planned for the browser | low | unsuitable | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `KernelPCA` | not planned for the browser | low | moderate | exploration only, O(n^2) or random. |
| `MCR` | planned, batch 7 | high | moderate | Identification and mixture analysis |
| `orthomax` | not planned for the browser | low | easy | exploration only, O(n^2) or random. |
| `RobustPCA` | not planned for the browser | medium | hard | FAST-MCD random subsets. Only Alpha=1 is deterministic, and that equals classical PCA/PLS. |
| `RotatedPCA` | not planned for the browser | low | easy | exploration only, O(n^2) or random. |
| `RotatedPredictor` | not planned for the browser | low | easy | exploration only, O(n^2) or random. |
| `SparsePCA` | not planned for the browser | low | easy | exploration only, O(n^2) or random. |
| `TSNE` | not planned for the browser | low | moderate | exploration only, O(n^2) or random. |
| `UMAP` | not planned for the browser | low | hard | exploration only, O(n^2) or random. |

## regression

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `PLS` | partly ported | core | easy | IKPLS algorithms 1 and 2, Scale, one or more responses; JS `pls()` is PLS1, several responses are the raw `Pls2Model` binding; no SIMPLS/DSPLS, missing values |
| `MLR` | partly ported | medium | easy | one response, FitIntercept, Scale; JS `mlr()` in pipelines and crossValidate; no diagnostics (refused), NJobs, score |
| `PCR` | partly ported | medium | easy | one response, FitIntercept, Scale; JS `pcr()` in pipelines, crossValidate with the RMSECV per component, diagnostics as the PCA of X |
| `bayesianCLS` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `BiasCorrectedRegressor` | ported | high | easy | one response in JS (`pw.biasCorrected`, wrapping any fitted pipeline or correction), q responses in Rust; least-squares and robust, `Input="predictions"`; statistics; `score` (R²); no `diagnostics()` (use `pw.evaluate`) |
| `CLS` | planned, batch 7 | high | moderate | Identification and mixture analysis |
| `CNN1D` | not planned for the browser | low | unsuitable | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `ConsistencyRegressor` | not planned for the browser | low | moderate | optimiser- or MCMC-heavy research methods with no parity. |
| `correctBias` | ported | high | easy | `pw.correctBias(model, dataset, options)` |
| `DomainInvariantPLS` | ported | medium | moderate | `pw.domainInvariantPls({ components, regularization, preprocessing }).fit(source, target)`: labelled source and unlabelled target datasets; predictions centred on the target (default) or source mean; one response; no Metadata/persistence |
| `GaussianProcess` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `GradientBoosting` | not planned for the browser | low | moderate | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `HuberPLS` | ported | medium | easy | pipeline model `pw.huberPls()` (fit, predict, transform, crossValidate refitting every fold); TuningConstant (Inf = PLS), MaxIterations, Tolerance, Scale; training weights and convergence in `details` |
| `KernelPLS` | partly ported | low | easy | pipeline model `pw.kernelPls()`; rbf, polynomial and linear kernels, KernelScale auto or fixed, Degree, Offset, Scale; transform gives the scores; missing: several responses (PATworks takes a response matrix; datasets carry one) |
| `KNN` | planned, batch 7 | low | easy | Identification and mixture analysis |
| `LocallyWeightedPLS` | partly ported | medium | easy | pipeline model `pw.locallyWeightedPls()`; NumNeighbors, Localization, DistanceSpace scores/x, Euclidean or Mahalanobis, NumGlobalComponents, Scale; `localDetails()` gives neighbours and weights; missing: several responses (PATworks takes a response matrix; datasets carry one) |
| `LSSVM` | partly ported | medium | easy | pipeline model `pw.lssvm()`; linear, rbf, polynomial and sigmoid kernels, Gamma, KernelScale, Degree, Coef0, Scale; closed-form leave-one-out residuals; missing: several responses (PATworks takes a response matrix; datasets carry one) |
| `MLP` | not planned for the browser | low | hard | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `MultiBlockRegressor` | partly ported | medium | easy | `pw.multiBlockRegressor({ estimator, preprocessing, join, blockScaling }).fit(blocks, { y, sampleIds })`: named blocks matched by sample id, strict or inner join, per-block preprocessing, unit-variance block scaling, any model step or pipeline as estimator; no Metadata functions; missing: several responses (PATworks' fit takes a response matrix; `y` here is one response) |
| `PACLS` | planned, batch 7 | medium | easy | Identification and mixture analysis |
| `PairedBarlowRegressor` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `PredictionEnsemble` | partly ported | low | easy | `pw.predictionEnsemble(members, { method, weights, cvWeighting, numWeightFolds, seed, groups })`; mean, fixed weights, CV weights (1/MSE), median; crossValidate, gridSearch and permutationTest refit it per fold; CV-weight folds are this port's shuffled k-fold (not MATLAB's stream); missing: several responses (PATworks' fit takes a response matrix; datasets carry one) |
| `PredictorEnvelope` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `RandomForest` | not planned for the browser | low | hard | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `RobustPLS` | not planned for the browser | medium | hard | FAST-MCD random subsets. Only Alpha=1 is deterministic, and that equals classical PCA/PLS. |
| `SBC` | ported | medium | easy | `pw.sbc({ analyteSpectrum, numNoiseComponents, regularization, center, scale, concentrationOffset }).fit(noise)`; coefficients, unit response, noise SD, noise eigenvalues and rank in `details`; fit takes no responses, so `NoiseCalibrationOnly` cannot arise; no `diagnostics`/`score` (use `pw.evaluate`) |
| `SplitConformalRegressor` | not yet scheduled | medium | easy |  |
| `SPORT` | ported | medium | easy | pipeline model `pw.sport({ views, components })`: views are lists of unsupervised preprocessing steps; per-view contributions; no selector steps inside views |
| `SVR` | not planned for the browser | low | moderate | a large SMO port for low PAT value. T2/Q covers novelty detection. |

## classification

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `CNN1D` | not planned for the browser | low | unsuitable | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `DiscriminantAnalysis` | planned, batch 7 | medium | easy | Identification and mixture analysis |
| `GradientBoosting` | not planned for the browser | low | moderate | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `KNN` | planned, batch 7 | low | easy | Identification and mixture analysis |
| `MLP` | not planned for the browser | low | hard | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `PLSDA` | partly ported | high | easy | indicator PLS2 (algorithms 1 and 2, Scale), centroids, predict, predictProba, decisionFunction, predictClassPath, score; JS `pw.plsda()` in pipelines, crossValidate and plsdaPathSearch, labels as `dataset.classes`; no MissingX, single precision, diagnostics |
| `RandomForest` | not planned for the browser | low | hard | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `SIMCA` | planned, batch 7 | high | moderate | Identification and mixture analysis |
| `SVMDA` | not planned for the browser | medium | moderate | a large SMO port for low PAT value. T2/Q covers novelty detection. |

## modelSelection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `crossValidate` | partly ported | core | easy | PLS1, PCR or MLR after a preprocessing chain, pooled and per-group scoring; PLS-DA with pooled accuracy, balanced accuracy and MCC per component count |
| `makeSplits` | partly ported | core | easy | venetian, contiguous, kfold, loo, group (leave one group out); not stratified, holdout, time |
| `plsPathSearch` | partly ported | core | easy | one recipe, pooled RMSECV, lowest RMSECV; the same component path for PCR |
| `selectSamples` | ported | high | easy | Kennard-Stone and DUPLEX on X, preprocessed X, PCA scores or y, by row or group; JS `pw.selectSamples`, `assignRoles` |
| `bootstrapPCA` | not yet scheduled | medium | moderate |  |
| `bootstrapPLS` | not yet scheduled | medium | moderate |  |
| `gridSearch` | partly ported | high | easy | JS `pw.gridSearch` over pipelines (preprocessing options and components), named metrics or a callback, pooled or mean-fold, weights, record/error, refit; shared row-wise prefixes and component paths; at most 1000 candidates; no `Scoring="model"`, classifiers, `Groups` refusal (a warning), `Metadata`, `NJobs` |
| `imputedCrossValidate` | not yet scheduled | low | easy |  |
| `intervalPLSSearch` | planned, batch 4 | high | easy | Model-selection workflows |
| `intervalSteps` | not yet scheduled | medium | easy |  |
| `multiIntervalPLSSearch` | planned, batch 4 | high | moderate | Model-selection workflows |
| `nestedValidate` | partly ported | high | easy | JS `pw.nestedValidate` with any search callback; outer folds from split options; groups kept at both levels (default inner: leave one group out); no `InnerSplitsFcn`, inner `Labels`/`FoldIDs`; inner k-fold on the port's stream |
| `nextReferenceSample` | not yet scheduled | medium | easy |  |
| `parameterGrid` | ported | medium | easy | JS `pw.parameterGrid`; at most 1000 combinations |
| `permutationTest` | partly ported | high | moderate | JS `pw.permutationTest` with a pipeline template or a workflow function, exchangeability blocks, groups, supplied orders; MATLAB `mt19937ar` row orders (`randperm` as sorted `rand`: four published outputs up to n = 10 reproduced, MATLAB not run); one response; at most 100000 shuffles |
| `plsCVWorkflow` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `plsdaPathSearch` | partly ported | medium | easy | candidates x counts over fold ids, preprocessing refitted per fold, pooled or mean-fold, weights, ScoreTolerance, ErrorAction, refit; JS `pw.plsdaPathSearch`; no scoring callbacks, stratified or partial splits, Groups check, metadata |
| `plsSelectionWorkflow` | not yet scheduled | low | easy |  |
| `randomSearch` | not yet scheduled | low | easy |  |
| `reconstructScreenedPipeline` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `sampleParameters` | not yet scheduled | low | easy |  |
| `screeningPlan` | planned, JS track | medium | easy |  |
| `screenPLS` | later | high | moderate |  |
| `screenPLSDA` | not yet scheduled | medium | moderate |  |
| `selectAssayBatch` | not yet scheduled | low | moderate |  |
| `selectionStability` | not yet scheduled | medium | easy |  |
| `stepGrid` | ported | medium | easy | JS `pw.stepGrid` (factory or step name, `filter`), equivalent Savitzky-Golay filters dropped |

## validation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `assessMethodPerformance` | not planned for the browser | high | moderate | XL table surface. Do assessSpectralPrecision first. |
| `assessSpectralPrecision` | later | high | moderate |  |
| `challengeModel` | later | high | easy |  |
| `compareChallenges` | not yet scheduled | medium | easy |  |
| `propagateSpectralUncertainty` | not yet scheduled | medium | easy |  |
| `writeValidationReport / writeModelReport / writePairedModelReport / writeMethodPerformanceReport / writeSpectralPrecisionReport` | not yet scheduled | low | easy |  |

## metrics

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `accuracy / balancedAccuracy / confusionMatrix` | ported | medium | easy | SampleWeights, ClassOrder, numeric or text labels; JS `pw.accuracy`, `pw.balancedAccuracy`, `pw.confusionMatrix`, `pw.classificationScore` |
| `classificationReport` | ported | medium | easy | labels (not assigned included) and membership matrices; JS `pw.classificationReport` |
| `detectionPerformance` | not yet scheduled | low | easy |  |
| `evaluate / definition` | ported | core | easy | every regression metric with SampleWeights, scoring by group (pooled, equal-group, mean-group); the classification metrics with SampleWeights and ClassOrder (JS `pw.evaluate` of class predictions, `pw.classificationScore`); definition complete |
| `limitOfDetection` | later | medium | easy |  |
| `matthewsCorrelation` | ported | medium | easy | Gorodkin's R_K, NaN when undefined, ClassMCC; JS `pw.matthewsCorrelation`, `pw.classificationScore` |
| `pairedClassifierComparison` | not yet scheduled | low | easy |  |
| `pairedModelComparison` | later | high | easy |  |
| `randomizationTest` | ported | high | easy | exact and random sign patterns on MATLAB's `mt19937ar`, groups, loss, tail; several responses in Rust, one in JS `pw.randomizationTest` |
| `regressionStatistics` | ported | core | easy | all outputs, bootstrap on MATLAB's mt19937ar stream |
| `rmse / mse / mae / r2 / sep / slope / syx (via evaluate)` | ported | core | easy | with SampleWeights; one response in JavaScript, matrices in Rust |
| `spectralDistance` | not yet scheduled | medium | easy |  |
| `trustworthiness` | not planned for the browser | low | easy | exploration only, O(n^2) or random. |

## featureSelection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `SRSelector` | partly ported | medium | easy | PLS1; JS `fitted.selectivityRatio()` on a `pls()` pipeline, threshold selection; not a pipeline step, no PLS2/PLS-DA |
| `VIPSelector` | partly ported | high | easy | PLS1; JS `fitted.vip()` on a `pls()` pipeline, threshold selection; not a pipeline step, no PLS2/PLS-DA |
| `CARSSelector` | later | high | moderate |  |
| `CovSelSelector` | not yet scheduled | medium | easy |  |
| `FoldPLSSelector` | partly ported | high | easy | pipeline step `pw.foldPLSSelector`, refitted in every fold; vip, sr, coefficient, Threshold/TopK; PLS1 supporting model given as `supportModel: pls()`; no PLS-DA, RobustPLS/HuberPLS, `ModelFactory` |
| `IntervalPLSSelector` | partly ported | high | easy | pipeline step `pw.intervalPLSSelector` (forward, backward, single), refitted in every fold; `ModelOptions` takes `Scale` only; `components` as `Components` (a number is that count alone) |
| `MCUVESelector` | later | medium | moderate |  |
| `RecursivePLSSelector` | not yet scheduled | medium | easy |  |
| `SPASelector` | not yet scheduled | medium | easy |  |

## outliers

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `DModX` | ported | high | easy | PCA, PLS, PLS2, PCR (with intercept); workset factor; JS `fitted.diagnostics()` |
| `HotellingT2` | ported | core | easy | prediction and calibration limits; PCA, PLS, PLS2, PCR (with intercept); page outlier panel |
| `Leverage` | ported | medium | easy | PCA, PLS, PLS2, PCR (with intercept) |
| `QResiduals` | ported | core | easy | Jackson-Mudholkar, Box chi-square and percentile limits, PATworks' eigenvalue cutoff; page outlier panel |
| `CooksDistance` | ported | high | easy | conditional and refit, Components, Threshold; MLR, PCR, PLS (one or more responses); JS `fitted.cooksDistance()` |
| `mccvOutlierMap` | later | high | moderate |  |
| `OneClassSVM` | not planned for the browser | low | hard | a large SMO port for low PAT value. T2/Q covers novelty detection. |
| `scoreEllipse` | ported | medium | easy | one or two components, points; JS `pw.scoreEllipse()`; curve may start at another point (eigenvector signs) |
| `StudentizedResiduals` | ported | high | easy | PLS, one or more responses; JS `fitted.studentizedResiduals()` |

## diagnostics

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `latentDiagnostics` | ported | high | easy | PCA, PLS, PCR (robust models not ported); JS `fitted.latentDiagnostics()`, raw `PcaModel.latentDiagnostics` |
| `modelContributions` | later | high | easy |  |
| `plsInnerRelations` | later | medium | easy |  |
| `regressionInfluence` | ported | high | easy | conditional and refit with RefitRows; MLR, PCR, PLS; no NJobs or metadata; JS `fitted.regressionInfluence()` |
| `sampleDiagnostics` | partly ported | core | easy | PLS and PCR (PLS-DA, RobustPLS, KernelPLS not ported); ids instead of SampleID/Occurrence, no Unavailable tables; JS `fitted.sampleDiagnostics()` |
| `sampleDiagnosticsSupport` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `summarizeWorkflow` | not yet scheduled | medium | easy |  |

## monitoring

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `movingBlockSD` | ported | high | easy |  |
| `alignMeasurements` | ported | high | easy | JS `pw.alignMeasurements`; numbers or Dates as times, no durations |
| `BatchMonitor` | ported | high | easy | JS `pw.batchMonitor`, with a spectrum-by-spectrum stream; axis checked by equality (no FeatureSchema units) |
| `kalmanFilter` | ported | medium | easy | JS `pw.kalmanFilter`, `pw.kalmanStream`; F(dt), Q(dt) as JavaScript functions |
| `kalmanModel` | ported | medium | easy | JS `pw.kalmanModel` |
| `kernelTwoSampleTest` | not yet scheduled | medium | easy |  |
| `replayReferenceRun` | not yet scheduled | medium | easy |  |
| `ResidualControlChart` | ported | high | easy | JS `pw.residualControlChart`, with a check-by-check stream |
| `traceRunPrediction` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `variogram` | not yet scheduled | medium | easy |  |

## adaptation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `CanonicalCorrelationTransfer` | not yet scheduled | medium | easy |  |
| `checkMetadataFunction` | not yet scheduled | low | easy |  |
| `DirectStandardization` | ported | high | easy | `BackgroundCorrection`; JS `pw.directStandardization().fit({ primary, secondary })`; refuses a fit without the primary standards (PATworks: identity) |
| `DynamicOrthogonalProjection` | not yet scheduled | medium | easy |  |
| `LoadingSpaceStandardization` | not yet scheduled | medium | easy |  |
| `MetadataFunctionTransformer` | not yet scheduled | medium | easy |  |
| `PiecewiseDirectStandardization` | ported | core | easy | every option, double-window pooling, through-origin maps, the unstable-window warning; coefficients always in band form (`Storage` recorded only) |
| `PiecewiseSpectralRegistration` | not yet scheduled | medium | easy |  |
| `SpectralRegistration` | not yet scheduled | medium | easy |  |
| `SpectralSpaceTransform` | ported | high | easy | `WithMean`, `WithStd`; JS `pw.spectralSpaceTransform()` |
| `subtractReference / divideByReference / scaleByFactor / addOffset` | ported | medium | easy | JavaScript (`pw.subtractReference` and the like) on datasets; not through `MetadataFunctionTransformer` |
| `TransferOrthogonalProjection` | not yet scheduled | medium | easy |  |
| `XAxisInterpolator` | ported | high | easy | linear, cubic (not-a-knot), pchip, fills, descending and per-row axes; JS `pw.interpolateAxis`; no `NJobs` |

## io

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `readJCAMP` | ported | high | easy | `pw.datasets.fromJCAMP` (`web/jcamp.js`); the page opens JCAMP-DX files with a reference table |
| `readSPC` | ported | high | easy | `pw.datasets.fromSPC` (`web/spc.js`); the page opens SPC files with a reference table, the script cell hands them to scripts as bytes |
| `FeatureSchema` | later | high | easy | checks axis, order and units and never aligns: not needed for transfer, and the API already refuses any other axis exactly |
| `importSpectra` | partly ported | high | easy | CSV (rows or columns layout, groups), JCAMP-DX, SPC, OPUS and MRSpectra (`fromCSV`, `fromJCAMP`, `fromSPC`, `fromOPUS`, `fromMRSpectra`, `stack`, `withReferences` for a reference table); the page opens all five (the instrument formats with a reference table, mixed when on one axis), choosing the reader by extension and checking the contents; no single dispatching function, and tidy tables (`fromTable`) from code only |
| `readMRSpectra` | ported | medium | easy | `pw.datasets.fromMRSpectra` (`web/mrspectra.js`): `{ name, bytes, json }` per file, MissingVariables; opened by the page with its sidecar and a reference table |
| `readOPUS` | ported | high | easy | `pw.datasets.fromOPUS` (`web/opus.js`): Block, SingleChannel, timestamps, every block and parameter section in `source`; opened by the page (the automatic block) with a reference table, handed to scripts as bytes |
| `readTable` | partly ported | core | easy | `pw.datasets.fromTable` (`web/table.js`): CSV/TSV/TXT text, SpectraColumns, SampleIDColumn, one response, MetadataColumns (per-row `samples`), Role and group columns; no Excel workbooks or MATLAB tables, one response per dataset |

## detection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `applyTargetDetection / scoreTargetTiles` | not yet scheduled | low | moderate |  |
| `fitNetAnalyteSignal / applyNetAnalyteSignal` | not yet scheduled | medium | easy |  |
| `iterativeTargetDetection` | not planned for the browser | low | moderate | imaging, out of scope. SAM alone is trivial if wanted. |
| `spectralSimilarity` | not planned for the browser | medium | easy | imaging, out of scope. SAM alone is trivial if wanted. |
| `StreamingRX` | not planned for the browser | low | easy | imaging, out of scope. SAM alone is trivial if wanted. |
| `unmixSuccessiveProjection` | not planned for the browser | low | moderate | imaging, out of scope. SAM alone is trivial if wanted. |

## multiway

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `MLPCA` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |
| `MultiwayPCA` | later | medium | easy |  |
| `NPLS` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |
| `PARAFAC` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |
| `Tucker` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |

## augmentation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `AddNoise` | not yet scheduled | medium | easy |  |
| `Augmenter (base) + RandomState + seedGlobalRandomState` | not yet scheduled | low | moderate |  |
| `BaselineShift` | not yet scheduled | low | easy |  |
| `FractionalShift` | planned, batch 6 | low | easy | Calibration transfer and process monitoring |
| `GaussianBroadening` | not yet scheduled | low | easy |  |
| `IndexShift` | not yet scheduled | low | easy |  |
| `ScatterShift` | not yet scheduled | medium | easy |  |
| `SpectrumScale` | not yet scheduled | low | easy |  |

## doe

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `asca` | later | medium | easy |  |
| `design` | not planned for the browser | low | moderate | not spectral calibration. |
| `designSpaceMC` | not planned for the browser | low | moderate | not spectral calibration. |
| `desirability / optimizeCandidates` | not yet scheduled | low | easy |  |
| `FactorSchema` | not yet scheduled | low | easy |  |
| `fitResponseSurface / ResponseSurfaceModel` | not yet scheduled | low | moderate |  |
| `joinSpectra / planRunSheet / exportPlan` | not yet scheduled | low | easy |  |
| `modelMatrix / diagnostics` | not yet scheduled | low | moderate |  |
